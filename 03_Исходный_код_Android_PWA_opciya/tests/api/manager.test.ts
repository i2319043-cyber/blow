/**
 * Данные для Приложения №2 (v3.20): список участников, карточка, ledger.
 *
 * Проверяем контракт, на который опирается новый экран `/manager`:
 *  • в списке и карточке есть баланс, счётчики прогнозов и сверка ledger;
 *  • scrypt-хеш пароля не покидает сервер даже в ответе руководителю;
 *  • ledger отдаётся отдельным маршрутом и отражает операции пользователя;
 *  • без токена руководителя данные недоступны.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { login, makeApi, managerLogin, startQaServer, type QaServer, type Session } from './harness.js';

let server: QaServer;
let managerToken = '';
let user: Session;

beforeAll(async () => {
  server = await startQaServer({ env: { RATE_LIMIT_EXPORT_MAX: '100', RATE_LIMIT_AUTH_MAX: '100' } });
  const api = makeApi(server.base);
  managerToken = await managerLogin(api);
  user = await login(api, 'manager-view@qa.local');
}, 60_000);

afterAll(async () => {
  await server?.stop();
});

describe('Приложение №2: участники', () => {
  it('список участников содержит баланс и счётчики, но не хеш пароля', async () => {
    const api = makeApi(server.base);
    const res = await api<{ users: Array<Record<string, unknown>> }>('/api/v1/manager/users', {
      token: managerToken,
    });
    expect(res.status).toBe(200);
    const found = res.data.users.find((item) => item.id === user.userId);
    expect(found).toBeTruthy();
    expect(found).toHaveProperty('balance');
    expect(found).toHaveProperty('lockedStake');
    expect(found).toHaveProperty('activeCount');
    expect(found).toHaveProperty('historyCount');
    expect(found.lastSeenAt).toEqual(expect.any(Number));
    expect(found).not.toHaveProperty('passwordHash');
    expect(JSON.stringify(res.data)).not.toContain('passwordHash');
  }, 30_000);

  it('карточка участника отдаёт сверку ledger и статистику без секретов', async () => {
    const api = makeApi(server.base);
    const res = await api<{
      user: Record<string, unknown>;
      balance: number;
      ledgerReconciliationSum: number;
      ledgerIntegrityOk: boolean;
      lockedStake: number;
      activeForecasts: unknown[];
      recentHistory: unknown[];
      stats: { totalForecasts: number; winRatePct: number | null; resetsCount: number };
    }>(`/api/v1/manager/users/${user.userId}/overview`, { token: managerToken });

    expect(res.status).toBe(200);
    expect(res.data.user).not.toHaveProperty('passwordHash');
    expect(res.data.ledgerIntegrityOk).toBe(true);
    expect(res.data.ledgerReconciliationSum).toBe(res.data.balance);
    expect(Array.isArray(res.data.activeForecasts)).toBe(true);
    expect(Array.isArray(res.data.recentHistory)).toBe(true);
    expect(res.data.stats.totalForecasts).toBeGreaterThanOrEqual(0);
  }, 30_000);

  it('ledger отражает операции пользователя и доступен отдельно', async () => {
    const api = makeApi(server.base);
    // Сброс баланса пользователем создаёт запись BALANCE_RESET в append-only ledger
    const reset = await api('/api/v1/account/reset-balance', { method: 'POST', token: user.token, body: {} });
    expect([200, 201, 409, 429]).toContain(reset.status);

    const ledger = await api<{ ledger: Array<{ opType: string; delta: number }> }>(
      `/api/v1/manager/users/${user.userId}/ledger`,
      { token: managerToken },
    );
    expect(ledger.status).toBe(200);
    expect(Array.isArray(ledger.data.ledger)).toBe(true);
    if (reset.status === 200) {
      expect(ledger.data.ledger.some((entry) => entry.opType === 'BALANCE_RESET')).toBe(true);
    }
  }, 30_000);

  it('руководитель начисляет и списывает баллы с ledger, причиной и аудитом', async () => {
    const api = makeApi(server.base);
    const initial = await api<{ balance: number }>(`/api/v1/manager/users/${user.userId}/overview`, { token: managerToken });
    const before = initial.data.balance;
    const requestId = crypto.randomUUID();
    const added = await api<{ balance: number; entry: { opType: string; delta: number; note: string } }>(
      `/api/v1/manager/users/${user.userId}/balance-adjustments`,
      { method: 'POST', token: managerToken, body: { action: 'ADD', amount: 25.29, reason: 'Бонус за активность', requestId } },
    );
    expect(added.status).toBe(200);
    expect(added.data.balance).toBe(before + 25.29);
    expect(added.data.entry).toMatchObject({ opType: 'MANAGER_CREDIT', delta: 25.29 });
    expect(added.data.entry.note).toContain('Бонус за активность');
    const retry = await api<{ balance: number }>(
      `/api/v1/manager/users/${user.userId}/balance-adjustments`,
      { method: 'POST', token: managerToken, body: { action: 'ADD', amount: 25.29, reason: 'Бонус за активность', requestId } },
    );
    expect(retry.data.balance).toBe(before + 25.29);

    const removed = await api<{ balance: number; entry: { opType: string; delta: number } }>(
      `/api/v1/manager/users/${user.userId}/balance-adjustments`,
      { method: 'POST', token: managerToken, body: { action: 'REMOVE', amount: 5.29, reason: 'Корректировка', requestId: crypto.randomUUID() } },
    );
    expect(removed.status).toBe(200);
    expect(removed.data.balance).toBe(before + 20);
    expect(removed.data.entry).toMatchObject({ opType: 'MANAGER_DEBIT', delta: -5.29 });

    const overview = await api<{ balance: number; ledgerIntegrityOk: boolean }>(`/api/v1/manager/users/${user.userId}/overview`, { token: managerToken });
    expect(overview.data.balance).toBe(before + 20);
    expect(overview.data.ledgerIntegrityOk).toBe(true);
    const audit = await api<{ auditLog: Array<{ actionType: string; targetUserId: string; reason: string }> }>('/api/v1/manager/audit-log', { token: managerToken });
    expect(audit.data.auditLog.filter((entry) => entry.actionType === 'BALANCE_ADJUSTMENT' && entry.targetUserId === user.userId)).toHaveLength(2);
  }, 30_000);

  it('запрещает превышение доступного баланса и некорректные корректировки', async () => {
    const api = makeApi(server.base);
    const before = await api<{ balance: number }>(`/api/v1/manager/users/${user.userId}/overview`, { token: managerToken });
    const tooMuch = await api(`/api/v1/manager/users/${user.userId}/balance-adjustments`, {
      method: 'POST', token: managerToken,
      body: { action: 'REMOVE', amount: before.data.balance + 1, reason: 'Проверка ограничения', requestId: crypto.randomUUID() },
    });
    expect(tooMuch.status).toBe(409);
    const invalid = await api(`/api/v1/manager/users/${user.userId}/balance-adjustments`, {
      method: 'POST', token: managerToken,
      body: { action: 'ADD', amount: -1, reason: 'x', requestId: crypto.randomUUID() },
    });
    expect(invalid.status).toBe(400);
  }, 30_000);

  it('без токена руководителя данные участников недоступны', async () => {
    const api = makeApi(server.base);
    for (const path of [
      '/api/v1/manager/users',
      `/api/v1/manager/users/${user.userId}/overview`,
      `/api/v1/manager/users/${user.userId}/ledger`,
      '/api/v1/manager/audit-log',
    ]) {
      const res = await api(path, { token: user.token });
      expect([401, 403]).toContain(res.status);
    }
    const adjustment = await api(`/api/v1/manager/users/${user.userId}/balance-adjustments`, {
      method: 'POST', token: user.token,
      body: { action: 'ADD', amount: 1, reason: 'Неавторизованная операция', requestId: crypto.randomUUID() },
    });
    expect([401, 403]).toContain(adjustment.status);
  }, 30_000);

  it('аудит-лог доступен только руководителю и содержит записи о действиях', async () => {
    const api = makeApi(server.base);
    const res = await api<{ auditLog: Array<{ actionType: string; reason: string }> }>(
      '/api/v1/manager/audit-log',
      { token: managerToken },
    );
    expect(res.status).toBe(200);
    expect(Array.isArray(res.data.auditLog)).toBe(true);
  }, 30_000);
});
