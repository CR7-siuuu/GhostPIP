import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const read = (file) => fs.readFileSync(new URL("../../" + file, import.meta.url), "utf8");
const batch = read("engine/installer/install.bat");

test("the unpacked extension public key pins the installer's Dev ID", () => {
  const { key } = JSON.parse(read("extension/manifest.json"));
  const hash = createHash("sha256").update(Buffer.from(key, "base64")).digest();
  const alphabet = "abcdefghijklmnop";
  const id = [...hash.subarray(0, 16)].map((b) => alphabet[b >> 4] + alphabet[b & 15]).join("");
  const ps = read("engine/installer/install.ps1");
  assert.equal(ps.match(/^\$DevExtensionId\s*=\s*"([a-p]{32})"/m)?.[1], id);
  assert.match(ps, /if \(\$Dev\) \{ \$StoreExtensionIds \+ \$DevExtensionId \} else \{ \$StoreExtensionIds \}/);
});

test("the standalone installer forwards arguments and checks PowerShell's exit code before success", () => {
  assert.match(batch, /-File "%~dp0install\.ps1" %\*\r?\nset "EXIT_CODE=%ERRORLEVEL%"/i);
  assert.match(batch, /if not "%EXIT_CODE%"=="0" \([\s\S]*exit \/b %EXIT_CODE%[\s\S]*\)\s*echo .*완료되었습니다/i);
});

test("install.bat propagates failure and prints success only on exit 0", { skip: process.platform !== "win32" }, (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "ghostpip-installer-"));
  t.after(() => {
    for (const name of ["install.bat", "install.ps1"]) fs.rmSync(path.join(cwd, name), { force: true });
    fs.rmdirSync(cwd);
  });
  fs.writeFileSync(path.join(cwd, "install.bat"), batch);
  // Use a stub so the test cannot install a host, terminate a process or change the registry.
  fs.writeFileSync(path.join(cwd, "install.ps1"), "param([switch]$Dev)\nif ($Dev) { exit 37 }\nexit 0\n");
  for (const [args, status] of [[[], 0], [["-Dev"], 37]]) {
    const run = spawnSync("cmd.exe", ["/d", "/c", "install.bat", ...args], {
      cwd, input: "\r\n", encoding: "utf8", windowsHide: true, timeout: 10000,
    });
    assert.equal(run.status, status, run.stderr || run.stdout);
    assert.equal(run.stdout.includes("엔진 등록이 완료되었습니다."), status === 0, run.stdout);
    assert.equal(run.stdout.includes("엔진 등록에 실패했습니다."), status !== 0, run.stdout);
  }
});
