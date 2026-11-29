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
- `@capacitor/app` — системная кнопка «Назад».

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
и подхватывает ровно три плагина (`app@7.1.2`, `haptics@7.0.5`, `status-bar@7.0.6`).
Сама Gradle-сборка APK здесь не выполнялась — нет Android SDK, это шаг на машине разработчика.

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

## Известные ограничения

- HTTPS обязателен для установки PWA и для service worker (на localhost — исключение).
- Вопрос хостинга отложен: в `capacitor.config.ts` поле `server.url` закомментировано.
- Папка `android/` не хранится в git: её содержимое генерируется `cap add android` и должно
  пересобираться после смены плагинов.
