#!/bin/bash
# Keychain changes are restricted to a disposable GitHub-hosted Mac.
set -euo pipefail
umask 077
if (( $# > 1 )); then exit 2; fi
mode=${1:-arm64}
machine=arm64
runner=ARM64
out=target/macos/Release
unset CARTELINK_TEST_INTEL
case "$mode" in
    arm64) ;;
    --universal) out=target/macos/Universal ;;
    --intel-check)
        out=target/macos/Universal
        machine=x86_64
        runner=X64
        export CARTELINK_TEST_INTEL=1
        ;;
    *) echo "Use ci.sh [--universal|--intel-check]" >&2; exit 2 ;;
esac
if [[ ${GITHUB_ACTIONS:-} != true || ${RUNNER_ENVIRONMENT:-} != github-hosted ||
      ${RUNNER_OS:-} != macOS || ${RUNNER_TEMP:-} != /* || ${RUNNER_ARCH:-} != "$runner" ||
      $(uname -s) != Darwin || $(uname -m) != "$machine" ]]; then
    echo 'The integration suite runs on a matching ephemeral GitHub-hosted Mac only.' >&2
    exit 2
fi
root=$(cd "$(dirname "$0")/../.." && pwd -P)
cd "$root"
if [[ $mode == --intel-check ]]; then
    # Compare against a separate job output before extracting or executing.
    node blood/macos/universal.mjs "$out"
elif [[ -d /Applications/Xcode_26.3.app/Contents/Developer ]]; then
    export DEVELOPER_DIR=/Applications/Xcode_26.3.app/Contents/Developer
fi
RUNNER_TEMP=$(cd "$RUNNER_TEMP" && pwd -P)
export RUNNER_TEMP
dir=$(mktemp -d "$RUNNER_TEMP/cartelink-keychain.XXXXXXXX")
keychain="$dir/test.keychain-db"
original=$(security default-keychain -d user | sed -E 's/^ *"//;s/" *$//')
[[ $original == /* && -f $original ]]
prior=()
while IFS= read -r entry; do
    item=$(printf '%s' "$entry" | sed -E 's/^ *"//;s/" *$//')
    if [[ $item == /* ]]; then prior+=("$item"); fi
done < <(security list-keychains -d user)
if (( ${#prior[@]} == 0 )); then prior=("$original"); fi
restore_keychain() {
    security default-keychain -d user -s "$original" || true
    security list-keychains -d user -s "${prior[@]}" || true
    security delete-keychain "$keychain" || true
}
password=$(openssl rand -hex 32)
security create-keychain -p "$password" "$keychain"
trap restore_keychain EXIT
security set-keychain-settings -lut 3600 "$keychain"
security unlock-keychain -p "$password" "$keychain"
unset password
security list-keychains -d user -s "$keychain"
security default-keychain -d user -s "$keychain"
security default-keychain -d user | grep -Fq "$keychain"
export CARTELINK_TEST_KEYCHAIN=1
export CARTELINK_HOME="$dir/test-profile"
export CARTELINK_CLIENT_HOME="$dir/test-clients"
mkdir -m 700 "$CARTELINK_HOME" "$CARTELINK_CLIENT_HOME"
node blood/test/keychain-boundary.mjs
node blood/macos/isolated.mjs
case "$mode" in
    arm64)
        bash blood/macos/build.sh --test
        app=$(cat target/macos/app-path.txt)
        ;;
    --universal)
        bash blood/macos/build.sh --test --universal
        app=$(cat target/macos/universal-path.txt)
        ;;
    --intel-check)
        work=$(mktemp -d "$root/target/macos/work.XXXXXXXX")
        mkdir "$work/expanded"
        ditto -x -k "$out/CarteLink-macOS-universal.zip" "$work/expanded"
        app="$work/expanded/CarteLink.app"
        ;;
esac
[[ $app == "$root"/target/macos/work.*/expanded/CarteLink.app && -d $app && ! -L $app ]]
cli="$app/Contents/MacOS/CarteLink"
[[ -x $cli && ! -L $cli ]]
codesign --verify --all-architectures --deep --strict "$app"
if [[ $mode != arm64 ]]; then
    lipo "$cli" -verify_arch arm64 x86_64
    cmp blood/macos/Info.plist "$app/Contents/Info.plist"
    "$cli" --cli version | tee "$dir/version"
    if [[ $mode == --intel-check ]]; then
        grep -Fq 'macOS · Intel' "$dir/version"
    else
        grep -Fq 'macOS · Apple Silicon' "$dir/version"
    fi
fi
# Only the Apple Silicon job has the compiler. Intel rechecks the separate
# signed QA executable from that job and runs it against a fresh Keychain.
case "$mode" in
    --intel-check) node blood/macos/desktop/intel.mjs ;;
    --universal) node blood/macos/desktop/render.mjs --cli "$cli" --universal ;;
    arm64) node blood/macos/desktop/render.mjs --cli "$cli" ;;
esac
node blood/clients/test/macos-clients.mjs --cli "$cli"
node blood/clients/test/queues.mjs --cli "$cli"
node blood/test/tiers.mjs --cli "$cli"
node blood/test/aliases.mjs --cli "$cli"
node blood/clients/test/queues/weights.mjs --cli "$cli"
node blood/clients/test/queues/payments.mjs --cli "$cli"
node blood/clients/test/queues/edits.mjs --cli "$cli"
node blood/macos/clients/live.mjs --cli "$cli" --rotation
node blood/test/gitlab.mjs --cli "$cli"
node blood/test/hosted.mjs --cli "$cli"
node blood/test/doctor.mjs --cli "$cli"
node blood/test/private-fields.mjs --cli "$cli"
node blood/macos/engine/verify.mjs --cli "$cli"
node blood/engine/test/usage.mjs --cli "$cli"
security find-generic-password -s ua.cartelink.blood.v1 "$keychain" >/dev/null 2>&1
(cd "$out" && shasum -a 256 -c SHA256SUMS.txt)
