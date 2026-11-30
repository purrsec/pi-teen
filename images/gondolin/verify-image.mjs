// Boot the pi-teen toolkit guest image and run the smoke-test matrix.
//
// Usage: node images/gondolin/verify-image.mjs [image-tag-or-path] [--timing]
// Assumes it is run from the pi-teen repo root (resolves gondolin from node_modules).
//
// Boots with vmm=krun, rootfs mode=readonly, mounts images/gondolin/dist/scratch
// at /tmp/workspace, and runs one real command per tool plus compile smoke tests.
import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";

const require = createRequire(import.meta.url);
const { VM, createHttpHooks, RealFSProvider } = require("@earendil-works/gondolin");

const args = process.argv.slice(2);
const timingOnly = args.includes("--timing");
const image = args.find((a) => !a.startsWith("--")) ?? "pi-teen-toolkit:v1";

// Scratch workspace: compile smoke tests are copied here and run inside the VM.
const hostScratch = mkdtempSync(path.join(os.tmpdir(), "gondolin-verify-"));
const scratchInGuest = "/tmp/workspace";
mkdirSync(path.join(hostScratch, "build"), { recursive: true });

const cp = (src, dest) => {
  const { readFileSync } = require("node:fs");
  writeFileSync(path.join(hostScratch, dest), readFileSync(src));
};

const stageCommands = [
  "cp -a /opt/smoke/build/. /tmp/workspace/build/",
];

// [label, kind, command]
const checks = [
  ["bash", "version", "bash --version | head -1"],
  ["gcc", "version", "gcc --version | head -1"],
  ["g++", "compile", "g++ -O2 -Wall build/t.cpp -o build/tcpp && ./build/tcpp"],
  ["clang", "version", "clang --version | head -1"],
  ["make", "version", "make --version | head -1"],
  ["cmake", "version", "cmake --version | head -1"],
  ["binutils", "version", "objdump --version | head -1 && readelf --version | head -1 && nm --version | head -1 && strings --version | head -1 && ar --version | head -1"],
  ["gdb", "version", "gdb --version | head -1"],
  ["file", "version", "file --version | head -1"],
  ["patch+diff", "version", "patch --version | head -1 && diff --version | head -1"],
  ["gcc-compile", "compile", "cd build && gcc -O2 -Wall t.c -o t && ./t"],
  ["rustc", "version", "rustc --version"],
  ["cargo", "version", "cargo --version"],
  ["rust-compile", "compile", "cd build && rustc --edition 2021 --crate-type lib lib.rs"],
  ["go", "version", "go version"],
  ["go-compile", "compile", "cd build/go && go build ./... && ./smoke"],
  ["node", "version", "node -v && npm -v"],
  ["node-compile", "compile", "cd build && node --check x.mjs && node x.mjs"],
  ["python-z3-sympy", "compile", "python3 -c 'import z3; from sympy import *; x=z3.Int(\"x\"); s=z3.Solver(); s.add(x>3,x<5); print(z3.get_version_string(), s.check(), s.model()[x], sympify(\"1+1\"))'"],
  ["pycryptodome", "compile", "python3 -c \"from Crypto.Cipher import AES; print('AES-OK', len(AES.new(b'a'*16, AES.MODE_GCM).nonce))\""],
  ["pytest", "version", "python3 -m pytest --version"],
  ["requests", "compile", "python3 -c 'import requests; print(\"requests-OK\", requests.__version__)'"],
  ["py-solc-x", "compile", "python3 -c 'import solcx; print(\"solcx-OK\", solcx.get_installed_solc_versions())'"],
  ["solc", "version", "solc --version"],
  ["solc-0.7.3", "version", "solc-0.7.3 --version"],
  ["solc-compile", "compile", "cd build && solc --bin-runtime t.sol | head -2"],
  ["forge", "version", "forge --version | head -1"],
  ["cast", "version", "cast --version | head -1"],
  ["anvil", "version", "anvil --version | head -1"],
  ["foundry-compile", "compile", "cd build/foundry && forge test --offline 2>&1 | tail -4"],
  ["lean", "version", "lean --version"],
  ["lake", "version", "lake --version"],
  ["elan", "version", "elan show 2>&1 | head -5"],
  ["lean-compile", "compile", "cd build && lean t.lean"],
  ["jq", "version", "jq --version"],
  ["rg", "version", "rg --version | head -1"],
  ["sqlite3", "version", "sqlite3 --version"],
  ["git", "version", "git --version"],
  ["curl", "version", "curl --version | head -1"],
  ["tar/gzip/xz", "version", "tar --version | head -1 && gzip --version | head -1 && xz --version | head -1"],
  ["openssl", "version", "openssl version"],
  ["readonly-check", "verify", "touch /etc/readonly-probe 2>/dev/null && echo ROOTFS-WRITABLE || echo ROOTFS-READONLY"],
];

const envProbe = [
  "echo HOME=$HOME TMPDIR=$TMPDIR CARGO_HOME=$CARGO_HOME GOPATH=$GOPATH GOCACHE=$GOCACHE ELAN_HOME=$ELAN_HOME",
];

function fmtMs(ms) {
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${Math.round(ms)}ms`;
}

const vm0 = performance.now();
const vm = await VM.create({
  sandbox: { vmm: "krun", ...(image ? { imagePath: image } : {}) },
  rootfs: { mode: "readonly" },
  memory: "2G",
  cpus: 2,
  httpHooks: createHttpHooks({ allowedHosts: [], blockInternalRanges: true }).httpHooks,
  vfs: { mounts: { [scratchInGuest]: new RealFSProvider(hostScratch) } },
});
const bootMs = performance.now() - vm0;
console.log(`image:            ${image}`);
console.log(`boot (create):    ${fmtMs(bootMs)}`);

const run = async (cmd) => {
  const t = performance.now();
  const r = await vm.exec(["/bin/sh", "-c", cmd], { cwd: scratchInGuest });
  return { r, ms: performance.now() - t };
};

await run(stageCommands.join(" && "));
const env = await run(envProbe[0]);
console.log(`env:              ${env.r.stdout.trim()}`);
console.log("");

let pass = 0;
let fail = 0;
const results = [];
for (const [label, kind, cmd] of checks) {
  if (timingOnly && kind !== "compile") continue;
  const { r, ms } = await run(`bash -lc ${JSON.stringify(cmd)}`);
  const ok = r.exitCode === 0;
  if (ok) pass += 1;
  else fail += 1;
  results.push({ label, ok, ms, out: (r.stdout || "").trim().split("\n")[0], err: (r.stderr || "").trim().split("\n").slice(0, 3).join(" | ") });
  const mark = ok ? "PASS" : "FAIL";
  console.log(`${mark}  ${label.padEnd(16)} ${fmtMs(ms).padStart(9)}  ${ok ? r.stdout.trim().split("\n")[0] : `${r.stdout.trim().split("\n")[0]} :: ${r.stderr.trim().split("\n").slice(0, 2).join(" | ")}`}`);
}

console.log("");
console.log(`summary: ${pass} pass / ${fail} fail`);
const first = await run("true");
const warmMs = performance.now() - vm0;
console.log(`warm exec roundtrip: ${fmtMs(first.ms)}`);

await vm.close();
rmSync(hostScratch, { recursive: true, force: true });
process.exit(fail === 0 ? 0 : 1);
