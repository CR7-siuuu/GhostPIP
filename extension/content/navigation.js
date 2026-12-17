(() => {
  "use strict";

  const SHORT_FEED_SITES = Object.freeze(["youtubeShorts", "instagram", "tiktok"]);
  const OTT_HOSTS = {
    netflix: ["netflix.com"],
    disneyplus: ["disneyplus.com"],
    primevideo: ["primevideo.com"],
    coupangplay: ["coupangplay.com"],
    tving: ["tving.com"],
    wavve: ["wavve.com"],
    watcha: ["watcha.com"],
    laftel: ["laftel.net"],
    serieson: ["serieson.naver.com"],
    appletv: ["tv.apple.com"],
    max: ["max.com", "hbomax.com"],
    hulu: ["hulu.com"],
    paramountplus: ["paramountplus.com"],
    peacock: ["peacocktv.com"],
    crunchyroll: ["crunchyroll.com"],
  };
  const OTT_EPISODE_SITES = Object.freeze(Object.keys(OTT_HOSTS));

  function detectShortFeed(siteId, hostname = "", pathname = "") {
    // The route can change before the background returns an updated site ID.
    if (pathname && /(^|\.)youtube\.com$/i.test(hostname)) return /^\/shorts\//.test(pathname) ? "youtubeShorts" : null;
    if (pathname && /(^|\.)instagram\.com$/i.test(hostname)) return /^\/(reels?|p)(\/|$)/.test(pathname) ? "instagram" : null;
    if (/(^|\.)tiktok\.com$/i.test(hostname)) return "tiktok";
    return SHORT_FEED_SITES.includes(siteId) ? siteId : null;
  }

  function ottSite(siteId, hostname = "") {
    if (OTT_EPISODE_SITES.includes(siteId)) return siteId;
    const host = String(hostname).toLowerCase();
    return OTT_EPISODE_SITES.find((id) =>
      OTT_HOSTS[id].some((domain) => host === domain || host.endsWith("." + domain)),
    );
  }

  function isOttEpisodeSite(siteId, hostname) {
    return Boolean(ottSite(siteId, hostname));
  }

  const EXCLUDED_LABEL = /광고|스킵|건너뛰|오프닝|인트로|줄거리|요약|이전\s*(화|회)|\bads?\b|advert|skip|intro|opening|recap|previously|スキップ|広告|あらすじ|跳过|广告|回顾/i;
  function isNextEpisodeLabel(text) {
    const label = String(text ?? "").trim();
    return label.length <= 40 && !EXCLUDED_LABEL.test(label) &&
      /다음\s*(화(?!면)|회|편|에피소드)|\bnext\s+episode\b|次のエピソード|下一[集話话]/i.test(label);
  }

  function shouldAutoAdvance({ prevTime, currentTime, duration, loop, ended, paused, seekSuppressed, cooldownActive }) {
    if (seekSuppressed || cooldownActive || !Number.isFinite(duration) || duration < 1.5) return false;
    if (ended === true) return true;
    if (paused) return false;
    if (prevTime >= Math.max(duration - 0.9, duration * 0.85) &&
        currentTime < prevTime - 0.75 && currentTime < 1.5) return true;
    return loop === true && duration - currentTime <= 0.22 && prevTime < duration - 0.22;
  }

  function isRendered(el) {
    if (!el?.isConnected || el.closest("[hidden]")) return false;
    if (el.checkVisibility && !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
    const style = el.ownerDocument.defaultView.getComputedStyle(el);
    return style.display !== "none" && style.visibility !== "hidden" && Number(style.opacity) > 0.05;
  }

  function isVisible(el) {
    if (!isRendered(el) || el.disabled || el.closest('[aria-hidden="true"], [aria-disabled="true"]')) return false;
    const win = el.ownerDocument.defaultView;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && rect.right > 0 && rect.bottom > 0 &&
      rect.left < win.innerWidth && rect.top < win.innerHeight;
  }

  function findActiveFeedVideo(feedKind, doc = document) {
    if (!SHORT_FEED_SITES.includes(feedKind)) return null;
    const { innerWidth: w, innerHeight: h } = doc.defaultView;
    const viewport = w * h;
    let best = null;
    let bestScore = -Infinity;
    for (const v of doc.querySelectorAll("video")) {
      if (v.dataset?.ghostpipPipHold === "1") continue;
      if (!v.videoWidth || !isRendered(v)) continue;
      const r = v.getBoundingClientRect();
      const width = Math.min(w, r.right) - Math.max(0, r.left);
      const height = Math.min(h, r.bottom) - Math.max(0, r.top);
      if (width <= 0 || height <= 0) continue;
      const distance = Math.hypot((r.left + r.right - w) / w, (r.top + r.bottom - h) / h);
      const active = v.closest("ytd-reel-video-renderer[is-active], [is-active]");
      const playing = !v.paused && !v.ended;
      const score = width * height / viewport + (active ? 3 : 0) + (playing ? 1.25 : 0) - distance * 0.2;
      if (score > bestScore) {
        bestScore = score;
        best = v;
      }
    }
    return best;
  }

  const BUTTONS = 'button, [role="button"], a[href]';
  const TIKTOK_ITEM = '[data-e2e="recommend-list-item-container"]';

  function findFeedButton(doc, feedKind, next) {
    let selector;
    if (feedKind === "youtubeShorts") {
      selector = next ? "#navigation-button-down button" : "#navigation-button-up button";
    } else if (feedKind === "tiktok") {
      selector = next ? 'button[data-e2e="arrow-right"]' : 'button[data-e2e="arrow-left"]';
    }
    if (selector) {
      for (const btn of doc.querySelectorAll(selector)) if (isVisible(btn)) return btn;
    }
    const label = next
      ? /^(next( video| reel)?|다음(\s*(동영상|영상|릴스))?)(\s*\(.*\))?$/i
      : /^(previous( video| reel)?|이전(\s*(동영상|영상|릴스))?)(\s*\(.*\))?$/i;
    for (const el of doc.querySelectorAll('button, [role="button"], [aria-label]')) {
      const text = el.getAttribute("aria-label") || el.getAttribute("title") || el.textContent;
      if (!label.test(text?.trim())) continue;
      if (feedKind === "youtubeShorts" && !/video|동영상|영상/i.test(text)) continue;
      const btn = el.closest(BUTTONS) || el;
      if (typeof btn.click === "function" && isVisible(btn)) return btn;
    }
    return null;
  }

  function scrollFeed(video, direction, feedKind) {
    const doc = video.ownerDocument;
    const win = doc.defaultView;
    let parent = video.parentElement;
    while (parent && parent !== doc.body) {
      const overflow = win.getComputedStyle(parent).overflowY;
      if (/(auto|scroll|overlay)/.test(overflow) && parent.scrollHeight > parent.clientHeight) break;
      parent = parent.parentElement;
    }
    const scroller = parent && parent !== doc.body ? parent : doc.scrollingElement;
    const root = scroller || doc;
    const item = feedKind === "tiktok" && video.closest(TIKTOK_ITEM);
    const items = [...root.querySelectorAll(item ? TIKTOK_ITEM : "video")].filter(isRendered);
    const index = items.indexOf(item || video);
    const adjacent = index >= 0 && items[index + direction];
    if (adjacent) {
      adjacent.scrollIntoView({ behavior: "smooth", block: "center" });
    } else {
      (scroller || win).scrollBy({ top: direction * (scroller?.clientHeight || win.innerHeight), behavior: "smooth" });
    }
  }

  function stepShortFeed(feedKind, direction, currentVideo) {
    if (!SHORT_FEED_SITES.includes(feedKind) || ![1, -1].includes(direction)) return false;
    const doc = currentVideo?.ownerDocument || document;
    const next = direction === 1;
    const button = findFeedButton(doc, feedKind, next);
    if (button) {
      button.click();
      return true;
    }
    if (currentVideo && feedKind !== "youtubeShorts") scrollFeed(currentVideo, direction, feedKind);
    const key = next ? "ArrowDown" : "ArrowUp";
    const keyCode = next ? 40 : 38;
    const target = currentVideo?.isConnected ? currentVideo : doc;
    target.dispatchEvent(new doc.defaultView.KeyboardEvent("keydown", {
      key, code: key, keyCode, which: keyCode, bubbles: true, cancelable: true,
    }));
    return true;
  }

  const EPISODE_SELECTORS = {
    netflix: [
      'button[data-uia="next-episode-seamless-button"]',
      'button[data-uia="next-episode-seamless-button-draining"]',
      'button[data-uia="control-next"]',
      '[data-uia="watch-video-next-episode-button"]',
    ].join(","),
    disneyplus: 'button[data-testid="up-next-play-button"], [data-testid="next-episode-button"]',
    primevideo: ".atvwebplayersdk-nextupcard-button, .atvwebplayersdk-nexttitle-button",
  };
  const GENERAL_EPISODE = [
    '[data-testid*="next-episode" i]', '[class*="next-episode" i]', '[class*="next_episode" i]',
    '[class*="nextEpisode"]', '[aria-label*="Next Episode" i]', '[aria-label*="다음 화"]', '[aria-label*="다음화"]',
  ].join(",");

  function playerContainer(video) {
    return video?.closest('.watch-video, .watch-video--player-view, .atvwebplayersdk-player-container, #dv-web-player, [data-testid="player"], [class*="video-player" i], [id*="player" i]') ||
      video?.parentElement?.parentElement || video?.parentElement;
  }

  function labels(el) {
    return [el.getAttribute("aria-label"), el.getAttribute("title"), el.textContent].filter(Boolean);
  }

  function episodeButton(btn, requireLabel) {
    if (!btn || typeof btn.click !== "function") return false;
    const text = labels(btn);
    if (requireLabel && !text.some(isNextEpisodeLabel)) return false;
    if (text.some((s) => EXCLUDED_LABEL.test(s) || /^(close|cancel|dismiss|닫기|취소)$/i.test(s.trim()))) return false;
    return isVisible(btn);
  }

  function findNextEpisodeElement(siteId, video, doc = document) {
    const site = ottSite(siteId, doc.location?.hostname);
    if (!site) return null;
    for (const selector of [EPISODE_SELECTORS[site], GENERAL_EPISODE]) {
      if (!selector) continue;
      for (const el of doc.querySelectorAll(selector)) {
        const button = el.closest(BUTTONS);
        if (button) {
          if (episodeButton(button, false)) return button;
          continue;
        }
        // A next-up card may contain both a dismiss button and a play button.
        const children = el.querySelectorAll(BUTTONS);
        for (const child of children) if (episodeButton(child, true)) return child;
        for (const child of children) if (episodeButton(child, false)) return child;
        if (!children.length && episodeButton(el, false)) return el;
      }
    }
    const container = playerContainer(video);
    if (container) {
      for (const btn of container.querySelectorAll(BUTTONS)) {
        if (episodeButton(btn, true)) return btn;
      }
    }
    return null;
  }

  function isNextEpisodeTarget(siteId, target, video, doc = document) {
    const site = ottSite(siteId, doc.location?.hostname);
    const el = target?.closest ? target : target?.parentElement;
    if (!site || !el) return false;
    const button = el.closest(BUTTONS);
    for (const selector of [EPISODE_SELECTORS[site], GENERAL_EPISODE]) {
      if (!selector) continue;
      const match = el.closest(selector);
      if (button && (match || button.querySelector(selector))) return episodeButton(button, false);
      if (!button && match && !match.querySelector(BUTTONS)) return episodeButton(match, false);
    }
    return Boolean(button && playerContainer(video)?.contains(button) && episodeButton(button, true));
  }

  const episodeCache = new WeakMap();
  function canNextEpisode(siteId, video, doc = document) {
    const now = performance.now();
    const cached = episodeCache.get(video || doc);
    if (cached && cached.siteId === siteId && cached.doc === doc && now - cached.at < 400) return cached.value;
    const value = Boolean(findNextEpisodeElement(siteId, video, doc));
    episodeCache.set(video || doc, { siteId, doc, at: now, value });
    return value;
  }

  async function triggerNextEpisode(siteId, video, doc = document, signal, options = {}) {
    if (signal?.aborted || !isOttEpisodeSite(siteId, doc.location?.hostname)) return false;
    const win = doc.defaultView;
    let button = findNextEpisodeElement(siteId, video, doc);
    if (!button) {
      if (!video) return false;
      const rect = video.getBoundingClientRect();
      const move = () => new win.MouseEvent("mousemove", {
        view: win, bubbles: true, clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2,
      });
      video.dispatchEvent(move());
      const container = playerContainer(video);
      if (container && container !== video) container.dispatchEvent(move());
      const deadline = performance.now() + 350;
      while (!button && performance.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        if (signal?.aborted) return false;
        button = findNextEpisodeElement(siteId, video, doc);
      }
    }
    episodeCache.delete(video || doc);
    if (!button || signal?.aborted) return false;
    if (typeof options?.beforeClick === "function") {
      await options.beforeClick(button);
      if (signal?.aborted) return false;
    }
    if (!button.isConnected) {
      button = findNextEpisodeElement(siteId, video, doc);
      if (!button) return false;
    }
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup"]) {
      const EventType = type.startsWith("pointer") ? win.PointerEvent : win.MouseEvent;
      button.dispatchEvent(new EventType(type, { bubbles: true, cancelable: true, view: win }));
    }
    button.click();
    return true;
  }

  globalThis.GhostPiPNavigation = Object.freeze({
    SHORT_FEED_SITES,
    OTT_EPISODE_SITES,
    detectShortFeed,
    isOttEpisodeSite,
    isNextEpisodeLabel,
    shouldAutoAdvance,
    findActiveFeedVideo,
    stepShortFeed,
    findNextEpisodeElement,
    isNextEpisodeTarget,
    canNextEpisode,
    triggerNextEpisode,
  });
})();
