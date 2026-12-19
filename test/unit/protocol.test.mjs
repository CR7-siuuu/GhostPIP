import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const sandbox = { URL, URLSearchParams };
vm.runInNewContext(fs.readFileSync(new URL("../../extension/shared/protocol.js", import.meta.url), "utf8"), sandbox);
const P = sandbox.GhostPiPProtocol;
const plain = (v) => JSON.parse(JSON.stringify(v));

const cfg = JSON.parse(fs.readFileSync(new URL("../../extension/config/selectors.json", import.meta.url), "utf8"));
const sites = Object.entries(cfg.sites).map(([id, s]) => ({ id, re: new RegExp(s.match), site: s }));
const chatFor = (href) => P.chatUrlFor(sites.find((s) => s.re.test(href))?.site ?? null, href);

const RECT = { x: 10, y: 20, w: 480, h: 270 };

test("sanitizeReviewPrompt resets missing, non-plain and malformed storage values", () => {
  const fields = { count: 5, shown: true };
  const invalid = [
    undefined, null, 5, "5", true, {}, Object.assign([], fields), Object.assign(new Date(), fields),
    Object.create(fields), Object.create({ __proto__: null, ...fields }),
    { count: "5", shown: "true" }, { count: NaN, shown: 1 }, { count: Infinity, shown: [] },
  ];
  for (const raw of invalid) {
    assert.deepEqual(plain(P.sanitizeReviewPrompt(raw)), { count: 0, shown: false });
  }
});

test("sanitizeReviewPrompt clamps whole opens and preserves only a boolean shown flag", () => {
  for (const [count, expected] of [[-4, 0], [0, 0], [1, 1], [4.99, 4], [5, 5], [Number.MAX_VALUE, 5]]) {
    const raw = Object.freeze({ count, shown: true, extra: "ignored" });
    assert.deepEqual(plain(P.sanitizeReviewPrompt(raw)), { count: expected, shown: true });
  }
  assert.deepEqual(plain(P.sanitizeReviewPrompt({ shown: true })), { count: 0, shown: true });
  assert.deepEqual(plain(P.sanitizeReviewPrompt({ count: 3, shown: "false" })), { count: 3, shown: false });
  assert.deepEqual(plain(P.sanitizeReviewPrompt({ __proto__: null, count: 2 })), { count: 2, shown: false });
});

test("recordPipOpenForReview counts five opens and stops requesting writes at the threshold or once shown", () => {
  assert.equal(P.REVIEW_PROMPT_THRESHOLD, 5);
  let state;
  for (let count = 1; count <= 5; count++) {
    const next = P.recordPipOpenForReview(state);
    assert.deepEqual(plain(next), { state: { count, shown: false }, changed: true });
    state = Object.freeze(next.state);
  }
  assert.deepEqual(plain(P.recordPipOpenForReview(state)), { state: { count: 5, shown: false }, changed: false });
  for (const count of [0, 2, 5]) {
    const shown = Object.freeze({ count, shown: true });
    assert.deepEqual(plain(P.recordPipOpenForReview(shown)), { state: shown, changed: false });
  }
});

test("the review prompt is eligible only when enabled, at threshold and still unshown", () => {
  assert.equal(P.shouldShowReviewPrompt(undefined), false);
  for (let count = 0; count < 5; count++) {
    assert.equal(P.shouldShowReviewPrompt({ count, shown: false }), false);
  }
  for (const count of [5, 99]) {
    const eligible = Object.freeze({ count, shown: false });
    assert.equal(P.shouldShowReviewPrompt(eligible, { enabled: false }), false);
    assert.equal(P.shouldShowReviewPrompt(eligible, { enabled: true }), true);
    assert.equal(P.shouldShowReviewPrompt(eligible), true);
    const shown = P.markReviewPromptShown(eligible);
    assert.deepEqual(plain(shown), { count: 5, shown: true });
    assert.equal(P.shouldShowReviewPrompt(shown), false);
    assert.deepEqual(plain(P.markReviewPromptShown(shown)), plain(shown));
  }
  assert.deepEqual(plain(P.markReviewPromptShown({ count: 2 })), { count: 2, shown: true });
});

test("reviewUrlFor resolves Chrome and Edge store URLs and falls back to Chrome for unknown IDs", () => {
  const id = "aobdinpjpmbnmbikjkmolfgeoooabfaa";
  const url = "https://chromewebstore.google.com/detail/aobdinpjpmbnmbikjkmolfgeoooabfaa/reviews";
  const edgeUrl = "https://microsoftedge.microsoft.com/addons/detail/bjoajcopnpdegaaglhdnagcpmeljlghm";
  assert.ok(Object.isFrozen(P.STORE_REVIEW_URLS));
  assert.equal(P.STORE_REVIEW_URLS[id], url);
  assert.equal(P.DEFAULT_REVIEW_URL, url);
  assert.equal(P.reviewUrlFor(id), url);
  assert.equal(P.STORE_REVIEW_URLS.bjoajcopnpdegaaglhdnagcpmeljlghm, edgeUrl);
  assert.equal(P.reviewUrlFor("bjoajcopnpdegaaglhdnagcpmeljlghm"), edgeUrl);
  for (const unknown of ["abcdefghijklmnopabcdefghijklmnop", "dev", "", null, undefined, "constructor", "__proto__"]) {
    assert.equal(P.reviewUrlFor(unknown), url);
  }
});

test("dynamically injected scripts have navigation ready before relay, PiP and content", () => {
  const files = [...P.CONTENT_JS];
  const i = files.indexOf("content/navigation.js");
  assert.ok(i > 0);
  assert.equal(files[i - 1], "content/heuristics.js");
  assert.equal(files.lastIndexOf("content/navigation.js"), i);
  for (const consumer of ["relay", "doc-pip", "content"]) {
    assert.ok(files.indexOf("content/" + consumer + ".js") > i);
  }
});

test("short feeds remain seekable and never open live chat", () => {
  for (const href of ["https://www.youtube.com/shorts/a", "https://instagram.com/reels/a", "https://m.tiktok.com/"]) {
    const { hostname, pathname } = new URL(href);
    const id = sites.find((s) => s.re.test(href)).id;
    assert.equal(chatFor(href), null);
    assert.equal(P.canSeekOnSite(id, hostname, pathname), true);
  }
});

test("buildPipOpenedEngineMsg forwards in-contract entries and adds savedBounds only for a single PiP", () => {
  const saved = { tabId: 7, kind: "native", rect: RECT, dpr: 1.25 };
  assert.deepEqual(plain(P.buildPipOpenedEngineMsg(saved, { 7: saved }, null)), {
    v: 1, type: "PIP_OPENED", tabId: 7, kind: "native", rect: RECT, dpr: 1.25,
  });
  const bounds = { x: 100, y: 200, w: 640, h: 360, kind: "native" };
  assert.deepEqual(plain(P.buildPipOpenedEngineMsg(saved, { 7: saved }, bounds).savedBounds), { x: 100, y: 200, w: 640, h: 360 });
  assert.equal(P.buildPipOpenedEngineMsg(saved, { 7: saved, 8: saved }, bounds).savedBounds, undefined);
  const doc = { ...saved, kind: "document" };
  assert.deepEqual(plain(P.buildPipOpenedEngineMsg(doc, { 7: doc }, bounds).savedBounds), { x: 100, y: 200, w: 0, h: 0 });
  assert.equal(P.buildPipOpenedEngineMsg(saved, { 7: saved }, { x: 1e9, y: 0 }).savedBounds, undefined);
});

test("buildPipOpenedEngineMsg rejects out-of-contract tabId, kind, rect and dpr", () => {
  const ok = { tabId: 3, kind: "popup", rect: RECT, dpr: 1 };
  for (const bad of [
    { tabId: -1 }, { tabId: 1.5 }, { tabId: "3" },
    { kind: "window" }, { kind: undefined },
    { dpr: 0.1 }, { dpr: 9 }, { dpr: NaN },
    { rect: null }, { rect: { ...RECT, x: 100001 } }, { rect: { ...RECT, y: -100001 } },
    { rect: { ...RECT, w: 0 } }, { rect: { ...RECT, h: 20001 } }, { rect: { ...RECT, w: Infinity } },
  ]) {
    assert.equal(P.buildPipOpenedEngineMsg({ ...ok, ...bad }, {}, null), null, JSON.stringify(bad));
  }
  assert.ok(P.buildPipOpenedEngineMsg({ ...ok, rect: { x: -100000, y: 100000, w: 1, h: 20000 } }, {}, null));
});

test("PIP_RESIZE deltaH clamps to ±4000 and non-finite values are dropped", () => {
  assert.equal(P.clampDeltaH(45), 45);
  assert.equal(P.clampDeltaH(99999), 4000);
  assert.equal(P.clampDeltaH(-99999), -4000);
  assert.equal(P.clampDeltaH(NaN), null);
  assert.equal(P.clampDeltaH("10"), null);
});

test("engine messages must carry v === 1", () => {
  assert.equal(P.isEngineMessage({ v: 1, type: "PIP_BOUND", tabId: 1 }), true);
  for (const bad of [null, "x", { type: "PIP_BOUND" }, { v: 2, type: "HELLO" }, { v: "1", type: "HELLO" }, { v: 1 }]) {
    assert.equal(P.isEngineMessage(bad), false, JSON.stringify(bad));
  }
});

test("reconnect backoff doubles from 1s and caps at 60s", () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7, 20].map(P.reconnectDelayMs), [1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000, 60000]);
});

test("a missing or foreign native host stops retries; transient errors do not", () => {
  assert.equal(P.isHostMissingError("Specified native messaging host not found."), true);
  assert.equal(P.isHostMissingError("Access to the specified native messaging host is forbidden."), true);
  assert.equal(P.isHostMissingError("Native host has exited."), false);
  assert.equal(P.isHostMissingError("Error when communicating with the native messaging host."), false);
  assert.equal(P.isHostMissingError(undefined), false);
});

test("host errors distinguish missing installations from forbidden extension IDs", () => {
  assert.equal(P.classifyHostError("Specified native messaging host not found."), "missing");
  assert.equal(P.classifyHostError("Access to the specified native messaging host is forbidden."), "forbidden");
  assert.equal(P.classifyHostError("Native host has exited."), null);
  assert.equal(P.classifyHostError(null), null);
});

test("chatUrlFor builds chat URLs from selectors.json, including /live/ and m.youtube", () => {
  assert.equal(chatFor("https://www.youtube.com/watch?v=abc123"), "https://www.youtube.com/live_chat?is_popout=1&v=abc123");
  assert.equal(chatFor("https://m.youtube.com/watch?v=abc123&t=5"), "https://www.youtube.com/live_chat?is_popout=1&v=abc123");
  assert.equal(chatFor("https://www.youtube.com/live/jfKfPfyJRdk?si=x"), "https://www.youtube.com/live_chat?is_popout=1&v=jfKfPfyJRdk");
  assert.equal(chatFor("https://chzzk.naver.com/live/64a90ba95d1f9feb0a798a20bbf0f40c"), "https://chzzk.naver.com/live/64a90ba95d1f9feb0a798a20bbf0f40c/chat");
  assert.equal(chatFor("https://www.twitch.tv/somechannel"), "https://www.twitch.tv/popout/somechannel/chat");
});

test("SOOP chat keeps the live origin and only includes a numeric broadcast number", () => {
  for (const domain of ["sooplive.com", "sooplive.co.kr"]) {
    const base = `https://play.${domain}/streamer`;
    for (const suffix of ["", "/", "?from=live", "/123abc", "/not-a-number/123"]) {
      assert.equal(chatFor(base + suffix), base + "?vtype=chat", base + suffix);
    }
    assert.equal(chatFor(base + "/299403167?from=live#x"), base + "/299403167?vtype=chat");
    assert.equal(chatFor(base + "?vtype=chat"), null);
    assert.equal(chatFor(base + "/299403167?from=live&vtype=chat"), null);
    assert.equal(chatFor(`https://play.${domain}/`), null);
    assert.equal(chatFor(`https://vod.${domain}/player/299403167`), null);
    // Even a caller that already picked the live selector cannot inject another origin.
    assert.equal(P.chatUrlFor(cfg.sites.soop, `https://play.${domain}.example/streamer/123`), null);
  }
});

test("SOOP framing allows only the official chat URL and never strips its CSP", () => {
  const frame = new RegExp(P.CHAT_FRAME_REGEX);
  const csp = new RegExp(P.CHAT_CSP_REGEX);
  const filters = P.chatFramingRules("id").map((rule) => new RegExp(rule.condition.regexFilter));
  assert.ok(csp.test("https://chzzk.naver.com/live/abc/chat"));
  for (const domain of ["sooplive.com", "sooplive.co.kr"]) {
    const origin = `https://play.${domain}`;
    for (const path of ["/streamer?vtype=chat", "/streamer/299403167?vtype=chat"]) {
      const url = origin + path;
      assert.match(url, frame);
      assert.doesNotMatch(url, csp);
      assert.equal(filters.filter((re) => re.test(url)).length, 1, url);
      assert.equal(P.isAllowedChatUrl(url), true, url);
    }
    for (const bad of [
      origin + "/?vtype=chat",
      origin + "/streamer/123",
      origin + "/streamer/123a?vtype=chat",
      origin + "/streamer/123/456?vtype=chat",
      origin + "/streamer?vtype=chat&other=1",
      origin + "/streamer?vtype=chat#other",
      origin + ".example/streamer?vtype=chat",
      `https://vod.${domain}/streamer?vtype=chat`,
      `http://play.${domain}/streamer?vtype=chat`,
    ]) {
      assert.doesNotMatch(bad, frame);
      assert.ok(filters.every((re) => !re.test(bad)), bad);
      assert.equal(P.isAllowedChatUrl(bad), false, bad);
    }
  }
});

test("chatUrlFor returns null where the page has no chat", () => {
  for (const href of [
    "https://www.twitch.tv/directory",
    "https://www.twitch.tv/directory?sort=VIEWER_COUNT",
    "https://www.twitch.tv/search?term=x",
    "https://www.twitch.tv/videos/123",
    "https://chzzk.naver.com/video/1234",
    "https://www.netflix.com/watch/1",
    "https://www.youtube.com/watch",
    "https://example.com/watch?v=abc",
  ]) {
    assert.equal(chatFor(href), null, href);
  }
});

test("chat URLs outside the framing allowlist are rejected", () => {
  assert.equal(P.isAllowedChatUrl("https://www.youtube.com/live_chat?v=a"), true);
  assert.equal(P.isAllowedChatUrl("https://www.twitch.tv/popout/x/chat"), true);
  assert.equal(P.isAllowedChatUrl("https://chzzk.naver.com/live/abc/chat"), true);
  for (const bad of [
    "https://evil.example/www.youtube.com/live_chat",
    "http://www.youtube.com/live_chat?v=a",
    "javascript:alert(1)",
    "https://www.youtube.com/watch?v=a",
    "https://chzzk.naver.com/live/abc",
    null,
  ]) {
    assert.equal(P.isAllowedChatUrl(bad), false, String(bad));
  }
  assert.equal(P.chatUrlFor({ chatPopoutUrl: "https://evil.example/{channel}", idFrom: { pathIndex: 1 } }, "https://www.twitch.tv/x"), null);
});

test("chat frames wait for session rules and respect visibility changes during the open handshake", async () => {
  const pending = Promise.withResolvers();
  const messages = [];
  let attached = 0;
  const chat = P.createChatSession(async (message) => {
    messages.push(plain(message));
    return message.type === "PIP_OPENED" ? pending.promise : { ok: true };
  }, () => attached++);
  await chat.setVisible(true);
  const opened = chat.open({ type: "PIP_OPENED" });
  assert.equal(attached, 0);
  await chat.setVisible(false);
  pending.resolve({ ok: true });
  await opened;
  assert.equal(attached, 0);
  assert.deepEqual(messages, [
    { type: "PIP_OPENED", chatVisible: true },
    { type: "PIP_CHAT_STATE", visible: false },
  ]);
  await chat.setVisible(true);
  assert.equal(attached, 1);
});

test("chat framing rules are scoped by initiator or tab and strip only framing headers", () => {
  const rules = P.chatFramingRules("abcdefghijklmnopabcdefghijklmnop", [11, 12]);
  assert.equal(new Set(rules.map((r) => r.id)).size, rules.length);
  for (const r of rules) {
    const c = r.condition;
    assert.ok(c.initiatorDomains?.length || c.tabIds?.length, `rule ${r.id} must be scoped`);
    assert.deepEqual(plain(c.resourceTypes), ["sub_frame"]);
    for (const h of r.action.responseHeaders) {
      assert.ok(["x-frame-options", "frame-options", "content-security-policy"].includes(h.header), h.header);
      assert.equal(h.operation, "remove");
      assert.equal(c.regexFilter === P.CHAT_CSP_REGEX, h.header === "content-security-policy");
    }
  }
  assert.deepEqual(plain(rules[0].condition.initiatorDomains), [
    "youtube.com", "chzzk.naver.com", "twitch.tv", "sooplive.com", "sooplive.co.kr", "abcdefghijklmnopabcdefghijklmnop",
  ]);
  assert.equal(P.chatFramingRules("id").length, 3);
  for (const scope of ["initiatorDomains", "tabIds"]) {
    const filters = rules.filter((r) => r.condition[scope] && r.condition.regexFilter !== P.CHAT_CSP_REGEX)
      .map((r) => new RegExp(r.condition.regexFilter));
    // Chrome rejects a single DNR filter for all four sites.
    assert.equal(filters.length, 2);
    for (const url of [
      "https://www.youtube.com/live_chat?v=a",
      "https://www.twitch.tv/popout/x/chat",
      "https://chzzk.naver.com/live/abc/chat",
      "https://play.sooplive.com/x/1?vtype=chat",
      "https://play.sooplive.co.kr/x?vtype=chat",
    ]) {
      assert.equal(filters.filter((re) => re.test(url)).length, 1, url);
    }
  }
});

test("media target candidates prefer the mapped source, then the newest PiP", () => {
  const pip = { 5: { tabId: 5, sourceTabId: 2 }, 9: { tabId: 9 } };
  const popups = new Map([[40, 3]]);
  assert.deepEqual(plain(P.mediaTargetCandidates({ preferredTabId: 40, sourceByPopupTab: popups, pip })), [3, 9, 2]);
  assert.deepEqual(plain(P.mediaTargetCandidates({ preferredTabId: 5, pip })), [2, 9]);
  assert.deepEqual(plain(P.mediaTargetCandidates({ preferredTabId: -1, pip: {} })), []);
  assert.deepEqual(plain(P.mediaTargetCandidates({ pip: {} })), []);
});

test("fallback tab picks an active supported site before audible or arbitrary tabs", () => {
  const isSite = (t) => t.site;
  const a = { id: 1, active: true }, b = { id: 2, audible: true, site: true }, c = { id: 3, active: true, site: true };
  assert.equal(P.pickFallbackTab([a, b, c], isSite), c);
  assert.equal(P.pickFallbackTab([a, b], isSite), b);
  assert.equal(P.pickFallbackTab([a, { id: 4 }], isSite), a);
  assert.equal(P.pickFallbackTab([], isSite), null);
});

test("sanitizeLayout keeps in-range fields and drops the rest", () => {
  assert.deepEqual(plain(P.sanitizeLayout(undefined)), {
    width: 480, height: null, aspectRatio: null, pos: null, chatOpen: false, chatHeight: null, pipChatHeight: null, pipWidth: null, pipPos: null,
  });
  const s = P.sanitizeLayout({
    width: 640.4, height: 10, aspectRatio: 0.5625, pos: { rx: 2, ry: -1 }, chatOpen: 1,
    chatHeight: 300, pipChatHeight: 50, pipWidth: 9999, pipPos: { x: 10.6, y: -20.2 },
  });
  assert.deepEqual(plain(s), {
    width: 640, height: null, aspectRatio: 0.5625, pos: { rx: 1, ry: 0 }, chatOpen: true,
    chatHeight: 300, pipChatHeight: null, pipWidth: null, pipPos: { x: 11, y: -20 },
  });
});

test("boostVideoSdp injects AS bitrate and fmtp google bitrate parameters", () => {
  const sdp = "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=fmtp:96 level-asymmetry-allowed=1\r\n";
  const out = P.boostVideoSdp(sdp);
  assert.ok(out.includes("m=video 9 UDP/TLS/RTP/SAVPF 96\r\nb=AS:12000\r\n"));
  assert.ok(out.includes("a=fmtp:96 level-asymmetry-allowed=1;x-google-min-bitrate=4000;x-google-start-bitrate=8000;x-google-max-bitrate=12000"));
  assert.equal(P.boostVideoSdp(null), null);
  assert.equal(P.boostVideoSdp(out), out);
});

test("SDP boosting preserves existing per-video limits, line endings and audio fmtp", () => {
  const audio = "m=audio 9 RTP/AVP 111\na=fmtp:111 minptime=10\n";
  const limited = "m=video 9 RTP/AVP 96\nc=IN IP4 0.0.0.0\nb=AS:7000\na=fmtp:96 x-google-max-bitrate=7000\n";
  const input = audio + limited + "m=video 9 RTP/AVP 97\na=fmtp:97 x-google-min-bitrate=2000\n";
  const boosted = P.boostVideoSdp(input);
  assert.ok(boosted.startsWith(audio + limited));
  assert.equal(boosted.match(/^b=AS:/gm).length, 2);
  assert.equal(boosted.match(/x-google-min-bitrate=/g).length, 1);
  assert.equal(P.boostVideoSdp(boosted), boosted);
});

test("isBottomEdgeChatResize, computeResizeRect, resizePipWindow, and moveWindowWithinScreen", () => {
  assert.equal(
    P.isBottomEdgeChatResize({
      chatShown: true,
      frameConnected: true,
      pointerAgeMs: 200,
      pointerX: 100,
      pointerY: 390,
      prevW: 400,
      prevH: 400,
      dw: 0,
      dh: 20,
    }),
    true,
  );
  assert.equal(
    P.isBottomEdgeChatResize({
      chatShown: true,
      frameConnected: true,
      pointerAgeMs: 200,
      pointerX: 5,
      pointerY: 390,
      prevW: 400,
      prevH: 400,
      dw: 10,
      dh: 20,
    }),
    false,
  );

  const rectSE = P.computeResizeRect({ l: 100, t: 100, r: 580, b: 370 }, "se", 40, 30, { l: 0, t: 0, r: 1920, b: 1080 });
  assert.deepEqual(plain(rectSE), { x: 100, y: 100, w: 520, h: 300 });
  const rectNW = P.computeResizeRect({ l: 100, t: 100, r: 580, b: 370 }, "nw", -20, -10, { l: 0, t: 0, r: 1920, b: 1080 });
  assert.deepEqual(plain(rectNW), { x: 80, y: 90, w: 500, h: 280 });

  const calls = [];
  const win = {
    closed: false,
    screenX: 100,
    screenY: 800,
    outerWidth: 480,
    outerHeight: 300,
    screen: { availLeft: 0, availTop: 0, availWidth: 1920, availHeight: 1080 },
    moveTo(x, y) {
      calls.push(["move", x, y]);
      this.screenX = x;
      this.screenY = y;
    },
    resizeTo(w, h) {
      calls.push(["resize", w, h]);
      this.outerWidth = w;
      this.outerHeight = h;
    },
  };
  P.resizePipWindow(win, 120);
  assert.deepEqual(calls, [["move", 100, 680], ["resize", 480, 420]]);

  assert.equal(P.moveWindowWithinScreen(win, { x: 3000, y: -50 }), true);
  assert.equal(win.screenX, 1920 - 480);
  assert.equal(win.screenY, 0);
});

test("formatMediaTime formats seconds, minutes, hours, negatives, and non-finite inputs", () => {
  assert.equal(P.formatMediaTime(0), "0:00");
  assert.equal(P.formatMediaTime(5.9), "0:05");
  assert.equal(P.formatMediaTime(125), "2:05");
  assert.equal(P.formatMediaTime(3661), "1:01:01");
  assert.equal(P.formatMediaTime(-95), "-1:35");
  assert.equal(P.formatMediaTime(NaN), "0:00");
  assert.equal(P.formatMediaTime(Infinity), "0:00");
});

test("readVideoMediaState and seekTimeFromRatio handle VOD, live, live DVR, and mute states", () => {
  const mkRange = (pairs) => ({
    length: pairs.length,
    start: (i) => pairs[i][0],
    end: (i) => pairs[i][1],
  });

  // VOD video
  const vod = P.readVideoMediaState({
    paused: false,
    ended: false,
    currentTime: 30,
    duration: 120,
    volume: 0.75,
    muted: false,
    seekable: mkRange([[0, 120]]),
    buffered: mkRange([[0, 60]]),
  });
  assert.equal(vod.isLive, false);
  assert.equal(vod.canSeek, true);
  assert.equal(vod.progress, 0.25);
  assert.equal(vod.bufferedRatio, 0.5);
  assert.equal(vod.muted, false);
  assert.equal(P.seekTimeFromRatio(vod, 0.5), 60);

  // Pure live stream without DVR
  const pureLive = P.readVideoMediaState({
    paused: false,
    ended: false,
    currentTime: 500,
    duration: Infinity,
    volume: 1,
    muted: false,
    seekable: mkRange([[495, 502]]),
    buffered: mkRange([[498, 502]]),
  });
  assert.equal(pureLive.isLive, true);
  assert.equal(pureLive.canSeek, false);
  assert.equal(pureLive.atLiveEdge, true);
  assert.equal(pureLive.progress, 1);
  assert.equal(P.seekTimeFromRatio(pureLive, 0.5), null);

  // Live DVR stream behind live edge + tab muted
  const dvrLive = P.readVideoMediaState(
    {
      paused: false,
      ended: false,
      currentTime: 200,
      duration: 400,
      volume: 0.8,
      muted: false,
      seekable: mkRange([[100, 400]]),
      buffered: mkRange([[100, 350]]),
    },
    { isLiveHint: true, tabMuted: true },
  );
  assert.equal(dvrLive.isLive, true);
  assert.equal(dvrLive.canSeek, true);
  assert.equal(dvrLive.atLiveEdge, false);
  assert.equal(dvrLive.behindLiveSec, 200);
  assert.equal(dvrLive.muted, true);
  assert.ok(Math.abs(dvrLive.progress - 1 / 3) < 1e-6);
  assert.equal(P.seekTimeFromRatio(dvrLive, 0.5), 250);
  assert.equal(P.seekTimeFromRatio(dvrLive, 1), 399.5);

  // Paywalled/live-restricted sites (e.g. CHZZK live) hide seekbar and forbid seeking unless CHZZK's own time-machine UI is active
  assert.equal(P.canSeekOnSite("chzzk", "chzzk.naver.com", "/live/abc"), false);
  assert.equal(P.canSeekOnSite("chzzk", "chzzk.naver.com", "/live/abc", { chzzkLiveSeekable: true }), true);
  assert.equal(P.canSeekOnSite("generic", "chzzk.naver.com", "/live/abc"), false);
  assert.equal(P.canSeekOnSite("generic", "chzzk.naver.com", "/live/abc", { chzzkLiveSeekable: true }), true);
  assert.equal(P.canSeekOnSite("chzzkVod", "chzzk.naver.com", "/video/123"), true);
  assert.equal(P.canSeekOnSite("twitch", "www.twitch.tv", "/channel"), false);
  assert.equal(P.canSeekOnSite("twitchVod", "www.twitch.tv", "/videos/123"), true);
  assert.equal(P.canSeekOnSite("soop", "play.sooplive.co.kr", "/x/1"), false);
  assert.equal(P.canSeekOnSite("soopVod", "vod.sooplive.co.kr", "/player/1"), true);
  assert.equal(P.canSeekOnSite("youtube", "www.youtube.com", "/watch"), true);

  const restrictedLive = P.readVideoMediaState(
    {
      paused: false,
      ended: false,
      currentTime: 200,
      duration: 400,
      volume: 1,
      muted: false,
      seekable: mkRange([[0, 400]]),
      buffered: mkRange([[0, 400]]),
    },
    { isLiveHint: true, allowSeek: false },
  );
  assert.equal(restrictedLive.isLive, true);
  assert.equal(restrictedLive.canSeek, false);
  assert.equal(restrictedLive.hideSeekBar, true);
  assert.equal(P.seekTimeFromRatio(restrictedLive, 0.5), null);
});
