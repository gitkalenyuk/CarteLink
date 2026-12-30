# CarteLink для Mac

[Завантажити для Apple Silicon та Intel](https://github.com/gitkalenyuk/CarteLink/releases/download/v4.0.0-alpha.10/CarteLink-macOS-universal.zip) · [Вихідний код](https://github.com/gitkalenyuk/CarteLink/releases/download/v4.0.0-alpha.10/CarteLink-Blood-source-v4.0.0-alpha.10.zip) · [Контрольні суми](https://github.com/gitkalenyuk/CarteLink/releases/download/v4.0.0-alpha.10/SHA256SUMS.txt)

Потрібна macOS 15 або новіша. Розпакуйте архів і перенесіть `CarteLink.app` у «Програми». Відкрийте застосунок і виберіть «Увійти за підпискою» або підключення через API. Офіційні клієнти для входу встановлюються окремо.

Це альфа з локальним технічним підписом. Застосунок не має підпису Developer ID та нотаріального засвідчення Apple. Якщо macOS заблокує запуск, перегляньте [інструкцію Apple](https://support.apple.com/guide/mac-help/open-a-mac-app-from-an-unidentified-developer-mh40616/mac). Не вимикайте системний захист.

## Що входить у порт

- Ядро, черга акаунтів, локальний API, інтеграції програм, форми та навігація спільні з Windows. [Підготовка вихідного коду](stage.mjs) добирає платформні модулі перед компіляцією. У пакет не входять Go, WebView або сервер Node.
- [Інтерфейс](desktop/README.md) використовує нативні вікна, Metal, системні діалоги та індикатор у Dock. У [пам’ятці](START-HERE.txt) описано запуск, підключення й відновлення налаштувань.
- [Профіль](platform/keychain.blood) зберігається у `~/Library/Application Support/CarteLink/Blood/profile.dat`. Ключ захищає Keychain поточного користувача. Файл з іншого Mac сам по собі не відновлює доступ. Для окремого сховища вкажіть абсолютний `CARTELINK_HOME`. Шлях до конфігурацій програм задає незалежна змінна `CARTELINK_CLIENT_HOME`.
- [Перевірки адаптерів і реальних клієнтів](clients/CI.md) виконуються в ізольованому середовищі GitHub Actions. У застосунок входить окрема інструкція для користувача `Contents/Resources/clients.md`.
- [Адаптери програм](clients/README.md) готують зміни, показують попередній перегляд, створюють зашифровану резервну копію і перевіряють, що конфігурація не змінилась. Для [входу за підпискою](../docs/providers.md#вхід-за-підпискою) у Terminal відкривається офіційна програма. Для Codex CLI та [інших програм](platform/subscription_terminal.blood) є окремі дозволи на запуск. Одноразовий [запит на запуск](platform/terminal.blood) діє до 90 секунд. Тимчасовий файл `.command` містить шлях до застосунку, корінь профілю та ідентифікатор запиту. Ключів API та тексту проєкту в ньому немає.
- [Шлюз](../engine/README.md) використовує системні сокети Darwin та libcurl. Локальний API слухає лише IPv4-адресу `127.0.0.1`. HTTPS, потоки SSE та обмін OAuth перевіряються окремо від інтерфейсу.

## Зібрати на Mac

Потрібні ARM64 Mac з macOS 15 або новішою, інструменти Xcode з Apple SDK, Git та Node.js 24. Команди виконуються з кореня репозиторію. Підготовка завантажує офіційний [Blood 0.0.26](https://github.com/anomalyco/blood/releases/tag/v0.0.26), перевіряє SHA-256 і звіряє залежності з `package.lock`. Після першого успішного завантаження доступний `--offline`.

```bash
bash blood/macos/build.sh --test
APP=$(cat target/macos/app-path.txt)
"$APP/Contents/MacOS/CarteLink" --cli version
(cd target/macos/Release && shasum -a 256 -c SHA256SUMS.txt)
```

[Скрипт](build.sh) збирає застосунок та іконку, звіряє архітектуру й системні залежності, додає локальний технічний підпис і перевіряє підпис після розпакування архіву. Для звичайного запуску застосунку Node.js не потрібен. Готові файли очікуються у `target/macos/Release/CarteLink-macOS-arm64.zip` і `SHA256SUMS.txt`. Скрипт не використовує профіль розробника Apple. Для розповсюдження за межами команди ще потрібні [Developer ID та нотаріальне засвідчення](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution).

## Перевірити через GitHub Actions

[Ручний процес збірки](../../.github/workflows/macos.yml) не змінює GitHub Releases і не розгортає сайт. Відповідно до [умов ручного запуску GitHub](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow), файл процесу має бути в основній гілці. Далі можна вибрати потрібну гілку, перейти до **Actions → Build CarteLink for Apple Silicon → Run workflow** і вибрати `macos-15` або `macos-26`. Перевіряйте тільки довірений код.

На тимчасовому Mac [ci.sh](ci.sh) перепризначає Keychain лише на час тесту, запускає [тести клієнтів](../clients/test/macos-clients.mjs) та [потокового API](engine/verify.mjs) із розпакованої збірки й відновлює початкові системні параметри. Особисті ключі, облікові дані та оплата хмарних моделей не потрібні. Локально на робочому Mac цей сценарій не запускається. Після проходження перевірок GitHub зберігає ZIP та його SHA-256 у завантаженнях запуску на сім днів.

Сценарій запускає повний набір тестів, включених до macOS-збірки, а потім [справжні Codex CLI 0.180.0 та OpenCode 2.7.0](clients/TESTING.md). Обидва клієнти для ARM64 отримуються з npm. Перевіряються SHA-512 архівів і SHA-256 відповідних програм. Тест використовує локальний сервер із фіктивними ключами й перевіряє ротацію, перехід після 429 та точне відновлення налаштувань обох клієнтів. У Windows перевірено архіви й формат програм, реальний запуск очікує на macOS.

На обох архітектурах сценарій передбачає [перевірку лімітів і токенів](../engine/test/usage.mjs) у зібраному застосунку. Для JSON і SSE використовуються підготовлені локальні відповіді без входу до провайдерів.

## Одна програма для Apple Silicon та Intel

[Blood 0.0.26](https://github.com/anomalyco/blood/blob/v0.0.26/docs/targets.md) підтримує `macos-x64` як ціль перехресної компіляції. Програму для обох архітектур збирає один Mac з Apple Silicon. Для кожної архітектури застосовується той самий `package.lock`. Перед компіляцією перевіряються заголовки Apple й параметри Objective-C, потрібні бібліотеці вікон. Скрипт об’єднує два виконувані файли у [спільний бінарний файл](https://developer.apple.com/documentation/apple-silicon/building-a-universal-macos-binary) до підписання.

```bash
bash blood/macos/build.sh --test --universal
```

Результат — `target/macos/Universal/CarteLink-macOS-universal.zip` та його контрольна сума. Збірка для ARM64 у `target/macos/Release` зберігається.

[Окрема перевірка](../../.github/workflows/universal.yml) запускається через **Actions → Check CarteLink on Apple Silicon and Intel**. У ній немає дозволу на публікацію. Виберіть macOS 15 чи 26. За наявності Xcode 26.3 у [системі збірки](https://github.com/actions/runner-images/blob/main/images/macos/macos-15-arm64-Readme.md) скрипт використовує її лише в межах поточного завдання.

1. Машина з Apple Silicon складає обидві архітектури, локально підписує пакет, запускає тести ARM64 і передає ідентифікатор архіву та SHA-256 у наступне завдання.
2. [Машина з Intel](https://docs.github.com/en/actions/reference/runners/github-hosted-runners) одержує саме цей архів. [Звірка](universal.mjs) відбувається до розпакування. Перевіряються архітектури, підпис і `Info.plist`. Запускається версія Intel із того самого пакета. Вона перевіряє сховище, налаштування, HTTP, діагностику, [Codex CLI та OpenCode](clients/README.md) на штучних акаунтах у новому тимчасовому середовищі.
3. Для перегляду вибирайте `CarteLink-…-universal-…`, який з’явиться після успіху обох завдань. `universal-input-…` і `test-only-intel-…` — проміжні файли на одну добу. Майстер на Intel працює в тесті без графічного процесора. Вигляд справжнього вікна й взаємодію з Finder потрібно перевірити окремо.

Якщо другої машини немає або її перевірки не пройшли, вважайте підтримку Intel непідтвердженою. Основну перевірку Apple Silicon можна запускати незалежно.

Для спільного пакета з Windows відкрийте **Check both CarteLink packages**, позначте `universal` і виберіть ту саму гілку. Цей [сценарій](../docs/verification.md) сам збере обидві платформи та звірить оригінальні ZIP перед формуванням спільних контрольних сум.

## Перевірити з Windows

```powershell
pwsh -NoProfile -File blood/macos/cross.ps1 -Bootstrap
pwsh -NoProfile -File blood/macos/cross.ps1 -Offline
pwsh -NoProfile -File blood/macos/cross.ps1 -Journey -Offline
pwsh -NoProfile -File blood/macos/cross.ps1 -Intel -Offline
```

[Перехресна перевірка](cross.ps1) компілює Blood до LLVM IR для `macos-arm64`, звіряє платформу кожного модуля й компілює його до об’єкта Mach-O. Окремо перевіряються формат заголовка й архітектура кожного файлу. Звіт `target/macos/cross.json` вказує, чи відбулися компонування та запуск. Ключ `-Keep` зберігає тимчасові файли для діагностики.

Clang читає заголовки саме тих пакунків інтерфейсу, які вибрав Blood. Для кожної архітектури він перевіряє 146 умов із заголовків, розмір вказівників і чисел, а також типи аргументів вибору файлу й читання з Keychain. Поле `staticUiChecks` показує кількість перевірок під час компіляції. Доступ до в’язки ключів і поведінку вікна потрібно перевірити вже на Mac.

Ключ `-Journey` окремо компілює [тест майстра без GPU](desktop/README.md) до об’єктів ARM64. Його результат зберігається в `target/macos/cross-journey.json`. Самі кліки, збереження та відкат на Mac перевіряє `ci.sh` з тимчасовою в’язкою ключів.

`-Intel` змінює ціль на `macos-x64` і виводить окремий звіт `cross-intel.json`. Для тесту майстра вкажіть разом `-Intel -Journey`. Ці звіти описують лише об’єкти для компонування.

Щоб перевірити відповідність символів і сигнатур зовнішніх функцій, залиште об’єктні файли через `-Keep` та виконайте [статичну перевірку](SYMBOLS.md).

Для перевірки чистого експорту з уже встановленими інструментами передайте `-Offline -BloodPath <шлях до blood.exe> -ClangPath <шлях до clang.exe>`.

## Що перевірити перед випуском

1. Успішна чиста збірка на обох версіях macOS, тест Keychain після повторного запуску та підписаного оновлення.
2. Запуск із Finder у світлій та темній темах, діалоги з пробілами й кирилицею у шляхах, знижений рух, відновлення вікна з Dock.
3. Реальні Codex CLI й OpenCode, перемикання дозволених акаунтів, перевірка моделі, розрив потоку, точне відновлення конфігурацій. Окремо перевірити офіційний вхід у Codex та від’єднання профілю.
4. Перевірка підписаного й засвідченого Apple архіву на чистому Mac зі стандартними налаштуваннями захисту.
