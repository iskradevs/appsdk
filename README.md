# Искра Apps SDK

SDK и CLI `@iskra/apps` для создания приложений Искры на Node.js 24.15+ в ветке 24
или Node.js 26.15+ в ветке 26 с npm 12.2.1. Включает TypeScript, проверку viewer
identity, служебный API, SQLite-примеры, оформление и сборку ZIP.

Preview **0.1.8** включает Hono 5.0.1 и TypeScript 7.0.2.
Для вызова AppBridge по ручному API-ключу
пересоберите и перепубликуйте целевое приложение с SDK 0.1.7 или новее.
Пакет включает Node.js helper `@iskra/apps/deploy`.

Возьмите проверенный tarball 0.1.8 или соберите его из ревизии, где
`node/package.json` указывает версию 0.1.8. Когда выпуск опубликован, пакет и его
SHA256 доступны на странице релизов. [GitHub Releases](https://github.com/iskradevs/appsdk/releases)

```bash
npm init -y
npm install /path/to/iskra-apps-0.1.8.tgz
npx iskra-app init --name my-app --path ./my-app --layout form --style iskra
npx iskra-app check --path ./my-app
npx iskra-app pack --path ./my-app --output ./my-app.zip --closed
npx iskra-app source-pack --path ./my-app --output ./my-app-source.zip
```

Для установки по HTTPS-ссылке на tarball задайте в npm 12
`allow-remote=root`. Настройка хранится в `.npmrc` проекта и применяется
при последующих `npm install` и `npm ci`.

Заготовки разделяют серверный запуск, маршруты, HTML экранов и данные на
модули в `src/`; браузерный JavaScript хранится в `static/`. SDK собирает их
в runtime ZIP во временном каталоге. `publish --path` автоматически готовит
runtime и source ZIP, проверяет `/api/openapi.json` и отправляет пару.
Для готовых архивов используйте `publish --bundle my-app.zip --source my-app-source.zip`.
`pack` и `publish` очищают свои временные сборки, поэтому
рабочий проект содержит одну авторскую копию исходников и `app.json`.
Передайте своему агенту ссылку на этот README и
[авторские инструкции](node/authoring/INSTRUCTIONS.md), чтобы он использовал
те же команды, примеры и контракт приложения.

Руководство по среде исполнения, авторизации и CLI — [node/README.md](node/README.md).
Создание и обновление приложения внешним агентом по API-ключу —
[инструкция по развёртыванию](node/DEPLOYMENT.md): готовая команда
`iskra-app publish`, загрузка ZIP через HTTP и проверка результата.
Анализ документов, JSON-результаты, права и диагностика —
[короткая инструкция для ЭПС](node/INTELLIGENCE.md).
[Примеры](node/examples/) и [авторские инструкции](node/authoring/INSTRUCTIONS.md)
входят в пакет. [Manifest schema](manifest/schema.json) — контракт публикуемого
приложения.

Проверьте исходники и соберите пакет из каталога `node` на нужной ревизии.

```bash
git clone https://github.com/iskradevs/appsdk.git
cd appsdk/node
npm ci
npm test
npm pack
```

Этот репозиторий содержит проверенную копию allowlisted SDK source. Разработка
ведётся в основном репозитории Искры; `SOURCE_REVISION` связывает публикацию с
полным committed source SHA. Срок rollout указан отдельно в релизе платформы.
MIT — [LICENSE](LICENSE).

Минимальный серверный контракт публикации — required binary `bundle` и `source`
в multipart schema выбранной create/version operation `/api/openapi.json`.
Старая или недоступная установка даёт `source_contract_unavailable` до POST.
Node.js helper импортируется из `@iskra/apps/deploy`; runtime — из `@iskra/apps`.
Скачивание source через сессию доступно текущему профилю владельца; отдельного
API-key source-read scope нет. Source ZIP до 2000 записей не гарантирует импорт
в чат с лимитом 1000 файлов (обычно доступны 997). Native HTTP принимает каждый
ZIP до 64 MiB; MCP — пару до 8 MiB decoded uploads и JSON arguments до 12 MiB.

Автоматическая/закрытая сборка использует фиксированный контракт SDK вместо
корневого/родительского tsconfig и package type. Авторские side effects
сохраняются; directory metadata входит в `src`, ссылки через непакуемый корень
или исключённые каталоги дают `source_project_incomplete`. Восстанавливайте
source ZIP тем же SDK и `pack --closed`; детали — в [авторских инструкциях](node/authoring/INSTRUCTIONS.md).
