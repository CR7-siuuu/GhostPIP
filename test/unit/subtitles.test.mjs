import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";

const box = {
  document: { querySelectorAll: () => [] },
  MutationObserver: class { disconnect() {} },
  setInterval() {}, clearInterval() {}, setTimeout, clearTimeout,
};
vm.runInNewContext(fs.readFileSync(new URL("../../extension/content/subtitles.js", import.meta.url), "utf8"), box);
const { observe } = box.GhostPiPSubtitles;
function video(text) {
  const track = Object.assign(new EventTarget(), { kind: "captions", activeCues: [{ text }], mode: "showing" });
  return { track, textTracks: Object.assign(new EventTarget(), { 0: track, length: 1 }) };
}

test("caption suppression follows overlay availability, restores old videos and drops listeners", () => {
  let suppress = false;
  const first = video("one");
  const second = video("two");
  let current = first;
  const emitted = [];
  const observer = observe(() => current, (text) => emitted.push(text), {
    shouldSuppressNativeTracks: () => suppress,
  });
  assert.equal(first.track.mode, "showing");
  assert.equal(getEventListeners(first.track, "cuechange").length, 1);
  suppress = true;
  observer.refresh();
  assert.equal(first.track.mode, "hidden");
  suppress = false;
  observer.refresh();
  assert.equal(first.track.mode, "showing");
  suppress = true;
  observer.refresh();
  current = second;
  observer.refresh();
  assert.deepEqual(emitted, ["one", "two"]);
  assert.equal(first.track.mode, "showing");
  assert.equal(second.track.mode, "hidden");
  assert.equal(getEventListeners(first.track, "cuechange").length, 0);
  for (const type of ["change", "addtrack", "removetrack"]) {
    assert.equal(getEventListeners(first.textTracks, type).length, 0);
  }
  current = null;
  observer.refresh();
  assert.equal(second.track.mode, "showing");
  assert.equal(getEventListeners(second.track, "cuechange").length, 0);
  observer.stop();
});

test("removed tracks are restored immediately and cleanup respects the site's own disabled mode", () => {
  const v = video("temporary");
  const observer = observe(v, null, { shouldSuppressNativeTracks: true });
  assert.equal(v.track.mode, "hidden");
  v.textTracks.length = 0;
  v.textTracks.dispatchEvent(Object.assign(new Event("removetrack"), { track: v.track }));
  assert.equal(v.track.mode, "showing");
  assert.equal(getEventListeners(v.track, "cuechange").length, 0);
  v.textTracks.length = 1;
  observer.refresh();
  v.track.mode = "disabled";
  observer.stop();
  observer.stop();
  assert.equal(v.track.mode, "disabled");
  const readOnly = video("source");
  observe(readOnly, null, { shouldSuppressNativeTracks: false }).stop();
  assert.equal(readOnly.track.mode, "showing");
});
