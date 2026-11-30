/**
 * Проверки конфигурации для хостинга (v3.16).
 *
 * Смысл тестов: приложение не должно молча стартовать в проде с дефолтным
 * секретом, демо-входом руководителя или CORS «*». Каждый такой случай —
 * отдельный error/warn, и его наличие проверяется здесь.
 */
import { describe, expect, it } from 'vitest';
import {
  CAPACITOR_ORIGINS,
  hasErrors,
  hasManagerCredentials,
  isProductionEnv,
  readConfig,
  validateConfig,
} from '../../server/config.js';

const STRONG_SECRET = 'a'.repeat(48);

function prodEnv(patch: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    NODE_ENV: 'production',
    SESSION_SECRET: STRONG_SECRET,
    MANAGER_LOGIN: 'boss',
    MANAGER_PASSWORD_HASH: `scrypt$${'0'.repeat(32)}$${'a'.repeat(64)}`,
    MANAGER_TOTP_SECRET: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ',
    DATA_DIR: '/var/lib/opciya',
    ...patch,
  };
}

const keys = (issues: ReturnType<typeof validateConfig>, level: string) =>
  issues.filter((i) => i.level === level).map((i) => i.key);

describe('readConfig', () => {
  it('прод определяется по NODE_ENV или SERVE_STATIC', () => {
    expect(isProductionEnv({ NODE_ENV: 'production' })).toBe(true);
    expect(isProductionEnv({ SERVE_STATIC: '1' })).toBe(true);
    expect(isProductionEnv({ NODE_ENV: 'development' })).toBe(false);
  });

  it('в проде без ALLOWED_ORIGINS разрешены только WebView-источники APK', () => {
    const config = readConfig(prodEnv());
    expect(config.corsOrigins).toEqual(CAPACITOR_ORIGINS);
    expect(config.logFormat).toBe('json');
    expect(config.managerAuth).toBe('credentials');
  });

  it('явный список источников разбирается по запятой и дополняется WebView APK', () => {
    const config = readConfig(prodEnv({ ALLOWED_ORIGINS: 'https://a.example, https://b.example' }));
    expect(config.corsOrigins).toEqual(
      expect.arrayContaining(['https://a.example', 'https://b.example', ...CAPACITOR_ORIGINS]),
    );
    expect(config.corsOrigins).toHaveLength(2 + CAPACITOR_ORIGINS.length);
  });

  it('дубли в списке источников не появляются', () => {
    const config = readConfig(prodEnv({ ALLOWED_ORIGINS: 'https://localhost,https://localhost' }));
    expect(config.corsOrigins).toEqual(CAPACITOR_ORIGINS);
  });

  it('в разработке CORS открыт и логи читаемые', () => {
    const config = readConfig({ NODE_ENV: 'development' });
    expect(config.corsOrigins).toBe('*');
    expect(config.logFormat).toBe('pretty');
    expect(config.managerAuth).toBe('demo');
  });

  it('без учётных данных руководителя в проде вход выключен', () => {
    expect(readConfig({ NODE_ENV: 'production' }).managerAuth).toBe('disabled');
  });

  it('порт и хост читаются из env', () => {
    const config = readConfig({ API_PORT: '8080', API_HOST: '0.0.0.0' });
    expect(config.port).toBe(8080);
    expect(config.host).toBe('0.0.0.0');
  });
});

describe('validateConfig: прод', () => {
  it('корректная конфигурация не даёт ошибок', () => {
    expect(hasErrors(validateConfig(prodEnv()))).toBe(false);
  });

  it('без секрета — error', () => {
    expect(keys(validateConfig(prodEnv({ SESSION_SECRET: '' })), 'error')).toContain('SESSION_SECRET');
  });

  it('короткий секрет и заготовка из примера — error', () => {
    expect(keys(validateConfig(prodEnv({ SESSION_SECRET: 'short' })), 'error')).toContain('SESSION_SECRET');
    expect(
      keys(validateConfig(prodEnv({ SESSION_SECRET: 'замените-на-32-случайных-байта' })), 'error'),
    ).toContain('SESSION_SECRET');
  });

  it('без учётных данных руководителя — error, с ALLOW_DEMO_MANAGER — warn', () => {
    const env = prodEnv({ MANAGER_LOGIN: '', MANAGER_PASSWORD_HASH: '' });
    expect(keys(validateConfig(env), 'error')).toContain('MANAGER_LOGIN');
    const pilot = validateConfig({ ...env, ALLOW_DEMO_MANAGER: '1' });
    expect(keys(pilot, 'error')).not.toContain('MANAGER_LOGIN');
    expect(keys(pilot, 'warn')).toContain('MANAGER_LOGIN');
  });

  it('битый формат хеша пароля — error', () => {
    expect(
      keys(validateConfig(prodEnv({ MANAGER_PASSWORD_HASH: 'plain-password' })), 'error'),
    ).toContain('MANAGER_PASSWORD_HASH');
  });

  it('legacy-идентификация в проде запрещена', () => {
    expect(keys(validateConfig(prodEnv({ ALLOW_LEGACY_IDENTITY: '1' })), 'error')).toContain(
      'ALLOW_LEGACY_IDENTITY',
    );
  });

  it('предупреждает про CORS «*», json-стор, частый дебаунс и отсутствие DATA_DIR', () => {
    const warns = keys(
      validateConfig(
        prodEnv({
          ALLOWED_ORIGINS: '*',
          STORE_BACKEND: 'json',
          STORE_SAVE_DEBOUNCE_MS: '300',
          DATA_DIR: '',
        }),
      ),
      'warn',
    );
    expect(warns).toEqual(
      expect.arrayContaining(['ALLOWED_ORIGINS', 'STORE_BACKEND', 'STORE_SAVE_DEBOUNCE_MS', 'DATA_DIR']),
    );
  });

  it('рекомендованный дебаунс 2000 мс не вызывает предупреждений', () => {
    expect(keys(validateConfig(prodEnv({ STORE_SAVE_DEBOUNCE_MS: '2000' })), 'warn')).not.toContain(
      'STORE_SAVE_DEBOUNCE_MS',
    );
  });
});

describe('validateConfig: разработка и тесты', () => {
  it('не требует прод-секрета и прод-учёток', () => {
    const issues = validateConfig({ NODE_ENV: 'test', MANAGER_DEMO_CODE: 'QA-MANAGER' });
    expect(hasErrors(issues)).toBe(false);
  });

  it('подсказывает про дефолтный демо-код', () => {
    expect(keys(validateConfig({ NODE_ENV: 'test' }), 'warn')).toContain('MANAGER_DEMO_CODE');
  });
});

describe('hasManagerCredentials', () => {
  it('нужны и логин, и хеш', () => {
    expect(hasManagerCredentials({ MANAGER_LOGIN: 'boss' })).toBe(false);
    expect(hasManagerCredentials({ MANAGER_PASSWORD_HASH: 'scrypt$aa$bb' })).toBe(false);
    expect(hasManagerCredentials({ MANAGER_LOGIN: 'boss', MANAGER_PASSWORD_HASH: 'scrypt$aa$bb' })).toBe(true);
  });
});
