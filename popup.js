// Tab Reaper v2 — Popup Controller

let currentView = 'tabs';
let selectedTabs = new Set();
let allTabsData = [];
let currentSettings = {};

const views = {
  tabs: document.getElementById('view-tabs'),
  groups: document.getElementById('view-groups'),
  closed: document.getElementById('view-closed'),
  settings: document.getElementById('view-settings')
};

const lists = {
  tabs: document.getElementById('all-tabs-list'),
  groups: document.getElementById('groups-list'),
  closed: document.getElementById('closed-tabs-list')
};

// ─── Init ────────────────────────────────────────────────────

document.addEventListener('DOMContentLoaded', () => {
  setupNavigation();
  setupSettings();
  setupActions();
  loadAllTabs();
  checkAutoCloseBanner();
  loadGroupsBadge();
});

// ─── Navigation ──────────────────────────────────────────────

function setupNavigation() {
  document.querySelectorAll('.nav-btn').forEach(btn => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });

  document.getElementById('btn-settings').addEventListener('click', () => {
    const btn = document.getElementById('btn-settings');
    if (currentView === 'settings') {
      switchView('tabs');
      btn.classList.remove('active');
    } else {
      switchView('settings');
      btn.classList.add('active');
      loadSettings();
    }
  });

  document.getElementById('dismiss-banner')?.addEventListener('click', () => {
    document.getElementById('auto-close-banner').style.display = 'none';
  });
}

function switchView(view) {
  currentView = view;

  document.querySelectorAll('.nav-btn').forEach(b => b.classList.remove('active'));
  const navBtn = document.querySelector(`.nav-btn[data-view="${view}"]`);
  if (navBtn) navBtn.classList.add('active');

  if (view !== 'settings') document.getElementById('btn-settings').classList.remove('active');

  Object.keys(views).forEach(v => views[v].classList.toggle('active', v === view));

  const actionBar = document.getElementById('action-bar');
  actionBar.style.display = (view === 'tabs') ? 'flex' : 'none';

  if (view === 'tabs') loadAllTabs();
  else if (view === 'groups') loadGroups();
  else if (view === 'closed') loadClosedTabs();

  selectedTabs.clear();
  updateSelectedUI();
}

// ─── Auto-close Banner ──────────────────────────────────────

function checkAutoCloseBanner() {
  chrome.runtime.sendMessage({ action: 'getLastAutoClose' }, (response) => {
    if (!response?.lastAutoClose) return;
    const ac = response.lastAutoClose;
    const minutesAgo = Math.floor((Date.now() - ac.timestamp) / 60000);
    if (minutesAgo > 60) return; // don't show old notifications

    const banner = document.getElementById('auto-close-banner');
    const msg = document.getElementById('auto-close-msg');
    const timeStr = minutesAgo < 1 ? 'just now' : `${minutesAgo}m ago`;
    msg.textContent = `Auto-closed ${ac.count} tab${ac.count > 1 ? 's' : ''} ${timeStr}`;
    banner.style.display = 'flex';
  });
}

// ─── Load All Tabs ──────────────────────────────────────────

function loadAllTabs() {
  chrome.runtime.sendMessage({ action: 'getAllTabsActivity' }, (response) => {
    if (!response) return;
    allTabsData = response.tabs;
    currentSettings = response.settings;

    const total = allTabsData.length;
    const sleeping = allTabsData.filter(t => t.isSleeping).length;
    const autoCloseThreshold = currentSettings.autoCloseMinutes || 1440;
    const doomed = allTabsData.filter(t =>
      !t.active && !t.isProtected && t.idleMinutes >= (autoCloseThreshold * 0.75)
    ).length;

    document.getElementById('total-tabs').textContent = total;
    document.getElementById('sleeping-tabs').textContent = sleeping;
    document.getElementById('doomed-tabs').textContent = doomed;

    // Next auto-close countdown: find the tab closest to the threshold
    const nextCloseEl = document.getElementById('next-close');
    if (currentSettings.autoCloseEnabled) {
      const candidates = allTabsData.filter(t => !t.active && !t.isProtected);
      if (candidates.length > 0) {
        // Find tab with most idle time (closest to being closed)
        const mostIdle = candidates.reduce((a, b) => a.idleMinutes > b.idleMinutes ? a : b);
        const remaining = autoCloseThreshold - mostIdle.idleMinutes;
        if (remaining <= 0) {
          nextCloseEl.textContent = 'now';
        } else {
          nextCloseEl.textContent = formatIdleTime(remaining);
        }
      } else {
        nextCloseEl.textContent = '—';
      }
    } else {
      nextCloseEl.textContent = 'off';
    }

    renderTabList(lists.tabs, allTabsData);
  });
}

// ─── Load Groups ─────────────────────────────────────────────

function loadGroups() {
  chrome.runtime.sendMessage({ action: 'getGroupSuggestions' }, (response) => {
    if (!response) return;
    const groups = response.groups;

    document.getElementById('groups-empty').style.display = groups.length === 0 ? 'flex' : 'none';
    lists.groups.style.display = groups.length === 0 ? 'none' : 'block';

    renderGroupsList(groups);
  });
}

function loadGroupsBadge() {
  chrome.runtime.sendMessage({ action: 'getGroupSuggestions' }, (response) => {
    if (!response) return;
    const badge = document.getElementById('groups-badge');
    const count = response.groups.length;
    badge.textContent = count;
    badge.style.display = count > 0 ? 'inline' : 'none';
  });
}

// ─── Load Closed Tabs ────────────────────────────────────────

function loadClosedTabs() {
  chrome.runtime.sendMessage({ action: 'getClosedTabs' }, (response) => {
    if (!response) return;
    const tabs = response.tabs;

    document.getElementById('closed-empty').style.display = tabs.length === 0 ? 'flex' : 'none';
    renderClosedTabList(tabs);
  });
}

// ─── Render Tab List ─────────────────────────────────────────

function renderTabList(container, tabs) {
  container.innerHTML = '';

  tabs.forEach((tab, index) => {
    const item = document.createElement('div');
    item.className = 'tab-item';
    item.style.animationDelay = `${Math.min(index * 15, 300)}ms`;

    if (tab.active) item.classList.add('is-active');
    else if (tab.isProtected) item.classList.add('is-protected');
    else if (tab.isSleeping) item.classList.add('is-sleeping');
    if (selectedTabs.has(tab.id)) item.classList.add('selected');

    const favicon = tab.favIconUrl
      ? `<img class="tab-favicon" src="${esc(tab.favIconUrl)}" onerror="this.outerHTML='${favPlaceholder()}'">`
      : favPlaceholder();

    let domain = '';
    try { domain = new URL(tab.url).hostname.replace('www.', ''); } catch(e) {}

    // Badges
    let badges = '';
    if (tab.active) {
      badges += '<span class="tab-badge badge-active">active</span>';
    } else if (tab.isSleeping) {
      badges += '<span class="tab-badge badge-sleeping">sleeping</span>';
    } else if (tab.isProtected) {
      badges += '<span class="tab-badge badge-protected">protected</span>';
    }

    // Doomed indicator (>75% of auto-close threshold)
    const autoCloseThreshold = currentSettings.autoCloseMinutes || 1440;
    if (!tab.active && !tab.isProtected && tab.idleMinutes >= autoCloseThreshold * 0.75) {
      const remaining = autoCloseThreshold - tab.idleMinutes;
      if (remaining > 0) {
        badges += `<span class="tab-badge badge-doomed">closes in ${formatIdleTime(remaining)}</span>`;
      } else {
        badges += '<span class="tab-badge badge-doomed">closing...</span>';
      }
    }

    if (tab.pinned) badges += '<span class="tab-badge badge-pinned">pinned</span>';

    let idleTag = '';
    if (!tab.active && tab.idleMinutes > 0) {
      const cls = tab.idleMinutes < 30 ? 'idle-low' : tab.idleMinutes < 60*4 ? 'idle-med' : 'idle-high';
      idleTag = `<span class="tab-idle ${cls}">${formatIdleTime(tab.idleMinutes)}</span>`;
    }

    item.innerHTML = `
      <input type="checkbox" class="tab-checkbox" data-tab-id="${tab.id}" ${selectedTabs.has(tab.id) ? 'checked' : ''} ${tab.active ? 'disabled' : ''}>
      ${favicon}
      <div class="tab-info">
        <div class="tab-title">${esc(tab.title || 'Untitled')}</div>
        <div class="tab-meta">
          <span class="tab-domain">${esc(domain)}</span>
          ${idleTag}
          ${badges}
        </div>
      </div>
      <button class="tab-close" data-tab-id="${tab.id}" title="Close tab">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
          <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
        </svg>
      </button>
    `;

    const checkbox = item.querySelector('.tab-checkbox');
    checkbox.addEventListener('change', (e) => {
      e.stopPropagation();
      if (e.target.checked) { selectedTabs.add(tab.id); item.classList.add('selected'); }
      else { selectedTabs.delete(tab.id); item.classList.remove('selected'); }
      updateSelectedUI();
    });

    item.querySelector('.tab-close').addEventListener('click', (e) => {
      e.stopPropagation();
      closeSingleTab(tab.id, item);
    });

    item.addEventListener('click', (e) => {
      if (e.target.tagName !== 'INPUT' && !e.target.closest('.tab-close')) {
        chrome.tabs.update(tab.id, { active: true });
        chrome.windows.update(tab.windowId, { focused: true });
      }
    });

    container.appendChild(item);
  });
}

// ─── Render Groups ───────────────────────────────────────────

function renderGroupsList(groups) {
  lists.groups.innerHTML = '';

  groups.forEach((group, gi) => {
    const card = document.createElement('div');
    card.className = 'group-card';
    card.style.animationDelay = `${gi * 40}ms`;

    const iconHtml = group.favIconUrl
      ? `<img src="${esc(group.favIconUrl)}" onerror="this.parentElement.innerHTML='<svg width=\\'14\\' height=\\'14\\' viewBox=\\'0 0 24 24\\' fill=\\'none\\' stroke=\\'currentColor\\' stroke-width=\\'2\\'><circle cx=\\'12\\' cy=\\'12\\' r=\\'10\\'/></svg>'">`
      : `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/></svg>`;

    const sleepingCount = group.tabs.filter(t => t.discarded).length;
    const allSleeping = sleepingCount === group.tabs.length;

    // Build tab list HTML
    let tabListHtml = '';
    for (const t of group.tabs) {
      const tFav = t.favIconUrl
        ? `<img class="tab-favicon" src="${esc(t.favIconUrl)}" onerror="this.style.display='none'">`
        : '';
      tabListHtml += `<div class="group-tab-item">
        ${tFav}
        <span style="flex:1;overflow:hidden;text-overflow:ellipsis;">${esc(t.title || 'Untitled')}</span>
        <span class="tab-idle ${t.idleMinutes < 60 ? 'idle-med' : 'idle-high'}">${formatIdleTime(t.idleMinutes)}</span>
        ${t.discarded ? '<span class="tab-badge badge-sleeping">zzz</span>' : ''}
      </div>`;
    }

    card.innerHTML = `
      <div class="group-header">
        <div class="group-icon">${iconHtml}</div>
        <div class="group-info">
          <div class="group-domain">${esc(group.domain)}</div>
          <div class="group-meta">
            <span class="group-count">${group.tabCount} tab${group.tabCount > 1 ? 's' : ''}</span>
            <span class="group-idle">avg ${formatIdleTime(group.avgIdleMinutes)} idle</span>
            ${sleepingCount > 0 ? `<span class="tab-badge badge-sleeping">${sleepingCount} sleeping</span>` : ''}
          </div>
        </div>
        <div class="group-actions">
          ${!allSleeping ? `<button class="group-btn group-btn-sleep" data-action="sleep">Sleep</button>` : ''}
          <button class="group-btn group-btn-close" data-action="close">Close</button>
        </div>
      </div>
      <div class="group-tabs">${tabListHtml}</div>
    `;

    // Toggle expand
    card.querySelector('.group-header').addEventListener('click', (e) => {
      if (e.target.closest('.group-actions')) return;
      card.classList.toggle('expanded');
    });

    // Sleep group
    const sleepBtn = card.querySelector('[data-action="sleep"]');
    if (sleepBtn) {
      sleepBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const tabIds = group.tabs.filter(t => !t.discarded).map(t => t.id);
        chrome.runtime.sendMessage({ action: 'sleepGroup', tabIds }, () => {
          loadGroups();
          loadGroupsBadge();
        });
      });
    }

    // Close group
    card.querySelector('[data-action="close"]').addEventListener('click', (e) => {
      e.stopPropagation();
      const tabIds = group.tabs.map(t => t.id);
      chrome.runtime.sendMessage({ action: 'closeGroup', tabIds }, () => {
        card.style.opacity = '0';
        card.style.transform = 'translateX(30px)';
        card.style.transition = 'all 0.25s';
        setTimeout(() => {
          loadGroups();
          loadGroupsBadge();
        }, 250);
      });
    });

    lists.groups.appendChild(card);
  });
}

// ─── Render Closed Tabs ──────────────────────────────────────

function renderClosedTabList(tabs) {
  lists.closed.innerHTML = '';

  tabs.forEach((tab, index) => {
    const item = document.createElement('div');
    item.className = 'tab-item';
    item.style.animationDelay = `${Math.min(index * 15, 300)}ms`;

    const favicon = tab.favIconUrl
      ? `<img class="tab-favicon" src="${esc(tab.favIconUrl)}" onerror="this.outerHTML='${favPlaceholder()}'">`
      : favPlaceholder();

    let domain = '';
    try { domain = new URL(tab.url).hostname.replace('www.', ''); } catch(e) {}

    const closedAgo = formatIdleTime(Math.floor((Date.now() - tab.closedAt) / 60000));

    // Reason badge
    let reasonBadge = '';
    if (tab.reason === 'auto') reasonBadge = '<span class="reason-badge reason-auto">auto</span>';
    else if (tab.reason === 'group') reasonBadge = '<span class="reason-badge reason-group">group</span>';

    item.innerHTML = `
      ${favicon}
      <div class="tab-info">
        <div class="tab-title">${esc(tab.title || 'Untitled')}</div>
        <div class="tab-meta">
          <span class="tab-domain">${esc(domain)}</span>
          <span class="tab-idle idle-low">${closedAgo} ago</span>
          ${reasonBadge}
        </div>
      </div>
      <button class="tab-restore" data-index="${index}">Restore</button>
    `;

    item.querySelector('.tab-restore').addEventListener('click', (e) => {
      e.stopPropagation();
      chrome.runtime.sendMessage({ action: 'restoreTab', url: tab.url, index }, () => loadClosedTabs());
    });

    lists.closed.appendChild(item);
  });
}

// ─── Actions ─────────────────────────────────────────────────

function setupActions() {
  document.getElementById('btn-close-selected').addEventListener('click', () => {
    const tabIds = Array.from(selectedTabs);
    if (tabIds.length === 0) return;
    chrome.runtime.sendMessage({ action: 'closeTabs', tabIds }, () => {
      selectedTabs.clear();
      updateSelectedUI();
      loadAllTabs();
    });
  });

  document.getElementById('btn-sleep-selected').addEventListener('click', () => {
    const tabIds = Array.from(selectedTabs);
    if (tabIds.length === 0) return;
    chrome.runtime.sendMessage({ action: 'sleepTabs', tabIds }, () => {
      selectedTabs.clear();
      updateSelectedUI();
      loadAllTabs();
    });
  });

  document.getElementById('btn-close-all-inactive').addEventListener('click', () => {
    // Close tabs idle longer than sleep threshold (not everything)
    const sleepThreshold = currentSettings.sleepThresholdMinutes || 5;
    const tabIds = allTabsData
      .filter(t => !t.active && !t.isProtected && t.idleMinutes >= sleepThreshold)
      .map(t => t.id);
    if (tabIds.length === 0) return;
    chrome.runtime.sendMessage({ action: 'closeTabs', tabIds }, () => loadAllTabs());
  });

  document.getElementById('btn-sleep-all').addEventListener('click', () => {
    const tabIds = allTabsData
      .filter(t => !t.active && !t.isProtected && !t.isSleeping)
      .map(t => t.id);
    if (tabIds.length === 0) return;
    chrome.runtime.sendMessage({ action: 'sleepTabs', tabIds }, () => loadAllTabs());
  });
}

function updateSelectedUI() {
  const count = selectedTabs.size;
  const closeBtn = document.getElementById('btn-close-selected');
  const sleepBtn = document.getElementById('btn-sleep-selected');
  const closeAllBtn = document.getElementById('btn-close-all-inactive');
  const sleepAllBtn = document.getElementById('btn-sleep-all');

  document.getElementById('selected-count').textContent = count;
  document.getElementById('sleep-selected-count').textContent = count;

  closeBtn.style.display = count > 0 ? 'block' : 'none';
  sleepBtn.style.display = count > 0 ? 'block' : 'none';
  closeAllBtn.style.display = count > 0 ? 'none' : 'block';
  sleepAllBtn.style.display = count > 0 ? 'none' : 'block';
}

function closeSingleTab(tabId, element) {
  element.style.opacity = '0';
  element.style.transform = 'translateX(20px)';
  element.style.transition = 'all 0.2s';

  setTimeout(() => {
    chrome.runtime.sendMessage({ action: 'closeTabs', tabIds: [tabId] }, () => {
      selectedTabs.delete(tabId);
      loadAllTabs();
    });
  }, 200);
}

// ─── Settings ────────────────────────────────────────────────

function setupSettings() {
  const els = {
    autoClose: document.getElementById('auto-close-toggle'),
    autoCloseMin: document.getElementById('auto-close-select'),
    sleep: document.getElementById('sleep-toggle'),
    sleepMin: document.getElementById('sleep-select'),
    pinned: document.getElementById('pinned-toggle'),
    audible: document.getElementById('audible-toggle'),
    minTabs: document.getElementById('min-tabs-select'),
    domains: document.getElementById('domains-input')
  };

  const save = () => {
    const settings = {
      autoCloseEnabled: els.autoClose.checked,
      autoCloseMinutes: parseInt(els.autoCloseMin.value),
      sleepEnabled: els.sleep.checked,
      sleepThresholdMinutes: parseInt(els.sleepMin.value),
      groupSuggestionsEnabled: true,
      groupMinTabs: 2,
      pinnedProtected: els.pinned.checked,
      audibleProtected: els.audible.checked,
      minTabCount: parseInt(els.minTabs.value),
      protectedDomains: els.domains.value.split('\n').map(d => d.trim()).filter(Boolean),
      checkIntervalMinutes: 5
    };
    chrome.runtime.sendMessage({ action: 'saveSettings', settings });
  };

  [els.autoClose, els.sleep, els.pinned, els.audible].forEach(el => el.addEventListener('change', save));
  [els.autoCloseMin, els.sleepMin, els.minTabs].forEach(el => el.addEventListener('change', save));
  els.domains.addEventListener('blur', save);
}

function loadSettings() {
  chrome.runtime.sendMessage({ action: 'getSettings' }, (response) => {
    if (!response?.settings) return;
    const s = response.settings;

    document.getElementById('auto-close-toggle').checked = s.autoCloseEnabled;
    document.getElementById('auto-close-select').value = s.autoCloseMinutes;
    document.getElementById('sleep-toggle').checked = s.sleepEnabled;
    document.getElementById('sleep-select').value = s.sleepThresholdMinutes;
    document.getElementById('pinned-toggle').checked = s.pinnedProtected;
    document.getElementById('audible-toggle').checked = s.audibleProtected;
    document.getElementById('min-tabs-select').value = s.minTabCount;
    document.getElementById('domains-input').value = (s.protectedDomains || []).join('\n');
  });
}

// ─── Helpers ─────────────────────────────────────────────────

function formatIdleTime(minutes) {
  if (minutes < 1) return '<1m';
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;
  if (hours < 24) return mins > 0 ? `${hours}h${mins}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  return `${days}d`;
}

function esc(str) {
  if (!str) return '';
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

function favPlaceholder() {
  return '<div class="tab-favicon-placeholder"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/></svg></div>';
}
