/**
 * Вход руководителя (Приложение №2) для реального хостинга.
 *
 * Три режима:
 *  • `credentials` — MANAGER_LOGIN + scrypt-хеш пароля (+ TOTP, если задан
 *    MANAGER_TOTP_SECRET). Основной режим VPS;
 *  • `demo` — MANAGER_DEMO_CODE из env. Только вне прода и только для стенда;
 *  • `disabled` — в проде нет ни учётных данных, ни явного разрешения на демо.
 *
 * Проверка вынесена из маршрута, чтобы покрыть её юнит-тестами без сервера.
 */
import { isProductionEnv } from './config.js';
import { verifyPassword, verifyTotp } from './totp.js';

export interface ManagerCredentials {
  login: string;
  passwordHash: string;
  totpSecret: string | null;
}

export interface ManagerLoginInput {
  login: string;
  password: string;
  totp?: string;
}

export type ManagerCheckResult = 'ok' | 'invalid' | 'totp_required' | 'totp_invalid' | 'not_configured';

export function readManagerCredentials(env: NodeJS.ProcessEnv = process.env): ManagerCredentials | null {
  const login = (env.MANAGER_LOGIN || '').trim();
  const passwordHash = (env.MANAGER_PASSWORD_HASH || '').trim();
  if (!login || !passwordHash) return null;
  return {
    login,
    passwordHash,
    totpSecret: (env.MANAGER_TOTP_SECRET || '').trim() || null,
  };
}

/**
 * Демо-код действует только вне прода. В проде — лишь при явном
 * ALLOW_DEMO_MANAGER=1 (пилот), и тогда об этом предупреждает validateConfig.
 */
export function readDemoManagerCode(env: NodeJS.ProcessEnv = process.env): string | null {
  if (isProductionEnv(env) && env.ALLOW_DEMO_MANAGER !== '1') return null;
  return env.MANAGER_DEMO_CODE || 'DEMO-MANAGER';
}

/**
 * Проверка логина/пароля/TOTP.
 *
 * Порядок важен: при неверном пароле не сообщаем, что «код не тот» — иначе
 * по ответам можно перебирать пароль, минуя TOTP.
 */
export function verifyManagerLogin(
  input: ManagerLoginInput,
  credentials: ManagerCredentials,
  nowMs: number = Date.now(),
): ManagerCheckResult {
  const loginMatches = input.login.trim().toLowerCase() === credentials.login.toLowerCase();
  const passwordMatches = verifyPassword(input.password, credentials.passwordHash);
  if (!loginMatches || !passwordMatches) return 'invalid';

  if (credentials.totpSecret) {
    if (!input.totp) return 'totp_required';
    if (!verifyTotp(credentials.totpSecret, input.totp, nowMs)) return 'totp_invalid';
  }
  return 'ok';
}
