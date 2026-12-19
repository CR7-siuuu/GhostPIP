import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import vm from "node:vm";

function load(files, globals) {
  const box = vm.createContext(globals);
  for (const file of ["shared/protocol.js", ...files]) {
    vm.runInContext(fs.readFileSync(new URL("../../extension/" + file, import.meta.url), "utf8"), box, { filename: file });
  }
  return box;
}

function port() {
  const event = () => ({ addListener(fn) { this.emit = fn; } });
  return {
    onDisconnect: event(), onMessage: event(), sent: [], disconnect() {},
    postMessage(msg) { this.sent.push(structuredClone(msg)); },
  };
}

test("a ready receiver costs zero JPEG encodes while ad changes still propagate on a paused video", () => {
  let now = 0, encodes = 0, hasAd = false, tick;
  const sender = port();
  const video = Object.assign(new EventTarget(), {
    videoWidth: 640, videoHeight: 360, duration: 90, currentTime: 15, paused: true, volume: 1,
  });
  const { GhostPiPRelay } = load(["content/relay.js"], {
    AbortController, performance: { now: () => now },
    chrome: { runtime: { connect: () => sender } },
    document: {
      createElement: () => ({
        getContext: () => ({ drawImage() {} }),
        toDataURL() { encodes++; return "jpeg"; },
      }),
    },
    setInterval(fn, ms) { assert.equal(ms, 220); tick = () => { now += ms; fn(); }; },
    clearInterval() {},
  });
  const relay = GhostPiPRelay.createMediaSender(video, { canSkipAd: () => hasAd });
  const receivers = (active, needsFrames) => sender.onMessage.emit({ type: "RECEIVERS", active, needsFrames });
  receivers(true, false);
  tick();
  hasAd = true;
  tick();
  tick();
  assert.equal(encodes, 0);
  assert.equal(sender.sent.at(-1).state.hasAd, true);
  hasAd = false;
  tick();
  assert.equal(sender.sent.at(-1).state.hasAd, false);
  receivers(true, true);
  const before = encodes;
  tick();
  assert.equal(encodes, before + 1);
  receivers(true, false);
  sender.onMessage.emit({ type: "PULL_FRAME" });
  tick();
  receivers(false, false);
  tick();
  assert.equal(encodes, before + 1);
  relay.stop();
});

test("player recovers from failed peers, ended tracks and a port loss during playback", async () => {
  const ports = [], peers = [], timers = new Map();
  class Peer {
    constructor() { peers.push(this); }
    async setRemoteDescription() {}
    async createAnswer() { return { sdp: "m=video 9 RTP/AVP 96\r\n" }; }
    async setLocalDescription() {}
    close() { this.connectionState = "closed"; this.onconnectionstatechange?.(); }
  }
  const element = () => Object.assign(new EventTarget(), {
    dataset: {}, style: { setProperty() {} }, append() {}, getContext: () => ({}), async play() {},
  });
  const elements = {};
  const document = Object.assign(new EventTarget(), {
    hidden: false, body: element(), createElement: element, getElementById: (id) => elements[id] ??= element(),
  });
  const window = Object.assign(new EventTarget(), { document, innerWidth: 480, innerHeight: 270 });
  const chrome = {
    runtime: {
      connect() { const p = port(); ports.push(p); return p; },
      onMessage: { addListener() {} }, sendMessage: async () => ({ ok: true }),
    },
    storage: { local: { get: async () => ({}) }, onChanged: { addListener() {} } },
  };
  load(["shared/settings.js", "player/player.js"], {
    chrome, window, document, performance, URLSearchParams, location: { search: "?sourceTabId=7" },
    RTCPeerConnection: Peer,
    setTimeout(fn, ms) { timers.set(fn, ms); return fn; }, clearTimeout: (fn) => timers.delete(fn),
    clearInterval() {},
    GhostPiPI18n: { t: (key) => key, apply() {} },
    GhostPiPControls: { bindHover: () => ({ setClickThrough() {}, setEngineConnected() {} }) },
  });
  await flush();
  const video = elements.stageVideo;
  const lastState = () => ports.at(-1).sent.filter((m) => m.type === "RECEIVER_STATE").at(-1);
  async function play() {
    const receiver = ports.at(-1);
    receiver.onMessage.emit({ type: "RTC_OFFER", sdp: "m=video 9 RTP/AVP 96\r\n" });
    await flush();
    const peer = peers.at(-1);
    const track = new EventTarget();
    peer.ontrack({ track, streams: [{}] });
    Object.assign(video, { videoWidth: 640, readyState: 3 });
    video.dispatchEvent(new Event("loadeddata"));
    assert.equal(lastState().rtcReady, false);
    video.dispatchEvent(new Event("playing"));
    assert.deepEqual(lastState(), { type: "RECEIVER_STATE", visible: true, rtcReady: true, sourceTabId: 7 });
    return { peer, track };
  }
  const [first] = ports;
  const expectRecovery = () => {
    assert.equal(lastState().rtcReady, false);
    assert.deepEqual(first.sent.slice(-2).map((m) => m.type), ["PULL_FRAME", "RTC_INIT"]);
    assert.equal(elements.stageCanvas.hidden, false);
  };
  const original = await play();
  first.onMessage.emit({ type: "MEDIA_STATE", state: { hasAd: true } });
  first.onMessage.emit({ type: "FRAME", dataUrl: "stale", hasAd: false });
  assert.equal(elements.pipSkipAd.hidden, false);
  original.peer.connectionState = "failed";
  original.peer.onconnectionstatechange();
  expectRecovery();
  const ice = await play();
  original.track.dispatchEvent(new Event("ended"));
  assert.equal(lastState().rtcReady, true);
  ice.peer.iceConnectionState = "disconnected";
  ice.peer.oniceconnectionstatechange();
  expectRecovery();
  (await play()).track.dispatchEvent(new Event("ended"));
  expectRecovery();
  await play();
  first.onDisconnect.emit();
  const reconnect = [...timers].find(([, delay]) => delay === 100)?.[0];
  assert.ok(reconnect);
  reconnect();
  assert.equal(ports.length, 2);
  assert.deepEqual(ports[1].sent.map((m) => m.type), ["RECEIVER_STATE", "PULL_FRAME", "RTC_INIT"]);
  await play();
  window.dispatchEvent(new Event("pagehide"));
  ports[1].onDisconnect.emit();
  assert.equal(ports.length, 2);
});
