import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const ROOT = path.resolve(import.meta.dirname, "..");
const DIST = path.join(ROOT, "dist");
const PUBLISH_DIR = path.join(ROOT, "engine/bin/Release/net10.0-windows/win-x64/publish");
const STAGE_DIR = path.join(ROOT, "engine/bin/Release/net10.0-windows/win-x64/stage");
const EXE_NAME = "GhostPiP.Engine.exe";
const INSTALLER_FILES = ["install.ps1", "install.bat", "uninstall.ps1", "uninstall.bat"];
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

execFileSync(process.execPath, [path.join(ROOT, "scripts/check-locales.mjs")], { stdio: "inherit" });

function readWithRetry(file, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      return fs.readFileSync(file);
    } catch (err) {
      if (Date.now() >= deadline) {
        throw new Error(
          `파일을 읽을 수 없습니다 (${err.code ?? err.message}): ${file}\n` +
          "파일 경로와 읽기 권한, 보안 프로그램의 경고를 확인하세요. 경고가 계속되면 보안 업체에 분석을 요청하세요.",
          { cause: err },
        );
      }
      sleep(150);
    }
  }
}

function findSigntool() {
  const kits = "C:/Program Files (x86)/Windows Kits/10/bin";
  if (!fs.existsSync(kits)) return null;
  const versions = fs.readdirSync(kits).filter((d) => /^\d+\./.test(d)).sort().reverse();
  for (const v of versions) {
    const p = path.join(kits, v, "x64", "signtool.exe");
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function signIfConfigured(file) {
  const thumb = process.env.GHOSTPIP_SIGN_THUMBPRINT;
  const pfx = process.env.GHOSTPIP_SIGN_PFX;
  if (!thumb && !pfx) {
    console.log("  (코드 서명 생략: GHOSTPIP_SIGN_THUMBPRINT 또는 GHOSTPIP_SIGN_PFX 미설정)");
    return false;
  }
  const signtool = findSigntool();
  if (!signtool) throw new Error("signtool.exe를 찾지 못했습니다. Windows SDK를 설치하세요.");
  const ts = process.env.GHOSTPIP_SIGN_TIMESTAMP_URL || "http://timestamp.digicert.com";
  const certArgs = thumb
    ? ["/sha1", thumb]
    : ["/f", pfx, ...(process.env.GHOSTPIP_SIGN_PFX_PASSWORD ? ["/p", process.env.GHOSTPIP_SIGN_PFX_PASSWORD] : [])];
  execFileSync(signtool, ["sign", "/fd", "sha256", "/tr", ts, "/td", "sha256", ...certArgs, file], { stdio: "inherit" });
  execFileSync(signtool, ["verify", "/pa", file], { stdio: "inherit" });
  return true;
}

function walk(dir, base = dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    const rel = path.relative(base, full).split(path.sep).join("/");
    // Chrome rejects packages with top-level "_" entries other than _locales (e.g. the
    // _metadata folder Chrome writes into unpacked extensions).
    if (ent.name.startsWith("_") && ent.name !== "_locales") continue;
    if (ent.isDirectory()) walk(full, base, out);
    else if (ent.isFile()) out.push({ rel, data: readWithRetry(full) });
  }
  return out;
}

function writeZip(zipPath, entries) {
  const local = [];
  const central = [];
  let offset = 0;
  for (const { rel, data: raw } of entries) {
    const name = Buffer.from(rel, "utf8");
    const deflated = zlib.deflateRawSync(raw, { level: 9 });
    const useDeflate = deflated.length < raw.length;
    const data = useDeflate ? deflated : raw;
    const method = useDeflate ? 8 : 0;
    const crc = zlib.crc32(raw) >>> 0;

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0x0800, 6);
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt16LE(0, 10);
    lfh.writeUInt16LE(0x21, 12);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(data.length, 18);
    lfh.writeUInt32LE(raw.length, 22);
    lfh.writeUInt16LE(name.length, 26);
    lfh.writeUInt16LE(0, 28);
    local.push(lfh, name, data);

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(0x0800, 8);
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt16LE(0, 12);
    cdh.writeUInt16LE(0x21, 14);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(data.length, 20);
    cdh.writeUInt32LE(raw.length, 24);
    cdh.writeUInt16LE(name.length, 28);
    cdh.writeUInt32LE(offset, 42);
    central.push(cdh, name);
    offset += 30 + name.length + data.length;
  }
  const cd = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  fs.writeFileSync(zipPath, Buffer.concat([...local, cd, eocd]));
}

const prefixed = (prefix, entries) => entries.map((e) => ({ rel: `${prefix}/${e.rel}`, data: e.data }));

// Validate the exact inputs to the unpacked package before replacing any previous builds.
const extFiles = walk(path.join(ROOT, "extension"));
const manifest = JSON.parse(extFiles.find((f) => f.rel === "manifest.json").data.toString("utf8"));
const installers = INSTALLER_FILES.map((rel) => ({ rel, data: readWithRetry(path.join(ROOT, "engine/installer", rel)) }));
const installPs1 = installers.find((f) => f.rel === "install.ps1").data.toString("utf8");
const devId = installPs1.match(/^\s*\$DevExtensionId\s*=\s*["']([a-p]{32})["']/m)?.[1];
if (!manifest.key) throw new Error("Missing extension/manifest.json key");
const unpackedId = createHash("sha256").update(Buffer.from(manifest.key, "base64")).digest("hex")
  .slice(0, 32).replace(/./g, (digit) => String.fromCharCode(97 + parseInt(digit, 16)));
if (unpackedId !== devId) {
  throw new Error(`manifest.json key ID ${unpackedId} does not match install.ps1 $DevExtensionId (${devId})`);
}
const fullInstallers = installers.map((file) => {
  if (file.rel !== "install.bat") return file;
  const bat = file.data.toString("utf8");
  const full = bat.replace('"%~dp0install.ps1" %*', '"%~dp0install.ps1" -Dev %*');
  if (full === bat) throw new Error("Failed to add -Dev to the full package installer");
  return { ...file, data: Buffer.from(full) };
});

fs.mkdirSync(DIST, { recursive: true });

console.log("[1/4] GhostPiP.Engine.exe 빌드 (Release win-x64 Native AOT)...");
const isEngineRunning = () => {
  try {
    const out = execFileSync("tasklist", ["/FI", `IMAGENAME eq ${EXE_NAME}`, "/NH"], { encoding: "utf8" });
    return out.toLowerCase().includes(EXE_NAME.toLowerCase());
  } catch {
    return false;
  }
};
const killEngine = () => {
  if (!isEngineRunning()) return;
  try {
    execFileSync("taskkill", ["/IM", EXE_NAME], { stdio: "ignore" });
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      if (!isEngineRunning()) return;
      sleep(100);
    }
  } catch {}
  try {
    execFileSync("taskkill", ["/F", "/IM", EXE_NAME], { stdio: "ignore" });
    sleep(300);
  } catch {}
};
fs.mkdirSync(path.join(ROOT, "engine/bin/Release/net10.0-windows/win-x64/native"), { recursive: true });
const NO_BUILD = process.argv.includes("--no-build");
let exe;
if (NO_BUILD) {
  console.log("  --no-build: 기존 빌드를 패키징합니다.");
  const existingExe = path.join(PUBLISH_DIR, EXE_NAME);
  readWithRetry(existingExe);
  execFileSync(existingExe, ["--self-test"], { cwd: ROOT, stdio: "inherit" });
  exe = readWithRetry(existingExe);
} else {
  // Build into a staging dir: the registered host path (PUBLISH_DIR) can be re-locked at any moment
  // because a running browser respawns the engine on demand.
  execFileSync(
    "dotnet",
    ["publish", path.join(ROOT, "engine/GhostPiP.Engine.csproj"), "-c", "Release", "-r", "win-x64", "-o", STAGE_DIR, "--nologo"],
    { stdio: "inherit" },
  );
  const stagedExe = path.join(STAGE_DIR, EXE_NAME);

  console.log("[2/4] 코드 서명 및 자체 테스트...");
  readWithRetry(stagedExe);
  signIfConfigured(stagedExe);
  execFileSync(stagedExe, ["--self-test"], { cwd: ROOT, stdio: "inherit" });
  exe = readWithRetry(stagedExe);

  const exePath = path.join(PUBLISH_DIR, EXE_NAME);
  fs.mkdirSync(PUBLISH_DIR, { recursive: true });
  for (let attempt = 0; ; attempt++) {
    killEngine();
    try {
      fs.writeFileSync(exePath, exe);
      break;
    } catch (err) {
      if (attempt >= 5) throw err;
    }
  }
}

console.log("[3/4] 패키지 구성...");
const { key: _key, ...storeManifest } = manifest;
const storeExtFiles = extFiles.map((f) =>
  f.rel === "manifest.json" ? { rel: f.rel, data: Buffer.from(JSON.stringify(storeManifest, null, 2) + "\n") } : f,
);
const engineExe = { rel: EXE_NAME, data: exe };
const readme = Buffer.from(
  [
    "GhostPiP " + manifest.version,
    "",
    "[1] 크롬 확장 프로그램",
    "  1. chrome://extensions 를 열고 오른쪽 위 '개발자 모드'를 켭니다.",
    "  2. '압축해제된 확장 프로그램을 로드합니다'를 눌러 이 폴더의 extension 폴더를 고릅니다.",
    "",
    "[2] GhostPiP Engine (게임·다른 프로그램 위 투명/클릭 통과/자동 회피)",
    "  1. engine 폴더의 install.bat 을 더블클릭합니다.",
    "     엔진은 %LOCALAPPDATA%\\Programs\\GhostPiP 에 복사되므로 설치 후 압축을 푼 engine 폴더만 지워도 됩니다.",
    "     확장 프로그램을 계속 사용하려면 extension 폴더를 원래 위치에 유지하세요.",
    "  2. 제거: %LOCALAPPDATA%\\Programs\\GhostPiP\\uninstall.bat 실행",
    "",
    "[백신 경고가 뜰 때]",
    "  엔진은 다른 창 위에 투명 오버레이를 표시하고 마우스 입력을 전달합니다.",
    "  로컬에서 오프라인으로 동작하며 네트워크에 접속하거나 파일을 수집하지 않습니다.",
    "  코드 서명이 없는 버전에서는 일부 보안 프로그램이 경고를 표시할 수 있습니다.",
    "  1. 공식 GitHub 릴리스(https://github.com/CR7-siuuu/GhostPIP/releases)에서 받은 파일인지 확인하세요.",
    "     engine 폴더에서 PowerShell로 Get-FileHash .\\GhostPiP.Engine.exe -Algorithm SHA256 을 실행하세요.",
    "     같은 릴리스의 SHA256SUMS.txt에서 GhostPiP.Engine.exe 항목과 비교하세요. 확인할 수 없거나 값이 다르면 설치하지 마세요.",
    "  2. 경고가 계속되면 보안 업체에 분석을 요청하거나 엔진 없이 브라우저 기본 PiP를 사용하세요.",
    "  3. 해시가 일치하고 보안 프로그램이 파일을 허용한 경우에만 install.bat 을 다시 실행하세요.",
    "",
  ].join("\r\n"),
  "utf8",
);

console.log("[4/4] zip 생성...");
const outputs = {
  "GhostPiP-Extension-store.zip": storeExtFiles,
  "GhostPiP-Engine-win-x64.zip": [engineExe, ...installers],
  "GhostPiP-Full-Package.zip": [
    ...prefixed("extension", extFiles),
    ...prefixed("engine", [engineExe, ...fullInstallers]),
    { rel: "README.txt", data: readme },
  ],
};
const sumsPath = path.join(DIST, "SHA256SUMS.txt");
const checksum = (name, data) => `${createHash("sha256").update(data).digest("hex")}  ${name}`;
const sums = [];
// Invalidate the old list only when we're ready to replace the archives.
fs.rmSync(sumsPath, { force: true });
for (const [name, entries] of Object.entries(outputs)) {
  const zip = path.join(DIST, name);
  writeZip(zip, entries);
  const data = readWithRetry(zip);
  sums.push(checksum(name, data));
  console.log(`  - ${name} (${(data.length / 1024).toFixed(1)} KB)`);
}
// Both Windows packages contain the same post-signing executable.
sums.push(checksum(EXE_NAME, exe));
fs.writeFileSync(sumsPath, sums.join("\n") + "\n", "utf8");
console.log(`SHA-256 (dist/SHA256SUMS.txt)\n${sums.join("\n")}`);
