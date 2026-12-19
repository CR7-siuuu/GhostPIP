import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const root = new URL("../../", import.meta.url);
const code = readFileSync(new URL("extension/content/dodge.js", root), "utf8");
const vectors = JSON.parse(readFileSync(new URL("shared/dodge-vectors.json", root), "utf8"));

const sandbox = {};
vm.runInNewContext(readFileSync(new URL("extension/shared/settings.js", root), "utf8"), sandbox);
vm.runInNewContext(code, sandbox);
const D = sandbox.GhostPiPDodge;

// Objects built inside the vm realm carry a foreign Object.prototype, which deepStrictEqual rejects.
const plain = (v) => JSON.parse(JSON.stringify(v));

const AREA = { l: 0, t: 0, r: 1920, b: 1080 };
const SIZE = { w: 480, h: 270 };
const CFG = {
  enabled: true, axis: "free", allowed: ["TL", "TR", "BL", "BR"], home: "BR", autoReturn: false,
  returnDelayMs: 2500, marginPx: 20, edgeInsetPx: 16, hoverDelayMs: 100, cooldownMs: 300,
  style: "move", ignoreScreenEdgePx: 0,
};

for (const c of vectors.cases) {
  test(`vector: ${c.name}`, () => {
    if (c.fn !== "step") {
      assert.deepEqual(plain(D[c.fn](...c.args)), c.expect);
      return;
    }
    const { corner, ...overrides } = c.start;
    let state = { ...D.initialState(corner), ...overrides };
    c.steps.forEach(({ input, expect }, i) => {
      const r = D.step(state, input, c.cfg);
      assert.deepEqual(plain(r.action), expect.action, `step ${i} action`);
      assert.equal(r.state.corner, expect.corner, `step ${i} corner`);
      if ("faded" in expect) assert.equal(r.state.faded, expect.faded, `step ${i} faded`);
      state = r.state;
    });
  });
}

test("vectors exercise every exported function", () => {
  const fns = new Set(vectors.cases.map((c) => c.fn));
  for (const fn of ["step", "isValidDodge", "cornerRect", "nearestCorner"]) assert.ok(fns.has(fn), fn);
});

const HUD = {
  now: 1000, cursor: { x: 900, y: 540 }, size: { w: 200, h: 100 }, area: { l: 0, t: 0, r: 1000, b: 600 },
};
const HUD_CFG = { ...CFG, edgeInsetPx: 10, marginPx: 0, hoverDelayMs: 0 };
const [TL, TR, BL, BR] = [
  { l: 0, t: 0, r: 220, b: 120 }, { l: 780, t: 0, r: 1000, b: 120 },
  { l: 0, t: 480, r: 220, b: 600 }, { l: 780, t: 480, r: 1000, b: 600 },
];
const dodgeHud = (input, cfg = {}, state = D.initialState("BR")) =>
  D.step(state, { ...HUD, ...input }, { ...HUD_CFG, ...cfg });

test("a clear corner comes before a farther offset slot, including around another PiP", () => {
  for (const input of [{ safeZones: [TL] }, { obstacles: [TL] }]) {
    assert.deepEqual(plain(dodgeHud(input).action), { type: "move", corner: "BL" });
  }
  assert.deepEqual(plain(dodgeHud({ safeZones: [TL], obstacles: [BL] }).action), { type: "move", corner: "TR" });
});

test("blocked corners slide to the farthest clear offset along an allowed axis", () => {
  const input = { safeZones: [TL, TR, BL, BR] };
  assert.deepEqual(plain(dodgeHud(input).action), {
    type: "move", corner: "TL", targetRect: { l: 10, t: 120, r: 210, b: 220 },
  });
  const result = dodgeHud(input, { axis: "horizontal", allowed: ["BL", "BR"] });
  assert.deepEqual(plain(result.action), {
    type: "move", corner: "BL", targetRect: { l: 220, t: 490, r: 420, b: 590 },
  });
  const back = dodgeHud({ now: 1500, rect: result.action.targetRect, cursor: { x: 500, y: 300 } },
    { autoReturn: true, home: "BL", returnDelayMs: 0 }, result.state);
  assert.deepEqual(plain(back.action), { type: "move", corner: "BL" });
});

test("no safe slot fades only on hover, never parks beyond the inset or on the cursor", () => {
  assert.deepEqual(plain(dodgeHud({ safeZones: [HUD.area] }).action), { type: "fade", on: true });
  assert.equal(dodgeHud({ cursor: null, safeZones: [HUD.area] }).action.type, "stay");
  assert.equal(dodgeHud({ obstacles: [{ ...HUD.area, r: 785 }] }, { axis: "horizontal" }).action.type, "fade");
  assert.equal(dodgeHud({ safeZones: [TL] }, { style: "fade" }).action.type, "fade");
});

test("proactively evacuate a protected area with a distant or invisible cursor, respecting manual placement", () => {
  const input = { safeZones: [BR], cursor: { x: 650, y: 390 } };
  assert.equal(dodgeHud(input, { hoverDelayMs: 4000 }).action.corner, "TL");
  assert.equal(dodgeHud({ ...input, cursor: null }).action.corner, "TL");
  assert.equal(dodgeHud({ ...input, customPos: true }).action.type, "stay");
  assert.equal(dodgeHud(input, { enabled: false }).action.type, "stay");
  assert.equal(dodgeHud(input, { style: "fade" }).action.type, "stay");
  assert.equal(dodgeHud(input, {}, { ...D.initialState("BR"), lastMoveAt: 900 }).action.type, "stay");
});

test("auto-return waits for both protected regions and other windows to vacate home", () => {
  const state = { ...D.initialState("TL"), outsideHomeSince: 0 };
  const cfg = { autoReturn: true, returnDelayMs: 50 };
  for (const blocked of [{ safeZones: [BR] }, { obstacles: [BR] }]) {
    const input = { cursor: { x: 400, y: 300 } };
    const r = dodgeHud({ ...input, ...blocked }, cfg, state);
    assert.equal(r.action.type, "stay");
    assert.equal(r.state.outsideHomeSince, null);
    const clear = dodgeHud(input, cfg, r.state);
    assert.equal(clear.action.type, "stay");
    assert.equal(dodgeHud({ ...input, now: 1050 }, cfg, clear.state).action.corner, "BR");
  }
});

test("api is frozen and CORNERS is in contract order", () => {
  assert.ok(Object.isFrozen(D));
  assert.deepEqual(plain(D.CORNERS), ["TL", "TR", "BL", "BR"]);
});

test("initialState matches the contract", () => {
  const s = D.initialState("TR");
  assert.equal(s.lastMoveAt, -Infinity);
  assert.deepEqual(plain({ ...s, lastMoveAt: 0 }), { corner: "TR", hoverSince: null, lastMoveAt: 0, outsideHomeSince: null, faded: false });
});

test("step never mutates its inputs and returns a fresh state", () => {
  const state = { ...D.initialState("BR"), hoverSince: 0 };
  const input = { now: 1000, cursor: { x: 1600, y: 900 }, size: SIZE, area: AREA };
  const cfg = { ...CFG, autoReturn: true };
  const before = structuredClone({ state, input, cfg });
  const r = D.step(state, input, cfg);
  assert.equal(r.action.type, "move");
  assert.notEqual(r.state, state);
  assert.deepEqual({ state, input, cfg }, before);
});

test("every move lands on an allowed, axis-reachable corner whose rect does not cover the cursor", () => {
  const AXES = ["free", "vertical", "horizontal"];
  const reachable = { free: () => true, vertical: (a, b) => a[1] === b[1], horizontal: (a, b) => a[0] === b[0] };
  const allowedSets = [];
  for (let mask = 1; mask < 16; mask++) allowedSets.push(D.CORNERS.filter((_, i) => mask & (1 << i)));
  const covers = (corner, p) => {
    const r = D.cornerRect(corner, SIZE, AREA, CFG.edgeInsetPx);
    const m = CFG.marginPx;
    return p.x >= r.l - m && p.x < r.r + m && p.y >= r.t - m && p.y < r.b + m;
  };
  let moves = 0;
  for (const axis of AXES) {
    for (const allowed of allowedSets) {
      for (const corner of allowed) {
        for (let x = -10; x <= 1930; x += 60) {
          for (let y = -10; y <= 1090; y += 40) {
            const cursor = { x, y };
            const state = { ...D.initialState(corner), hoverSince: 0 };
            const cfg = { ...CFG, axis, allowed, home: corner, hoverDelayMs: 0 };
            const { action } = D.step(state, { now: 1000, cursor, size: SIZE, area: AREA }, cfg);
            if (action.type !== "move") continue;
            moves++;
            const at = `${axis} ${allowed} ${corner} (${x},${y})`;
            assert.ok(covers(corner, cursor), `moved without hover: ${at}`);
            assert.ok(allowed.includes(action.corner), `not allowed: ${at}`);
            assert.ok(reachable[axis](corner, action.corner), `axis violated: ${at}`);
            assert.ok(!covers(action.corner, cursor), `target covers cursor: ${at}`);
          }
        }
      }
    }
  }
  assert.ok(moves > 1000, `only ${moves} moves sampled`);
});

test("cornerRect and nearestCorner round-trip for every corner", () => {
  for (const c of D.CORNERS) assert.equal(D.nearestCorner(D.cornerRect(c, SIZE, AREA, 16), AREA), c);
});
