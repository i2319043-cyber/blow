/**
 * Чат руководителя (v3.20.2): ветка, ответ, отметка «прочитано» и живой WS.
 *
 * Проверяем именно то, на что опирается экран `/manager` → «Чат»:
 *  • руководитель читает переписку участника отдельным маршрутом;
 *  • GET не помечает прочитанным, а POST — помечает (иначе счётчик непрочитанных
 *    обнулялся бы от фонового обновления);
 *  • ответ руководителя виден участнику в его чате;
 *  • сообщение участника приходит руководителю по WS без опроса.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { login, makeApi, managerLogin, startQaServer, type QaServer, type Session } from './harness.js';

let server: QaServer;
let managerToken = '';
let user: Session;

interface ChatMessageDto {
  id: string;
  threadUserId: string;
  senderRole: 'USER' | 'MANAGER';
  bodyText: string;
  status: string;
}

beforeAll(async () => {
  server = await startQaServer({ env: { RATE_LIMIT_AUTH_MAX: '100', RATE_LIMIT_CHAT_MAX: '200' } });
  const api = makeApi(server.base);
  managerToken = await managerLogin(api);
  user = await login(api, 'chat-manager@qa.local');
}, 60_000);

afterAll(async () => {
  await server?.stop();
});

describe('Чат руководителя', () => {
  it('участник пишет — руководитель видит ветку и непрочитанное', async () => {
    const api = makeApi(server.base);
    const sent = await api<{ message: ChatMessageDto }>('/api/v1/chat/messages', {
      method: 'POST',
      token: user.token,
      body: { bodyText: 'Здравствуйте, вопрос по прогнозу', clientMsgId: 'qa-chat-1' },
    });
    expect(sent.status).toBe(201);

    const threads = await api<{ threads: Array<{ userId: string; unreadForManager: number }>; totalUnread: number }>(
      '/api/v1/manager/chats',
      { token: managerToken },
    );
    expect(threads.status).toBe(200);
    const thread = threads.data.threads.find((item) => item.userId === user.userId);
    expect(thread).toBeTruthy();
    expect(thread!.unreadForManager).toBeGreaterThan(0);
    expect(threads.data.totalUnread).toBeGreaterThan(0);

    const threadMessages = await api<{ messages: ChatMessageDto[] }>(
      `/api/v1/manager/chats/${user.userId}/messages`,
      { token: managerToken },
    );
    expect(threadMessages.status).toBe(200);
    expect(threadMessages.data.messages.some((m) => m.bodyText.includes('вопрос по прогнозу'))).toBe(true);
  }, 30_000);

  it('GET ветки не обнуляет непрочитанное, POST .../read — обнуляет', async () => {
    const api = makeApi(server.base);
    await api('/api/v1/chat/messages', {
      method: 'POST',
      token: user.token,
      body: { bodyText: 'Ещё одно сообщение', clientMsgId: 'qa-chat-2' },
    });

    const before = await api<{ threads: Array<{ userId: string; unreadForManager: number }> }>(
      '/api/v1/manager/chats',
      { token: managerToken },
    );
    const unreadBefore = before.data.threads.find((item) => item.userId === user.userId)!.unreadForManager;
    expect(unreadBefore).toBeGreaterThan(0);

    await api(`/api/v1/manager/chats/${user.userId}/messages`, { token: managerToken });

    const stillUnread = await api<{ threads: Array<{ userId: string; unreadForManager: number }> }>(
      '/api/v1/manager/chats',
      { token: managerToken },
    );
    expect(stillUnread.data.threads.find((item) => item.userId === user.userId)!.unreadForManager).toBe(
      unreadBefore,
    );

    const read = await api<{ updated: number }>(`/api/v1/manager/chats/${user.userId}/read`, {
      method: 'POST',
      token: managerToken,
    });
    expect(read.status).toBe(200);

    const afterRead = await api<{ threads: Array<{ userId: string; unreadForManager: number }> }>(
      '/api/v1/manager/chats',
      { token: managerToken },
    );
    expect(afterRead.data.threads.find((item) => item.userId === user.userId)!.unreadForManager).toBe(0);
  }, 30_000);

  it('ответ руководителя виден участнику в его чате', async () => {
    const api = makeApi(server.base);
    const reply = await api<{ message: ChatMessageDto }>(
      `/api/v1/manager/chats/${user.userId}/messages`,
      { method: 'POST', token: managerToken, body: { bodyText: 'Смотрю, сейчас отвечу' } },
    );
    expect(reply.status).toBe(201);
    expect(reply.data.message.senderRole).toBe('MANAGER');

    const mine = await api<{ messages: ChatMessageDto[] }>('/api/v1/chat/messages', { token: user.token });
    expect(mine.status).toBe(200);
    expect(mine.data.messages.some((m) => m.bodyText === 'Смотрю, сейчас отвечу')).toBe(true);
  }, 30_000);

  it('сообщение участника приходит руководителю по WS', async () => {
    const api = makeApi(server.base);
    const wsUrl = `${server.base.replace('http', 'ws')}/ws?token=${encodeURIComponent(managerToken)}`;

    const received = await new Promise<{ ch?: string; event?: string; message?: ChatMessageDto } | null>(
      (resolve) => {
        const ws = new WebSocket(wsUrl);
        const timer = setTimeout(() => {
          ws.close();
          resolve(null);
        }, 8_000);

        ws.onopen = () => {
          void api('/api/v1/chat/messages', {
            method: 'POST',
            token: user.token,
            body: { bodyText: 'Проверка живого WS', clientMsgId: `qa-ws-${Date.now()}` },
          });
        };

        ws.onmessage = (event) => {
          try {
            const payload = JSON.parse(String(event.data));
            if (payload?.ch === 'chat:thread' && payload?.event === 'MESSAGE_NEW') {
              clearTimeout(timer);
              ws.close();
              resolve(payload);
            }
          } catch {
            /* снапшот системы и прочие сообщения — пропускаем */
          }
        };

        ws.onerror = () => {
          clearTimeout(timer);
          resolve(null);
        };
      },
    );

    expect(received).not.toBeNull();
    expect(received!.message?.threadUserId).toBe(user.userId);
    expect(received!.message?.bodyText).toBe('Проверка живого WS');
  }, 30_000);

  it('без токена руководителя переписка недоступна', async () => {
    const api = makeApi(server.base);
    const asUser = await api(`/api/v1/manager/chats/${user.userId}/messages`, { token: user.token });
    expect([401, 403]).toContain(asUser.status);

    const anonymous = await api(`/api/v1/manager/chats/${user.userId}/messages`, {});
    expect([401, 403]).toContain(anonymous.status);

    const unknown = await api('/api/v1/manager/chats/usr-unknown/messages', { token: managerToken });
    expect(unknown.status).toBe(404);
  }, 30_000);
});
