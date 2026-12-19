import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import vm from "node:vm";

function event() {
  const listeners = [];
  return {
    addListener(fn) { listeners.push(fn); },
    emit(...args) { return listeners.map((fn) => fn(...args)); },
  };
}

const id = "abcdefghijklmnopabcdefghijklmnop";
const url = (file) => "chrome-extension://" + id + "/" + file;
const rect = { x: 20, y: 30, w: 400, h: 240 };

function makePort(name, tabId) {
  return {
    name, sender: { id, tab: { id: tabId }, url: url("player/player.html") },
    onMessage: event(), onDisconnect: event(), sent: [],
    postMessage(msg) { this.sent.push(structuredClone(msg)); },
    disconnect() { this.closed = true; },
    receive(type, fields = {}) { this.onMessage.emit({ v: 1, type, ...fields }); },
  };
}

async function worker({ enabled = true, pip = {}, rules = [] } = {}) {
  const local = { settings: { enabled } };
  const session = { pip };
  const ports = [], updates = [], sent = [];
  const intervals = new Set();
  const timeouts = new Set();
  const notifications = [];
  const onChanged = event();
  function storage(data, area) {
    return {
      async get(keys) {
        return Object.fromEntries([].concat(keys).map((k) => [k, structuredClone(data[k])]));
      },
      async set(values) {
        const changes = {};
        for (const [key, value] of Object.entries(values)) {
          changes[key] = { oldValue: data[key], newValue: structuredClone(value) };
          data[key] = changes[key].newValue;
        }
        onChanged.emit(changes, area);
      },
    };
  }
  const chrome = {
    runtime: {
      id, getURL: url, onMessage: event(), onConnect: event(), onInstalled: event(), onStartup: event(),
      getManifest: () => ({ version: "1.2.0" }),
      async sendMessage(msg) { notifications.push(structuredClone(msg)); },
      connectNative() { const port = makePort("native"); ports.push(port); return port; },
    },
    storage: { local: storage(local, "local"), session: storage(session, "session"), onChanged },
    commands: { onCommand: event() },
    permissions: { contains: async () => true },
    tabs: {
      onRemoved: event(), query: async () => [{ id: 7 }], get: async (id) => ({ id }),
      async update(...args) { updates.push(args); },
      async sendMessage(tabId, msg) { sent.push({ tabId, ...msg }); },
    },
    windows: { create: async () => ({ id: 99, tabs: [{ id: 19 }] }), remove: async () => {} },
    i18n: { getMessage: (key) => key },
    declarativeNetRequest: {
      getSessionRules: async () => structuredClone(rules),
      async updateSessionRules({ removeRuleIds, addRules }) {
        assert.deepEqual([...removeRuleIds], rules.map((r) => r.id));
        rules.splice(0, rules.length, ...structuredClone(addRules));
      },
    },
  };
  const run = (file) => vm.runInContext(
    fs.readFileSync(new URL("../../extension/" + file, import.meta.url), "utf8"), box, { filename: file },
  );
  const box = vm.createContext({
    chrome, URL, URLSearchParams, importScripts: (...files) => files.forEach(run),
    setInterval(fn) { intervals.add(fn); return fn; }, clearInterval: (fn) => intervals.delete(fn),
    setTimeout(fn) { timeouts.add(fn); return fn; }, clearTimeout: (fn) => timeouts.delete(fn),
  });
  run("background.js");
  await flush();
  const send = (type, fields = {}, tabId = 7) => new Promise((resolve) => {
    const sender = tabId === null ? { id, url: url("popup/popup.html") } :
      { id, tab: { id: tabId }, url: tabId === 19 ? url("player/player.html?sourceTabId=15") : "https://www.youtube.com/" };
    const [handled] = chrome.runtime.onMessage.emit({ type, ...fields }, sender, (msg) => {
      resolve(structuredClone(msg));
    });
    assert.equal(handled, true);
  });
  const open = (kind, tabId = 7, fields) => send("PIP_OPENED", { kind, rect, dpr: 1, ...fields }, tabId);
  const disconnect = (port, message) => {
    chrome.runtime.lastError = { message };
    port.onDisconnect.emit();
    delete chrome.runtime.lastError;
  };
  const popup = (type, fields) => send(type, fields, null);
  return { chrome, local, session, ports, updates, sent, intervals, timeouts, notifications, rules, send, popup, open, disconnect,
    background: box.GhostPiPBackground };
}

test("REBIND_PIPS resends latest geometry once per unbound PiP, resets lost status and skips closed sessions", async () => {
  const w = await worker();
  assert.deepEqual(await w.popup("REBIND_PIPS"), { ok: false, count: 0 });
  const [port] = w.ports;
  port.receive("HELLO");
  await w.open("document");
  await w.open("native", 8);
  await w.open("native", 9);
  await w.open("document", 10);
  port.receive("PIP_BOUND", { tabId: 7 });
  port.receive("PIP_LOST", { tabId: 8, reason: "not_found" });
  await w.send("PIP_RECT_UPDATED", { rect: { ...rect, x: 53 }, dpr: 1.5 }, 8);
  await w.send("PIP_CLOSED", {}, 10);
  const before = port.sent.length;
  assert.deepEqual(await w.popup("REBIND_PIPS"), { ok: true, count: 2 });
  const opens = port.sent.slice(before).filter((msg) => msg.type === "PIP_OPENED");
  assert.deepEqual(opens.map((m) => m.tabId), [8, 9]);
  assert.equal(opens[0].rect.x, 53);
  assert.equal(opens[0].dpr, 1.5);
  assert.equal(w.session.pip[8].lostReason, null);
  assert.equal(w.session.pip[8].bound, false);
  assert.equal(w.session.pip[7].bound, true);
  w.disconnect(port);
  assert.deepEqual(await w.popup("REBIND_PIPS"), { ok: false, count: 0 });
});

test("GET_STATE diagnostics includes only engine status and counts, updating active profiles in memory", async () => {
  const w = await worker();
  const [port] = w.ports;
  port.receive("HELLO", { engineVersion: "1.2.0", elevated: false, hotkeyErrors: ["Alt+G"] });
  await w.popup("PATCH_SETTINGS", { patch: {
    autoProfiles: { rules: [{ id: "a", process: "demo.exe", preset: "fps" }] },
    dodge: { safeZones: [{ id: "hud", x: 0, y: 0, w: 0.5, h: 0.5 }] },
  } });
  await w.open("document");
  await w.open("native", 8);
  port.receive("PIP_BOUND", { tabId: 8 });
  await flush();
  w.session.pip[7].url = "https://private.invalid";
  w.session.pip[7].subtitle = "secret subtitle";
  w.session.pip[7].chat = "secret chat";
  const snapshot = structuredClone(w.local.settings);
  const profile = { ruleId: "a", preset: "fps", process: null };
  port.receive("ACTIVE_PROFILE", profile);
  port.receive("ACTIVE_PROFILE", profile);
  await flush();
  const state = await w.popup("GET_STATE");
  assert.deepEqual(state.diagnostics, {
    extensionVersion: "1.2.0", pipCount: 2, boundPipCount: 1, safeZoneCount: 1, autoProfileCount: 1,
    engine: { connected: true, installed: true, engineVersion: "1.2.0", elevated: false, protocolMismatch: false,
      hotkeyErrors: ["Alt+G"], errorReason: null, activeProfile: profile, lastNonBrowserApp: null },
  });
  assert.deepEqual(state.engine.activeProfile, profile);
  assert.deepEqual(w.local.settings, snapshot);
  assert.equal(w.session.engine.activeProfile, undefined);
  assert.deepEqual(w.notifications, [{ type: "PROFILE_PRESET_CHANGED", preset: "fps" }]);
  assert.ok(w.sent.some((m) => m.tabId === 7 && m.type === "PROFILE_PRESET_CHANGED" && m.preset === "fps"));
  port.receive("ACTIVE_PROFILE", { ruleId: null, preset: null, process: null });
  await w.popup("PATCH_SETTINGS", { patch: { autoProfiles: { enabled: false } } });
  const cleared = (await w.popup("GET_STATE")).diagnostics;
  assert.equal(cleared.engine.activeProfile, null);
  assert.equal(cleared.autoProfileCount, 0);
  assert.equal(w.local.settings.autoProfiles.rules.length, 1);
});

test("only a popup request solicits LAST_APP, coalesces concurrent reads and never persists the result", async () => {
  const w = await worker();
  const [port] = w.ports;
  port.receive("HELLO");
  await flush();
  port.receive("LAST_APP", { process: "unsolicited.exe" });
  assert.equal((await w.popup("GET_STATE")).diagnostics.engine.lastNonBrowserApp, null);
  assert.equal((await w.send("REQUEST_LAST_APP")).ok, false);
  assert.equal(port.sent.some((m) => m.type === "REQUEST_LAST_APP"), false);
  const pending = [w.popup("REQUEST_LAST_APP"), w.popup("GET_LAST_APP")];
  await flush();
  assert.deepEqual(port.sent.filter((m) => m.type === "REQUEST_LAST_APP"), [{ v: 1, type: "REQUEST_LAST_APP" }]);
  port.receive("LAST_APP", { process: "C:\\Private\\Demo.EXE" });
  for (const result of await Promise.all(pending)) assert.deepEqual(result, { ok: true, process: "demo.exe" });
  assert.equal((await w.popup("GET_STATE")).engine.lastNonBrowserApp, "demo.exe");
  assert.equal((await w.send("GET_STATE")).engine.lastNonBrowserApp, null);
  assert.doesNotMatch(JSON.stringify([w.local, w.session, w.sent, w.notifications]), /demo\.exe|Private/i);
  assert.equal(w.timeouts.size, 0);
  w.disconnect(port);
  assert.equal((await w.popup("GET_STATE")).engine.lastNonBrowserApp, null);
});

test("missing native support, disconnect or master OFF ends pending app lookup without stale data", async () => {
  const w = await worker();
  const [port] = w.ports;
  port.receive("HELLO");
  const first = w.popup("GET_LAST_APP");
  await flush();
  for (const fn of w.timeouts) fn();
  assert.deepEqual(await first, { ok: false, process: null });
  port.receive("ACTIVE_PROFILE", { ruleId: "r", preset: "hide" });
  const second = w.popup("REQUEST_LAST_APP");
  await flush();
  w.disconnect(port);
  assert.deepEqual(await second, { ok: false, process: null });
  assert.equal((await w.popup("GET_STATE")).engine.activeProfile, null);
  await w.popup("PATCH_SETTINGS", { patch: { enabled: false } });
  assert.deepEqual(await w.popup("REQUEST_LAST_APP"), { ok: false, process: null });
});

test("master OFF at boot clears stale rules and blocks commands, intents and implicit native connections", async () => {
  const w = await worker({ enabled: false, rules: [{ id: 1, condition: {} }] });
  w.chrome.runtime.onStartup.emit();
  await flush();
  assert.equal(w.ports.length, 0);
  assert.deepEqual(w.rules, []);
  const disabled = { ok: false, disabled: true };
  for (const intent of ["TOGGLE_MUTE", "TOGGLE_CLICK_THROUGH", "TOGGLE_DODGE", "TOGGLE_PEEK"]) {
    assert.deepEqual(await w.send("INTENT", { intent }), disabled);
  }
  assert.deepEqual(structuredClone(await w.background.dispatchCommand("toggle-mute")), disabled);
  assert.deepEqual(await w.send("SET_TAB_MUTE", { muted: true }), disabled);
  assert.deepEqual(await w.open("document"), disabled);
  assert.deepEqual(w.updates, []);
  assert.deepEqual(w.local.settings, { enabled: false });
  assert.equal((await w.send("INTENT", { intent: "EMERGENCY_RELEASE" })).ok, true);
  assert.equal(w.local.settings.enabled, false);
  assert.equal(w.ports.length, 0);
  await w.send("PATCH_SETTINGS", { patch: { enabled: true } });
  assert.equal(w.ports.length, 1);
});

test("an incompatible HELLO never becomes connected, receives settings or clears the mismatch on disconnect", async () => {
  const w = await worker();
  const [port] = w.ports;
  port.receive("HELLO", { v: 2 });
  w.disconnect(port);
  await flush();
  assert.equal(w.session.engine.installed, true);
  assert.equal(w.session.engine.protocolMismatch, true);
  assert.equal(w.session.engine.connected, false);
  assert.equal(w.session.engine.errorReason, "protocol_mismatch");
  assert.deepEqual(port.sent, []);
  assert.equal(w.intervals.size, 0);
  await w.send("RECONNECT_ENGINE");
  w.ports[1].receive("HELLO");
  await flush();
  assert.equal(w.session.engine.connected, true);
  assert.equal(w.session.engine.errorReason, null);
});

test("host errors expose distinct session reasons and stop implicit retries", async () => {
  for (const [reason, error] of [
    ["missing", "Specified native messaging host not found."],
    ["forbidden", "Access to the specified native messaging host is forbidden."],
  ]) {
    const w = await worker();
    w.disconnect(w.ports[0], error);
    await w.open("native");
    assert.equal(w.ports.length, 1);
    assert.equal(w.session.engine.errorReason, reason);
    assert.equal(w.session.engine.installed, reason === "forbidden");
  }
});

test("a delayed disconnect snapshot cannot resurrect a closed PiP or overwrite disable", async () => {
  for (const disable of [false, true]) {
    const w = await worker();
    const [port] = w.ports;
    port.receive("HELLO");
    await w.open("document");
    port.receive("PIP_BOUND", { tabId: 7 });
    await flush();
    assert.equal(w.session.pip[7].bound, true);
    const gate = Promise.withResolvers();
    const store = w.chrome.storage.session;
    const read = store.get;
    let reads = 0;
    store.get = async (key) => {
      const snapshot = await read(key);
      if (key === "pip" && ++reads === 1) await gate.promise;
      return snapshot;
    };
    w.disconnect(port);
    await flush();
    const close = disable ? w.send("PATCH_SETTINGS", { patch: { enabled: false } }) : w.send("PIP_CLOSED");
    await flush();
    assert.equal(reads, 1);
    gate.resolve();
    assert.equal((await close).ok, true);
    await flush();
    assert.deepEqual(w.session.pip, {});
    assert.deepEqual(w.rules, []);
  }
});

test("old-port disconnects and late messages do not disturb a new port, binding or ping", async () => {
  const w = await worker();
  const [old] = w.ports;
  old.receive("HELLO");
  await w.open("native");
  w.background.disconnectEngine();
  await w.send("RECONNECT_ENGINE");
  const current = w.ports[1];
  current.receive("HELLO");
  current.receive("PIP_BOUND", { tabId: 7 });
  await flush();
  old.receive("PIP_LOST", { tabId: 7 });
  w.disconnect(old, "Specified native messaging host not found.");
  await flush();
  assert.equal(w.session.engine.connected, true);
  assert.equal(w.session.pip[7].bound, true);
  assert.equal(w.intervals.size, 1);
  for (const ping of w.intervals) ping();
  assert.equal(current.sent.at(-1).type, "PING");
  assert.ok(w.sent.some((m) => m.type === "PIP_BINDING" && m.bound));
  w.disconnect(current);
  await flush();
  assert.equal(w.session.pip[7].bound, false);
  assert.ok(w.sent.some((m) => m.type === "PIP_BINDING" && !m.bound));
});

test("pending geometry does not reopen timed-out PiP, and reconnect replays the latest rect exactly once", async () => {
  const w = await worker();
  const [port] = w.ports;
  await w.open("native");
  port.receive("HELLO");
  await flush();
  const move = (x) => w.send("PIP_RECT_UPDATED", { rect: { ...rect, x }, dpr: 1.5 });
  await move(10);
  await move(10);
  await move(20);
  port.receive("PIP_LOST", { tabId: 7, reason: "not_found" });
  await move(30);
  assert.equal(w.session.pip[7].lostReason, "not_found");
  assert.equal(port.sent.filter((m) => m.type === "PIP_OPENED").length, 1);
  assert.equal(port.sent.filter((m) => m.type === "PIP_RECT_UPDATED").length, 2);
  assert.equal(port.sent.filter((m) => m.type === "SESSION_STATE").at(-1).active, false);
  w.disconnect(port);
  await w.send("RECONNECT_ENGINE");
  const second = w.ports[1];
  second.receive("HELLO");
  second.receive("HELLO");
  await flush();
  const opens = second.sent.filter((m) => m.type === "PIP_OPENED");
  assert.equal(opens.length, 1);
  assert.equal(opens[0].rect.x, 30);
  assert.equal(opens[0].dpr, 1.5);
  assert.equal(w.session.pip[7].lostReason, null);
  assert.equal(second.sent.filter((m) => m.type === "SESSION_STATE").at(-1).active, true);
});

test("framing rules follow chat visibility, closure, tab removal, worker startup and disable", async () => {
  const w = await worker({ rules: [{ id: 1, condition: { tabIds: [5] } }] });
  const ids = () => w.rules.find((r) => r.condition.tabIds)?.condition.tabIds;
  assert.deepEqual(w.rules, []);
  await w.open("native", 8);
  assert.deepEqual(w.rules, []);
  await w.open("document");
  assert.deepEqual(ids(), [7]);
  await w.send("PIP_CHAT_STATE", { visible: false });
  assert.deepEqual(w.rules, []);
  await w.send("PIP_CHAT_STATE", { visible: true });
  assert.deepEqual(ids(), [7]);
  await w.send("OPEN_POPUP_PIP", { chatUrl: "https://www.twitch.tv/popout/demo/chat", showChat: true }, 15);
  await w.open("popup", 16, { sourceTabId: 15, chatVisible: true });
  assert.equal((await w.send("PIP_CHAT_STATE", { visible: true }, 16)).ok, false);
  assert.deepEqual(ids(), [7]);
  await w.open("popup", 19, { sourceTabId: 15, chatVisible: true });
  assert.deepEqual(ids(), [7, 19]);
  await w.send("PIP_CLOSED");
  assert.deepEqual(ids(), [19]);
  assert.ok(w.rules.every((r) => r.condition.tabIds), "popup needs no initiator-wide rule");
  await Promise.all(w.chrome.tabs.onRemoved.emit(19));
  assert.deepEqual(w.rules, []);
  await w.open("document");
  await w.send("PIP_CLOSED");
  assert.deepEqual(w.rules, []);
  await w.open("document");
  await w.send("PATCH_SETTINGS", { patch: { enabled: false } });
  assert.deepEqual(w.rules, []);
  assert.deepEqual(w.session.pip, {});
  await w.open("document");
  assert.deepEqual(w.rules, []);
});

test("only visible receivers without working RTC need JPEG frames", async () => {
  const w = await worker();
  const connect = (name, tab) => {
    const port = makePort(name, tab);
    w.chrome.runtime.onConnect.emit(port);
    return port;
  };
  const sender = connect("ghostpip-sender", 7);
  const expect = (active, needsFrames) => {
    assert.deepEqual(sender.sent.filter((m) => m.type === "RECEIVERS").at(-1), { type: "RECEIVERS", active, needsFrames });
  };
  expect(false, false);
  const a = connect("ghostpip-receiver:7", 10);
  a.receive("RECEIVER_STATE", { visible: true, rtcReady: true });
  expect(true, false);
  const b = connect("ghostpip-receiver:7", 11);
  b.receive("RECEIVER_STATE", { visible: true, rtcReady: false });
  expect(true, true);
  b.receive("RECEIVER_STATE", { visible: false, rtcReady: false });
  expect(true, false);
  a.receive("RECEIVER_STATE", { visible: true, rtcReady: false });
  expect(true, true);
  const replacement = connect("ghostpip-receiver:7", 10);
  replacement.receive("RECEIVER_STATE", { visible: true, rtcReady: true });
  expect(true, false);
  a.onDisconnect.emit();
  expect(true, false);
  replacement.onDisconnect.emit();
  expect(false, false);
  b.onDisconnect.emit();
});
