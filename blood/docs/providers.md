# Як вибрати провайдера

Клієнт — це програма, у якій ви пишете запит, наприклад Codex CLI або OpenCode. Провайдер — сервіс, який його обробляє. Можна відкрити Codex CLI, підключений до CarteLink, і надіслати запит локальній моделі або іншому сумісному API.

## Вхід за підпискою

1. На першому екрані натисніть **Увійти за підпискою**. Якщо вже налаштували CarteLink, відкрийте **Ще → Підписки**.
2. У пошуку введіть назву програми або сервісу. Позначка **Знайдено** означає, що програму можна запустити. Щоб установити відсутню програму, відкрийте її картку та **Як установити**. Після інсталяції натисніть **Оновити**.
3. Виберіть програму й дайте профілю зрозумілу назву. Підтвердьте запуск. Усі паролі, коди та підтвердження вводьте лише в офіційній програмі або на сайті сервісу.
4. Завершіть вхід і поверніться в CarteLink. У профілі виберіть **Відкрити проєкт**, теку та підтвердьте запуск. Якщо термінал входу ще відкрито, спочатку завершіть його.

| Що у вас є | Програма та порядок входу | Кілька профілів у CarteLink |
| --- | --- | --- |
| Підписка Claude з доступом до Claude Code | [Claude Code](https://code.claude.com/docs/en/authentication#log-in-with-multiple-accounts) → `claude auth login`. Після входу натисніть **Перевірити вхід**. Для підтвердження потрібен [актуальний CLI](https://code.claude.com/docs/en/cli-reference), який повідомляє теку профілю. | Так |
| ChatGPT із доступом до Codex | [Codex CLI](https://developers.openai.com/codex/auth/) → `codex login`. Переглядайте моделі та ліміти з **Профілі Codex**. | Так |
| ChatGPT в OpenCode | [OpenCode](https://opencode.ai/docs/providers/) → виберіть ChatGPT в офіційному діалозі OpenCode. У проєкті виберіть модель через `/models`. | Так, окремо від Codex |
| Особистий Google, Google AI Pro або Ultra | [Antigravity CLI](https://antigravity.google/docs/cli/reference/) → `agy login`. Для перевірки потрібна версія з `agy login --status`. Для зміни акаунта спершу виконайте `/logout` в agy. | Один поточний вхід на комп’ютері |
| Сумісний робочий акаунт Google | [Gemini CLI](https://geminicli.com/docs/get-started/authentication/) → увійдіть через Google або введіть `/auth`, потім `/quit`. [Зміни Google для особистих планів](https://developers.googleblog.com/an-important-update-transitioning-gemini-cli-to-antigravity-cli/). | Так |
| Kimi | [Kimi Code CLI 2](https://www.kimi.com/code/docs/en/kimi-code-cli/reference/kimi-command.html) → `kimi login` і підтвердження коду. У Windows потрібен Git Bash. | Так |
| GitHub Copilot | [Copilot CLI](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/authenticate-copilot-cli) → `copilot login`. Для зміни акаунта виконайте `/login` у програмі. | Один запис |
| Kiro | [Kiro CLI](https://kiro.dev/docs/getting-started/authentication/) → `kiro-cli login`, виберіть спосіб входу. | Один запис |
| Devin | [Devin CLI](https://docs.devin.ai/cli/reference/commands) → `devin auth login`. Перевірка в програмі через `/login-status`. | Один запис |
| xAI | [Grok Build](https://docs.grok.com/build/cli/reference) → `grok login`. Для виходу скористайтеся `grok logout`. | Один запис |

**Claude в OpenCode.** Потрібні окремо встановлені Claude Code і OpenCode 2 з підтримкою [Claude Agent](https://opencode.ai/docs/providers/). Зайдіть у профіль Claude Code, виберіть **Перевірити вхід → Відкрити в OpenCode** й підключіть Claude Agent. Підтвердьте запуск у вибраній теці. Установивши OpenCode 2 замість першої версії, оновіть список програм. Профіль ChatGPT в OpenCode має власний вхід.

**Gemini CLI для роботи.** Якщо організація використовує Gemini Code Assist Standard або Enterprise, введіть [ID проєкту Google Cloud](https://cloud.google.com/resource-manager/docs/creating-managing-projects) з вашої консолі або запитайте його в адміністратора. Для компаній, шкіл і Google Workspace такий [проєкт потрібен під час входу](https://geminicli.com/docs/get-started/authentication/). Наприклад, `team-demo-123`. Не вставляйте ключ, пароль або назву теки. Для кожного профілю CarteLink передає його ID через `GOOGLE_CLOUD_PROJECT` тільки в процес Gemini CLI. Під час редагування профілю можна замінити або очистити це поле. Після першого збереження ID використовуйте версію 4.0.0-alpha.3 або новішу.

**Залишок лімітів Google.** У картці Antigravity CLI натисніть **Перевірити вхід → Перевірити ліміти**. [Команда `agy usage --json`](https://antigravity.google/docs/cli/commands/usage/) звертається до Google. Запит до моделі не виконується. Для підтримуваних груп показано, скільки відсотків **залишилося** й коли ліміт оновиться за UTC. Невідомі поля пропускаються. Результат належить поточній перевірці й не зберігається в історії. Для клієнта без підтримки цієї команди використовуйте `/usage` в самому agy. Для деяких робочих планів розбивки за моделями немає.

**Що означає статус.** Для Claude Code та Antigravity CLI можна запросити стан входу в офіційної програми. Позначка відображає результат останньої перевірки. Якщо перевірка не вдалася, спробуйте ще раз після оновлення CLI. Інші програми можуть показувати стан лише у власному терміналі. Наявність запису в CarteLink не підтверджує активну підписку, доступ до конкретної моделі чи залишок ліміту.

**Як додати інший акаунт.** Для програми з підтримкою кількох профілів натисніть **Новий профіль** і виконайте вхід до іншого акаунта. Щоб змінити акаунт, відкрийте проєкт із потрібного профілю. Усе, що належить до входу, зберігає офіційний клієнт за власними правилами. CarteLink не переносить сесії зі звичайного запуску CLI або з v3. Файли налаштувань у проєкті й обмеження організації також можуть впливати на клієнт.

**Як вийти.** Для Claude Code після перевірки доступна дія **Вийти з Claude**, для Codex — вихід у картці профілю. В інших випадках виходьте в самій програмі. **Прибрати з CarteLink** прибирає запис зі списку. Файли й вхід офіційної програми можуть залишитися на комп’ютері. Перед видаленням запису вийдіть із клієнта, якщо хочете завершити сеанс.

**Перед оновленням.** Закрийте стару версію. Після збереження першого запису нового типу під **Підписки** попередні збірки без підтримки цих даних не відкриють цей профіль CarteLink.

### Коли потрібен доступ до API

Вхід через офіційну програму дає доступ до можливостей вашого плану в ній. Профілі з підписками запускаються вручну. Щоб автоматично чергувати запити в кількох програмах, використовуйте акаунти та ключі з відповідним доступом до API. Враховуйте [умови OpenAI](https://openai.com/policies/sign-in-with-chatgpt-terms/), [умови Anthropic](https://code.claude.com/docs/en/legal-and-compliance) та [умови Google](https://antigravity.google/terms/).

## Який спосіб входу підійде

| Що у вас є | Що відкрити |
| --- | --- |
| Акаунт ChatGPT із доступом до Codex | Виберіть окремий профіль для ручного запуску встановленого Codex CLI. Моделі й ліміти можна запитати у CLI. Для автоматичної черги потрібен доступ до API |
| Ключ OpenAI | **OpenAI** для Responses. Для OpenAI-сумісного Chat Completions виберіть відповідний тип власного сервера |
| Ключ Anthropic | **Anthropic · Messages**. Для сумісного з OpenAI інтерфейсу є окремий варіант |
| Ключ Google Gemini | **Google Gemini · API** для generateContent або сумісний із OpenAI варіант |
| Власний Google OAuth-клієнт | Вхід через браузер. **Google Gemini** звертається до Gemini API. **Google Cloud · Vertex AI** використовує глобальний endpoint вибраного проєкту |
| Платний доступ GitLab Duo | Через **Ключ API** знайдіть **GitLab Duo** й відкрийте [підключення з вузьким дозволом](gitlab.md). Не вставляйте персональний токен у форму звичайного ключа API |
| Ресурс Azure OpenAI | **Вхід у браузері → Azure OpenAI** для [Microsoft Entra ID](../identity/README.md#azure-openai-через-microsoft-entra-id). З ключем API виберіть **Azure OpenAI · Responses** або сумісний Chat. В обох випадках вкажіть назву розгортання з вашого ресурсу |
| Ключ Amazon Bedrock | Для нового підключення через Responses виберіть **Amazon Bedrock Runtime**. **Mantle** має окремі налаштування для Chat і Responses. Замініть регіон відповідно до вашого ключа |
| Ключ Ollama для хмарних моделей | Виберіть **Ollama Cloud** з потрібним форматом запитів. Локальний сервер не потрібен |
| Службовий акаунт Vertex AI | Відкрийте **Інші способи**, знайдіть **Vertex AI** та виберіть [сервісний акаунт JSON](clients.md#сервісний-акаунт-google-cloud-для-vertex-ai). Перевірте проєкт, адресу й права перед підтвердженням |
| OpenRouter або Hugging Face | Ключ API або [вхід через браузер](../identity/README.md) |
| OpenCode Go чи Console | Виберіть окремий варіант для потрібного протоколу. Звірте [план](https://opencode.ai/docs/console/go/) та [доступні моделі](https://opencode.ai/docs/console/models/) |
| Ключ Command Code | Для GPT і відкритих моделей почніть із **Command Code · Responses** чи **Chat**. Для Claude виберіть **Messages**. Потрібен ідентифікатор розмови |
| Ключ Meta Model API | Виберіть **Meta Model API** у форматі Responses, Chat або Messages. У всіх трьох випадках сервер використовує окремий ключ Meta |
| Ключ Tencent TokenHub | Виберіть регіон, у якому видано ключ. Доступні окремі налаштування для Сінгапуру й Китаю |
| Ключ xAI, Kimi, DeepSeek чи іншого сервісу | Відкрийте **«Інші способи» → «Ключ API»**, знайдіть сервіс і звірте адресу й назву моделі |
| Власний сервер | Виберіть **«Свій API · Responses»** або **«Свій API · Chat Completions»**. Використовуйте HTTPS. На `127.0.0.1` допускається HTTP |
| Локальна модель | Виберіть Ollama, LM Studio, llama.cpp чи інший сумісний сервер, запустіть його окремо й укажіть фактичний порт і модель |

Повний перелік підказок зберігається в [catalog.blood](../core/catalog.blood). Подивитися поточні дані у своїй збірці можна з PowerShell 7.

```powershell
$cli = '.\target\blood\Release\CarteLink-CLI.exe'
$catalog = (& $cli catalog | ConvertFrom-Json).snapshot.presets
$catalog | Select-Object id, name, kind, base, model
```

Каталог — набір редагованих варіантів. У конкретному регіоні, тарифі або проєкті адреса й модель можуть відрізнятися. Деякі адреси містять місця для власного ідентифікатора. Заповніть їх, звірте домен і лише тоді вставляйте ключ. Наявність запису в каталозі не засвідчує проходження платного запиту.

Якщо у формі є кнопка **Відкритий список**, для перегляду моделей ключ не потрібен. Це працює лише для точних адрес у шаблонах OpenCode Console, OpenCode Go, Command Code та OpenRouter. На інших адресах натискання **Запитати список** надішле введений ключ для авторизації. Остаточний доступ підтверджує окрема перевірка моделі.

### Адреса та модель для хмарного API

- **Azure**. Введіть назву ресурсу або адресу. Для `team-east` CarteLink складе `https://team-east.openai.azure.com/openai/v1`. Скопіюйте назву [розгортання](https://learn.microsoft.com/en-us/azure/ai-foundry/openai/how-to/responses) з Microsoft Foundry. Вона може відрізнятися від публічної назви моделі.
- **Bedrock**. Введіть регіон, наприклад `us-west-2`, або повну [адресу API](https://docs.aws.amazon.com/bedrock/latest/userguide/inference-responses-api.html). Для [Runtime введіть ID вручну, а для Mantle можна запитати список](https://docs.aws.amazon.com/bedrock/latest/userguide/models-get-info.html). Зверніть увагу на регіони обробки даних, якщо модель починається з `global.`. [Короткостроковий ключ Bedrock](https://docs.aws.amazon.com/bedrock/latest/userguide/api-keys.html) діє лише в одному регіоні. Після завершення строку дії оновіть його в картці акаунта.
- **Cloudflare Workers AI**. Скопіюйте [Account ID](https://developers.cloudflare.com/fundamentals/account/find-account-and-zone-ids/) з панелі Cloudflare. Адресу CarteLink підставить сам. [Знайдіть або створіть токен із доступом до Workers AI](https://developers.cloudflare.com/workers-ai/get-started/rest-api/). Дія «Запитати список» запитує [текстові моделі](https://developers.cloudflare.com/api/ai/models/methods/list/) у цьому акаунті.
- **Databricks**. Для робочого простору на AWS введіть його коротку назву або [адресу](https://docs.databricks.com/aws/en/workspace/workspace-details/). Дія «Запитати список» показує [точки доступу](https://docs.databricks.com/api/workspace/servingendpoints/list), призначені для чатів. Якщо потрібної назви немає, скопіюйте її з вашого робочого простору.
- **Ollama**. Для прямого виклику [хмарного API](https://docs.ollama.com/api/authentication) використовуйте `https://ollama.com/v1` і ключ. Наприклад, укажіть `gemma4:31b`. Для [Responses](https://docs.ollama.com/api/openai-responses) клієнт передає історію в кожному запиті. Щоб працювати через встановлений на комп’ютері Ollama, виберіть окремий варіант **Ollama (локально)**.

### OpenCode Console та Go

Виберіть той самий план, що й у кабінеті. Далі виберіть формат **Chat**, **Responses**, **Messages** або **Gemini**. Моделі залежать і від плану, і від формату. Наприклад, модель `qwen3.8-max` у каталозі Go може бути у **Messages**, навіть якщо у Console вона є у **Chat**.

CarteLink відбирає моделі за типом, адресою та підтримуваним методом. Він пропускає безкоштовні моделі для чату, для яких [потрібен офіційний клієнт OpenCode](https://opencode.ai/docs/console/models/). Із [каталогу OpenRouter](https://openrouter.ai/api/v1/models) у список потрапляють моделі, здатні відповідати текстом.

### Command Code

Потрібен [доступ до Provider API](https://commandcode.ai/docs/provider). Тариф Go не включає API. У каталогах Command Code є сервісні моделі й окремі маршрути для чату. CarteLink читає `supported_endpoints` і відбирає моделі для вибраного варіанта. Наприклад, Claude використовує `/messages`.

Codex CLI та OpenCode надсилають ідентифікатор діалогу автоматично. Для власного клієнта задайте `CommandCode-Session-Id`. Використовуйте одне значення для всієї розмови та нове для кожної наступної. CarteLink формує окремий стабільний ідентифікатор для акаунта. Початковий заголовок не пересилається. Без ідентифікатора запит до Command Code зупиняється до списання спроби.

### Нові адреси та моделі

Підказки застосовуються до нових записів. Зміна каталогу не перенаправляє ваш наявний ключ. Для іншої адреси знадобиться знову ввести ключ.

- [Meta Model API](https://dev.meta.ai/docs/quickstart) використовує `https://api.meta.ai/v1` і модель `muse-spark-1.3`. Для [Messages](https://dev.meta.ai/docs/protocols/messages) ключ передається як Bearer.
- [Grok](https://docs.grok.com/developers/quickstart) використовує `https://api.grok.com/v1`. Для DeepSeek дивіться [актуальні назви](https://api-docs.deepseek.com/quick_start/pricing/).
- [MiniMax](https://platform.minimax.io/docs/api-reference/text-openai-api) має окрему адресу для американського розміщення. Звірте тариф і підтримувані моделі.
- [Tencent TokenHub](https://cloud.tencent.com/document/product/1823/130078) має регіональні адреси та список моделей за `/v1/models`.
- [GitHub Models](https://docs.github.com/en/github-models) закрито 30 липня 2026 року. Застарілої підказки немає у версії 4.

### Як розрізнити Kimi Code і Moonshot

Для особистої роботи з кодом можна вказати ключ зі своєї [консолі Kimi Code](https://www.kimi.ai/code/console). Виберіть **Kimi Code · Responses** для Codex, **Kimi Code · Chat** для Chat Completions або **Kimi Code · Messages** для Messages. Усі три варіанти використовують міжнародну адресу `https://api.kimi.ai/coding/v1`. Вибір моделі й доступ залежать від [умов Kimi Code](https://www.kimi.com/code/docs/en/). CarteLink ідентифікує себе під власною назвою. Не підміняйте назву клієнта.

Для окремо оплачуваного API [платформи Kimi](https://platform.kimi.ai/) виберіть **Kimi · Moonshot** і ключ платформи. Перед підтвердженням перевірте адресу. Підписка Kimi Code та баланс платформи обліковуються окремо.

Для DeepSeek, Kimi API та OpenRouter можна [перевірити залишок або витрати ключа](usage.md#як-перевірити-залишок-у-сервісі) у картці акаунта.

## Як уникнути плутанини з ключами

- **Ключ провайдера** видає зовнішній сервіс. Додайте його один раз до зашифрованого профілю CarteLink.
- **Спільний ключ CarteLink** використовують підключені клієнти для локальної черги. Ключ видається самому застосунку й міститься в налаштуваннях клієнтів.
- **Окремий ключ CarteLink** створюється в картці акаунта. Запити цього ключа не потраплять до інших акаунтів, навіть за автоматичної ротації. [Як підключити вручну](usage.md).

Під час редагування адреси CarteLink вимагає ввести ключ повторно. Це захищає від ненавмисного надсилання старого ключа іншому серверу. Якщо адреса лишилася тією самою, порожнє поле під час редагування означає, що попередній ключ слід залишити.

## Що переходить із CarteLink 3

Виберіть **Ще → Акаунти → Імпорт із версії 3**. Підтримано статичні ключі з розпізнаного JSON-профілю та YAML-конфігурації під керуванням CarteLink 3. Імпорт перевіряє джерело перед підтвердженням, пропускає дублікати й додає записи вимкненими. [Докладна інструкція](clients.md).

| Категорія | Стан у 4.0 |
| --- | --- |
| Статичні ключі та власні адреси | Вибірковий імпорт із підтриманих форматів. Перевірте модель й увімкніть записи окремо |
| Сеанси ChatGPT та Google | Вхід заново. Кеші авторизації версії 3 не копіюються. Для ChatGPT є окремі входи в Codex CLI та OpenCode. Для Google виберіть відповідну програму в розділі «Підписки» |
| Vertex AI | Вхід через власний Desktop OAuth-клієнт Google Cloud або окреме підключення оригінального JSON сервісного акаунта. Під час зміни ключа виберіть оновлення в картці наявного акаунта |
| Ключі, видані локальним сервером 3.x | Створіть нове підключення, за потреби окремий ключ у картці акаунта |
| Claude, Kimi, xAI, Devin, Kiro | У «Підписках» доступний новий вхід через Claude Code, Kimi Code CLI, Grok Build, Devin CLI та Kiro CLI відповідно |
| Meta | Для Meta Model API потрібний окремий ключ. Вхід через особистий акаунт Meta не перенесено |
| [GitHub Copilot CLI, Kimi Code CLI 2](clients.md#copilot-cli-та-kimi-code-cli) | Обидві програми можна підключити до ваших акаунтів API. У Copilot CLI виберіть модель CarteLink через `/model`. Підписка GitHub Copilot не надає ключа для черги CarteLink |
| Cursor, WorkBuddy та інші розширення | Старі плагіни й кеші входу не завантажуються. Доступ до сумісного API потребує окремого дозволу сервісу |
| Теми, плаваючий перемикач, історія, правила й розширення 3.x | Не переносяться. Доступні окремі черги програм, спільна черга та власний ключ акаунта |

Для перенесення користуйтеся лише власними акаунтами й правами, які надає провайдер. Не вставляйте файли браузерних сесій, паролі або коди відновлення в поле ключа. Для Claude Code [правила Anthropic](https://code.claude.com/docs/en/legal-and-compliance) розрізняють доступ стороннього застосунку й використання облікових даних у власних продуктах.
