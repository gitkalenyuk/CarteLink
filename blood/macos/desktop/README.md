# Вікно CarteLink на macOS

Спільний інтерфейс живе в `blood/desktop/`. Збірка для Mac підставляє файли з цієї теки замість `desktop_picker.blood`, `desktop_tray.blood`, `desktop_tray_win.blood`, `desktop_tray_tests.blood` та `core/codex_folder.blood`. Залежність `ui.desktop` закріплена в `blood/macos/package.lock`.

## Діалоги й Dock

- Події `pick-config`, `pick-vertex` і `codex-browse` потрапляють у головний потік після відкриття вікна. [NSOpenPanel у Blood](https://github.com/anomalyco/blood/blob/v0.0.26/pkg/ui/desktop/mac/desktop_mac.m#L616-L668) потребує активного AppKit. Вибір одного файлу дає змогу переглянути зміни. Вибір теки відкриває підтвердження запуску Codex.
- `Platform` надає чотири функції [стандартного інтерфейсу ui.desktop](https://github.com/anomalyco/blood/blob/v0.0.26/pkg/ui/desktop/system.blood#L24-L54). CarteLink звільняє результат діалогу після читання, зокрема при помилках і скасуванні. Під час оновлення SDK звірте сигнатури та коди станів із цією версією пакета.
- [Позначка на іконці Dock](https://github.com/anomalyco/blood/blob/v0.0.26/pkg/ui/desktop/mac/desktop_mac.m#L774-L795) показує, що локальний сервер працює. Закриття вікна прибирає позначку. Сервер зберігає свій стан. Щоб його зупинити, повторно відкрийте CarteLink у Finder або через закріплену іконку в Dock і виберіть «Ще» → «Сервер» → «Зупинити».

## Перевірка

У теці зібраного пакета з тестовими файлами на Mac виконайте `blood test --offline --engine native -k 'desktop macOS'`. Набір перевіряє параметри діалогів, обробку шляху й скасування, підтвердження запуску Codex, переходи стану Dock та доступність кнопки «Зупинити» з клавіатури. Усі дані тестові. Команди запуску й зупинки залишаються в черзі тесту.

Для перевірки розмітки без GPU використовуйте `ui.Window.headless()`. Для PNG через `ui.Window.open(…, .Headless { … })` потрібен [пристрій Metal](https://github.com/anomalyco/blood/blob/v0.0.26/pkg/ui/mac/metal_mac.m#L6049). На Windows команда `blood build --offline --target macos-arm64 --emit ir -o output.ll` перевіряє генерацію LLVM IR. Для компонування AppKit і перевірки справжніх системних діалогів потрібна macOS.
