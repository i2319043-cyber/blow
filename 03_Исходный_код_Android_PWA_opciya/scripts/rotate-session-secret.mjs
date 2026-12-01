#!/usr/bin/env node
/**
 * Ротация ключа подписи сессий (v3.23).
 *
 * Зачем: `SESSION_SECRET` подписывает токены. Пока он один, любая его смена
 * мгновенно разлогинивает всех — поэтому на практике секрет не меняли годами,
 * а это и есть риск. Сервер понимает связку: `SESSION_SECRET` подписывает,
 * `SESSION_SECRET_PREVIOUS` (список) ещё принимает.
 *
 * Скрипт не трогает файлы: он печатает новый секрет и готовый блок для `.env`.
 * Так его можно запустить и в Termux, и в Codespaces, и на VPS — а вставить
 * строки владелец может сам, осознанно.
 *
 * Использование:
 *   node scripts/rotate-session-secret.mjs                 # только новый секрет
 *   SESSION_SECRET=$(...) node scripts/rotate-session-secret.mjs --keep
 *                                                          # новый + старый как previous
 */
import crypto from 'node:crypto';

const keep = process.argv.includes('--keep');
const previous = (process.env.SESSION_SECRET || '').trim();
const fresh = crypto.randomBytes(32).toString('hex');

console.log('# Новый ключ подписи сессий (64 hex-символа)');
console.log(`SESSION_SECRET=${fresh}`);

if (keep && previous.length >= 32) {
  console.log('# Старый секрет остаётся в связке, пока живут выданные им токены');
  console.log(`SESSION_SECRET_PREVIOUS=${previous}`);
} else {
  console.log('# Если старые сессии должны продолжить работать, добавьте старый ключ:');
  console.log('# SESSION_SECRET_PREVIOUS=<текущий SESSION_SECRET>');
}

console.log(`
# Порядок действий:
#   1. вписать строки выше в deploy/.env (или /etc/opciya.env);
#   2. docker compose up -d api  (перезапуск без пересборки);
#   3. проверка: curl -s https://<домен>/api/v1/health | grep -o '"keys":{[^}]*}'
#      → kid сменился, старый виден в previousKids;
#   4. через сутки (дольше TTL access-токена — 2 ч) убрать SESSION_SECRET_PREVIOUS
#      и перезапустить ещё раз: связка станет одноэлементной.
#
# Отзыв всех сессий сразу — просто не задавать SESSION_SECRET_PREVIOUS.
`);
