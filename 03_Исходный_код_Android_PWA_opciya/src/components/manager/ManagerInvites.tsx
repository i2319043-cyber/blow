import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Copy, Loader2, Plus, RefreshCw, Ticket, Trash2 } from 'lucide-react';
import { api } from '../../api';
import type { ManagerInvite } from '../../types';
import { Badge, Banner, Card, CardTitle, copyText, formatDate } from './shared';

/**
 * Панель инвайтов (v3.19, выделена в отдельный компонент в v3.20).
 *
 * Коды диктуют голосом и вводят с телефона, поэтому статус и срок показываем
 * рядом с каждым кодом, а свежесозданные — крупным моноширинным шрифтом с
 * копированием по тапу.
 */

const STATUS_LABEL: Record<ManagerInvite['status'], string> = {
  ACTIVE: 'Активен',
  USED: 'Использован',
  EXPIRED: 'Истёк',
  REVOKED: 'Отозван',
};

const STATUS_TONE: Record<ManagerInvite['status'], 'ok' | 'muted' | 'warn' | 'err'> = {
  ACTIVE: 'ok',
  USED: 'muted',
  EXPIRED: 'warn',
  REVOKED: 'err',
};

export const ManagerInvites: React.FC<{ onAuthLost: () => void }> = ({ onAuthLost }) => {
  const [invites, setInvites] = useState<ManagerInvite[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [count, setCount] = useState(5);
  const [note, setNote] = useState('');
  const [days, setDays] = useState(0);
  const [creating, setCreating] = useState(false);
  const [freshCodes, setFreshCodes] = useState<string[]>([]);
  const [filter, setFilter] = useState<'ALL' | 'ACTIVE'>('ALL');
  const [revoking, setRevoking] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await api.managerInvites();
      setInvites(data.invites);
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

  const handleCreate = async (event: React.FormEvent) => {
    event.preventDefault();
    setCreating(true);
    setError(null);
    setNotice(null);
    try {
      const data = await api.managerCreateInvites({
        count: Math.min(50, Math.max(1, count)),
        note: note.trim(),
        days,
      });
      setFreshCodes(data.invites.map((invite) => invite.code));
      setNotice(`Выдано кодов: ${data.invites.length}`);
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setCreating(false);
    }
  };

  const handleRevoke = async (code: string) => {
    setRevoking(code);
    setError(null);
    try {
      await api.managerRevokeInvite(code);
      setNotice(`Инвайт ${code} отозван`);
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setRevoking(null);
    }
  };

  const handleCopy = async (text: string) => {
    const ok = await copyText(text);
    setNotice(ok ? `Скопировано: ${text}` : 'Не удалось скопировать — выделите код вручную');
  };

  const visible = useMemo(
    () => (filter === 'ACTIVE' ? invites.filter((invite) => invite.status === 'ACTIVE') : invites),
    [filter, invites],
  );
  const activeCount = invites.filter((invite) => invite.status === 'ACTIVE').length;
  const usedCount = invites.filter((invite) => invite.status === 'USED').length;

  return (
    <div className="space-y-3">
      {notice && <Banner tone="ok">{notice}</Banner>}
      {error && <Banner tone="err">{error}</Banner>}

      <Card>
        <CardTitle
          icon={<Plus className="w-4 h-4 text-indigo-400" />}
          right={
            <span className="text-[10px] text-slate-500">
              активно {activeCount} · использовано {usedCount}
            </span>
          }
        >
          Выдать инвайты
        </CardTitle>
        <form onSubmit={handleCreate} className="space-y-2.5">
          <div className="grid grid-cols-2 gap-2">
            <label className="block space-y-1">
              <span className="text-[10.5px] text-slate-400">Сколько кодов</span>
              <input
                type="number"
                min={1}
                max={50}
                value={count}
                onChange={(event) => setCount(Number(event.target.value) || 1)}
                className="w-full bg-[#0B1120] border border-slate-800 rounded-xl px-3 py-2 text-sm text-white outline-none focus:border-indigo-600"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-[10.5px] text-slate-400">Срок действия</span>
              <select
                value={days}
                onChange={(event) => setDays(Number(event.target.value))}
                className="w-full bg-[#0B1120] border border-slate-800 rounded-xl px-3 py-2 text-sm text-white outline-none focus:border-indigo-600"
              >
                <option value={0}>Бессрочно</option>
                <option value={7}>7 дней</option>
                <option value={14}>14 дней</option>
                <option value={30}>30 дней</option>
              </select>
            </label>
          </div>
          <label className="block space-y-1">
            <span className="text-[10.5px] text-slate-400">Комментарий (для себя)</span>
            <input
              value={note}
              onChange={(event) => setNote(event.target.value.slice(0, 120))}
              placeholder="Группа А, ноябрь"
              className="w-full bg-[#0B1120] border border-slate-800 rounded-xl px-3 py-2 text-sm text-white outline-none focus:border-indigo-600"
            />
          </label>
          <button
            type="submit"
            disabled={creating}
            className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-sm font-bold text-white cursor-pointer disabled:opacity-50"
          >
            {creating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Ticket className="w-4 h-4" />}
            {creating ? 'Создаём…' : `Создать ${count} ${count === 1 ? 'код' : 'кодов'}`}
          </button>
        </form>

        {freshCodes.length > 0 && (
          <div className="bg-[#0B1120] border border-indigo-900/60 rounded-xl p-2.5 space-y-1.5">
            <div className="text-[10.5px] font-bold text-indigo-300">
              Только что созданные коды — передайте их лично
            </div>
            {freshCodes.map((code) => (
              <button
                key={code}
                type="button"
                onClick={() => void handleCopy(code)}
                className="w-full flex items-center justify-between gap-2 bg-[#131C31] hover:bg-[#1B2640] border border-slate-800 rounded-lg px-2.5 py-1.5"
              >
                <span className="font-mono text-[13px] tracking-wider text-white">{code}</span>
                <Copy className="w-3.5 h-3.5 text-slate-400" />
              </button>
            ))}
            <button
              type="button"
              onClick={() => void handleCopy(freshCodes.join('\n'))}
              className="w-full py-1.5 rounded-lg border border-slate-700 text-[11px] font-bold text-slate-300 hover:bg-[#1B2640]"
            >
              Скопировать все
            </button>
          </div>
        )}
      </Card>

      <Card>
        <CardTitle
          icon={<Ticket className="w-4 h-4 text-amber-300" />}
          right={
            <div className="flex gap-1">
              {(['ALL', 'ACTIVE'] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => setFilter(value)}
                  className={`inline-flex min-h-7 items-center px-2 py-1 rounded-lg text-[10.5px] font-bold border ${
                    filter === value
                      ? 'bg-indigo-600/25 border-indigo-500 text-indigo-200'
                      : 'bg-[#0B1120] border-slate-800 text-slate-400'
                  }`}
                >
                  {value === 'ALL' ? 'Все' : 'Активные'}
                </button>
              ))}
            </div>
          }
        >
          Выданные инвайты
        </CardTitle>

        <div className="flex items-center justify-between">
          <span className="text-[10.5px] text-slate-500">Всего: {invites.length}</span>
          <button
            type="button"
            onClick={() => void load()}
            className="flex min-h-7 items-center gap-1 text-[10.5px] text-slate-400 hover:text-slate-200"
          >
            <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} /> Обновить
          </button>
        </div>

        {!loading && visible.length === 0 && (
          <p className="text-[11px] text-slate-500 py-1">
            {filter === 'ACTIVE' ? 'Активных инвайтов нет.' : 'Инвайты ещё не выдавались.'}
          </p>
        )}

        {visible.map((invite) => (
          <div key={invite.code} className="bg-[#0B1120] border border-slate-800 rounded-xl p-2.5 space-y-1.5">
            <div className="flex items-center gap-2">
              <span className="font-mono text-[12.5px] tracking-wider text-white">{invite.code}</span>
              <span className="ml-auto">
                <Badge tone={STATUS_TONE[invite.status]}>{STATUS_LABEL[invite.status]}</Badge>
              </span>
            </div>
            <div className="text-[10px] text-slate-500 flex flex-wrap gap-x-3 gap-y-0.5">
              <span>Выдан {formatDate(invite.createdAt)}</span>
              <span>
                Использований: {invite.uses}/{invite.maxUses}
              </span>
              <span>{invite.expiresAt ? `До ${formatDate(invite.expiresAt)}` : 'Бессрочный'}</span>
            </div>
            {invite.note && <div className="text-[10.5px] text-slate-400">{invite.note}</div>}
            <div className="flex gap-2 pt-0.5">
              <button
                type="button"
                onClick={() => void handleCopy(invite.code)}
                className="flex-1 flex items-center justify-center gap-1 py-1.5 rounded-lg bg-[#131C31] border border-slate-700 text-[10.5px] font-bold text-slate-300 hover:bg-[#1B2640]"
              >
                <Copy className="w-3 h-3" /> Копировать
              </button>
              {invite.status === 'ACTIVE' && (
                <button
                  type="button"
                  onClick={() => void handleRevoke(invite.code)}
                  disabled={revoking === invite.code}
                  className="flex-1 flex items-center justify-center gap-1 py-1.5 rounded-lg bg-rose-950/40 border border-rose-800/60 text-[10.5px] font-bold text-rose-300 hover:bg-rose-900/40 disabled:opacity-50"
                >
                  {revoking === invite.code ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : (
                    <Trash2 className="w-3 h-3" />
                  )}
                  Отозвать
                </button>
              )}
            </div>
          </div>
        ))}
      </Card>

      <p className="text-[10px] text-slate-600 leading-relaxed text-center">
        Уже использованный инвайт отзыв не отменяет: аккаунт остаётся, блокировка — отдельное
        действие с обязательной причиной и записью в аудит-логе.
      </p>
    </div>
  );
};
