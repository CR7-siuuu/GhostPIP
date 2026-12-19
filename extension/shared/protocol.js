(() => {
  "use strict";

  const PIP_KINDS = Object.freeze(["native", "document", "popup"]);
  const RECT_POS_MAX = 100000;
  const RECT_SIZE_MIN = 1;
  const RECT_SIZE_MAX = 20000;
  const DPR_MIN = 0.25;
  const DPR_MAX = 8;
  const DELTA_H_MAX = 4000;
  const RECONNECT_BASE_MS = 1000;
  const RECONNECT_MAX_MS = 60000;

  // Chrome's DNR rejects the combined regex (memoryLimitExceeded). Register the two
  // groups separately and use their union for the JavaScript allowlist.
  const CHAT_FRAME_PATTERNS = [
    "chzzk\\.naver\\.com/live/[^/?#]+/chat|www\\.youtube\\.com/live_chat|www\\.twitch\\.tv/popout/[^/?#]+/chat",
    "play\\.sooplive\\.(com|co\\.kr)/[^/?#]+(/\\d+)?\\?vtype=chat$",
  ];
  const CHAT_FRAME_REGEX = "^https://(" + CHAT_FRAME_PATTERNS.join("|") + ")";
  // Only chzzk's chat sends CSP, and its whole policy is frame-ancestors, so removing it loses nothing else.
  const CHAT_CSP_REGEX = "^https://chzzk\\.naver\\.com/live/[^/?#]+/chat";
  const CHAT_HOST_DOMAINS = Object.freeze(["youtube.com", "chzzk.naver.com", "twitch.tv", "sooplive.com", "sooplive.co.kr"]);
  const CHAT_ORIGINS = Object.freeze([
    "https://chzzk.naver.com",
    "https://www.youtube.com",
    "https://www.twitch.tv",
    "https://play.sooplive.com",
    "https://play.sooplive.co.kr",
  ]);
  const chatFrameRe = new RegExp(CHAT_FRAME_REGEX);

  const ALL_SITES_ORIGINS = Object.freeze(["http://*/*", "https://*/*"]);
  const ALL_SITES_SCRIPT_ID = "ghostpip-all-sites";
  const CONTENT_JS = Object.freeze([
    "shared/settings.js",
    "shared/protocol.js",
    "shared/pip-controls.js",
    "content/dodge.js",
    "content/subtitles.js",
    "content/heuristics.js",
    "content/navigation.js",
    "content/overlay-ui.js",
    "content/relay.js",
    "content/doc-pip.js",
    "content/content.js",
  ]);
  const CONTENT_CSS = Object.freeze(["content/overlay.css"]);
  const TEST_HOOKS_KEY = "gpTestHooks";

  const REVIEW_PROMPT_THRESHOLD = 5;
  const DEFAULT_REVIEW_URL = "https://chromewebstore.google.com/detail/aobdinpjpmbnmbikjkmolfgeoooabfaa/reviews";
  const STORE_REVIEW_URLS = Object.freeze({
    aobdinpjpmbnmbikjkmolfgeoooabfaa: DEFAULT_REVIEW_URL,
    bjoajcopnpdegaaglhdnagcpmeljlghm: "https://microsoftedge.microsoft.com/addons/detail/bjoajcopnpdegaaglhdnagcpmeljlghm",
  });

  const LAYOUT = Object.freeze({
    DEFAULT_WIDTH: 480,
    MIN_WIDTH: 140,
    MAX_WIDTH: 2560,
    MIN_HEIGHT: 90,
    MAX_HEIGHT: 2160,
    MIN_CHAT_HEIGHT: 120,
    PIP_CHAT_HEIGHT: 420,
    CHAT_SIZE_STEP: 80,
    WHEEL_OPACITY_STEP: 0.05,
  });

  const isInt = (v, min) => Number.isInteger(v) && v >= min;
  const isTabId = (v) => isInt(v, -1);
  const isPipKind = (k) => PIP_KINDS.includes(k);
  const isDpr = (v) => Number.isFinite(v) && v >= DPR_MIN && v <= DPR_MAX;

  function reviewUrlFor(extensionId) {
    return typeof extensionId === "string" && Object.hasOwn(STORE_REVIEW_URLS, extensionId)
      ? STORE_REVIEW_URLS[extensionId]
      : DEFAULT_REVIEW_URL;
  }

  function sanitizeReviewPrompt(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { count: 0, shown: false };
    // Accept plain objects across realms, including null-prototype dictionaries.
    const proto = Object.getPrototypeOf(raw);
    if (proto !== null && (Object.getPrototypeOf(proto) !== null || proto.constructor?.name !== "Object")) {
      return { count: 0, shown: false };
    }
    const count = Number.isFinite(raw.count) ? Math.trunc(raw.count) : 0;
    return { count: Math.max(0, Math.min(REVIEW_PROMPT_THRESHOLD, count)), shown: raw.shown === true };
  }

  function recordPipOpenForReview(raw) {
    const state = sanitizeReviewPrompt(raw);
    if (state.shown || state.count >= REVIEW_PROMPT_THRESHOLD) return { state, changed: false };
    return { state: { count: state.count + 1, shown: false }, changed: true };
  }

  function shouldShowReviewPrompt(raw, { enabled = true } = {}) {
    const state = sanitizeReviewPrompt(raw);
    return Boolean(enabled && !state.shown && state.count >= REVIEW_PROMPT_THRESHOLD);
  }

  function markReviewPromptShown(raw) {
    const state = sanitizeReviewPrompt(raw);
    return { count: state.count, shown: true };
  }

  function sanitizeRect(r) {
    if (!r || typeof r !== "object") return null;
    const { x, y, w, h } = r;
    if (![x, y, w, h].every(Number.isFinite)) return null;
    if (Math.abs(x) > RECT_POS_MAX || Math.abs(y) > RECT_POS_MAX) return null;
    if (w < RECT_SIZE_MIN || w > RECT_SIZE_MAX || h < RECT_SIZE_MIN || h > RECT_SIZE_MAX) return null;
    return { x, y, w, h };
  }

  function clampDeltaH(v) {
    return Number.isFinite(v) ? Math.max(-DELTA_H_MAX, Math.min(DELTA_H_MAX, v)) : null;
  }

  function savedBoundsFor(kind, b) {
    if (!b || typeof b !== "object" || !Number.isFinite(b.x) || !Number.isFinite(b.y)) return null;
    if (Math.abs(b.x) > RECT_POS_MAX || Math.abs(b.y) > RECT_POS_MAX) return null;
    const size = (v) => (b.kind === "native" && Number.isFinite(v) && v >= 0 && v <= RECT_SIZE_MAX ? v : 0);
    if (kind === "native") return { x: b.x, y: b.y, w: size(b.w), h: size(b.h) };
    if (kind === "document" || kind === "popup") return { x: b.x, y: b.y, w: 0, h: 0 };
    return null;
  }

  // Returns null when the entry would hand the engine an out-of-contract field.
  function buildPipOpenedEngineMsg(saved, pip, pipBounds) {
    if (!saved || !isInt(saved.tabId, 0) || !isPipKind(saved.kind) || !isDpr(saved.dpr)) return null;
    const rect = sanitizeRect(saved.rect);
    if (!rect) return null;
    const payload = { v: 1, type: "PIP_OPENED", tabId: saved.tabId, kind: saved.kind, rect, dpr: saved.dpr };
    if (Object.keys(pip || {}).length === 1) {
      const savedBounds = savedBoundsFor(saved.kind, pipBounds);
      if (savedBounds) payload.savedBounds = savedBounds;
    }
    return payload;
  }

  function isEngineMessage(msg) {
    return Boolean(msg && typeof msg === "object" && msg.v === 1 && typeof msg.type === "string");
  }

  function reconnectDelayMs(attempt) {
    return Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** Math.max(0, attempt));
  }

  function classifyHostError(message) {
    if (/access to the specified native messaging host is forbidden/i.test(message)) return "forbidden";
    if (/native messaging host not found/i.test(message)) return "missing";
    return null;
  }

  // Both permanent errors should suppress automatic retries, including for older callers.
  function isHostMissingError(message) {
    return classifyHostError(message) !== null;
  }

  function isAllowedChatUrl(url) {
    if (typeof url !== "string" || !chatFrameRe.test(url)) return false;
    try {
      return CHAT_ORIGINS.includes(new URL(url).origin);
    } catch {
      return false;
    }
  }

  function chatFramingRules(extensionId, tabIds = []) {
    const scopes = [{ initiatorDomains: [...CHAT_HOST_DOMAINS, extensionId] }];
    if (tabIds.length) scopes.push({ tabIds: [...tabIds] });
    const rules = [];
    for (const scope of scopes) {
      const remove = (regexFilter, ...headers) => {
        rules.push({
          id: rules.length + 1,
          priority: 1,
          action: {
            type: "modifyHeaders",
            responseHeaders: headers.map((header) => ({ header, operation: "remove" })),
          },
          condition: { regexFilter, resourceTypes: ["sub_frame"], ...scope },
        });
      };
      for (const pattern of CHAT_FRAME_PATTERNS) {
        remove("^https://(" + pattern + ")", "x-frame-options", "frame-options");
      }
      remove(CHAT_CSP_REGEX, "content-security-policy");
    }
    return rules;
  }

  // Both PiP windows build their UI before Chrome reports the actual window rect.
  // Wait for the worker to install the session rules before navigating the iframe.
  function createChatSession(send, attach) {
    let opened = false;
    let visible = false;
    async function setVisible(next) {
      visible = next;
      if (!opened) return;
      const res = await send({ type: "PIP_CHAT_STATE", visible });
      if (res?.ok && visible && next) attach();
    }
    async function open(message) {
      const initial = visible;
      const res = await send({ ...message, chatVisible: initial });
      if (res?.ok) {
        opened = true;
        if (initial !== visible) await setVisible(visible);
        else if (visible && res.chatVisible !== false) attach();
      }
      return res;
    }
    return { open, setVisible };
  }

  function siteIdFrom(site, url) {
    for (const src of [].concat(site?.idFrom ?? [])) {
      if (!src || typeof src !== "object") continue;
      if ("param" in src) {
        const id = url.searchParams.get(src.param);
        if (id) return id;
      } else if (Number.isInteger(src.pathIndex)) {
        if (src.pathPrefix && !url.pathname.startsWith(src.pathPrefix)) continue;
        const id = url.pathname.split("/")[src.pathIndex];
        if (id) return id;
      }
    }
    return null;
  }

  function chatUrlFor(site, href) {
    if (!site?.chatPopoutUrl) return null;
    let url;
    try {
      url = new URL(href);
    } catch {
      return null;
    }
    if (url.searchParams.get("vtype") === "chat") return null;
    const id = siteIdFrom(site, url);
    if (!id) return null;
    const broadNo = url.pathname.split("/")[2];
    const out = site.chatPopoutUrl
      .replace("{origin}", url.origin)
      .replace("/{broadNo}", /^\d+$/.test(broadNo) ? `/${broadNo}` : "")
      .replace(/\{(?:videoId|channelId|channel)\}/g, encodeURIComponent(id));
    return isAllowedChatUrl(out) ? out : null;
  }

  function mediaTargetCandidates({ preferredTabId = null, sourceByPopupTab = new Map(), pip = {} }) {
    const out = [];
    const push = (id) => {
      if (isInt(id, 0) && !out.includes(id)) out.push(id);
    };
    if (isInt(preferredTabId, 0)) {
      push(sourceByPopupTab.get(preferredTabId) ?? pip?.[preferredTabId]?.sourceTabId ?? preferredTabId);
    }
    const entries = Object.values(pip || {});
    for (let i = entries.length - 1; i >= 0; i--) {
      const e = entries[i];
      push(Number.isFinite(e?.sourceTabId) ? e.sourceTabId : e?.tabId);
    }
    return out;
  }

  function pickFallbackTab(tabs, isSite) {
    return (
      tabs.find((t) => t.active && isSite(t)) ||
      tabs.find((t) => t.audible && isSite(t)) ||
      tabs.find(isSite) ||
      tabs.find((t) => t.active) ||
      tabs.find((t) => t.audible) ||
      tabs[0] ||
      null
    );
  }

  function sanitizeLayout(raw) {
    const L = LAYOUT;
    const inRange = (v, min, max) => Number.isFinite(v) && v >= min && v <= max;
    const pos =
      raw?.pos && typeof raw.pos === "object" && Number.isFinite(raw.pos.rx) && Number.isFinite(raw.pos.ry)
        ? { rx: Math.min(1, Math.max(0, raw.pos.rx)), ry: Math.min(1, Math.max(0, raw.pos.ry)) }
        : null;
    const pipPos =
      raw?.pipPos && typeof raw.pipPos === "object" && Number.isFinite(raw.pipPos.x) && Number.isFinite(raw.pipPos.y)
        ? { x: Math.round(raw.pipPos.x), y: Math.round(raw.pipPos.y) }
        : null;
    const chatSize = (v) => (inRange(v, L.MIN_CHAT_HEIGHT, L.MAX_HEIGHT) ? Math.round(v) : null);
    return {
      width: inRange(raw?.width, L.MIN_WIDTH, L.MAX_WIDTH) ? Math.round(raw.width) : L.DEFAULT_WIDTH,
      height: inRange(raw?.height, L.MIN_HEIGHT, L.MAX_HEIGHT) ? Math.round(raw.height) : null,
      aspectRatio: Number.isFinite(raw?.aspectRatio) && raw.aspectRatio > 0.05 && raw.aspectRatio < 20 ? Number(raw.aspectRatio) : null,
      pos,
      chatOpen: Boolean(raw?.chatOpen),
      chatHeight: chatSize(raw?.chatHeight),
      pipChatHeight: chatSize(raw?.pipChatHeight),
      pipWidth: inRange(raw?.pipWidth, L.MIN_WIDTH, L.MAX_WIDTH) ? Math.round(raw.pipWidth) : null,
      pipPos,
    };
  }

  function boostVideoSdp(sdp) {
    if (typeof sdp !== "string") return sdp;
    return sdp.split(/(?=^m=)/m).map((section) => {
      if (!section.startsWith("m=video ")) return section;
      if (!/^b=AS:/im.test(section)) {
        section = section.replace(/^(m=video [^\r\n]*)(\r?\n)/, "$1$2b=AS:12000$2");
      }
      return section.replace(/^a=fmtp:\d+ [^\r\n]*/gm, (line) => {
        if (/x-google-max-bitrate=/i.test(line)) return line;
        if (!/x-google-min-bitrate=/i.test(line)) line += ";x-google-min-bitrate=4000";
        if (!/x-google-start-bitrate=/i.test(line)) line += ";x-google-start-bitrate=8000";
        return line + ";x-google-max-bitrate=12000";
      });
    }).join("");
  }

  function resizePipWindow(w, deltaH) {
    if (!w || w.closed) return;
    try {
      const prevH = w.outerHeight;
      const nextH = Math.max(180, prevH + deltaH);
      const availTop = w.screen?.availTop ?? 0;
      const availH = w.screen?.availHeight ?? 1080;
      const inBottomHalf = w.screenY + prevH / 2 > availTop + availH / 2;
      if (inBottomHalf && deltaH > 0) {
        w.moveTo(w.screenX, Math.max(availTop, w.screenY - deltaH));
        w.resizeTo(w.outerWidth, nextH);
      } else if (inBottomHalf && deltaH < 0) {
        w.resizeTo(w.outerWidth, nextH);
        w.moveTo(w.screenX, w.screenY - deltaH);
      } else {
        w.resizeTo(w.outerWidth, nextH);
      }
    } catch {}
  }

  function isBottomEdgeChatResize({ chatShown, frameConnected, pointerAgeMs, pointerX, pointerY, prevW, prevH, dw, dh }) {
    return Boolean(
      chatShown &&
        frameConnected &&
        pointerAgeMs < 1500 &&
        pointerY >= prevH - 24 &&
        pointerX > 16 &&
        pointerX < prevW - 16 &&
        dw === 0 &&
        Math.abs(dh) >= 1,
    );
  }

  function computeResizeRect(sr, dir, dx, dy, vp) {
    const startW = sr.r - sr.l;
    const startH = sr.b - sr.t;
    const hasW = dir.includes("w");
    const hasE = dir.includes("e");
    const hasN = dir.includes("n");
    const hasS = dir.includes("s");
    const maxW = hasW ? sr.r : hasE ? vp.r - sr.l : vp.r;
    const maxH = hasN ? sr.b : hasS ? vp.b - sr.t : vp.b;
    const rawW = hasE ? startW + dx : hasW ? startW - dx : startW;
    const rawH = hasS ? startH + dy : hasN ? startH - dy : startH;
    const w = Math.round(
      Math.min(Math.max(LAYOUT.MIN_WIDTH, rawW), Math.max(LAYOUT.MIN_WIDTH, Math.min(LAYOUT.MAX_WIDTH, maxW))),
    );
    const h = Math.round(
      Math.min(Math.max(LAYOUT.MIN_HEIGHT, rawH), Math.max(LAYOUT.MIN_HEIGHT, Math.min(LAYOUT.MAX_HEIGHT, maxH))),
    );
    const x = Math.max(0, hasW ? sr.r - w : sr.l);
    const y = Math.max(0, hasN ? sr.b - h : sr.t);
    return { x, y, w, h };
  }

  function moveWindowWithinScreen(w, pipPos) {
    if (!w || w.closed || !pipPos || !Number.isFinite(pipPos.x) || !Number.isFinite(pipPos.y)) return false;
    try {
      const availL = w.screen?.availLeft ?? 0;
      const availT = w.screen?.availTop ?? 0;
      const availW = w.screen?.availWidth ?? 1920;
      const availH = w.screen?.availHeight ?? 1080;
      const cx = Math.min(Math.max(availL, pipPos.x), Math.max(availL, availL + availW - w.outerWidth));
      const cy = Math.min(Math.max(availT, pipPos.y), Math.max(availT, availT + availH - w.outerHeight));
      w.moveTo(cx, cy);
      return true;
    } catch {
      return false;
    }
  }

  function canSeekOnSite(siteId, hostname = "", pathname = "", { chzzkLiveSeekable = false } = {}) {
    const host = String(hostname || "").toLowerCase();
    const path = String(pathname || "");
    if (siteId === "chzzk" || (host === "chzzk.naver.com" && path.startsWith("/live/"))) {
      return Boolean(chzzkLiveSeekable);
    }
    if (siteId === "twitch") return false;
    if ((siteId === "soop" && /^play\./i.test(host)) || /^play\.sooplive\.(com|co\.kr)$/i.test(host)) return false;
    return true;
  }

  function formatMediaTime(sec) {
    if (!Number.isFinite(sec)) return "0:00";
    const neg = sec < 0;
    const total = Math.floor(Math.abs(sec));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const prefix = neg ? "-" : "";
    if (h > 0) return `${prefix}${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
    return `${prefix}${m}:${String(s).padStart(2, "0")}`;
  }

  function readVideoMediaState(video, { isLiveHint = false, allowSeek = true, tabMuted = false } = {}) {
    const seekAllowed = Boolean(allowSeek);
    if (!video) {
      return {
        paused: true,
        ended: false,
        currentTime: 0,
        duration: null,
        seekStart: 0,
        seekEnd: 0,
        bufferedEnd: 0,
        isLive: Boolean(isLiveHint),
        behindLiveSec: 0,
        atLiveEdge: true,
        canSeek: false,
        hideSeekBar: !seekAllowed,
        progress: isLiveHint ? 1 : 0,
        bufferedRatio: isLiveHint ? 1 : 0,
        volume: 1,
        muted: Boolean(tabMuted),
        tabMuted: Boolean(tabMuted),
      };
    }

    const paused = Boolean(video.paused);
    const ended = Boolean(video.ended);
    const currentTime = Number.isFinite(video.currentTime) && video.currentTime >= 0 ? video.currentTime : 0;
    const rawDuration = video.duration;
    const finiteDuration = Number.isFinite(rawDuration) && rawDuration > 0 ? rawDuration : null;

    let seekStart = 0;
    let seekEnd = 0;
    try {
      const sk = video.seekable;
      if (sk && sk.length > 0) {
        const s0 = sk.start(0);
        const e0 = sk.end(sk.length - 1);
        if (Number.isFinite(s0) && Number.isFinite(e0) && e0 >= s0) {
          seekStart = Math.max(0, s0);
          seekEnd = Math.max(seekStart, e0);
        }
      }
    } catch {}

    let bufferedEnd = currentTime;
    try {
      const bf = video.buffered;
      if (bf && bf.length > 0) {
        for (let i = 0; i < bf.length; i++) {
          const bs = bf.start(i);
          const be = bf.end(i);
          if (Number.isFinite(bs) && Number.isFinite(be) && currentTime >= bs - 0.5 && currentTime <= be + 0.5) {
            bufferedEnd = Math.max(bufferedEnd, be);
          }
        }
        const lastEnd = bf.end(bf.length - 1);
        if (Number.isFinite(lastEnd) && bufferedEnd <= currentTime) {
          bufferedEnd = Math.max(currentTime, lastEnd);
        }
      }
    } catch {}

    const isLive = Boolean(!finiteDuration || isLiveHint);
    const volume = Number.isFinite(video.volume) ? Math.min(1, Math.max(0, video.volume)) : 1;
    const muted = Boolean(video.muted || tabMuted || volume <= 0.001);

    if (isLive) {
      const effEnd = Math.max(seekEnd, finiteDuration ?? 0, currentTime);
      const effStart = Math.min(seekStart, effEnd);
      const span = effEnd - effStart;
      const canSeek = seekAllowed && span > 15;
      const behindLiveSec = canSeek ? Math.max(0, effEnd - currentTime) : 0;
      const atLiveEdge = !canSeek || behindLiveSec <= 12;
      const progress = canSeek ? Math.min(1, Math.max(0, (currentTime - effStart) / span)) : 1;
      const bufferedRatio = canSeek
        ? Math.min(1, Math.max(progress, (Math.max(bufferedEnd, currentTime) - effStart) / span))
        : 1;
      return {
        paused,
        ended,
        currentTime,
        duration: null,
        seekStart: effStart,
        seekEnd: effEnd,
        bufferedEnd,
        isLive: true,
        behindLiveSec,
        atLiveEdge,
        canSeek,
        hideSeekBar: !seekAllowed,
        progress,
        bufferedRatio,
        volume,
        muted,
        tabMuted: Boolean(tabMuted),
      };
    }

    const duration = finiteDuration;
    const clampedCur = Math.min(duration, Math.max(0, currentTime));
    const progress = Math.min(1, Math.max(0, clampedCur / duration));
    const bufferedRatio = Math.min(1, Math.max(progress, Math.max(0, bufferedEnd) / duration));
    return {
      paused,
      ended,
      currentTime: clampedCur,
      duration,
      seekStart: 0,
      seekEnd: duration,
      bufferedEnd,
      isLive: false,
      behindLiveSec: 0,
      atLiveEdge: false,
      canSeek: seekAllowed,
      hideSeekBar: !seekAllowed,
      progress,
      bufferedRatio,
      volume,
      muted,
      tabMuted: Boolean(tabMuted),
    };
  }

  function seekTimeFromRatio(state, ratio) {
    if (!state || !state.canSeek) return null;
    const r = Math.min(1, Math.max(0, Number(ratio)));
    if (!Number.isFinite(r)) return null;
    if (state.isLive) {
      const span = (state.seekEnd ?? 0) - (state.seekStart ?? 0);
      if (span <= 0) return null;
      if (r >= 0.99) return Math.max(state.seekStart, state.seekEnd - 0.5);
      return state.seekStart + r * span;
    }
    if (!Number.isFinite(state.duration) || state.duration <= 0) return null;
    return r * state.duration;
  }

  globalThis.GhostPiPProtocol = Object.freeze({
    PIP_KINDS,
    CHAT_FRAME_REGEX,
    CHAT_CSP_REGEX,
    CHAT_HOST_DOMAINS,
    ALL_SITES_ORIGINS,
    ALL_SITES_SCRIPT_ID,
    CONTENT_JS,
    CONTENT_CSS,
    TEST_HOOKS_KEY,
    REVIEW_PROMPT_THRESHOLD,
    STORE_REVIEW_URLS,
    DEFAULT_REVIEW_URL,
    reviewUrlFor,
    sanitizeReviewPrompt,
    recordPipOpenForReview,
    shouldShowReviewPrompt,
    markReviewPromptShown,
    LAYOUT,
    isTabId,
    isPipKind,
    isDpr,
    sanitizeRect,
    clampDeltaH,
    buildPipOpenedEngineMsg,
    isEngineMessage,
    reconnectDelayMs,
    isHostMissingError,
    classifyHostError,
    isAllowedChatUrl,
    chatFramingRules,
    createChatSession,
    chatUrlFor,
    mediaTargetCandidates,
    pickFallbackTab,
    sanitizeLayout,
    boostVideoSdp,
    resizePipWindow,
    isBottomEdgeChatResize,
    computeResizeRect,
    moveWindowWithinScreen,
    canSeekOnSite,
    formatMediaTime,
    readVideoMediaState,
    seekTimeFromRatio,
  });
})();
