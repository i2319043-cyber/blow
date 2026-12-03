/**
 * Генерация учётных данных руководителя для VPS (v3.16).
 *
 * Зачем утилита: в env нельзя класть пароль, а хеш руками не напишешь.
 * Скрипт делает три вещи:
 *   1. считает scrypt-хеш пароля (формат `scrypt$salt$hash`);
 *   2. генерирует секрет TOTP и otpauth-ссылку для аутентификатора;
 *   3. печатает готовые строки для /etc/opciya.env.
 *
 * Запуск (пароль читается из stdin, чтобы не осесть в истории команд).
 * Скрипт на TypeScript, поэтому запускается через tsx — он есть и в проде:
 *   read -rs -p "Пароль руководителя: " PW && printf '%s\n' "$PW" | \
 *     npx tsx server/tools/managerCredentials.ts --login boss
 *
 * Проверка результата без сервера:
 *   MANAGER_TOTP_SECRET=<секрет> npx tsx server/tools/managerCredentials.ts --login boss --verify 123456
 */
import { createInterface } from 'node:readline';
import { fingerprint, generateTotp, generateTotpSecret, hashPassword, totpUri, verifyTotp } from '../totp.js';

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1) return undefined;
  const value = process.argv[index + 1];
  return value && !value.startsWith('--') ? value : '';
}

async function readStdinLine(): Promise<string> {
  const rl = createInterface({ input: process.stdin, terminal: false });
  for await (const line of rl) {
    rl.close();
    return line.trim();
  }
  return '';
}

async function main(): Promise<void> {
  const login = (arg('login') || '').trim();
  if (!login) {
    console.error('Использование: npx tsx server/tools/managerCredentials.ts --login <логин> [--verify <код>]');
    process.exit(1);
  }

  const existingSecret = process.env.MANAGER_TOTP_SECRET?.trim();
  const verifyCode = arg('verify');

  // Режим проверки: убедиться, что TOTP-секрет и код из аутентификатора сходятся.
  if (verifyCode !== undefined) {
    if (!existingSecret) {
      console.error('Для --verify нужен MANAGER_TOTP_SECRET в окружении.');
      process.exit(1);
    }
    const ok = verifyTotp(existingSecret, verifyCode, Date.now());
    console.log(ok ? 'OK: код подходит к секрету' : 'FAIL: код не подходит (проверьте часы устройства)');
    process.exit(ok ? 0 : 1);
  }

  if (process.stdin.isTTY) {
    console.error('Пароль нужно подать через stdin: read -rs ... | npx tsx server/tools/managerCredentials.ts --login ' + login);
    process.exit(1);
  }

  const password = await readStdinLine();
  if (password.length < 10) {
    console.error('Пароль короче 10 символов — для реального входа это мало.');
    process.exit(1);
  }

  const secret = generateTotpSecret();
  const now = Date.now();

  console.log('# Добавьте эти строки в /etc/opciya.env (права 600) и перезапустите сервис:');
  console.log(`MANAGER_LOGIN=${login}`);
  // Single quotes preserve literal '$' characters in Docker Compose env files.
  console.log(`MANAGER_PASSWORD_HASH='${hashPassword(password)}'`);
  console.log(`MANAGER_TOTP_SECRET=${secret}`);
  console.log('');
  console.log('# Секрет для приложения-аутентификатора (QR или ручной ввод):');
  console.log(totpUri(secret, login));
  console.log(`# Отпечаток секрета (для сверки в логах): ${fingerprint(secret)}`);
  console.log(`# Текущий код на сервере (для проверки синхронизации часов): ${generateTotp(secret, now)}`);
  console.log('');
  console.log('# Проверка через 30 секунд с кодом из аутентификатора:');
  console.log(`#   MANAGER_TOTP_SECRET=${secret} npx tsx server/tools/managerCredentials.ts --login ${login} --verify <код>`);
}

void main();
