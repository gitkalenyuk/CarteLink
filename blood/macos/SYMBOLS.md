# Перевірка символів macOS без запуску програми

На Windows потрібні Node.js 22+, системний `tar.exe`, об’єкти від
`pwsh -File blood/macos/cross.ps1 -Offline -Keep` і збережений
[Blood 0.0.26 для Apple Silicon](https://github.com/anomalyco/blood/releases/tag/v0.0.26).
Скрипт перевіряє SHA-256 архіву, читає його в пам’яті й не завантажує файлів.

```powershell
$work = Get-ChildItem target/macos -Directory -Filter 'cross-*' |
    Where-Object { !(Test-Path -LiteralPath (Join-Path $_.FullName 'src/journey_macos.blood')) } |
    Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 1
node blood/macos/verify-symbols.mjs --objects "$($work.FullName)/objects" `
    --sdk target/macos-lab/blood-0.0.26-macos-arm64.tar.gz `
    --lld target/blood-lab/llvm/bin/lld.exe
```

- Зіставляє об’єкти з переліком `src/apple.ir/MANIFEST.txt`. Читає
  [таблиці Mach-O](https://github.com/apple-oss-distributions/cctools/blob/main/include/mach-o/nlist.h),
  перевіряє архітектуру з маніфесту (ARM64 чи x86_64), мінімальну macOS 15.0, точку входу й обробники.
  Пропускає допустимі слабкі дублікати. Відхиляє конфлікти сильних визначень.
- Зіставляє символи з трьома варіантами стандартної бібліотеки SDK й окремо
  виділяє імпорти `libSystem`, які є в офіційних `blood` або `blood-dev`.
  Стандартна бібліотека вже входить до IR. Додавати архіви до лінкування не потрібно.
- Для Intel імена зі стандартної бібліотеки ARM64 потрібні лише для зіставлення.
  Окремо враховано [звернення до метаданих файлів](https://github.com/apple/darwin-xnu/blob/main/bsd/sys/stat.h)
  з суфіксом `$INODE64`, [обнулення пам’яті](https://github.com/apple-oss-distributions/Libplatform/blob/main/src/string/generic/bzero.c)
  та функції LLVM compiler-rt для перетворення [з half](https://github.com/llvm/llvm-project/blob/llvmorg-22.1.8/compiler-rt/lib/builtins/extendhfsf2.c)
  і [до half](https://github.com/llvm/llvm-project/blob/llvmorg-22.1.8/compiler-rt/lib/builtins/truncsfhf2.c).
  Під час перехресної перевірки ці бібліотеки не компонуються.
- Порівнює типи аргументів та результатів у деклараціях IR і визначеннях
  функцій UI в пакунках Objective-C. Параметр `--packages <кеш Blood>`
  додатково перевіряє байти початкових файлів і фреймворки залежностей за `package.lock`.
- Серед прямих імпортів Security.framework окремо очікується
  [`SecItemAdd`](https://developer.apple.com/documentation/security/secitemadd%28_%3A_%3A%29).
  Перший запис ключа не замінює наявний елемент Keychain. Контроль
  [словника атрибутів](https://developer.apple.com/documentation/security/adding-a-password-to-the-keychain)
  і фактичний тест у тимчасовому сховищі виконуються на Mac.
- Перевіряє поточний `blood/macos/package.blood`, зокрема явні `curl` і
  [`objc`](https://github.com/llvm/llvm-project/blob/main/clang/lib/Driver/ToolChains/Darwin.cpp).
  `additionalFlagsSinceStaging` показує доповнення після створення об’єктів.
  Для перевірки первісного маніфесту вкажіть `--package "$($work.FullName)/src/package.blood"`.
- Необов’язковий `--lld` запускає строгу контрольну перевірку без фреймворків.
  Лінкер повинен відхилити лінкування й перелічити саме очікувані зовнішні
  назви. [`___dso_handle` створює сам LLD](https://github.com/llvm/llvm-project/blob/main/lld/MachO/SyntheticSections.cpp).

Поле `ok` означає успішну статичну звірку. Власні списки системних символів
фіксують очікувані залежності. Наявність експортів Apple, роботу Objective-C,
реальне лінкування й запуск перевіряють на macOS через `build.sh --test` і CI.
