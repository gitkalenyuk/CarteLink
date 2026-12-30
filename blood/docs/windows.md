# CarteLink на Windows 10

Ціль для версії 4.0-alpha — [Windows 10 22H2 x64, збірка 19045](https://learn.microsoft.com/en-us/windows/release-health/release-information). **На Windows 11 виконано статичну перевірку обох EXE. Запуск на Windows 10 ще треба підтвердити.**

## Що перевірено

- `CarteLink.exe` і `CarteLink-CLI.exe` мають формат [PE32+](https://learn.microsoft.com/en-us/windows/win32/debug/pe-format) для AMD64, графічну й консольну підсистеми відповідно. В обох мовних копіях [маніфесту](https://learn.microsoft.com/en-us/windows/win32/sbscs/application-manifests) кожного файла вказано Windows 10, звичайні права користувача, PerMonitorV2 і підтримку довгих шляхів.
- Локальна збірка має 349 імпортів, збірка з Visual Studio 2026 у GitHub Actions має 341. У кожної збірки графічна й консольна програми мають збігатися за всіма імпортами. Обидві таблиці містять 28 DLL і 24 порядкові номери. Усі імена та номери звірено з [Windows 10 SDK 10.0.19041.5](https://www.nuget.org/packages/Microsoft.Windows.SDK.CPP.x64/10.0.19041.5). Явних імпортів лише для Windows 11 немає.
- Прямих залежностей від `VCRUNTIME*.dll`, `MSVCP*.dll`, .NET або WebView2 немає. [Universal CRT](https://learn.microsoft.com/en-us/cpp/windows/universal-crt-deployment) входить до Windows 10. Для запуску готової програми не потрібно встановлювати Visual Studio.

## Як повторити

З кореня репозиторію в PowerShell 7 запустіть одну з команд. Перша читає `target/blood/Release`. Для розпакованої збірки вкажіть каталог з обома EXE.

```powershell
pwsh -NoProfile -File blood/test/windows-compat.ps1
pwsh -NoProfile -File blood/test/windows-compat.ps1 -Directory 'D:\Test\CarteLink'
```

Скрипт працює без мережі, читає файли як дані й звіряє SHA-256 відсортованого списку імпортів. Він не запускає програми й не перевіряє автентичність збірки. Нові залежності потребують окремого перегляду.

Для перевірки кожного імпорту за таблицями Microsoft передайте шлях до [оригінального архіву SDK](https://api.nuget.org/v3-flatcontainer/microsoft.windows.sdk.cpp.x64/10.0.19041.5/microsoft.windows.sdk.cpp.x64.10.0.19041.5.nupkg). Скрипт звіряє [SHA-512 з каталогу NuGet](https://api.nuget.org/v3/catalog0/data/2020.11.06.07.42.15/microsoft.windows.sdk.cpp.x64.10.0.19041.5.json) і читає записи COFF усередині архіву без встановлення SDK.

```powershell
pwsh -NoProfile -File blood/test/windows-compat.ps1 -SdkArchive 'D:\Test\microsoft.windows.sdk.cpp.x64.10.0.19041.5.nupkg'
```

## Мале вікно

[Мале вікно перемикача](usage.md#мале-вікно-windows) використовує окрему поверхню Blood у тому ж пакунку. Для перевірки без відкриття вікон виконайте `pwsh -NoProfile -File blood/desktop/test/render.ps1 -Offline -Panel`. Сценарій запускається з тимчасовими налаштуваннями та вигаданими ключами.

Під час ручної перевірки на Windows 10 і 11 відкрийте панель, залиште курсор у терміналі та перемкніть уже активну пару. Перевірте, чи лишається фокус для друку. Перетягніть панель між двома екранами з різним масштабуванням, потім від’єднайте другий екран і перевірте положення панелі після повторного запуску. Перевірка зображень і розрахунку координат не гарантує поведінки справжнього диспетчера вікон.

## Що залежить від комп’ютера

[Blood UI 0.0.26](https://github.com/anomalyco/blood/blob/v0.0.26/pkg/ui/win/d3d12_win.c#L519-L615) використовує [IDXGIFactory6](https://learn.microsoft.com/en-us/windows/win32/api/dxgi1_6/nn-dxgi1_6-idxgifactory6) від Windows 10 1803, Direct3D 12 з рівнем можливостей 11_0 та [шейдери Shader Model 6.0](https://github.com/anomalyco/blood/blob/v0.0.26/pkg/ui/win/build-dxil.sh). Окремі візуальні ефекти Windows 11 [визначаються під час запуску](https://github.com/anomalyco/blood/blob/v0.0.26/pkg/ui/win/shell_win.c#L327-L379). Версія 6.0 в заголовку PE сама по собі не визначає мінімальну ОС для програми.

Якщо Blood не створить вікно або не покаже перший кадр, [CarteLink повторює запуск](../desktop/windows_display.blood) із програмним адаптером [WARP](https://learn.microsoft.com/en-us/windows/win32/direct3darticles/directx-warp). Якщо не допоможе й це, системне повідомлення пояснить, як запустити діагностику. Для виводу зображення потрібен Direct3D 12. Для діагностики відкрийте окремий PowerShell у теці програми, задайте `$env:BLOOD_UI_FORCE_WARP = '1'` і запустіть `.\CarteLink.exe`. Закрийте цю оболонку після перевірки.

Вікно враховує доступну робочу область, масштаб дисплея й системну рамку. На невисоких екранах бічне меню стає компактнішим. Клавіша `Tab` показує поточну дію, а `Page Down` і `Page Up` прокручують довгі списки. Перевірки у безвіконному режимі доповнюють тести на реальних дисплеях.

Статичний аналіз не перевіряє драйвери, динамічне завантаження DLL, локальне шифрування DPAPI або з’єднання через [WinHTTP](https://learn.microsoft.com/en-us/windows/win32/api/winhttp/nf-winhttp-winhttpopen). Якщо WinHTTP не підтримує окремий пул з’єднань, [рушій вимикає повторне використання з’єднання](../engine/windows_transport.blood).

Остаточний тест потребує чистого профілю Windows 10 22H2 без засобів розробки. Перевірте `.\CarteLink-CLI.exe version` і `.\CarteLink-CLI.exe doctor`, відкриття вікна, зміну масштабу та роботу з треєм. З фіктивним локальним провайдером перевірте запит, перезапуск, відновлення налаштувань клієнта й зупинку рушія. Для перевірки TLS окремо потрібен тестовий HTTPS-сервер із довіреним сертифікатом.
