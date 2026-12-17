import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const sandbox = { performance, setTimeout };
vm.runInNewContext(fs.readFileSync(new URL("../../extension/content/navigation.js", import.meta.url), "utf8"), sandbox);
const N = sandbox.GhostPiPNavigation;

test("feed detection covers site IDs, generic SPA routes and exact hostname boundaries", () => {
  assert.deepEqual([...N.SHORT_FEED_SITES], ["youtubeShorts", "instagram", "tiktok"]);
  for (const id of N.SHORT_FEED_SITES) assert.equal(N.detectShortFeed(id), id);
  for (const [host, path, expected] of [
    ["m.youtube.com", "/shorts/aaa", "youtubeShorts"],
    ["www.youtube.com", "/shorts/abc/", "youtubeShorts"],
    ["youtube.com", "/watch", null],
    ["www.youtube.com", "/live/abc", null],
    ["instagram.com", "/reel/42/", "instagram"],
    ["www.instagram.com", "/reels/", "instagram"],
    ["instagram.com", "/p/abc", "instagram"],
    ["instagram.com", "/profile/", null],
    ["tiktok.com", "/", "tiktok"],
    ["www.tiktok.com", "/@a/video/123", "tiktok"],
    ["m.tiktok.com", "/foryou", "tiktok"],
    ["example.org", "/shorts/a", null],
    ["nottiktok.com", "/", null],
    ["instagram.com.example.org", "/p/", null],
  ]) assert.equal(N.detectShortFeed("generic", host, path), expected, host + path);
  assert.equal(N.detectShortFeed("youtube", "www.youtube.com", "/watch"), null);
  assert.equal(N.detectShortFeed("youtubeShorts", "www.youtube.com", "/watch"), null);
  assert.equal(N.detectShortFeed("youtube", "www.youtube.com", "/shorts/a"), "youtubeShorts");
});

test("OTT episode support includes all configured players and excludes lookalike hosts", () => {
  const hosts = {
    netflix: "www.netflix.com", disneyplus: "disneyplus.com", primevideo: "www.primevideo.com",
    coupangplay: "www.coupangplay.com", tving: "www.tving.com", wavve: "www.wavve.com",
    watcha: "watcha.com", laftel: "laftel.net", serieson: "serieson.naver.com", appletv: "tv.apple.com",
    max: "play.hbomax.com", hulu: "www.hulu.com", paramountplus: "www.paramountplus.com",
    peacock: "www.peacocktv.com", crunchyroll: "www.crunchyroll.com",
  };
  assert.deepEqual([...N.OTT_EPISODE_SITES], Object.keys(hosts));
  for (const [id, host] of Object.entries(hosts)) {
    assert.ok(N.isOttEpisodeSite(id));
    assert.ok(N.isOttEpisodeSite("generic", host));
    assert.equal(N.isOttEpisodeSite("generic", host + ".example.org"), false);
  }
  assert.ok(N.isOttEpisodeSite("primevideo", "www.amazon.co.jp"));
  assert.ok(N.isOttEpisodeSite("generic", "play.max.com"));
  for (const host of ["www.youtube.com", "notnetflix.com", "apple.com", "instagram.com", "naver.com"]) {
    assert.equal(N.isOttEpisodeSite("generic", host), false);
  }
});

test("episode labels in Korean, English, Japanese and Chinese exclude ads, intros, recaps and long copy", () => {
  for (const text of [
    "다음 화", "다음화", "다음 회", "다음 편", "다음 에피소드 재생", "다음편 보기",
    "Next Episode", "Next episode", "Play NEXT EPISODE", "次のエピソード", "下一集", "下一話",
    "Next episode" + "x".padStart(28, " "),
  ]) assert.equal(N.isNextEpisodeLabel(text), true, text);
  for (const text of [
    "", null, "Next", "Next video", "previous episode", "Next episodes", "다음 화면", "광고 건너뛰기",
    "Skip Ad", "Skip Intro", "Recap", "Skip recap / Next Episode", "Next episode intro", "Next Episode Ad",
    "다음 화 요약", "인트로 스킵", "광고 후 다음화", "줄거리", "Next episode " + "x".repeat(28),
  ]) assert.equal(N.isNextEpisodeLabel(text), false, String(text));
});

const advance = (changes = {}) => N.shouldAutoAdvance({
  prevTime: 9.5, currentTime: 0.1, duration: 10, loop: false, ended: false, paused: false,
  seekSuppressed: false, cooldownActive: false, ...changes,
});

test("a real end can be paused, but scrubbing, cooldown and invalid durations take precedence", () => {
  assert.ok(advance({ ended: true, currentTime: 10, paused: true }));
  assert.ok(advance({ ended: true, duration: 1.5 }));
  for (const duration of [1.49, 0, -1, NaN, Infinity, null, "10"]) {
    assert.equal(advance({ ended: true, duration }), false, String(duration));
  }
  for (const guard of [{ seekSuppressed: true }, { cooldownActive: true }]) {
    assert.equal(advance(guard), false);
    assert.equal(advance({ ...guard, ended: true }), false);
    assert.equal(advance({ ...guard, loop: true, currentTime: 9.9 }), false);
  }
});

test("a loop wrap requires a large backward jump from the tail into the first 1.5 seconds", () => {
  assert.ok(advance());
  assert.ok(advance({ loop: true }));
  assert.ok(advance({ prevTime: 9.1 }));
  assert.equal(advance({ prevTime: 9.09 }), false);
  assert.equal(advance({ currentTime: 1.5 }), false);
  assert.equal(advance({ paused: true }), false);
  assert.equal(advance({ duration: 2, prevTime: 1.69 }), false);
  assert.equal(advance({ duration: 2, prevTime: 1.75, currentTime: 1 }), false);
  assert.ok(advance({ duration: 2, prevTime: 1.75, currentTime: 0.99 }));
});

test("only a playing loop crossing into the last 220 ms triggers preemptive advance", () => {
  assert.ok(advance({ loop: true, currentTime: 9.8 }));
  assert.equal(advance({ currentTime: 9.8 }), false);
  assert.equal(advance({ loop: true, currentTime: 9.77 }), false);
  assert.equal(advance({ loop: true, currentTime: 9.8, paused: true }), false);
  assert.equal(advance({ loop: true, prevTime: 9.8, currentTime: 9.99 }), false);
});

// Minimal DOM fixtures exercise ranking, click dispatch and wake-up without site/network dependencies.
class SyntheticEvent {
  constructor(type, init) { Object.assign(this, { type }, init); }
}

function fixture() {
  const doc = {
    defaultView: {
      innerWidth: 1000, innerHeight: 800, getComputedStyle: (el) => ({ opacity: 1, ...el.style }),
      KeyboardEvent: SyntheticEvent, MouseEvent: SyntheticEvent, PointerEvent: SyntheticEvent,
    },
    elements: [],
    querySelectorAll(selector) { return this.elements.filter((el) => selector.split(",").map((s) => s.trim()).includes(el.selector)); },
  };
  function add(selector, props = {}) {
    const el = {
      selector, isConnected: true, ownerDocument: doc, videoWidth: 300, paused: false,
      style: { opacity: 1 }, events: [], getAttribute: () => null,
      closest(s) {
        if (s.includes("[is-active]") && this.active) return this;
        if (s.split(",").some((part) => part.trim() === this.selector ||
          (part.trim() === "button" && this.selector.startsWith("button[")))) return this;
        return this.parentElement?.closest?.(s) ?? null;
      },
      querySelector(s) { return this.querySelectorAll(s)[0] ?? null; },
      querySelectorAll: () => [],
      getBoundingClientRect() {
        const { x = 350, y = 100, w = 300, h = 600 } = this;
        return { left: x, top: y, right: x + w, bottom: y + h, width: w, height: h };
      },
      dispatchEvent(event) { this.events.push(event); },
      click() { this.events.push({ type: "click" }); },
      ...props,
    };
    doc.elements.push(el);
    return el;
  }
  return { doc, add };
}

test("visible active feed ranking discounts preloaded, clipped, hidden and off-center items", () => {
  const { doc, add } = fixture();
  const active = add("video", { active: true, paused: true });
  add("video", { active: true, dataset: { ghostpipPipHold: "1" } });
  add("video", { active: true, y: -600 });
  add("video", { active: true, isConnected: false });
  add("video", { active: true, style: { opacity: 0 } });
  add("video", { active: true, videoWidth: 0 });
  add("video", { x: 50 });
  add("video", { x: 990, w: 900, h: 900 });
  const center = add("video");
  assert.equal(N.findActiveFeedVideo("youtubeShorts", doc), active);
  active.active = false;
  assert.equal(N.findActiveFeedVideo("instagram", doc), center);
  assert.equal(N.findActiveFeedVideo("tiktok", doc), center);
  assert.equal(N.findActiveFeedVideo("generic", doc), null);
});

test("feed navigation clicks one visible directional button or combines scroll and keyboard fallback", () => {
  const { add } = fixture();
  const video = add("video");
  const hidden = add("#navigation-button-down button", { disabled: true });
  const down = add("#navigation-button-down button");
  const up = add('button[data-e2e="arrow-left"]');
  assert.ok(N.stepShortFeed("youtubeShorts", 1, video));
  assert.ok(N.stepShortFeed("tiktok", -1, video));
  assert.equal(hidden.events.length, 0);
  assert.deepEqual([down.events.length, up.events.length, video.events.length], [1, 1, 0]);
  let scroll;
  add("video", { scrollIntoView: (opts) => { scroll = opts; } });
  assert.ok(N.stepShortFeed("instagram", 1, video));
  assert.equal(scroll.behavior, "smooth");
  assert.equal(scroll.block, "center");
  assert.ok(N.stepShortFeed("youtubeShorts", -1, video));
  assert.deepEqual(video.events.map((e) => [e.type, e.key, e.code, e.which, e.keyCode, e.bubbles, e.cancelable]), [
    ["keydown", "ArrowDown", "ArrowDown", 40, 40, true, true],
    ["keydown", "ArrowUp", "ArrowUp", 38, 38, true, true],
  ]);
  assert.equal(N.stepShortFeed("generic", 1, video), false);
});

test("Korean feed labels select the visible direction and TikTok falls back to the adjacent item", () => {
  const { add } = fixture();
  const video = add("video");
  const offscreen = add("button", { textContent: "다음 동영상", y: 1000 });
  const forward = add("button", { getAttribute: (attr) => attr === "aria-label" ? "다음 동영상" : null });
  assert.ok(N.stepShortFeed("youtubeShorts", 1, video));
  assert.equal(offscreen.events.length, 0);
  assert.equal(forward.events.length, 1);
  const item = '[data-e2e="recommend-list-item-container"]';
  let scrolled = false;
  add(item, { scrollIntoView: () => { scrolled = true; } });
  const current = add(item);
  video.closest = (selector) => selector === item ? current : null;
  assert.ok(N.stepShortFeed("tiktok", -1, video));
  assert.ok(scrolled);
  assert.equal(video.events[0].key, "ArrowUp");
});

test("player button scan rejects skips, and a next-up card never chooses its dismiss button", () => {
  const { doc, add } = fixture();
  const video = add("video");
  const skip = add("button", { textContent: "Skip recap" });
  const next = add("button", { textContent: "다음 회" });
  video.parentElement = { querySelectorAll: () => [skip, next] };
  assert.equal(N.findNextEpisodeElement("tving", video, doc), next);
  const dismiss = add("button", { textContent: "닫기" });
  const play = add("button", { textContent: "Play" });
  add('[class*="next-episode" i]', { querySelectorAll: () => [dismiss, play] });
  assert.equal(N.findNextEpisodeElement("tving", video, doc), play);
  play.disabled = true;
  assert.equal(N.findNextEpisodeElement("tving", video, doc), next);
});

test("episode selectors prefer visible enabled controls and send one pointer/mouse click sequence", async () => {
  for (const [site, selector] of [
    ["netflix", 'button[data-uia="next-episode-seamless-button"]'],
    ["netflix", 'button[data-uia="next-episode-seamless-button-draining"]'],
    ["disneyplus", 'button[data-testid="up-next-play-button"]'],
    ["primevideo", ".atvwebplayersdk-nextupcard-button"],
    ["wavve", '[class*="next_episode" i]'],
  ]) {
    const { add, doc } = fixture();
    const video = add("video");
    add(selector, { disabled: true });
    add(selector, { x: -600 });
    add(selector, { textContent: "Skip Intro" });
    const button = add(selector);
    assert.equal(N.canNextEpisode("youtube", video, doc), false);
    assert.equal(N.findNextEpisodeElement(site, video, doc), button);
    assert.ok(N.canNextEpisode(site, video, doc));
    assert.ok(await N.triggerNextEpisode(site, video, doc));
    assert.deepEqual(button.events.map((e) => e.type), ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]);
    button.style.opacity = 0;
    assert.equal(N.canNextEpisode(site, video, doc), false);
  }
});

test("OTT navigation wakes a hidden player, bypasses the negative cache and rechecks", async () => {
  const { doc, add } = fixture();
  const button = add('button[data-uia="control-next"]', { style: { display: "none" } });
  const container = add("section");
  let polls = 0;
  const query = doc.querySelectorAll.bind(doc);
  doc.querySelectorAll = (s) => {
    if (s.includes("control-next") && ++polls === 6) button.style.display = "block";
    return query(s);
  };
  const video = add("video", {
    parentElement: container,
  });
  assert.equal(N.canNextEpisode("netflix", video, doc), false);
  assert.ok(await N.triggerNextEpisode("netflix", video, doc));
  assert.equal(polls, 6);
  for (const el of [video, container]) assert.deepEqual(el.events.map((e) => e.type), ["mousemove"]);
  assert.equal(button.events.at(-1).type, "click");
  const cancel = new AbortController();
  button.style.display = "none";
  const pending = N.triggerNextEpisode("netflix", video, doc, cancel.signal);
  cancel.abort();
  assert.equal(await pending, false);
  assert.equal(button.events.length, 5);
});

test("episode preparation precedes every event and re-queries a replaced control", async () => {
  const { doc, add } = fixture();
  const video = add("video");
  const selector = 'button[data-uia="control-next"]';
  const original = add(selector);
  let replacement;
  const clicked = await N.triggerNextEpisode("netflix", video, doc, undefined, {
    async beforeClick(button) {
      assert.equal(button, original);
      await Promise.resolve();
      assert.deepEqual(button.events, []);
      button.isConnected = false;
      replacement = add(selector);
      replacement.events.push({ type: "prepared" });
    },
  });
  assert.equal(clicked, true);
  assert.deepEqual(original.events, []);
  assert.deepEqual(replacement.events.map((e) => e.type),
    ["prepared", "pointerdown", "mousedown", "pointerup", "mouseup", "click"]);
});

test("no episode skips preparation, and cancellation or disappearance in beforeClick prevents dispatch", async () => {
  const { doc, add } = fixture();
  const video = add("video");
  assert.equal(await N.triggerNextEpisode("netflix", video, doc, undefined, { beforeClick: assert.fail }), false);
  const button = add('button[data-uia="control-next"]');
  const ac = new AbortController();
  assert.equal(await N.triggerNextEpisode("netflix", video, doc, ac.signal, { beforeClick: () => ac.abort() }), false);
  assert.equal(await N.triggerNextEpisode("netflix", video, doc, undefined, {
    beforeClick: () => { button.isConnected = false; },
  }), false);
  assert.deepEqual(button.events, []);
});

test("direct episode targets include nested icons and text but exclude unrelated and disabled controls", () => {
  const { doc, add } = fixture();
  const container = add("section", { contains: (el) => el.parentElement === container });
  const video = add("video", { parentElement: container });
  const button = add('button[data-uia="control-next"]');
  const icon = add("svg", { parentElement: button });
  const target = (node, site = "netflix") => N.isNextEpisodeTarget(site, node, video, doc);
  assert.ok(target(icon));
  assert.ok(target({ parentElement: icon }));
  assert.equal(target(icon, "youtube"), false);
  button.disabled = true;
  assert.equal(target(icon), false);
  const card = add('[class*="next-episode" i]');
  assert.ok(target(add("button", { parentElement: card, textContent: "Play" }), "watcha"));
  assert.equal(target(add("button", { parentElement: card, textContent: "Dismiss" })), false);
  assert.ok(target(add("button", { parentElement: container, textContent: "Next Episode" })));
  assert.equal(target(add("button", { parentElement: container, textContent: "Skip Intro" })), false);
  assert.equal(target(add("button", { textContent: "Next Episode" })), false);
  assert.equal(target(video), false);
  assert.equal(target(null), false);
});
