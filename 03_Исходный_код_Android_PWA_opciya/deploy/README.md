# Выкатка «Опции» на один VPS

> **С телефона — сюда: [`MOBILE_DEPLOY.md`](./MOBILE_DEPLOY.md).** Одна команда `curl … | bash -s -- --domain …`
> поднимает сервер целиком: Docker, код, секреты, TLS, бэкап.

Дальше в этом файле — ручные варианты (Docker Compose и systemd) и детали
конфигурации на случай, если автоматический скрипт не подходит.

Актуальный аудит блокеров перед production: [`docs/PRODUCTION_READINESS.md`](../docs/PRODUCTION_READINESS.md).

## Ручные варианты: Docker Compose и systemd

Решение и обоснование — `docs/ADR-001-hosting-1000-users.md` (в каталоге приложения).
Здесь — практика: что поставить, как обновлять, как не потерять данные.

## Что нужно

| Ресурс | Минимум | Рекомендуется |
|---|---|---|
| CPU | 1 vCPU | 2 vCPU |
| RAM | 1 ГБ | 2–4 ГБ |
| Диск | 20 ГБ SSD | 40 ГБ SSD |
| ОС | Debian 12 / Ubuntu 22.04+ | — |
| Node.js | 22 (нужен `node:sqlite`) | 22 LTS |
| Домен | — | да, для TLS и установки PWA |

Без домена TLS не выпустить (кроме локальных `local_certs`), а без HTTPS не работает
установка PWA и service worker. Для пилота подойдёт бесплатный поддомен туннеля.

## Вариант A. Docker Compose (быстрее всего)

```bash
git clone <repo> /opt/opciya-src && cd /opt/opciya-src
cp deploy/opciya.env.example deploy/.env
$EDITOR deploy/.env                      # SESSION_SECRET, MANAGER_* (пароль-хеш + TOTP)
$EDITOR deploy/Caddyfile                 # заменить opciya.example.com на домен
docker compose -f deploy/docker-compose.yml build api
# Однократная миграция прав существующего тома (безопасно и для нового тома)
docker compose -f deploy/docker-compose.yml run --rm --no-deps --user 0:0 --entrypoint chown api -R 1000:1000 /data
docker compose -f deploy/docker-compose.yml up -d
docker compose -f deploy/docker-compose.yml ps
curl -fsS https://ВАШ-ДОМЕН/api/v1/health
```

Caddy сам получит сертификат. Для Docker используется `deploy/Caddyfile` с upstream
`api:3001` внутри сети Compose. API-порт опубликован только на loopback хоста. Данные — в томе
`opciya-data` (внутри `/data`).

### Web Push (v3.19): уведомления на телефон

Push работает только по HTTPS и только в браузерной версии (PWA). Ключи создаются один раз:

```bash
cd 03_Исходный_код_Android_PWA_opciya
npm run push:vapid          # выведет VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT
$EDITOR deploy/.env         # вписать три строки, VAPID_SUBJECT — свой контакт
docker compose -f deploy/docker-compose.yml up -d --build
```

Проверка: `curl -fsS https://ВАШ-ДОМЕН/api/v1/push/config` → `enabled: true` и длинный
`publicKey`. Дальше пользователь в Кабинете включает «Push на это устройство» и жмёт
«Проверить уведомление».

**Установленный APK** — отдельный канал: в WebView нет Push API, поэтому уведомления в
приложении идут через Firebase (FCM, v3.22). Нужен сервисный аккаунт Firebase в
`FCM_SERVICE_ACCOUNT_JSON` (JSON одной строкой или base64) и `google-services.json` в сборке
APK. Пошагово — `MOBILE_DEPLOY.md`, раздел «Уведомления в APK (FCM)». Без ключей канал молчит,
а сборка APK и Web Push продолжают работать.

Ограничения, которые нужно знать заранее:

- **APK (Capacitor)**: Push API в WebView нет — в приложении раздел честно сообщает об этом.
  Уведомления приходят в браузерной версии (Chrome → «Установить приложение»).
- **iPhone**: push работает только для PWA, добавленной на экран «Домой» (iOS 16.4+).
- **Ключи в env обязательны**: без них push выключен, `/push/config` вернёт `enabled: false`,
  а при старте в лог уйдёт предупреждение.

## Вариант B. Без Docker (systemd)

```bash
sudo useradd -r -m -d /var/lib/opciya opciya
sudo mkdir -p /opt/opciya && sudo chown opciya:opciya /opt/opciya
# 1) собрать и уложить релиз
cd 03_Исходный_код_Android_PWA_opciya
npm ci && npm run build
rsync -a --exclude node_modules --exclude server/data ./ /opt/opciya/
cd /opt/opciya && npm ci --omit=dev

# 2) конфигурация и сервис
sudo cp /opt/opciya/deploy/opciya.env.example /etc/opciya.env
sudo $EDITOR /etc/opciya.env && sudo chmod 600 /etc/opciya.env
sudo cp /opt/opciya/deploy/opciya.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now opciya
systemctl status opciya
```

Caddy ставится штатно (`apt install caddy`), конфиг для systemd —
`deploy/Caddyfile.systemd` в `/etc/caddy/Caddyfile` (upstream `127.0.0.1:3001`).
Не используйте Docker-вариант `deploy/Caddyfile` для host Caddy и наоборот.

## Доступ пользователей: инвайты (Приложение №1)

Регистрация в проде — **только по инвайту**. Руководитель выдаёт коды, пользователь сам выбирает
логин и пароль; прогресс и баланс привязаны к логину, а не к устройству.

```bash
# 1) руководитель входит в Приложение №2 (пароль + TOTP) и получает токен
TOKEN=$(curl -fsS -X POST https://ВАШ-ДОМЕН/api/v1/auth/manager-session \
  -H 'Content-Type: application/json' \
  -d '{"login":"boss","password":"…","totp":"123456"}' | jq -r .sessionToken)

# 2) выдаёт партию инвайтов для учебной группы (count 1..50, days 0 = бессрочно)
curl -fsS -X POST https://ВАШ-ДОМЕН/api/v1/manager/invites \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"count":25,"note":"группа ИТ-21","days":30}' | jq '.invites[].code'

# 3) список: кто использовал, когда, отозван ли
curl -fsS https://ВАШ-ДОМЕН/api/v1/manager/invites -H "Authorization: Bearer $TOKEN" | jq
```

Пользователь на экране входа выбирает «По инвайту», вводит `OPC-XXXX-XXXX`, логин и пароль (от 10
символов) и ставит две галочки (152-ФЗ и учебный режим). Инвайт одноразовый, регистр и дефисы не важны.

**Что изменилось в безопасности:** старый вход по «контакту» (`/auth/session`) в проде отключён
(410 `AUTH_DEPRECATED`) — он позволял войти в чужой аккаунт, зная лишь контакт. Для пилота можно
вернуть через `ALLOW_LEGACY_AUTH=1` (в логах будет warn). Пользовательские маршруты без токена теперь
отвечают 401 `AUTH_REQUIRED`, а не «становятся» демо-аккаунтом.

**152-ФЗ в приложении:** «Личный кабинет → Данные и аккаунт» — скачивание всех своих данных JSON
(`/api/v1/account/export.json`) и удаление аккаунта (пароль + слово `УДАЛИТЬ`). При удалении
персональные данные обезличиваются, сессии и refresh отзываются, append-only ledger не переписывается.

## Вход руководителя (Приложение №2)

В проде вход по демо-коду выключен: сервер не поднимется без реальных учётных данных
(либо без явного `ALLOW_DEMO_MANAGER=1` для пилота, с предупреждением в логах).

```bash
# 1) сгенерировать хеш пароля и секрет TOTP (пароль вводится скрыто)
read -rs -p "Пароль руководителя: " PW && printf '%s\n' "$PW" | \
  npx tsx server/tools/managerCredentials.ts --login boss
# 2) полученные MANAGER_LOGIN / MANAGER_PASSWORD_HASH / MANAGER_TOTP_SECRET
#    вписать в /etc/opciya.env, перезапустить сервис
# 3) ссылку otpauth:// открыть в аутентификаторе (или ввести секрет вручную)
# 4) проверить синхронизацию часов:
MANAGER_TOTP_SECRET=<секрет> npx tsx server/tools/managerCredentials.ts --login boss --verify <код из приложения>
```

API входа: `POST /api/v1/auth/manager-session {login, password, totp}` →
`sessionToken` (роль MANAGER, mfa) + refresh. Возможные ответы: `401 MANAGER_TOTP_REQUIRED`,
`401 MANAGER_TOTP_INVALID`, `401 MANAGER_CODE_INVALID`, `503 MANAGER_AUTH_DISABLED`.

Приложение №2 получает способ входа через `setManagerCredentialsProvider(() => ({login, password, totp}))`
из `src/api.ts`; без провайдера используется демо-код (стенд).

## Готовность и мониторинг

| Эндпоинт | Что означает |
|---|---|
| `/api/v1/health` | процесс жив, режим фида, хранилище, лимиты, `managerAuth`, версия |
| `/api/v1/ready` | можно принимать трафик: каталог данных пишется, остановка не начата; 503 в обратном случае |
| `/api/v1/version` | `{version, commit, node}` — что именно развёрнуто |

Для Caddy/healthcheck контейнера используйте `/api/v1/ready`, для внешнего монитора —
`/health` (он дешевле и не зависит от записи на диск).

Логи — JSON-строки (`LOG_FORMAT=json`): `{"msg":"request","id":…,"method":…,"path":…,"status":…,"ms":…,"ip":…}`.
Ответы 5xx пишутся уровнем `error` — на них ставится алерт. `X-Request-Id` возвращается клиенту,
поэтому жалобу пользователя можно найти в логах по идентификатору.

В проде сервер **не стартует** при проблемах конфигурации: короткий/дефолтный `SESSION_SECRET`,
отсутствие учётных данных руководителя, `ALLOW_LEGACY_IDENTITY=1`, битый `MANAGER_PASSWORD_HASH`.
Предупреждения (не блокируют старт): CORS `*`, `STORE_BACKEND=json`, дебаунс < 500 мс, нет `DATA_DIR`.

## Обновление (2–5 секунд простоя)

Для systemd:

```bash
cd /opt/opciya && git pull && npm ci && npm run build && sudo systemctl restart opciya
```

Для Docker обновляйте образ отдельно. При переходе со старого root-контейнера
однократно переназначьте владельца тома:

```bash
cd /opt/opciya
docker compose -f deploy/docker-compose.yml build api
docker compose -f deploy/docker-compose.yml run --rm --no-deps --user 0:0 --entrypoint chown api -R 1000:1000 /data
docker compose -f deploy/docker-compose.yml up -d
```

Что происходит с прогнозами в окне перезапуска: если первый валидный тик после экспирации приходит
позже `max_settlement_delay` (3 с для 30 с – 5 мин, 5 с для 15 мин – 6 ч), прогноз **аннулируется
с возвратом баллов**, а не считается по «цене пробуждения». Это проверено тестом
`tests/api/restart.test.ts`.

Если пауза недопустима — дренаж: за 6 минут до рестарта перестать принимать новые прогнозы
(временная блокировка на уровне админки) либо обновляться в часы низкой активности.

## Бэкапы

```bash
sudo mkdir -p /var/backups/opciya && sudo chown opciya:opciya /var/backups/opciya
# Для Docker backup-контейнер работает как UID 1000:
# sudo chown -R 1000:1000 /var/backups/opciya
# cron для пользователя opciya (systemd-вариант):
30 3 * * * /usr/bin/node /opt/opciya/deploy/backup.mjs /var/lib/opciya/store.sqlite /var/backups/opciya >> /var/log/opciya-backup.log 2>&1
```

`backup.mjs` делает `VACUUM INTO` (консистентный снимок работающей базы), сжимает gzip и хранит 7 копий.
Каталог закрывается правами `0700`, файлы создаются с правами `0600`. В Docker каталогу нужен владелец
UID:GID `1000:1000`; systemd-варианту — пользователь `opciya`. **Эта задача пока пишет только локальные
копии.** Для production обязательно отдельно настроить и проверить копирование за пределы VPS
(S3-совместимое хранилище или второй хост); потеря всего VPS иначе означает потерю и базы, и копий.

Восстановление:

```bash
sudo systemctl stop opciya
gunzip -c /var/backups/opciya/store-2026-11-29T03-30-00-000Z.sqlite.gz | sudo tee /var/lib/opciya/store.sqlite > /dev/null
sudo chown opciya:opciya /var/lib/opciya/store.sqlite
sudo systemctl start opciya && curl -fsS http://127.0.0.1:3001/api/v1/health
```

## Раздача APK

`dist` нужен только для PWA. Нативный APK собирается в CI (`.github/workflows/build.yml`) и лежит
артефактом `opciya-debug-apk`: его можно раздавать файлом или через GitHub Releases — отдельный
сервер для этого не нужен.

## Мониторинг минимумом

```bash
# health каждые 5 минут, лог в journald
*/5 * * * * curl -fsS -m 5 https://ВАШ-ДОМЕН/api/v1/health > /dev/null || systemctl restart opciya
```

Полезные поля `/api/v1/health`: `storage.backend`, `storage.journalMode`, `auth.activeRefreshTokens`,
`rateLimit.backend`, `system.feedMode`, `system.lastTickAgeMs`.

## Дополнительная защита админ-доступа

Вход руководителя защищён паролем и TOTP. Для дополнительного сетевого барьера
используйте VPN или firewall/IP allowlist у хостера. Готовой path-specific mTLS
конфигурации в Caddy здесь нет: `client_auth` задаётся на уровне TLS-сайта, а не
внутри `handle`. Не включайте старые примеры mTLS простым раскомментированием;
схему надо спроектировать и проверить отдельно.

## Чек-лист перед запуском пилота

- [ ] `SESSION_SECRET` — 32+ случайных байта, файл с правами 600
- [ ] `VAPID_PUBLIC_KEY`/`VAPID_PRIVATE_KEY` — пара из `npm run push:vapid`, `VAPID_SUBJECT` — свой контакт
- [ ] `MANAGER_DEMO_CODE` заменён, вход руководителя ограничен
- [ ] (по желанию) `FCM_SERVICE_ACCOUNT_JSON` — если нужны уведомления в APK
- [ ] `STORE_SAVE_DEBOUNCE_MS=2000` (для ~1000 пользователей)
- [ ] `RATE_LIMIT_AUTH_MAX` поднят под CGNAT (60 и выше)
- [ ] TLS-сертификат выпущен, HSTS включён
- [ ] Ежедневный бэкап работает и **проверен восстановлением** хотя бы раз
- [ ] (по желанию) PostgreSQL: `--profile postgres`, миграция со сверкой сумм, `STORE_BACKEND=postgres`
- [ ] `systemctl restart opciya` не теряет прогнозы (проверить на тестовом аккаунте)
- [ ] Health-мониторинг с алертом
- [ ] Решение о переходе на Postgres зафиксировано по порогу из ADR-001 §5
