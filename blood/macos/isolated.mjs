// Profile tests create Keychain entries. Only exercise the temporary CI keychain.
import path from 'node:path'

if (process.platform !== 'darwin' || process.arch !== 'arm64' ||
    process.env.GITHUB_ACTIONS !== 'true' || process.env.RUNNER_ENVIRONMENT !== 'github-hosted' ||
    process.env.RUNNER_OS !== 'macOS' || process.env.CARTELINK_TEST_KEYCHAIN !== '1' ||
    !path.isAbsolute(process.env.RUNNER_TEMP ?? '')) {
  throw new Error('Use blood/macos/ci.sh on a temporary GitHub-hosted Mac with a disposable Keychain')
}
