(() => {
  try {
    globalThis.__ghostpipCleanup?.();
  } catch {}

  let cleanedUp = false;
  function isContextAlive() {
    if (cleanedUp) return false;
    try {
      return Boolean(chrome.runtime?.id);
    } catch {
      return false;
    }
  }
  function ensureAlive() {
    if (isContextAlive()) return true;
    globalThis.__ghostpipCleanup?.();
    return false;
  }

  const Protocol = globalThis.GhostPiPProtocol;
  const Heuristics = globalThis.GhostPiPHeuristics;
  const Navigation = globalThis.GhostPiPNavigation;
  const Settings = globalThis.GhostPiPSettings;
  const OverlayUI = globalThis.GhostPiPOverlayUI;
  const DocPip = globalThis.GhostPiPDocPip;

  const {
    MIN_WIDTH: MIN_FLOAT_WIDTH,
    MAX_WIDTH: MAX_FLOAT_WIDTH,
  } = Protocol.LAYOUT;

  const {
    t,
    removeStrayOverlays,
  } = OverlayUI;

  const SCAN_THROTTLE_MS = 250;
  const PEEK_MATCH = Settings.PEEK_MATCH;
  const peekInput = Settings.createPeekInput();
  let localPeekActive = false;
  let savedSettings;
  let profilePreset = null;

  const ctx = {
    settings: { ...Settings.merge(undefined), enabled: false },
    layout: Protocol.sanitizeLayout(undefined),
    siteId: "generic",
    site: { video: null, chatPopoutUrl: null },
    video: null,
    url: location.href,
    myTabId: null,
    tabMuted: false,
    activeDocPipTabId: null,
    engineConnected: false,
    enginePeekActive: false,
    testHooks: Boolean(globalThis.__ghostpipTestMode),
  };
  document.documentElement?.setAttribute("data-gp-disabled", "");

  function isPeeking() {
    return Boolean(ctx.settings.peek?.enabled && (ctx.enginePeekActive || localPeekActive));
  }

  async function send(msg) {
    try {
      return await chrome.runtime.sendMessage({ v: 1, ...msg });
    } catch {
      return null;
    }
  }

  const inside = (r, x, y) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;

  function videoRatio(video, ratioFallback = 9 / 16) {
    return video.videoWidth ? video.videoHeight / video.videoWidth : ratioFallback;
  }

  function floatSize(video, targetWidth, maxHeight, ratioFallback = 9 / 16, maxWidth = MAX_FLOAT_WIDTH) {
    const ratio = videoRatio(video, ratioFallback);
    const clampedW = Math.min(Math.max(MIN_FLOAT_WIDTH, targetWidth), Math.max(MIN_FLOAT_WIDTH, maxWidth));
    const height = Math.round(clampedW * ratio);
    if (height <= maxHeight) return { w: Math.round(clampedW), h: height };
    const clampedH = Math.round(Math.max(120, maxHeight));
    return { w: Math.round(clampedH / ratio), h: clampedH };
  }

  const sanitizeLayout = Protocol.sanitizeLayout;

  let lastSettingsJson = "";
  let lastLayoutJson = "";
  let opacityPatchTimer = null;

  function persistLayout(next) {
    ctx.layout = sanitizeLayout({ ...ctx.layout, ...next });
    lastLayoutJson = JSON.stringify(ctx.layout);
    send({ type: "PATCH_FLOAT_LAYOUT", patch: next });
  }

  function stepOpacity(delta) {
    // Profiles can change between the wheel event and this debounced write.
    const base = savedSettings ?? ctx.settings;
    const next = Math.round(Math.min(1, Math.max(0.1, base.opacity + delta)) * 100) / 100;
    if (next === base.opacity) return next;
    savedSettings = { ...base, opacity: next };
    if (!profilePreset) {
      ctx.settings = savedSettings;
      lastSettingsJson = JSON.stringify(ctx.settings);
    }
    clearTimeout(opacityPatchTimer);
    opacityPatchTimer = setTimeout(() => {
      send({ type: "PATCH_SETTINGS", patch: { opacity: next } });
    }, 100);
    return next;
  }

  const canSkipAd = (video, force = false) => Heuristics.canSkipAd(video, force);
  const triggerSkipAd = (video) => Heuristics.triggerSkipAd(video || ctx.video || findVideo());

  function isRenderedVideo(v, minW, minH) {
    if (v.dataset?.ghostpipPipHold === "1") return false;
    if (v.videoWidth <= 0 || !v.isConnected) return false;
    const r = v.getBoundingClientRect();
    if (r.width < minW || r.height < minH) return false;
    const cs = getComputedStyle(v);
    return cs.visibility !== "hidden" && cs.display !== "none" && Number(cs.opacity) > 0.05;
  }

  function getFeedKind() {
    return Navigation.detectShortFeed(ctx.siteId, location.hostname, location.pathname);
  }

  function findVideo() {
    const feedKind = getFeedKind();
    if (feedKind) return Navigation.findActiveFeedVideo(feedKind);
    const area = (v) => {
      const r = v.getBoundingClientRect();
      return r.width * r.height;
    };
    const pick = (list, ok) => [...list].filter(ok).sort((a, b) => area(b) - area(a))[0] ?? null;
    if (ctx.site.video) {
      return (
        pick(document.querySelectorAll(ctx.site.video), (v) => isRenderedVideo(v, 1, 1)) ||
        pick(document.querySelectorAll("video"), (v) => isRenderedVideo(v, 1, 1))
      );
    }
    // Listed sites without a dedicated selector (OTT services) stay on even when allSites is off,
    // but still go through the generic filter so browse-page preview clips are skipped.
    if (ctx.siteId === "generic" && !ctx.settings.allSites) return null;
    const videos = document.querySelectorAll("video");
    const eligible = (v) => isRenderedVideo(v, 280, 158) && !Heuristics.isGifLike(v);
    if (Navigation.isOttEpisodeSite(ctx.siteId, location.hostname)) {
      const playing = pick(videos, (v) => !v.paused && !v.ended && eligible(v));
      if (playing) return playing;
    }
    return pick(videos, eligible);
  }

  // The pointer must be on the player itself, not on an image or card that merely overlaps the
  // video's rect: some element on the composed path has to be the video or a tight wrapper of it.
  function isPointerOnPlayer(video, e) {
    const vr = video.getBoundingClientRect();
    if (!inside(vr, e.clientX, e.clientY)) return false;
    const maxArea = vr.width * vr.height * 1.6;
    for (const el of e.composedPath()) {
      if (el === video) return true;
      if (el === document.body || el === document.documentElement || el === document || el === window) break;
      if (!(el instanceof Element)) continue;
      if (el.contains(video) || el.shadowRoot?.contains(video)) {
        const r = el.getBoundingClientRect();
        return r.width * r.height <= maxArea;
      }
    }
    return false;
  }

  function chatUrlFor(site) {
    if (
      (location.hostname === "www.youtube.com" || location.hostname === "m.youtube.com") &&
      location.pathname === "/watch" &&
      !Heuristics.hasYouTubeLiveChat(ctx.testHooks)
    ) {
      return null;
    }
    return Protocol.chatUrlFor(site, location.href);
  }

  const canShowOverlays = () => ensureAlive() && Boolean(ctx.settings.enabled);
  const LAUNCHER_ACTIONS = {
    docPip: () => startPip(),
  };

  const globalAc = new AbortController();

  document.addEventListener(
    "enterpictureinpicture",
    (e) => {
      if (!ctx.settings.enabled || current.name !== "idle" || !(e.target instanceof HTMLVideoElement)) return;
      if (e.target.dataset?.ghostpipPipHold === "1") return;
      ctx.video = e.target;
      go("nativePip", Promise.resolve(e.pictureInPictureWindow));
    },
    { capture: true, signal: globalAc.signal },
  );

  const pipEnv = {
    ctx,
    send,
    persistLayout,
    stepOpacity,
    isPeeking,
    canSkipAd,
    triggerSkipAd,
    chatUrlFor,
    floatSize,
    videoRatio,
    findVideo,
    getFeedKind,
    attachPeekAndShortcutListeners,
  };

  function startPip() {
    return DocPip.startPip({ ...pipEnv, go });
  }

  const ENTER = {
    idle: () =>
      OverlayUI.enterIdle({
        ctx,
        ensureAlive,
        canShow: canShowOverlays,
        isPointerOnPlayer,
        onAction: (act) => LAUNCHER_ACTIONS[act]?.(),
      }),
    docPip: (arg, leave) => DocPip.enterDocPip(arg, leave, pipEnv),
    popupPip: (arg, leave) => DocPip.enterPopupPip(arg, leave, pipEnv),
    nativePip: (arg, leave) => DocPip.enterNativePip(arg, leave, pipEnv),
  };
  const TRANSITIONS = {
    idle: ["idle", "docPip", "popupPip", "nativePip"],
    docPip: ["idle"],
    popupPip: ["idle"],
    nativePip: ["idle"],
  };
  const noop = () => {};
  let current = { name: "idle", exit: noop };
  let disconnectTimer = null;
  let followUrlUntil = 0;

  function go(next, arg) {
    if (!TRANSITIONS[current.name].includes(next)) return;
    if (next !== "idle" && !ctx.settings.enabled) return;
    if (next !== "idle" && !ctx.video) return;
    clearTimeout(disconnectTimer);
    disconnectTimer = null;
    followUrlUntil = 0;
    current.exit();
    const inst = { name: next, exit: noop, settingsChanged: noop, layoutChanged: noop };
    current = inst;
    if (next === "idle" && profilePreset) {
      profilePreset = null;
      applySettings(savedSettings);
    }
    Object.assign(inst, ENTER[next](arg, () => current === inst && go("idle")));
  }

  function scan(disconnectExpired = false) {
    if (!ensureAlive()) return;
    removeStrayOverlays();
    if (location.href !== ctx.url) {
      ctx.url = location.href;
      if (current.name === "idle") {
        ctx.video = null;
        go("idle");
      } else {
        followUrlUntil = performance.now() + (Navigation.isOttEpisodeSite(ctx.siteId, location.hostname)
          ? DocPip.OTT_FOLLOW_MS : DocPip.FEED_FOLLOW_MS);
      }
      loadSite();
      if (current.name === "idle") return;
    }
    if (!ctx.settings.enabled) {
      ctx.video = null;
      if (current.name !== "idle") go("idle");
      current.settingsChanged?.();
      return;
    }
    if (current.name === "idle") {
      ctx.video = findVideo();
      return;
    }
    const video = ctx.video;
    const feed = getFeedKind();
    const ott = Navigation.isOttEpisodeSite(ctx.siteId, location.hostname);
    const followingUrl = performance.now() < followUrlUntil;
    const transitioning = current.isTransitioning?.();
    if (feed || (ott && (followingUrl || transitioning || video.paused || !video.isConnected))) {
      const next = findVideo();
      if (next && next !== video && (!video.isConnected || followingUrl || transitioning || !next.paused || video.paused)) {
        current.rebindVideo?.(next);
        followUrlUntil = 0;
      }
    }
    if (ctx.video?.isConnected || transitioning) {
      clearTimeout(disconnectTimer);
      disconnectTimer = null;
    } else if (disconnectExpired) {
      ctx.video = null;
      go("idle");
    } else if (!disconnectTimer) {
      disconnectTimer = setTimeout(() => scan(true), 1500);
    }
  }

  const hasActiveOverlayOnPage = () => current.name !== "idle";

  function preferredSourceTabId() {
    if (current.name !== "idle" && Number.isFinite(ctx.myTabId)) return ctx.myTabId;
    return null;
  }

  function notifyPeekChanged() {
    current.peekChanged?.();
  }

  function recomputeLocalPeek() {
    const matcher = PEEK_MATCH[ctx.settings.peek?.key];
    const next = Boolean(ctx.settings.enabled && ctx.settings.peek?.enabled && matcher?.(peekInput));
    if (next === localPeekActive) return;
    localPeekActive = next;
    notifyPeekChanged();
  }

  function handleShortcutKeydown(e, sourceTabIdOverride = null) {
    const matched = Settings.matchShortcut(e, ctx.settings, {
      engineConnected: ctx.engineConnected,
      hasOverlay: hasActiveOverlayOnPage(),
    });
    if (!matched) return;
    e.preventDefault();
    if (matched.type === "MEDIA_ACTION") {
      const targetTabId = Number.isFinite(sourceTabIdOverride) ? sourceTabIdOverride : preferredSourceTabId();
      send({ ...matched, sourceTabId: targetTabId });
      return;
    }
    send(matched);
  }

  function attachPeekAndShortcutListeners(targetWin, signal, sourceTabIdOverride = null, { onHoldKey } = {}) {
    Settings.bindPeekAndShortcuts(targetWin, {
      signal,
      peekState: peekInput,
      getSettings: () => ctx.settings,
      hasOverlay: hasActiveOverlayOnPage,
      onPeekInput: recomputeLocalPeek,
      onShortcut: (e) => handleShortcutKeydown(e, sourceTabIdOverride),
      onHoldKey,
    });
  }

  function applySettings(stored) {
    savedSettings = Settings.merge(stored);
    const merged = profilePreset ? Settings.applyPreset(savedSettings, profilePreset) : savedSettings;
    const json = JSON.stringify(merged);
    if (json === lastSettingsJson) return;
    lastSettingsJson = json;
    ctx.settings = merged;
    document.documentElement?.toggleAttribute("data-gp-disabled", !ctx.settings.enabled);
    if (!ctx.settings.peek?.enabled) ctx.enginePeekActive = false;
    recomputeLocalPeek();
    if (!ctx.settings.enabled) {
      ctx.video = null;
      if (current.name !== "idle") return go("idle");
    } else if (current.name === "idle") {
      ctx.video = findVideo();
    }
    current.settingsChanged();
  }

  function applyLayout(stored) {
    const nextLayout = sanitizeLayout(stored);
    const json = JSON.stringify(nextLayout);
    if (json === lastLayoutJson) return;
    lastLayoutJson = json;
    ctx.layout = nextLayout;
    current.layoutChanged?.();
  }

  const testHooksKey = Protocol?.TEST_HOOKS_KEY || "gpTestHooks";
  function applyTestHooks(val) {
    const next = Boolean(val || globalThis.__ghostpipTestMode);
    if (next === ctx.testHooks) return;
    ctx.testHooks = next;
    if (current.name === "idle") go("idle");
  }

  const settingsReady = chrome.storage.local
    .get(["settings", "floatLayout", testHooksKey])
    .then((res) => {
      applyTestHooks(res?.[testHooksKey]);
      applyLayout(res?.floatLayout);
      applySettings(res?.settings);
    }, noop);
  const onStorageChanged = (changes, area) => {
    if (area !== "local") return;
    if (changes[testHooksKey]) applyTestHooks(changes[testHooksKey].newValue);
    if (changes.floatLayout) applyLayout(changes.floatLayout.newValue);
    if (changes.settings) applySettings(changes.settings.newValue);
  };
  chrome.storage.onChanged.addListener(onStorageChanged);

  async function loadSite() {
    const url = location.href;
    await settingsReady;
    const res = await send({ type: "GET_SITE_CONFIG", url });
    if (!res?.site || url !== location.href) return;
    ctx.siteId = res.siteId;
    ctx.site = res.site;
    if (Number.isFinite(res.tabId)) ctx.myTabId = res.tabId;
    ctx.tabMuted = Boolean(res.tabMuted);
    ctx.activeDocPipTabId = res.hasActiveDocPip ? (res.docPipTabId ?? null) : null;
    ctx.engineConnected = Boolean(res.engineConnected);
    ctx.enginePeekActive = Boolean(res.peekActive);
    current.engineStateChanged?.(ctx.engineConnected);
    recomputeLocalPeek();
    notifyPeekChanged();
    scan();
  }

  const MSG_HANDLERS = {
    async INTAB_QUERY_SOURCE() {
      if (current.name !== "popupPip" || !current.querySource) return { ok: false };
      return current.querySource();
    },
    async INTAB_RECONNECT_SENDER() {
      if (current.name === "popupPip") current.connectSender?.();
      return { ok: true };
    },
    async INTAB_SKIP_AD() {
      triggerSkipAd(ctx.video);
      return { ok: true };
    },
    async PIP_SESSIONS_CHANGED(msg) {
      ctx.activeDocPipTabId = msg?.hasActiveDocPip ? (msg.docPipTabId ?? null) : null;
      return { ok: true };
    },
    async POPUP_PIP_CLOSED() {
      if (current.name === "popupPip") go("idle");
      return { ok: true };
    },
    async PIP_HOVER(msg) {
      if (current.name === "docPip") current.setHovered?.(Boolean(msg?.hovered));
      return { ok: true };
    },
    async PIP_TOGGLE_CHAT() {
      if (current.name === "docPip") current.toggleChat?.();
      return { ok: true };
    },
    async SETTINGS_CHANGED(msg) {
      if (msg?.settings) applySettings(msg.settings);
      return { ok: true };
    },
    async PROFILE_PRESET_CHANGED(msg) {
      if (current.name === "docPip") {
        profilePreset = msg.preset;
        applySettings(savedSettings);
      }
      return { ok: true };
    },
    async PEEK_STATE(msg) {
      ctx.enginePeekActive = Boolean(msg?.active);
      notifyPeekChanged();
      return { ok: true };
    },
    async ENGINE_STATE(msg) {
      ctx.engineConnected = Boolean(msg?.connected);
      current.engineStateChanged?.(ctx.engineConnected);
      return { ok: true };
    },
    async PIP_BINDING(msg) {
      current.bindingChanged?.(Boolean(msg.bound));
      return { ok: true };
    },
    async TAB_MUTE_CHANGED(msg) {
      ctx.tabMuted = Boolean(msg?.muted);
      current.setTabMuted?.(ctx.tabMuted);
      return { ok: true };
    },
    async MEDIA_CONTROL(msg) {
      const video = ctx.video || findVideo();
      if (!video) return { ok: false };
      if (msg.action === "PREV_ITEM" || msg.action === "NEXT_ITEM") {
        const direction = msg.action === "NEXT_ITEM" ? 1 : -1;
        return { ok: Boolean(await current.navigate?.(direction)) };
      }
      let hudText = "";
      const clampSeekTarget = (target) => {
        let minT = 0;
        let maxT = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : Infinity;
        if (video.seekable?.length > 0) {
          const endT = video.seekable.end(video.seekable.length - 1);
          if (endT > 0) {
            minT = video.seekable.start(0);
            maxT = endT;
          }
        }
        return Math.max(minT, Math.min(maxT, target));
      };
      const allowSeekHere = () =>
        Protocol.canSeekOnSite(ctx.siteId, location.hostname, location.pathname, {
          chzzkLiveSeekable: Heuristics.hasChzzkLiveTimeMachine(video),
        });
      if (msg?.action === "PLAY_PAUSE") {
        if (video.paused || video.ended) await video.play().catch(() => {});
        else video.pause();
        hudText = video.paused ? "⏸" : "▶";
      } else if (msg?.action === "SEEK") {
        if (!allowSeekHere()) return { ok: false };
        const deltaSec = Number(msg.deltaSec) || 0;
        current.suppressSeek?.();
        if (!msg.handledSeekInMain) {
          video.currentTime = clampSeekTarget((video.currentTime || 0) + deltaSec);
        }
        const signed = `${deltaSec > 0 ? "+" : ""}${deltaSec}`;
        hudText = t("mediaSeekSec", [signed]);
      } else if (msg?.action === "SEEK_TO") {
        if (!allowSeekHere()) return { ok: false };
        const targetSec = Number(msg.timeSec);
        if (!Number.isFinite(targetSec)) return { ok: false };
        current.suppressSeek?.();
        video.currentTime = clampSeekTarget(targetSec);
      } else if (msg?.action === "JUMP_LIVE") {
        if (!allowSeekHere()) return { ok: false };
        if (video.seekable?.length > 0) {
          const startT = video.seekable.start(0);
          const endT = video.seekable.end(video.seekable.length - 1);
          if (Number.isFinite(endT) && endT > startT) {
            video.currentTime = Math.max(startT, endT - 0.5);
          }
        }
        if (video.paused) await video.play().catch(() => {});
      } else if (msg?.action === "VOLUME") {
        const deltaVolume = Number(msg.deltaVolume) || 0;
        if (deltaVolume > 0 && video.muted) video.muted = false;
        const nextVol = Math.max(0, Math.min(1, Math.round(((video.volume ?? 1) + deltaVolume) * 100) / 100));
        video.volume = nextVol;
        hudText = t("hudVolume", [String(Math.round(nextVol * 100))]);
      } else if (msg?.action === "SET_VOLUME") {
        const nextVol = Math.max(0, Math.min(1, Math.round((Number(msg.volume) || 0) * 100) / 100));
        video.volume = nextVol;
        video.muted = nextVol <= 0.001;
        if (msg.final) {
          hudText = nextVol <= 0.001 ? t("mute") : t("hudVolume", [String(Math.round(nextVol * 100))]);
        }
      } else if (msg?.action === "TOGGLE_MUTE") {
        const wasMuted = Boolean(msg.tabWasMuted || video.muted || (video.volume ?? 1) <= 0.001);
        if (wasMuted) {
          video.muted = false;
          if ((video.volume ?? 1) <= 0.001) video.volume = 0.5;
          hudText = t("hudVolume", [String(Math.round(video.volume * 100))]);
        } else {
          video.muted = true;
          hudText = t("mute");
        }
      } else {
        return { ok: false };
      }
      current.showHud?.(hudText);
      return {
        ok: true,
        paused: video.paused,
        currentTime: video.currentTime,
        volume: video.volume,
        muted: video.muted,
        hudText,
      };
    },
  };

  const onRuntimeMessage = (msg, _sender, sendResponse) => {
    const fn = MSG_HANDLERS[msg?.type];
    if (!fn) return false;
    fn(msg).then(sendResponse, (e) => sendResponse({ ok: false, error: String(e) }));
    return true;
  };
  chrome.runtime.onMessage.addListener(onRuntimeMessage);

  window.addEventListener("message", (e) => {
    if (current.name !== "nativePip" || e.source !== window || e.data?.source !== "ghostpip-ms") return;
    const { action } = e.data;
    if (action === "NEXT_ITEM" || action === "PREV_ITEM") MSG_HANDLERS.MEDIA_CONTROL({ action });
  }, { signal: globalAc.signal });

  attachPeekAndShortcutListeners(window, globalAc.signal);

  window.addEventListener(
    "wheel",
    (e) => {
      if (
        ctx.engineConnected ||
        !ctx.settings.enabled ||
        !ctx.settings.media?.enabled ||
        !ctx.settings.media.wheelVolume ||
        !hasActiveOverlayOnPage() ||
        !e.altKey ||
        e.ctrlKey ||
        e.shiftKey
      ) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      if (!e.deltaY) return;
      send({
        type: "MEDIA_ACTION",
        action: "VOLUME",
        deltaVolume: e.deltaY < 0 ? 0.05 : -0.05,
        sourceTabId: preferredSourceTabId(),
      });
    },
    { capture: true, passive: false, signal: globalAc.signal },
  );

  let scanQueued = false;
  let scanTimeout = null;
  let strayCleanupQueued = false;
  const mutObs = new MutationObserver(() => {
    if (!ensureAlive()) return;
    if (!strayCleanupQueued) {
      strayCleanupQueued = true;
      requestAnimationFrame(() => {
        strayCleanupQueued = false;
        if (ensureAlive()) removeStrayOverlays();
      });
    }
    if (scanQueued) return;
    scanQueued = true;
    scanTimeout = setTimeout(() => {
      scanQueued = false;
      scan();
    }, SCAN_THROTTLE_MS);
  });
  mutObs.observe(document.documentElement, { childList: true, subtree: true });
  document.addEventListener("loadedmetadata", () => scan(), { capture: true, signal: globalAc.signal });
  document.addEventListener("durationchange", () => scan(), { capture: true, signal: globalAc.signal });
  document.addEventListener("playing", () => scan(), { capture: true, signal: globalAc.signal });
  const scanTimer = setInterval(scan, 1000);

  globalThis.__ghostpipCleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    try {
      globalAc.abort();
      mutObs.disconnect();
      clearInterval(scanTimer);
      clearTimeout(scanTimeout);
      clearTimeout(disconnectTimer);
      clearTimeout(opacityPatchTimer);
      chrome.storage?.onChanged?.removeListener?.(onStorageChanged);
      chrome.runtime?.onMessage?.removeListener?.(onRuntimeMessage);
      current.exit();
      document.querySelectorAll("#ghostpip-launcher").forEach((el) => el.remove());
    } catch {}
  };

  go("idle");
  loadSite();
})();
