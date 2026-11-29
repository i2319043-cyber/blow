// Конфигурация Capacitor для сборки нативного Android APK из веб-сборки dist/
// Установка на машине разработчика:
//   npm i @capacitor/core @capacitor/cli @capacitor/android
//   npm run build && npx cap add android && npx cap sync android && npx cap open android

const config = {
  appId: 'ru.opciya.trainer',
  appName: 'Опция',
  webDir: 'dist',
  bundledWebRuntime: false,
  android: {
    backgroundColor: '#0B1120',
    allowMixedContent: false,
    captureInput: true,
    webContentsDebuggingEnabled: false,
  },
  server: {
    androidScheme: 'https',
    // Для подключения к вашему боевому серверу укажите URL после выбора хостинга:
    // url: 'https://api.yourdomain.ru',
  },
};

export default config;
