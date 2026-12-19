import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import vm from "node:vm";

const script = (file) => new vm.Script(
  fs.readFileSync(new URL("../../extension/" + file, import.meta.url), "utf8"), { filename: file },
);
const navigation = script("content/navigation.js");
const docPip = script("content/doc-pip.js");

// Run promise continuations between timer ticks, including the 15-second fallback.
function clock() {
  let now = 0;
  let id = 0;
  const timers = new Map();
  return {
    performance: { now: () => now },
    setTimeout(fn, delay) {
      timers.set(++id, { fn, at: now + delay });
      return id;
    },
    clearTimeout: (key) => timers.delete(key),
    clearInterval: (key) => timers.delete(key),
    async advance(ms) {
      const end = now + ms;
      await flush();
      while (timers.size) {
        const [key, timer] = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
        if (timer.at > end) break;
        timers.delete(key);
        now = timer.at;
        timer.fn();
        await flush();
      }
      now = end;
    },
  };
}

class ControlEvent extends Event {
  constructor(type, options) { super(type, options); }
}

async function fixture(t) {
  const time = clock();
  const events = [];
  const messages = [];
  const holds = [];
  const location = { hostname: "www.netflix.com", href: "https://www.netflix.com/watch/1" };
  const pw = { width: 320, height: 180 };
  const document = new EventTarget();
  const state = { leaves: 0, exits: 0, refreshes: 0 };
  const button = Object.assign(new EventTarget(), {
    isConnected: true, ownerDocument: document, textContent: "Next Episode",
    closest: (s) => s.includes("control-next") || s.startsWith("button,") ? button : null,
    getAttribute: () => null,
    getBoundingClientRect: () => ({ width: 80, height: 40, left: 0, top: 0, bottom: 40, right: 80 }),
    click() { events.push("click"); state.onClick?.(); },
  });
  button.addEventListener("pointerdown", () => events.push("pointerdown"));

  function video(id, ready = true) {
    return Object.assign(new EventTarget(), {
      id, isConnected: true, currentTime: 0, currentSrc: "blob:" + id,
      readyState: ready ? 4 : 0, videoWidth: ready ? 1280 : 0, videoHeight: 720,
      style: {}, dataset: {}, closest: () => null, attrsRemoved: [],
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 640, height: 360 }),
      removeAttribute(name) { this.attrsRemoved.push(name); },
      remove() { this.isConnected = false; },
      async play() {
        if (!state.stallHold) {
          this.readyState = 1;
          this.dispatchEvent(new Event("loadedmetadata"));
        }
      },
      async requestPictureInPicture() {
        events.push("request:" + id);
        if (this.disablePictureInPicture || !this.readyState || this.reject) throw Error("InvalidStateError");
        const old = document.pictureInPictureElement;
        // Chrome dispatches leave before assigning the new owner, even on live handoffs.
        document.pictureInPictureElement = null;
        old?.dispatchEvent(new Event("leavepictureinpicture"));
        document.pictureInPictureElement = this;
        this.dispatchEvent(Object.assign(new Event("enterpictureinpicture"), { pictureInPictureWindow: pw }));
        if (id === "hold") state.onHold?.();
        return pw;
      },
    });
  }
  const first = state.candidate = video("one");
  const ctx = { siteId: "netflix", video: first };
  Object.assign(document, {
    location, pictureInPictureElement: first,
    defaultView: {
      innerWidth: 1024, innerHeight: 768, getComputedStyle: () => ({ opacity: 1 }),
      MouseEvent: ControlEvent, PointerEvent: ControlEvent,
    },
    querySelectorAll: (s) => s.includes("control-next") && button.isConnected ? [button] : [],
    documentElement: { appendChild: (v) => { v.isConnected = true; } },
    createElement(tag) {
      if (tag === "canvas") {
        const context = { fillRect(...rect) { state.fill = [this.fillStyle, ...rect]; } };
        return {
          getContext: () => context,
          captureStream(fps) {
            const track = { stops: 0, stop() { ++this.stops; } };
            Object.assign(holds.at(-1), { track, fps });
            return { getTracks: () => [track] };
          },
        };
      }
      const hold = video("hold", false);
      hold.isConnected = false;
      holds.push(hold);
      return hold;
    },
    async exitPictureInPicture() {
      state.exits++;
      const owner = document.pictureInPictureElement;
      document.pictureInPictureElement = null;
      owner?.dispatchEvent(new Event("leavepictureinpicture"));
    },
  });
  const sandbox = vm.createContext({
    ...time, document, location, window: {}, devicePixelRatio: 1, AbortController, MouseEvent: ControlEvent,
    GhostPiPProtocol: { LAYOUT: { DEFAULT_WIDTH: 320 } },
    GhostPiPSettings: {}, GhostPiPOverlayUI: { t: (key) => key },
    GhostPiPSubtitles: {
      observe(_getVideo, emit, options) {
        state.emitSubtitle = emit;
        state.shouldSuppress = options.shouldSuppressNativeTracks;
        return { refresh() { ++state.refreshes; } };
      },
    },
  });
  navigation.runInContext(sandbox);
  docPip.runInContext(sandbox);
  const env = {
    ctx, getFeedKind: () => null, videoRatio: (v) => v.videoHeight / v.videoWidth,
    findVideo: () => state.candidate?.isConnected ? state.candidate : null,
    send: async (msg) => messages.push({ ...msg, at: time.performance.now() }),
  };
  let exited = false;
  const exit = () => { if (!exited) { exited = true; pip.exit(); } };
  const pip = sandbox.GhostPiPDocPip.enterNativePip(Promise.resolve(pw), () => {
    ++state.leaves;
    exit();
  }, env);
  t.after(exit);
  await flush();
  const binds = () => messages.filter((m) => m.type === "BIND_MEDIA_SESSION" && m.enabled).map((m) => m.at);
  return { ...time, events, messages, holds, button, state, first, video, ctx, document, pip, exit, binds };
}

function assertReleased(hold) {
  assert.equal(hold.isConnected, false);
  assert.equal(hold.srcObject, null);
  assert.equal(hold.track.stops, 1);
}

test("native subtitles require both engine connection and tab binding, and replay on recovery", async (t) => {
  const f = await fixture(t);
  const subtitles = () => f.messages.filter((m) => m.type === "PIP_SUBTITLE").map((m) => m.text);
  f.pip.engineStateChanged(false);
  f.state.emitSubtitle("first");
  assert.equal(f.state.shouldSuppress(), false);
  f.pip.engineStateChanged(true);
  assert.equal(f.state.shouldSuppress(), false);
  assert.deepEqual(subtitles(), []);
  f.pip.bindingChanged(true);
  assert.equal(f.state.shouldSuppress(), true);
  assert.deepEqual(subtitles(), ["first"]);
  f.pip.bindingChanged(false);
  assert.equal(f.state.shouldSuppress(), false);
  f.state.emitSubtitle("second");
  f.pip.bindingChanged(true);
  f.pip.engineStateChanged(false);
  assert.equal(f.state.shouldSuppress(), false);
  f.pip.engineStateChanged(true);
  assert.equal(f.state.shouldSuppress(), false);
  f.pip.bindingChanged(true);
  assert.deepEqual(subtitles(), ["first", "second", "second"]);
});

test("hold precedes click, survives teardown and waits for a slow DRM replacement before rebinding", async (t) => {
  const f = await fixture(t);
  f.state.onClick = () => {
    f.first.dispatchEvent(new Event("leavepictureinpicture"));
    f.first.remove();
    f.first.dispatchEvent(new Event("leavepictureinpicture"));
  };
  assert.ok(await f.pip.navigate(1));
  assert.deepEqual(f.events, ["request:hold", "pointerdown", "click"]);
  const [hold] = f.holds;
  assert.equal(f.document.pictureInPictureElement, hold);
  assert.equal(hold.dataset.ghostpipPipHold, "1");
  assert.ok(hold.muted && hold.autoplay && hold.playsInline && hold.isConnected);
  assert.equal(hold.fps, 1);
  assert.deepEqual(f.state.fill, ["#0b0d12", 0, 0, 320, 180]);
  await f.advance(3500);
  assert.equal(f.state.leaves, 0);
  assert.ok(f.pip.isTransitioning());
  const next = f.state.candidate = f.video("two", false);
  next.disablePictureInPicture = true;
  await f.advance(200);
  f.pip.rebindVideo(next); // A document scan can also discover this candidate.
  next.readyState = 1;
  next.dispatchEvent(new Event("loadedmetadata"));
  await f.advance(500);
  assert.equal(f.document.pictureInPictureElement, hold);
  assert.equal(f.ctx.video, f.first);
  next.videoWidth = 1280;
  next.dispatchEvent(new Event("loadedmetadata"));
  await f.advance(0);
  assert.equal(f.state.refreshes, 2);
  assert.equal(next.disablePictureInPicture, false);
  assert.deepEqual(next.attrsRemoved, ["disablepictureinpicture"]);
  assert.equal(f.ctx.video, next);
  assert.equal(f.document.pictureInPictureElement, next);
  assert.equal(f.events.filter((s) => s === "request:two").length, 1);
  assert.equal(f.pip.isTransitioning(), false);
  assertReleased(hold);
  await f.advance(2500);
  assert.deepEqual(f.binds(), [0, 1000, 2500, 4200, 5200, 6700]);
  assert.equal(f.messages.filter((m) => m.type === "PIP_OPENED").length, 1);
  assert.equal(f.state.leaves, 0);
});

test("reused video hands back on src change or URL plus media reset, never on URL alone", async (t) => {
  const f = await fixture(t);
  f.state.onClick = () => { f.first.currentSrc = "blob:two"; };
  await f.pip.navigate(1);
  await f.advance(100);
  assert.equal(f.document.pictureInPictureElement, f.first);
  assertReleased(f.holds[0]);
  f.state.onClick = () => { f.document.location.href += "?episode=3"; };
  await f.pip.navigate(1);
  await f.advance(3200);
  assert.equal(f.document.pictureInPictureElement, f.holds[1]);
  f.first.dispatchEvent(new Event("emptied"));
  await f.advance(100);
  assert.equal(f.document.pictureInPictureElement, f.first);
  assertReleased(f.holds[1]);
  assert.equal(f.state.leaves, 0);
});

test("closing the placeholder cancels delayed handoffs and outstanding MediaSession timers", async (t) => {
  const f = await fixture(t);
  await f.pip.navigate(1);
  const next = f.state.candidate = f.video("two", false);
  await f.advance(100);
  await f.document.exitPictureInPicture();
  assert.equal(f.state.leaves, 1);
  assertReleased(f.holds[0]);
  next.readyState = 1;
  next.videoWidth = 1280;
  next.dispatchEvent(new Event("canplay"));
  await f.advance(16000);
  assert.deepEqual(f.binds(), [0]);
  assert.equal(f.pip.isTransitioning(), false);
  assert.equal(f.document.pictureInPictureElement, null);
  assert.equal(f.state.exits, 1);
});

test("extension exit closes a held PiP and unbinds without calling leave recursively", async (t) => {
  const f = await fixture(t);
  await f.pip.navigate(1);
  f.exit();
  assert.equal(f.document.pictureInPictureElement, null);
  assert.equal(f.state.exits, 1);
  assert.equal(f.state.leaves, 0);
  assertReleased(f.holds[0]);
  assert.equal(f.messages.findLast((m) => m.type === "BIND_MEDIA_SESSION").enabled, false);
});

for (const playable of [true, false]) {
  test("15-second hold timeout " + (playable ? "restores a playable source" : "closes a missing source"), async (t) => {
    const f = await fixture(t);
    await f.pip.navigate(1);
    if (!playable) f.first.remove();
    await f.advance(14999);
    assert.equal(f.document.pictureInPictureElement, f.holds[0]);
    assert.ok(f.pip.isTransitioning());
    await f.advance(1);
    assert.equal(f.document.pictureInPictureElement, playable ? f.first : null);
    assert.equal(f.state.leaves, playable ? 0 : 1);
    assert.equal(f.pip.isTransitioning(), false);
    assertReleased(f.holds[0]);
  });
}

test("a control removed during hold acquisition immediately returns PiP without a click", async (t) => {
  const f = await fixture(t);
  f.state.onHold = () => { f.button.isConnected = false; };
  assert.equal(await f.pip.navigate(1), false);
  assert.deepEqual(f.events, ["request:hold", "request:one"]);
  assert.equal(f.document.pictureInPictureElement, f.first);
  assert.equal(f.pip.isTransitioning(), false);
  assertReleased(f.holds[0]);
});

test("no episode control leaves the original player untouched, with no placeholder flicker", async (t) => {
  const f = await fixture(t);
  f.button.isConnected = false;
  const click = f.pip.navigate(1);
  await f.advance(350);
  assert.equal(await click, false);
  assert.equal(f.holds.length, 0);
  assert.equal(f.document.pictureInPictureElement, f.first);
  assert.equal(f.pip.isTransitioning(), false);
});

test("a fast trusted site click waits for the placeholder and fires exactly once", async (t) => {
  const f = await fixture(t);
  const send = (type, trusted) => {
    const event = new Event(type, { cancelable: true });
    Object.defineProperties(event, {
      isTrusted: { value: trusted }, target: { value: f.button }, button: { value: 0 },
    });
    return f.document.dispatchEvent(event);
  };
  f.state.stallHold = true;
  const owners = [];
  f.button.addEventListener("click", () => {
    owners.push(f.document.pictureInPictureElement);
    f.first.currentSrc = "blob:next";
  });
  send("pointerdown", false);
  assert.equal(f.holds.length, 0);
  send("pointerdown", true);
  assert.equal(send("click", true), false);
  assert.ok(f.pip.isTransitioning());
  assert.equal(owners.length, 0);
  const [hold] = f.holds;
  hold.readyState = 1;
  hold.dispatchEvent(new Event("loadedmetadata"));
  await f.advance(100);
  assert.deepEqual(owners, [hold]);
  assert.equal(f.document.pictureInPictureElement, f.first);
  assertReleased(hold);
});

test("stalled canvas metadata is bounded and the unclaimed stream is cleaned up", async (t) => {
  const f = await fixture(t);
  f.state.stallHold = true;
  const click = f.pip.navigate(1);
  await f.advance(1499);
  assert.deepEqual(f.events, []);
  await f.advance(1);
  assert.ok(await click);
  assertReleased(f.holds[0]);
  assert.equal(f.document.pictureInPictureElement, f.first);
  await f.advance(15000);
  assert.equal(f.pip.isTransitioning(), false);
});

test("a rejected replacement request keeps the hold alive for the timeout retry", async (t) => {
  const f = await fixture(t);
  await f.pip.navigate(1);
  const next = f.state.candidate = f.video("two");
  next.reject = true;
  await f.advance(100);
  assert.equal(f.document.pictureInPictureElement, f.holds[0]);
  assert.ok(f.pip.isTransitioning());
  next.reject = false;
  await f.advance(14900);
  assert.equal(f.document.pictureInPictureElement, next);
  assertReleased(f.holds[0]);
  assert.equal(f.state.leaves, 0);
});

test("a superseded metadata wait cannot steal PiP from a newer player", async (t) => {
  const f = await fixture(t);
  await f.pip.navigate(1);
  const stale = f.video("stale", false);
  const pending = f.pip.rebindVideo(stale);
  const newest = f.video("newest");
  await f.pip.rebindVideo(newest);
  stale.readyState = 4;
  stale.videoWidth = 1280;
  stale.dispatchEvent(new Event("playing"));
  await pending;
  assert.equal(f.ctx.video, newest);
  assert.equal(f.document.pictureInPictureElement, newest);
  assert.ok(!f.events.includes("request:stale"));
  assertReleased(f.holds[0]);
});

test("a second ready replacement waits for an in-flight native request to settle", async (t) => {
  const f = await fixture(t);
  await f.pip.navigate(1);
  const two = f.video("two");
  const three = f.video("three");
  const request = two.requestPictureInPicture.bind(two);
  const pending = Promise.withResolvers();
  two.requestPictureInPicture = () => pending.promise.then(request);
  const first = f.pip.rebindVideo(two);
  await flush();
  const second = f.pip.rebindVideo(three);
  await flush();
  assert.equal(f.document.pictureInPictureElement, f.holds[0]);
  pending.resolve();
  await Promise.all([first, second]);
  assert.deepEqual(f.events.slice(-2), ["request:two", "request:three"]);
  assert.equal(f.document.pictureInPictureElement, three);
  assertReleased(f.holds[0]);
});

test("MAIN guard is idempotent, only protects the placeholder and respects later page wrappers", async () => {
  class Document {
    async exitPictureInPicture(...args) { this.args = args; return "delegated"; }
  }
  const document = new Document();
  const window = {};
  const actions = {};
  const original = Document.prototype.exitPictureInPicture;
  const navigator = { mediaSession: { setActionHandler: (name, fn) => { actions[name] = fn; } } };
  const event = { addListener() {} };
  let onMessage;
  const chrome = {
    storage: { session: { get: async () => ({}) } },
    tabs: { onRemoved: event }, commands: { onCommand: event },
    runtime: { onConnect: event, onInstalled: event, onMessage: { addListener(fn) { onMessage = fn; } } },
    scripting: {
      async executeScript({ world, func, args }) {
        assert.equal(world, "MAIN");
        const invoke = vm.runInNewContext("(" + func + ")", { Document, document, window, navigator });
        return [{ result: invoke(...args) }];
      },
    },
  };
  script("background.js").runInNewContext({ chrome, importScripts() {} });
  const bind = (enabled) => new Promise((resolve) => onMessage(
    { type: "BIND_MEDIA_SESSION", enabled, hasPrev: true, hasNext: true },
    { tab: { id: 42 }, frameId: 0 }, resolve,
  ));
  assert.ok((await bind(true)).ok);
  const wrapped = document.exitPictureInPicture;
  await bind(true);
  assert.equal(document.exitPictureInPicture, wrapped);
  assert.equal(typeof actions.nexttrack, "function");
  assert.equal(typeof actions.previoustrack, "function");
  for (const owner of [null, {}, { dataset: { ghostpipPipHold: "0" } }]) {
    document.pictureInPictureElement = owner;
    assert.equal(await document.exitPictureInPicture(42), "delegated");
    assert.deepEqual(document.args, [42]);
  }
  document.pictureInPictureElement = { dataset: { ghostpipPipHold: "1" } };
  assert.equal(await document.exitPictureInPicture(99), undefined);
  assert.deepEqual(document.args, [42]);
  await bind(false);
  assert.equal(document.exitPictureInPicture, original);
  assert.ok(!("__ghostpipExitPipGuard" in window));
  assert.equal(actions.nexttrack, null);
  assert.equal(actions.previoustrack, null);
  await bind(true);
  const pageWrapper = Document.prototype.exitPictureInPicture = () => {};
  await bind(false);
  assert.equal(document.exitPictureInPicture, pageWrapper);
  assert.ok(!("__ghostpipExitPipGuard" in window));
  chrome.scripting.executeScript = async () => { throw Error("tab closed"); };
  assert.equal((await bind(true)).ok, false);
});
