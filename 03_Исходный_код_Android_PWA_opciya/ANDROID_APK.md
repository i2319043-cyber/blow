# Android: PWA и сборка APK (Этап 5)

Приложение — **Android-first PWA с готовой нативной оболочкой Capacitor**. Один и тот же
бандл обслуживает браузер, установленную PWA и APK: нативные вызовы включаются только через
`Capacitor.isNativePlatform()` (`src/utils/native.ts`).

## Что сделано для PWA

| Элемент | Где | Комментарий |
|---|---|---|
| Иконки | `public/icon-192.png`, `icon-512.png`, `icon-maskable-192.png`, `icon-maskable-512.png`, `apple-touch-icon.png`, `icon.svg` | растровые PNG нужных размеров + отдельные maskable с безопасной зоной (Android обрезает кругом/сквирклом) |
| Манифест | `public/manifest.json` | `id`, `scope`, `display_override`, `categories`, `lang`, `shortcuts` (График / История / Кабинет → `?tab=…`) |
| Service worker | `public/sw.js` | навигация network-first (офлайн-фолбэк на `index.html`), `/assets/*` cache-first (в имени хэш), иконки/manifest stale-while-revalidate, `/api` и `/ws` не кэшируются |
| Обновление | `src/pwa/useServiceWorkerUpdate.ts`, `src/components/UpdateBanner.tsx` | новый SW ждёт в `waiting`, приложение показывает «Доступна новая версия — Обновить»; по кнопке `SKIP_WAITING` → `controllerchange` → перезагрузка. Автоматического `skipWaiting` нет, чтобы не подменять ассеты под введённой ставкой |
| Доступность | `index.html` | убран `maximum-scale/user-scalable=no` (Lighthouse a11y); pinch на графике изолирован `touch-none` |
| Ярлыки | `manifest.shortcuts` → `App.tsx` | стартовая вкладка читается из `?tab=` |

Проверка вручную в Chrome DevTools: **Application → Manifest** (иконки, shortcuts),
**Application → Service workers** (обновление: изменить файл → Reload → появляется баннер),
**Lighthouse → PWA/Installability**.

## Что сделано для APK

Установлены плагины (уже в `package.json`):

- `@capacitor/core`, `@capacitor/android`, `@capacitor/cli`;
- `@capacitor/status-bar` — цвет строки состояния под тему, без overlay;
- `@capacitor/haptics` — виброотклик (в WebView `navigator.vibrate` нет);
- `@capacitor/app` — системная кнопка «Назад»;
- `@capacitor/push-notifications` — FCM-уведомления в APK (v3.22, работает при наличии
  `google-services.json`, см. раздел «Уведомления: PWA vs APK»).

Поведение кнопки «Назад» (`bindAndroidBackButton`): сначала закрывается меню/модалка/настройка PIN,
затем возврат на вкладку «График», и только на графике — сворачивание приложения (`App.minimizeApp()`),
а не выход. Так пользователь не теряет приложение случайным нажатием.

## Сборка

Требуется Node.js **22+**, JDK **21** и Android SDK (Android Studio).

```bash
cd 03_Исходный_код_Android_PWA_opciya
npm ci
npm run build            # dist/
npx cap add android      # создаёт android/ — папку НЕ коммитим (это генерат)
npx cap sync android     # копирует dist + плагины
npx cap open android     # Android Studio → Build → Build APK(s)
# либо без студии:
cd android && ./gradlew assembleDebug   # apk в android/app/build/outputs/apk/debug/
```

Готовые npm-скрипты: `npm run cap:sync` (build + cap sync), `npm run cap:open`.

Проверено в песочнице: `npx cap add android` на копии проекта успешно создаёт платформу
и подхватывает плагины (`app@7.1.2`, `haptics@7.0.5`, `status-bar@7.0.6`,
`push-notifications@7.0.7`).
Сама Gradle-сборка APK здесь не выполнялась — нет Android SDK, это шаг на машине разработчика.

## Release-подпись (v3.18)

Отладочный APK ставится только «на себя», а обновить им установленное приложение нельзя и
публиковать его нельзя (`debuggable`, отладочный ключ). Для раздачи людям нужен **release-keystore**.

### 1. Один раз: создать keystore

```bash
keytool -genkeypair -v \
  -keystore opciya-release.keystore \
  -alias opciya \
  -keyalg RSA -keysize 4096 -validity 10000 \
  -dname "CN=Opciya, O=Opciya Training, C=RU"
```

Пароли придумайте длинные и сохраните в менеджере секретов.

> **Критично:** этот файл и пароли — единственный способ выпускать обновления. Потеря keystore =
> приложение нельзя обновить у уже установивших (придётся менять `applicationId`, а это новый APK).
> Храните копию вне репозитория и вне CI.

### 2. Добавить секреты в GitHub

`base64 -w0 opciya-release.keystore` (macOS: `base64 -i … | tr -d '\n'`) → **Settings → Secrets and
variables → Actions**.

Обязательных секретов **два** (минимум для телефона):

| Секрет | Значение |
|---|---|
| `ANDROID_KEYSTORE_BASE64` | содержимое keystore в base64 |
| `ANDROID_KEYSTORE_PASSWORD` | пароль хранилища |

Необязательные (если не заданы: alias `opciya`, пароль ключа = паролю хранилища):

| Секрет | Значение |
|---|---|
| `ANDROID_KEY_ALIAS` | alias ключа, по умолчанию `opciya` |
| `ANDROID_KEY_PASSWORD` | пароль ключа, по умолчанию равен паролю хранилища |

Пока секретов нет, джоб `signed release APK` честно пропускается с подсказкой в аннотации,
а отладочная сборка продолжает работать.

### 3. Что делает CI

- `versionCode` = номер прогона (`github.run_number`) — растёт сам, обновления «видны» Android;
- `versionName` — версия из `package.json`;
- keystore кладётся в `$RUNNER_TEMP` (не в проект), пароли — в `android/gradle.properties`;
- `scripts/patch-android-release.py` вставляет `signingConfigs.release` в сгенерированный
  `android/app/build.gradle` (каталог не хранится в git, патч детерминированный и идемпотентный);
- `gradlew assembleRelease`, затем `apksigner verify` — **сборка падает, если APK подписан debug-ключом**;
- артефакт `opciya-release-apk` (30 дней); на теге — черновик релиза GitHub.

### 4. Локальная подпись (без CI)

```bash
npm run build && npx cap add android && npx cap sync android
cat >> android/gradle.properties <<EOF
OPCIYA_STORE_FILE=$PWD/opciya-release.keystore
OPCIYA_STORE_PASSWORD=…
OPCIYA_KEY_ALIAS=opciya
OPCIYA_KEY_PASSWORD=…
EOF
VERSION_CODE=1 VERSION_NAME=3.18.0 python3 scripts/patch-android-release.py android/app/build.gradle
cd android && ./gradlew assembleRelease
```

APK: `android/app/build/outputs/apk/release/app-release.apk`.

## Если ПК нет — только смартфон

Keystore можно создать прямо на телефоне: JDK есть в Termux, а GitHub CLI избавляет от
переписывания 5-килобайтной base64-строки руками.

> Репозиторий **публичный**, поэтому генерация ключа в CI не подходит: Summary прогона и лог
> увидел бы кто угодно (workflow `make-keystore.yml` для этого и отказывается работать в
> публичном репозитории). Ключ должен родиться на устройстве, которое вы контролируете.

1. Установите **Termux** из F-Droid (версия из Google Play устарела) и откройте его.
2. Поставьте JDK и GitHub CLI:
   ```bash
   pkg update -y && pkg install -y openjdk-17 gh
   ```
3. Создайте ключ (пароль вводится скрыто и дважды используется):
   ```bash
   cd ~
   read -s -p "Пароль keystore: " PW; echo
   keytool -genkeypair -v -keystore opciya-release.keystore -alias opciya \
     -keyalg RSA -keysize 4096 -validity 10000 -storetype PKCS12 \
     -storepass "$PW" -keypass "$PW" \
     -dname "CN=Opciya, O=Opciya Training, C=RU"
   ```
4. Войдите в GitHub один раз (покажет код — введите его на github.com/device в браузере телефона):
   ```bash
   gh auth login
   ```
5. Положите ключ и пароли в секреты репозитория — без копипаста:
   ```bash
   base64 -w0 opciya-release.keystore > keystore.b64
   gh secret set ANDROID_KEYSTORE_BASE64 --repo <владелец>/<репозиторий> < keystore.b64
   printf '%s' "$PW" | gh secret set ANDROID_KEYSTORE_PASSWORD --repo <владелец>/<репозиторий>
   printf '%s' opciya | gh secret set ANDROID_KEY_ALIAS --repo <владелец>/<репозиторий>
   printf '%s' "$PW" | gh secret set ANDROID_KEY_PASSWORD --repo <владелец>/<репозиторий>
   rm keystore.b64
   ```
6. Запустите сборку: в браузере телефона **Actions → Build Android APK → Run workflow**, затем
   скачайте артефакт `opciya-release-apk`.

**Резервная копия:** файл `opciya-release.keystore` (в Termux `~/`) и пароль. Скопируйте файл в
личное облако (только в приватную папку) и запишите пароль в менеджер паролей — без них обновлять
опубликованное приложение будет невозможно.

## Установка как PWA (без Play Market)

1. Открыть приложение в Chrome на Android по HTTPS.
2. Меню `☰` → **«Установить «Опцию» на Android»** (или `⋮` → *Установить приложение*).
3. На рабочем столе появится иконка; запуск — на весь экран, без адресной строки.

## Уже адаптировано под Android

- Управление одной рукой (от `360 px`), безопасные отступы `env(safe-area-inset-bottom)`.
- Pinch-to-Zoom на графике и свайп-прокрутка истории.
- Подтверждение прогноза, PIN-блокировка экрана, тёмная/светлая темы (статус-бар синхронизируется).
- Офлайн-очередь чата и авто-переподключение WebSocket.
- Виброотклик и локальные уведомления о расчёте прогноза (только при скрытой вкладке).

## Как APK находит сервер (v3.30)

В браузере запросы идут на тот же домен, что и страница (`/api/v1/...`). В APK
так нельзя: WebView отдаёт бандл с источника `https://localhost`, и относительный
запрос не находит сервер — приложение открывается, но данные пустые. Поэтому
адрес API зашивается в сборку.

**Один раз:** GitHub → Settings → Secrets and variables → Actions → **Variables** →
New repository variable:

| Имя | Значение |
| --- | --- |
| `OPCIYA_API_BASE` | `https://<ваш-домен>` |

Дальше оба workflow (`build.yml` и `release-bundle.yml`) собирают бандл с
`VITE_API_BASE`, и APK ходит прямо на сервер. WebSocket берётся с того же хоста
(`wss://<домен>/ws`), CORS на сервере для WebView-источников `https://localhost`
и `capacitor://localhost` уже разрешён (`server/config.ts`, CAPACITOR_ORIGINS).

Локальная сборка:

```bash
VITE_API_BASE=https://<домен> npm run build
npm run cap:sync          # build уже сделан, но sync обязателен
cd android && ./gradlew assembleRelease
```

Проверка на устройстве:

```bash
adb logcat | grep -i "\[api\]"     # предупреждение, если адрес не задан
# или откройте приложение и /status на сервере: в логах появятся запросы с устройства
```

Если переменная не задана, CI не падает, а пишет `::warning::` в прогон:
APK для показа интерфейса соберётся, но данные не загрузятся. Это осознанный
компромисс — сборка без сервера нужна для проверки вёрстки и скриншотов.

Альтернатива «APK-обёртка» (не используется): в `capacitor.config.ts` задать
`server.url: 'https://<домен>'` — тогда Android грузит сайт из сети. Плюс —
обновления без пересборки APK; минус — нет офлайн-бандла и приложение бесполезно
без сети. Оставлено закомментированным.

## Известные ограничения

- HTTPS обязателен для установки PWA и для service worker (на localhost — исключение).
- Вопрос хостинга отложен: `server.url` в `capacitor.config.ts` закомментирован — APK
  ходит на адрес из `VITE_API_BASE` (переменная `OPCIYA_API_BASE`), см. раздел выше.
- Release-сборка без keystore не подписывается: CI пропускает её, пока не заданы четыре секрета.
- Workflow `make-keystore.yml` (генерация ключа в CI) работает только в **приватном** репозитории:
  в публичном ключ попал бы в открытый Summary, поэтому шаг прерывается с ошибкой.
- Play Market не используется: APK раздаётся файлом / через GitHub Releases (draft на теге).
- Папка `android/` не хранится в git: её содержимое генерируется `cap add android` и должно
  пересобираться после смены плагинов.

## Уведомления: PWA vs APK (v3.19, канал FCM — v3.22)

Два независимых канала; оба живут в одном сервере, и включённый не мешает другому.

| Где «Опция» | Канал | Что нужно |
| --- | --- | --- |
| Браузер / PWA (Chrome на Android, Safari 16.4+ «Добавить на экран Домой») | Web Push (VAPID) | `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` на сервере |
| Установленный APK (Capacitor WebView) | FCM (Firebase) | сервисный аккаунт Firebase на сервере + `google-services.json` в сборке |

- В Кабинете включается **одна** галочка «Уведомления», а сервер шлёт в оба канала сразу:
  в браузере приходят Web Push, в приложении — FCM. Если канал не настроен, галочка честно
  пишет, что именно не работает, и предлагает кнопку «Проверить» для настроенного.
- Web Push в WebView не существует (там нет Push API), поэтому APK без FCM остаётся без
  уведомлений — это не ошибка сборки, а отсутствие ключей Firebase.
- Токен устройства — секрет: в API он не отдаётся, в выгрузке 152-ФЗ показываются только
  платформа, имя устройства и даты.

### Как включить FCM в APK (v3.22)

Всё делается с телефона в браузере, ПК не нужен. Firebase бесплатен для такого объёма.

1. **Проект Firebase.** [console.firebase.google.com](https://console.firebase.google.com) →
   «Создать проект» (имя любое, Google Analytics можно отключить).
2. **Android-приложение.** В проекте → «Добавить приложение» → Android →
   package name **`ru.opciya.trainer`** (ровно как `appId` в `capacitor.config.ts`,
   иначе FCM не найдёт приложение) → «Зарегистрировать».
3. **`google-services.json`.** Скачать файл, который предложит консоль. Он содержит
   публичный идентификатор проекта — не серверный ключ, но в git его всё равно не кладём
   (`.gitignore` уже исключает `google-services.json`).
4. **Секрет для сборки.** GitHub → репозиторий → Settings → Secrets and variables → Actions →
   `GOOGLE_SERVICES_JSON` = **содержимое файла целиком** (не base64, не путь), вставить как есть.
   С телефона удобно через `gh`: `gh secret set GOOGLE_SERVICES_JSON < google-services.json`.
5. **Пересобрать APK.** Actions → «Build Android APK» → Run workflow (или `git push`).
   Шаг «FCM для APK» запишет файл в `android/app/` и запустит
   `scripts/patch-android-fcm.py`, который подключит плагин `com.google.gms:google-services`
   к Gradle. Без секрета этот шаг печатает notice и просто пропускается.
6. **Серверный ключ.** В Firebase → ⚙ Project settings → Service accounts →
   «Generate new private key» → скачается JSON сервисного аккаунта. Его содержимое нужно
   серверу в `FCM_SERVICE_ACCOUNT_JSON` (JSON одной строкой **или base64** от него) либо
   путь к файлу в `FCM_SERVICE_ACCOUNT_FILE`. Подробности — `deploy/MOBILE_DEPLOY.md`,
   раздел «Уведомления в APK».
7. **Проверка.** Открыть приложение → Кабинет → «Push в приложении (FCM)» → включить →
   «Проверить». Уведомление приходит даже если приложение свёрнуто. Если нет — смотреть
   `GET /api/v1/health` → `fcm.enabled` и `docker compose logs api | grep fcm`.

Чего FCM не делает: не отправляет уведомления, пока сервер не знает токен (то есть пока
приложение хотя бы раз не открыли после установки), и не работает без сети у устройства.

## Если `Gradle assembleRelease` упал, а сборка раньше проходила

Наблюдение из практики (2026-12-01, прогон `46572066736`): шаг «Gradle assembleRelease» может
упасть на первом прогоне из-за транзиентной ошибки раннера (сеть/память), а повторный запуск
того же коммита проходит. Порядок действий:

1. Открыть прогон → справа **Re-run failed jobs** (или `gh run rerun <id> --failed`).
2. Если после повтора шаг падает снова — причина в коде/конфигурации, тогда смотреть лог шага:
   чаще всего это неверный пароль keystore (`keystore password was incorrect`) или отсутствующий
   alias.
3. Артефакт публикуется только успешным прогоном: у перезапущенного он появится заново.

## Иконки и заставка APK (v3.28)

Знак и заставки собираются из SVG — руками PNG не правятся:

```bash
npm run icons          # все PNG из public/*.svg + resources/ для APK
npm run icons:check    # проверить, что PNG новее SVG (это делает CI)
```

Что получается:

| Файл | Для чего |
| --- | --- |
| `public/icon-192.png`, `icon-512.png` | иконка PWA и APK |
| `public/icon-maskable-*.png` | адаптивная иконка Android (знак уже в безопасной зоне) |
| `public/icon-manager-*.png` | ярлык «Приложение №2» в манифесте (индиго-золотой щит) |
| `public/apple-touch-icon.png` | иконка на домашнем экране iOS |
| `resources/icon.png` (1024) | исходник для `@capacitor/assets` |
| `resources/splash.png`, `splash-manager.png` (2732×2732) | нативная заставка APK |

Нативная заставка (то, что видно до загрузки WebView):

```bash
npm install -D @capacitor/assets
npx capacitor-assets generate --android      # разложит иконки и сплэши по android/
npx cap sync android
```

После этого в APK порядок такой: заставка Android (знак на тёмном фоне) → WebView
загружает `index.html` с мгновенной заставкой (без белого мига) → короткая
анимированная заставка приложения → интерфейс. Три этапа склеены по цвету
`#05080F`, поэтому перехода «вспышка белого» нет.

Если `@capacitor/assets` не используется, APK всё равно покажет заставку
Android 12+ автоматически (по иконке приложения) и мгновенную заставку из
`index.html` — просто без отдельной картинки.
