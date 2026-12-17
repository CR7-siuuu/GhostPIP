import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const box = { performance, setTimeout, clearTimeout, URL, URLSearchParams };
for (const file of ["settings", "protocol", "pip-controls"]) {
  vm.runInNewContext(fs.readFileSync(new URL("../../extension/shared/" + file + ".js", import.meta.url), "utf8"), box);
}
const Controls = box.GhostPiPControls;

class Element extends EventTarget {
  attrs = new Map();
  style = {};
  dataset = {};
  children = [];
  append(...items) { this.children.push(...items); }
  getAttribute(name) { return this.attrs.get(name); }
  setAttribute(name, value) { this.attrs.set(name, value); }
  removeAttribute(name) { this.attrs.delete(name); }
  hasAttribute(name) { return this.attrs.has(name); }
  toggleAttribute(name, value) {
    if (value) this.setAttribute(name, "");
    else this.removeAttribute(name);
  }
  getBoundingClientRect() { return { width: 100, left: 0 }; }
}

function pip() {
  const win = new EventTarget();
  const elements = [];
  const create = () => {
    const el = new Element();
    elements.push(el);
    return el;
  };
  const doc = win.document = Object.assign(new EventTarget(), {
    documentElement: create(), body: create(), createElement: create, createElementNS: create, createTextNode: String,
  });
  const calls = [];
  let transparent = false;
  const isClickThrough = () => transparent;
  const controls = Controls.create(doc, {
    isClickThrough,
    onPrevItem: () => calls.push("prev"),
    onNextItem: () => calls.push("next"),
    onToggleAutoAdvance: () => calls.push("auto"),
    onSeekTo: () => calls.push("seek"),
    onSetVolume: () => calls.push("volume"),
  });
  const hover = Controls.bindHover(win, controls, { isClickThrough });
  const state = { paused: true, canSeek: true, duration: 10, currentTime: 3, seekStart: 0, seekEnd: 10 };
  controls.update(state);
  return {
    win, doc, hover, controls, calls, state,
    clickThrough(value) { transparent = value; hover.setClickThrough(value); },
    action: (name) => elements.find((el) => el.dataset.action === name),
    has: (name) => doc.body.hasAttribute("data-" + name),
    pointer: (type) => doc.documentElement.dispatchEvent(new Event(type)),
  };
}

test("engine hover is authoritative through stale pointer events, holds and reconnects", () => {
  const { hover, pointer, has } = pip();
  pointer("pointermove");
  hover.setHoldHovered(true);
  assert.ok(has("hovered"));
  hover.setEngineConnected(true);
  assert.ok(has("engine-connected"));
  assert.equal(has("hovered"), false);
  hover.setEngineHovered(true);
  pointer("mouseleave");
  hover.setHoldHovered(false);
  assert.ok(has("hovered"));
  hover.setEngineHovered(false);
  pointer("pointerenter");
  pointer("pointermove");
  hover.setHoldHovered(true);
  assert.equal(has("hovered"), false);
  hover.setEngineConnected(false);
  assert.equal(has("engine-connected"), false);
  assert.equal(has("hovered"), false);
  pointer("pointerenter");
  assert.ok(has("hovered"));
  pointer("pointerleave");
  assert.equal(has("hovered"), false);
});

test("DOM pointer and hold are independent, and inactive windows discard local input", () => {
  const { hover, pointer, has, clickThrough, win, doc } = pip();
  pointer("pointerenter");
  hover.setHoldHovered(true);
  pointer("mouseleave");
  assert.ok(has("hovered"));
  hover.setHoldHovered(false);
  assert.equal(has("hovered"), false);
  pointer("pointermove");
  clickThrough(true);
  pointer("pointermove");
  assert.equal(has("hovered"), false);
  hover.setHoldHovered(true);
  assert.ok(has("hovered"));
  win.dispatchEvent(new Event("blur"));
  clickThrough(false);
  assert.equal(has("hovered"), false);
  pointer("pointermove");
  hover.setHoldHovered(true);
  doc.hidden = true;
  doc.dispatchEvent(new Event("visibilitychange"));
  assert.equal(has("hovered"), false);
});

test("lost capture, blur, transparent hover-off and switching modes cancel incomplete drags", () => {
  const { hover, controls, action, has, clickThrough, calls, win } = pip();
  const drag = (name) => {
    const el = action(name);
    el.dispatchEvent(Object.assign(new Event("pointerdown"), { button: 0, clientX: 50, pointerId: 1 }));
    assert.ok(controls.isInteracting());
    assert.ok(has("controls-open"));
    return el;
  };
  for (const name of ["seekBar", "volumeBar"]) {
    controls.flashIntro();
    const el = drag(name);
    el.dispatchEvent(new Event("lostpointercapture"));
    assert.equal(controls.isInteracting(), false);
    assert.equal(has("controls-open"), false);
    assert.equal(el.hasAttribute("data-scrubbing"), false);
    assert.equal(el.children.at(-1).hasAttribute("data-show"), false);
    el.dispatchEvent(new Event("pointerup"));
  }
  drag("seekBar");
  win.dispatchEvent(new Event("blur"));
  assert.equal(has("controls-open"), false);
  drag("volumeBar");
  clickThrough(true);
  assert.equal(has("controls-open"), false);
  hover.setEngineConnected(true);
  hover.setEngineHovered(true);
  drag("seekBar");
  hover.setEngineHovered(false);
  assert.equal(has("controls-open"), false);
  assert.deepEqual(calls, []);
});

test("feed actions are adjacent to play, arrow navigation is feed-only, and episode mode hides auto and previous", () => {
  const { controls, action, calls, state } = pip();
  const key = (code, extra) => controls.handleKeydown({ code, preventDefault() { calls.push("prevent"); }, ...extra });
  assert.ok(action("prevItem").hidden && action("nextItem").hidden && action("toggleAutoAdvance").hidden);
  assert.equal(key("ArrowUp"), false);
  controls.update({ ...state, nav: { mode: "feed", canPrev: true, canNext: true, autoAdvance: true } });
  const row = controls.el.children[1];
  assert.deepEqual(row.children.slice(0, 4).map((el) => el.dataset.action), ["prevItem", "playPause", "nextItem", "toggleAutoAdvance"]);
  assert.ok(action("toggleAutoAdvance").hasAttribute("data-active"));
  for (const name of ["prevItem", "nextItem", "toggleAutoAdvance"]) {
    assert.equal(action(name).hidden, false);
    action(name).dispatchEvent(new Event("click"));
  }
  assert.ok(key("ArrowUp"));
  assert.ok(key("ArrowDown"));
  assert.equal(key("ArrowDown", { altKey: true }), false);
  assert.deepEqual(calls, ["prev", "next", "auto", "prevent", "prev", "prevent", "next"]);
  controls.update({ ...state, nav: { mode: "episode", canNext: true } });
  assert.ok(action("prevItem").hidden && action("toggleAutoAdvance").hidden);
  assert.equal(action("nextItem").hidden, false);
  assert.equal(action("nextItem").title, "mediaNextEpisode");
  assert.equal(key("ArrowDown"), false);
  controls.update({ ...state, nav: { mode: "episode", canNext: false } });
  assert.equal(action("nextItem").hidden, true);
});
