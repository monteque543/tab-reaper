// Tab Reaper v2 — Background Service Worker
// 3-tier tab management:
//   Tier 1: Auto-close tabs idle > 24h
//   Tier 2: Sleep (discard) tabs idle > sleepThreshold to free RAM
//   Tier 3: Suggest domain groups that could be closed

const DEFAULT_SETTINGS = {
  // Tier 1: Auto-close
  autoCloseEnabled: true,
  autoCloseMinutes: 20, // 20 minutes

  // Tier 2: Sleep/Discard
  sleepEnabled: true,
  sleepThresholdMinutes: 5,

  // Tier 3: Group suggestions
  groupSuggestionsEnabled: true,
  groupMinTabs: 2,

  // Protection
  protectedDomains: [],
  pinnedProtected: true,
  audibleProtected: true,
  minTabCount: 3,

  // Check interval
  checkIntervalMinutes: 1
};

let tabActivity = {};

// ─── Lifecycle ───────────────────────────────────────────────

chrome.runtime.onInstalled.addListener(async () => {
  // Always apply latest defaults on install/update
  const stored = await chrome.storage.local.get('settings');
  const merged = { ...DEFAULT_SETTINGS, ...(stored.settings || {}), 
    // Force new defaults on update
    autoCloseMinutes: DEFAULT_SETTINGS.autoCloseMinutes,
    sleepThresholdMinutes: DEFAULT_SETTINGS.sleepThresholdMinutes,
    autoCloseEnabled: DEFAULT_SETTINGS.autoCloseEnabled,
    sleepEnabled: DEFAULT_SETTINGS.sleepEnabled
  };
  await chrome.storage.local.set({ settings: merged });
  await initializeExistingTabs();
  setupAlarm();
});

chrome.runtime.onStartup.addListener(async () => {
  await restoreActivity();
  await initializeExistingTabs();
  setupAlarm();
});

// ─── Alarm ───────────────────────────────────────────────────

async function setupAlarm() {
  const { settings } = await chrome.storage.local.get('settings');
  const interval = settings?.checkIntervalMinutes || DEFAULT_SETTINGS.checkIntervalMinutes;
  chrome.alarms.create('tabReaperCheck', { periodInMinutes: interval });
}

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== 'tabReaperCheck') return;
  const { settings } = await chrome.storage.local.get('settings');
  const s = settings || DEFAULT_SETTINGS;

  if (s.autoCloseEnabled) await autoCloseTabs(s);
  if (s.sleepEnabled) await sleepInactiveTabs(s);
  if (s.groupSuggestionsEnabled) await buildGroupSuggestions(s);
});

// ─── Activity Tracking ───────────────────────────────────────

async function initializeExistingTabs() {
  const tabs = await chrome.tabs.query({});
  const now = Date.now();
  for (const tab of tabs) {
    if (!tabActivity[tab.id]) {
      tabActivity[tab.id] = tab.active ? now : (now - 60000);
    }
  }
  await saveActivity();
}

chrome.tabs.onActivated.addListener(async (activeInfo) => {
  tabActivity[activeInfo.tabId] = Date.now();
  await saveActivity();
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo) => {
  if (changeInfo.status === 'complete' || changeInfo.url) {
    tabActivity[tabId] = Date.now();
    await saveActivity();
  }
});

chrome.tabs.onCreated.addListener(async (tab) => {
  tabActivity[tab.id] = Date.now();
  await saveActivity();
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  delete tabActivity[tabId];
  await saveActivity();
});

async function saveActivity() {
  await chrome.storage.local.set({ tabActivity });
}

async function restoreActivity() {
  if (Object.keys(tabActivity).length === 0) {
    const stored = await chrome.storage.local.get('tabActivity');
    if (stored.tabActivity) tabActivity = stored.tabActivity;
  }
}

// ─── Tier 1: Auto-Close (24h default) ───────────────────────

async function autoCloseTabs(settings) {
  const now = Date.now();
  const threshold = (settings.autoCloseMinutes || 1440) * 60 * 1000;
  const tabs = await chrome.tabs.query({});
  await restoreActivity();

  const candidates = [];
  for (const tab of tabs) {
    if (isTabProtected(tab, settings)) continue;
    if (tab.active) { tabActivity[tab.id] = now; continue; }
    const lastActive = tabActivity[tab.id] || (now - threshold - 1);
    if ((now - lastActive) >= threshold) candidates.push(tab);
  }

  const maxToClose = Math.max(0, tabs.length - (settings.minTabCount || 3));
  const toClose = candidates.slice(0, maxToClose);

  let closedCount = 0;
  for (const tab of toClose) {
    try {
      await saveClosedTab(tab, 'auto');
      await chrome.tabs.remove(tab.id);
      delete tabActivity[tab.id];
      closedCount++;
    } catch (e) {}
  }

  if (closedCount > 0) {
    await saveActivity();
    await chrome.storage.local.set({
      lastAutoClose: { count: closedCount, timestamp: Date.now() }
    });
  }
}

// ─── Tier 2: Sleep/Discard ───────────────────────────────────

async function sleepInactiveTabs(settings) {
  const now = Date.now();
  const sleepThreshold = (settings.sleepThresholdMinutes || 30) * 60 * 1000;
  const autoCloseThreshold = (settings.autoCloseMinutes || 1440) * 60 * 1000;
  const tabs = await chrome.tabs.query({});
  await restoreActivity();

  let sleptCount = 0;
  for (const tab of tabs) {
    if (isTabProtected(tab, settings)) continue;
    if (tab.active || tab.discarded) continue;

    const lastActive = tabActivity[tab.id] || now;
    const idleTime = now - lastActive;

    if (idleTime >= sleepThreshold && idleTime < autoCloseThreshold) {
      try {
        await chrome.tabs.discard(tab.id);
        sleptCount++;
      } catch (e) {}
    }
  }

  if (sleptCount > 0) {
    await chrome.storage.local.set({
      lastSleep: { count: sleptCount, timestamp: Date.now() }
    });
  }
}

// ─── Tier 3: Group Suggestions ───────────────────────────────

async function buildGroupSuggestions(settings) {
  const now = Date.now();
  const tabs = await chrome.tabs.query({});
  await restoreActivity();

  const domainGroups = {};

  for (const tab of tabs) {
    if (tab.active || isTabProtected(tab, settings) || !tab.url) continue;

    let domain;
    try { domain = new URL(tab.url).hostname.replace('www.', ''); } catch (e) { continue; }

    const lastActive = tabActivity[tab.id] || now;
    const idleMinutes = Math.floor((now - lastActive) / 60000);

    if (!domainGroups[domain]) {
      domainGroups[domain] = { domain, tabs: [], totalIdleMinutes: 0 };
    }
    domainGroups[domain].tabs.push({
      id: tab.id,
      title: tab.title,
      url: tab.url,
      favIconUrl: tab.favIconUrl,
      idleMinutes,
      discarded: tab.discarded
    });
    domainGroups[domain].totalIdleMinutes += idleMinutes;
  }

  const minTabs = settings.groupMinTabs || 2;
  const suggestions = Object.values(domainGroups)
    .filter(g => {
      if (g.tabs.length < minTabs) return false;
      const avgIdle = g.totalIdleMinutes / g.tabs.length;
      return avgIdle >= (settings.sleepThresholdMinutes || 30);
    })
    .map(g => ({
      domain: g.domain,
      tabCount: g.tabs.length,
      tabs: g.tabs,
      avgIdleMinutes: Math.floor(g.totalIdleMinutes / g.tabs.length),
      favIconUrl: g.tabs[0].favIconUrl
    }))
    .sort((a, b) => b.avgIdleMinutes - a.avgIdleMinutes);

  await chrome.storage.local.set({ groupSuggestions: suggestions });
}

// ─── Protection ──────────────────────────────────────────────

function isTabProtected(tab, settings) {
  if (settings.pinnedProtected && tab.pinned) return true;
  if (settings.audibleProtected && tab.audible) return true;
  // Protect extension pages and chrome://extensions, but allow chrome://newtab etc.
  if (tab.url && tab.url.startsWith('chrome-extension://')) return true;
  if (tab.url && tab.url.startsWith('chrome://extensions')) return true;
  if (settings.protectedDomains?.length > 0 && tab.url) {
    try {
      const domain = new URL(tab.url).hostname;
      if (settings.protectedDomains.some(d => domain.includes(d))) return true;
    } catch (e) {}
  }
  return false;
}

// ─── Closed Tab History ──────────────────────────────────────

async function saveClosedTab(tab, reason = 'manual') {
  const { closedTabs = [] } = await chrome.storage.local.get('closedTabs');
  closedTabs.unshift({
    url: tab.url, title: tab.title, favIconUrl: tab.favIconUrl,
    closedAt: Date.now(), reason
  });
  await chrome.storage.local.set({ closedTabs: closedTabs.slice(0, 100) });
}

// ─── Message Handler ─────────────────────────────────────────

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {

  if (message.action === 'getAllTabsActivity') {
    (async () => {
      const tabs = await chrome.tabs.query({});
      const now = Date.now();
      const { settings } = await chrome.storage.local.get('settings');
      const s = settings || DEFAULT_SETTINGS;
      await restoreActivity();

      const tabsWithActivity = tabs.map(tab => {
        let lastActive;
        if (tab.active) {
          lastActive = now;
        } else if (tabActivity[tab.id]) {
          lastActive = tabActivity[tab.id];
        } else {
          // Unknown tabs default to 1 min ago (just installed / service worker restarted)
          lastActive = now - 60000;
          tabActivity[tab.id] = lastActive;
        }
        return {
          ...tab,
          lastActive,
          idleMinutes: tab.active ? 0 : Math.floor((now - lastActive) / 60000),
          isProtected: isTabProtected(tab, s),
          isSleeping: tab.discarded || false
        };
      });
      await saveActivity();
      tabsWithActivity.sort((a, b) => a.lastActive - b.lastActive);
      sendResponse({ tabs: tabsWithActivity, settings: s });
    })();
    return true;
  }

  if (message.action === 'getGroupSuggestions') {
    (async () => {
      // Always rebuild fresh when popup asks
      const { settings } = await chrome.storage.local.get('settings');
      await buildGroupSuggestions(settings || DEFAULT_SETTINGS);
      const { groupSuggestions = [] } = await chrome.storage.local.get('groupSuggestions');
      sendResponse({ groups: groupSuggestions });
    })();
    return true;
  }

  if (message.action === 'closeGroup') {
    (async () => {
      for (const tabId of message.tabIds) {
        try {
          const tab = await chrome.tabs.get(tabId);
          await saveClosedTab(tab, 'group');
          await chrome.tabs.remove(tabId);
        } catch (e) {}
      }
      sendResponse({ success: true });
    })();
    return true;
  }

  if (message.action === 'sleepGroup') {
    (async () => {
      for (const tabId of message.tabIds) {
        try { await chrome.tabs.discard(tabId); } catch (e) {}
      }
      sendResponse({ success: true });
    })();
    return true;
  }

  if (message.action === 'closeTabs') {
    (async () => {
      for (const tabId of message.tabIds) {
        try {
          const tab = await chrome.tabs.get(tabId);
          await saveClosedTab(tab, 'manual');
          await chrome.tabs.remove(tabId);
        } catch (e) {}
      }
      sendResponse({ success: true });
    })();
    return true;
  }

  if (message.action === 'sleepTabs') {
    (async () => {
      for (const tabId of message.tabIds) {
        try { await chrome.tabs.discard(tabId); } catch (e) {}
      }
      sendResponse({ success: true });
    })();
    return true;
  }

  if (message.action === 'getClosedTabs') {
    (async () => {
      const { closedTabs = [] } = await chrome.storage.local.get('closedTabs');
      sendResponse({ tabs: closedTabs });
    })();
    return true;
  }

  if (message.action === 'restoreTab') {
    (async () => {
      chrome.tabs.create({ url: message.url });
      const { closedTabs = [] } = await chrome.storage.local.get('closedTabs');
      const updated = closedTabs.filter((_, i) => i !== message.index);
      await chrome.storage.local.set({ closedTabs: updated });
      sendResponse({ success: true });
    })();
    return true;
  }

  if (message.action === 'saveSettings') {
    (async () => {
      await chrome.storage.local.set({ settings: message.settings });
      setupAlarm();
      sendResponse({ success: true });
    })();
    return true;
  }

  if (message.action === 'getSettings') {
    (async () => {
      const { settings } = await chrome.storage.local.get('settings');
      sendResponse({ settings: settings || DEFAULT_SETTINGS });
    })();
    return true;
  }
});

// Initialize on load
restoreActivity().then(() => initializeExistingTabs());
