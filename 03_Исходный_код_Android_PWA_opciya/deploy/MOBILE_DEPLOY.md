# Выкатка «Опции» на VPS с телефона (v3.21)

Компьютер не нужен: всё делается из браузера телефона и приложения-терминала.
Рассчитано на VPS за 5–10 $/мес (2 vCPU / 2–4 ГБ, Ubuntu 22.04 или 24.04)
и свой домен. Туннели не используются: публичный IP, HTTPS на 443 через Caddy,
WSS на том же домене.

---

## Что понадобится

| Что | Зачем | Где взять |
|---|---|---|
| VPS с публичным IPv4 | сервер | Hetzner, Timeweb, Aeza, VDSina и т. п. (браузер телефона) |
| Домен | HTTPS, установка PWA, push | регистратор (REG.RU, Namecheap…) |
| E-mail | Let's Encrypt + `VAPID_SUBJECT` | любой существующий |
| Терминал на телефоне | SSH к серверу | Termux (F-Droid) или веб-консоль провайдера |

Приватный репозиторий для выкатки по HTTPS-ссылке не подойдёт без токена:
либо сделайте репозиторий публичным, либо клонируйте вручную (см. «Если
репозиторий приватный»).

---

## Шаг 1. DNS

В панели регистратора добавьте A-запись:

```
opciya.ваш-домен.ru.   A   <публичный IPv4 вашего VPS>   TTL 300
```

Проверка (в Termux): `nslookup opciya.ваш-домен.ru` — должен вернуться IP сервера.
Без этого Caddy не выпустит сертификат, и первая же проверка это покажет.

---

## Шаг 2. Доступ к серверу с телефона

**Вариант A — Termux (удобнее):**

```bash
pkg update -y && pkg install -y openssh
ssh root@<IP-сервера>          # пароль из письма провайдера
```

**Вариант B — веб-консоль провайдера:** в панели VPS есть «Console»/«VNC» —
открывается терминал прямо в браузере, SSH не нужен.

После первого входа смените пароль root: `passwd`.

---

## Шаг 3. Одна команда

```bash
apt-get update -qq && apt-get install -y -qq curl
curl -fsSL https://raw.githubusercontent.com/i2319043-cyber/blow/arena/33607532-blow/03_Исходный_код_Android_PWA_opciya/deploy/bootstrap.sh \
  | bash -s -- --domain opciya.ваш-домен.ru --email вы@example.com --branch arena/33607532-blow
```

После слияния в `main` ветку можно не указывать — по умолчанию берётся `main`.

Что делает скрипт (8 шагов, ~3–5 минут):

1. проверяет ОС, DNS и занятость портов 80/443;
2. ставит Docker и git (или Node 22 + Caddy в режиме `--mode systemd`);
3. клонирует репозиторий в `/opt/opciya`;
4. создаёт `deploy/.env`: `SESSION_SECRET` (64 hex), пару VAPID для push,
   логин/пароль руководителя (scrypt-хеш) и TOTP-секрет;
5. подставляет домен в `deploy/Caddyfile`;
6. собирает образ и поднимает `api` + `caddy`, ждёт готовности;
7. ставит ежедневный бэкап в 03:30 (7 последних снимков);
8. печатает адреса и **одноразовый пароль руководителя**.

Пример вывода:

```
  Приложение:  https://opciya.ваш-домен.ru
  Панель №2:   https://opciya.ваш-домен.ru/manager
  Проверка:    curl -fsS https://opciya.ваш-домен.ru/api/v1/health

  Вход руководителя (сохраните, показывается один раз):
    логин:    boss
    пароль:   Xk7f2Qm9pLr4
    TOTP:     секрет в .../deploy/.env (MANAGER_TOTP_SECRET)
```

**Сразу сохраните пароль** в менеджер паролей: повторно скрипт его не покажет
(в `.env` лежит только хеш).

---

## Шаг 4. Аутентификатор

В `deploy/.env` найдите `MANAGER_TOTP_SECRET` (32 символа A–Z, 2–7):

```bash
grep MANAGER_TOTP_SECRET /opt/opciya/03_Исходный_код_Android_PWA_opciya/deploy/.env
```

Добавьте его в Google Authenticator / Aegis / 1Password вручную:
issuer `Опция`, аккаунт `boss`, тип «по времени», 6 цифр, 30 секунд.

Для production не отключайте TOTP. Если при тестовой установке меняли эту настройку,
верните секрет TOTP и проверьте вход руководителя до приглашения пользователей.

---

## Шаг 5. Проверка с телефона

1. `https://opciya.ваш-домен.ru` — открывается приложение, котировки идут.
2. `https://opciya.ваш-домен.ru/manager` — вход руководителя (логин, пароль, код).
3. Вкладка «Инвайты» → создать 1 код → скопировать.
4. Выйти, открыть приложение, «Регистрация по инвайту» → логин, пароль, код.
5. Кабинет → «Push на это устройство» → «Проверить уведомление» (Chrome на
   Android, добавьте приложение на главный экран).
6. `curl -fsS https://opciya.ваш-домен.ru/api/v1/health` — `"ok":true`,
   `"storage":"sqlite"`, `"push":{"enabled":true}`.

---

## Уведомления в APK (FCM, v3.22, необязательно)

В браузере и PWA уведомления идут через Web Push (VAPID, настраивается скриптом выше).
В установленном APK WebView не умеет Push API, поэтому там нужен второй канал — Firebase
Cloud Messaging. Без него всё работает, просто в APK нет уведомлений.

Нужны две вещи: `google-services.json` в сборке APK (см. `ANDROID_APK.md`, раздел
«Как включить FCM в APK») и сервисный аккаунт на сервере.

**Серверный ключ.** Firebase → ⚙ Project settings → Service accounts → Generate new private key.
Получится JSON. На сервере его кладут в `deploy/.env` одной из двух форм:

```bash
# Вариант А (лучше для контейнера): JSON одной строкой через base64
cd /opt/opciya/deploy
base64 -w0 /root/fcm.json          # скопировать вывод целиком
nano .env                          # FCM_SERVICE_ACCOUNT_JSON=<вставка>
docker compose up -d api           # перезапуск без пересборки
```

```bash
# Вариант Б: файл рядом с .env (тогда раскомментировать строку в .env)
mv /root/fcm.json /opt/opciya/deploy/fcm.json
chmod 600 /opt/opciya/deploy/fcm.json
# в .env: FCM_SERVICE_ACCOUNT_FILE=/run/secrets/fcm.json — путь ВНУТРИ контейнера,
# поэтому файл нужно смонтировать (см. примечание ниже)
```

Примечание: контейнер `api` видит только свои тома, поэтому путь из хоста сам по себе не
работает. Для варианта Б добавьте в `deploy/docker-compose.yml` в сервис `api` строку
`- /opt/opciya/deploy/fcm.json:/run/secrets/fcm.json:ro` в секцию `volumes` и укажите в `.env`
`FCM_SERVICE_ACCOUNT_FILE=/run/secrets/fcm.json`. Вариант А (base64) этого не требует —
поэтому на телефоне проще он.

**Проверка.**

```bash
curl -s https://<домен>/api/v1/health | grep -o '"fcm":{[^}]*}'
# ожидаем: "fcm":{"enabled":true,"projectId":"<ваш-проект>"}

docker compose logs api | grep -i fcm     # при старте пишется состояние канала
```

Дальше: открыть приложение на телефоне → Кабинет → «Push в приложении (FCM)» → включить →
«Проверить». Тестовое уведомление уходит в оба канала и возвращает, сколько доставок прошло
(`fcmDelivery` в ответе `/api/v1/push/test`).

**Если не приходит:**

- `fcm.enabled: false` — сервер не увидел ключ: проверьте имя переменной и что `.env`
  перечитан (`docker compose up -d api`), а JSON не обрезан при копировании.
- `enabled: true`, но 403 `FCM_DISABLED` в ответе на включение — тот же ключ, но сервис
  не смог разобрать private key: перегенерируйте JSON в Firebase.
- Ошибка отправки `SENDER_ID_MISMATCH`/`UNREGISTERED` — APK собран с чужим
  `google-services.json` (другой проект Firebase) или приложение переустановлено.
  Пересоберите APK с секретом `GOOGLE_SERVICES_JSON` из того же проекта.
- Уведомление приходит только при открытом приложении — на части прошивок (Xiaomi, Huawei,
  Samsung) нужно разрешить «Автозапуск» и снять оптимизацию батареи для «Опции».

## Переезд на PostgreSQL (v3.25, когда SQLite станет тесно)

Признаки, что пора: несколько инстансов API за балансировщиком, отчёты по тикам
и точности стратегий прямо в SQL, реплика для бэкапов. До этого SQLite в WAL
справляется, и трогать его не нужно.

PostgreSQL запускается профилем compose — по умолчанию он не поднимается и место
не занимает. Шаги выполнимы с телефона (Termux):

```bash
cd /opt/opciya
# 1) пароль базы: впишите свой в deploy/.env (строка POSTGRES_PASSWORD), затем
docker compose -f deploy/docker-compose.yml --profile postgres up -d
docker compose -f deploy/docker-compose.yml ps        # postgres healthy

# 2) перенос данных: скрипт ничего не удаляет в SQLite и сверяет суммы журнала
docker compose -f deploy/docker-compose.yml exec api \
  npx tsx scripts/migrate-to-postgres.ts
# ожидаем: «сверка сошлась», строки ledger/users совпадают

# 3) включить: в deploy/.env раскомментировать
#    STORE_BACKEND=postgres
#    DATABASE_URL=postgres://opciya:<пароль>@postgres:5432/opciya
docker compose -f deploy/docker-compose.yml up -d api
curl -s https://<домен>/api/v1/health | grep -o '"backend":"postgres"'
```

Что важно знать:

- **миграция отказывается работать в непустую базу** — это защита от «перепутал
  DATABASE_URL и смешал данные»; при необходимости очистите схему вручную;
- **журналы защищены триггерами** и в PostgreSQL: `UPDATE`/`DELETE` по
  `balance_ledger` и `admin_audit_log` невозможны;
- **запись инкрементальная**, как в SQLite: правка одного пользователя — одна
  строка, а не перезапись базы;
- **остановка**: `docker stop` дожидается записи очереди (SIGTERM → flush), но
  `kill -9` этого не гарантирует — обычный `docker compose restart` безопасен;
- **откат**: убрать две строки из `.env` и перезапустить — SQLite за это время
  не менялся, но помните: изменения, сделанные на PostgreSQL, в SQLite не
  попадут. Откат имеет смысл сразу после переезда, а не через неделю.

Бэкап PostgreSQL (когда это уже основной стор):

```bash
docker compose -f deploy/docker-compose.yml exec -T postgres \
  pg_dump -U opciya opciya | gzip > /var/backups/opciya/pg-$(date +%F).sql.gz
```

## Два инстанса API: Redis (v3.26)

Один инстанс работает без Redis. Redis нужен, когда API больше одного (синий/зелёный
деплой, горизонтальное масштабирование): без него пользователь, подключённый к инстансу B,
не получает сообщения чата и сигналы, созданные на инстансе A, — WebSocket-соединения живут
в памяти процесса.

```bash
cd /opt/opciya
docker compose -f deploy/docker-compose.yml --profile cluster up -d redis
# в deploy/.env добавить и перезапустить api:
#   REDIS_URL=redis://redis:6379
docker compose -f deploy/docker-compose.yml up -d api
curl -s https://<домен>/api/v1/health | grep -o '"bus":{[^}]*}'
# ожидаем: "bus":{"mode":"redis", ...}
```

Что даёт Redis:

- **шина событий** — `broadcastToUser`/`broadcastAll` публикуют событие в канал, остальные
  инстансы доставляют его своим соединениям; своё эхо отбрасывается по `instanceId`,
  поэтому в WS сообщение не приходит дважды;
- **общий rate limiter** — порог на IP общий для всех инстансов, а не «поровну на каждый».

Если Redis лёг, приложение продолжает работать: события доставляются внутри каждого
инстанса, лимиты считаются локально (fail-open, как и раньше). `/health` в этом случае
показывает `"mode":"local"` — это и есть индикатор деградации.

Хранилище: данные в Redis отсутствуют (команда запуска без `--save`), перезапуск ничего
не теряет.

## Наблюдение: `/status`, `/metrics`, алерты (v3.29)

Три уровня — от «заглянуть с телефона» до «сервер сам предупредит».

**1. Страница статуса — для человека.** Открыть `https://<домен>/status`: крупный
заголовок («Сервер работает штатно»), карточки проверок с объяснением и подсказкой
«что делать», сама обновляется каждые 20 с. Проверки: хранилище на запись,
готовность принимать трафик, котировки и возраст тика, шина событий, лимиты,
уведомления (Web Push/FCM), вход руководителя, ключ подписи сессий, **цепочка
журнала операций**, пользователи и WebSocket-соединения, память процесса.
Тот же набор в JSON — `/status.json`.

Если открывать публично не хотите:

```bash
# в deploy/.env
STATUS_TOKEN=<openssl rand -hex 24>
METRICS_TOKEN=<openssl rand -hex 24>
# затем: https://<домен>/status?token=<STATUS_TOKEN>
```

**2. Метрики для Prometheus.** `/metrics` — текстовый формат, без зависимостей:
`opciya_up`, `opciya_uptime_seconds`, `opciya_ws_clients`, `opciya_users_total`,
`opciya_forecasts_open`, `opciya_bus_*`, `opciya_rate_limit_*`,
`opciya_tick_age_seconds`, `opciya_feed_stale`, память процесса и счётчики
HTTP по шаблонам маршрутов (`opciya_http_requests_total{method,route,status}`).

Метка `route` — шаблон (`/api/v1/manager/users/:id`), а не URL: иначе каждый
идентификатор создавал бы новую серию и Prometheus съел бы память. Число серий
ограничено, остаток уходит в `route="other"`.

**3. Алерты.** Готовый стек поднимается одним профилем:

```bash
docker compose -f deploy/docker-compose.yml --profile monitoring up -d
```

- **Prometheus** — `http://127.0.0.1:9090` (только локально, смотреть через
  ssh-туннель). Правила: `deploy/monitoring/alerts.yml` — сервер не отвечает,
  5xx > 2 %, котировки стоят, шина осталась локальной, heap > 900 МБ, сертификат
  истекает.
- **Uptime Kuma** — `http://127.0.0.1:3002`: монитор на `https://<домен>/status`
  с ключевым словом «работает» и уведомление в Telegram. Это единственный способ
  узнать о падении раньше пользователей.

Проверка срока сертификата в Prometheus требует blackbox-exporter — блок для
него закомментирован в `deploy/monitoring/prometheus.yml`. Без него про сертификат
напомнит `scripts/selfcheck.mjs` (он видит сертификат напрямую).

## Эксплуатационные скрипты (v3.27)

После выкатки и после каждого изменения на стенде — три команды:

```bash
cd /opt/opciya/03_Исходный_код_Android_PWA_opciya

# 1. Здоровье стенда: TLS и срок сертификата, /health, /ready, иконки, sw.js,
#    WebSocket, свежесть бэкапа. Код выхода 1 — есть провалы.
node scripts/selfcheck.mjs https://<домен> --backup-dir /var/backups/opciya

# 2. Учебное восстановление: распаковка копии во временный каталог и проверка
#    целостности журнала. Боевую базу только читает.
node scripts/restore-drill.mjs --backup-dir /var/backups/opciya \
  --live /var/lib/opciya/store.sqlite

# 3. Нагрузка: свой сервер на свободном порту, ничего не портит.
node scripts/loadtest.mjs --users 200 --ws 50 --duration 15
```

Что видно из самопроверки — то и чинить. Типичные предупреждения стенда:
Web Push на временных VAPID-ключах, FCM выключен, вход руководителя демо-кодом,
бэкапа нет или он старше 36 часов.

Учебное восстановление стоит прогонять раз в месяц по cron: восстановление,
которое ни разу не проверяли, — это надежда, а не бэкап. Результат (код 0/1)
удобно ловить через `&& echo ok || mail ...`.

## Обслуживание

```bash
SRC=/opt/opciya/03_Исходный_код_Android_PWA_opciya
cd $SRC

# обновление после git push
git fetch --depth=1 origin main && git checkout -q FETCH_HEAD
docker compose -f deploy/docker-compose.yml build api
# Однократная миграция прав старого named volume root → UID 1000:
docker compose -f deploy/docker-compose.yml run --rm --no-deps --user 0:0 --entrypoint chown api -R 1000:1000 /data
docker compose -f deploy/docker-compose.yml up -d

# логи (последние 100 строк)
docker compose -f deploy/docker-compose.yml logs --tail=100 api

# состояние
docker compose -f deploy/docker-compose.yml ps
curl -fsS https://<домен>/api/v1/ready

# ручной бэкап (снимок внутри контейнера, поэтому том виден корректно)
docker compose -f deploy/docker-compose.yml run --rm backup
ls -lh /var/backups/opciya

# восстановление
docker compose -f deploy/docker-compose.yml stop api
gunzip -c /var/backups/opciya/store-<дата>.sqlite.gz > /tmp/store.sqlite
docker run --rm -v opciya_opciya-data:/data -v /tmp:/src alpine \
  cp /src/store.sqlite /data/store.sqlite
docker compose -f deploy/docker-compose.yml start api
```

Имя тома: `docker volume ls | grep opciya` (обычно `opciya_opciya-data`).

---

## Если репозиторий приватный

Автоматический клон по HTTPS не сработает. Два пути:

- **Deploy key**: `ssh-keygen -t ed25519 -C opciya-vps` на сервере → публичную
  часть добавить в GitHub → Settings → Deploy keys (read-only), затем
  `git clone git@github.com:i2319043-cyber/blow.git /opt/opciya` и запустить
  `bash /opt/opciya/03_Исходный_код_Android_PWA_opciya/deploy/bootstrap.sh --domain … --email …`.
- **Архив**: скачать `opciya-<версия>.tar.gz` из GitHub Releases (workflow
  «Release bundle»), загрузить на сервер `scp` и распаковать в `/opt/opciya`.

---

## Режим без Docker

```bash
curl -fsSL https://raw.githubusercontent.com/…/deploy/bootstrap.sh \
  | bash -s -- --mode systemd --domain opciya.ваш-домен.ru --email вы@example.com
```

Ставит Node 22, собирает на хосте, настраивает systemd-юнит `opciya`,
Caddy из пакетов, файл окружения `/etc/opciya.env`, данные — в `/var/lib/opciya`.

---

## Если что-то не так

| Симптом | Причина и что делать |
|---|---|
| `curl: (7) Failed to connect` | Caddy ещё выпускает сертификат (до 2 минут) или порт 443 закрыт файрволом: `ufw allow 80,443/tcp` |
| В логе Caddy `no such host` | A-запись не создана или DNS ещё не разошёлся (`nslookup`) |
| `address already in use` на 80/443 | занято nginx/apache: `systemctl disable --now nginx apache2` |
| `too many certificates` в логе Caddy | исчерпан лимит Let's Encrypt на домен: подождите сутки или используйте другой поддомен |
| `502` от Caddy | контейнер `api` упал: `docker compose logs api`; чаще всего неверный `MANAGER_PASSWORD_HASH` или короткий `SESSION_SECRET` |
| Не приходит код в аутентификатор | время на сервере и телефоне должно совпадать: `timedatectl` |
| Push не включается | нужен HTTPS и браузер Chrome; в APK push нет по определению |

---

## Что не делает скрипт (осознанно)

- не настраивает файрвол и fail2ban — это политика провайдера/владельца;
- не настраивает VPN/IP allowlist и отдельную схему mTLS для административного доступа;
- не переносит данные со стенда — перенос описан через `backup.mjs` и том.
