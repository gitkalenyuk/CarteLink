#!/bin/bash
# Prepare platform-specific LLVM modules with the Linux Blood compiler.
# Compilation of the native UI and final linking always run with Apple's SDK.
set -euo pipefail
umask 077
here=$(cd "$(dirname "$0")" && pwd -P)
root=$(cd "$here/../.." && pwd -P)
cd "$root"
[[ $(uname -s) == Linux && $(uname -m) == x86_64 ]]
version=0.0.26
digest=48d8559540831112ae35d5699db990eec5176566eee8e3ac29505fd34e62c1e6
base="$root/target/macos"
mkdir -p "$base"
scratch=$(mktemp -d "$base/emit.XXXXXXXX")
mkdir "$scratch/sdk" "$scratch/ir"
curl -fsSL --retry 3 --proto '=https' --proto-redir '=https' \
    "https://github.com/anomalyco/blood/releases/download/v$version/blood-$version-linux-x86_64.tar.gz" \
    -o "$scratch/linux.tar.gz"
echo "$digest  $scratch/linux.tar.gz" | sha256sum --check
tar -xzf "$scratch/linux.tar.gz" -C "$scratch/sdk"
compiler="$scratch/sdk/blood"
[[ -x $compiler && -d $scratch/sdk/std-store ]]
export BLOOD_CPU=generic BLOOD_JOBS=2
# Blood refuses package caches inside the repository.
cache_root=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/cartelink-compiler.XXXXXXXX")
export BLOOD_HOME="$cache_root/home" BLOOD_CACHE="$cache_root/cache"
export BLOOD_CACHE_DIR="$BLOOD_CACHE" BLOOD_PKG_CACHE="$BLOOD_CACHE/packages"
export BLOOD_CC="$(command -v clang)"
"$compiler" --version | tee "$scratch/compiler.txt"
grep -Eq '^blood 0\.0\.26([^0-9]|$)' "$scratch/compiler.txt"
node "$here/stage.mjs" "$scratch/arm64"
node "$here/stage.mjs" "$scratch/x86_64" --intel
node "$here/stage.mjs" "$scratch/journey" --intel
cp blood/desktop/test/journey.blood "$scratch/journey/main.blood"
cp blood/desktop/test/journey_controls.blood blood/macos/desktop/test/journey_macos.blood "$scratch/journey/"
(cd "$scratch/arm64" && "$compiler" pkg fetch)
for arch in arm64 x86_64 journey; do
    target=macos-x64
    if [[ $arch == arm64 ]]; then target=macos-arm64; fi
    (
        cd "$scratch/$arch"
        cmp package.lock "$here/package.lock"
        "$compiler" build --release --emit ir --target "$target" --frozen --offline -o "$scratch/ir/$arch"
        cmp package.lock "$here/package.lock"
        test -f "$scratch/ir/$arch/MANIFEST.txt"
    )
done
# Only compiler output crosses jobs. Pin the bytes independently of the artifact transport.
if [[ -n $(find "$scratch/ir" -type l -print -quit) ]]; then exit 1; fi
tar -czf "$base/ir.tar.gz" -C "$scratch/ir" arm64 x86_64 journey
sha256sum "$base/ir.tar.gz"
