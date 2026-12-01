/**
 * Генерация VAPID-пары для Web Push (v3.19).
 *
 * Запуск: `npm run push:vapid` (можно с телефона в Termux или Codespace).
 * Выводит готовые строки для `.env` на VPS и для секретов CI.
 *
 * Приватный ключ — секрет: он позволяет отправлять push от имени приложения.
 * Публичный ключ уходит клиенту и секретом не является.
 */
import webpush from 'web-push';

const keys = webpush.generateVAPIDKeys();

console.log('# Скопируйте в .env на сервере (или в секреты хостинга):\n');
console.log(`VAPID_PUBLIC_KEY=${keys.publicKey}`);
console.log(`VAPID_PRIVATE_KEY=${keys.privateKey}`);
console.log('VAPID_SUBJECT=mailto:admin@example.com\n');
console.log('# VAPID_SUBJECT замените на свой контакт — этого требуют push-сервисы.');
console.log('# После смены ключей старые подписки устройств перестают работать:');
console.log('# пользователям нужно заново включить уведомления в Кабинете.');
console.log('# В репозиторий .env не коммитьте.');
