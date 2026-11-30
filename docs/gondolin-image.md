# Gondolin guest image: `pi-teen-toolkit:v1`

Alpine-based guest image for Gondolin micro-VMs that ships every toolchain a
`pi-teen` workspace needs, so a task can run fully offline inside the VM with
`rootfs: { mode: "readonly" }` and a writable `/tmp`.

```
sandbox:
  mode: gondolin
  image: pi-teen-toolkit:v1
  network: none
```

Image tag: `pi-teen-toolkit:v1` (local gondolin image store, `~/.cache/gondolin/images`).
Asset directory: `images/gondolin/dist/` (gitignored, rebuilt by the script).

## Build

```bash
./images/build-toolkit-image.sh            # default tag: pi-teen-toolkit:v1
./images/build-toolkit-image.sh mytag:v2   # custom tag
```

Requirements on the build host: Linux x86_64, Node.js >= 22 with this repo's
`node_modules` installed (gondolin 0.14.0), and Docker. `postBuild` commands run
in a chroot as root, so the build runs inside a Docker container
(`container.force: true` in the config).

Build time on `bored-user@192.168.7.159` (8 cores, warm Alpine/package cache):
**~4-5 minutes** end to end. A cold first build (empty gondolin cache) takes
about 20 minutes because it downloads the Alpine minirootfs, kernel, Lean
toolchain and Foundry/ solc binaries.

### Layout

```
images/
  build-toolkit-image.sh              # single entry point, reproducible build
  gondolin/pi-teen-toolkit.json       # gondolin build config (packages, env, postBuild)
  gondolin/init/{rootfs-init,initramfs-init}   # pinned guest init scripts
  gondolin/krun-assets/krun-kernel    # pinned libkrunfw-compatible kernel
  gondolin/sandbox-helpers/{sandboxd,sandboxfs,sandboxssh,sandboxingress}
  gondolin/smoke/build/               # fixtures baked at /opt/smoke/build
  gondolin/verify-image.mjs           # boot + full smoke matrix
  gondolin/dist/                      # build output (gitignored)
```

### Why assets are pinned

Building with gondolin 0.14.0 as published produced an image that booted but
whose guest died on the first `exec` (`virtio bridge error: read ECONNRESET`).
Bisecting asset-by-asset against the working `alpine-base:latest` image showed
four independent problems, all fixed by pinning the assets the official image
uses (they stay in the repo, so the build is deterministic):

1. **krun kernel.** The kernel extracted from the current libkrunfw v5.2.1
   shared archive panics inside libkrun with `Kernel doesn't fit in RAM`
   regardless of guest memory. `krun-assets/krun-kernel` is the kernel shipped
   with `alpine-base:latest`.
2. **`sandboxd`/`sandboxfs`/`sandboxssh`/`sandboxingress`.** The x86_64 guest
   helpers downloaded from the 0.14.0 helper registry are 293 KB and crash the
   guest; the 76 KB binaries from `alpine-base:latest` work.
3. **Guest init scripts.** The 0.14.0 `init` predates the runner's
   vsock/virtiofs options; the newer rootfs `init` is pinned.
4. **Mount points.** The newer init mounts sandboxfs at `/data` and the MITM CA
   at `/etc/gondolin/mitm`; a read-only rootfs fails unless those directories
   exist in the image, so `postBuild` creates them.

### Trimming

Lean's standard library dominates the image (2.5 GB). `postBuild` deletes build
artifacts that the Lean interpreter does not read at run time: `.c`, `.o`,
`.ilean`, `.trace`, `.hash`, static `.a`, and the `.olean.sig`/`.olean.ir`
sidecars. `.olean`, `.olean.private` and `.olean.server` are required (verified
empirically). Docs, man pages, locales, the Go/Rust source trees and
`/var/cache/apk` are removed as well.

## Image contents

### Versions

| Tool | Version |
| --- | --- |
| Alpine | 3.23.7 (kernel 6.12.68, `vmlinuz-virt`) |
| bash | 5.3.3 |
| gcc / g++ | 15.2.0 (Alpine) |
| clang | 21.1.2 |
| make | 4.4.1 |
| cmake | 4.1.3 |
| binutils (objdump/readelf/nm/strings/ar) | 2.45.1 |
| gdb | 16.3 |
| file | 5.46 |
| patch | 2.8 |
| diffutils | 3.12 |
| coreutils / grep / sed / gawk | 9.x / 3.12 / 4.9 / 5.3.2 |
| python3 | 3.12.16 |
| z3 (`py3-z3`) | 4.15.4 (Z3 4.15.4) |
| sympy | 1.14.0 |
| pycryptodome | 3.23.0 |
| requests | 2.33.1 |
| pytest | 8.4.2 |
| py-solc-x | 2.1.0 (compiles offline against `/usr/local/bin/solc`) |
| rustc / cargo | 1.91.1 |
| go | 1.25.10 |
| node / npm | 24.22.3 / 11.11.0 |
| solc | 0.8.30 and 0.7.3 (static binaries) |
| forge / cast / anvil | 1.10.1-dev (official `alpine_amd64` build) |
| lean / lake | 4.36.0 / 5.0.0-src+611c117 |
| elan | 4.5.0 (`stable` -> Lean 4.36.0, pre-installed, no network needed) |
| jq | 1.8.2 |
| ripgrep | 15.1.0 |
| sqlite3 | 3.53.4 |
| git | 2.52.1 |
| curl | 8.23.0 (present, network blocked at runtime by `network: none`) |
| tar / gzip / xz | 1.35 / 1.14 / 5.8.4 |
| openssl | 3.5.9 |
| linux-virt-dev (kernel headers) | 6.18.65-0 (apk kernel version) |

Kernel-module sources cannot be compiled with a bare `gcc` invocation (kernel
headers are not on the default include path). They build with
`make -C /lib/modules/$(uname -r)/build M=<dir> modules`; the image ships
`linux-virt-dev` and a `/lib/modules/6.12.68 -> 6.18.65-0-virt` symlink so the
`uname -r` path resolves inside the krun guest (the krun kernel is 6.12.68
while the apk kernel is 6.18.65; vermagic differs, compile-only targets work).

Notes on package choices:

- `z3-solver` has no musllinux wheel and its manylinux wheel does not load under
  `gcompat`, so the image uses Alpine's native `py3-z3` (same `z3` Python API,
  `Solver().check()` returns `sat`). `z3.get_version_string()` works; the
  module-level `check()` shorthand is not exported by this packaging.
- All Python packages are Alpine packages except `py-solc-x` (pure Python, pip).
- Foundry uses the official `foundry_v1.10.1_alpine_amd64.tar.gz` static release.
- Lean is the official glibc tarball, run through `gcompat`.

### Sizes

| Asset | Size |
| --- | --- |
| `rootfs.ext4` | **4.5 GiB** (4.2 GiB used, explicit `rootfs.sizeMb: 4600`) |
| `initramfs.cpio.lz4` | 5.9 MiB |
| `vmlinuz-virt` | 13 MiB |
| `krun-kernel` | 19 MiB |

The 2.5 GB target is not reachable: Lean 4.36's toolchain alone is 2.5 GB
(standard-library `.olean` triplets), and llvm/clang, Rust, Go, Foundry and two
solc binaries account for the rest (~1.7 GB). Shrinking further would require
dropping Lean's `Std`/`Lean` libraries, which would change oracle behaviour.

## Environment

Defaults are baked into the image (build config `env`) and repeated in
`/etc/profile.d/00-toolkit-env.sh` for non-login shells. `pi-teen` does not need
to pass any extra variables; it only has to boot the image with the defaults
below. Every value points at writable tmpfs, because the rootfs is read-only:

```
HOME=/root
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
TMPDIR=/tmp
CARGO_HOME=/tmp/.cargo-home
GOPATH=/tmp/gopath
GOCACHE=/tmp/gocache
GOMODCACHE=/tmp/gopath/pkg/mod
GOTMPDIR=/tmp
GOFLAGS=-mod=mod
GOPROXY=off
GOTOOLCHAIN=local
ELAN_HOME=/opt/elan-home
LEAN_PATH=/opt/lean-4.36.0/lib/lean
SOLCX_BINARY_DIR=/usr/local/lib/solcx
FOUNDRY_SOLC=/usr/local/bin/solc
```

`LEAN_PATH` is required: under `gcompat`, Lean 4.36 cannot derive its install
prefix from the executable path (`lean --print-prefix` reports `/`), so without
`LEAN_PATH` every file fails with `unknown module prefix 'Init'`. With it,
`lean t.lean` and `lake` work offline.

`SOLCX_BINARY_DIR` points at the pinned solc binaries; `FOUNDRY_SOLC` keeps
`forge test --offline` from trying to download solc (`~/.svm` lives on the
tmpfs-mounted `/root`). `GOPROXY=off`/`GOTOOLCHAIN=local` keep Go from reaching
for the network.

Writable paths: `/tmp`, `/root`, `/var/cache`, `/var/log`, `/var/tmp` (tmpfs, each
sized from guest memory, `/tmp` is roughly half of it), plus the task workspace
mounted at `/tmp/workspace` and sandboxfs at `/data`. With `memory: "2G"` (the
`pi-teen` default) the tmpfs limit is ~988 MB, enough for `go build`/`cargo`/`lake`
caches.

## Verification

```bash
node images/gondolin/verify-image.mjs pi-teen-toolkit:v1
```

It boots the image with `vmm: "krun"`, `rootfs: { mode: "readonly" }`, mounts a
scratch dir at `/tmp/workspace`, stages `/opt/smoke/build`, then runs one real
command per tool plus the compile smoke tests below.

Result on `bored-user@192.168.7.159` (Linux x86_64, KVM):

| Check | Latency | Result |
| --- | --- | --- |
| boot (`VM.create`, krun) | 9-15 ms warm, ~52 ms cold | PASS |
| first `exec` after boot | ~470-640 ms | PASS |
| warm `exec` roundtrip | 1-2 ms | PASS |
| `gcc -O2 -Wall t.c -o t && ./t` | 200-310 ms | PASS |
| `g++ t.cpp` | 650-870 ms | PASS |
| `rustc --edition 2021 --crate-type lib lib.rs` | 135-530 ms | PASS |
| `go build ./...` (tiny module, cold cache) | 5.2-8.0 s | PASS |
| `node --check x.mjs` | 110-170 ms | PASS |
| `python3 z3 + sympy` (`sat`, model, `sympify`) | 2.9-4.7 s | PASS |
| `solc --bin-runtime t.sol` | 17-21 ms | PASS |
| `forge test --offline` (local forge-std shim) | 240-360 ms | PASS |
| `lean t.lean` (3-line theorem, `#print axioms`) | 1.8-2.6 s | PASS |
| `elan show` | 64-102 ms | PASS |
| version probes: bash gcc clang make cmake binutils gdb file patch diff rustc cargo go node npm solc solc-0.7.3 forge cast anvil lean lake jq rg sqlite3 git curl tar/gzip/xz openssl | 2-480 ms | PASS |

Full run: **42 pass / 0 fail**. `readonly-check` confirms `touch /etc/x` fails
(ROOTFS-READONLY) while `/tmp` is writable.

Timings are wall-clock for one `vm.exec` after boot (first invocation in a fresh
VM, page cache warm). The first `go build` is dominated by compiling the
toolchain-independent runtime cache; later builds in the same VM are fast.

## VFS mounts (task workspace)

`pi-teen` mounts the task workspace at `/tmp/workspace` (see
`packages/pi-teen/src/sandbox.ts`). That works because `/tmp` is a writable
tmpfs: gondolin's `waitForBindMount` runs `mkdir -p /tmp/workspace` and
`mount --bind /data/tmp/workspace /tmp/workspace`, where `/data` is the
sandboxfs FUSE tree served by the host provider.

Rules that make a mount work:

- The **host directory must exist**. A mount whose provider points at a missing
  host path makes every sandboxfs `lookup` return `ENOENT`, the bind loop spins
  for 30 s and `VM.create` fails with `vfs mount /tmp/workspace not ready`.
- The **guest mount point must live under a writable tmpfs** (`/tmp`,
  `/var/tmp`, …) or the directory must already exist in the read-only rootfs
  (`/data`, `/etc/gondolin`). Creating mount points directly on the read-only
  rootfs fails with `vfs_error: cannot create the mount point …`.
- With mounts registered, `ls /data` shows the synthesized top-level
  directories (e.g. `etc tmp`); with no mounts registered the FUSE tree only
  contains the internal gondolin mounts.

Guest memory matters: with `memory: "1G"`, Lean 4.36 aborts with
`failed to create thread: Resource temporarily unavailable` (thread-stack mmap
fails in the small guest). `packages/pi-teen/src/sandbox.ts` therefore defaults
to `memory: "2G"`, which runs the whole toolchain including Lean.

## Acceptance test

Run via `createTaskSandbox` (`packages/pi-teen/dist/sandbox.js`) on a real
workspace (`datasets/runs/real_cve_multilang_v1/workspaces/case_004630625a`,
contains `src/` and `refs/`), `network: none`:

| Check | Result |
| --- | --- |
| boot (`createTaskSandbox`) | 15 ms |
| first exec / warm exec | 415 ms / 2 ms |
| `ls` shows `src/` + `refs/` | PASS |
| guest write `__accept.txt` visible on host, then removed | PASS |
| `python3 -m py_compile src/jinja.py` | PASS |
| `gcc -O2 -Wall` on a workspace C file | PASS |
| `python3 -c "import z3,sympy"` | PASS (4.15.4 / 1.14.0) |
| `rustc --crate-type lib` | PASS |
| `go build ./...` | PASS |
| `lean /tmp/t.lean` | PASS (needs `memory: "2G"`) |
| `solc --bin-runtime` | PASS |
| `forge test --offline` | PASS (1 test passed) |
| outbound HTTP blocked | PASS (`Could not resolve host`) |

## Reproducing on another host

1. `npm install` in the repo (gondolin 0.14.0 + krun runner for the platform).
2. `./images/build-toolkit-image.sh`
3. `node images/gondolin/verify-image.mjs pi-teen-toolkit:v1`

The build re-downloads Alpine packages, Lean, Foundry and solc, so it needs
network at build time only. Changes to `pi-teen-toolkit.json` are picked up by
re-running the script; the gondolin build cache keeps package downloads warm.
