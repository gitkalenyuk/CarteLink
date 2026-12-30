#!/bin/bash
# Build the universal app with Xcode on an Intel Mac when the Blood compiler
# is hosted elsewhere. Never execute scripts or command lines from the IR archive.
set -euo pipefail
umask 077
here=$(cd "$(dirname "$0")" && pwd -P)
root=$(cd "$here/../.." && pwd -P)
cd "$root"
[[ $(uname -s) == Darwin && $(uname -m) == x86_64 ]]
[[ ${CARTE_IR_SHA256:-} =~ ^[0-9a-f]{64}$ ]]
base="$root/target/macos"
out="$base/Universal"
pointer="$base/universal-path.txt"
zipname=CarteLink-macOS-universal.zip
universal=1
mkdir -p "$out"
work=$(mktemp -d "$base/work.XXXXXXXX")
mkdir "$work/ir"
[[ $(shasum -a 256 "$base/ir.tar.gz" | awk '{print $1}') == "$CARTE_IR_SHA256" ]]
tar -xzf "$base/ir.tar.gz" -C "$work/ir"
[[ -z $(find "$work/ir" -type l -print -quit) ]]
if [[ -d /Applications/Xcode_26.3.app/Contents/Developer ]]; then
    export DEVELOPER_DIR=/Applications/Xcode_26.3.app/Contents/Developer
fi
CC=$(xcrun --sdk macosx --find clang)
SDKROOT=$(xcrun --sdk macosx --show-sdk-path)
export CC SDKROOT MACOSX_DEPLOYMENT_TARGET=15.0
"$CC" --version
# Use the same distribution notices as the native Mac build.
sdk="$work/sdk"
mkdir "$sdk"
curl -fsSL --retry 3 --proto '=https' --proto-redir '=https' \
    https://github.com/anomalyco/blood/releases/download/v0.0.26/blood-0.0.26-macos-arm64.tar.gz \
    -o "$work/sdk.tar.gz"
[[ $(shasum -a 256 "$work/sdk.tar.gz" | awk '{print $1}') == d057a989731a975d68da322a5cee546b72dff5a0553ae9a7df0bf3cdbe2bf028 ]]
tar -xzf "$work/sdk.tar.gz" -C "$sdk"
app="$work/CarteLink.app"
mac="$app/Contents/MacOS"
resources="$app/Contents/Resources"
assets="$resources/assets"
licenses="$resources/licenses"
binary="$mac/CarteLink"
mkdir -p "$mac" "$assets" "$licenses" "$base/qa-intel"
compile_slice() (
    set -euo pipefail
    local source="$1" arch="$2" destination="$3" f
    cd "$work/ir/$source"
    export TRIPLE="$arch-apple-macosx15.0"
    if [[ $arch == arm64 ]]; then
        grep -qx 'target: aarch64-apple-darwin' MANIFEST.txt
    else
        grep -qx 'target: x86_64-apple-darwin' MANIFEST.txt
    fi
    grep -qx 'entry: cartelink.main' MANIFEST.txt
    grep -q "^cflags: .*--target=$TRIPLE" MANIFEST.txt
    echo "Linking $source for $TRIPLE"
    mkdir .obj
    printf '%s\n' [0-9][0-9][0-9][0-9]-*.ll |
        xargs -P 3 -I {} sh -c 'exec "$CC" -target "$TRIPLE" -isysroot "$SDKROOT" -O3 -ffp-contract=off -Wno-override-module -ffunction-sections -fdata-sections -ffile-compilation-dir=. -fdebug-compilation-dir=. -c "$1" -o ".obj/$1.o"' _ {}
    local native=(
        native/p0000/linux/wayland_stubs.c
        native/p0000/mac/shell_mac.m
        native/p0000/mac/metal_mac.m
        native/p0000/mac/a11y_mac.m
        native/p0001/mac/desktop_mac.m
        native/p0001/darwin/keychain_darwin.m
    )
    [[ $(grep -c '^native-src: ' MANIFEST.txt) -eq ${#native[@]} ]]
    for f in "${native[@]}"; do
        grep -Fq "native-src: $f " MANIFEST.txt
        "$CC" -target "$TRIPLE" -isysroot "$SDKROOT" -O3 -std=c23 -fobjc-arc \
            -ffile-compilation-dir=. -fdebug-compilation-dir=. -c "$f" -o ".obj/${f##*/}.o"
    done
    "$CC" -target "$TRIPLE" -isysroot "$SDKROOT" -o "$destination" .obj/*.o \
        -lm -lcurl -lobjc -framework CoreFoundation -framework Foundation -framework Security \
        -framework AppKit -framework Metal -framework QuartzCore -framework CoreText \
        -framework CoreGraphics -framework ImageIO -framework UniformTypeIdentifiers \
        -framework Carbon -framework CoreVideo -framework IOSurface -framework UserNotifications
    [[ $(lipo -archs "$destination") == "$arch" ]]
)
compile_slice x86_64 x86_64 "$work/program-x64"
compile_slice arm64 arm64 "$work/program-arm64"
lipo -create "$work/program-x64" "$work/program-arm64" -output "$binary"
lipo "$binary" -verify_arch arm64 x86_64
source "$here/package-app.sh"
# Keep the instrumented headless UI binary out of the signed application.
compile_slice journey x86_64 "$base/qa-intel/journey"
codesign --force --sign - --timestamp=none --identifier ua.cartelink.blood.journey "$base/qa-intel/journey"
codesign --verify --strict "$base/qa-intel/journey"
