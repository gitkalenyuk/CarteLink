// Build-time assembly only. The distributed app contains Blood, the pinned
// Blood libraries and the macOS framework imports in package.blood.
import { copyFileSync, mkdirSync, readdirSync, realpathSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const mac = dirname(fileURLToPath(import.meta.url))
const blood = dirname(mac)
const [out, ...rest] = process.argv.slice(2)
const intel = rest.length === 1 && rest[0] === '--intel'
if (!out || (rest.length && !intel)) throw Error('Usage: node blood/macos/stage.mjs <new-source-directory> [--intel]')
const dst = resolve(out)
mkdirSync(dst, { mode: 0o700 })
const root = realpathSync(dst)
const names = new Set()
function include(folder, file) {
  const key = file.toLowerCase()
  if (names.has(key)) throw Error('Duplicate Blood source ' + file)
  names.add(key)
  copyFileSync(join(folder, file), join(root, file))
}
for (const name of ['package.blood', 'package.lock']) include(mac, name)
include(join(mac, 'arch'), intel ? 'intel.blood' : 'arm64.blood')

const windows = new Set([
  'core/main.blood', 'core/platform.blood', 'core/process.blood',
  'core/codex_rpc.blood', 'core/codex_folder.blood', 'core/service_key.blood',
  'desktop/desktop_picker.blood', 'desktop/desktop_tray.blood', 'desktop/desktop_tray_win.blood',
  'engine/win.blood'
])

for (const part of ['core', 'clients', 'shared', 'identity', 'desktop', 'engine',
    'macos/platform', 'macos/desktop', 'macos/engine']) {
  const folder = join(blood, part)
  for (const entry of readdirSync(folder, { withFileTypes: true }).sort((a,b) => a.name.localeCompare(b.name, 'en'))) {
    const file = entry.name
    if (!entry.isFile() || !file.endsWith('.blood') || file === 'package.blood') continue
    if (windows.has(part + '/' + file) || (part !== 'clients' && file.startsWith('windows_'))) continue
    if (file.endsWith('_tests.blood') && !part.startsWith('macos/') &&
        !['entra_tests.blood', 'macos_paths_tests.blood', 'client_tests.blood', 'migration_zip_tests.blood', 'usage_tests.blood', 'weight_tests.blood', 'stats_tests.blood',
          'gitlab_tests.blood', 'vertex_location_tests.blood', 'desktop_vertex_region_tests.blood', 'desktop_vertex_fixtures_tests.blood', 'desktop_fixtures_tests.blood', 'desktop_gitlab_tests.blood',
          'desktop_hosted_tests.blood', 'hosted_catalog_tests.blood', 'doctor_tests.blood',
          'desktop_doctor_tests.blood', 'private_fields_tests.blood', 'desktop_private_tests.blood',
          'desktop_open_tests.blood', 'desktop_copy_tests.blood', 'client_scan_tests.blood',
          'balance_tests.blood', 'desktop_balance_tests.blood', 'service_rate_tests.blood', 'desktop_rate_tests.blood',
          'billing_tests.blood', 'desktop_billing_tests.blood', 'account_scope_tests.blood', 'desktop_scope_tests.blood',
          'model_tier_tests.blood', 'model_alias_tests.blood', 'key_limits_tests.blood', 'api_budget_tests.blood', 'desktop_api_budget_tests.blood', 'priority_tests.blood', 'queue_routing_tests.blood', 'pool_tests.blood', 'desktop_pool_tests.blood', 'desktop_keyboard_tests.blood',
          'desktop_find_tests.blood', 'desktop_weight_tests.blood', 'desktop_stats_tests.blood', 'desktop_prompt_tests.blood', 'desktop_blocked_tests.blood', 'desktop_quick_tests.blood',
          'prompt_rules_tests.blood', 'instruction_tests.blood', 'blocked_models_tests.blood',
          'quick_switch_tests.blood', 'quick_answer_tests.blood', 'client_open_tests.blood', 'client_open_plan_tests.blood', 'desktop_project_tests.blood',
          'desktop_edits_tests.blood', 'codex_edits_tests.blood', 'open_edits_tests.blood',
          'copilot_tests.blood', 'kimi_tests.blood', 'overrides_tests.blood'].includes(file)) continue
    include(folder, file)
  }
}
console.log('Staged ' + (names.size - 2) + ' Blood files for macOS')
