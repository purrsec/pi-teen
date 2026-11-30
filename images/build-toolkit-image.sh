#!/usr/bin/env bash
# Build the pi-teen toolkit guest image for Gondolin (Alpine-based).
#
# Usage:  ./images/build-toolkit-image.sh [tag]
#
# Requirements (build host):
#   - Linux x86_64 (or macOS with Docker/Podman; postBuild commands need a container)
#   - Node.js >= 22 with @earendil-works/gondolin installed in node_modules
#   - Docker available for `container.force = true` (postBuild commands chroot as root)
#
# Output:
#   - tagged image `pi-teen-toolkit:v1` in the local gondolin image store
#   - assets in images/gondolin/dist/ (vmlinuz-virt, initramfs.cpio.lz4,
#     rootfs.ext4, krun kernel/initrd, asset-manifest.json)
set -euo pipefail

TAG="${1:-pi-teen-toolkit:v1}"
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CONFIG="$REPO_ROOT/images/gondolin/pi-teen-toolkit.json"
OUTPUT="$REPO_ROOT/images/gondolin/dist"

cd "$REPO_ROOT"

if [ ! -x node_modules/.bin/gondolin ] && [ ! -f node_modules/@earendil-works/gondolin/dist/bin/gondolin.js ]; then
  echo "error: @earendil-works/gondolin not found in node_modules; run npm install first" >&2
  exit 1
fi

mkdir -p "$OUTPUT"

echo "==> building guest image $TAG"
SECONDS=0
node node_modules/@earendil-works/gondolin/dist/bin/gondolin.js build \
  --config "$CONFIG" \
  --output "$OUTPUT" \
  --quiet
echo "==> build finished in ${SECONDS}s"

# Pin the known-good libkrunfw kernel: the kernel extracted from the current
# libkrunfw v5.2.1 shared archive panics in libkrun on x86_64 with
# "Kernel doesn't fit in RAM" even with plenty of guest memory. The vendored
# kernel below is the one shipped with the official gondolin alpine-base image
# and boots correctly under vmm=krun.
PINNED_KERNEL="$REPO_ROOT/images/gondolin/krun-assets/krun-kernel"
BUILD_ID="$(node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).buildId)' "$OUTPUT/manifest.json")"
if [ -f "$PINNED_KERNEL" ] && ! cmp -s "$PINNED_KERNEL" "$OUTPUT/krun-kernel"; then
  cp -f "$PINNED_KERNEL" "$OUTPUT/krun-kernel"
  echo "==> pinned krun-kernel installed"
fi

# (Re)import the assets into the local image store under the requested tag.
# Remove both the ref and the object keyed by the manifest buildId so the
# import below always creates a fresh object (the store reuses by buildId).
node node_modules/@earendil-works/gondolin/dist/bin/gondolin.js image rm "$TAG" --force --yes >/dev/null 2>&1 || true
node node_modules/@earendil-works/gondolin/dist/bin/gondolin.js image rm "$BUILD_ID" --force --yes >/dev/null 2>&1 || true
node node_modules/@earendil-works/gondolin/dist/bin/gondolin.js image import "$OUTPUT" --tag "$TAG" >/dev/null
echo "==> tagged as $TAG"

echo "==> asset sizes"
du -h -- "$OUTPUT"/* | sort -k2
ls -lh "$OUTPUT"
