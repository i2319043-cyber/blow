/**
 * Конфигурация Capacitor для сборки нативного Android APK из веб-сборки dist/
 * (Этап 5).
 *
 * Установка на машине разработчика (нужны JDK 21 и Android SDK):
 *   npm ci
 *   npm run build
 *   npx cap add android          # создаёт папку android/ (в git не коммитим)
 *   npx cap sync android
 *   npx cap open android         # или: cd android && ./gradlew assembleDebug
 *
 * Плагины приложения (используются в src/utils/native.ts):
 *   @capacitor/status-bar — цвет строки состояния под тему (тёмная/светлая);
 *   @capacitor/haptics    — виброотклик, т.к. navigator.vibrate в WebView нет;
 *   @capacitor/app        — системная кнопка «Назад»: закрыть меню/модалку,
 *                           вернуться на график, и только потом свернуть APK.
 *   @capacitor/push-notifications (v3.22) — FCM-уведомления в APK: в WebView
 *                           нет Push API, поэтому Web Push в установленном
 *                           приложении молчит, а FCM работает. Плагин регистрирует
 *                           устройство и отдаёт токен в src/utils/nativePush.ts.
 *
 * FCM включается только при наличии android/app/google-services.json
 * (владелец создаёт его в консоли Firebase: Project settings → Your apps →
 * Android → google-services.json) и запуска scripts/patch-android-fcm.py —
 * он подключает плагин google-services в Gradle. Без файла APK собирается
 * как раньше, просто без пуш-уведомлений.
 *
 * В браузере и в PWA все нативные вызовы — no-op (проверка isNativePlatform()),
 * поэтому один и тот же бандл обслуживает веб и APK.
 */
import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'ru.opciya.trainer',
  appName: 'Опция',
  webDir: 'dist',
  android: {
    backgroundColor: '#0B1120',
    allowMixedContent: false,
    captureInput: true,
    // Для отладки WebView в Chrome DevTools: adb forward + chrome://inspect
    webContentsDebuggingEnabled: false,
  },
  server: {
    androidScheme: 'https',
    // Для подключения к боевому серверу укажите URL после выбора хостинга:
    // url: 'https://api.yourdomain.ru',
  },
  plugins: {
    // Значения по умолчанию; в рантайме синхронизируются с темой приложения
    StatusBar: {
      style: 'DARK',
      backgroundColor: '#0B1120',
      overlaysWebView: false,
    },
    // Haptics и App не имеют настроек: поведение задаётся в коде (native.ts),
    // чтобы кнопка «Назад» знала о состоянии интерфейса.
  },
};

export default config;
