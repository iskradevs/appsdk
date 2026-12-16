# Развёртывание приложения внешним агентом

Эта инструкция — вход в Apps SDK для агента, который работает вне чата Искры.
Команда `iskra-app publish` создаёт или обновляет приложение через API и
ожидает результат проверки. Автору достаточно обычного API-ключа с
`apps:publish`; роль администратора не требуется.

## Подготовка

Для Apps SDK 0.1.9 нужны Node.js 24.15+ в ветке 24 или Node.js 26.15+ в ветке 26,
npm 12.2.3 и установка Искры с обязательными runtime и source ZIP в контракте
публикации. В выбранной
create/version operation в `GET /api/openapi.json` оба поля `bundle` и `source`
обязательны и имеют тип binary.

В новом проекте установите проверенный tarball. Команды сборки из исходников
есть в [руководстве Apps SDK](README.md#установка-и-первое-приложение).

```bash
npm init -y
npm install /path/to/iskra-apps-0.1.9.tgz
```

Для вызова org API коллеги из приватного чата целевое приложение нужно
пересобрать и перепубликовать с SDK 0.1.6 или новее.

В Искре пользователь выбирает личный профиль или профиль организации,
открывает **Настройки → API-ключи** и явно включает `apps:publish`.
Можно выдать ключ только с этим правом или вместе с другими правами Искры.
Токен показывается один раз. Операции выполняются в профиле ключа с его
текущими правами; владельцем нового приложения становится этот профиль.

Передайте окружению агента:

| Переменная | Значение |
|---|---|
| `ISKRA_API_URL` | Публичный URL установки, например `https://iskra.example`, без `/api/v1` |
| `ISKRA_API_KEY` | Токен `isk_…` с правом `apps:publish` |

Платформа должна включать Apps runtime и headless API и разрешать
`apps:publish`. Для режима public применяется текущее право внешней
публикации профиля. Ключ подчиняется этому праву.

Сохраняйте авторский ключ в окружении разработчика. Работающее приложение
использует identity зрителя и объявленные слоты секретов. Служебный
`ISKRA_API_URL` внутри runtime имеет другое назначение: это адрес API для
самого приложения.

## Создать приложение

Начните с готового примера и общего
[контракта разработки](authoring/INSTRUCTIONS.md). Во внешней среде
используйте CLI и HTTP; инструменты авторинга чата доступны внутри Искры.

```bash
npx iskra-app init --name my-app --path ./my-app --layout form --style iskra
npx iskra-app check --path ./my-app
npx iskra-app publish --closed --path ./my-app
```

Перед публикацией выберите `access` в `my-app/app.json`: `private` для
владельца, `org` для организации или `public` для внешнего доступа.
Для личного профиля org при создании приводится к private.
Если App объявляет `api` и публикуется с `org`, это открывает все объявленные
read/write-методы сотрудникам этой организации. Автор проверяет набор методов
до публикации; исходники, настройки и секреты публикацией API не передаются.
Владелец App-потребителя выбирает точные методы связи в приватном чате через
`apps_api` или прямой операцией с `apps:connections_manage`. Для методов связи
ключу дополнительно нужны права на их фактические эффекты. `apps:describe`
открывает описания своих и опубликованных org API своей организации.
Для исполнения ручным ключом явно выдайте `apps:data_read` или
`apps:data_write` и убедитесь, что активная версия цели опубликована с
Apps SDK 0.1.7 или новее. Любая смена аудитории атомарно отзывает исходящие
связи App; вход/выход org — дополнительно входящие. Собственные входящие связи
при non-org сменах сохраняются. Передача владельца отзывает все incident связи;
возврат настроек отозванные связи не восстанавливает.

`publish --closed` собирает runtime и авторские исходники и отправляет оба ZIP в
`POST /api/v1/apps?activate=true`. После успешной пробы и активации CLI
выдаёт JSON:

```json
{
  "appId": "UUID приложения",
  "version": "0.1.0",
  "state": "ready",
  "currentVersion": "0.1.0",
  "activated": true,
  "viewerBaseUrl": "https://my-app.apps.example/"
}
```

Сохраните `appId` и `version`. Поле `viewerBaseUrl` присутствует, когда
установка настроила вход зрителя; используйте этот адрес для открытия
приложения. Карточка управления находится в Искре по пути `/apps/<appId>`.

## Отправить именно проверенный ZIP

Обычный `publish --path` собирает проект заново. Чтобы проверить и отправить
одни и те же артефакты, сначала соберите оба ZIP:

```bash
npx iskra-app pack --closed --path ./my-app --output ./my-app.zip
npx iskra-app source-pack --path ./my-app --output ./my-app-source.zip
```

Распакуйте ZIP во временный каталог и запустите `node server.js` из этого
каталога. Задайте APP_BASE_PATH и DATA_DIR для локального сценария.
Проверьте `/healthz`, корень приложения со слэшем, static и основной
пользовательский путь. После проверки остановите процесс и отправьте тот
же файл:

```bash
npx iskra-app publish --bundle ./my-app.zip --source ./my-app-source.zip
```

`--bundle` требует `--source` и загружает байты обоих файлов без пересборки; сочетается с `--app-id`,
`--no-activate` и `--api-url`. Выберите либо `--bundle`, либо сборку проекта
через `--path` и `--closed`. В path-режиме source берётся автоматически:
явный `--source` конфликтует с этим режимом. Временная пара удаляется при успехе
и ошибке; авторские файлы и переданные ZIP сохраняются. `--output` в path-режиме
дополнительно сохраняет runtime ZIP.

`source-pack` и автоматический publish проверяют авторские inputs по графу
esbuild и фактическим файлам будущего source ZIP (`app.json`, `src/**`, `static/**`).
Исключения `.env*`, `.iskra-build` и `node_modules` действуют на любой глубине.
`source_project_incomplete` указывает потерянный модуль: перенесите его в `src`
и повторите сборку. Node builtins и доверенный набор SDK остаются доступны.
Закрытая сборка и автоматический путь применяют `tsconfigRaw: {}` и Node 24:
корневой/родительский tsconfig не задаёт трансформацию, авторские side effects
сохраняются, package type окружения не меняет ESM/CommonJS разбор авторских
модулей. При необходимости задайте вид модуля расширением `.mts`/`.mjs` или
`.cts`/`.cjs`. Доверенные пакеты SDK сохраняют свои metadata.
Directory import использует штатный resolver esbuild; его путь остаётся
в архивируемом дереве. Обращение к корневому/исключённому каталогу или root
symlink даёт `source_project_incomplete`, в том числе при package main,
указывающем обратно в src. `src/library/package.json` поддерживается и пакуется.
Восстанавливайте source ZIP тем же SDK через `pack --closed`.
Готовую чужую пару helper не пересобирает и dependency closure её opaque ZIP
не доказывает; сервер проверяет формат, лимиты, манифесты и известные секреты.

## Использовать Node.js helper

```typescript
import { publishApp } from "@iskra/apps/deploy";

const result = await publishApp("./my-app.zip", "./my-app-source.zip", {
  apiUrl: process.env.ISKRA_API_URL!,
  apiKey: process.env.ISKRA_API_KEY!,
  // appId: "UUID существующего приложения",
});
```

Source — обязательный аргумент, принимающий путь, Blob или Uint8Array, как runtime.
Entrypoint `@iskra/apps/deploy` предназначен для Node.js; приложение использует
runtime entrypoint `@iskra/apps`, не загружающий build-only зависимости.

CLI и helper до mutation POST читают `/api/openapi.json` на настроенной базе.
Локальные `$ref` разрешаются внутри документа; внешняя/неразрешимая ссылка,
старый необязательный source, неизвестная operation, 404, невалидный или
недоступный discovery дают `source_contract_unavailable`. POST при этом не
отправляется. Обновите установку или проверьте URL; servers из discovery не
меняют адрес отправки ключа. Один timeout охватывает discovery, POST и polling;
постоянного кэша совместимости нет.

## Обновить приложение

Измените авторские `src/**`, `static/**` и увеличьте `version` в `app.json`.
Передайте прежний UUID:

```bash
npx iskra-app publish --closed --path ./my-app --app-id "$APP_ID"
# Или после отдельной проверки ZIP:
npx iskra-app publish --bundle ./my-app.zip --source ./my-app-source.zip --app-id "$APP_ID"
```

CLI использует `POST /api/v1/apps/<id>/versions?activate=true`. Укажите
`--expected-base-version 1.0.0`, чтобы сервер сверил версию, с которой вы
начали правку. Если версия уже поменялась, сервер вернёт
`409 conflict_current_version`. Без флага сервер запоминает текущую версию
при резервировании загрузки. Если во время пробы текущая версия сменится,
кандидат сохранится без автоактивации. UUID и данные в `/data` сохраняются.
Цель обновления определяется UUID, даже если адрес переименован.

Версии неизменяемы: занятый номер возвращает `409 version_exists`.
Исправление кода отправляйте следующим номером в то же приложение.
Для подготовки без переключения добавьте `--no-activate`; готовую версию
можно позднее активировать в карточке приложения.

## Изменить доступ

Режим существующего приложения меняется отдельной операцией:

```bash
npx iskra-app access --app-id "$APP_ID" --access private
npx iskra-app access --app-id "$APP_ID" --access org
npx iskra-app access --app-id "$APP_ID" --access public
```

Команда делает `PATCH /api/v1/apps/<id>/access` с JSON
`{"access":"private|org|public"}` и возвращает HTTP DTO с `id`, `access`
и текущей версией, если она есть. API доступен владельцу приложения.
Для org нужен профиль организации; для public — разрешённая внешняя
публикация, готовая текущая версия и оплата ИИ владельцем или API-ключом.
Первую публикацию создавайте с `private` или `org`; перед включением `public`
выберите оплату в карточке приложения. Группа и приглашённые пользователи
также настраиваются в карточке. Изменение `access` в ZIP при обновлении
не меняет режим реестра: используйте эту команду.

## Дождаться конкретного результата

При включённом runtime POST возвращает `202` и `state=probing`: ZIP принят,
проверка ещё выполняется. `publish` опрашивает точную принятую версию.
Для продолжения проверки или разового чтения используйте:

```bash
npx iskra-app status --app-id "$APP_ID" --version "$APP_VERSION"
```

`status` делает один GET и возвращает HTTP DTO без переименования полей:

| Поле ответа | Действие агента |
|---|---|
| `publication.state=pending`, probe_error отсутствует | Продолжить ограниченный по времени опрос с паузой |
| `publication.probe_error` заполнен | Показать причину, исправить приложение, отправить следующий номер |
| `publication.state=ready` или `pruned` | Прочитать сохранённый `publication.outcome` |
| `outcome=activated` | Запрошенная публикация была активирована |
| `outcome=not_requested` | Версия подготовлена без запроса активации |
| `outcome=not_activated` | Версия готова, запрошенная активация не выполнена |

При истечении ожидания после 202 `publish` возвращает `state=probing`,
appId и version. Продолжайте `status`, сохранив эти идентификаторы.
`ready_not_active` означает готовую версию с невыполненной запрошенной
активацией, например после отзыва права public во время подготовки.
После восстановления права пользователь может активировать её в карточке.

Outcome относится к конкретной публикации. `current_version` показывает
нынешний указатель, который мог измениться другой публикацией.
`viewer_base_url` содержит настроенный адрес зрителя. Поле `status=active`
описывает реестр; состояние рабочего контейнера и его логи в ответ не входят.

## Использовать HTTP напрямую

Команды SDK используют те же публичные маршруты. Перед отправкой на неизвестную установку прочитайте
`GET "$ISKRA_API_URL/api/openapi.json"` и проверьте required binary `bundle` и
`source` в multipart schema выбранной operation, разрешая только локальные `$ref`.
При неизвестном/недоступном контракте сначала обновите установку или проверьте URL.
Для создания:

```bash
curl --fail-with-body --silent --show-error \
  "$ISKRA_API_URL/api/v1/apps?activate=true" \
  --header "Authorization: Bearer $ISKRA_API_KEY" \
  --form "bundle=@./my-app.zip" \
  --form "source=@./my-app-source.zip" \
  --form "title=Моё приложение"
```

Для обновления используйте `/api/v1/apps/$APP_ID/versions?activate=true`
с теми же multipart `bundle` и `source`. Content-Type с boundary выставляет HTTP-клиент.
`activate=true` применяется и при отсутствии query-параметра.
HTTP-ответ использует `id`, успешный ответ CLI `publish` — `appId`.

```bash
curl --fail-with-body --silent --show-error \
  "$ISKRA_API_URL/api/v1/apps/$APP_ID?version=$APP_VERSION" \
  --header "Authorization: Bearer $ISKRA_API_KEY"

curl --fail-with-body --silent --show-error --request PATCH \
  "$ISKRA_API_URL/api/v1/apps/$APP_ID/access" \
  --header "Authorization: Bearer $ISKRA_API_KEY" \
  --header "Content-Type: application/json" \
  --data '{"access":"private"}'
```

Native session/API-key HTTP принимает каждый ZIP до 64 MiB (суммарно до
128 MiB файлов и 4 MiB ограниченных накладных расходов формы). Публичная MCP
проекция имеет суммарный лимит decoded uploads 8 MiB, JSON arguments 12 MiB
и до 16 upload parts: пара 5 + 5 MiB требует native HTTP/CLI.
Source ZIP допускает 2000 записей и 256 MiB распакованных данных; импорт в чат
имеет отдельный бюджет 1000 файлов workspace (в новом чате обычно доступны 997).
Большой корректный архив сохраните и продолжите через SDK.

Текущий владелец может скачать авторский ZIP конкретной версии через свою
сессию или собственный ручной API-ключ с областью `apps:source_read`.
Используйте `GET /api/apps/{id}/versions/{version}/source` на контуре, где
включена эта область. Для старой версии без сохранённого архива API возвращает
ошибку `source_not_found`. Наличие двух ZIP не доказывает соответствие runtime
исходникам или воспроизводимость сборки.

## Обработать отказ

HTTP возвращает стандартный Problem с `status`, `code`, `action`,
`request_id` и `params`. `detail` остаётся пустым. Для ошибок ZIP и
манифеста читайте безопасные `params.reason`, `path`, `field`, `message`;
поля присутствуют, когда их удалось определить. Для синтаксической ошибки JSON
`params.offset` указывает позицию в байтах. Пример:

```json
{
  "status": 422,
  "code": "bundle_invalid",
  "detail": "",
  "request_id": "идентификатор запроса",
  "params": {
    "reason": "manifest_field_invalid",
    "path": "app.json",
    "field": "entry",
    "message": "Укажите server.js в поле entry файла app.json."
  }
}
```

| Код/статус | Действие |
|---|---|
| `source_required` | Передать непустой авторский source ZIP; публикация не начинается |
| `source_contract_unavailable` | Обновить установку или проверить URL; SDK не отправил POST |
| `source_project_incomplete` | Перенести указанный авторский модуль в src и повторить сборку |
| `422 source_invalid` / `secret_material` | Исправить авторский ZIP по диагностике сервера |
| `413 source_too_large` | Уменьшить source ZIP и проверить общий transport budget |
| `401 unauthorized` | Получить действующий ключ выбранного профиля |
| `403 scope_not_granted` | Выдать ключу apps:publish; required_scope приходит в params |
| `403 app_forbidden` | Проверить владение и UUID |
| `403 external_sharing_denied` | Восстановить право public либо выбрать внутренний режим |
| `409 slug_taken` | Выбрать другой адрес нового приложения |
| `409 version_exists` | Проверить прежний результат; для нового кода увеличить версию |
| `413` | Уменьшить объём; bundle-отказ содержит известные лимиты в params |
| `422 bundle_invalid` | Исправить нарушение по reason/path/field/message |
| `422 access_requires_org` | Выбрать private/public либо профиль организации |
| `422 public_billing_required` | Создать приложение с private/org и выбрать оплату владельцем или API-ключом в карточке перед включением public |
| `429` | Соблюсти лимит и Retry-After, если предоставлен |
| `503 bundle_storage_unavailable` | Проверить фактический исход и сообщить о недоступности хранения |

CLI возвращает ненулевой exit code и JSON в stdout: `app_api_error` для
HTTP-отказа, `app_publication_failed` для отказа принятой публикации.
В JSON сохраняются доступные `status`, `code`, `params`, `request_id`,
`detail`, `app_id` и `version`. stderr содержит краткое пояснение.
Ключ и заголовок Authorization в вывод не попадают.

При потере ответа на POST или неразбираемом успешном ответе CLI выдаёт
`app_publication_unknown`. Он сохраняет только известные идентификаторы
и автоматически не повторяет upload. Проверьте результат через `status`,
если UUID и версия известны; при первом создании UUID можно найти в разделе
«Приложения» Искры. После 202 продолжайте чтение уже принятой версии.

## Что передать пользователю

Сообщите UUID, версию, результат пробы и активации, режим доступа и ссылку
из `viewerBaseUrl`/`viewer_base_url`. При незавершённой проверке сохраните
идентификаторы для продолжения. При отказе приведите code, диагностические
params или probe_error и конкретный следующий шаг исправления.

## Публикация AppBridge API

В app.json укажите `"api":{"kind":"openapi-3.1"}` и подключите code-first
`defineAppApi` из SDK. Probe читает bounded OpenAPI 3.1.1 с фиксированного
`/__iskra_app_api/openapi.json`; снимок активируется только при поддержке
`app-api-v1` установленным NODE и доступном CORE signer/JWKS. Старые Apps
без api сохраняют обычную публикацию.

Для discovery внешнему разработчику нужен отдельно выданный `apps:describe`:
GET `/api/v1/apps/api-catalog`, `/api/v1/apps/{app_id}/api/methods`,
`/api/v1/apps/{app_id}/api/openapi.json`. В профиле ключа доступны собственные
API и опубликованные org API его текущей организации. Маршруты отклоняют
X-Iskra-Run-As и не исполняют методы, не выдают исходники, настройки или секреты. `apps:publish` отвечает за
публикацию кода и сам по себе не открывает этот каталог. Runtime credentials
берутся из серверной среды, не из внешнего developer key.

Для methods и openapi.json укажите query `api_version=1`; каталог Apps
использует `cursor`, `limit` и необязательный `query` без версии API.
`query` — буквальное вхождение в название, без учёта регистра, до 160
символов. Например, `GET /api/v1/apps/api-catalog?query=CRM&limit=20`.
Символы `%` и `_` в значении фильтра не являются шаблоном.

Каждая запись Apps содержит `openapi_url`, относительный адрес в CORE.
Разрешайте его относительно того же URL установки и используйте свой
ключ с `apps:describe`. Чтение ссылки не даёт исполнения методов.
`runtime_available` отражает последний принятый отчёт NODE: active App,
running экземпляр той же активной версии. При отсутствующем отчёте,
ошибке или другой версии это false; сохранённое описание остаётся доступным.
Успешный прежний отчёт не гарантирует доступность сети при следующем call.
