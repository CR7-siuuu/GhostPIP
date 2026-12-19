import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const read = (rel) => fs.readFileSync(new URL(`../../extension/${rel}`, import.meta.url), "utf8");
const manifest = JSON.parse(read("manifest.json"));
const cfg = JSON.parse(read("config/selectors.json"));
const box = { URL, URLSearchParams };
vm.runInNewContext(read("shared/protocol.js"), box);
const P = box.GhostPiPProtocol;

const supportedHosts = [...new Set(Object.values(cfg.sites).flatMap((s) => s.hosts))].sort();
const BROAD = /^(<all_urls>|\*:\/\/\*\/\*|https?:\/\/\*\/\*|https?:\/\/\*\.\*\/\*)$/;

function patternMatches(pattern, href) {
  const m = /^(https?):\/\/(\*\.)?([^/]+)\/\*$/.exec(pattern);
  assert.ok(m, `unexpected host pattern ${pattern}`);
  const u = new URL(href);
  if (u.protocol !== `${m[1]}:`) return false;
  return m[2] ? u.hostname === m[3] || u.hostname.endsWith(`.${m[3]}`) : u.hostname === m[3];
}

test("the manifest localizes store metadata and keeps a compact short name", () => {
  assert.equal(manifest.name, "__MSG_extName__");
  assert.equal(manifest.description, "__MSG_extDescription__");
  assert.equal(manifest.short_name, "GhostPiP");
  assert.ok([...manifest.short_name].length <= 12);
});

test("required host permissions are exactly the supported sites", () => {
  assert.deepEqual([...manifest.host_permissions].sort(), supportedHosts);
  for (const p of [...manifest.host_permissions, ...manifest.permissions]) assert.doesNotMatch(p, BROAD, p);
});

test("all-sites access is optional and matches the runtime registration", () => {
  assert.deepEqual([...manifest.optional_host_permissions].sort(), [...P.ALL_SITES_ORIGINS].sort());
});

test("the static content script covers exactly the supported sites with the shared file list", () => {
  const [main] = manifest.content_scripts;
  assert.deepEqual([...main.matches].sort(), supportedHosts);
  assert.deepEqual(main.js, [...P.CONTENT_JS]);
  assert.equal(main.js[main.js.indexOf("content/heuristics.js") + 1], "content/navigation.js");
  for (const script of main.js) assert.ok(read(script).length, script);
  assert.deepEqual(main.css, [...P.CONTENT_CSS]);
  for (const m of main.matches) assert.doesNotMatch(m, BROAD, m);
});

test("every site's own hosts cover the URLs its pattern accepts", () => {
  const samples = {
    youtube: ["https://www.youtube.com/watch?v=a", "https://m.youtube.com/watch?v=a"],
    youtubeShorts: ["https://www.youtube.com/shorts/a", "https://m.youtube.com/shorts/a"],
    instagram: ["https://www.instagram.com/reels/a/", "https://instagram.com/p/a/"],
    tiktok: ["https://www.tiktok.com/@a/video/1", "https://m.tiktok.com/"],
    soop: ["https://play.sooplive.com/x", "https://play.sooplive.co.kr/x/1"],
    soopVod: ["https://vod.sooplive.com/player/1", "https://vod.sooplive.co.kr/player/1"],
    primevideo: ["https://www.amazon.co.jp/gp/video/detail/x", "https://www.primevideo.com/detail/x"],
    max: ["https://play.max.com/video/x", "https://hbomax.com/x"],
    disneyplus: ["https://disneyplus.com/x", "https://www.disneyplus.com/x"],
  };
  for (const [id, urls] of Object.entries(samples)) {
    const site = cfg.sites[id];
    for (const href of urls) {
      assert.match(href, new RegExp(site.match), href);
      assert.ok(site.hosts.some((h) => patternMatches(h, href)), `${id} hosts miss ${href}`);
    }
  }
});

test("chat framing is no longer a static, unscoped ruleset", () => {
  assert.equal(manifest.declarative_net_request, undefined);
  assert.ok(manifest.permissions.includes("declarativeNetRequest"));
  for (const r of P.chatFramingRules("x")) assert.ok(r.condition.initiatorDomains?.length, `rule ${r.id} lacks initiator scope`);
});

const soopLiveHosts = ["https://play.sooplive.com/*", "https://play.sooplive.co.kr/*"];

test("chat-frame loads at document start on chat paths and SOOP live hosts", () => {
  const chat = manifest.content_scripts[1];
  assert.deepEqual(chat.js, ["content/chat-frame.js"]);
  assert.deepEqual(chat.css, ["content/chat-frame.css"]);
  assert.equal(chat.all_frames, true);
  assert.equal(chat.run_at, "document_start");
  assert.deepEqual(chat.matches, [
    "https://chzzk.naver.com/live/*/chat",
    "https://www.youtube.com/live_chat*",
    "https://www.twitch.tv/popout/*/chat*",
    ...soopLiveHosts,
  ]);
});

test("the SOOP opener bridge runs in MAIN only on live hosts at document start", () => {
  assert.deepEqual(manifest.content_scripts[2], {
    matches: soopLiveHosts,
    js: ["content/soop-chat-bridge.js"],
    all_frames: true,
    run_at: "document_start",
    world: "MAIN",
  });
  assert.deepEqual(cfg.sites.soop.hosts, soopLiveHosts);
  assert.deepEqual(cfg.sites.soopVod.hosts, ["https://vod.sooplive.com/*", "https://vod.sooplive.co.kr/*"]);
});
