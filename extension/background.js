importScripts("shared/settings.js", "shared/protocol.js");

const Protocol = globalThis.GhostPiPProtocol;
const HOST_NAME = "app.ghostpip.engine";
const GENERIC_SITE = { siteId: "generic", site: { video: null, chatPopoutUrl: null } };
const DEFAULT_ENGINE = {
  connected: false,
  installed: false,
  engineVersion: null,
  elevated: null,
  hotkeyErrors: [],
  protocolMismatch: false,
  errorReason: null,
};
const MEDIA_ACTIONS = [
  "PLAY_PAUSE", "SEEK", "SEEK_TO", "JUMP_LIVE", "VOLUME", "SET_VOLUME", "TOGGLE_MUTE", "PREV_ITEM", "NEXT_ITEM",
];

let settingsQueue = Promise.resolve();
let pipQueue = Promise.resolve();
let reviewPromptQueue = Promise.resolve();
let sitesPromise = null;
let nativePort = null;
let portGen = 0;
let engineAllowed = false;
let engineInstalled = false;
let enginePeekActive = false;
let engineHostMissing = false;
let reconnectAttempt = 0;
let lastEngineJson = null;
// Volatile only. Session/local storage must not become a foreground-app log.
let activeProfile = null;
let lastNonBrowserApp = null;
let lastAppRequest = null;

function isPopup(sender) {
  return sender?.url?.split(/[?#]/, 1)[0] === chrome.runtime.getURL("popup/popup.html");
}

function setActiveProfile(next) {
  if (activeProfile?.ruleId === next?.ruleId && activeProfile?.preset === next?.preset) return;
  activeProfile = next;
  // Only send the preset to PiP renderers. The popup reads the rule ID via GET_STATE.
  const update = { type: "PROFILE_PRESET_CHANGED", preset: next?.preset ?? null };
  chrome.runtime.sendMessage?.(update).catch(() => {});
  queuePip((pip) => {
    for (const entry of Object.values(pip)) {
      if (entry.kind === "document") sendTab(entry.tabId, update);
    }
  });
}

function finishLastApp(ok, process = null) {
  if (!lastAppRequest) return;
  clearTimeout(lastAppRequest.timer);
  lastNonBrowserApp = process;
  lastAppRequest.resolve({ ok, process });
  lastAppRequest = null;
}

function resetProfileState() {
  finishLastApp(false);
  lastNonBrowserApp = null;
  setActiveProfile(null);
}

async function requestLastApp(_msg, sender) {
  if (!isPopup(sender)) return { ok: false, process: null };
  await ready();
  if (!engineAllowed || !nativePort?.__gotHello) return { ok: false, process: null };
  if (lastAppRequest) return lastAppRequest.promise;
  // Old protocol-v1 hosts may ignore this optional request.
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  lastAppRequest = { promise, resolve, timer: setTimeout(() => finishLastApp(false), 2000) };
  if (!postToEngine({ v: 1, type: "REQUEST_LAST_APP" })) finishLastApp(false);
  return promise;
}

const lastFramesByTab = new Map();
const lastSubtitlesByTab = new Map();
const lastMediaStateByTab = new Map();
const senderStreamPorts = new Map();
let receiverPortSeq = 0;
const receiverStreamPorts = new Map();

const popupPipBySource = new Map();
const sourceByPopupWindow = new Map();
const sourceByPopupTab = new Map();
let popupMapsLoaded = null;

function loadPopupMaps() {
  popupMapsLoaded ??= chrome.storage.session
    .get("popupPips")
    .then(({ popupPips }) => {
      for (const [src, info] of Object.entries(popupPips || {})) {
        const sourceTabId = Number(src);
        if (!Number.isInteger(sourceTabId) || !info) continue;
        popupPipBySource.set(sourceTabId, info);
        if (info.popupWindowId != null) sourceByPopupWindow.set(info.popupWindowId, sourceTabId);
        if (info.popupTabId != null) sourceByPopupTab.set(info.popupTabId, sourceTabId);
      }
    })
    .catch(() => {});
  return popupMapsLoaded;
}

function persistPopupMaps() {
  return chrome.storage.session.set({ popupPips: Object.fromEntries(popupPipBySource) }).catch(() => {});
}

function setPopupTab(sourceTabId, popupTabId) {
  const info = popupPipBySource.get(sourceTabId);
  if (!info || info.popupTabId === popupTabId) return;
  info.popupTabId = popupTabId;
  sourceByPopupTab.set(popupTabId, sourceTabId);
  persistPopupMaps();
}

function isPopupPlayer(sender) {
  return sender.url?.split("?")[0] === chrome.runtime.getURL("player/player.html");
}

function canFramePopupChat(sourceTabId, sender) {
  const info = popupPipBySource.get(sourceTabId);
  return Boolean(info?.chatUrl && info.popupTabId === sender.tab?.id && isPopupPlayer(sender));
}

function ready() {
  return startup;
}

chrome.storage.onChanged?.addListener((changes, area) => {
  if (area === "local" && changes.settings) {
    reconcileAllSitesScripts();
    return;
  }
  if (area !== "session") return;
  if (changes.engine && Boolean(changes.engine.oldValue?.connected) !== Boolean(changes.engine.newValue?.connected)) {
    broadcastEngineState(Boolean(changes.engine.newValue?.connected));
  }
});

function sendTab(tabId, msg) {
  if (!Number.isFinite(tabId)) return Promise.resolve(null);
  return chrome.tabs.sendMessage(tabId, { v: 1, ...msg }).catch(() => null);
}

const sameIds = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

// Session rules survive worker restarts. Reconcile them from live sessions inside pipQueue.
async function syncChatFraming(pip) {
  const dnr = chrome.declarativeNetRequest;
  if (!dnr) return;
  const chats = Object.values(pip).filter((p) =>
    engineAllowed && (p.kind === "document" || p.kind === "popup") && p.chatVisible,
  );
  const ids = chats.map((p) => p.tabId).sort((a, b) => a - b);
  const rules = await dnr.getSessionRules();
  // Document PiP subframes can lack the opener's tab ID. A popup has its own regular tab.
  const hasDocument = chats.some((p) => p.kind === "document");
  const addRules = ids.length
    ? Protocol.chatFramingRules(chrome.runtime.id, ids).filter((r) => hasDocument || r.condition.tabIds)
    : [];
  const expected = new Map(addRules.map((r) => [r.id, r.condition]));
  if (rules.length === addRules.length && rules.every(({ id, condition }) => {
    const next = expected.get(id);
    return next && sameIds(condition.tabIds ?? [], next.tabIds ?? []) &&
      sameIds(condition.initiatorDomains ?? [], next.initiatorDomains ?? []);
  })) return;
  await dnr.updateSessionRules({ removeRuleIds: rules.map((r) => r.id), addRules });
}

function isNormalWebTab(tab) {
  return Boolean(tab && tab.id != null && !sourceByPopupTab.has(tab.id) && (!tab.url || /^https?:/i.test(tab.url)));
}

function parseReceiverSourceId(portName) {
  if (typeof portName !== "string" || !portName.startsWith("ghostpip-receiver:")) return null;
  const n = Number(portName.slice("ghostpip-receiver:".length));
  return Number.isFinite(n) ? n : null;
}

// The source only captures frames while someone is watching them.
function notifySenderReceivers(sourceTabId) {
  const senderPort = senderStreamPorts.get(sourceTabId);
  if (!senderPort) return;
  let active = false;
  let needsFrames = false;
  for (const rp of receiverStreamPorts.values()) {
    if (rp.sourceTabId !== sourceTabId || !rp.visible) continue;
    active = true;
    if (!rp.rtcReady) needsFrames = true;
  }
  if (senderPort.__receiversActive === active && senderPort.__needsFrames === needsFrames) return;
  senderPort.__receiversActive = active;
  senderPort.__needsFrames = needsFrames;
  try {
    senderPort.postMessage({ type: "RECEIVERS", active, needsFrames });
  } catch {}
}

function removeReceiver(portId) {
  const entry = receiverStreamPorts.get(portId);
  if (!entry) return;
  receiverStreamPorts.delete(portId);
  const { sourceTabId } = entry;
  try {
    senderStreamPorts.get(sourceTabId)?.postMessage({ type: "RTC_CLOSE", portId });
  } catch {}
  notifySenderReceivers(sourceTabId);
}

function forgetReceiversInTab(tabId) {
  if (!Number.isInteger(tabId)) return;
  for (const [portId, entry] of receiverStreamPorts) {
    if (entry.receiverTabId === tabId) removeReceiver(portId);
  }
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.sender?.id !== chrome.runtime.id) return;
  if (port.name === "ghostpip-sender") {
    const sourceTabId = port.sender?.tab?.id;
    if (!Number.isFinite(sourceTabId)) return;
    senderStreamPorts.set(sourceTabId, port);
    notifySenderReceivers(sourceTabId);
    // A receiver can reconnect before its sender when the worker restarts.
    for (const [portId, rp] of receiverStreamPorts) {
      if (rp.sourceTabId !== sourceTabId) continue;
      try {
        port.postMessage({ type: "RTC_INIT", portId });
      } catch {}
    }
    port.onMessage.addListener((msg) => {
      if (!msg || senderStreamPorts.get(sourceTabId) !== port) return;
      const taggedOut = { ...msg, sourceTabId };
      if (msg.type === "FRAME" && msg.dataUrl) {
        lastFramesByTab.set(sourceTabId, taggedOut);
      } else if (msg.type === "SUBTITLE") {
        const text = typeof msg.text === "string" ? msg.text : "";
        lastSubtitlesByTab.set(sourceTabId, text);
      } else if (msg.type === "MEDIA_STATE" && msg.state) {
        lastMediaStateByTab.set(sourceTabId, msg.state);
      }
      if (msg.portId) {
        const target = receiverStreamPorts.get(msg.portId);
        if (target?.sourceTabId !== sourceTabId) return;
        try {
          target.port.postMessage(taggedOut);
        } catch {}
        return;
      }
      for (const rp of receiverStreamPorts.values()) {
        if (msg.type === "FRAME" && (!rp.visible || rp.rtcReady)) continue;
        if (rp.sourceTabId === sourceTabId) {
          try {
            rp.port.postMessage(taggedOut);
          } catch {}
        }
      }
    });
    port.onDisconnect.addListener(() => {
      if (senderStreamPorts.get(sourceTabId) === port) {
        senderStreamPorts.delete(sourceTabId);
        if ([...receiverStreamPorts.values()].some((rp) => rp.sourceTabId === sourceTabId)) {
          sendTab(sourceTabId, { type: "INTAB_RECONNECT_SENDER" });
        }
      }
    });
  } else if (port.name === "ghostpip-receiver" || port.name?.startsWith("ghostpip-receiver:")) {
    const portId = ++receiverPortSeq;
    const parsedSrcId = parseReceiverSourceId(port.name);
    const receiverTabId = port.sender?.tab?.id;
    if (
      Number.isFinite(parsedSrcId) &&
      Number.isFinite(receiverTabId) &&
      isPopupPlayer(port.sender)
    ) {
      sourceByPopupTab.set(receiverTabId, parsedSrcId);
      if (popupPipBySource.get(parsedSrcId)?.popupTabId == null) setPopupTab(parsedSrcId, receiverTabId);
    }
    // Disconnecting locally does not fire onDisconnect on this side of a Chrome port.
    forgetReceiversInTab(receiverTabId);
    const entry = {
      port, receiverTabId,
      sourceTabId: parsedSrcId ?? sourceByPopupTab.get(receiverTabId) ?? null,
      visible: false,
      rtcReady: false,
    };
    receiverStreamPorts.set(portId, entry);

    const sendInitialSnapshot = (srcId) => {
      if (!Number.isFinite(srcId)) return;
      const cachedFrame = lastFramesByTab.get(srcId);
      if (cachedFrame) {
        try {
          port.postMessage(cachedFrame);
        } catch {}
      }
      const cachedSub = lastSubtitlesByTab.get(srcId);
      if (cachedSub) {
        try {
          port.postMessage({ type: "SUBTITLE", text: cachedSub, sourceTabId: srcId });
        } catch {}
      }
      const cachedMedia = lastMediaStateByTab.get(srcId);
      if (cachedMedia) {
        try {
          port.postMessage({ type: "MEDIA_STATE", state: cachedMedia, sourceTabId: srcId });
        } catch {}
      }
    };

    const initialTarget = entry.sourceTabId ?? sourceByPopupTab.get(receiverTabId);
    if (Number.isFinite(initialTarget)) {
      sendInitialSnapshot(initialTarget);
      notifySenderReceivers(initialTarget);
    }

    port.onMessage.addListener((msg) => {
      if (!msg || !receiverStreamPorts.has(portId)) return;
      const prevTarget = entry.sourceTabId ?? sourceByPopupTab.get(receiverTabId);
      if (Number.isFinite(msg.sourceTabId) && entry.sourceTabId !== msg.sourceTabId) {
        entry.sourceTabId = msg.sourceTabId;
        sendInitialSnapshot(entry.sourceTabId);
      }
      const targetSrcId = entry.sourceTabId ?? sourceByPopupTab.get(receiverTabId);
      if (Number.isFinite(targetSrcId) && entry.sourceTabId == null) {
        entry.sourceTabId = targetSrcId;
      }
      if (msg.type === "RECEIVER_STATE") {
        entry.visible = msg.visible !== false;
        entry.rtcReady = msg.rtcReady === true;
        if (Number.isFinite(prevTarget) && prevTarget !== targetSrcId) notifySenderReceivers(prevTarget);
        if (Number.isFinite(targetSrcId)) notifySenderReceivers(targetSrcId);
        return;
      }
      if (Number.isFinite(prevTarget) && prevTarget !== targetSrcId) notifySenderReceivers(prevTarget);
      if (Number.isFinite(targetSrcId)) notifySenderReceivers(targetSrcId);
      const tagged = { ...msg, portId, sourceTabId: targetSrcId };
      const senderPort = Number.isFinite(targetSrcId) ? senderStreamPorts.get(targetSrcId) : null;
      if (senderPort) {
        try {
          senderPort.postMessage(tagged);
        } catch {}
      } else if (Number.isFinite(targetSrcId)) {
        sendTab(targetSrcId, { type: "INTAB_RECONNECT_SENDER" });
      }
    });
    port.onDisconnect.addListener(() => removeReceiver(portId));
  }
});

function postToEngine(msg) {
  if (!nativePort?.__gotHello) return false;
  try {
    nativePort.postMessage(msg);
    return true;
  } catch {
    return false;
  }
}

function syncEngineSessionState(pip = null) {
  if (!pip) return queuePip(syncEngineSessionState);
  postToEngine({
    v: 1,
    type: "SESSION_STATE",
    active: Object.values(pip).some((entry) => !entry.lostReason),
  });
}

async function broadcastPeekState(active) {
  if (!chrome.tabs?.query) return;
  try {
    const tabs = await chrome.tabs.query({});
    for (const t of tabs) {
      if (t.id != null) {
        sendTab(t.id, { type: "PEEK_STATE", active: Boolean(active) });
      }
    }
  } catch {}
}

async function broadcastEngineState(connected) {
  if (!chrome.tabs?.query) return;
  try {
    const tabs = await chrome.tabs.query({});
    for (const t of tabs) {
      if (t.id != null) {
        sendTab(t.id, { type: "ENGINE_STATE", connected: Boolean(connected) });
      }
    }
  } catch {}
}

function getDocPipStatus(pip) {
  const docEntry = Object.values(pip || {}).find((e) => e && e.kind === "document");
  return {
    hasActiveDocPip: Boolean(docEntry),
    docPipTabId: docEntry ? (docEntry.sourceTabId ?? docEntry.tabId) : null,
  };
}

async function broadcastPipSessionsChanged(pip) {
  if (!chrome.tabs?.query) return;
  const status = getDocPipStatus(pip);
  try {
    const tabs = await chrome.tabs.query({});
    for (const t of tabs) {
      if (t.id != null && !sourceByPopupTab.has(t.id)) {
        sendTab(t.id, { type: "PIP_SESSIONS_CHANGED", ...status });
      }
    }
  } catch {}
}

function updateSettings(mutator) {
  const run = settingsQueue.then(async () => {
    const { settings } = await chrome.storage.local.get("settings");
    const current = GhostPiPSettings.merge(settings);
    const res = mutator(current);
    if (res.ok) {
      await chrome.storage.local.set({ settings: res.settings });
      engineAllowed = res.settings.enabled;
      postToEngine({ v: 1, type: "STATE", settings: res.settings });
      if (!engineAllowed) {
        disconnectEngine();
        await closeAllPopupPips();
        await clearPipSessions();
      } else if (!current.enabled) {
        retryEngine();
      } else if (!nativePort) {
        connectEngine();
      }
      if ((current.peek.enabled || enginePeekActive) &&
          (!res.settings.enabled || (!res.settings.peek.enabled && activeProfile?.preset !== "fps"))) {
        enginePeekActive = false;
        broadcastPeekState(false);
      }
      if (current.allSites !== res.settings.allSites) reconcileAllSitesScripts();
    }
    return res;
  });
  settingsQueue = run.catch(() => {});
  return run;
}

// floatLayout has one writer; pages send partial patches that land here in order.
function updateFloatLayout(mutator) {
  const run = settingsQueue.then(async () => {
    const { floatLayout } = await chrome.storage.local.get("floatLayout");
    const current = Protocol.sanitizeLayout(floatLayout);
    const next = mutator(current);
    if (!next) return current;
    const sanitized = Protocol.sanitizeLayout(next);
    if (JSON.stringify(sanitized) !== JSON.stringify(floatLayout ?? null)) {
      await chrome.storage.local.set({ floatLayout: sanitized });
    }
    return sanitized;
  });
  settingsQueue = run.catch(() => {});
  return run;
}

async function hasAllSitesPermission() {
  return chrome.permissions.contains({ origins: [...Protocol.ALL_SITES_ORIGINS] }).catch(() => false);
}

function supportedSiteMatches() {
  return chrome.runtime.getManifest().host_permissions;
}

async function reconcileAllSitesScripts() {
  if (!chrome.scripting?.registerContentScripts) return;
  const [{ settings }, granted, registered] = await Promise.all([
    chrome.storage.local.get("settings"),
    hasAllSitesPermission(),
    chrome.scripting.getRegisteredContentScripts({ ids: [Protocol.ALL_SITES_SCRIPT_ID] }).catch(() => []),
  ]);
  const want = granted && GhostPiPSettings.merge(settings).allSites;
  if (want) {
    const script = {
      id: Protocol.ALL_SITES_SCRIPT_ID,
      matches: [...Protocol.ALL_SITES_ORIGINS],
      excludeMatches: supportedSiteMatches(),
      js: [...Protocol.CONTENT_JS],
      css: [...Protocol.CONTENT_CSS],
      runAt: "document_idle",
      persistAcrossSessions: true,
    };
    // Persistent registrations from older versions lack navigation.js and the new host exclusions.
    const previous = registered[0];
    if (!previous) {
      await chrome.scripting.registerContentScripts([script]).catch(() => {});
    } else if (
      previous.js?.join() !== script.js.join() ||
      previous.excludeMatches?.length !== script.excludeMatches.length ||
      script.excludeMatches.some((host) => !previous.excludeMatches.includes(host))
    ) {
      await chrome.scripting.updateContentScripts([script]).catch(() => {});
    }
  } else if (registered.length > 0) {
    await chrome.scripting.unregisterContentScripts({ ids: [Protocol.ALL_SITES_SCRIPT_ID] }).catch(() => {});
  }
}

// Count opens and claim the card in the same queue, even across concurrent popups.
function queueReviewPrompt(task) {
  const run = reviewPromptQueue.then(task);
  reviewPromptQueue = run.catch(() => {});
  return run;
}

function queuePip(task) {
  const run = pipQueue.then(async () => {
    const { pip = {} } = await chrome.storage.session.get("pip");
    return task(pip);
  });
  pipQueue = run.catch(() => {});
  return run;
}

function clearPipSessions() {
  return queuePip(async () => {
    await chrome.storage.session.set({ pip: {} });
    broadcastPipSessionsChanged({});
    await syncChatFraming({});
  });
}

function updatePipEntry(tabId, mutator, afterSave) {
  return queuePip(async (pip) => {
    const prev = pip[tabId];
    const next = mutator(prev);
    const prevDocId = getDocPipStatus(pip).docPipTabId;
    if (next) pip[tabId] = next;
    else delete pip[tabId];
    if (prev && prev === next) return { saved: prev, pip, wasPresent: true };
    if (prev || next) await chrome.storage.session.set({ pip });
    const nextDocId = getDocPipStatus(pip).docPipTabId;
    if (prevDocId !== nextDocId) {
      broadcastPipSessionsChanged(pip);
    }
    await afterSave?.(next, pip);
    return { saved: next, pip, wasPresent: prev !== undefined };
  });
}

function postPipOpened(saved, pip, pipBounds) {
  const msg = Protocol.buildPipOpenedEngineMsg(saved, pip, pipBounds);
  return msg ? postToEngine(msg) : false;
}

function pipChanged(tabId, entry) {
  return updatePipEntry(tabId, () => engineAllowed ? entry : null, async (saved, pip) => {
    if (saved && !nativePort) connectEngine();
    // A new port replays the latest snapshot once, in this same queue.
    const port = nativePort;
    if (port?.__synced) {
      if (saved) {
        const { pipBounds } = await chrome.storage.local.get("pipBounds").catch(() => ({}));
        if (port === nativePort) postPipOpened(saved, pip, pipBounds);
      } else {
        postToEngine({ v: 1, type: "PIP_CLOSED", tabId });
      }
      if (port === nativePort) syncEngineSessionState(pip);
    }
    await syncChatFraming(pip);
  });
}

async function closePopupPipForSource(sourceTabId, { notifySource = false } = {}) {
  const info = popupPipBySource.get(sourceTabId);
  if (!info) return;
  popupPipBySource.delete(sourceTabId);
  lastFramesByTab.delete(sourceTabId);
  lastSubtitlesByTab.delete(sourceTabId);
  lastMediaStateByTab.delete(sourceTabId);
  if (info.popupWindowId != null) sourceByPopupWindow.delete(info.popupWindowId);
  if (info.popupTabId != null) sourceByPopupTab.delete(info.popupTabId);
  await persistPopupMaps();
  if (info.popupTabId != null) {
    await pipChanged(info.popupTabId, null);
  }
  if (info.popupWindowId != null) {
    await chrome.windows?.remove?.(info.popupWindowId).catch(() => {});
  }
  if (notifySource) {
    sendTab(sourceTabId, { type: "POPUP_PIP_CLOSED" });
  }
}

async function closeAllPopupPips() {
  const sources = [...popupPipBySource.keys()];
  for (const srcId of sources) {
    await closePopupPipForSource(srcId, { notifySource: true });
  }
}

function setEngineState(engine) {
  const json = JSON.stringify(engine);
  if (json === lastEngineJson) return;
  lastEngineJson = json;
  chrome.storage.session.set({ engine }).catch(() => {});
}

function setEngineInstalled(installed) {
  if (engineInstalled === installed) return;
  engineInstalled = installed;
  chrome.storage.local.set({ engineInstalled: installed }).catch(() => {});
}

function onHello(msg) {
  setEngineInstalled(true);
  if (msg.v !== 1) {
    disconnectEngine("protocol_mismatch");
    setHostMissing(true);
    return;
  }
  if (nativePort && !nativePort.__gotHello) {
    nativePort.__gotHello = true;
    syncNewPort(nativePort);
    startPing();
  }
  reconnectAttempt = 0;
  setHostMissing(false);
  setEngineState({
    connected: true,
    installed: true,
    engineVersion: typeof msg.engineVersion === "string" ? msg.engineVersion : null,
    elevated: typeof msg.elevated === "boolean" ? msg.elevated : null,
    hotkeyErrors: Array.isArray(msg.hotkeyErrors) ? msg.hotkeyErrors.map(String) : [],
    protocolMismatch: false,
    errorReason: null,
  });
}

function onEngineMessage(msg) {
  if (msg?.type === "HELLO") return onHello(msg);
  if (!Protocol.isEngineMessage(msg)) return;
  if (!engineAllowed && msg.intent !== "EMERGENCY_RELEASE") return { ok: false, disabled: true };
  switch (msg.type) {
    case "ACTIVE_PROFILE": {
      if (msg.ruleId === null && msg.preset === null) return setActiveProfile(null);
      if (typeof msg.ruleId !== "string" || !msg.ruleId.trim() || msg.ruleId.length > 120 ||
          typeof msg.preset !== "string" || !(msg.preset === "hide" || Object.hasOwn(GhostPiPSettings.PRESETS, msg.preset))) return;
      setActiveProfile({ ruleId: msg.ruleId, preset: msg.preset, process: GhostPiPSettings.normalizeProcess(msg.process) });
      break;
    }
    case "LAST_APP": {
      if (!lastAppRequest) return;
      const name = GhostPiPSettings.normalizeProcess(msg.process);
      const valid = name && !/^(chrome|msedge|whale|brave)(\.exe)?$/.test(name);
      finishLastApp(msg.process === null || Boolean(valid), valid ? name : null);
      break;
    }
    case "INTENT": {
      if (msg.intent === "SET_HOME" && typeof msg.corner === "string") {
        updateSettings((s) => GhostPiPSettings.patch(s, { dodge: { home: msg.corner } }));
      } else if (msg.intent === "SET_OPACITY" && Number.isFinite(msg.opacity)) {
        updateSettings((s) => GhostPiPSettings.patch(s, { opacity: msg.opacity }));
      } else if (msg.intent === "TOGGLE_PIP_CHAT") {
        chrome.storage.session
          .get("pip")
          .then(({ pip = {} }) => {
            const ids = Object.keys(pip).map(Number).filter(Number.isFinite);
            if (ids.length) {
              const targetId = Number.isFinite(msg.tabId) && pip[msg.tabId] ? msg.tabId : null;
              if (targetId != null) {
                sendTab(targetId, { type: "PIP_TOGGLE_CHAT" });
              } else {
                for (const id of ids) sendTab(id, { type: "PIP_TOGGLE_CHAT" });
              }
            } else if (chrome.tabs?.query) {
              chrome.tabs
                .query({})
                .then((tabs) => {
                  for (const t of tabs) {
                    if (isNormalWebTab(t)) {
                      sendTab(t.id, { type: "PIP_TOGGLE_CHAT" });
                    }
                  }
                })
                .catch(() => {});
            }
          })
          .catch(() => {});
      } else if (msg.intent === "MEDIA_VOLUME") {
        executeMediaAction("VOLUME", {
          deltaVolume: Number(msg.delta) || 0,
          tabId: Number.isFinite(msg.tabId) ? msg.tabId : null,
        });
      } else {
        return dispatchIntent(msg.intent, msg);
      }
      break;
    }
    case "PEEK_STATE": {
      enginePeekActive = Boolean(msg.active);
      broadcastPeekState(enginePeekActive);
      break;
    }
    case "PIP_BOUND":
    case "PIP_LOST": {
      if (!Number.isInteger(msg.tabId)) return;
      const bound = msg.type === "PIP_BOUND";
      const lostReason = bound ? null : (typeof msg.reason === "string" && msg.reason) || "unknown";
      const port = nativePort;
      return updatePipEntry(
        msg.tabId,
        (prev) => prev && nativePort === port ? { ...prev, bound, lostReason } : prev,
        (saved, pip) => {
          if (!saved || nativePort !== port || !port?.__gotHello) return;
          if (saved.kind === "native") sendTab(msg.tabId, { type: "PIP_BINDING", bound });
          if (saved.kind === "document" && activeProfile) {
            sendTab(msg.tabId, { type: "PROFILE_PRESET_CHANGED", preset: bound ? activeProfile.preset : null });
          }
          syncEngineSessionState(pip);
        },
      );
    }
    case "PIP_BOUNDS": {
      if (Number.isFinite(msg.x) && Number.isFinite(msg.y) && Number.isFinite(msg.w) && Number.isFinite(msg.h)) {
        const bounds = {
          x: Math.round(msg.x),
          y: Math.round(msg.y),
          w: Math.round(msg.w),
          h: Math.round(msg.h),
          kind: typeof msg.kind === "string" ? msg.kind : "document",
        };
        chrome.storage.local.set({ pipBounds: bounds }).catch(() => {});
        if (bounds.kind === "document" || bounds.kind === "popup") {
          chrome.storage.session
            .get("pip")
            .then(({ pip = {} }) => {
              const entry = Number.isFinite(msg.tabId) ? pip[msg.tabId] : null;
              const dpr = Protocol.isDpr(entry?.dpr) ? entry.dpr : 1;
              const cssW = Math.round(bounds.w / dpr);
              if (cssW < Protocol.LAYOUT.MIN_WIDTH || cssW > Protocol.LAYOUT.MAX_WIDTH) return;
              return updateFloatLayout((cur) =>
                Math.abs((cur.pipWidth ?? 0) - cssW) > 1 ? { ...cur, pipWidth: cssW } : null,
              );
            })
            .catch(() => {});
        }
      }
      break;
    }
    case "PIP_HOVER": {
      const hovered = Boolean(msg.hovered);
      if (Number.isFinite(msg.tabId) && msg.tabId >= 0) {
        sendTab(msg.tabId, { type: "PIP_HOVER", hovered });
      } else {
        chrome.storage.session
          .get("pip")
          .then(({ pip = {} }) => {
            const ids = Object.keys(pip).map(Number).filter(Number.isFinite);
            if (ids.length) {
              for (const id of ids) sendTab(id, { type: "PIP_HOVER", hovered });
            } else if (chrome.tabs?.query) {
              chrome.tabs
                .query({})
                .then((tabs) => {
                  for (const t of tabs) {
                    if (isNormalWebTab(t)) {
                      sendTab(t.id, { type: "PIP_HOVER", hovered });
                    }
                  }
                })
                .catch(() => {});
            }
          })
          .catch(() => {});
      }
      break;
    }
  }
}

let reconnectTimer = null;
let pingTimer = null;

function stopPing() {
  if (pingTimer) {
    clearInterval(pingTimer);
    pingTimer = null;
  }
}

function startPing() {
  stopPing();
  pingTimer = setInterval(() => {
    if (!postToEngine({ v: 1, type: "PING" })) stopPing();
  }, 20000);
}

function disconnectEngine(errorReason = null) {
  stopPing();
  resetProfileState();
  clearTimeout(reconnectTimer);
  reconnectTimer = null;
  const port = nativePort;
  nativePort = null;
  if (port) {
    try {
      port.disconnect();
    } catch {}
  }
  if (enginePeekActive) {
    enginePeekActive = false;
    broadcastPeekState(false);
  }
  setEngineState({
    ...DEFAULT_ENGINE, installed: engineInstalled, errorReason, protocolMismatch: errorReason === "protocol_mismatch",
  });
  if (port) resetBindings(portGen);
}

// Permanent host/compatibility errors survive worker restarts until an explicit retry.
function setHostMissing(missing) {
  if (engineHostMissing === missing) return;
  engineHostMissing = missing;
  chrome.storage.session.set({ engineHostMissing: missing }).catch(() => {});
}

function scheduleReconnect(errorMessage) {
  clearTimeout(reconnectTimer);
  reconnectTimer = null;
  if (!engineAllowed) return;
  if (Protocol.isHostMissingError(errorMessage)) {
    setHostMissing(true);
    return;
  }
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectEngine();
  }, Protocol.reconnectDelayMs(reconnectAttempt++));
}

function resetBindings(generation) {
  return queuePip(async (pip) => {
    if (generation !== portGen) return;
    let changed = false;
    for (const entry of Object.values(pip)) {
      if (!entry.bound) continue;
      entry.bound = false;
      changed = true;
      if (entry.kind === "native") sendTab(entry.tabId, { type: "PIP_BINDING", bound: false });
    }
    if (changed) await chrome.storage.session.set({ pip });
  });
}

function onEngineDisconnect(port, generation) {
  const errorMessage = chrome.runtime.lastError?.message;
  if (generation !== portGen || nativePort !== port) return;
  stopPing();
  resetProfileState();
  nativePort = null;
  if (enginePeekActive) {
    enginePeekActive = false;
    broadcastPeekState(false);
  }
  const errorReason = Protocol.classifyHostError(errorMessage);
  if (errorReason || !port.__gotHello) setEngineInstalled(errorReason === "forbidden");
  setEngineState({ ...DEFAULT_ENGINE, installed: engineInstalled, errorReason });
  resetBindings(generation);
  scheduleReconnect(errorMessage);
}

// Implicit callers respect a known-missing host and a pending backoff; explicit user actions go through retryEngine.
function connectEngine() {
  if (!engineAllowed || engineHostMissing || reconnectTimer) return null;
  if (nativePort) return nativePort;
  if (typeof chrome.runtime?.connectNative !== "function") return null;
  let port;
  try {
    port = chrome.runtime.connectNative(HOST_NAME);
  } catch (error) {
    const errorReason = Protocol.classifyHostError(error?.message);
    if (errorReason) setEngineInstalled(errorReason === "forbidden");
    setEngineState({ ...DEFAULT_ENGINE, installed: engineInstalled, errorReason });
    scheduleReconnect(error?.message);
    return null;
  }
  const generation = ++portGen;
  nativePort = port;
  port.onMessage.addListener((msg) => {
    if (generation !== portGen || nativePort !== port || (!port.__gotHello && msg?.type !== "HELLO")) return;
    onEngineMessage(msg);
  });
  port.onDisconnect.addListener(() => onEngineDisconnect(port, generation));
  return port;
}

function syncNewPort(port) {
  return queuePip(async (pip) => {
    const { settings, pipBounds } = await chrome.storage.local.get(["settings", "pipBounds"]);
    if (nativePort !== port || !engineAllowed) return;
    const merged = GhostPiPSettings.merge(settings);
    if (!merged.enabled) return disconnectEngine();
    postToEngine({ v: 1, type: "STATE", settings: merged });
    postToEngine({
      v: 1,
      type: "LOCALE",
      strings: {
        trayTip: chrome.i18n.getMessage("engineTrayTip"),
        trayActive: chrome.i18n.getMessage("engineTrayActive"),
        trayEmergency: chrome.i18n.getMessage("engineTrayEmergency"),
        trayExit: chrome.i18n.getMessage("engineTrayExit"),
      },
    });
    const entries = Object.values(pip);
    for (const entry of entries) {
      if (entry.bound && entry.kind === "native") sendTab(entry.tabId, { type: "PIP_BINDING", bound: false });
      entry.bound = false;
      entry.lostReason = null;
      postPipOpened(entry, pip, pipBounds);
    }
    port.__synced = true;
    syncEngineSessionState(pip);
    if (entries.length) await chrome.storage.session.set({ pip });
  });
}

function retryEngine() {
  clearTimeout(reconnectTimer);
  reconnectTimer = null;
  reconnectAttempt = 0;
  setHostMissing(false);
  return connectEngine();
}

function reinjectContentScripts() {
  if (!chrome.tabs?.query || !chrome.scripting?.executeScript) return;
  chrome.tabs
    .query({})
    .then((tabs) => {
      for (const t of tabs) {
        if (t.id == null || !t.url || !/^https?:/i.test(t.url)) continue;
        chrome.scripting.insertCSS({ target: { tabId: t.id }, files: [...Protocol.CONTENT_CSS] }).catch(() => {});
        chrome.scripting.executeScript({ target: { tabId: t.id }, files: [...Protocol.CONTENT_JS] }).catch(() => {});
      }
    })
    .catch(() => {});
}

chrome.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === "install") {
    chrome.tabs.create({ url: chrome.runtime.getURL("guide/guide.html") }).catch(() => {});
  }
  updateSettings((s) => ({ ok: true, settings: s }));
  ready().then(retryEngine);
  reconcileAllSitesScripts();
  reinjectContentScripts();
});

chrome.runtime.onStartup?.addListener(() => {
  ready().then(retryEngine);
  reconcileAllSitesScripts();
});

chrome.permissions?.onAdded?.addListener(() => {
  reconcileAllSitesScripts();
  reinjectContentScripts();
});
chrome.permissions?.onRemoved?.addListener(() => reconcileAllSitesScripts());

async function startWorker() {
  const [{ settings, engineInstalled: installed }, { engineHostMissing: missing }] = await Promise.all([
    chrome.storage.local.get(["settings", "engineInstalled"]),
    chrome.storage.session.get("engineHostMissing"),
    loadPopupMaps(),
  ]);
  engineAllowed = GhostPiPSettings.merge(settings).enabled;
  engineInstalled = Boolean(installed);
  engineHostMissing = Boolean(missing);
  if (!engineAllowed) {
    disconnectEngine();
    await closeAllPopupPips();
    return clearPipSessions();
  }
  await queuePip(syncChatFraming).catch(() => {});
  connectEngine();
}
const startup = startWorker();
settingsQueue = startup.catch(() => {});

function loadSites() {
  sitesPromise ??= fetch(chrome.runtime.getURL("config/selectors.json"))
    .then((r) => r.json())
    .then((cfg) => {
      if (cfg.schema !== 1) throw new Error(`selectors.json schema ${cfg.schema}`);
      return Object.entries(cfg.sites).map(([siteId, { match, ...site }]) => ({
        siteId,
        re: new RegExp(match),
        site,
      }));
    });
  return sitesPromise;
}

chrome.windows?.onRemoved?.addListener(async (windowId) => {
  await ready();
  const sourceTabId = sourceByPopupWindow.get(windowId);
  if (sourceTabId != null) {
    await closePopupPipForSource(sourceTabId, { notifySource: true });
  }
});

chrome.tabs.onUpdated?.addListener((tabId, changeInfo) => {
  if (changeInfo?.mutedInfo && typeof changeInfo.mutedInfo.muted === "boolean") {
    sendTab(tabId, { type: "TAB_MUTE_CHANGED", muted: Boolean(changeInfo.mutedInfo.muted) });
  }
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  await ready();
  forgetReceiversInTab(tabId);
  lastFramesByTab.delete(tabId);
  lastSubtitlesByTab.delete(tabId);
  lastMediaStateByTab.delete(tabId);
  if (sourceByPopupTab.has(tabId)) {
    const srcId = sourceByPopupTab.get(tabId);
    sourceByPopupTab.delete(tabId);
    if (popupPipBySource.get(srcId)?.popupTabId === tabId) {
      await closePopupPipForSource(srcId, { notifySource: true });
      return;
    }
  }
  if (popupPipBySource.has(tabId)) {
    await closePopupPipForSource(tabId, { notifySource: false });
  }
  await pipChanged(tabId, null);
});

async function findMuteTargetTab(preferredTabId = null) {
  await ready();
  const { pip = {} } = await chrome.storage.session.get("pip");
  const candidates = Protocol.mediaTargetCandidates({
    preferredTabId,
    sourceByPopupTab,
    pip,
  });
  for (const targetId of candidates) {
    const tab = await chrome.tabs.get(targetId).catch(() => null);
    if (tab) return tab;
  }
  const tabs = await chrome.tabs.query({});
  const webTabs = tabs.filter(isNormalWebTab);
  const sites = await loadSites().catch(() => []);
  const isSite = (t) => Boolean(t.url) && sites.some(({ re }) => re.test(t.url));
  return Protocol.pickFallbackTab(webTabs, isSite);
}

function findMediaTargetTab(preferredTabId = null) {
  return findMuteTargetTab(preferredTabId);
}

async function executeMediaAction(
  action,
  { deltaSec = 0, timeSec = null, deltaVolume = 0, volume = null, final = false, fromUi = false, tabId = null } = {},
) {
  const { settings: rawSettings } = await chrome.storage.local.get("settings");
  const settings = GhostPiPSettings.merge(rawSettings);
  if (!settings.enabled) return { ok: false, disabled: true };
  if (!fromUi && !settings.media.enabled) return { ok: false };
  const tab = await findMediaTargetTab(tabId);
  if (!tab?.id) return { ok: false };

  const tabWasMuted = Boolean(tab.mutedInfo?.muted);
  if (
    tabWasMuted &&
    ((action === "VOLUME" && deltaVolume > 0) ||
      (action === "SET_VOLUME" && Number(volume) > 0) ||
      action === "TOGGLE_MUTE")
  ) {
    await chrome.tabs.update(tab.id, { muted: false }).catch(() => {});
  }

  let handledSeekInMain = false;
  if (action === "SEEK" && chrome.scripting?.executeScript) {
    let host = "";
    try {
      host = new URL(tab.url || "https://example.com").hostname;
    } catch {}
    if (/\.netflix\.com$/i.test(host) || /^netflix\.com$/i.test(host)) {
      const nfRes = await chrome.scripting
        .executeScript({
          target: { tabId: tab.id },
          world: "MAIN",
          args: [deltaSec],
          func: (stepSec) => {
            try {
              const vp = window.netflix?.appContext?.state?.playerApp?.getAPI?.()?.videoPlayer;
              const sid = vp?.getAllPlayerSessionIds?.()?.[0];
              const player = sid ? vp.getVideoPlayerBySessionId(sid) : null;
              if (player && typeof player.getCurrentTime === "function" && typeof player.seek === "function") {
                const dur = typeof player.getDuration === "function" ? player.getDuration() : Infinity;
                const nextMs = Math.max(0, Math.min(dur, player.getCurrentTime() + stepSec * 1000));
                player.seek(nextMs);
                return true;
              }
            } catch {}
            return false;
          },
        })
        .catch(() => null);
      handledSeekInMain = Boolean(nfRes?.[0]?.result);
    }
  }

  const res = await sendTab(tab.id, {
    type: "MEDIA_CONTROL",
    action,
    deltaSec,
    timeSec,
    deltaVolume,
    volume,
    final,
    tabWasMuted,
    handledSeekInMain,
  });

  if (res?.hudText) {
    const popupTabId = popupPipBySource.get(tab.id)?.popupTabId;
    if (Number.isFinite(popupTabId)) {
      sendTab(popupTabId, { type: "MEDIA_HUD", sourceTabId: tab.id, text: res.hudText });
    }
  }

  return res || { ok: false };
}

// Recheck the switch inside the writer queue in case a disable was queued during dispatch.
function toggleSetting(patchFor) {
  return updateSettings((s) => s.enabled
    ? GhostPiPSettings.patch(s, patchFor(s))
    : { ok: false, disabled: true });
}

const INTENTS = {
  EMERGENCY_RELEASE: () =>
    updateSettings((s) => GhostPiPSettings.patch(s, { clickThrough: false, peek: { enabled: false } })),
  TOGGLE_CLICK_THROUGH: () => toggleSetting((s) => ({ clickThrough: !s.clickThrough })),
  TOGGLE_DODGE: () => toggleSetting((s) => ({ dodge: { enabled: !s.dodge.enabled } })),
  TOGGLE_PEEK: () => toggleSetting((s) => ({ peek: { enabled: !s.peek.enabled } })),
  TOGGLE_MUTE: async () => {
    const tab = await findMuteTargetTab();
    if (!engineAllowed) return { ok: false, disabled: true };
    if (!tab) return { ok: false };
    const muted = !tab.mutedInfo?.muted;
    const updated = await chrome.tabs.update(tab.id, { muted });
    return { ok: true, tabId: tab.id, muted: updated?.mutedInfo?.muted ?? muted };
  },
  MEDIA_PLAY_PAUSE: (msg) =>
    executeMediaAction("PLAY_PAUSE", { tabId: Number.isFinite(msg?.tabId) ? msg.tabId : null }),
  MEDIA_PREV_ITEM: (msg) =>
    executeMediaAction("PREV_ITEM", { tabId: Number.isFinite(msg?.tabId) ? msg.tabId : null }),
  MEDIA_NEXT_ITEM: (msg) =>
    executeMediaAction("NEXT_ITEM", { tabId: Number.isFinite(msg?.tabId) ? msg.tabId : null }),
  MEDIA_SEEK_BACK: async (msg) => {
    const { settings } = await chrome.storage.local.get("settings");
    const step = GhostPiPSettings.merge(settings).media.seekSec;
    return executeMediaAction("SEEK", {
      deltaSec: -step,
      tabId: Number.isFinite(msg?.tabId) ? msg.tabId : null,
    });
  },
  MEDIA_SEEK_FORWARD: async (msg) => {
    const { settings } = await chrome.storage.local.get("settings");
    const step = GhostPiPSettings.merge(settings).media.seekSec;
    return executeMediaAction("SEEK", {
      deltaSec: step,
      tabId: Number.isFinite(msg?.tabId) ? msg.tabId : null,
    });
  },
};

const COMMAND_TO_INTENT = {
  "toggle-click-through": "TOGGLE_CLICK_THROUGH",
  "toggle-dodge": "TOGGLE_DODGE",
  "toggle-mute": "TOGGLE_MUTE",
  "toggle-peek": "TOGGLE_PEEK",
};

async function dispatchIntent(intent, msg) {
  if (!Object.hasOwn(INTENTS, intent)) return { ok: false };
  if (intent !== "EMERGENCY_RELEASE") {
    await settingsQueue;
    const { settings } = await chrome.storage.local.get("settings");
    if (!engineAllowed || settings?.enabled === false) return { ok: false, disabled: true };
  }
  return INTENTS[intent](msg);
}

function dispatchCommand(command) {
  return dispatchIntent(COMMAND_TO_INTENT[command]);
}

globalThis.GhostPiPBackground = {
  dispatchCommand,
  connectEngine: retryEngine,
  retryEngine,
  disconnectEngine,
  onEngineMessage,
  postToEngine,
  executeMediaAction,
  syncEngineSessionState,
  reconcileAllSitesScripts,
  patchSettings: (patch) => updateSettings((s) => GhostPiPSettings.patch(s, patch)),
};

chrome.commands.onCommand.addListener((command) => {
  dispatchCommand(command);
});

async function resolveTargetSourceTabId(requestedId, sender, fallbackToSender = false) {
  await ready();
  const senderTabId = sender?.tab?.id;
  const mappedPopupSrc = senderTabId != null ? sourceByPopupTab.get(senderTabId) : null;
  if (Number.isInteger(requestedId) && requestedId >= 0) {
    if (
      senderTabId == null ||
      senderTabId === requestedId ||
      mappedPopupSrc === requestedId ||
      popupPipBySource.has(requestedId)
    ) {
      return requestedId;
    }
    const { pip = {} } = await chrome.storage.session.get("pip");
    if (Object.values(pip).some((e) => (e?.sourceTabId ?? e?.tabId) === requestedId)) {
      return requestedId;
    }
    return null;
  }
  return mappedPopupSrc ?? (fallbackToSender ? senderTabId : null);
}

const handlers = {
  async BIND_MEDIA_SESSION({ enabled, hasPrev, hasNext }, sender) {
    const tabId = sender?.tab?.id;
    if (!Number.isInteger(tabId) || tabId < 0 || sender.frameId !== 0) return { ok: false };
    const result = await chrome.scripting.executeScript({
      target: { tabId },
      world: "MAIN",
      args: [Boolean(enabled), Boolean(hasPrev), Boolean(hasNext)],
      func: (active, prev, next) => {
        // Only page JS sees this wrapper. Native close and the isolated content script still exit.
        const guard = window.__ghostpipExitPipGuard;
        const original = Document.prototype.exitPictureInPicture;
        if (active && !guard && typeof original === "function") {
          function wrapper(...args) {
            if (document.pictureInPictureElement?.dataset?.ghostpipPipHold === "1") return Promise.resolve();
            return original.apply(this, args);
          }
          Document.prototype.exitPictureInPicture = wrapper;
          window.__ghostpipExitPipGuard = { original, wrapper };
        } else if (!active && guard) {
          if (Document.prototype.exitPictureInPicture === guard.wrapper) {
            Document.prototype.exitPictureInPicture = guard.original;
          }
          delete window.__ghostpipExitPipGuard;
        }
        if (!navigator.mediaSession) return false;
        function bind(track, action) {
          const handler = () => window.postMessage({ source: "ghostpip-ms", action }, location.origin);
          navigator.mediaSession.setActionHandler(track, active ? handler : null);
        }
        if (next) bind("nexttrack", "NEXT_ITEM");
        if (prev) bind("previoustrack", "PREV_ITEM");
        return true;
      },
    }).catch(() => null);
    return { ok: Boolean(result?.[0]?.result) };
  },
  async GET_SITE_CONFIG({ url }, sender) {
    const [found, { pip = {}, engine }] = await Promise.all([
      loadSites().then((list) => list.find(({ re }) => re.test(url))),
      chrome.storage.session.get(["pip", "engine"]),
      ready(),
    ]);
    const senderTabId = sender?.tab?.id ?? null;
    const base = found ? { siteId: found.siteId, site: found.site } : GENERIC_SITE;
    return {
      ...base,
      tabId: senderTabId,
      tabMuted: Boolean(sender?.tab?.mutedInfo?.muted),
      engineConnected: Boolean(engine?.connected),
      peekActive: Boolean(enginePeekActive),
      ...getDocPipStatus(pip),
    };
  },
  async SET_TAB_MUTE({ muted = false, sourceTabId } = {}, sender) {
    const targetTabId = await resolveTargetSourceTabId(sourceTabId, sender, true);
    if (!engineAllowed) return { ok: false, disabled: true };
    if (Number.isFinite(targetTabId)) {
      await chrome.tabs.update(targetTabId, { muted: Boolean(muted) }).catch(() => {});
    }
    return { ok: true };
  },
  async FOCUS_SOURCE_TAB({ sourceTabId } = {}, sender) {
    const targetTabId = await resolveTargetSourceTabId(sourceTabId, sender, true);
    if (Number.isFinite(targetTabId)) {
      const tab = await chrome.tabs.update(targetTabId, { active: true }).catch(() => null);
      if (tab?.windowId != null) {
        await chrome.windows?.update?.(tab.windowId, { focused: true }).catch(() => {});
      }
    }
    return { ok: true };
  },
  async SKIP_AD({ sourceTabId } = {}, sender) {
    const targetTabId = await resolveTargetSourceTabId(sourceTabId, sender);
    if (!engineAllowed) return { ok: false, disabled: true };
    if (Number.isFinite(targetTabId)) {
      await sendTab(targetTabId, { type: "INTAB_SKIP_AD" });
    }
    return { ok: true };
  },
  async OPEN_POPUP_PIP({ width, height, ratio, chatUrl, showChat, subtitle, mediaState } = {}, sender) {
    const sourceTabId = sender?.tab?.id;
    if (!Number.isFinite(sourceTabId) || !chrome.windows?.create) return { ok: false };
    await ready();
    if (!engineAllowed) return { ok: false, disabled: true };
    await closePopupPipForSource(sourceTabId, { notifySource: false });
    if (typeof subtitle === "string") {
      lastSubtitlesByTab.set(sourceTabId, subtitle);
    }
    if (mediaState && typeof mediaState === "object") {
      lastMediaStateByTab.set(sourceTabId, mediaState);
    }
    const safeChatUrl = Protocol.isAllowedChatUrl(chatUrl) ? chatUrl : null;
    const w = Math.max(200, Math.round(Number(width) || 480));
    const h = Math.max(150, Math.round(Number(height) || 270));
    const qs = new URLSearchParams({
      sourceTabId: String(sourceTabId),
      showChat: showChat ? "1" : "0",
      w: String(w),
      h: String(h),
    });
    if (safeChatUrl) qs.set("chatUrl", safeChatUrl);
    if (Number.isFinite(ratio) && ratio > 0) qs.set("ratio", String(ratio));
    const url = chrome.runtime.getURL(`player/player.html?${qs.toString()}`);
    let win;
    try {
      win = await chrome.windows.create({
        url,
        type: "popup",
        width: w,
        height: h,
      });
    } catch {
      return { ok: false };
    }
    const popupWindowId = win?.id ?? null;
    const popupTabId = win?.tabs?.[0]?.id ?? null;
    if (popupWindowId == null) return { ok: false };
    if (!engineAllowed) {
      await chrome.windows.remove(popupWindowId).catch(() => {});
      return { ok: false, disabled: true };
    }
    popupPipBySource.set(sourceTabId, { popupWindowId, popupTabId, chatUrl: safeChatUrl });
    sourceByPopupWindow.set(popupWindowId, sourceTabId);
    if (popupTabId != null) sourceByPopupTab.set(popupTabId, sourceTabId);
    await persistPopupMaps();
    return { ok: true, popupWindowId, popupTabId };
  },
  async CLOSE_POPUP_PIP({ sourceTabId } = {}, sender) {
    await ready();
    const senderTabId = sender?.tab?.id;
    const targetSrcId =
      Number.isFinite(sourceTabId) && (senderTabId === sourceTabId || sourceByPopupTab.get(senderTabId) === sourceTabId)
        ? sourceTabId
        : senderTabId != null && sourceByPopupTab.has(senderTabId)
          ? sourceByPopupTab.get(senderTabId)
          : senderTabId;
    if (Number.isFinite(targetSrcId)) {
      const fromSource = senderTabId === targetSrcId;
      await closePopupPipForSource(targetSrcId, { notifySource: !fromSource });
    }
    return { ok: true };
  },
  async PIP_OPENED({ kind, rect, dpr, sourceTabId, chatVisible }, sender) {
    const pipTabId = sender?.tab?.id;
    const safeRect = Protocol.sanitizeRect(rect);
    if (!Number.isInteger(pipTabId) || pipTabId < 0 || !Protocol.isPipKind(kind) || !safeRect || !Protocol.isDpr(dpr)) {
      return { ok: false };
    }
    await ready();
    if (!engineAllowed) return { ok: false, disabled: true };
    const effectiveSourceTabId =
      kind === "popup" && Number.isInteger(sourceTabId) && sourceTabId >= 0
        ? sourceTabId
        : sourceByPopupTab.get(pipTabId) ?? pipTabId;
    if (kind === "popup" && isPopupPlayer(sender) && popupPipBySource.get(effectiveSourceTabId)?.popupTabId == null) {
      setPopupTab(effectiveSourceTabId, pipTabId);
    }
    const { pip, saved, wasPresent } = await pipChanged(pipTabId, {
      v: 1,
      type: "PIP_OPENED",
      tabId: pipTabId,
      sourceTabId: effectiveSourceTabId,
      kind,
      bound: false,
      chatVisible: kind === "document"
        ? chatVisible !== false
        : kind === "popup" && Boolean(chatVisible && canFramePopupChat(effectiveSourceTabId, sender)),
      rect: safeRect,
      dpr,
    });
    if (!saved) return { ok: false, disabled: true };
    if (!wasPresent) {
      await queueReviewPrompt(async () => {
        const { reviewPrompt } = await chrome.storage.local.get("reviewPrompt");
        const { state, changed } = Protocol.recordPipOpenForReview(reviewPrompt);
        if (changed) await chrome.storage.local.set({ reviewPrompt: state });
      }).catch(() => {});
    }
    const { engine } = await chrome.storage.session.get("engine");
    return {
      ok: true,
      chatVisible: saved.chatVisible,
      profilePreset: activeProfile?.preset ?? null,
      engineConnected: Boolean(engine?.connected),
      peekActive: Boolean(enginePeekActive),
      tabMuted: Boolean(sender?.tab?.mutedInfo?.muted),
      multiPip: Object.keys(pip || {}).length > 1,
    };
  },
  async PIP_CHAT_STATE({ visible }, sender) {
    const tabId = sender?.tab?.id;
    await ready();
    if (!engineAllowed || !Number.isInteger(tabId)) return { ok: false };
    const { saved } = await updatePipEntry(tabId, (prev) => {
      if (!prev) return null;
      const allowed = prev.kind === "document" || (prev.kind === "popup" && canFramePopupChat(prev.sourceTabId, sender));
      return { ...prev, chatVisible: Boolean(allowed && visible) };
    }, (_saved, pip) => syncChatFraming(pip));
    return { ok: Boolean(saved && (!visible || saved.chatVisible)) };
  },
  async PIP_RECT_UPDATED({ rect, dpr }, sender) {
    const safeRect = Protocol.sanitizeRect(rect);
    if (sender?.tab?.id != null && safeRect) {
      await ready();
      if (!engineAllowed) return { ok: false, disabled: true };
      const tabId = sender.tab.id;
      await updatePipEntry(
        tabId,
        (prev) => {
          if (!prev) return null;
          const nextDpr = Protocol.isDpr(dpr) ? dpr : prev.dpr;
          if (nextDpr === prev.dpr && Object.keys(safeRect).every((key) => prev.rect?.[key] === safeRect[key])) return prev;
          return { ...prev, rect: safeRect, dpr: nextDpr };
        },
        (saved) => {
          if (saved && !saved.bound && !saved.lostReason && nativePort?.__synced) {
            postToEngine({ v: 1, type: "PIP_RECT_UPDATED", tabId, rect: safeRect, dpr: saved.dpr });
          }
        },
      );
    }
    return { ok: true };
  },
  async PIP_CLOSED(_msg, sender) {
    if (sender?.tab?.id != null) {
      await ready();
      await pipChanged(sender.tab.id, null);
    }
    return { ok: true };
  },
  async PIP_SUBTITLE({ text } = {}, sender) {
    const tabId = sender?.tab?.id;
    if (Number.isInteger(tabId) && tabId >= 0) {
      postToEngine({
        v: 1,
        type: "PIP_SUBTITLE",
        tabId,
        text: typeof text === "string" ? text : "",
      });
    }
    return { ok: true };
  },
  async PIP_RESIZE({ deltaH, dpr }, sender) {
    const clampedDelta = Protocol.clampDeltaH(deltaH);
    if (clampedDelta === null || !Protocol.isDpr(dpr)) {
      return { ok: false, handledByEngine: false };
    }
    if (!nativePort) connectEngine();
    const tabId = sender?.tab?.id;
    const msg = { v: 1, type: "PIP_RESIZE", deltaH: clampedDelta, dpr };
    if (Number.isInteger(tabId) && tabId >= 0) msg.tabId = tabId;
    const handledByEngine = postToEngine(msg);
    return { ok: true, handledByEngine };
  },
  async CONSUME_REVIEW_PROMPT() {
    return queueReviewPrompt(async () => {
      const { reviewPrompt, settings } = await chrome.storage.local.get(["reviewPrompt", "settings"]);
      const { enabled } = GhostPiPSettings.merge(settings);
      if (!Protocol.shouldShowReviewPrompt(reviewPrompt, { enabled })) return { show: false, reviewUrl: null };
      await chrome.storage.local.set({ reviewPrompt: Protocol.markReviewPromptShown(reviewPrompt) });
      return { show: true, reviewUrl: Protocol.reviewUrlFor(chrome.runtime.id) };
    });
  },
  async GET_STATE(_msg, sender) {
    const [{ settings, engineInstalled: storedInstalled }, { pip = {}, engine }, allSitesGranted] = await Promise.all([
      chrome.storage.local.get(["settings", "engineInstalled"]),
      chrome.storage.session.get(["pip", "engine"]),
      hasAllSitesPermission(),
    ]);
    if (typeof storedInstalled === "boolean") engineInstalled = storedInstalled;
    const merged = GhostPiPSettings.merge(settings);
    if (merged.enabled && !nativePort) connectEngine();
    const baseEngine =
      engine && typeof engine === "object"
        ? { ...DEFAULT_ENGINE, ...engine, installed: Boolean(engine.connected || engine.installed) }
        : { ...DEFAULT_ENGINE, installed: !merged.enabled && Boolean(engineInstalled) };
    const entries = Object.values(pip);
    const liveEngine = {
      ...baseEngine,
      activeProfile,
      lastNonBrowserApp: isPopup(sender) ? lastNonBrowserApp : null,
    };
    const diagnostics = {
      extensionVersion: chrome.runtime.getManifest().version,
      engine: liveEngine,
      pipCount: entries.length,
      boundPipCount: entries.filter((entry) => entry.bound === true).length,
      safeZoneCount: merged.dodge.safeZones.length,
      autoProfileCount: merged.autoProfiles.enabled ? merged.autoProfiles.rules.length : 0,
    };
    return {
      settings: merged,
      pip,
      engine: liveEngine,
      diagnostics,
      allSitesGranted,
      peekActive: Boolean(enginePeekActive),
      ...getDocPipStatus(pip),
    };
  },
  GET_LAST_APP: requestLastApp,
  REQUEST_LAST_APP: requestLastApp,
  async REBIND_PIPS() {
    await ready();
    const port = nativePort;
    if (!engineAllowed || !port?.__gotHello) return { ok: false, count: 0 };
    return queuePip(async (pip) => {
      const { pipBounds } = await chrome.storage.local.get("pipBounds").catch(() => ({}));
      if (port !== nativePort || !port.__synced || !engineAllowed) return { ok: false, count: 0 };
      let count = 0;
      for (const entry of Object.values(pip)) {
        // Older saved sessions may omit bound before the very first binding.
        if (entry.bound || !postPipOpened(entry, pip, pipBounds)) continue;
        entry.bound = false;
        entry.lostReason = null;
        count++;
      }
      if (count) {
        await chrome.storage.session.set({ pip });
        if (port === nativePort) syncEngineSessionState(pip);
      }
      return { ok: true, count };
    });
  },
  async PATCH_FLOAT_LAYOUT({ patch } = {}) {
    if (!patch || typeof patch !== "object") return { ok: false };
    const floatLayout = await updateFloatLayout((cur) => ({ ...cur, ...patch }));
    return { ok: true, floatLayout };
  },
  async PATCH_SETTINGS({ patch, keepLayoutPos }) {
    const res = await updateSettings((current) => GhostPiPSettings.patch(current, patch));
    if (res.ok && patch?.dodge?.home && !keepLayoutPos) {
      await updateFloatLayout((cur) => (cur.pos || cur.pipPos ? { ...cur, pos: null, pipPos: null } : null));
      await chrome.storage.local.remove("pipBounds").catch(() => {});
    }
    return res;
  },
  async INTENT({ intent }) {
    return dispatchIntent(intent);
  },
  async MEDIA_ACTION(
    { action, deltaSec = 0, timeSec = null, deltaVolume = 0, volume = null, final = false, fromUi = false, sourceTabId = null } = {},
    sender,
  ) {
    if (!MEDIA_ACTIONS.includes(action)) return { ok: false };
    const targetTabId = await resolveTargetSourceTabId(sourceTabId, sender);
    return executeMediaAction(action, {
      deltaSec: Number(deltaSec) || 0,
      timeSec: Number.isFinite(Number(timeSec)) && timeSec !== null ? Number(timeSec) : null,
      deltaVolume: Number(deltaVolume) || 0,
      volume: Number.isFinite(Number(volume)) && volume !== null ? Number(volume) : null,
      final: Boolean(final),
      fromUi: Boolean(fromUi),
      tabId: targetTabId,
    });
  },
  async RECONNECT_ENGINE() {
    await ready();
    if (!engineAllowed) return { ok: false, disabled: true };
    if (nativePort) disconnectEngine();
    retryEngine();
    const { engine } = await chrome.storage.session.get("engine");
    return {
      ok: true,
      engine: { ...DEFAULT_ENGINE, ...(engine && typeof engine === "object" ? engine : {}) },
    };
  },
};

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (sender?.id && sender.id !== chrome.runtime.id) return false;
  const handler = handlers[msg?.type];
  if (!handler) return false;
  handler(msg, sender).then(sendResponse, (e) => sendResponse({ error: String(e) }));
  return true;
});
