(() => {
  "use strict";

  const Protocol = globalThis.GhostPiPProtocol;
  const Controls = globalThis.GhostPiPControls;
  const Heuristics = globalThis.GhostPiPHeuristics;
  const Navigation = globalThis.GhostPiPNavigation;
  const Settings = globalThis.GhostPiPSettings;
  const Subtitles = globalThis.GhostPiPSubtitles;
  const OverlayUI = globalThis.GhostPiPOverlayUI;
  const Relay = globalThis.GhostPiPRelay;

  const {
    DEFAULT_WIDTH: DEFAULT_FLOAT_WIDTH,
    MIN_WIDTH: MIN_FLOAT_WIDTH,
    MAX_WIDTH: MAX_FLOAT_WIDTH,
    MIN_HEIGHT: MIN_FLOAT_HEIGHT,
    MAX_HEIGHT: MAX_FLOAT_HEIGHT,
    MIN_CHAT_HEIGHT,
    PIP_CHAT_HEIGHT,
    CHAT_SIZE_STEP,
    WHEEL_OPACITY_STEP,
  } = Protocol.LAYOUT;

  const {
    DOCPIP_SOURCE_CLASS,
    RESIZE_DIRS,
    ICON_CHAT,
    PIP_CSS,
    t,
    svgIcon,
  } = OverlayUI;

  const HOLD = Settings.HOLD_MATCH;
  const FEED_FOLLOW_MS = 2500;
  const OTT_FOLLOW_MS = 15000;
  const resizeDocPipWindow = Protocol.resizePipWindow;
  const MEDIA_EVENTS = [
    "play",
    "pause",
    "timeupdate",
    "durationchange",
    "volumechange",
    "progress",
    "seeking",
    "seeked",
    "loadedmetadata",
    "ended",
  ];

  function detectIsLiveStream(ctx, chatUrl) {
    if (chatUrl) return true;
    if (ctx?.siteId === "chzzk" || ctx?.siteId === "twitch") return true;
    if (ctx?.siteId === "soop" && /^play\./i.test(location.hostname)) return true;
    if (ctx?.siteId === "youtube") {
      try {
        const badge = document.querySelector(".ytp-live-badge");
        if (badge && getComputedStyle(badge).display !== "none" && badge.getBoundingClientRect().width > 0) {
          return true;
        }
      } catch {}
    }
    return false;
  }

  function buildPipDocument(
    win,
    stream,
    chatUrl,
    showChat,
    {
      ctx,
      send,
      persistLayout,
      onClosePip,
      onToggleChat,
      onResizeChat,
      onSkipAd,
      onTogglePlay,
      onSeekStep,
      onSeekTo,
      onJumpLive,
      onToggleMute,
      onSetVolume,
      isClickThrough,
      onPrevItem,
      onNextItem,
      onToggleAutoAdvance,
    } = {},
  ) {
    const doc = win.document;
    const style = doc.createElement("style");
    style.textContent = PIP_CSS;
    doc.head.append(style);
    const stage = doc.createElement("div");
    stage.className = "pip-stage";
    const mirror = doc.createElement("video");
    mirror.muted = true;
    mirror.autoplay = true;
    mirror.playsInline = true;
    mirror.srcObject = stream;
    const pipSubtitles = doc.createElement("div");
    pipSubtitles.className = "pip-subtitles";
    pipSubtitles.hidden = true;
    const pipHud = doc.createElement("div");
    pipHud.className = "pip-hud";
    const pipSkipAd = doc.createElement("button");
    pipSkipAd.type = "button";
    pipSkipAd.className = "pip-skip-ad";
    pipSkipAd.dataset.action = "skipAd";
    pipSkipAd.hidden = true;
    pipSkipAd.textContent = t("skipAd");
    pipSkipAd.addEventListener("click", (e) => {
      e.stopPropagation();
      onSkipAd?.();
    });
    const handles = RESIZE_DIRS.map((dir) => {
      const el = doc.createElement("div");
      el.className = `pip-handle ${dir}`;
      el.dataset.resize = dir;
      return el;
    });

    const pipBar = doc.createElement("div");
    pipBar.className = "bar pip-bar";
    const closeBtn = doc.createElement("button");
    closeBtn.type = "button";
    closeBtn.dataset.action = "closePip";
    closeBtn.textContent = t("btnReturn");
    closeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      onClosePip?.();
    });
    pipBar.append(closeBtn);

    let chatBtn = null;
    let chatLabel = null;
    const chatSizeBtns = [];
    if (chatUrl) {
      chatLabel = doc.createElement("span");
      chatBtn = doc.createElement("button");
      chatBtn.type = "button";
      chatBtn.dataset.action = "toggleChat";
      chatBtn.hidden = !Boolean(showChat && chatUrl);
      chatBtn.append(svgIcon(ICON_CHAT, doc), chatLabel);
      chatBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        onToggleChat?.();
      });
      pipBar.append(chatBtn);
      // Click buttons still work under click-through (the engine replays hold+click), and they can
      // grow the chat by shrinking the video once Chrome's PiP size cap stops the window growing.
      for (const [label, delta, title] of [
        ["−", -CHAT_SIZE_STEP, t("chatSmaller")],
        ["+", CHAT_SIZE_STEP, t("chatBigger")],
      ]) {
        const btn = doc.createElement("button");
        btn.type = "button";
        btn.dataset.action = delta > 0 ? "chatBigger" : "chatSmaller";
        btn.title = title;
        btn.textContent = label;
        btn.hidden = true;
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          resizeChatBy(delta);
        });
        chatSizeBtns.push(btn);
        pipBar.append(btn);
      }
    }
    const controls = Controls?.create?.(doc, {
      t,
      isClickThrough,
      onPrevItem,
      onNextItem,
      onToggleAutoAdvance,
      onTogglePlay,
      onSeekStep,
      onSeekTo,
      onJumpLive,
      onToggleMute,
      onSetVolume,
    });
    stage.append(mirror, pipSubtitles, pipHud, pipSkipAd, pipBar, ...(controls ? [controls.el] : []));
    doc.body.append(stage, ...handles);

    const hover = Controls.bindHover(win, controls, { engineConnected: ctx.engineConnected, isClickThrough });

    let frame = null;
    let chatShown = Boolean(showChat && chatUrl);
    let chatH = Number.isFinite(ctx?.layout?.pipChatHeight) ? ctx.layout.pipChatHeight : PIP_CHAT_HEIGHT;
    let activeChatH = chatH;
    let togglingUntil = 0;
    const applyChatH = (hVal = activeChatH) => {
      activeChatH = Math.max(MIN_CHAT_HEIGHT, Math.round(hVal));
      doc.body.style.setProperty("--gp-chat-h", `${activeChatH}px`);
    };
    applyChatH(chatH);

    // The south handle sits at the bottom of the chat panel. Dragging it resizes only the chat
    // height while locking the video stage height; dragging any other edge or corner resizes the
    // video stage freely while keeping the chat height fixed.
    const handleS = handles.find((el) => el.dataset.resize === "s");
    handleS.title = t("chatResizeTitle");
    let chatResize = null;
    let lockedVideoH = Math.max(MIN_FLOAT_HEIGHT, win.innerHeight - (chatShown ? activeChatH : 0));
    handleS.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || !chatShown) return;
      e.preventDefault();
      e.stopPropagation();
      const curH = Math.round(frame?.getBoundingClientRect().height || activeChatH);
      lockedVideoH = Math.max(MIN_FLOAT_HEIGHT, Math.round(stage.getBoundingClientRect().height || win.innerHeight - curH));
      chatResize = { startScreenY: e.screenY, startClientY: e.clientY, lastDelta: 0, startH: curH };
      try {
        handleS.setPointerCapture(e.pointerId);
      } catch {}
      doc.body.toggleAttribute("data-chat-resizing", true);
    });
    handleS.addEventListener("pointermove", (e) => {
      if (!chatResize || !chatShown) return;
      const rawDy = e.screenY !== chatResize.startScreenY ? e.screenY - chatResize.startScreenY : e.clientY - chatResize.startClientY;
      const targetH = Math.max(MIN_CHAT_HEIGHT, Math.round(chatResize.startH + rawDy));
      const clampedDy = targetH - chatResize.startH;
      const step = clampedDy - chatResize.lastDelta;
      if (Math.abs(step) < 6) return;
      chatResize.lastDelta = clampedDy;
      chatH = targetH;
      applyChatH(chatH);
      togglingUntil = performance.now() + 600;
      onResizeChat?.(step);
    });
    const endChatResize = () => {
      if (!chatResize) return;
      chatResize = null;
      togglingUntil = performance.now() + 600;
      doc.body.removeAttribute("data-chat-resizing");
      persistLayout?.({ pipChatHeight: chatH });
    };
    handleS.addEventListener("pointerup", endChatResize);
    handleS.addEventListener("pointercancel", endChatResize);

    let persistChatTimer = null;
    function resizeChatBy(delta) {
      if (!chatShown || !frame?.isConnected) return;
      const cur = Math.round(frame.getBoundingClientRect().height || activeChatH);
      chatH = Math.max(MIN_CHAT_HEIGHT, cur + delta);
      applyChatH(chatH);
      togglingUntil = performance.now() + 600;
      onResizeChat?.(chatH - cur);
      clearTimeout(persistChatTimer);
      persistChatTimer = setTimeout(() => {
        const measured = Math.round(frame?.getBoundingClientRect().height || 0);
        if (measured >= MIN_CHAT_HEIGHT) {
          chatH = measured;
          applyChatH(chatH);
        }
        lockedVideoH = Math.max(MIN_FLOAT_HEIGHT, win.innerHeight - activeChatH);
        persistLayout?.({ pipChatHeight: chatH });
      }, 650);
    }

    let lastW = win.innerWidth;
    let lastH = win.innerHeight;
    let lastResizeAt = 0;
    let resizeMode = "window";
    let gestureStartChatH = chatH;
    let persistWidthTimer = null;
    const openedAt = performance.now();
    win.addEventListener("resize", () => {
      const now = performance.now();
      const prevW = lastW;
      const prevH = lastH;
      const dw = win.innerWidth - prevW;
      const dh = win.innerHeight - prevH;
      lastW = win.innerWidth;
      lastH = win.innerHeight;

      if (chatResize || now < togglingUntil) return;
      if (now - openedAt < 1000) {
        lockedVideoH = Math.max(MIN_FLOAT_HEIGHT, win.innerHeight - (chatShown ? activeChatH : 0));
        return;
      }

      // The mode is decided once per drag gesture: the vertical-only ticks of a corner drag must not
      // flip into chat resizing halfway through.
      const isNewGesture = now - lastResizeAt > 220;
      lastResizeAt = now;
      if (isNewGesture) {
        gestureStartChatH = chatH;
        const startedOnBottomEdge = Protocol.isBottomEdgeChatResize({
          chatShown,
          frameConnected: Boolean(frame?.isConnected),
          ...hover.pointerPosition(now),
          prevW,
          prevH,
          dw,
          dh,
        });
        resizeMode = startedOnBottomEdge ? "chat" : "window";
        if (startedOnBottomEdge) {
          lockedVideoH = Math.max(MIN_FLOAT_HEIGHT, prevH - activeChatH);
        }
      } else if (Math.abs(dw) >= 1 && resizeMode === "chat") {
        resizeMode = "window";
        chatH = gestureStartChatH;
        applyChatH(chatH);
        persistLayout?.({ pipChatHeight: chatH });
      }

      if (resizeMode === "chat" && chatShown && frame?.isConnected) {
        chatH = Math.max(MIN_CHAT_HEIGHT, win.innerHeight - lockedVideoH);
        applyChatH(chatH);
        persistLayout?.({ pipChatHeight: chatH });
        return;
      }

      // Window resizes never touch the chat height; the video takes all of the change.
      lockedVideoH = Math.max(MIN_FLOAT_HEIGHT, win.innerHeight - (chatShown && frame?.isConnected ? activeChatH : 0));
      if (win.innerWidth >= MIN_FLOAT_WIDTH && win.innerWidth <= MAX_FLOAT_WIDTH) {
        clearTimeout(persistWidthTimer);
        persistWidthTimer = setTimeout(() => {
          if (!win.closed && win.innerWidth >= MIN_FLOAT_WIDTH && win.innerWidth <= MAX_FLOAT_WIDTH) {
            persistLayout?.({ pipWidth: Math.round(win.innerWidth) });
          }
        }, 220);
      }
    });

    const chatSession = Protocol.createChatSession(send, () => {
      if (!win.closed && frame && !frame.isConnected) doc.body.append(frame);
    });

    function syncChat(enabled, resizeWin = false) {
      if (!chatUrl) return;
      const nextShown = Boolean(enabled);
      const changed = nextShown !== chatShown;
      const prevActiveH = activeChatH;
      chatShown = nextShown;
      doc.body.toggleAttribute("data-chat-open", nextShown);
      if (chatLabel) chatLabel.textContent = nextShown ? t("chatHide") : t("chatShow");
      if (chatBtn) chatBtn.toggleAttribute("data-active", nextShown);
      for (const btn of chatSizeBtns) btn.hidden = !nextShown;
      if (nextShown) {
        applyChatH(chatH);
        if (!frame) {
          frame = doc.createElement("iframe");
          frame.src = chatUrl;
          frame.addEventListener("load", () => {
            try {
              if (
                !(ctx?.testHooks && document.documentElement.hasAttribute("data-gp-force-chat")) &&
                frame?.contentDocument?.querySelector("yt-live-chat-unavailable-message-renderer")
              ) {
                if (chatBtn) chatBtn.hidden = true;
                syncChat(false, true);
              }
            } catch {}
          });
        }
      } else if (frame) {
        frame.remove();
      }
      chatSession.setVisible(nextShown);
      if (resizeWin && changed) {
        togglingUntil = performance.now() + 800;
        onResizeChat?.(nextShown ? chatH : -prevActiveH);
      }
    }

    function setFeatureEnabled(enabled) {
      if (chatBtn) chatBtn.hidden = !Boolean(enabled && chatUrl);
      syncChat(Boolean(enabled && chatUrl), true);
    }

    function toggleChatOpen() {
      if (!chatUrl || (chatBtn && chatBtn.hidden)) return;
      syncChat(!chatShown, true);
    }

    function setSkipAdVisible(visible) {
      pipSkipAd.hidden = !Boolean(visible);
    }

    function setSubtitle(text) {
      const clean = typeof text === "string" ? text.trim() : "";
      pipSubtitles.textContent = clean;
      pipSubtitles.hidden = !clean;
    }

    function setChatOpacity(opStr) {
      if (frame) frame.style.opacity = opStr;
    }

    syncChat(showChat, false);
    mirror.play().catch(() => {});
    return {
      mirror,
      pipHud,
      pipSubtitles,
      controls,
      syncChat,
      chatSession,
      setFeatureEnabled,
      toggleChatOpen,
      hover,
      setSkipAdVisible,
      setSubtitle,
      setChatOpacity,
    };
  }

  function markSource(video) {
    const hadClass = video.hasAttribute("class");
    video.classList.add(DOCPIP_SOURCE_CLASS);
    return () => {
      video.classList.remove(DOCPIP_SOURCE_CLASS);
      if (!hadClass && !video.getAttribute("class")) video.removeAttribute("class");
    };
  }

  // A feed can swap nodes, reuse a video with a new URL, or loop without firing ended.
  // All PiP types share one tracker per source, independent of the number of receivers.
  function createNavigation({ ctx, getFeedKind, findVideo }, rebindVideo, showHud, options = {}) {
    const ac = new AbortController();
    let pollTimer = null;
    let transitionAc = null;
    let transitionUntil = 0;
    let clicking = false;
    let cooldownUntil = 0;
    let seekUntil = 0;
    let prevTime = ctx.video.currentTime;
    let source = ctx.video.currentSrc;
    let handledEnd = false;

    function stopFollowing() {
      clearTimeout(pollTimer);
      transitionAc?.abort();
      transitionAc = null;
      transitionUntil = 0;
    }

    function reset() {
      if (transitionAc) stopFollowing();
      source = ctx.video.currentSrc;
      prevTime = ctx.video.currentTime;
      handledEnd = false;
      seekUntil = 0;
    }

    function getState() {
      if (getFeedKind()) {
        return { mode: "feed", canPrev: true, canNext: true, autoAdvance: ctx.settings.media.autoAdvanceShorts !== false };
      }
      if (Navigation.isOttEpisodeSite(ctx.siteId, location.hostname)) {
        return { mode: "episode", canPrev: false, canNext: Navigation.canNextEpisode(ctx.siteId, ctx.video), autoAdvance: false };
      }
      return null;
    }

    function followChange(previous, previousSrc, feed) {
      stopFollowing();
      const deadline = performance.now() + (feed ? FEED_FOLLOW_MS : OTT_FOLLOW_MS);
      const previousUrl = location.href;
      let sawMediaReset = false;
      if (!feed) {
        transitionUntil = deadline;
        transitionAc = new AbortController();
        const onReset = () => { sawMediaReset = true; };
        for (const event of ["emptied", "loadedmetadata"]) {
          previous.addEventListener(event, onReset, { signal: transitionAc.signal });
        }
      }
      function poll() {
        if (ac.signal.aborted || !ctx.video || performance.now() >= deadline) return stopFollowing();
        const next = findVideo();
        if (next && (next !== previous || (next.currentSrc && next.currentSrc !== previousSrc) ||
            (sawMediaReset && location.href !== previousUrl))) {
          transitionAc?.abort();
          if (!feed || next !== ctx.video || next.currentSrc !== source) rebindVideo(next);
          if (feed && next.paused) next.play().catch(() => {});
          return;
        }
        pollTimer = setTimeout(poll, 100);
      }
      pollTimer = setTimeout(poll, 100);
    }

    function watchEpisodeTransition() {
      if (!ac.signal.aborted && ctx.video) followChange(ctx.video, ctx.video.currentSrc, false);
    }

    // Native PiP has its own capture listener to transfer ownership before the site tears down.
    if (!options.beforeEpisodeClick && Navigation.isOttEpisodeSite(ctx.siteId, location.hostname)) {
      document.addEventListener("pointerdown", (e) => {
        if (e.isTrusted && e.button === 0 && Navigation.isNextEpisodeTarget(ctx.siteId, e.target, ctx.video)) {
          watchEpisodeTransition();
        }
      }, { capture: true, signal: ac.signal });
    }

    function stepFeed(direction) {
      const video = ctx.video;
      const src = video.currentSrc;
      cooldownUntil = performance.now() + 1800;
      if (!Navigation.stepShortFeed(getFeedKind(), direction, video)) return false;
      showHud?.(direction === 1 ? "⏭" : "⏮");
      followChange(video, src, true);
      return true;
    }

    async function triggerNextEpisode() {
      if (clicking || performance.now() < transitionUntil) return false;
      clicking = true;
      let prepared = false;
      let clicked = false;
      try {
        clicked = await Navigation.triggerNextEpisode(ctx.siteId, ctx.video, document, ac.signal, {
          async beforeClick(button) {
            prepared = true;
            await options.beforeEpisodeClick?.(button);
            // Observe before dispatch: a player can clear src and change URL inside click().
            watchEpisodeTransition();
          },
        });
        if (!clicked || ac.signal.aborted) return false;
        showHud?.(t("mediaNextEpisode"));
        return true;
      } finally {
        clicking = false;
        if (prepared && !clicked) {
          stopFollowing();
          await options.onTransitionAbort?.();
        }
      }
    }

    function checkAutoAdvance() {
      const video = ctx.video;
      if (!video?.isConnected || !getFeedKind()) return;
      if (source !== video.currentSrc) reset();
      const { currentTime, duration, loop, ended, paused } = video;
      const now = performance.now();
      const advance = ctx.settings.media.autoAdvanceShorts !== false && Navigation.shouldAutoAdvance({
        prevTime, currentTime, duration, loop, ended: ended && !handledEnd, paused,
        seekSuppressed: now < seekUntil, cooldownActive: now < cooldownUntil,
      });
      prevTime = currentTime;
      // A 1.5–1.8 s non-looping clip can end during the previous step's cooldown.
      // Consume its end only after it actually advances.
      handledEnd = ended && (handledEnd || advance);
      if (advance) stepFeed(1);
    }

    // timeupdate can be slower than the 220 ms pre-loop window.
    const sampleTimer = getFeedKind() ? setInterval(checkAutoAdvance, 100) : null;
    return {
      getState,
      reset,
      watchEpisodeTransition,
      isTransitioning: () => performance.now() < transitionUntil,
      checkAutoAdvance,
      suppressSeek: () => { seekUntil = performance.now() + 1200; },
      navigate(direction) {
        if (getFeedKind()) return stepFeed(direction);
        return direction === 1 && triggerNextEpisode();
      },
      stop() {
        ac.abort();
        clearInterval(sampleTimer);
        stopFollowing();
      },
    };
  }

  function enterDocPip({ stream: firstStream, chatUrl, win: winPromise }, leave, env) {
    const {
      ctx,
      send,
      persistLayout,
      stepOpacity,
      isPeeking,
      canSkipAd,
      triggerSkipAd,
      attachPeekAndShortcutListeners,
    } = env;
    let video = ctx.video;
    let unmark = markSource(video);
    let videoAc = new AbortController();
    const ac = new AbortController();
    let stream = firstStream;
    let win = null;
    let mirror = null;
    let pipHud = null;
    let pipSubtitles = null;
    let controls = null;
    let setFeatureEnabled = null;
    let toggleChatOpen = null;
    let hover = null;
    let setSkipAdVisible = null;
    let setSubtitle = null;
    let setChatOpacity = null;
    let hudTimer = null;
    let rectSyncTimer = null;
    let adPollTimer = null;
    let mediaSyncTimer = null;
    let engineConnected = Boolean(ctx.engineConnected);
    let latestSubtitle = "";
    const nav = createNavigation(env, rebindVideo, showHud);

    function isSeekAllowed() {
      return Protocol.canSeekOnSite(ctx.siteId, location.hostname, location.pathname, {
        chzzkLiveSeekable: Heuristics?.hasChzzkLiveTimeMachine?.(video),
      });
    }

    function readMediaState() {
      return Protocol.readVideoMediaState(video, {
        isLiveHint: detectIsLiveStream(ctx, chatUrl),
        allowSeek: isSeekAllowed(),
        tabMuted: Boolean(ctx.tabMuted),
      });
    }

    function syncMediaState() {
      nav.checkAutoAdvance();
      controls?.update({ ...readMediaState(), nav: nav.getState() });
    }

    function seekVideoTo(target) {
      if (!Number.isFinite(target)) return;
      nav.suppressSeek();
      let minT = 0;
      let maxT = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : Infinity;
      try {
        if (video.seekable?.length > 0) {
          const s0 = video.seekable.start(0);
          const e0 = video.seekable.end(video.seekable.length - 1);
          if (Number.isFinite(s0) && Number.isFinite(e0) && e0 > s0) {
            minT = s0;
            maxT = e0;
          }
        }
      } catch {}
      try {
        video.currentTime = Math.max(minT, Math.min(maxT, target));
      } catch {}
    }

    const subObs = Subtitles?.observe?.(
      () => video,
      (text) => {
        latestSubtitle = text;
        setSubtitle?.(text);
      },
      { shouldSuppressNativeTracks: () => Boolean(setSubtitle && win && !win.closed) },
    );

    function showHud(text) {
      if (!text || !pipHud) return;
      if (ctx.settings.peek?.enabled && !isPeeking() && ctx.settings.peek.idleOpacity === 0) return;
      pipHud.textContent = text;
      pipHud.setAttribute("data-show", "");
      clearTimeout(hudTimer);
      hudTimer = setTimeout(() => pipHud?.removeAttribute("data-show"), 900);
    }

    function setEngineConnected(connected) {
      engineConnected = Boolean(connected);
      ctx.engineConnected = engineConnected;
      hover?.setEngineConnected(engineConnected);
    }

    function syncPipOpacity(showToast = false) {
      if (!mirror) return;
      let op = 1;
      if (!engineConnected) {
        if (ctx.settings.peek?.enabled) {
          op = isPeeking() ? ctx.settings.peek.activeOpacity : ctx.settings.peek.idleOpacity;
        } else {
          op = ctx.settings.opacity;
        }
      }
      const opStr = String(op);
      mirror.style.opacity = opStr;
      if (pipSubtitles) pipSubtitles.style.opacity = opStr;
      setChatOpacity?.(opStr);
      if (showToast) {
        showHud(t("hudOpacity", [String(Math.round(ctx.settings.opacity * 100))]));
      }
    }

    function handleResizeChat(deltaH) {
      if (!win || win.closed) return;
      if (!engineConnected) {
        resizeDocPipWindow(win, deltaH);
        return;
      }
      send({
        type: "PIP_RESIZE",
        deltaH,
        dpr: win.devicePixelRatio || 1,
      }).then((res) => {
        if (!res?.handledByEngine) resizeDocPipWindow(win, deltaH);
      });
    }

    function handleToggleChat() {
      toggleChatOpen?.();
      syncPipOpacity(false);
    }

    winPromise.then((w) => {
      if (ac.signal.aborted) return w.close();
      win = w;
      const built = buildPipDocument(w, stream, chatUrl, Boolean(ctx.settings.showChat), {
        ctx,
        send,
        persistLayout,
        onClosePip: () => {
          send({ type: "FOCUS_SOURCE_TAB", sourceTabId: ctx.myTabId });
          leave();
        },
        onToggleChat: handleToggleChat,
        onResizeChat: handleResizeChat,
        onPrevItem: () => nav.navigate(-1),
        onNextItem: () => nav.navigate(1),
        onToggleAutoAdvance: () => send({
          type: "PATCH_SETTINGS", patch: { media: { autoAdvanceShorts: !ctx.settings.media.autoAdvanceShorts } },
        }),
        onSkipAd: () => {
          triggerSkipAd(video);
          setSkipAdVisible?.(canSkipAd(video));
        },
        onTogglePlay: () => {
          if (video.paused || video.ended) {
            video.play().catch(() => {});
            showHud("▶");
          } else {
            video.pause();
            showHud("⏸");
          }
          syncMediaState();
        },
        onSeekStep: (sign) => {
          if (!isSeekAllowed()) return;
          const step = (ctx.settings.media?.seekSec || 5) * (sign < 0 ? -1 : 1);
          seekVideoTo((video.currentTime || 0) + step);
          showHud(t("mediaSeekSec", [`${step > 0 ? "+" : ""}${step}`]));
          syncMediaState();
        },
        onSeekTo: (target) => {
          if (!isSeekAllowed()) return;
          seekVideoTo(target);
          syncMediaState();
        },
        onJumpLive: () => {
          if (!isSeekAllowed()) return;
          const st = readMediaState();
          if (st.seekEnd > st.seekStart) {
            seekVideoTo(Math.max(st.seekStart, st.seekEnd - 0.5));
          }
          if (video.paused) video.play().catch(() => {});
          syncMediaState();
        },
        onToggleMute: () => {
          const isMutedNow = Boolean(video.muted || ctx.tabMuted || video.volume <= 0.001);
          if (isMutedNow) {
            video.muted = false;
            if (video.volume <= 0.001) video.volume = 0.5;
            if (ctx.tabMuted) {
              ctx.tabMuted = false;
              send({ type: "SET_TAB_MUTE", muted: false, sourceTabId: ctx.myTabId });
            }
            showHud(t("hudVolume", [String(Math.round(video.volume * 100))]));
          } else {
            video.muted = true;
            showHud(t("mute"));
          }
          syncMediaState();
        },
        onSetVolume: (vol, { final } = {}) => {
          const clamped = Math.max(0, Math.min(1, Math.round(vol * 100) / 100));
          video.volume = clamped;
          video.muted = clamped <= 0.001;
          if (clamped > 0 && ctx.tabMuted) {
            ctx.tabMuted = false;
            send({ type: "SET_TAB_MUTE", muted: false, sourceTabId: ctx.myTabId });
          }
          if (final) {
            showHud(clamped <= 0.001 ? t("mute") : t("hudVolume", [String(Math.round(clamped * 100))]));
          }
          syncMediaState();
        },
        isClickThrough: () => Boolean(ctx.settings.clickThrough),
      });
      mirror = built.mirror;
      pipHud = built.pipHud;
      pipSubtitles = built.pipSubtitles;
      controls = built.controls;
      setFeatureEnabled = built.setFeatureEnabled;
      toggleChatOpen = built.toggleChatOpen;
      hover = built.hover;
      setSkipAdVisible = built.setSkipAdVisible;
      setSubtitle = built.setSubtitle;
      setChatOpacity = built.setChatOpacity;
      subObs?.refresh?.();
      setSubtitle(latestSubtitle);
      setSkipAdVisible(canSkipAd(video));
      syncMediaState();
      controls?.flashIntro?.();
      syncPipOpacity(false);
      mediaSyncTimer = setInterval(() => {
        if (!ac.signal.aborted && !w.closed) syncMediaState();
      }, 250);
      adPollTimer = setInterval(() => {
        if (!ac.signal.aborted && !w.closed) setSkipAdVisible?.(canSkipAd(video));
      }, 400);
      w.addEventListener("pagehide", leave, { signal: ac.signal });
      w.addEventListener("keydown", (e) => controls?.handleKeydown?.(e), { signal: ac.signal });
      attachPeekAndShortcutListeners(w, ac.signal, ctx.myTabId, {
        onHoldKey: hover.setHoldHovered,
      });
      w.addEventListener(
        "wheel",
        (e) => {
          if (
            !engineConnected &&
            ctx.settings.enabled &&
            ctx.settings.media?.enabled &&
            ctx.settings.media.wheelVolume &&
            e.altKey &&
            !e.ctrlKey &&
            !e.shiftKey &&
            ctx.settings.hotkeys.hold !== "Alt"
          ) {
            e.preventDefault();
            e.stopPropagation();
            if (!e.deltaY) return;
            send({
              type: "MEDIA_ACTION",
              action: "VOLUME",
              deltaVolume: e.deltaY < 0 ? 0.05 : -0.05,
              sourceTabId: ctx.myTabId,
            });
            return;
          }
          if (e.target !== mirror && !HOLD[ctx.settings.hotkeys.hold](e)) return;
          e.preventDefault();
          e.stopPropagation();
          if (!e.deltaY) return;
          stepOpacity(e.deltaY < 0 ? WHEEL_OPACITY_STEP : -WHEEL_OPACITY_STEP);
          syncPipOpacity(true);
        },
        { capture: true, passive: false, signal: ac.signal },
      );
      const openedAt = performance.now();
      // Until its first resize the PiP window reports the opener's placeholder geometry, so the
      // rect handshake waits for it, with a timeout in case the platform never resizes.
      new Promise((placed) => {
        w.addEventListener("resize", placed, { once: true, signal: ac.signal });
        setTimeout(placed, 150);
      }).then(() => {
        if (ac.signal.aborted) return;
        const readRect = () => ({ x: w.screenX, y: w.screenY, w: w.outerWidth, h: w.outerHeight });
        let lastRectPos = { x: w.screenX, y: w.screenY };
        built.chatSession.open({
          type: "PIP_OPENED",
          kind: "document",
          rect: readRect(),
          dpr: w.devicePixelRatio,
        }).then((res) => {
          if (ac.signal.aborted) return;
          setEngineConnected(res?.engineConnected);
          if (typeof res?.peekActive === "boolean") {
            ctx.enginePeekActive = res.peekActive;
          }
          if (typeof res?.tabMuted === "boolean") {
            ctx.tabMuted = res.tabMuted;
            syncMediaState();
          }
          syncPipOpacity(false);
          if (!engineConnected && !res?.multiPip && ctx.layout.pipPos) {
            if (Protocol.moveWindowWithinScreen(w, ctx.layout.pipPos)) {
              lastRectPos = { x: w.screenX, y: w.screenY };
            }
          }
        });
        for (const delay of [400, 900]) {
          setTimeout(() => {
            if (!ac.signal.aborted && !w.closed) send({ type: "PIP_RECT_UPDATED", rect: readRect(), dpr: w.devicePixelRatio });
          }, delay);
        }
        rectSyncTimer = setInterval(() => {
          if (!ac.signal.aborted && !w.closed) {
            const cur = readRect();
            send({ type: "PIP_RECT_UPDATED", rect: cur, dpr: w.devicePixelRatio });
            if (
              !engineConnected &&
              performance.now() - openedAt >= 1200 &&
              (Math.abs(cur.x - lastRectPos.x) >= 2 || Math.abs(cur.y - lastRectPos.y) >= 2)
            ) {
              lastRectPos = { x: cur.x, y: cur.y };
              persistLayout({ pipPos: { x: Math.round(cur.x), y: Math.round(cur.y) } });
            }
          }
        }, 2000);
      });
    }, leave);

    function bindVideo() {
      for (const ev of MEDIA_EVENTS) {
        video.addEventListener(ev, syncMediaState, { signal: videoAc.signal });
      }
      video.addEventListener("loadeddata", () => rebindVideo(video), { signal: videoAc.signal });
    }

    function rebindVideo(nextVideo) {
      if (ac.signal.aborted || !nextVideo?.isConnected) return;
      let nextStream;
      try {
        nextStream = nextVideo.captureStream();
      } catch {
        return;
      }
      if (video !== nextVideo) {
        videoAc.abort();
        unmark();
        ctx.video = video = nextVideo;
        unmark = markSource(video);
        videoAc = new AbortController();
        bindVideo();
      }
      nav.reset();
      controls?.cancelInteraction();
      const previous = stream;
      stream = nextStream;
      if (mirror) {
        mirror.srcObject = stream;
        mirror.play().catch(() => {});
      }
      for (const tr of previous.getTracks()) tr.stop();
      subObs?.refresh?.();
      syncMediaState();
    }
    bindVideo();

    let lastShowChat = Boolean(ctx.settings.showChat);

    return {
      rebindVideo,
      isTransitioning: nav.isTransitioning,
      navigate: nav.navigate,
      suppressSeek: nav.suppressSeek,
      settingsChanged: () => {
        const showChat = Boolean(ctx.settings.showChat);
        if (showChat !== lastShowChat) {
          lastShowChat = showChat;
          setFeatureEnabled?.(showChat);
        }
        syncPipOpacity(false);
        hover?.setClickThrough(Boolean(ctx.settings.clickThrough));
        syncMediaState();
      },
      peekChanged: () => {
        syncPipOpacity(false);
      },
      engineStateChanged: (connected) => {
        setEngineConnected(connected);
        syncPipOpacity(false);
      },
      showHud,
      toggleChat: () => {
        toggleChatOpen?.();
        syncPipOpacity(false);
      },
      setHovered: (hovered) => {
        hover?.setEngineHovered(hovered);
      },
      setTabMuted: (muted) => {
        ctx.tabMuted = Boolean(muted);
        syncMediaState();
      },
      exit() {
        ac.abort();
        videoAc.abort();
        nav.stop();
        controls?.destroy?.();
        subObs?.stop?.();
        clearTimeout(hudTimer);
        clearInterval(rectSyncTimer);
        clearInterval(adPollTimer);
        clearInterval(mediaSyncTimer);
        unmark();
        for (const tr of stream.getTracks()) tr.stop();
        if (!win) return;
        send({ type: "PIP_CLOSED" });
        win.close();
      },
    };
  }

  function enterPopupPip({ width, height, ratio, chatUrl, showChat }, leave, env) {
    const { ctx, send, canSkipAd, triggerSkipAd, chatUrlFor } = env;
    let video = ctx.video;
    let unmark = markSource(video);
    let closed = false;
    const nav = createNavigation(env, rebindVideo, (text) => mediaSender.showHud(text));
    const mediaSender = Relay.createMediaSender(video, {
      nav,
      canSkipAd,
      triggerSkipAd,
      getChatUrl: () => (ctx.siteId === "soop" ? null : chatUrlFor(ctx.site)),
      isLiveHint: () => detectIsLiveStream(ctx, chatUrl),
      allowSeek: () =>
        Protocol.canSeekOnSite(ctx.siteId, location.hostname, location.pathname, {
          chzzkLiveSeekable: Heuristics?.hasChzzkLiveTimeMachine?.(video),
        }),
      getTabMuted: () => Boolean(ctx.tabMuted),
    });

    function rebindVideo(nextVideo) {
      if (closed || !nextVideo?.isConnected) return;
      if (video !== nextVideo) {
        unmark();
        ctx.video = video = nextVideo;
        unmark = markSource(video);
      }
      mediaSender.rebindVideo(video);
    }

    send({
      type: "OPEN_POPUP_PIP",
      width,
      height,
      ratio,
      chatUrl,
      showChat,
      subtitle: mediaSender.getSubtitle(),
      mediaState: mediaSender.getMediaState?.() ?? null,
    }).then((res) => {
      if (!closed && !res?.ok) {
        leave();
      }
    });

    return {
      rebindVideo,
      isTransitioning: nav.isTransitioning,
      navigate: nav.navigate,
      suppressSeek: nav.suppressSeek,
      settingsChanged: mediaSender.pushMediaState,
      connectSender: mediaSender.connectSender,
      querySource: mediaSender.querySource,
      setTabMuted: (muted) => {
        ctx.tabMuted = Boolean(muted);
        mediaSender.pushMediaState?.();
      },
      exit() {
        if (closed) return;
        closed = true;
        nav.stop();
        mediaSender.stop();
        unmark();
        send({ type: "CLOSE_POPUP_PIP" });
      },
    };
  }

  function videoReady(video) {
    return video.readyState >= 1 && video.videoWidth > 0;
  }

  function waitVideoReady(video, signal, timeout, ready = videoReady) {
    if (signal.aborted || ready(video)) return Promise.resolve(!signal.aborted);
    return new Promise((resolve) => {
      const events = ["loadedmetadata", "loadeddata", "canplay", "playing"];
      const deadline = performance.now() + timeout;
      let timer = setTimeout(check, 100);
      function check() {
        clearTimeout(timer);
        const left = deadline - performance.now();
        if (ready(video) || left <= 0) finish();
        else timer = setTimeout(check, Math.min(left, 100));
      }
      function finish() {
        clearTimeout(timer);
        signal.removeEventListener("abort", finish);
        for (const event of events) video.removeEventListener(event, check);
        resolve(!signal.aborted && ready(video));
      }
      for (const event of events) video.addEventListener(event, check);
      signal.addEventListener("abort", finish, { once: true });
    });
  }

  function enterNativePip(request, leave, env) {
    const { ctx, send, videoRatio, getFeedKind } = env;
    let video = ctx.video;
    const ac = new AbortController();
    const feedKind = getFeedKind();
    const ott = Navigation.isOttEpisodeSite(ctx.siteId, location.hostname);
    const useMediaSession = Boolean(feedKind) || ott;
    const nav = createNavigation(env, rebindVideo, null, {
      beforeEpisodeClick: beginHold,
      onTransitionAbort: restoreVideo,
    });
    const bindTimers = [];
    let pipWindow = null;
    let videoAc = new AbortController();
    let opened = false;
    let engineBound = false;
    let currentSubtitle = "";
    let holdVideo = null;
    let holdAc = null;
    let holdTimer = null;
    let holdPending = null;
    let handoffInProgress = null;
    let rebindSeq = 0;
    let pendingVideo = null;

    function bindMediaSession(enabled) {
      send({ type: "BIND_MEDIA_SESSION", enabled, hasPrev: Boolean(feedKind), hasNext: true });
    }

    function clearBindTimers() {
      for (const timer of bindTimers) clearTimeout(timer);
      bindTimers.length = 0;
    }

    function scheduleMediaSessionBind() {
      if (!useMediaSession || ac.signal.aborted) return;
      clearBindTimers();
      bindMediaSession(true);
      for (const delay of [1000, 2500]) bindTimers.push(setTimeout(() => bindMediaSession(true), delay));
    }

    function isHolding() {
      return Boolean(holdVideo && document.pictureInPictureElement === holdVideo);
    }

    function releaseHold() {
      clearTimeout(holdTimer);
      holdTimer = null;
      holdAc?.abort();
      holdAc = null;
      if (!holdVideo) return;
      for (const track of holdVideo.srcObject?.getTracks() ?? []) track.stop();
      holdVideo.srcObject = null;
      holdVideo.remove();
      holdVideo = null;
    }

    function handoff(target) {
      // Set the marker before requestPictureInPicture can synchronously fire leave.
      handoffInProgress = Promise.resolve().then(() => {
        if (ac.signal.aborted) return;
        target.disablePictureInPicture = false;
        target.removeAttribute?.("disablepictureinpicture");
        return target.requestPictureInPicture();
      }).finally(() => { handoffInProgress = null; });
      return handoffInProgress;
    }

    // A vanished button or a stalled episode should give the user their original player back.
    async function restoreVideo() {
      if (handoffInProgress) await handoffInProgress.catch(() => {});
      if (ac.signal.aborted || !isHolding()) return;
      clearTimeout(holdTimer);
      ++rebindSeq;
      pendingVideo = null;
      nav.reset();
      if (video?.isConnected && videoReady(video)) {
        try {
          const pw = await handoff(video);
          releaseHold();
          reportOpened(pw);
          scheduleMediaSessionBind();
          return;
        } catch {}
      }
      // Keep the owner available to exit() so it can explicitly close native PiP.
      if (!ac.signal.aborted) leave();
      releaseHold();
    }

    function armHoldTimeout() {
      clearTimeout(holdTimer);
      holdTimer = setTimeout(restoreVideo, OTT_FOLLOW_MS);
    }

    // Chrome allows a gesture-free switch while another video still owns native PiP.
    async function acquireHold() {
      try {
        holdAc = new AbortController();
        const { signal } = holdAc;
        const placeholder = holdVideo = document.createElement("video");
        placeholder.dataset.ghostpipPipHold = "1";
        placeholder.muted = placeholder.playsInline = placeholder.autoplay = true;
        placeholder.style.cssText = "position:fixed;left:-9999px;top:-9999px;width:2px;height:2px;opacity:0;pointer-events:none;";
        const canvas = document.createElement("canvas");
        canvas.width = 320;
        canvas.height = Math.max(120, Math.round(320 * videoRatio(video)) & ~1);
        const context = canvas.getContext("2d");
        context.fillStyle = "#0b0d12";
        context.fillRect(0, 0, canvas.width, canvas.height);
        placeholder.srcObject = canvas.captureStream(1);
        document.documentElement.appendChild(placeholder);
        const playing = placeholder.play().catch(() => {});
        const ready = waitVideoReady(placeholder, signal, 1500, (v) => v.readyState >= 1);
        // A hidden document can defer play() indefinitely, even after metadata is available.
        await Promise.race([playing, ready]);
        if (!await ready || signal.aborted || !document.pictureInPictureElement) {
          releaseHold();
          return false;
        }
        placeholder.addEventListener("leavepictureinpicture", () => {
          if (handoffInProgress || ac.signal.aborted) return;
          releaseHold();
          leave();
        }, { signal });
        await handoff(placeholder);
        if (signal.aborted) return false;
        armHoldTimeout();
        return true;
      } catch {
        releaseHold();
        return false;
      }
    }

    function beginHold() {
      if (ac.signal.aborted || !opened || !document.pictureInPictureElement) return false;
      if (isHolding()) {
        armHoldTimeout();
        return true;
      }
      holdPending ??= acquireHold().finally(() => { holdPending = null; });
      return holdPending;
    }

    const canOverlay = () => opened && ctx.engineConnected && engineBound;
    const subObs = Subtitles?.observe?.(
      () => video,
      (text) => {
        currentSubtitle = text;
        if (canOverlay()) send({ type: "PIP_SUBTITLE", text });
      },
      { shouldSuppressNativeTracks: canOverlay },
    );

    function refreshOverlay() {
      const before = currentSubtitle;
      subObs?.refresh?.();
      // Rebinding needs the current cue even if it hasn't changed since disconnect.
      if (canOverlay() && before && before === currentSubtitle) {
        send({ type: "PIP_SUBTITLE", text: currentSubtitle });
      }
    }

    function readNativeRect(pw) {
      const fallbackH = Math.max(120, Math.round(DEFAULT_FLOAT_WIDTH * videoRatio(video)));
      const w = pw?.width > 0 ? pw.width : DEFAULT_FLOAT_WIDTH;
      const h = pw?.height > 0 ? pw.height : fallbackH;
      return { x: window.screenX, y: window.screenY, w, h };
    }

    function reportOpened(pw) {
      if (ac.signal.aborted || !pw || pw === pipWindow) return;
      pipWindow = pw;
      pw.addEventListener?.(
        "resize",
        () => {
          if (pw === pipWindow && pw.width > 0 && pw.height > 0) {
            send({ type: "PIP_RECT_UPDATED", rect: readNativeRect(pw), dpr: devicePixelRatio || 1 });
          }
        },
        { signal: ac.signal },
      );
      if (opened) return;
      opened = true;
      subObs?.refresh?.();
      scheduleMediaSessionBind();
      // The native PiP window's screen position is not exposed to pages; the opener's position is a
      // placeholder and the engine matches on size.
      send({
        type: "PIP_OPENED",
        kind: "native",
        rect: readNativeRect(pw),
        dpr: devicePixelRatio || 1,
      });
    }
    function bindVideo() {
      const options = { signal: videoAc.signal };
      video.addEventListener("enterpictureinpicture", (e) => reportOpened(e.pictureInPictureWindow), options);
      video.addEventListener("leavepictureinpicture", () => {
        if (handoffInProgress || isHolding()) return;
        // The site's replacement may arrive shortly after it removes the old player.
        if (video.isConnected || !useMediaSession) leave();
      }, options);
      video.addEventListener("ended", nav.checkAutoAdvance, options);
      video.addEventListener("timeupdate", nav.checkAutoAdvance, options);
    }

    async function rebindVideo(nextVideo) {
      // A readiness wait can be superseded, but a native PiP request cannot be cancelled.
      if (handoffInProgress) await handoffInProgress.catch(() => {});
      if (ac.signal.aborted || !opened || !nextVideo?.isConnected) return;
      if (nextVideo === video && !isHolding()) return nav.reset();
      // Both the document scan and the episode poll can discover the same video.
      if (pendingVideo === nextVideo) return;
      const seq = ++rebindSeq;
      pendingVideo = nextVideo;
      const ready = await waitVideoReady(nextVideo, ac.signal, 8000);
      if (ac.signal.aborted || seq !== rebindSeq) return;
      if (!ready || !nextVideo.isConnected) {
        pendingVideo = null;
        return;
      }
      videoAc.abort();
      videoAc = new AbortController();
      ctx.video = video = nextVideo;
      nav.reset();
      bindVideo();
      subObs?.refresh?.();
      clearBindTimers();
      try {
        const pw = await handoff(nextVideo);
        if (ac.signal.aborted || seq !== rebindSeq) return;
        releaseHold();
        reportOpened(pw);
        scheduleMediaSessionBind();
      } catch {
        if (ac.signal.aborted || seq !== rebindSeq) return;
        if (!isHolding() && document.pictureInPictureElement !== nextVideo) {
          releaseHold();
          leave();
        }
      } finally {
        if (seq === rebindSeq) pendingVideo = null;
      }
    }

    bindVideo();
    if (ott) {
      const capture = { capture: true, signal: ac.signal };
      const isNextTarget = (e) => e.isTrusted && Navigation.isNextEpisodeTarget(ctx.siteId, e.target, video, document);
      document.addEventListener("pointerdown", (e) => {
        if (e.button !== 0 || document.pictureInPictureElement !== video || !isNextTarget(e)) return;
        beginHold();
        nav.watchEpisodeTransition();
      }, capture);
      // A very short press can beat the first canvas frame. Only defer that click.
      document.addEventListener("click", async (e) => {
        if (!holdPending || isHolding() || !isNextTarget(e)) return;
        const target = e.target;
        const click = new MouseEvent("click", e);
        e.preventDefault();
        e.stopImmediatePropagation();
        await holdPending;
        if (ac.signal.aborted) return;
        if (target.isConnected) target.dispatchEvent(click);
        else restoreVideo();
      }, capture);
    }
    Promise.resolve(request).then(reportOpened, leave);
    return {
      engineStateChanged(connected) {
        ctx.engineConnected = connected;
        if (!connected) engineBound = false;
        refreshOverlay();
      },
      bindingChanged(bound) {
        engineBound = bound;
        refreshOverlay();
      },
      rebindVideo,
      isTransitioning: () => isHolding() || nav.isTransitioning(),
      navigate: nav.navigate,
      suppressSeek: nav.suppressSeek,
      exit() {
        ac.abort();
        videoAc.abort();
        nav.stop();
        clearBindTimers();
        subObs?.stop?.();
        if (opened) {
          if (useMediaSession) bindMediaSession(false);
          send({ type: "PIP_SUBTITLE", text: "" });
          send({ type: "PIP_CLOSED" });
        }
        if (document.pictureInPictureElement === video || isHolding()) {
          document.exitPictureInPicture().catch(() => {});
        }
        releaseHold();
      },
    };
  }

  // DRM or an uncapturable element falls back to native PiP. Both checks are synchronous so the
  // click's user activation is still unspent when requestWindow/requestPictureInPicture runs.
  function startPip({ ctx, go, chatUrlFor, floatSize, videoRatio }) {
    const video = ctx.video;
    if (!video) return;
    let stream = null;
    if (!video.mediaKeys) {
      try {
        stream = video.captureStream();
      } catch {}
    }
    if (!stream) {
      // DRM players (Netflix and friends) often set disablePictureInPicture; the user asked for PiP
      // explicitly, so lift it for this request.
      video.disablePictureInPicture = false;
      return go("nativePip", video.requestPictureInPicture());
    }
    const chatUrl = chatUrlFor(ctx.site);
    const prefW = ctx.layout.pipWidth ?? DEFAULT_FLOAT_WIDTH;
    const maxHeight = videoRatio(video) > 1.1
      ? Math.min(MAX_FLOAT_HEIGHT, Math.max(420, Math.round((window.screen?.availHeight || 900) * 0.56)))
      : Math.max(prefW, MAX_FLOAT_HEIGHT);
    const size = floatSize(video, prefW, maxHeight);
    if (ctx.activeDocPipTabId != null && ctx.activeDocPipTabId !== ctx.myTabId) {
      for (const tr of stream.getTracks()) tr.stop();
      // The extension's player page cannot bridge SOOP chat to the broadcast tab.
      const popupChatUrl = ctx.siteId === "soop" ? null : chatUrl;
      const popupShowChat = Boolean(ctx.settings.showChat && popupChatUrl);
      const popupHeight = size.h + (popupShowChat ? (ctx.layout.pipChatHeight ?? PIP_CHAT_HEIGHT) : 0);
      return go("popupPip", {
        width: size.w, height: popupHeight, ratio: videoRatio(video), chatUrl: popupChatUrl, showChat: popupShowChat,
      });
    }
    const showChat = Boolean(ctx.settings.showChat && chatUrl);
    const height = size.h + (showChat ? (ctx.layout.pipChatHeight ?? PIP_CHAT_HEIGHT) : 0);
    go("docPip", { stream, chatUrl, win: documentPictureInPicture.requestWindow({ width: size.w, height }) });
  }

  globalThis.GhostPiPDocPip = Object.freeze({
    FEED_FOLLOW_MS,
    OTT_FOLLOW_MS,
    resizeDocPipWindow,
    buildPipDocument,
    enterDocPip,
    enterPopupPip,
    enterNativePip,
    startPip,
  });
})();
