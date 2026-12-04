(() => {
  "use strict";

  const Protocol = globalThis.GhostPiPProtocol;
  const Settings = globalThis.GhostPiPSettings;

  const SVG_NS = "http://www.w3.org/2000/svg";
  const ICON_PLAY = "M4 2.8a.6.6 0 0 1 .92-.51l8.4 5.2a.6.6 0 0 1 0 1.02l-8.4 5.2A.6.6 0 0 1 4 13.2V2.8Z";
  const ICON_PAUSE = "M3.5 2.5A.75.75 0 0 1 4.25 1.75h2a.75.75 0 0 1 .75.75v11a.75.75 0 0 1-.75.75h-2a.75.75 0 0 1-.75-.75v-11Zm5.5 0A.75.75 0 0 1 9.75 1.75h2a.75.75 0 0 1 .75.75v11a.75.75 0 0 1-.75.75h-2a.75.75 0 0 1-.75-.75v-11Z";
  const ICON_SEEK_BACK = "M7.6 3.1a.6.6 0 0 1 0 .85L5.25 6.3H9.5a4.5 4.5 0 1 1-4.24 6 .65.65 0 1 1 1.22-.44A3.2 3.2 0 1 0 9.5 7.6H5.25l2.35 2.35a.6.6 0 0 1-.85.85L3.38 7.42a.65.65 0 0 1 0-.92L6.75 3.1a.6.6 0 0 1 .85 0Z";
  const ICON_SEEK_FWD = "M8.4 3.1a.6.6 0 0 0 0 .85L10.75 6.3H6.5a4.5 4.5 0 1 0 4.24 6 .65.65 0 1 0-1.22-.44A3.2 3.2 0 1 1 6.5 7.6h4.25L8.4 9.95a.6.6 0 0 0 .85.85l3.37-3.38a.65.65 0 0 0 0-.92L9.25 3.1a.6.6 0 0 0-.85 0Z";
  const ICON_VOL_HIGH = "M2 6.2A.7.7 0 0 1 2.7 5.5h2.2l3.3-2.6a.6.6 0 0 1 .98.47v9.26a.6.6 0 0 1-.98.47L4.9 10.5H2.7a.7.7 0 0 1-.7-.7V6.2Zm9.1-1.35a.65.65 0 0 1 .92.04 4.7 4.7 0 0 1 0 6.22.65.65 0 1 1-.96-.88 3.4 3.4 0 0 0 0-4.46.65.65 0 0 1 .04-.92Zm1.9-1.9a.65.65 0 0 1 .92.05 7.2 7.2 0 0 1 0 10 .65.65 0 1 1-.97-.86 5.9 5.9 0 0 0 0-8.28.65.65 0 0 1 .05-.91Z";
  const ICON_VOL_LOW = "M2 6.2A.7.7 0 0 1 2.7 5.5h2.2l3.3-2.6a.6.6 0 0 1 .98.47v9.26a.6.6 0 0 1-.98.47L4.9 10.5H2.7a.7.7 0 0 1-.7-.7V6.2Zm9.1-1.35a.65.65 0 0 1 .92.04 4.7 4.7 0 0 1 0 6.22.65.65 0 1 1-.96-.88 3.4 3.4 0 0 0 0-4.46.65.65 0 0 1 .04-.92Z";
  const ICON_VOL_MUTE = "M2 6.2A.7.7 0 0 1 2.7 5.5h2.2l3.3-2.6a.6.6 0 0 1 .98.47v9.26a.6.6 0 0 1-.98.47L4.9 10.5H2.7a.7.7 0 0 1-.7-.7V6.2Zm8.85-.05a.65.65 0 0 1 .92 0L13 7.38l1.23-1.23a.65.65 0 1 1 .92.92L13.92 8.3l1.23 1.23a.65.65 0 0 1-.92.92L13 9.22l-1.23 1.23a.65.65 0 0 1-.92-.92L12.08 8.3l-1.23-1.23a.65.65 0 0 1 0-.92Z";

  const CONTROLS_CSS = `
    .pip-controls {
      position: absolute;
      left: 0;
      right: 0;
      bottom: 0;
      z-index: 10;
      padding: 20px 18px 11px 18px;
      background: linear-gradient(to top, rgba(2, 6, 23, 0.92) 0%, rgba(2, 6, 23, 0.58) 66%, rgba(2, 6, 23, 0) 100%);
      display: flex;
      flex-direction: column;
      gap: 5px;
      box-sizing: border-box;
      opacity: 0;
      pointer-events: none;
      user-select: none;
      transition: opacity 0.14s ease;
    }
    body:not([data-click-through]):hover .pip-controls,
    body[data-hovered] .pip-controls,
    body[data-controls-open] .pip-controls,
    body:not([data-click-through])[data-paused] .pip-controls {
      opacity: 1;
    }
    body:not([data-click-through]):hover .pip-controls .pip-seek,
    body:not([data-click-through]):hover .pip-controls .pip-ctrl-row,
    body[data-hovered] .pip-controls .pip-seek,
    body[data-hovered] .pip-controls .pip-ctrl-row,
    body[data-controls-open] .pip-controls .pip-seek,
    body[data-controls-open] .pip-controls .pip-ctrl-row,
    body:not([data-click-through])[data-paused] .pip-controls .pip-seek,
    body:not([data-click-through])[data-paused] .pip-controls .pip-ctrl-row {
      pointer-events: auto;
    }
    .pip-seek {
      position: relative;
      width: 100%;
      height: 14px;
      display: flex;
      align-items: center;
      cursor: pointer;
      touch-action: none;
      pointer-events: none;
    }
    .pip-seek[data-disabled] {
      cursor: default;
    }
    .pip-seek[hidden] {
      display: none !important;
    }
    .pip-seek-track {
      position: relative;
      width: 100%;
      height: 4px;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.24);
      overflow: hidden;
      transition: height 0.12s ease;
    }
    .pip-seek:not([data-disabled]):hover .pip-seek-track,
    .pip-seek[data-scrubbing] .pip-seek-track {
      height: 6px;
    }
    .pip-seek-buf {
      position: absolute;
      left: 0;
      top: 0;
      bottom: 0;
      width: 0%;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.34);
      pointer-events: none;
    }
    .pip-seek-fill {
      position: absolute;
      left: 0;
      top: 0;
      bottom: 0;
      width: 0%;
      border-radius: 999px;
      background: linear-gradient(90deg, #38bdf8 0%, #818cf8 100%);
      pointer-events: none;
    }
    .pip-seek[data-live-edge] .pip-seek-fill {
      background: linear-gradient(90deg, #ef4444 0%, #f87171 100%);
    }
    .pip-seek-thumb {
      position: absolute;
      top: 50%;
      left: 0%;
      width: 11px;
      height: 11px;
      border-radius: 50%;
      background: #f8fafc;
      box-shadow: 0 0 0 2px rgba(56, 189, 248, 0.55), 0 2px 6px rgba(0, 0, 0, 0.65);
      transform: translate(-50%, -50%) scale(0.8);
      pointer-events: none;
      transition: transform 0.12s ease;
    }
    .pip-seek:not([data-disabled]):hover .pip-seek-thumb,
    .pip-seek[data-scrubbing] .pip-seek-thumb {
      transform: translate(-50%, -50%) scale(1.12);
    }
    .pip-seek[data-disabled] .pip-seek-thumb {
      display: none;
    }
    .pip-seek-tip {
      position: absolute;
      bottom: 16px;
      left: 0%;
      transform: translateX(-50%);
      padding: 2px 6px;
      border-radius: 4px;
      background: rgba(15, 23, 42, 0.94);
      border: 1px solid rgba(125, 211, 252, 0.32);
      color: #f8fafc;
      font: 600 11px/1.2 "Pretendard", system-ui, "Malgun Gothic", sans-serif;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
      pointer-events: none;
      opacity: 0;
      transition: opacity 0.1s ease;
    }
    .pip-seek-tip[data-show] {
      opacity: 1;
    }
    .pip-ctrl-row {
      display: flex;
      align-items: center;
      gap: 4px;
      min-height: 26px;
      pointer-events: none;
    }
    .pip-ctrl-btn {
      all: unset;
      cursor: pointer;
      width: 26px;
      height: 26px;
      border-radius: 999px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      color: #f8fafc;
      flex: none;
      transition: background 0.12s ease, transform 0.1s ease;
    }
    .pip-ctrl-btn:hover {
      background: rgba(255, 255, 255, 0.18);
    }
    .pip-ctrl-btn:active {
      transform: scale(0.92);
    }
    .pip-ctrl-btn svg {
      width: 15px;
      height: 15px;
      fill: currentColor;
      display: block;
    }
    .pip-ctrl-btn[hidden] {
      display: none !important;
    }
    .pip-vol-wrap {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      flex: none;
    }
    .pip-vol-slider {
      position: relative;
      width: 56px;
      height: 18px;
      display: inline-flex;
      align-items: center;
      cursor: pointer;
      touch-action: none;
    }
    .pip-vol-track {
      position: relative;
      width: 100%;
      height: 3.5px;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.26);
      overflow: hidden;
    }
    .pip-vol-fill {
      position: absolute;
      left: 0;
      top: 0;
      bottom: 0;
      width: 100%;
      border-radius: 999px;
      background: #7dd3fc;
      pointer-events: none;
    }
    .pip-vol-thumb {
      position: absolute;
      top: 50%;
      left: 100%;
      width: 10px;
      height: 10px;
      border-radius: 50%;
      background: #fff;
      box-shadow: 0 1px 4px rgba(0, 0, 0, 0.65);
      transform: translate(-50%, -50%);
      pointer-events: none;
    }
    .pip-time-wrap {
      margin-left: 8px;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
      color: rgba(241, 245, 249, 0.94);
      font: 600 11.5px/1 "Pretendard", system-ui, "Malgun Gothic", sans-serif;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .pip-live-badge {
      all: unset;
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 3px 7px;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.12);
      color: #f8fafc;
      font: 700 10.5px/1 "Pretendard", system-ui, "Malgun Gothic", sans-serif;
      letter-spacing: 0.04em;
      cursor: pointer;
      transition: background 0.12s ease;
    }
    .pip-live-badge:hover {
      background: rgba(255, 255, 255, 0.22);
    }
    .pip-live-badge[data-static] {
      cursor: default;
    }
    .pip-live-badge[data-static]:hover {
      background: rgba(255, 255, 255, 0.12);
    }
    .pip-live-badge[hidden] {
      display: none !important;
    }
    .pip-live-dot {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: #ef4444;
      box-shadow: 0 0 6px rgba(239, 68, 68, 0.85);
      flex: none;
    }
    .pip-live-badge[data-behind] .pip-live-dot {
      background: #94a3b8;
      box-shadow: none;
    }
    .pip-subtitles {
      transition: bottom 0.14s ease;
    }
    body:not([data-click-through]):hover .pip-subtitles,
    body[data-hovered] .pip-subtitles,
    body[data-controls-open] .pip-subtitles,
    body:not([data-click-through])[data-paused] .pip-subtitles {
      bottom: max(8%, 62px);
    }
    @media (max-width: 350px) {
      .pip-ctrl-seek-step { display: none !important; }
      .pip-vol-slider { width: 42px; }
    }
    @media (max-width: 260px) {
      .pip-vol-slider { display: none; }
      .pip-controls { padding: 14px 12px 10px 12px; gap: 4px; }
      .pip-time-wrap { font-size: 10.5px; }
    }
    @media (max-height: 150px) {
      .pip-controls { padding: 10px 14px 8px 14px; gap: 2px; }
      .pip-ctrl-btn { width: 22px; height: 22px; }
      .pip-ctrl-btn svg { width: 13px; height: 13px; }
      .pip-seek { height: 11px; }
    }
  `;

  function makeSvg(doc, d) {
    const svg = doc.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("aria-hidden", "true");
    const path = doc.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    svg.append(path);
    return { svg, path };
  }

  function ratioFromPointer(el, clientX) {
    const r = el.getBoundingClientRect();
    if (!r || r.width <= 0) return 0;
    return Math.min(1, Math.max(0, (clientX - r.left) / r.width));
  }

  function create(
    doc,
    {
      t = (k) => k,
      isClickThrough = () => false,
      onTogglePlay,
      onSeekStep,
      onSeekTo,
      onJumpLive,
      onToggleMute,
      onSetVolume,
    } = {},
  ) {
    const root = doc.createElement("div");
    root.className = "pip-controls";
    root.dataset.role = "pipControls";

    // Seek bar
    const seekEl = doc.createElement("div");
    seekEl.className = "pip-seek";
    seekEl.setAttribute("role", "slider");
    seekEl.setAttribute("tabindex", "-1");
    seekEl.setAttribute("aria-valuemin", "0");
    seekEl.setAttribute("aria-valuemax", "100");
    seekEl.setAttribute("aria-valuenow", "0");
    seekEl.dataset.action = "seekBar";

    const seekTrack = doc.createElement("div");
    seekTrack.className = "pip-seek-track";
    const seekBuf = doc.createElement("div");
    seekBuf.className = "pip-seek-buf";
    const seekFill = doc.createElement("div");
    seekFill.className = "pip-seek-fill";
    seekTrack.append(seekBuf, seekFill);

    const seekThumb = doc.createElement("div");
    seekThumb.className = "pip-seek-thumb";
    const seekTip = doc.createElement("div");
    seekTip.className = "pip-seek-tip";
    seekEl.append(seekTrack, seekThumb, seekTip);

    // Controls row
    const row = doc.createElement("div");
    row.className = "pip-ctrl-row";

    const playBtn = doc.createElement("button");
    playBtn.type = "button";
    playBtn.className = "pip-ctrl-btn";
    playBtn.dataset.action = "playPause";
    playBtn.title = t("mediaPlayPause");
    playBtn.setAttribute("aria-label", t("mediaPlayPause"));
    const playIcon = makeSvg(doc, ICON_PAUSE);
    playBtn.append(playIcon.svg);

    const backBtn = doc.createElement("button");
    backBtn.type = "button";
    backBtn.className = "pip-ctrl-btn pip-ctrl-seek-step";
    backBtn.dataset.action = "seekBack";
    backBtn.title = t("mediaSeekBack");
    backBtn.setAttribute("aria-label", t("mediaSeekBack"));
    backBtn.append(makeSvg(doc, ICON_SEEK_BACK).svg);

    const fwdBtn = doc.createElement("button");
    fwdBtn.type = "button";
    fwdBtn.className = "pip-ctrl-btn pip-ctrl-seek-step";
    fwdBtn.dataset.action = "seekForward";
    fwdBtn.title = t("mediaSeekForward");
    fwdBtn.setAttribute("aria-label", t("mediaSeekForward"));
    fwdBtn.append(makeSvg(doc, ICON_SEEK_FWD).svg);

    const volWrap = doc.createElement("div");
    volWrap.className = "pip-vol-wrap";

    const muteBtn = doc.createElement("button");
    muteBtn.type = "button";
    muteBtn.className = "pip-ctrl-btn";
    muteBtn.dataset.action = "toggleMute";
    muteBtn.title = t("toggleMute");
    muteBtn.setAttribute("aria-label", t("toggleMute"));
    const volIcon = makeSvg(doc, ICON_VOL_HIGH);
    muteBtn.append(volIcon.svg);

    const volSlider = doc.createElement("div");
    volSlider.className = "pip-vol-slider";
    volSlider.setAttribute("role", "slider");
    volSlider.setAttribute("tabindex", "-1");
    volSlider.setAttribute("aria-valuemin", "0");
    volSlider.setAttribute("aria-valuemax", "100");
    volSlider.setAttribute("aria-valuenow", "100");
    volSlider.dataset.action = "volumeBar";
    const volTrack = doc.createElement("div");
    volTrack.className = "pip-vol-track";
    const volFill = doc.createElement("div");
    volFill.className = "pip-vol-fill";
    volTrack.append(volFill);
    const volThumb = doc.createElement("div");
    volThumb.className = "pip-vol-thumb";
    volSlider.append(volTrack, volThumb);
    volWrap.append(muteBtn, volSlider);

    const timeWrap = doc.createElement("div");
    timeWrap.className = "pip-time-wrap";
    const liveBtn = doc.createElement("button");
    liveBtn.type = "button";
    liveBtn.className = "pip-live-badge";
    liveBtn.dataset.action = "jumpLive";
    liveBtn.hidden = true;
    const liveDot = doc.createElement("span");
    liveDot.className = "pip-live-dot";
    liveBtn.append(liveDot, doc.createTextNode("LIVE"));
    const timeText = doc.createElement("span");
    timeText.className = "pip-time";
    timeText.textContent = "0:00 / 0:00";
    timeWrap.append(liveBtn, timeText);

    row.append(playBtn, backBtn, fwdBtn, volWrap, timeWrap);
    root.append(seekEl, row);

    let state = Protocol.readVideoMediaState(null);
    let draggingSeek = false;
    let draggingVol = false;
    let introActive = false;
    let introTimer = null;
    let lastSeekCommitAt = 0;
    let pendingSeekTarget = null;

    function syncControlsOpenAttr() {
      const open = draggingSeek || draggingVol || (introActive && !isClickThrough());
      doc.body.toggleAttribute("data-controls-open", open);
    }

    function flashIntro(ms = 1800) {
      if (isClickThrough()) return;
      introActive = true;
      syncControlsOpenAttr();
      clearTimeout(introTimer);
      introTimer = setTimeout(() => {
        introActive = false;
        syncControlsOpenAttr();
      }, ms);
    }

    function renderSeekVisual(ratio, tipText = null, tipRatio = null) {
      const pct = `${(Math.min(1, Math.max(0, ratio)) * 100).toFixed(3)}%`;
      seekFill.style.width = pct;
      seekThumb.style.left = pct;
      seekEl.setAttribute("aria-valuenow", String(Math.round(ratio * 100)));
      if (tipText != null && tipRatio != null) {
        seekTip.textContent = tipText;
        const clampedTip = Math.min(92, Math.max(8, tipRatio * 100));
        seekTip.style.left = `${clampedTip.toFixed(1)}%`;
        seekTip.setAttribute("data-show", "");
      }
    }

    function tipLabelForRatio(r) {
      const tSec = Protocol.seekTimeFromRatio(state, r);
      if (tSec == null) return null;
      if (state.isLive) {
        const behind = Math.max(0, (state.seekEnd ?? 0) - tSec);
        return behind <= 8 ? "LIVE" : `-${Protocol.formatMediaTime(behind)}`;
      }
      return Protocol.formatMediaTime(tSec);
    }

    function renderVolumeVisual(vol, muted) {
      const eff = muted ? 0 : Math.min(1, Math.max(0, vol));
      const pct = `${Math.round(eff * 100)}%`;
      volFill.style.width = pct;
      volThumb.style.left = pct;
      volSlider.setAttribute("aria-valuenow", String(Math.round(eff * 100)));
      const iconPath = eff <= 0.001 ? ICON_VOL_MUTE : eff < 0.5 ? ICON_VOL_LOW : ICON_VOL_HIGH;
      if (volIcon.path.getAttribute("d") !== iconPath) {
        volIcon.path.setAttribute("d", iconPath);
      }
    }

    function update(nextState) {
      if (!nextState || typeof nextState !== "object") return;
      state = nextState;

      doc.body.toggleAttribute("data-paused", Boolean(state.paused));
      const pIcon = state.paused || state.ended ? ICON_PLAY : ICON_PAUSE;
      if (playIcon.path.getAttribute("d") !== pIcon) {
        playIcon.path.setAttribute("d", pIcon);
      }

      const canSeek = Boolean(state.canSeek);
      const hideSeekBar = Boolean(state.hideSeekBar);
      seekEl.hidden = hideSeekBar;
      seekEl.toggleAttribute("data-disabled", !canSeek);
      seekEl.toggleAttribute("data-live-edge", Boolean(state.isLive && state.atLiveEdge));
      backBtn.hidden = !canSeek;
      fwdBtn.hidden = !canSeek;

      if (!draggingSeek && !hideSeekBar) {
        const bufPct = `${(Math.min(1, Math.max(0, state.bufferedRatio ?? 0)) * 100).toFixed(2)}%`;
        seekBuf.style.width = bufPct;
        renderSeekVisual(state.progress ?? 0);
      }

      if (state.isLive) {
        liveBtn.hidden = false;
        const behind = Boolean(canSeek && !state.atLiveEdge && (state.behindLiveSec ?? 0) > 12);
        liveBtn.toggleAttribute("data-behind", behind);
        liveBtn.toggleAttribute("data-static", !canSeek);
        timeText.textContent = behind ? `-${Protocol.formatMediaTime(state.behindLiveSec)}` : "";
      } else {
        liveBtn.hidden = true;
        liveBtn.removeAttribute("data-static");
        const cur = draggingSeek && pendingSeekTarget != null ? pendingSeekTarget : state.currentTime;
        timeText.textContent = `${Protocol.formatMediaTime(cur)} / ${Protocol.formatMediaTime(state.duration ?? 0)}`;
      }

      if (!draggingVol) {
        renderVolumeVisual(state.volume ?? 1, Boolean(state.muted));
      }
    }

    // Button listeners
    playBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      onTogglePlay?.();
    });
    backBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      onSeekStep?.(-1);
    });
    fwdBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      onSeekStep?.(1);
    });
    muteBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      onToggleMute?.();
    });
    liveBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (!state.canSeek) return;
      onJumpLive?.();
    });

    // Seek bar pointer interaction (works both for native drag and engine hold-click PostMessageW)
    let seekStartX = 0;
    let seekMoved = false;

    seekEl.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || !state.canSeek) return;
      e.preventDefault();
      e.stopPropagation();
      const r = ratioFromPointer(seekEl, e.clientX);
      const target = Protocol.seekTimeFromRatio(state, r);
      if (target == null) return;
      draggingSeek = true;
      seekStartX = e.clientX;
      seekMoved = false;
      pendingSeekTarget = target;
      lastSeekCommitAt = performance.now();
      seekEl.setAttribute("data-scrubbing", "");
      syncControlsOpenAttr();
      try {
        seekEl.setPointerCapture(e.pointerId);
      } catch {}
      renderSeekVisual(r, tipLabelForRatio(r), r);
      if (!state.isLive) {
        timeText.textContent = `${Protocol.formatMediaTime(target)} / ${Protocol.formatMediaTime(state.duration ?? 0)}`;
      }
    });

    seekEl.addEventListener("pointermove", (e) => {
      if (!state.canSeek) return;
      const r = ratioFromPointer(seekEl, e.clientX);
      const label = tipLabelForRatio(r);
      if (!draggingSeek) {
        if (label != null) {
          seekTip.textContent = label;
          const clampedTip = Math.min(92, Math.max(8, r * 100));
          seekTip.style.left = `${clampedTip.toFixed(1)}%`;
          seekTip.setAttribute("data-show", "");
        }
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      if (Math.abs(e.clientX - seekStartX) >= 2) seekMoved = true;
      const target = Protocol.seekTimeFromRatio(state, r);
      if (target == null) return;
      pendingSeekTarget = target;
      renderSeekVisual(r, label, r);
      if (!state.isLive) {
        timeText.textContent = `${Protocol.formatMediaTime(target)} / ${Protocol.formatMediaTime(state.duration ?? 0)}`;
      }
      const now = performance.now();
      if (seekMoved && now - lastSeekCommitAt >= 80) {
        lastSeekCommitAt = now;
        onSeekTo?.(target, { final: false });
      }
    });

    const endSeek = (e) => {
      if (!draggingSeek) return;
      e?.stopPropagation?.();
      const target = pendingSeekTarget;
      draggingSeek = false;
      seekMoved = false;
      pendingSeekTarget = null;
      seekEl.removeAttribute("data-scrubbing");
      seekTip.removeAttribute("data-show");
      syncControlsOpenAttr();
      if (target != null) {
        onSeekTo?.(target, { final: true });
      }
    };
    seekEl.addEventListener("pointerup", endSeek);
    seekEl.addEventListener("pointercancel", endSeek);
    seekEl.addEventListener("pointerleave", () => {
      if (!draggingSeek) seekTip.removeAttribute("data-show");
    });

    // Volume slider pointer interaction
    let lastVolCommitAt = 0;
    let pendingVol = null;
    let volStartX = 0;
    let volMoved = false;

    volSlider.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const v = Math.round(ratioFromPointer(volSlider, e.clientX) * 100) / 100;
      draggingVol = true;
      volStartX = e.clientX;
      volMoved = false;
      pendingVol = v;
      lastVolCommitAt = performance.now();
      syncControlsOpenAttr();
      try {
        volSlider.setPointerCapture(e.pointerId);
      } catch {}
      renderVolumeVisual(v, v <= 0.001);
    });

    volSlider.addEventListener("pointermove", (e) => {
      if (!draggingVol) return;
      e.preventDefault();
      e.stopPropagation();
      if (Math.abs(e.clientX - volStartX) >= 2) volMoved = true;
      const v = Math.round(ratioFromPointer(volSlider, e.clientX) * 100) / 100;
      pendingVol = v;
      renderVolumeVisual(v, v <= 0.001);
      const now = performance.now();
      if (volMoved && now - lastVolCommitAt >= 50) {
        lastVolCommitAt = now;
        onSetVolume?.(v, { final: false });
      }
    });

    const endVol = (e) => {
      if (!draggingVol) return;
      e?.stopPropagation?.();
      const v = pendingVol;
      draggingVol = false;
      volMoved = false;
      pendingVol = null;
      syncControlsOpenAttr();
      if (v != null) {
        onSetVolume?.(v, { final: true });
      }
    };
    volSlider.addEventListener("pointerup", endVol);
    volSlider.addEventListener("pointercancel", endVol);

    volWrap.addEventListener(
      "wheel",
      (e) => {
        if (e.ctrlKey || e.shiftKey) return;
        e.preventDefault();
        e.stopPropagation();
        if (!e.deltaY) return;
        const base = state.muted ? 0 : (state.volume ?? 1);
        const step = e.deltaY < 0 ? 0.05 : -0.05;
        const next = Math.round(Math.min(1, Math.max(0, base + step)) * 100) / 100;
        renderVolumeVisual(next, next <= 0.001);
        onSetVolume?.(next, { final: true });
      },
      { passive: false },
    );

    function handleKeydown(e) {
      if (!e || e.ctrlKey || e.altKey || e.shiftKey || e.metaKey) return false;
      if (Settings?.isEditableTarget?.(e.target)) return false;
      if (e.code === "Space" || e.code === "KeyK") {
        e.preventDefault();
        onTogglePlay?.();
        return true;
      }
      if (e.code === "ArrowLeft") {
        if (!state.canSeek) return false;
        e.preventDefault();
        onSeekStep?.(-1);
        return true;
      }
      if (e.code === "ArrowRight") {
        if (!state.canSeek) return false;
        e.preventDefault();
        onSeekStep?.(1);
        return true;
      }
      if (e.code === "KeyM") {
        e.preventDefault();
        onToggleMute?.();
        return true;
      }
      return false;
    }

    function destroy() {
      clearTimeout(introTimer);
      draggingSeek = false;
      draggingVol = false;
      introActive = false;
    }

    return {
      el: root,
      update,
      flashIntro,
      syncClickThrough: syncControlsOpenAttr,
      handleKeydown,
      isInteracting: () => draggingSeek || draggingVol,
      destroy,
    };
  }

  globalThis.GhostPiPControls = Object.freeze({
    CONTROLS_CSS,
    create,
  });
})();
