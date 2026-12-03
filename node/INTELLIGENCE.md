# Интеллект Искры для приложения ЭПС

Приложение может поручить Искре анализ текста или документа и получить текст,
файл либо JSON по своей схеме. Для приложения, опубликованного в Искре,
используйте `@iskra/apps`: серверный runtime приложения подтверждает приложение,
а подписанная identity текущего запроса — посетителя или гостя. Плательщика
выбирают настройки приложения: посетитель, текущий владелец или API-ключ. Установка SDK и
сборка приложения описаны в [README](README.md).
Для обычного анализа достаточно задания в `message`; отдельный навык не нужен.

## Запуск задачи

В серверном обработчике возьмите `request` входящего HTTP-запроса.
`actionKey` — UUID действия, созданный браузером один раз и сохранённый для
повтора того же запроса. Пользователь открывает приложение через Искру.

```ts
import { IskraClient, verifyAppIdentity } from "@iskra/apps";

const apiUrl = process.env.ISKRA_API_URL;
const appId = process.env.APP_ID;
const token = request.headers.get("X-Iskra-Identity");
if (!apiUrl || !appId || !token) throw new Error("Нет среды или сессии Искры");
await verifyAppIdentity(token, { appId, apiUrl });
// SDK берёт ISKRA_APP_TOKEN из серверной среды, а token передаёт отдельно.
const iskra = new IskraClient({ apiUrl, token });

const started = await iskra.startRun({
  message: "Проанализируй заявку: требуется заменить насос. Дай краткое резюме и следующие действия.",
  response_format: {
    type: "json_schema",
    json_schema: {
      type: "object",
      properties: { summary: { type: "string" }, actions: { type: "array", items: { type: "string" } } },
      required: ["summary", "actions"],
      additionalProperties: false,
    },
  },
}, { idempotencyKey: actionKey });
// Верните started.runId браузеру сразу; агент работает асинхронно.
```

При каждом запросе браузера о состоянии создавайте клиент с **новым входящим**
`X-Iskra-Identity` и вызывайте `iskra.getRun(runId)`. При `completed` JSON
находится в `result.output`, исходный ответ — в `result.answer`. Обрабатывайте
также `failed`, `cancelled`, `interaction_required` и `error`; `queued` и
`running` означают, что нужно опросить снова. JWT живёт до пяти минут: храните
`runId`, а токен используйте только на сервере в рамках текущего запроса.
Публичное приложение получает подписанного гостя тем же заголовком.
`verifyAppIdentity` возвращает `kind: "guest"` и случайный subject либо
`kind: "viewer"` с проверенным профилем. Сохраняйте identity инициатора при
повторе и опросе: расходы одного плательщика не объединяют доступ посетителей.
Публичные и фоновые задачи используют оплату владельцем или API-ключом.

Для задачи по расписанию создавайте клиент на сервере без visitor token:

```ts
const background = new IskraClient({ apiUrl: process.env.ISKRA_API_URL! });
await background.startRun({ message: "Подготовь ежедневный отчёт" }, {
  idempotencyKey: `daily-report:${date}`,
});
```

Для короткой задачи есть синхронный `iskra.run(body, { idempotencyKey })`.

## Документы и навыки

PDF загрузите серверным multipart-запросом на
`${apiUrl}/api/v1/chat/files` с `Authorization: Bearer ${process.env.ISKRA_APP_TOKEN}`
и `X-Iskra-Identity: ${token}` для текущего инициатора; часть формы
называется `file` и содержит имя файла. В `startRun` передайте полученный
`conversation_id` и `files: [{ id: uploaded.files[0].id }]` вместе с заданием.
У `@iskra/apps` отдельного upload-метода пока нет. `json_schema` содержит саму
схему, без обёртки `{ name, schema }`. Нужные поля опишите также в задании:
приведение ответа к схеме выполняется после работы агента.

Так устроено распознавание в **приложении «Накладные ЦБО»**. Чатовый навык ЦБО
имеет отдельные интеграции и настройки. App-прогон получает работу с файлами
и документами; навыки доступны только по серверному allowlist точных версий
`APPS_HEADLESS_SKILL_ALLOWLIST`. Возможности навыка ограничены
artifact/files/LLM/log/now/progress/random/run-files. HTTP-интеграции и секреты
навыков, веб-поиск, Память и контекст проекта в app-прогон не входят.
Интеграции приложения выполняйте его серверным кодом с объявленными слотами
секретов. Новые приложения и черновики получают сетевой режим `public`:
доступны публичные HTTP(S)-сервисы через штатный прокси. Владелец приложения
или администратор его организации может включить «Ограничить внешние
подключения»: в режиме `restricted` используются `network.allowed_hosts`
(домены и их поддомены), а пустой список закрывает внешний доступ. В `public`
сохранённый список остаётся неактивным. При отказе внешнего запроса проверьте
сохранённый режим и домен сервиса в настройках приложения. Доступ к приватным
адресам и защищённым инфраструктурным endpoints закрыт в обоих режимах;
сетевые настройки сохраняют прежнюю авторизацию API Искры и внешних сервисов.

## Если вызов не работает

| Симптом | Следующий шаг |
| --- | --- |
| `ENOTFOUND` / `EAI_AGAIN` для `iskra-api`, отказ соединения | Администратору проверить сеть Apps NODE → ingress → CORE и `NO_PROXY`. Берите `ISKRA_API_URL` из среды; `/healthz` приложения не проверяет этот путь. |
| `401 app_unauthorized` | Проверить серверный runtime token и свежую signed identity текущего запроса. |
| `public_billing_required`, `viewer_required` | Выбрать оплату владельцем или API-ключом для публичных и фоновых задач. |
| `invalid_billing_key`, `billing_key_unavailable`, `payer_unavailable` | Проверить сохранённый ключ и доступность выбранного профиля оплаты. |
| `402 billing_reservation_denied`, `409 app_run_mt_exhausted`, `429 app_*_exhausted` | Проверить баланс профиля/организации и четыре квоты приложения: `daily_runs`, `daily_mt`, `max_run_mt`, `max_concurrent_runs`. |
| `404` на каталогах навыков, Памяти или `/v1` | Использовать разрешённые app-маршруты chat/files/runs; API зрителя ограничен. |
| `503 app_auth_unavailable` / `billing_unavailable` | Администратору проверить зависимости авторизации и биллинга. |

**Если ЭПС размещено вне Искры:** используйте
[API SDK](https://github.com/iskradevs/apisdk), публичный HTTPS-адрес контура
и пользовательский ключ `isk_` со scope `chat:run`; для навыков добавьте
`skills:run`, для файлов — `files:write`/`files:read`. Выбирайте доступный
настроенный навык через каталог и `iskra_exec.skills`, включая обязательные
bundles. Этот маршрут имеет другой контракт авторизации; служебный
`iskra-api` относится к приложениям внутри Искры.

## Общие данные Apps: AppBridge

Для серверного App→App используйте runtime credential SDK и UUID:

```ts
const iskra = new IskraClient({ apiUrl: process.env.ISKRA_API_URL! });
const crm = iskra.apps(crmAppId, { apiVersion: "1" });
const methods = await crm.methods.list({ limit: 20 });
const method = await crm.method("clients.list").describe();
const page = await crm.method("clients.list").call({ limit: 100 });
```

Владелец App-потребителя выдаёт точную связь через `apps_api` в обычном
приватном чате. Private App подключает свои API и чужие API с `manifest.api` +
`access=org` той же ненулевой организации. Org App подключает только org API
своей организации, включая API своего автора; его private-цель закрыта.
Публикация цели `api` + `org` открывает все объявленные методы организации,
включая write, и выражает согласие владельца цели один раз. Права App-потребителя
ограничены выбранными методами связи; новый метод автоматически в неё не входит.
Runtime-каталог показывает только подключённые API. Viewer token не заменяет
runtime credential.

Сотрудник из своего обычного приватного чата обнаруживает и вызывает собственные
и опубликованные org API своей организации; управляет связями своих потребителей.
Ключ `apps:describe` видит те же API только как metadata. Исходники, настройки,
секреты и управление чужим App публикацией не передаются. Чужая private-цель,
другая организация и личный профиль сохраняют границу, включая admin.
Public/group/invited App-потребители и shared/Space/public-link/headless чаты
нового допуска не получают. Любая смена аудитории атомарно удаляет исходящие
связи App; вход/выход org дополнительно удаляет входящие. Собственные входящие
при non-org сменах сохраняются. Передача владельца удаляет все incident связи;
возврат настроек отозванные разрешения не восстанавливает.

`actor_ref` в signed invocation обозначает сотрудника/App, а `owner_profile_id` —
владельца цели; они могут различаться. CORE проверяет живость и членство,
SDK проверяет подпись и claims. Для вызова org API коллеги из чата цель
перепубликуется с SDK >=0.1.6. Bundle 0.1.5 отклоняет разные actor/owner;
номер SDK в исходниках не означает публикацию публичного релиза.
В `apps_api.list_apps` можно передать `query`: буквальную часть названия
до 160 символов, без учёта регистра. Фильтр применяется до пагинации.
Записи каталога содержат `openapi_url` — относительный адрес канонического
описания в CORE. Его чтение проходит обычную проверку `apps:describe`;
сама ссылка не расширяет связь App-потребителя.
`runtime_available` учитывает последний отчёт NODE: App активен, экземпляр
работает и его версия совпадает с активной. Отсутствующий или аварийный
экземпляр даёт false; это состояние отчёта, а не проверка сети при каждом
чтении каталога. Окончательный результат определяет сам вызов метода.

Для write сохраните action UUID и передайте `idempotencyKey`; при неизвестном
исходе используйте `AppsAPIError.retry()` либо повторите исходный payload с тем
же ключом. `retry()` удерживает закрытые исходные bytes и заново авторизуется.
В этих bytes сохраняется также исходный `request_id`; ключ действия
остаётся отдельным идентификатором SQLite-дедупликации.
Другие аргументы с тем же ключом конфликтуют. Автоматического повтора нет.

Свой API задаётся один раз в `defineAppApi({apiVersion:"1",title,schemas,methods})`:
summary/description, inputSchema/outputSchema, effect и handler. `api.mount`
подключает fixed routes, статический OpenAPI формируется тем же registry.
Обязательные title, summary, description, resultDescription и описания errors
содержат хотя бы один символ вне Unicode White_Space; для необязательных
resultDescription/errors это правило действует при их передаче. SDK и CORE
проверяют одинаковые ограничения, длина считается в Unicode-символах.
Для локальной ссылки на boolean-схему оставляйте `$ref` единственным полем
узла. Ограничения рядом с `$ref` задавайте через объектную модель: такую
форму одинаково принимают SDK и CORE OpenAPI parser.
`api.router` получает appId, apiUrl, manifestPath и для write один database от
`openAppApiDatabase`; предметный код использует этот же объект. Read может
быть async, write callback синхронный; revision проверяется внутри callback.
Базу размещайте в `/data` через `appDataPath`, объявив SQLite в manifest.
SDK проверяет вход и результат до commit. Подробный рабочий пример:
[CRM и договоры](examples/shared-directory/README.md).

При HTTP 400 `invalid_args` ошибка `AppsAPIError.path` указывает поле аргументов,
например `/limit`. В ответе `apps_api` тот же путь находится в `params.path`.
Это JSON Pointer длиной до 256 Unicode-символов. Некорректный, слишком длинный
путь или путь с управляющими символами опускается; значения аргументов,
стек и произвольные диагностические детали не передаются.
