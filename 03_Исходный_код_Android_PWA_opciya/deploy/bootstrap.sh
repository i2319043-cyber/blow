#!/usr/bin/env bash
#
# bootstrap.sh — установка «Опции» на чистый VPS одной командой (v3.21).
#
# Задача: путь от «только что созданный сервер» до рабочего HTTPS-узла без
# ручного редактирования файлов. С телефона это выглядит так:
#
#   ssh root@IP
#   curl -fsSL https://raw.githubusercontent.com/<owner>/<repo>/<branch>/03_Исходный_код_Android_PWA_opciya/deploy/bootstrap.sh | bash -s -- --domain opciya.example.com --email me@example.com
#
# Скрипт идемпотентен: повторный запуск не перезаписывает секреты, а только
# обновляет код и перезапускает сервис.
#
# Режимы:
#   docker  (по умолчанию) — приложение и Caddy в контейнерах, TLS автоматом;
#   systemd                — Node на хосте + Caddy из пакетов (для VPS без Docker).
#
# Флаги:
#   -d, --domain <имя>   домен для HTTPS (обязателен, кроме --dry-run)
#   -e, --email <адрес>  контакт для Let's Encrypt и VAPID_SUBJECT
#   -m, --mode <режим>   docker | systemd
#   -p, --path <каталог> куда ставить (по умолчанию /opt/opciya)
#   -r, --repo <url>     git-адрес репозитория
#   -b, --branch <имя>   ветка (по умолчанию main)
#       --no-push        не настраивать Web Push (не генерировать VAPID)
#       --dry-run        только показать, что будет сделано
#   -y, --yes            без вопросов (нужно для запуска через curl | bash)
#
set -euo pipefail

DOMAIN=""
EMAIL=""
MODE="docker"
APP_DIR="/opt/opciya"
REPO_URL="https://github.com/i2319043-cyber/blow.git"
BRANCH="main"
WITH_PUSH=1
DRY_RUN=0
ASSUME_YES=0

log()  { printf '\033[36m[bootstrap]\033[0m %s\n' "$*"; }
warn() { printf '\033[33m[bootstrap]\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[31m[bootstrap]\033[0m %s\n' "$*" >&2; exit 1; }

# Обёртка выполнения: в --dry-run команды только печатаются.
run() {
  if [ "$DRY_RUN" = "1" ]; then
    printf '  + %s\n' "$*"
    return 0
  fi
  "$@"
}

# Команды с shell-перенаправлениями (eval нужен, чтобы $() и пайпы работали).
run_sh() {
  if [ "$DRY_RUN" = "1" ]; then
    printf '  + %s\n' "$1"
    return 0
  fi
  bash -c "$1"
}

usage() {
  sed -n '3,32p' "$0" | sed 's/^# \{0,1\}//'
  exit 0
}

while [ $# -gt 0 ]; do
  case "$1" in
    -d|--domain) DOMAIN="${2:-}"; shift 2 ;;
    -e|--email)  EMAIL="${2:-}"; shift 2 ;;
    -m|--mode)   MODE="${2:-}"; shift 2 ;;
    -p|--path)   APP_DIR="${2:-}"; shift 2 ;;
    -r|--repo)   REPO_URL="${2:-}"; shift 2 ;;
    -b|--branch) BRANCH="${2:-}"; shift 2 ;;
    --no-push)   WITH_PUSH=0; shift ;;
    --dry-run)   DRY_RUN=1; shift ;;
    -y|--yes)    ASSUME_YES=1; shift ;;
    -h|--help)   usage ;;
    *) die "Неизвестный аргумент: $1 (см. --help)" ;;
  esac
done

[ "$MODE" = "docker" ] || [ "$MODE" = "systemd" ] || die "Режим должен быть docker или systemd"

if [ "$DRY_RUN" != "1" ]; then
  [ "$(id -u)" = "0" ] || die "Запускать нужно от root: sudo bash bootstrap.sh …"
  [ -n "$DOMAIN" ] || die "Нужен домен: --domain opciya.example.com (без него не выпустить TLS)"
  [ -n "$EMAIL" ] || die "Нужен e-mail для Let's Encrypt: --email you@example.com"
fi

[ -n "$DOMAIN" ] || DOMAIN="opciya.example.com"
[ -n "$EMAIL" ] || EMAIL="admin@example.com"

log "режим: $MODE · домен: $DOMAIN · каталог: $APP_DIR · ветка: $BRANCH"
[ "$DRY_RUN" = "1" ] && log "DRY-RUN: команды только печатаются"

# ---------------------------------------------------------------- 1. проверки
log "шаг 1/8: проверка окружения"

if [ "$DRY_RUN" != "1" ]; then
  . /etc/os-release 2>/dev/null || true
  if [ "${ID:-}" != "ubuntu" ] && [ "${ID:-}" != "debian" ]; then
    warn "ОС '${ID:-неизвестна}' — скрипт рассчитан на Ubuntu/Debian, продолжаем на свой риск"
  fi

  # DNS: если A-запись ещё не указывает на этот сервер, Caddy не выпустит TLS.
  PUBLIC_IP="$(curl -fsS --max-time 8 https://api.ipify.org 2>/dev/null || true)"
  RESOLVED_IP="$(getent hosts "$DOMAIN" | awk '{print $1}' | head -1 || true)"
  if [ -n "$PUBLIC_IP" ] && [ -n "$RESOLVED_IP" ] && [ "$PUBLIC_IP" != "$RESOLVED_IP" ]; then
    warn "DNS: $DOMAIN → $RESOLVED_IP, а сервер имеет $PUBLIC_IP."
    warn "Caddy не выпустит сертификат, пока A-запись не указывает на этот IP."
  elif [ -z "$RESOLVED_IP" ]; then
    warn "DNS: $DOMAIN пока не разрешается — создайте A-запись на $PUBLIC_IP до первого запуска TLS"
  fi

  # Порты: если 80/443 заняты чужим веб-сервером, Caddy не поднимется.
  for port in 80 443; do
    if command -v ss >/dev/null 2>&1 && ss -ltn "( sport = :$port )" | grep -q LISTEN; then
      warn "порт $port уже занят — освободите его (nginx/apache) или настройте прокси вручную"
    fi
  done
fi

# ------------------------------------------------------------- 2. зависимости
log "шаг 2/8: установка зависимостей"
if [ "$MODE" = "docker" ]; then
  if ! command -v docker >/dev/null 2>&1; then
    run_sh "apt-get update -qq && apt-get install -y -qq ca-certificates curl git"
    run_sh "curl -fsSL https://get.docker.com | sh"
    run systemctl enable --now docker
  else
    log "docker уже установлен — пропускаем"
  fi
  run_sh "docker compose version >/dev/null 2>&1 || apt-get install -y -qq docker-compose-plugin"
else
  run_sh "apt-get update -qq && apt-get install -y -qq ca-certificates curl git debian-keyring debian-archive-keyring apt-transport-https"
  if ! command -v node >/dev/null 2>&1 || [ "$(node -p 'process.versions.node.split(\".\")[0]' 2>/dev/null || echo 0)" -lt 22 ]; then
    run_sh "curl -fsSL https://deb.nodesource.com/setup_22.x | bash - && apt-get install -y -qq nodejs"
  else
    log "node $(node -v) уже установлен — пропускаем"
  fi
  if ! command -v caddy >/dev/null 2>&1; then
    run_sh "curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg"
    run_sh "curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list"
    run_sh "apt-get update -qq && apt-get install -y -qq caddy"
  fi
fi

# ------------------------------------------------------------------- 3. код
log "шаг 3/8: код приложения"
mkdir -p "$(dirname "$APP_DIR")"
if [ -d "$APP_DIR/.git" ]; then
  log "каталог уже содержит git-репозиторий — обновляем"
  run_sh "cd '$APP_DIR' && git fetch --depth=1 origin '$BRANCH' && git checkout -q FETCH_HEAD"
else
  run_sh "git clone --depth=1 --branch '$BRANCH' '$REPO_URL' '$APP_DIR'"
fi
SRC_DIR="$APP_DIR/03_Исходный_код_Android_PWA_opciya"
[ "$DRY_RUN" = "1" ] || [ -f "$SRC_DIR/package.json" ] || die "в $APP_DIR нет 03_Исходный_код_Android_PWA_opciya — проверьте ветку/каталог"

# ---------------------------------------------------------------- 4. секреты
log "шаг 4/8: конфигурация и секреты"
ENV_FILE="$SRC_DIR/deploy/.env"
CADDYFILE="$SRC_DIR/deploy/Caddyfile"
CADDYFILE_SYSTEMD="$SRC_DIR/deploy/Caddyfile.systemd"

# Вспомогательная функция: выполнить node-скрипт из репозитория (без зависимостей).
node_script() {
  local script="$1"; shift
  if [ "$MODE" = "docker" ] && ! command -v node >/dev/null 2>&1; then
    # На хосте Node нет — запускаем в одноразовом контейнере
    docker run --rm -i -v "$SRC_DIR/scripts:/scripts:ro" node:22-alpine node "/scripts/$script" "$@"
  else
    node "$SRC_DIR/scripts/$script" "$@"
  fi
}

MANAGER_PASSWORD=""
if [ -f "$ENV_FILE" ]; then
  log "файл .env уже есть — секреты не меняем (чтобы не обесценить сессии и подписки)"
else
  log "генерируем .env: SESSION_SECRET, VAPID, пароль руководителя"
  if [ "$DRY_RUN" = "1" ]; then
    printf '  + сгенерировать %s (SESSION_SECRET, VAPID_*, MANAGER_*)\n' "$ENV_FILE"
  else
    SESSION_SECRET="$(openssl rand -hex 32)"
    MANAGER_PASSWORD="$(openssl rand -base64 18 | tr -d '/+=' | cut -c1-20)"
    mkdir -p "$SRC_DIR/deploy"

    # База берётся из примера, чтобы новые переменные появлялись автоматически
    cp "$SRC_DIR/deploy/opciya.env.example" "$ENV_FILE"
    sed -i "s|^SESSION_SECRET=.*|SESSION_SECRET=$SESSION_SECRET|" "$ENV_FILE"
    sed -i "s|^ALLOWED_ORIGINS=.*|ALLOWED_ORIGINS=https://$DOMAIN|" "$ENV_FILE"
    sed -i "s|^APP_VERSION=.*|APP_VERSION=$(node -p "require('$SRC_DIR/package.json').version" 2>/dev/null || echo 'unknown')|" "$ENV_FILE"

    # VAPID: Web Push (можно отключить флагом --no-push)
    if [ "$WITH_PUSH" = "1" ]; then
      VAPID_OUT="$(printf '' | node_script gen-vapid.mjs "mailto:$EMAIL" 2>/dev/null || true)"
      VAPID_PUB="$(printf '%s\n' "$VAPID_OUT" | sed -n 's/^VAPID_PUBLIC_KEY=//p')"
      VAPID_PRIV="$(printf '%s\n' "$VAPID_OUT" | sed -n 's/^VAPID_PRIVATE_KEY=//p')"
      if [ -n "$VAPID_PUB" ] && [ -n "$VAPID_PRIV" ]; then
        sed -i "s|^VAPID_PUBLIC_KEY=.*|VAPID_PUBLIC_KEY=$VAPID_PUB|" "$ENV_FILE"
        sed -i "s|^VAPID_PRIVATE_KEY=.*|VAPID_PRIVATE_KEY=$VAPID_PRIV|" "$ENV_FILE"
        sed -i "s|^VAPID_SUBJECT=.*|VAPID_SUBJECT=mailto:$EMAIL|" "$ENV_FILE"
      else
        warn "не удалось сгенерировать VAPID-ключи — Web Push останется выключенным"
      fi
    fi

    # Учётные данные руководителя: хеш scrypt + секрет TOTP
    MGR_OUT="$(printf '%s' "$MANAGER_PASSWORD" | node_script gen-manager-credentials.mjs boss 2>/dev/null || true)"
    MGR_HASH="$(printf '%s\n' "$MGR_OUT" | sed -n 's/^MANAGER_PASSWORD_HASH=//p')"
    MGR_TOTP="$(printf '%s\n' "$MGR_OUT" | sed -n 's/^MANAGER_TOTP_SECRET=//p')"
    if [ -n "$MGR_HASH" ]; then
      sed -i "s|^MANAGER_LOGIN=.*|MANAGER_LOGIN=boss|" "$ENV_FILE"
      sed -i "s|^MANAGER_PASSWORD_HASH=.*|MANAGER_PASSWORD_HASH=$MGR_HASH|" "$ENV_FILE"
      sed -i "s|^MANAGER_TOTP_SECRET=.*|MANAGER_TOTP_SECRET=$MGR_TOTP|" "$ENV_FILE"
    else
      die "не удалось создать хеш пароля руководителя — установка без входа руководителя бессмысленна"
    fi

    chmod 600 "$ENV_FILE"
    log "секреты записаны в $ENV_FILE (права 600)"
  fi
fi

# Домен в Caddyfile: заменяем только строку с примером, остальное не трогаем.
if [ "$DRY_RUN" = "1" ]; then
  printf '  + заменить домен в %s на %s\n' "$CADDYFILE" "$DOMAIN"
elif grep -q "opciya.example.com" "$CADDYFILE"; then
  sed -i "s|opciya.example.com|$DOMAIN|g" "$CADDYFILE"
fi
if [ "$DRY_RUN" = "1" ]; then
  printf '  + заменить домен и контакт ACME в Caddyfile.systemd на %s / %s\n' "$DOMAIN" "$EMAIL"
else
  if grep -q "opciya.example.com" "$CADDYFILE_SYSTEMD"; then
    sed -i "s|opciya.example.com|$DOMAIN|g" "$CADDYFILE_SYSTEMD"
  fi
  sed -i "s|email admin@example.com.*|email $EMAIL|" "$CADDYFILE_SYSTEMD"
  sed -i "s|email admin@example.com.*|email $EMAIL|" "$CADDYFILE"
fi

# --------------------------------------------------------------- 5. запуск
log "шаг 5/8: сборка и запуск"
if [ "$MODE" = "docker" ]; then
  # Сначала пересобираем runtime-образ (теперь процесс работает как UID 1000),
  # затем приводим существующий named volume к этому UID. Это безопасно для
  # данных и нужно при переходе со старой версии, где контейнер был root.
  run_sh "cd '$SRC_DIR' && docker compose -f deploy/docker-compose.yml build api"
  run_sh "cd '$SRC_DIR' && docker compose -f deploy/docker-compose.yml run --rm --no-deps --user 0:0 --entrypoint chown api -R 1000:1000 /data"
  run_sh "cd '$SRC_DIR' && docker compose -f deploy/docker-compose.yml up -d"
else
  log "systemd-режим: сборка на хосте"
  run_sh "cd '$SRC_DIR' && npm ci --no-audit --no-fund && npm run build && npm ci --omit=dev --no-audit --no-fund"
  run_sh "id opciya >/dev/null 2>&1 || useradd -r -m -d /var/lib/opciya opciya"
  run_sh "mkdir -p /var/lib/opciya && chown -R opciya:opciya /var/lib/opciya"
  run_sh "mkdir -p /opt/opciya && chown -R opciya:opciya '$APP_DIR'"
  # Файл окружения: systemd читает /etc/opciya.env, формат тот же
  run_sh "install -m 600 '$ENV_FILE' /etc/opciya.env"
  run_sh "sed -i 's|^DATA_DIR=.*|DATA_DIR=/var/lib/opciya|' /etc/opciya.env"
  run_sh "cp '$SRC_DIR/deploy/opciya.service' /etc/systemd/system/opciya.service"
  run systemctl daemon-reload
  run systemctl enable --now opciya
  run_sh "cp '$CADDYFILE_SYSTEMD' /etc/caddy/Caddyfile && systemctl reload caddy || systemctl restart caddy"
fi

# ------------------------------------------------------------- 6. проверка
log "шаг 6/8: проверка готовности"
if [ "$DRY_RUN" = "1" ]; then
  printf '  + curl -fsS https://%s/api/v1/health\n' "$DOMAIN"
else
  ok=0
  for _ in $(seq 1 30); do
    sleep 5
    if curl -fsS --max-time 5 "https://$DOMAIN/api/v1/health" >/dev/null 2>&1; then ok=1; break; fi
    if [ "$MODE" = "docker" ]; then
      # контейнеры живы, но TLS ещё выпускается — ждём дальше
      docker compose -f "$SRC_DIR/deploy/docker-compose.yml" ps >/dev/null 2>&1 || true
    fi
  done
  if [ "$ok" = "1" ]; then
    log "HTTPS отвечает: https://$DOMAIN/api/v1/health"
  else
    warn "HTTPS пока не отвечает. Частые причины: A-запись DNS, занятые порты 80/443,"
    warn "или Let's Encrypt ещё не успел выпустить сертификат (до 2 минут)."
    warn "Логи: cd $SRC_DIR && docker compose -f deploy/docker-compose.yml logs -f"
  fi
fi

log "шаг 7/8: бэкап данных"
# Данные в docker-режиме лежат в томе, поэтому снимок делает сам контейнер
# (`run --rm backup`), а не cron на хосте — иначе VACUUM INTO не найдёт базу.
BACKUP_DIR="/var/backups/opciya"
run_sh "mkdir -p '$BACKUP_DIR'"
if [ "$MODE" = "docker" ]; then
  # Официальный node:22 запускает приложение как UID 1000; backup-контейнер
  # тоже непривилегированный и должен иметь доступ к host bind mount.
  run_sh "chown -R 1000:1000 '$BACKUP_DIR'"
  BACKUP_CMD="cd $SRC_DIR && docker compose -f deploy/docker-compose.yml run --rm backup >> /var/log/opciya-backup.log 2>&1"
else
  BACKUP_CMD="cd $SRC_DIR && node deploy/backup.mjs /var/lib/opciya/store.sqlite $BACKUP_DIR >> /var/log/opciya-backup.log 2>&1"
fi
run_sh "(crontab -l 2>/dev/null | grep -v 'opciya-backup'; echo \"30 3 * * * $BACKUP_CMD\") | crontab -"
log "ежедневный бэкап 03:30 → $BACKUP_DIR (хранится 7 последних)" 

# ---------------------------------------------------------------- 8. итог
log "шаг 8/8: готово"
cat <<EOF

  Приложение:  https://$DOMAIN
  Панель №2:   https://$DOMAIN/manager
  Проверка:    curl -fsS https://$DOMAIN/api/v1/health

EOF

if [ -n "$MANAGER_PASSWORD" ]; then
  cat <<EOF
  Вход руководителя (сохраните, показывается один раз):
    логин:    boss
    пароль:   $MANAGER_PASSWORD
    TOTP:     секрет в $ENV_FILE (MANAGER_TOTP_SECRET), добавьте его в аутентификатор

  Секреты лежат в $ENV_FILE — сделайте бэкап файла.

EOF
elif [ "$DRY_RUN" = "1" ]; then
  cat <<EOF
  DRY-RUN: .env не создавался; при реальном запуске здесь будет одноразовый пароль
  руководителя и путь к секретам.

EOF
else
  cat <<EOF
  .env уже существовал: пароль руководителя не менялся (см. MANAGER_* в $ENV_FILE).

EOF
fi

cat <<EOF
  Обновление после git push:
    cd $SRC_DIR && git fetch --depth=1 origin $BRANCH && git checkout -q FETCH_HEAD
    docker compose -f deploy/docker-compose.yml up -d --build   # режим docker
    # systemd: npm ci && npm run build && systemctl restart opciya

  Инвайты: панель №2 → «Инвайты» → создать коды → передать участникам.
EOF
