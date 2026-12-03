import React, { useEffect, useRef, useState } from 'react';
import {
  Send,
  ImagePlus,
  Check,
  CheckCheck,
  Shield,
  X,
  Wrench,
} from 'lucide-react';
import { ChatAttachment, ChatMessage, OfflineChatItem } from '../types';
import { api } from '../api';
import { EmptyState } from '../brand/Illustration';
import { chatEmptyCopy } from '../utils/emptyStates';

interface ChatViewProps {
  messages: ChatMessage[];
  userId: string;
  wsConnected: boolean;
  onSendMessage: (bodyText: string, attachment: ChatAttachment | null) => Promise<void>;
  onMarkRead: () => void;
  /** Офлайн-очередь живёт на уровне App и сохраняется в localStorage */
  offlineQueue: OfflineChatItem[];
  setOfflineQueue: React.Dispatch<React.SetStateAction<OfflineChatItem[]>>;
}

/**
 * Strips EXIF/GPS metadata by redrawing the uploaded image through an HTMLCanvasElement
 * and enforces the 5 MB limit (TZ Sec. 6.2 & Sec. 9).
 */
async function stripExifAndEncode(file: File): Promise<ChatAttachment> {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
    throw new Error('Допустимы только изображения JPG, PNG или WebP.');
  }
  if (file.size > 5 * 1024 * 1024) {
    throw new Error('Размер изображения превышает 5 МБ.');
  }

  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      try {
        const maxDim = 1280;
        let w = img.width;
        let h = img.height;
        if (w > maxDim || h > maxDim) {
          const ratio = Math.min(maxDim / w, maxDim / h);
          w = Math.round(w * ratio);
          h = Math.round(h * ratio);
        }
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Canvas unavailable');
        ctx.drawImage(img, 0, 0, w, h);
        const outMime = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
        const dataUrl = canvas.toDataURL(outMime, 0.85);
        URL.revokeObjectURL(url);
        resolve({
          id: `att-${Date.now()}`,
          mimeType: outMime,
          sizeBytes: Math.round((dataUrl.length * 3) / 4),
          dataUrl,
          exifStripped: true,
        });
      } catch (e) {
        URL.revokeObjectURL(url);
        reject(e);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Не удалось прочитать изображение.'));
    };
    img.src = url;
  });
}

export const ChatView: React.FC<ChatViewProps> = ({
  messages,
  userId,
  wsConnected,
  onSendMessage,
  onMarkRead,
  offlineQueue,
  setOfflineQueue,
}) => {
  const [text, setText] = useState('');
  const [pendingAttachment, setPendingAttachment] = useState<ChatAttachment | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [previewImg, setPreviewImg] = useState<string | null>(null);

  // Collapsible App #2 Manager API tester so the owner can test live round-trip replies
  const [showMgrSim, setShowMgrSim] = useState(false);
  const [mgrReplyText, setMgrReplyText] = useState('');
  const [mgrSending, setMgrSending] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    onMarkRead();
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, offlineQueue.length, onMarkRead]);

  // Auto-flush offline queue when WebSocket / network restores (TZ Sec. 6.2.7)
  useEffect(() => {
    if (!wsConnected || offlineQueue.length === 0) return;
    let cancelled = false;
    const flush = async () => {
      for (const item of offlineQueue) {
        if (cancelled) return;
        try {
          await onSendMessage(item.bodyText, item.attachment);
          setOfflineQueue((prev) => prev.filter((q) => q.localId !== item.localId));
        } catch {
          break;
        }
      }
    };
    void flush();
    return () => {
      cancelled = true;
    };
  }, [wsConnected, offlineQueue, onSendMessage]);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError(null);
    try {
      const clean = await stripExifAndEncode(file);
      setPendingAttachment(clean);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if ((!text.trim() && !pendingAttachment) || sending) return;
    setError(null);

    if (!wsConnected) {
      setOfflineQueue((prev) => [
        ...prev,
        {
          localId: `q-${Date.now()}`,
          bodyText: text.trim(),
          attachment: pendingAttachment,
          createdAt: Date.now(),
        },
      ]);
      setText('');
      setPendingAttachment(null);
      return;
    }

    setSending(true);
    try {
      await onSendMessage(text.trim(), pendingAttachment);
      setText('');
      setPendingAttachment(null);
    } catch {
      // Queue on transient network failure
      setOfflineQueue((prev) => [
        ...prev,
        {
          localId: `q-${Date.now()}`,
          bodyText: text.trim(),
          attachment: pendingAttachment,
          createdAt: Date.now(),
        },
      ]);
      setText('');
      setPendingAttachment(null);
    } finally {
      setSending(false);
    }
  };

  const handleManagerTestReply = async () => {
    if (!mgrReplyText.trim() || mgrSending) return;
    setMgrSending(true);
    try {
      await api.managerReplyChat(userId, mgrReplyText.trim());
      setMgrReplyText('');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setMgrSending(false);
    }
  };

  return (
    <div className="flex flex-col h-[calc(100vh-175px)] supports-[height:100dvh]:h-[calc(100dvh-175px)] min-h-[380px]">
      {/* Chat Header */}
      <div className="px-3 py-2.5 bg-[#0F172A] border-b border-slate-800 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-full bg-indigo-600/25 border border-indigo-400/40 flex items-center justify-center">
            <Shield className="w-4 h-4 text-indigo-300" />
          </div>
          <div>
            <div className="text-xs font-bold text-white">Руководитель проекта «Опция»</div>
            <div className="text-[10.5px] text-slate-400">
              {wsConnected ? 'Прямой канал через сервер · Онлайн' : 'Офлайн · очередь отправки'}
            </div>
          </div>
        </div>

        {import.meta.env.DEV && (
          <button
            type="button"
            onClick={() => setShowMgrSim((v) => !v)}
            className={`flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-semibold border transition cursor-pointer ${
              showMgrSim
                ? 'bg-indigo-600/25 border-indigo-500 text-indigo-200'
                : 'bg-[#131C31] border-slate-700 text-slate-400 hover:text-slate-200'
            }`}
            title="Тестовый ответ через API Приложения №2"
          >
            <Wrench className="w-3 h-3" />
            Тест Прил. №2
          </button>
        )}
      </div>

      {/* Dev-only: симулятор ответа Приложения №2 */}
      {import.meta.env.DEV && showMgrSim && (
        <div className="px-3 py-2 bg-indigo-950/50 border-b border-indigo-800/60 space-y-1.5">
          <div className="text-[10px] font-bold text-indigo-300">
            Проверка канала Приложения №2 → <code>POST /api/v1/manager/chats/{userId}/messages</code>
          </div>
          <div className="flex gap-1.5">
            <input
              type="text"
              value={mgrReplyText}
              onChange={(e) => setMgrReplyText(e.target.value)}
              placeholder="Написать ответ от имени руководителя…"
              className="flex-1 bg-[#0B1120] border border-indigo-700/60 rounded-xl px-2.5 py-1.5 text-xs text-white focus:outline-none"
            />
            <button
              type="button"
              disabled={mgrSending || !mgrReplyText.trim()}
              onClick={handleManagerTestReply}
              className="px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:bg-slate-700 text-xs font-bold text-white cursor-pointer"
            >
              Ответить
            </button>
          </div>
        </div>
      )}

      {/* Messages Feed */}
      <div className="flex-1 overflow-y-auto px-3 py-3 space-y-2.5 bg-[#0B1120]">
        {messages.length === 0 && offlineQueue.length === 0 && (() => {
          const copy = chatEmptyCopy({ role: 'client' });
          return copy ? <EmptyState variant="chats" {...copy} size={88} /> : null;
        })()}

        {messages.map((m) => {
          const isMine = m.senderRole === 'USER';
          return (
            <div key={m.id} className={`flex ${isMine ? 'justify-end' : 'justify-start'}`}>
              <div
                className={`max-w-[84%] rounded-2xl px-3 py-2 text-xs leading-relaxed shadow-sm ${
                  isMine
                    ? 'bg-blue-600 text-white rounded-br-sm'
                    : 'bg-[#131C31] text-slate-100 border border-slate-800 rounded-bl-sm'
                }`}
              >
                {!isMine && (
                  <div className="text-[10px] font-bold text-indigo-300 mb-0.5">{m.senderName}</div>
                )}

                {m.attachment && (
                  <button
                    type="button"
                    onClick={() => setPreviewImg(m.attachment!.dataUrl)}
                    className="block mb-1.5 min-h-7 overflow-hidden rounded-xl border border-white/15 cursor-pointer"
                  >
                    <img
                      src={m.attachment.dataUrl}
                      alt="Вложение"
                      className="max-h-48 w-auto object-cover"
                    />
                    <div className="text-[9px] bg-black/50 text-slate-300 px-2 py-0.5 text-left">
                      EXIF очищен · {(m.attachment.sizeBytes / 1024).toFixed(0)} КБ
                    </div>
                  </button>
                )}

                {m.bodyText && <p className="whitespace-pre-wrap break-words">{m.bodyText}</p>}

                <div
                  className={`flex items-center justify-end gap-1 mt-1 text-[9.5px] tabular-nums ${
                    isMine ? 'text-white' : 'text-slate-500'
                  }`}
                >
                  <span>
                    {new Date(m.createdAt).toLocaleTimeString('ru-RU', {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </span>
                  {isMine && (
                    <span>
                      {m.status === 'READ' ? (
                        <CheckCheck className="w-3.5 h-3.5 text-emerald-300" />
                      ) : m.status === 'DELIVERED' ? (
                        <CheckCheck className="w-3.5 h-3.5 text-white" />
                      ) : (
                        <Check className="w-3.5 h-3.5 text-white" />
                      )}
                    </span>
                  )}
                </div>
              </div>
            </div>
          );
        })}
        {offlineQueue.map((q) => (
          <div key={q.localId} className="flex justify-end">
            <div className="max-w-[84%] rounded-2xl px-3 py-2 text-xs leading-relaxed bg-blue-900/60 border border-blue-500/40 text-blue-100 rounded-br-sm">
              {q.attachment && (
                <img
                  src={q.attachment.dataUrl}
                  alt="Вложение"
                  className="max-h-40 rounded-lg mb-1 opacity-80"
                />
              )}
              {q.bodyText && <p className="whitespace-pre-wrap break-words">{q.bodyText}</p>}
              <div className="flex items-center justify-end gap-1 mt-1 text-[9.5px] text-amber-300">
                <span>⏳ В очереди (отправится при появлении сети)</span>
              </div>
            </div>
          </div>
        ))}
        <div ref={endRef} />
      </div>

      {/* Pending attachment preview / error */}
      {error && (
        <div className="px-3 py-1.5 bg-rose-950/90 text-[11px] text-rose-200 border-t border-rose-800/60">
          {error}
        </div>
      )}
      {pendingAttachment && (
        <div className="px-3 py-2 bg-[#131C31] border-t border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <img
              src={pendingAttachment.dataUrl}
              alt="Превью"
              className="w-10 h-10 rounded-lg object-cover border border-slate-700"
            />
            <div className="text-[11px] text-slate-300">
              Фото готово (EXIF удалён · {(pendingAttachment.sizeBytes / 1024).toFixed(0)} КБ)
            </div>
          </div>
          <button
            type="button"
            onClick={() => setPendingAttachment(null)}
            aria-label="Убрать вложение"
            className="flex min-h-7 min-w-7 items-center justify-center p-1 text-slate-400 hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Composer */}
      <form
        onSubmit={handleSubmit}
        className="p-2.5 bg-[#0F172A] border-t border-slate-800 flex items-center gap-2"
      >
        <input
          ref={fileInputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          onChange={handleFileChange}
          className="hidden"
          aria-label="Прикрепить изображение к сообщению"
        />
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          className="p-2.5 rounded-xl bg-[#131C31] hover:bg-[#1B2640] border border-slate-700 text-slate-300 cursor-pointer shrink-0"
          title="Прикрепить фото (JPG/PNG/WebP до 5 МБ)"
          aria-label="Прикрепить фото"
        >
          <ImagePlus className="w-4 h-4" />
        </button>

        <input
          type="text"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Сообщение руководителю…"
          className="flex-1 bg-[#131C31] border border-slate-700 focus:border-blue-500 rounded-xl px-3 py-2.5 text-xs text-white focus:outline-none"
        />

        <button
          type="submit"
          disabled={sending || (!text.trim() && !pendingAttachment)}
          className="p-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:bg-slate-800 disabled:text-slate-500 text-white transition cursor-pointer shrink-0"
          aria-label="Отправить сообщение"
        >
          <Send className="w-4 h-4" />
        </button>
      </form>

      {/* Fullscreen Image Lightbox */}
      {previewImg && (
        <div
          className="fixed inset-0 z-50 bg-black/90 flex items-center justify-center p-4"
          onClick={() => setPreviewImg(null)}
        >
          <img
            src={previewImg}
            alt="Просмотр"
            className="max-w-full max-h-[85vh] rounded-xl shadow-2xl"
          />
        </div>
      )}
    </div>
  );
};
