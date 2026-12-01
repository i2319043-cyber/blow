/**
 * Ротация ключа сессий на живом сервере (v3.23).
 *
 * Сценарий владельца: поменяли SESSION_SECRET и перезапустили контейнер.
 * Ожидание — пользователи не вылетают, если старый ключ указан в
 * SESSION_SECRET_PREVIOUS, и вылетают, если его не указать.
 *
 * Оба сервера работают на одном DATA_DIR: так проверяется именно ротация ключа,
 * а не переезд данных (их переносит store.sqlite).
 */
import { describe, expect, it } from 'vitest';
import { login, makeApi, startQaServer } from './harness.js';

const OLD = 'qa-old-secret-0123456789abcdef0123456789abcdef';
const NEW = 'qa-new-secret-fedcba9876543210fedcba9876543210';

describe('ротация SESSION_SECRET', () => {
  it('старый токен живёт с PREVIOUS и умирает без него', async () => {
    const first = await startQaServer({ env: { SESSION_SECRET: OLD } });
    let dataDir: string;
    let oldToken: string;
    let oldRefresh: string;
    let userId: string;
    try {
      const api = makeApi(first.base);
      const session = await login(api, 'rotation@qa.local');
      oldToken = session.token;
      oldRefresh = session.refreshToken;
      userId = session.userId;
      dataDir = first.dataDir;

      const keys = await api<{ auth: { keys: { kid: string; previousKids: string[] } } }>(
        '/api/v1/health',
      );
      expect(keys.data.auth.keys.previousKids).toEqual([]);
    } finally {
      await first.stop();
    }

    // Перезапуск: новый секрет + старый в связке
    const second = await startQaServer({
      dataDir,
      env: { SESSION_SECRET: NEW, SESSION_SECRET_PREVIOUS: OLD },
    });
    try {
      const api = makeApi(second.base);
      const me = await api<{ user: { contact: string } }>('/api/v1/account/me', { token: oldToken });
      expect(me.status).toBe(200);
      expect(me.data.user.contact).toBe('rotation@qa.local');

      const health = await api<{ auth: { keys: { kid: string; previousKids: string[] } } }>(
        '/api/v1/health',
      );
      expect(health.data.auth.keys.previousKids).toHaveLength(1);
      expect(health.data.auth.keys.kid).not.toBe(health.data.auth.keys.previousKids[0]);

      // Refresh-токен при ротации ключа не страдает: он хранится хешем в сторе
      const refreshed = await api<{ sessionToken: string }>('/api/v1/auth/refresh', {
        body: { refreshToken: oldRefresh },
      });
      expect(refreshed.status).toBe(200);

      // Выданный сейчас токен подписан новым ключом
      const fresh = await api<{ sessionToken: string; user: { id: string } }>('/api/v1/auth/session', {
        body: {
          displayName: 'QA',
          contact: 'rotation-new@qa.local',
          consent152Fz: true,
          acceptEduMode: true,
        },
      });
      expect(fresh.status).toBe(200);
      const freshMe = await api('/api/v1/account/me', { token: fresh.data.sessionToken });
      expect(freshMe.status).toBe(200);
    } finally {
      await second.stop();
    }

    // Ещё один перезапуск: PREVIOUS убран → старый токен больше не принимается.
    // В NODE_ENV=test middleware не блокирует запрос (он включён только в проде),
    // поэтому признак отказа — другой пользователь в ответе: сервер не узнал
    // личность из токена и отдал данные пользователя по умолчанию.
    const third = await startQaServer({ dataDir, env: { SESSION_SECRET: NEW } });
    try {
      const api = makeApi(third.base);
      const me = await api<{ error?: string; user?: { id: string } }>('/api/v1/account/me', {
        token: oldToken,
      });
      const identityLost = me.status === 401 || me.data.user?.id !== userId;
      expect(identityLost).toBe(true);
    } finally {
      await third.stop();
    }
  }, 120_000);
});
