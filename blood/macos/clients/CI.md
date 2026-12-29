# Перевірка семи адаптерів macOS у GitHub Actions

Для перевірки потрібні одноразове середовище macOS, тимчасова розблокована в’язка ключів Keychain, Node.js і змінна `RUNNER_TEMP`. Запустіть тест із кореня репозиторію.

```sh
node blood/clients/test/macos-clients.mjs --cli /absolute/path/CarteLink.app/Contents/MacOS/CarteLink
```

Сценарій створює тимчасові домашні каталоги, тестові команди й API на `127.0.0.1`. Він перевіряє сім адаптерів із новими та наявними файлами, підміну шляху, зміну прав, обробку регістру імен на APFS, відновлення та імпорт. Реальні акаунти й інстальовані CLI для цього тесту не потрібні. Під час перевірки `CARTELINK_CLIENT_HOME` ізолює налаштування клієнтів, а `CARTELINK_HOME` задає профіль CarteLink.

## Окремі черги, частки й оплата

[Процес CI](../ci.sh) передає трьом сценаріям той самий виконуваний файл із розпакованої `CarteLink.app`. На обох архітектурах перевіряються [доступ і порядок](../../clients/test/queues.mjs), [частки запитів](../../clients/test/queues/weights.mjs) та [відмова в оплаті](../../clients/test/queues/payments.mjs). Програма працює з тимчасовими файлами Codex CLI та OpenCode. Кожний сценарій має окремий профіль і відповіді тестового сервера. Для цих перевірок не потрібні моделі чи справжні ключі.

На Mac ці сценарії працюють лише в [ізольованій в’язці ключів](../isolated.mjs). Зіставляються файл після скасування змін, заголовок сховища Apple замість Windows DPAPI та права `0600` на конфігурацію й резервну копію. Перевірка тих самих сценаріїв на Windows не підтверджує виконання на Mac.

## Реальні CLI на Apple Silicon та Intel

Для Copilot CLI та Kimi Code сценарій окремо перевіряє відповідь тестової моделі через записану адресу й ключ з обох конфігурацій. Справжні CLI цих двох програм на Mac ще не запускали. [Вибір моделі та конфлікти](../../docs/clients.md#copilot-cli-та-kimi-code-cli).

[Перевірка з реальними клієнтами](live.mjs) виконується тільки на одноразовій машині GitHub із [тестовою Keychain](../isolated.mjs). На обох архітектурах [ci.sh](../ci.sh) передає шлях до підписаної програми. Для [Intel](https://docs.github.com/en/actions/reference/runners/github-hosted-runners) потрібні `RUNNER_ARCH=X64` і `CARTELINK_TEST_INTEL=1`. Вибір клієнтів залежить від архітектури Node.js на цій машині.

```sh
node blood/macos/clients/live.mjs --cli "$cli" --rotation
```

| Клієнт | Apple Silicon | Intel |
|---|---|---|
| [Codex CLI 0.180.0](https://github.com/openai/codex/releases/tag/rust-v0.180.0) | [arm64](https://registry.npmjs.org/@openai/codex/0.180.0-darwin-arm64) | [x64](https://registry.npmjs.org/@openai/codex/0.180.0-darwin-x64) |
| [OpenCode 2.7.0](https://github.com/anomalyco/opencode/releases/tag/v2.7.0) | [arm64](https://registry.npmjs.org/@opencode/cli-darwin-arm64/2.7.0) | [x64](https://registry.npmjs.org/@opencode/cli-darwin-x64/2.7.0) або [x64-baseline](https://registry.npmjs.org/@opencode/cli-darwin-x64-baseline/2.7.0) |

На Intel тест обирає звичайний OpenCode, якщо `sysctl -n hw.optional.avx2_0` повертає `1`. Інакше запитує `x64-baseline`, як [офіційний пакет OpenCode](https://registry.npmjs.org/@opencode/cli/2.7.0). Установчі скрипти npm не виконуються. Після завантаження з npm клієнти звертаються до тестового провайдера на `127.0.0.1`. Сценарій використовує `--standalone` для OpenCode, перевіряє ротацію фіктивних ключів, [підключення окремих черг](../../clients/test/queues/client.mjs), паузу, продовження з тієї самої позиції й відновлює TOML та JSONC байт у байт.

## Перевірка архівів без запуску

На Windows і macOS можна окремо перевірити вже завантажені `.tgz` за оригінальними назвами з `dist.tarball`. [tools.mjs](tools.mjs) звіряє розміри, SHA-512 архіву, заголовок Mach-O для потрібної архітектури й SHA-256 конкретного виконуваного файла. Режим `--verify` працює без мережі, встановлення та запуску клієнтів.

```sh
node blood/macos/clients/tools.mjs --verify target/mac-clients-lab --arch arm64
node blood/macos/clients/tools.mjs --verify target/mac-clients-intel-lab --arch x64
```

Без `--arch` перевіряються всі знайдені архітектури. Для кожної потрібна пара Codex і OpenCode. Для Intel достатньо одного варіанта OpenCode. Якщо є обидва, тест перевірить кожен. [Подробиці сценарію для Apple Silicon](TESTING.md).
