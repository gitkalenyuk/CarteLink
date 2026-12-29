# Підключення програм на macOS

1. Відкрийте CarteLink і виберіть програму. Якщо її немає серед знайдених, відкрийте список усіх програм.
2. Додайте акаунт або ключ. Для спільної черги залиште звичайний маршрут. Щоб вибрати порядок і дозволені акаунти для цієї програми, створіть [окрему чергу](../../docs/usage.md#окремі-черги-для-програм). Щоб усі запити програми йшли до конкретного акаунта, виберіть його окремий ключ.
3. Перевірте **повний шлях до файлу** та майбутні зміни. Натисніть «Підключити» і перезапустіть клієнт.

Під час виявлення CarteLink перевіряє атрибути команд на диску. Він не виконує знайдені програми, не читає профілі оболонки й не шукає в клієнтах паролі або токени.

## Який файл зміниться

| Програма | Звичайний шлях | Якщо ви змінили розташування |
| --- | --- | --- |
| [Codex CLI](https://learn.chatgpt.com/docs/config-file/config-basic) | `~/.codex/config.toml` | `$CODEX_HOME/config.toml` |
| [OpenCode 1 і 2](https://opencode.ai/docs/migrate-v1/) | `~/.config/opencode/opencode.json` або наявний `opencode.jsonc` | Явний файл `OPENCODE_CONFIG`, каталог `OPENCODE_CONFIG_DIR` або `$XDG_CONFIG_HOME/opencode` |
| [Claude Code](https://code.claude.com/docs/en/settings) | `~/.claude/settings.json` | `$CLAUDE_CONFIG_DIR/settings.json` |
| [Gemini CLI](https://geminicli.com/docs/get-started/authentication/) | `~/.gemini/.env` і `~/.gemini/settings.json` | Обидва файли в `$GEMINI_CLI_HOME/.gemini` |
| [Qwen Code](https://github.com/QwenLM/qwen-code/blob/v0.34.0/packages/core/src/config/storage.ts#L177-L194) | `~/.qwen/settings.json` | `$QWEN_HOME/settings.json` |
| [GitHub Copilot CLI](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-config-dir-reference#providersjson) | `~/.copilot/providers.json` | `$COPILOT_PROVIDERS_CONFIG` або `$COPILOT_HOME/providers.json` |
| [Kimi Code CLI 2](https://www.kimi.com/code/docs/en/kimi-code-cli/configuration/config-files.html) | `~/.kimi-code/config.toml` | `$KIMI_CODE_HOME/config.toml` |

У таблиці `~` означає домашню теку. Для змінних задавайте абсолютні шляхи. Наприклад, `QWEN_HOME=/Users/Olena/qwen-work`. Вказуйте саме теку, у якій Qwen зберігає `settings.json`. [Gemini](https://github.com/google-gemini/gemini-cli/blob/main/packages/core/src/utils/paths.ts) додає до шляху ще одну теку `.gemini`.

Якщо застосунок відкрито з Finder, він може не бачити змінних із Terminal. У такому разі відкрийте CarteLink із тієї самої оболонки, що й клієнт. Перевірте шлях у попередньому перегляді. Налаштування проєкту, політики організації та параметри командного рядка можуть мати пріоритет. CarteLink їх не змінює.

Для [OpenCode](https://opencode.ai/docs/config/) перевіряються також сусідні файли налаштувань. Якщо інший файл змінює маршрут, обмежує провайдера або задано `OPENCODE_CONFIG_CONTENT`, усуньте конфлікт перед автоматичним підключенням. Після підключення скасування змін використовує файл, поряд із яким збережено копію. Якщо вказували явний шлях, залиште його незмінним.

## Де шукаються команди

Перевіряються абсолютні каталоги з `PATH` та типові каталоги [Homebrew](https://docs.brew.sh/Installation), MacPorts, npm, Bun, Volta й pnpm. Зокрема це `/opt/homebrew/bin`, `/usr/local/bin`, `/opt/local/bin`, `~/.local/bin` і `~/Library/pnpm`.

* Для [Codex](https://learn.chatgpt.com/docs/config-file/environment-variables) `CODEX_INSTALL_DIR` указує безпосередньо на теку з командою. Змінна `CARTELINK_CODEX_EXE` може вказати повний шлях до конкретного виконуваного файлу. Якщо цього файлу немає або його небезпечно запускати, CarteLink не підбирає йому заміну.
* [OpenCode](https://opencode.ai/docs/) зазвичай встановлює команду `opencode`. Також перевіряються `~/.opencode/bin` та попередня назва `opencode2`.
* Для [Qwen](https://github.com/QwenLM/qwen-code/blob/main/scripts/installation/install-qwen-standalone.sh) враховується `QWEN_INSTALL_BIN_DIR`, а за її відсутності `$QWEN_INSTALL_ROOT/bin`.

Символьні посилання на команди допустимі, зокрема коли їх створив менеджер пакетів. Команда повинна вести до звичайного непорожнього файлу з правом виконання. Файли, у які може записувати будь-хто, пропускаються.

## Копія й відновлення

Після підтвердження CarteLink перевіряє розташування, файл і його права ще раз. Копія з розширенням `.cartelink.v2.bak` зберігається поряд із налаштуваннями та захищена через сховище macOS. Копія Gemini містить обидва файли. Повторне підключення зберігає оригінал до першої зміни.

CarteLink записує налаштування й копію в тимчасові файли з правами `0600`, перевіряє відсутність нових правок і замінює кожен файл атомарно. Нові каталоги створюються з правами `0700`. Права наявних каталогів не змінюються. Після «Скасувати зміни» відновлені файли доступні лише власнику, навіть якщо раніше їх могли читати інші користувачі. Файл, якого до підключення не було, видаляється.

Якщо ви самостійно відредагували підключений файл, збережіть нові правки окремо й поверніть файл до стану після підключення. Потім натисніть «Скасувати зміни». Захист від перезапису спрацьовує також для пошкодженої копії або недоступного ключа. Для відновлення потрібен той самий профіль і доступ до його сховища. Копії Windows і macOS не взаємозамінні.

## Перенесення з CarteLink 3

Виберіть власний `~/Library/Application Support/CarteLink/config.json` або `data/cliproxy/config.yaml` у тій самій теці. Якщо використовували інше місце зберігання, вкажіть точний файл. Після перегляду й підтвердження сумісні API-акаунти додаються вимкненими. Файл версії 3 залишається без змін. Для Vertex AI доступне окреме підключення [службового JSON](../../docs/clients.md#сервісний-акаунт-google-cloud-для-vertex-ai).

Для файлів налаштувань та імпорту виберіть звичайні локальні файли без жорстких або символьних посилань. Вкажіть фізичний шлях до батьківських тек. Наприклад, у macOS `/tmp` може бути посиланням на `/private/tmp`. Якщо програма не має доступу, виберіть власну теку в домашньому каталозі.

## Перевірка в CI

Для перевірки потрібні одноразове середовище macOS, тимчасова розблокована в’язка ключів Keychain, Node.js і змінна `RUNNER_TEMP`. Запустіть тест із кореня репозиторію.

```sh
node blood/clients/test/macos-clients.mjs --cli /absolute/path/CarteLink.app/Contents/MacOS/CarteLink
```

Сценарій створює тимчасові домашні каталоги, тестові команди й API на `127.0.0.1`. Він перевіряє сім адаптерів із новими та наявними файлами, підміну шляху, зміну прав, обробку регістру імен на APFS, відновлення та імпорт. Реальні акаунти й інстальовані CLI для цього тесту не потрібні. Під час перевірки `CARTELINK_CLIENT_HOME` ізолює налаштування клієнтів, а `CARTELINK_HOME` задає профіль CarteLink.

### Реальні CLI на Apple Silicon та Intel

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

### Перевірка архівів без запуску

На Windows і macOS можна окремо перевірити вже завантажені `.tgz` за оригінальними назвами з `dist.tarball`. [tools.mjs](tools.mjs) звіряє розміри, SHA-512 архіву, заголовок Mach-O для потрібної архітектури й SHA-256 конкретного виконуваного файла. Режим `--verify` працює без мережі, встановлення та запуску клієнтів.

```sh
node blood/macos/clients/tools.mjs --verify target/mac-clients-lab --arch arm64
node blood/macos/clients/tools.mjs --verify target/mac-clients-intel-lab --arch x64
```

Без `--arch` перевіряються всі знайдені архітектури. Для кожної потрібна пара Codex і OpenCode. Для Intel достатньо одного варіанта OpenCode. Якщо є обидва, тест перевірить кожен. [Подробиці сценарію для Apple Silicon](TESTING.md).
