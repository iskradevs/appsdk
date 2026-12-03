# Fixture сценария Apps Stage F

Это воспроизводимый fixture для dev-сценария `apps`. Публикуйте его из личного
профиля `user1@test.invalid`: этот пользователь должен остаться владельцем
приложения `stage-f-demo` и иметь право внешней публикации для public-перехода.
Контур должен иметь включённые Apps runtime/viewer и разрешать popup для Искры.
Локально для отдельной задачи используйте
`./local/run dev --apps --stack <id> --port-base <свободная база> -d`:
платформа доступна на `http://iskra-<base>.localhost:<base>`, viewer — на
`https://apps.iskra-<base>.localhost:<base+16>`. Импортируйте локальный CA viewer
из `local/.data/iskra-<id>/caddy/caddy/pki/authorities/local/root.crt` в trust
store браузера/ОС и проверьте origin без TLS-предупреждения. Порядок запуска,
readiness, SSH-туннеля и очистки описан в `local/APPS-TLS.md`.
Обычный production-like `./local/run up --apps` сохраняет origin
`https://apps.localhost` и CA `local/.data/caddy/caddy/pki/authorities/local/root.crt`.
Общий hot-reload `dev --apps` без `--stack`/`--domain` не обслуживает HTTPS viewer.

## Сборка и публикация

Из `services/apps/sdk` соберите три независимых пары runtime/source ZIP:

```sh
npm run build
node dist/cli.js pack --closed --path examples/stage-f-scenario/1.0.0 --output /tmp/stage-f-demo-1.0.0.zip
node dist/cli.js pack --closed --path examples/stage-f-scenario/1.1.0 --output /tmp/stage-f-demo-1.1.0.zip
node dist/cli.js pack --closed --path examples/stage-f-scenario/9.9.9-bad --output /tmp/stage-f-demo-9.9.9-bad.zip
for version in 1.0.0 1.1.0 9.9.9-bad; do
  node dist/cli.js source-pack --path "examples/stage-f-scenario/$version" --output "/tmp/stage-f-demo-$version-source.zip"
done
```

Публикуйте под владельцем `user1@test.invalid` строго в таком порядке:

1. `1.0.0` — создать `stage-f-demo`, дождаться `ready`, активировать.
2. `1.1.0` — опубликовать в тот же `app_id` без активации, дождаться `ready`.
3. `9.9.9-bad` — опубликовать в тот же `app_id` без активации; ожидаемый итог —
   отказ probe и видимый `probe_error`, а не `ready`.

Используйте штатный `publish_app` или `iskra-app publish` текущего контура и его
обычный защищённый способ аутентификации. Каждая попытка, включая неуспешный
probe, требует source того же version fixture: для tool передайте `bundle_path`
и `source_path`, для CLI — `--bundle /tmp/stage-f-demo-<version>.zip`
и `--source /tmp/stage-f-demo-<version>-source.zip`. В path-режиме CLI сам готовит
оба ZIP. SDK 0.1.5 проверяет required binary `bundle/source` в выбранной operation
`/api/openapi.json`; старый сервер даёт `source_contract_unavailable` до POST. Не записывайте учётные данные в этот
каталог. После подготовки должны существовать ровно две готовые версии
`1.0.0`/`1.1.0`; текущей может быть любая из них. Версия `9.9.9-bad` должна
сохранить диагностический отказ probe.

## Проверка и сброс

Откройте `/apps` под `user1@test.invalid`: карточка должна иметь slug
`stage-f-demo`, непубличный access и current `1.0.0` либо `1.1.0`. Сценарий сам
переключает current на другую готовую версию, временно делает приложение
публичным, открывает реальный viewer и через видимые UI-действия восстанавливает
исходную current version и исходный private/org access. Обычная ошибка, timeout
или штатная остановка runner ждут authoritative cleanup до завершения.

Только если процесс/окно браузера был аварийно убит и cleanup не мог
выполниться, вручную активируйте исходную ready-версию и верните исходный
private/org access через UI. Если fixture подготовлен не тем профилем,
удалите локальное приложение штатным
способом и повторите публикацию от `user1@test.invalid`. Номера версий
неизменяемы. Полный `./local/run dev-down --stack <id> --port-base <base>` удаляет
Compose/dynamic Apps ресурсы и runtime bind-данные только этого стека, в том
числе без `--apps`; CA и dependency caches сохраняются. Общий
`./local/run down --apps` сбрасывает свой общий dev-проект. После сброса
повторите рецепт. Разрешение popup включается для origin платформы, не для
посторонних сайтов.
