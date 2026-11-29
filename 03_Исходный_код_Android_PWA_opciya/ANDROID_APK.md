# Сборка Android APK для приложения «Опция» (Этап 1)

Приложение спроектировано в формате **Android-first PWA + Capacitor-ready**. Установить его на смартфон можно двумя способами:

## Способ 1: Мгновенная установка как PWA (без Play Market)
1. Запустите сервер и откройте адрес приложения в **Google Chrome на Android** по HTTPS.
2. Нажмите в боковом меню `☰` → **«Установить «Опцию» на Android»** (или `⋮` в Chrome → *Установить приложение*).
3. На рабочем столе Android появится иконка **«Опция»**, приложение откроется на весь экран без адресной строки и будет кэшировать интерфейс через `public/sw.js`.

## Способ 2: Сборка нативного `.apk` / `.aab` через Capacitor
Требуется Node.js 20+, JDK 17+ и Android Studio (Android SDK).

```bash
cd opciya
npm install
npm install @capacitor/core @capacitor/android
npm install -D @capacitor/cli

# 1. Собрать production-бандл фронтенда в dist/
npm run build

# 2. Создать Android-проект на базе capacitor.config.ts
npx cap add android
npx cap sync android

# 3. Открыть в Android Studio и выполнить Build -> Build APK(s)
npx cap open android
```

## Что уже адаптировано под Android
- Управление одной рукой (экран от `360 px`), безопасные отступы `env(safe-area-inset-bottom)`.
- Масштабирование графика **двумя пальцами (Pinch-to-Zoom)** и свайп-прокрутка истории (`touch-action: none`).
- Защита от случайных нажатий (окно подтверждения прогноза), PIN-блокировка экрана и тёмная/дневная темы.
- Офлайн-очередь сообщений в Чате и авто-переподключение WebSocket.
