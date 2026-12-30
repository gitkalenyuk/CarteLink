#!/bin/bash
# Called by the native and cross-IR Mac builders with the same layout.
set -euo pipefail
[[ -d $sdk && -f $binary && -d $resources && -d $licenses && -d $assets ]]
[[ $work == "$root"/target/macos/work.* && $app == "$work/CarteLink.app" ]]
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
