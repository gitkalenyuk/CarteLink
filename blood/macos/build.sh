#!/bin/bash
# Built on Apple Silicon. Optionally add an Intel slice before signing the app.
set -euo pipefail
umask 077
here=$(cd "$(dirname "$0")" && pwd -P)
root=$(cd "$here/../.." && pwd -P)
cd "$root"

if [[ $(uname -s) != Darwin || $(uname -m) != arm64 ]]; then
    echo "Use a Mac with Apple Silicon, macOS 15+ and Xcode command line tools." >&2
    exit 2
fi
offline=0
tests=0
universal=0
for flag in "$@"; do
    case "$flag" in
        --offline) offline=1 ;;
        --test) tests=1 ;;
        --universal) universal=1 ;;
        *) echo "Use bash blood/macos/build.sh [--offline] [--test] [--universal]" >&2; exit 2 ;;
    esac
done

version=0.0.26
digest=d057a989731a975d68da322a5cee546b72dff5a0553ae9a7df0bf3cdbe2bf028
base="$root/target/macos"
out="$base/Release"
pointer="$base/app-path.txt"
zipname=CarteLink-macOS-arm64.zip
if (( universal )); then
    out="$base/Universal"
    pointer="$base/universal-path.txt"
    zipname=CarteLink-macOS-universal.zip
fi
mkdir -p "$base" "$out"
work=$(mktemp -d "$base/work.XXXXXXXX")
src="$work/src"
sdk="$work/sdk"
archive="$base/blood-$version-macos-arm64.tar.gz"
check_digest() {
    [[ -f "$archive" && $(shasum -a 256 "$archive" | awk '{print $1}') == "$digest" ]]
}
if ! check_digest; then
    if (( offline )); then echo 'Verified Blood archive is missing.' >&2; exit 1; fi
    curl -fsSL --retry 3 --proto '=https' --proto-redir '=https' \
        "https://github.com/anomalyco/blood/releases/download/v$version/blood-$version-macos-arm64.tar.gz" \
        -o "$work/archive.tar.gz"
    [[ $(shasum -a 256 "$work/archive.tar.gz" | awk '{print $1}') == "$digest" ]] || { echo 'SDK hash mismatch' >&2; exit 1; }
    mv "$work/archive.tar.gz" "$archive"
fi
mkdir "$sdk"
tar -xzf "$archive" -C "$sdk"
compiler="$sdk/blood"
[[ -x "$compiler" && -d "$sdk/std-store" && -f "$sdk/UNICODE-LICENSE.txt" ]]
codesign --verify "$compiler"
export BLOOD_CPU=generic
export MACOSX_DEPLOYMENT_TARGET=15.0
BLOOD_CC=$(xcrun --sdk macosx --find clang)
SDKROOT=$(xcrun --sdk macosx --show-sdk-path)
export BLOOD_CC SDKROOT
[[ -x $BLOOD_CC && -d $SDKROOT ]]
# Check the flags and platform headers required by the pinned Blood UI
# packages before downloading dependencies or compiling the app.
verify_apple_headers() {
    printf '#import <AppKit/AppKit.h>\n#import <Metal/Metal.h>\n#import <Security/Security.h>\n' |
        "$BLOOD_CC" -x objective-c -std=c23 -fobjc-arc -fsyntax-only -isysroot "$SDKROOT" -target "$1-apple-macos15.0" -
}
verify_apple_headers arm64
if (( universal )); then verify_apple_headers x86_64; fi
export BLOOD_HOME="${BLOOD_HOME:-$HOME/Library/Caches/CarteLink/build-home}"
export BLOOD_CACHE="${BLOOD_CACHE:-$HOME/Library/Caches/CarteLink/blood-$version}"
export BLOOD_CACHE_DIR="$BLOOD_CACHE"
export BLOOD_PKG_CACHE="$BLOOD_CACHE/packages"
export BLOOD_JOBS="${BLOOD_JOBS:-2}"
export GIT_TERMINAL_PROMPT=0
mkdir -p "$BLOOD_HOME" "$BLOOD_PKG_CACHE"

"$compiler" --version | tee "$work/compiler.txt"
grep -Eq '^blood 0\.0\.26([^0-9]|$)' "$work/compiler.txt"
node "$here/stage.mjs" "$src"
app="$work/CarteLink.app"
mac="$app/Contents/MacOS"
resources="$app/Contents/Resources"
assets="$resources/assets"
licenses="$resources/licenses"
binary="$mac/CarteLink"
mkdir -p "$mac" "$assets" "$licenses"
(
    cd "$src"
    if (( ! offline )); then
        "$compiler" pkg fetch
        cmp "$src/package.lock" "$here/package.lock"
    fi
    "$compiler" check --offline --frozen
    if (( tests )); then
        trap 'rm -f -- "$work/fixture.pem" "$work/signature.txt"' EXIT
        node "$here/test-key.mjs" "$work" > "$work/signature.txt"
        export CARTELINK_FIXTURE_PEM="$work/fixture.pem"
        CARTELINK_FIXTURE_SIGNATURE=$(cat "$work/signature.txt")
        export CARTELINK_FIXTURE_SIGNATURE
        if [[ ${CARTELINK_TEST_KEYCHAIN:-} == 1 ]]; then
            node "$here/isolated.mjs"
            "$compiler" test --offline --frozen --engine native
            node "$here/../identity/test/run.mjs" "$src" "$compiler"
        else
            # The full set includes tests that write disposable Keychain entries.
            "$compiler" test --offline --frozen --engine native -k macOS
            "$compiler" test --offline --frozen --engine native -k Entra
            "$compiler" test --offline --frozen --engine native -k 'desktop GitLab'
        fi
    fi
    "$compiler" build --release --frozen --offline --target macos-arm64 -o "$binary"
)
if (( universal )); then
    # Compile a second copy of the exact locked package for Intel. Keep
    # native UI, Objective-C sources and frameworks on the Apple toolchain.
    node "$here/stage.mjs" "$work/intel" --intel
    cmp "$src/package.lock" "$work/intel/package.lock"
    (
        cd "$work/intel"
        "$compiler" build --release --frozen --offline --target macos-x64 -o "$work/CarteLink-x64"
    )
    [[ $(lipo -archs "$binary") == arm64 && $(lipo -archs "$work/CarteLink-x64") == x86_64 ]]
    lipo -create "$binary" "$work/CarteLink-x64" -output "$work/combined"
    lipo "$work/combined" -verify_arch arm64 x86_64
    mv "$work/combined" "$binary"
fi
chmod 755 "$binary"
cp "$here/Info.plist" "$app/Contents/Info.plist"
plutil -lint "$app/Contents/Info.plist"
for file in portal account backup ready; do cp "$root/preview/assets/$file.png" "$assets/"; done
cp "$root/LICENSE" "$licenses/CarteLink.txt"
cp "$sdk/LICENSE" "$licenses/Blood.txt"
cp "$sdk/THIRD-PARTY-NOTICES.md" "$sdk/UNICODE-LICENSE.txt" "$licenses/"
if (( universal )); then
    sed '1s/для Mac з Apple Silicon/для Mac з Apple Silicon або Intel/' "$here/START-HERE.txt" > "$resources/START-HERE.txt"
else
    cp "$here/START-HERE.txt" "$resources/"
fi
cp "$here/clients/README.md" "$resources/clients.md"
cp "$root/blood/docs/gitlab.md" "$resources/gitlab.md"
node "$root/blood/test/offline-help.mjs" --macos "$resources"

icons="$work/CarteLink.iconset"
mkdir "$icons"
for side in 16 32 128 256 512; do
    for scale in 1 2; do
        size=$((side * scale))
        suffix=''
        if [[ $scale == 2 ]]; then suffix='@2x'; fi
        sips -s format png -z "$size" "$size" "$here/icon.png" \
            --out "$icons/icon_${side}x${side}$suffix.png" >/dev/null
    done
done
iconutil -c icns "$icons" -o "$resources/CarteLink.icns"
test -s "$resources/CarteLink.icns"
lipo "$binary" -verify_arch arm64
otool -arch all -L "$binary" | tee "$work/linked.txt"
if grep -E '[[:space:]](/opt/|/Users/|/private/|/usr/local/|@rpath/)' "$work/linked.txt"; then
    echo 'Unexpected non-system dependency' >&2
    exit 1
fi
codesign --force --sign - --timestamp=none --identifier ua.cartelink.blood "$app"
codesign --verify --all-architectures --deep --strict --verbose=2 "$app"
"$binary" --cli version
"$binary" --cli help > "$work/commands.txt"
grep -q 'CarteLink' "$work/commands.txt"

ditto -c -k --sequesterRsrc --keepParent "$app" "$work/$zipname"
mkdir "$work/expanded"
ditto -x -k "$work/$zipname" "$work/expanded"
codesign --verify --all-architectures --deep --strict "$work/expanded/CarteLink.app"
cmp "$binary" "$work/expanded/CarteLink.app/Contents/MacOS/CarteLink"
# Publish only the validated archive in target. Leave earlier builds untouched.
cp "$work/$zipname" "$out/$zipname.tmp"
mv "$out/$zipname.tmp" "$out/$zipname"
(
    cd "$out"
    shasum -a 256 "$zipname" > SHA256SUMS.txt
    shasum -a 256 -c SHA256SUMS.txt
)
printf '%s\n' "$work/expanded/CarteLink.app" > "$pointer"
printf 'Local Mac archive %s\n' "$out/$zipname"
