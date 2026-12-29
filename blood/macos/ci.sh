#!/bin/bash
# Keychain changes are restricted to a disposable GitHub-hosted Mac.
set -euo pipefail
umask 077
if [[ ${GITHUB_ACTIONS:-} != true || ${RUNNER_ENVIRONMENT:-} != github-hosted ||
      ${RUNNER_OS:-} != macOS || ${RUNNER_TEMP:-} != /* || $(uname -m) != arm64 ||
      $(uname -s) != Darwin ]]; then
    echo 'The integration suite runs on an ephemeral GitHub-hosted Apple Silicon runner only.' >&2
    exit 2
fi
root=$(cd "$(dirname "$0")/../.." && pwd -P)
cd "$root"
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
bash blood/macos/build.sh --test
app=$(cat target/macos/app-path.txt)
[[ $app == "$root"/target/macos/work.*/expanded/CarteLink.app ]]
cli="$app/Contents/MacOS/CarteLink"
codesign --verify --deep --strict "$app"
node blood/macos/desktop/render.mjs --cli "$cli"
node blood/clients/test/macos-clients.mjs --cli "$cli"
node blood/macos/clients/live.mjs --cli "$cli" --rotation
node blood/test/gitlab.mjs --cli "$cli"
node blood/test/hosted.mjs --cli "$cli"
node blood/test/doctor.mjs --cli "$cli"
node blood/test/private-fields.mjs --cli "$cli"
node blood/macos/engine/verify.mjs --cli "$cli"
security find-generic-password -s ua.cartelink.blood.v1 "$keychain" >/dev/null 2>&1
(cd target/macos/Release && shasum -a 256 -c SHA256SUMS.txt)
