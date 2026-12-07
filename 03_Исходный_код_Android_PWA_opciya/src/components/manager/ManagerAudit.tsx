import React, { useCallback, useEffect, useState } from 'react';
import { Loader2, RefreshCw, ScrollText } from 'lucide-react';
import { api } from '../../api';
import type { AdminAuditEntry } from '../../types';
import { Badge, Banner, Card, CardTitle, formatDateTime } from './shared';

/**
 * Аудит-лог действий руководителя (v3.20).
 *
 * Append-only: записи не редактируются и не удаляются. Именно поэтому здесь
 * видно не только «что сделали», но и «почему» — причина блокировки или текст
 * выдачи инвайтов хранится в самой записи.
 */

const ACTION_LABEL: Record<AdminAuditEntry['actionType'], string> = {
  USER_BLOCK: 'Блокировка',
  USER_UNBLOCK: 'Разблокировка',
  VIEW_PROFILE: 'Просмотр профиля',
  CHAT_REPLY: 'Ответ в чате',
  INVITE_CREATED: 'Выдача инвайтов',
  INVITE_REVOKED: 'Отзыв инвайта',
  BALANCE_ADJUSTMENT: 'Корректировка баланса',
};

const ACTION_TONE: Record<AdminAuditEntry['actionType'], 'ok' | 'warn' | 'err' | 'muted'> = {
  USER_BLOCK: 'err',
  USER_UNBLOCK: 'ok',
  VIEW_PROFILE: 'muted',
  CHAT_REPLY: 'muted',
  INVITE_CREATED: 'ok',
  INVITE_REVOKED: 'warn',
  BALANCE_ADJUSTMENT: 'warn',
};

export const ManagerAudit: React.FC<{ onAuthLost: () => void }> = ({ onAuthLost }) => {
  const [entries, setEntries] = useState<AdminAuditEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [limit, setLimit] = useState(30);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await api.managerAuditLog();
      setEntries(data.auditLog);
    } catch (err) {
      const message = (err as Error).message;
      if (/вход|401|UNAUTHORIZED|MANAGER_AUTH/i.test(message)) onAuthLost();
      setError(message);
    } finally {
      setLoading(false);
    }
  }, [onAuthLost]);

  useEffect(() => {
    void load();
  }, [load]);

  const visible = entries.slice(0, limit);

  return (
    <div className="space-y-3">
      {error && <Banner tone="err">{error}</Banner>}

      <Card>
        <CardTitle
          icon={<ScrollText className="w-4 h-4 text-violet-400" />}
          right={
            <button
              type="button"
              onClick={() => void load()}
              className="flex min-h-8 items-center gap-1 text-[10.5px] text-slate-400 hover:text-slate-200"
            >
              <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} /> Обновить
            </button>
          }
        >
          Аудит-лог
        </CardTitle>

        {loading && entries.length === 0 && (
          <div className="flex items-center gap-2 text-[11px] text-slate-400 py-2">
            <Loader2 className="w-3.5 h-3.5 animate-spin" /> Загружаем…
          </div>
        )}

        {!loading && entries.length === 0 && (
          <p className="text-[11px] text-slate-500 py-1">Записей пока нет.</p>
        )}

        {visible.map((entry) => (
          <div key={entry.id} className="bg-[#0B1120] border border-slate-800 rounded-xl p-2.5 space-y-1">
            <div className="flex items-center gap-2">
              <Badge tone={ACTION_TONE[entry.actionType] ?? 'muted'}>
                {ACTION_LABEL[entry.actionType] ?? entry.actionType}
              </Badge>
              <span className="ml-auto text-[10px] text-slate-500">{formatDateTime(entry.createdAt)}</span>
            </div>
            <div className="text-[10.5px] text-slate-300">{entry.reason}</div>
            <div className="text-[9.5px] text-slate-500">
              {entry.actorName}
              {entry.targetUserId ? ` → ${entry.targetUserId}` : ''}
            </div>
          </div>
        ))}

        {entries.length > limit && (
          <button
            type="button"
            onClick={() => setLimit((value) => value + 50)}
            className="w-full py-1.5 rounded-lg border border-slate-700 text-[10.5px] font-bold text-slate-300 hover:bg-[#1B2640]"
          >
            Показать ещё ({entries.length - limit})
          </button>
        )}
      </Card>

      <p className="text-[10px] text-slate-600 leading-relaxed text-center">
        Записи аудита не редактируются и не удаляются — это журнал действий, а не рабочий список.
      </p>
    </div>
  );
};
