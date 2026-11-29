# 3D Атлас Мира — iOS (WKWebView)

Нативное приложение-оболочка: тот же HTML внутри `WKWebView`, как Android APK.

Подписать и поставить на iPhone **можно только на Mac с Xcode** и Apple ID. GitHub сам IPA для App Store не подпишет без вашего сертификата.

## Запуск на своём iPhone (бесплатный Apple ID)

1. Mac: установите Xcode из App Store.
2. Откройте `ios-atlas/AtlasMira.xcodeproj`.
3. Сверху выберите свой Team (Apple ID) — Signing & Capabilities → Automatically manage signing.
4. Подключите iPhone кабелем, выберите его как destination.
5. Play. На телефоне: Настройки → Основные → VPN и управление устройством → доверить разработчику.

Бесплатная подпись живёт **~7 дней**, потом нужно снова нажать Run в Xcode.

## TestFlight / App Store

Нужен [Apple Developer](https://developer.apple.com) за 99 $/год.

1. Тот же проект, Bundle ID `ru.atlas3d.mira`.
2. Product → Archive.
3. Distribute App → App Store Connect / TestFlight.

Секреты и пароль Apple **не присылайте в чат**.

## Обновить HTML

Скопируйте свежий `3D-Atlas-Mira-offline.html` в `ios-atlas/AtlasMira/index.html` и соберите снова.
