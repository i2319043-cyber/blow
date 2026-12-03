import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Loader2, MessageSquare, RefreshCw, Send, X } from 'lucide-react';
import { api, createManagerWebSocketUrl } from '../../api';
import type { ChatMessage, ManagerChatThread } from '../../types';
import { Badge, Banner, Card, CardTitle, formatDateTime } from './shared';
import { EmptyState } from '../../brand/Illustration';
import { chatEmptyCopy, managerThreadsEmptyCopy } from '../../utils/emptyStates';

/**
 * Чат 1-на-1 в Приложении №2 (v3.20.2).
 *
 * Устроен так же, как пользовательский чат, но с двумя отличиями:
 *  1. список веток с непрочитанными — руководителю нужно видеть, кому ответить;
 *  2. живые сообщения приходят по WS: сервер рассылает `chat:thread` всем
 *     сокетам с role=MANAGER, поэтому открытая вкладка обновляется без опроса.
 *
 * Отметка «прочитано» ставится только когда руководитель реально открыл
 * диалог: GET-запрос ветки этого не делает (см. POST /manager/chats/:id/read).
 * Иначе непрочитанные «исчезали» бы от фонового обновления.
 */

/** Ограничение длины сообщения — как в пользовательском чате. */
const MAX_LEN = 1000;

export const ManagerChats: React.FC<{ onAuthLost: () => void }> = ({ onAuthLost }) => {
  const [threads, setThreads] = useState<ManagerChatThread[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [openId, setOpenId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [threadLoading, setThreadLoading] = useState(false);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);

  const openIdRef = useRef<string | null>(null);
  const socketRef = useRef<WebSocket | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  openIdRef.current = openId;

  const totalUnread = useMemo(
    () => threads.reduce((sum, thread) => sum + thread.unreadForManager, 0),
    [threads],
  );

  const handleError = useCallback(
    (err: unknown) => {
      const message = (err as Error).message || 'Ошибка';
      if (/вход|401|UNAUTHORIZED|MANAGER_AUTH/i.test(message)) onAuthLost();
      setError(message);
    },
    [onAuthLost],
  );

  const loadThreads = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await api.managerChatThreads();
      setThreads(data.threads);
    } catch (err) {
      handleError(err);
    } finally {
      setLoading(false);
    }
  }, [handleError]);

  const openThread = useCallback(
    async (userId: string) => {
      setOpenId(userId);
      setMessages([]);
      setThreadLoading(true);
      setError(null);
      try {
        const data = await api.managerChatMessages(userId);
        setMessages(data.messages);
        // Открыли диалог — теперь честно «прочитано»
        await api.managerMarkChatRead(userId);
        setThreads((prev) =>
          prev.map((thread) => (thread.userId === userId ? { ...thread, unreadForManager: 0 } : thread)),
        );
      } catch (err) {
        handleError(err);
      } finally {
        setThreadLoading(false);
      }
    },
    [handleError],
  );

  useEffect(() => {
    void loadThreads();
  }, [loadThreads]);

  // Живые сообщения по WS: переподключение с нарастающей паузой.
  useEffect(() => {
    let closed = false;
    let retry = 0;
    let timer: number | undefined;

    const connect = async () => {
      if (closed) return;
      const url = await createManagerWebSocketUrl();
      if (!url || closed) return;
      const ws = new WebSocket(url);
      socketRef.current = ws;

      ws.onopen = () => {
        retry = 0;
      };

      ws.onmessage = (event) => {
        try {
          const payload = JSON.parse(String(event.data)) as {
            ch?: string;
            event?: string;
            message?: ChatMessage;
            readerRole?: 'USER' | 'MANAGER';
            threadUserId?: string;
          };
          if (payload.ch !== 'chat:thread') return;

          if (payload.event === 'MESSAGE_NEW' && payload.message) {
            const incoming = payload.message;
            // Сообщение от самого руководителя уже добавлено оптимистично —
            // дубликат по id отбрасываем.
            if (incoming.threadUserId === openIdRef.current) {
              setMessages((prev) => (prev.some((m) => m.id === incoming.id) ? prev : [...prev, incoming]));
              if (incoming.senderRole === 'USER') void api.managerMarkChatRead(incoming.threadUserId).catch(() => {});
            }
            setThreads((prev) => {
              const exists = prev.find((thread) => thread.userId === incoming.threadUserId);
              if (!exists) {
                void loadThreads();
                return prev;
              }
              return prev
                .map((thread) =>
                  thread.userId === incoming.threadUserId
                    ? {
                        ...thread,
                        lastMessageAt: incoming.createdAt,
                        lastMessagePreview: incoming.bodyText || '📎 Вложение',
                        lastSenderRole: incoming.senderRole,
                        total: thread.total + 1,
                        unreadForManager:
                          incoming.senderRole === 'USER' && incoming.threadUserId !== openIdRef.current
                            ? thread.unreadForManager + 1
                            : thread.unreadForManager,
                      }
                    : thread,
                )
                .sort((a, b) => b.lastMessageAt - a.lastMessageAt);
            });
          }

          if (payload.event === 'MESSAGES_READ' && payload.readerRole === 'USER' && payload.threadUserId) {
            setMessages((prev) =>
              prev.map((m) =>
                m.senderRole === 'MANAGER' && m.status !== 'READ' ? { ...m, status: 'READ' } : m,
              ),
            );
          }
        } catch {
          /* не наш формат — игнорируем */
        }
      };

      ws.onclose = (event) => {
        socketRef.current = null;
        if (closed) return;
        // 4401 — токен не принят: просим войти заново, а не долбим сервер.
        if (event.code === 4401) {
          onAuthLost();
          return;
        }
        retry = Math.min(retry + 1, 6);
        timer = window.setTimeout(() => void connect(), retry * 1500);
      };

      ws.onerror = () => ws.close();
    };

    void connect();

    return () => {
      closed = true;
      if (timer) window.clearTimeout(timer);
      socketRef.current?.close();
      socketRef.current = null;
    };
  }, [loadThreads, onAuthLost]);

  useEffect(() => {
    if (!openId) return;
    bottomRef.current?.scrollIntoView({ block: 'end' });
  }, [messages, openId]);

  const send = async () => {
    const text = draft.trim();
    if (!openId || !text || sending) return;
    setSending(true);
    setError(null);
    try {
      const data = await api.managerReplyChat(openId, text.slice(0, MAX_LEN));
      setMessages((prev) => (prev.some((m) => m.id === data.message.id) ? prev : [...prev, data.message]));
      setDraft('');
      setThreads((prev) =>
        prev
          .map((thread) =>
            thread.userId === openId
              ? {
                  ...thread,
                  lastMessageAt: data.message.createdAt,
                  lastMessagePreview: text.slice(0, 80),
                  lastSenderRole: 'MANAGER' as const,
                  total: thread.total + 1,
                }
              : thread,
          )
          .sort((a, b) => b.lastMessageAt - a.lastMessageAt),
      );
    } catch (err) {
      handleError(err);
    } finally {
      setSending(false);
    }
  };

  if (openId) {
    const thread = threads.find((item) => item.userId === openId);
    return (
      <div className="space-y-2">
        {error && <Banner tone="err">{error}</Banner>}

        <div className="flex items-center gap-2 bg-[#131C31] border border-slate-800 rounded-2xl px-3 py-2">
          <button
            type="button"
            onClick={() => {
              setOpenId(null);
              setMessages([]);
              void loadThreads();
            }}
            className="p-1 rounded-lg text-slate-400 hover:text-slate-200"
            title="К списку"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div className="min-w-0">
            <div className="text-[12px] font-bold text-white truncate">
              {thread?.displayName || openId}
            </div>
            <div className="text-[10px] text-slate-500">
              {thread?.total ?? messages.length} сообщений
              {thread?.status === 'BLOCKED' ? ' · участник заблокирован' : ''}
            </div>
          </div>
        </div>

        <div className="bg-[#0B1120] border border-slate-800 rounded-2xl px-3 py-3 space-y-2.5 min-h-[45vh] max-h-[60vh] overflow-y-auto">
          {threadLoading && (
            <div className="flex items-center gap-2 text-[11px] text-slate-400">
              <Loader2 className="w-3.5 h-3.5 animate-spin" /> Загружаем переписку…
            </div>
          )}
          {!threadLoading &&
            messages.length === 0 &&
            (() => {
              const copy = chatEmptyCopy({ role: 'manager' });
              return copy ? <EmptyState variant="chats" tone="manager" {...copy} size={84} /> : null;
            })()}

          {messages.map((message) => {
            const mine = message.senderRole === 'MANAGER';
            return (
              <div key={message.id} className={`flex ${mine ? 'justify-end' : 'justify-start'}`}>
                <div
                  className={`max-w-[84%] rounded-2xl px-3 py-2 text-[12px] leading-relaxed ${
                    mine
                      ? 'bg-indigo-600 text-white rounded-br-sm'
                      : 'bg-[#131C31] text-slate-100 border border-slate-800 rounded-bl-sm'
                  }`}
                >
                  {!mine && (
                    <div className="text-[10px] font-bold text-indigo-300 mb-0.5">{message.senderName}</div>
                  )}
                  {message.attachment && (
                    <button
                      type="button"
                      onClick={() => setPreview(message.attachment!.dataUrl)}
                      className="block mb-1.5 overflow-hidden rounded-xl border border-white/15"
                    >
                      <img
                        src={message.attachment.dataUrl}
                        alt="Вложение"
                        className="max-h-44 w-auto object-cover"
                      />
                      <div className="text-[9px] bg-black/50 text-slate-300 px-2 py-0.5 text-left">
                        EXIF очищен · {(message.attachment.sizeBytes / 1024).toFixed(0)} КБ
                      </div>
                    </button>
                  )}
                  {message.bodyText && (
                    <p className="whitespace-pre-wrap break-words">{message.bodyText}</p>
                  )}
                  <div
                    className={`text-[9px] mt-1 text-right ${
                      mine ? 'text-indigo-200' : 'text-slate-500'
                    }`}
                  >
                    {new Date(message.createdAt).toLocaleTimeString('ru-RU', {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                    {mine ? ` · ${message.status === 'READ' ? 'прочитано' : 'отправлено'}` : ''}
                  </div>
                </div>
              </div>
            );
          })}
          <div ref={bottomRef} />
        </div>

        <div className="flex items-end gap-2">
          <textarea
            value={draft}
            onChange={(event) => setDraft(event.target.value.slice(0, MAX_LEN))}
            rows={2}
            placeholder="Ответить участнику…"
            className="flex-1 bg-[#131C31] border border-slate-800 rounded-xl px-3 py-2 text-[12px] text-white outline-none focus:border-indigo-600 resize-none"
          />
          <button
            type="button"
            onClick={() => void send()}
            disabled={sending || !draft.trim()}
            className="flex items-center gap-1.5 px-3 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-[11.5px] font-bold text-white disabled:opacity-50"
          >
            {sending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
            Отправить
          </button>
        </div>

        {preview && (
          <div
            className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4"
            onClick={() => setPreview(null)}
          >
            <button
              type="button"
              aria-label="Закрыть фото"
              className="absolute top-4 right-4 flex min-h-7 min-w-7 items-center justify-center rounded-full bg-white/10 p-2 text-white"
              onClick={() => setPreview(null)}
            >
              <X className="w-4 h-4" />
            </button>
            <img src={preview} alt="Вложение" className="max-h-[80vh] max-w-full rounded-xl" />
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {error && <Banner tone="err">{error}</Banner>}

      <Card>
        <CardTitle
          icon={<MessageSquare className="w-4 h-4 text-emerald-400" />}
          right={
            <div className="flex items-center gap-2">
              {totalUnread > 0 && <Badge tone="err">непрочитано {totalUnread}</Badge>}
              <button
                type="button"
                onClick={() => void loadThreads()}
                className="flex min-h-8 items-center gap-1 text-[10.5px] text-slate-400 hover:text-slate-200"
              >
                <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} /> Обновить
              </button>
            </div>
          }
        >
          Диалоги
        </CardTitle>

        {!loading && threads.length === 0 && (() => {
          const copy = managerThreadsEmptyCopy();
          return (
            <EmptyState
              variant="chats"
              tone="manager"
              {...copy}
              size={92}
              className="mt-2 border-dashed"
            />
          );
        })()}

        {threads.map((thread) => (
          <button
            key={thread.userId}
            type="button"
            onClick={() => void openThread(thread.userId)}
            className="w-full text-left bg-[#0B1120] border border-slate-800 rounded-xl px-2.5 py-2 hover:bg-[#1B2640]/40"
          >
            <div className="flex items-center gap-2">
              <span className="text-[12px] font-bold text-white truncate">{thread.displayName}</span>
              {thread.status === 'BLOCKED' && <Badge tone="err">заблокирован</Badge>}
              {thread.unreadForManager > 0 && (
                <span className="ml-auto text-[10px] px-1.5 py-0.5 rounded-full bg-rose-600 text-white font-bold">
                  {thread.unreadForManager}
                </span>
              )}
            </div>
            <div className="flex items-center gap-2 mt-0.5">
              <span className="text-[10.5px] text-slate-400 truncate">
                {thread.lastSenderRole === 'MANAGER' ? 'Вы: ' : ''}
                {thread.lastMessagePreview}
              </span>
              <span className="ml-auto text-[9.5px] text-slate-500 shrink-0">
                {formatDateTime(thread.lastMessageAt)}
              </span>
            </div>
          </button>
        ))}
      </Card>

      <p className="text-[10px] text-slate-600 leading-relaxed text-center">
        Переписка хранится на сервере и доступна участнику в Приложении №1. Удалить её нельзя —
        это часть учебного процесса и предмет сверки.
      </p>
    </div>
  );
};
