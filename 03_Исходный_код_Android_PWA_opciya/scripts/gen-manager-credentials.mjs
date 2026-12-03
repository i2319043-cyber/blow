#!/usr/bin/env node
/**
 * Учётные данные руководителя (Приложение №2) без зависимостей (v3.21).
 *
 * Формат хеша обязан совпадать с `server/totp.ts`: `scrypt$<saltHex>$<hashHex>`,
 * scrypt с параметрами по умолчанию Node (N=16384, r=8, p=1), соль 16 байт,
 * ключ 32 байта, пароль нормализуется в NFKC. Если поменять параметры, сервер
 * перестанет пускать руководителя — поэтому скрипт повторяет их буквально.
 *
 * Секрет TOTP — base32 (алфавит A-Z2-7), 20 случайных байт (32 символа), как
 * `generateTotpSecret()`.
 *
 * Запуск (пароль читается из stdin, чтобы не оставаться в истории shell):
 *   read -rs -p "Пароль: " PW && printf '%s' "$PW" | node scripts/gen-manager-credentials.mjs boss
 */
import { randomBytes, scryptSync } from 'node:crypto';

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32Encode(buffer) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 0x1f];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 0x1f];
  return out;
}

function readStdin() {
  return new Promise((resolve, reject) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      data += chunk;
    });
    process.stdin.on('end', () => resolve(data));
    process.stdin.on('error', reject);
  });
}

const login = (process.argv[2] || 'boss').trim().toLowerCase();
if (!/^[a-z0-9._-]{3,32}$/.test(login)) {
  console.error('Логин: 3–32 символа, латиница/цифры/точка/дефис/подчёркивание');
  process.exit(1);
}

const password = (await readStdin()).replace(/\r?\n$/, '');
if (password.length < 10) {
  console.error('Пароль короче 10 символов — так нельзя: это вход руководителя.');
  process.exit(1);
}

const salt = randomBytes(16);
const hash = scryptSync(password.normalize('NFKC'), salt, 32);
const passwordHash = `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
const totpSecret = base32Encode(randomBytes(20));

console.log('# Скопируйте в deploy/.env (или /etc/opciya.env) на сервере:\n');
console.log(`MANAGER_LOGIN=${login}`);
// Single quotes are required in Compose .env files: otherwise '$' followed by
// a-f can be treated as an interpolation variable and corrupt the scrypt hash.
console.log(`MANAGER_PASSWORD_HASH='${passwordHash}'`);
console.log(`MANAGER_TOTP_SECRET=${totpSecret}\n`);
console.log('# Секрет TOTP введите в приложение-аутентификатор (Google Authenticator, Aegis,');
console.log('# 1Password и т.п.) вручную: issuer «Опция», аккаунт «' + login + '», тип «по времени».');
console.log('# Если TOTP не нужен, удалите строку MANAGER_TOTP_SECRET — вход будет по паролю.');
