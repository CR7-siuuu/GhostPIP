import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";

const script = (file) => new vm.Script(
  fs.readFileSync(new URL("../../extension/" + file, import.meta.url), "utf8"), { filename: file },
);
const bridge = script("content/soop-chat-bridge.js");
const marker = script("content/chat-frame.js");

function frame({ parent = { opener: {} }, top = false, search = "?vtype=chat", hostname = "play.sooplive.com" } = {}) {
  const listeners = new Map();
  const window = {
    parent, opener: null,
    addEventListener(type, fn, options) { listeners.set(type, { fn, options }); },
  };
  window.top = top ? window : parent;
  const attributes = new Map();
  const document = { domain: hostname, documentElement: { setAttribute: (k, v) => attributes.set(k, v) } };
  const context = { window, document, location: { hostname, search }, URLSearchParams };
  return { ...context, listeners, attributes, run: (script) => script.runInNewContext(context) };
}

test("standalone popouts and non-chat SOOP frames keep their opener and stay unmarked", () => {
  for (const options of [{ top: true }, { search: "" }, { search: "?vtype=player" }]) {
    const f = frame(options);
    const original = {};
    f.window.opener = original;
    f.run(bridge);
    f.run(marker);
    assert.equal(f.window.opener, original);
    assert.equal(f.listeners.size, 0);
    assert.equal(f.attributes.size, 0);
  }
});

test("only SOOP frames require vtype=chat for the embed marker", () => {
  for (const hostname of ["play.sooplive.com", "play.sooplive.co.kr", "chzzk.naver.com", "www.youtube.com", "www.twitch.tv"]) {
    for (const search of ["", "?from=live&vtype=chat"]) {
      const f = frame({ hostname, search });
      f.run(marker);
      assert.equal(f.attributes.has("data-ghostpip-embed"), !hostname.startsWith("play.") || !!search, hostname + search);
    }
  }
});

test("missing, cross-origin or non-overridable openers do not install cleanup handlers", () => {
  const blocked = { get opener() { throw new DOMException("denied", "SecurityError"); } };
  const locked = frame();
  Object.defineProperty(locked.window, "opener", { value: null, configurable: false });
  for (const f of [frame({ parent: blocked }), frame({ parent: { opener: null } }), locked]) {
    assert.doesNotThrow(() => f.run(bridge));
    assert.equal(f.window.opener, null);
    assert.equal(f.listeners.size, 0);
  }
});

test("document_start passes through the window without reading liveView until SOOP sets document.domain", () => {
  let reads = 0;
  const src = {
    get liveView() {
      reads++;
      if (f.document.domain !== "sooplive.com") throw new DOMException("domain mismatch", "SecurityError");
      return { controller: ctrl };
    },
  };
  const f = frame({ parent: { opener: src } });
  f.run(bridge);
  assert.equal(reads, 0);
  const descriptor = Object.getOwnPropertyDescriptor(f.window, "opener");
  assert.equal(descriptor.value, src);
  assert.ok(descriptor.configurable && descriptor.writable);

  f.document.domain = "sooplive.com";
  const calls = [];
  const ctrl = { oChatPopupContainer: {}, setChatPopupMode(...args) { calls.push(args); } };
  f.window.liveView = src.popChat = { Chat: ctrl.oChatPopupContainer };
  src.onbeforeunload = () => {};
  for (const type of ["pagehide", "unload"]) {
    const { fn, options } = f.listeners.get(type);
    assert.equal(options.once, true);
    fn();
    assert.deepEqual(calls, [[]]);
    assert.equal(src.popChat, null);
    assert.equal(src.onbeforeunload, null);
  }
  assert.equal(reads, 1);
});

test("pagehide before liveView initialization preserves the broadcast tab's unload handler", () => {
  const onbeforeunload = () => {};
  const src = { onbeforeunload };
  const f = frame({ parent: { opener: src } });
  f.run(bridge);
  f.listeners.get("pagehide").fn();
  assert.equal(src.onbeforeunload, onbeforeunload);
  assert.equal(Object.hasOwn(src, "popChat"), false);
});

test("pagehide preserves the controller and close handler owned by a newer popup", () => {
  let calls = 0;
  const other = { Chat: {} };
  const ctrl = { oChatPopupContainer: other.Chat, setChatPopupMode() { calls++; } };
  const handler = () => {};
  const src = { liveView: { controller: ctrl }, popChat: other, onbeforeunload: handler };
  const f = frame({ parent: { opener: src } });
  f.run(bridge);
  f.window.liveView = { Chat: {} };
  f.listeners.get("pagehide").fn();
  assert.equal(calls, 0);
  assert.equal(src.popChat, other);
  assert.equal(src.onbeforeunload, handler);
});

test("pagehide clears this frame's remaining references even if the controller switched chats", () => {
  let calls = 0;
  const ctrl = { oChatPopupContainer: {}, setChatPopupMode() { calls++; } };
  const src = { liveView: { controller: ctrl }, onbeforeunload: () => {} };
  const f = frame({ parent: { opener: src } });
  f.run(bridge);
  f.window.liveView = src.popChat = { Chat: {} };
  f.listeners.get("pagehide").fn();
  assert.equal(calls, 0);
  assert.equal(src.popChat, null);
  assert.equal(src.onbeforeunload, null);
});

test("unload alone restores the popup and tolerates a navigated opener", () => {
  const src = { liveView: {}, onbeforeunload: () => {} };
  const f = frame({ parent: { opener: src } });
  f.run(bridge);
  f.window.liveView = src.popChat = { Chat: {} };
  f.listeners.get("unload").fn();
  assert.equal(src.popChat, null);
  assert.equal(src.onbeforeunload, null);

  const gone = frame({ parent: { opener: { get liveView() { throw new DOMException("gone", "SecurityError"); } } } });
  gone.run(bridge);
  assert.doesNotThrow(() => gone.listeners.get("unload").fn());
});

test("secondary PiP disables chat for SOOP and preserves Twitch chat at launch and in the relay", () => {
  let sender;
  const context = {
    window: {}, location: {}, AbortController,
    GhostPiPSettings: {}, GhostPiPOverlayUI: {},
    GhostPiPNavigation: { isOttEpisodeSite: () => false },
    GhostPiPRelay: {
      createMediaSender(video, options) {
        sender = options;
        return { getSubtitle: () => "", stop() {} };
      },
    },
    clearInterval, clearTimeout,
  };
  script("shared/protocol.js").runInNewContext(context);
  script("content/doc-pip.js").runInNewContext(context);
  const pip = context.GhostPiPDocPip;
  const video = {
    captureStream: () => ({ getTracks: () => [] }),
    hasAttribute: () => true, classList: { add() {}, remove() {} },
  };
  for (const [siteId, url] of [
    ["soop", "https://play.sooplive.com/x?vtype=chat"],
    ["twitch", "https://www.twitch.tv/popout/x/chat"],
  ]) {
    const ctx = {
      video, siteId, myTabId: 2, activeDocPipTabId: 1,
      settings: { showChat: true }, layout: { pipChatHeight: 300 },
    };
    const env = {
      ctx, chatUrlFor: () => url, videoRatio: () => 9 / 16, floatSize: () => ({ w: 480, h: 270 }),
      getFeedKind: () => null, send: async () => ({ ok: true }), go: (kind, args) => ({ kind, args }),
    };
    const { kind, args } = pip.startPip(env);
    assert.equal(kind, "popupPip");
    assert.equal(args.chatUrl, siteId === "soop" ? null : url);
    assert.equal(args.showChat, siteId !== "soop");
    assert.equal(args.height, siteId === "soop" ? 270 : 570);
    const popup = pip.enterPopupPip(args, () => {}, env);
    assert.equal(sender.getChatUrl(), args.chatUrl);
    popup.exit();
  }
});
