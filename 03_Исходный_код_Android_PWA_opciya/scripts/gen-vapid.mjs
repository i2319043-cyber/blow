#!/usr/bin/env node
/**
 * VAPID-ключи для Web Push без зависимостей (v3.21).
 *
 * Зачем отдельный скрипт, если есть `npm run push:vapid`: тот тянет `tsx` и
 * `web-push`, то есть требует установленных node_modules. Этот файл работает
 * на голом Node и нужен bootstrap-скрипту на свежем VPS и Termux-установке,
 * где зависимостей ещё нет.
 *
 * Формат ключей совпадает с `webpush.generateVAPIDKeys()`:
 *  • публичный  — несжатая точка P-256 (0x04 || X || Y), 65 байт → base64url;
 *  • приватный — скаляр d, 32 байта → base64url.
 *
 * Запуск:  node scripts/gen-vapid.mjs
 */
import { generateKeyPairSync } from 'node:crypto';

const base64url = (buffer) => buffer.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });

// Приватный скаляр: JWK отдаёт d в base64url
const privateJwk = privateKey.export({ format: 'jwk' });
// Публичная точка: JWK отдаёт x и y уже в base64url
const publicJwk = publicKey.export({ format: 'jwk' });

if (!privateJwk.d || !publicJwk.x || !publicJwk.y) {
  console.error('Не удалось извлечь компоненты ключа');
  process.exit(1);
}

const toBuffer = (value) => Buffer.from(value.replace(/-/g, '+').replace(/_/g, '/'), 'base64');

const publicRaw = Buffer.concat([Buffer.from([0x04]), toBuffer(publicJwk.x), toBuffer(publicJwk.y)]);
const privateRaw = toBuffer(privateJwk.d);

if (publicRaw.length !== 65 || privateRaw.length !== 32) {
  console.error(`Неожиданная длина ключей: public=${publicRaw.length}, private=${privateRaw.length}`);
  process.exit(1);
}

const subject = process.argv[2] || 'mailto:admin@example.com';

console.log('# Скопируйте в deploy/.env (или /etc/opciya.env) на сервере:\n');
console.log(`VAPID_PUBLIC_KEY=${base64url(publicRaw)}`);
console.log(`VAPID_PRIVATE_KEY=${base64url(privateRaw)}`);
console.log(`VAPID_SUBJECT=${subject}\n`);
console.log('# VAPID_SUBJECT замените на свой mailto: — этого требуют push-сервисы.');
console.log('# Смена ключей обесценивает подписки: пользователи включают уведомления заново.');
