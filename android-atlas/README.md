# 3D Атлас Мира — Android

Готовый проект для Android Studio. Сам `.apk` в этой среде собрать нельзя (нет JDK и Android SDK). Сборка у вас на компьютере занимает пару минут.

## Как получить APK

1. Установите [Android Studio](https://developer.android.com/studio).
2. **File → Open** → папка `android-atlas`.
3. Дождитесь Gradle Sync.
4. **Build → Build Bundle(s) / APK(s) → Build APK(s)**.
5. Готовый файл:
   `android-atlas/app/build/outputs/apk/debug/app-debug.apk`

Перекиньте APK на телефон. Если система блокирует: **Настройки → безопасность → установка из этого источника**.

Для установки «как из магазина» сделайте **Build → Generate Signed Bundle / APK** и создайте свой ключ.

## Что внутри

- HTML атласа лежит в `app/src/main/assets/index.html`.
- Приложение — полноэкранный WebView: глобус, заставка, карточка страны.
- Интернет нужен только для погоды, NOAA, новостей. Карта стран работает офлайн.

Если обновите HTML на компьютере — скопируйте новый файл поверх `assets/index.html` и соберите APK снова.
