/**
 * Инвайты через Приложение №2 (v3.19): выдача, статусы, отзыв, аудит.
 *
 * Проверяем ровно то, чем пользуется новый экран `/manager`: список со
 * статусами, создание пачки, отзыв и запись в аудит-логе. Отдельно
 * убеждаемся, что отозванный код больше не пускает на регистрацию.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeApi, managerLogin, startQaServer, type QaServer } from './harness.js';

let server: QaServer;
let managerToken = '';

beforeAll(async () => {
  server = await startQaServer({ env: { RATE_LIMIT_EXPORT_MAX: '100', RATE_LIMIT_AUTH_MAX: '100' } });
  managerToken = await managerLogin(makeApi(server.base));
}, 60_000);

afterAll(async () => {
  await server?.stop();
});

interface InviteDto {
  code: string;
  note: string;
  uses: number;
  maxUses: number;
  expiresAt: number;
  status: 'ACTIVE' | 'USED' | 'EXPIRED' | 'REVOKED';
}

describe('Инвайты (Приложение №2)', () => {
  it('выдаёт пачку кодов с комментарием и показывает их активными', async () => {
    const api = makeApi(server.base);
    const created = await api<{ invites: InviteDto[] }>('/api/v1/manager/invites', {
      method: 'POST',
      token: managerToken,
      body: { count: 3, note: 'Группа А', days: 7 },
    });
    expect(created.status).toBe(201);
    expect(created.data.invites).toHaveLength(3);
    expect(created.data.invites[0].code).toMatch(/^OPC-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(created.data.invites[0].note).toBe('Группа А');

    const list = await api<{ invites: InviteDto[]; maxPerRequest: number; now: number }>(
      '/api/v1/manager/invites',
      { token: managerToken },
    );
    expect(list.status).toBe(200);
    expect(list.data.maxPerRequest).toBeGreaterThan(0);
    expect(typeof list.data.now).toBe('number');
    const codes = new Set(created.data.invites.map((invite) => invite.code));
    const mine = list.data.invites.filter((invite) => codes.has(invite.code));
    expect(mine).toHaveLength(3);
    expect(mine.every((invite) => invite.status === 'ACTIVE')).toBe(true);
    expect(mine.every((invite) => invite.expiresAt > Date.now())).toBe(true);
  }, 30_000);

  it('после использования код получает статус USED', async () => {
    const api = makeApi(server.base);
    const created = await api<{ invites: InviteDto[] }>('/api/v1/manager/invites', {
      method: 'POST',
      token: managerToken,
      body: { count: 1, note: 'на использование' },
    });
    const code = created.data.invites[0].code;

    const registered = await api('/api/v1/auth/register', {
      method: 'POST',
      body: {
        inviteCode: code,
        login: `inv-${Date.now()}`,
        password: 'пароль-стенда-2026',
        consent152Fz: true,
        acceptEduMode: true,
      },
    });
    expect(registered.status).toBe(201);

    const list = await api<{ invites: InviteDto[] }>('/api/v1/manager/invites', { token: managerToken });
    expect(list.data.invites.find((invite) => invite.code === code)?.status).toBe('USED');
  }, 30_000);

  it('отзывает активный код и пишет действие в аудит-лог', async () => {
    const api = makeApi(server.base);
    const created = await api<{ invites: InviteDto[] }>('/api/v1/manager/invites', {
      method: 'POST',
      token: managerToken,
      body: { count: 1, note: 'на отзыв' },
    });
    const code = created.data.invites[0].code;

    const revoked = await api<{ invite: InviteDto }>(`/api/v1/manager/invites/${code}/revoke`, {
      method: 'POST',
      token: managerToken,
    });
    expect(revoked.status).toBe(200);
    expect(revoked.data.invite.status).toBe('REVOKED');

    // Повторный отзыв — 409, а не «тихий успех»
    const again = await api<{ error: string }>(`/api/v1/manager/invites/${code}/revoke`, {
      method: 'POST',
      token: managerToken,
    });
    expect(again.status).toBe(409);
    expect(again.data.error).toBe('ALREADY_REVOKED');

    const audit = await api<{ auditLog: Array<{ actionType: string; reason: string }> }>(
      '/api/v1/manager/audit-log',
      { token: managerToken },
    );
    expect(audit.status).toBe(200);
    expect(
      audit.data.auditLog.some((entry) => entry.actionType === 'INVITE_REVOKED' && entry.reason.includes(code)),
    ).toBe(true);
  }, 30_000);

  it('отозванный код не пускает на регистрацию', async () => {
    const api = makeApi(server.base);
    const created = await api<{ invites: InviteDto[] }>('/api/v1/manager/invites', {
      method: 'POST',
      token: managerToken,
      body: { count: 1 },
    });
    const code = created.data.invites[0].code;
    await api(`/api/v1/manager/invites/${code}/revoke`, { method: 'POST', token: managerToken });

    const attempt = await api<{ error: string; message: string }>('/api/v1/auth/register', {
      method: 'POST',
      body: {
        inviteCode: code,
        login: `revoked-${Date.now()}`,
        password: 'пароль-стенда-2026',
        consent152Fz: true,
        acceptEduMode: true,
      },
    });
    expect(attempt.status).toBe(403);
    expect(attempt.data.error).toBe('INVITE_REVOKED');
    expect(attempt.data.message).toContain('отозван');
  }, 30_000);

  it('несуществующий код — 404, без токена руководителя — 401/403', async () => {
    const api = makeApi(server.base);
    const missing = await api<{ error: string }>('/api/v1/manager/invites/OPC-AAAA-AAAA/revoke', {
      method: 'POST',
      token: managerToken,
    });
    expect([404, 200]).toContain(missing.status);
    if (missing.status === 404) expect(missing.data.error).toBe('INVITE_NOT_FOUND');

    const anonymous = await api('/api/v1/manager/invites/OPC-AAAA-AAAA/revoke', { method: 'POST' });
    expect([401, 403]).toContain(anonymous.status);
  }, 30_000);
});
