import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  History,
  Loader2,
  Lock,
  Minus,
  Plus,
  RefreshCw,
  Search,
  Unlock,
  Users,
} from 'lucide-react';
import { api } from '../../api';
import type { LedgerEntry, ManagerUserOverview, ManagerUserSummary } from '../../types';
import { Badge, Banner, Card, CardTitle, formatDateTime, formatPoints } from './shared';
import { EmptyState } from '../../brand/Illustration';
import { managerUsersEmptyCopy } from '../../utils/emptyStates';

/**
 * Пользователи в Приложении №2 (v3.20).
 *
 * Что здесь есть и чего нет — принципиально:
 *  • есть: кто зарегистрирован, баланс, сверка ledger, начисление/списание бонусных виртуальных баллов с обязательной причиной,
 *    активные прогнозы, история, блокировка/разблокировка с обязательной причиной;
 *  • нет и не появится: правка котировок, границ коридора, исходов и истории.
 *    Таких маршрутов на сервере не существует вовсе.
 *
 * Причина блокировки — не формальность: она уходит в аудит-лог, попадает в
 * уведомление пользователю и видна в его Кабинете, поэтому короче 5 символов
 * сервер не принимает.
 */

const STATUS_LABEL = { ACTIVE: 'Активен', BLOCKED: 'Заблокирован' } as const;

export const ManagerUsers: React.FC<{ onAuthLost: () => void }> = ({ onAuthLost }) => {
  const [users, setUsers] = useState<ManagerUserSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [onlyNotStarted, setOnlyNotStarted] = useState(false);

  const [openId, setOpenId] = useState<string | null>(null);
  const [overview, setOverview] = useState<ManagerUserOverview | null>(null);
  const [ledger, setLedger] = useState<LedgerEntry[] | null>(null);
  const [cardLoading, setCardLoading] = useState(false);

  const [blockMode, setBlockMode] = useState<null | 'BLOCK' | 'UNBLOCK'>(null);
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [balanceAction, setBalanceAction] = useState<'ADD' | 'REMOVE'>('ADD');
  const [balanceAmount, setBalanceAmount] = useState('');
  const [balanceReason, setBalanceReason] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await api.managerUsers();
      setUsers(data.users);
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

  const openCard = useCallback(
    async (userId: string) => {
      if (openId === userId) {
        setOpenId(null);
        setOverview(null);
        setLedger(null);
        setBlockMode(null);
        return;
      }
      setOpenId(userId);
      setOverview(null);
      setLedger(null);
      setBlockMode(null);
      setCardLoading(true);
      setError(null);
      try {
        const data = await api.managerUserOverview(userId);
        setOverview(data);
      } catch (err) {
        setError((err as Error).message);
      } finally {
        setCardLoading(false);
      }
    },
    [openId],
  );

  const loadLedger = async (userId: string) => {
    setError(null);
    try {
      const data = await api.managerUserLedger(userId);
      setLedger(data.ledger);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const submitStatus = async (status: 'ACTIVE' | 'BLOCKED') => {
    if (!openId) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      await api.managerSetUserStatus(openId, status, reason.trim());
      setNotice(
        status === 'BLOCKED'
          ? 'Пользователь заблокирован, причина записана в аудит-лог'
          : 'Пользователь разблокирован',
      );
      setBlockMode(null);
      setReason('');
      await load();
      const fresh = await api.managerUserOverview(openId);
      setOverview(fresh);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const submitBalanceAdjustment = async () => {
    if (!openId) return;
    const amount = Number(balanceAmount);
    if (!Number.isFinite(amount) || amount <= 0 || Math.abs(amount * 100 - Math.round(amount * 100)) > 1e-8) {
      setError('Введите положительную сумму не более чем с двумя знаками после запятой.');
      return;
    }
    if (balanceReason.trim().length < 3) {
      setError('Укажите причину (минимум 3 символа).');
      return;
    }
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const result = await api.managerAdjustUserBalance(openId, {
        action: balanceAction,
        amount,
        reason: balanceReason.trim(),
        requestId: crypto.randomUUID(),
      });
      setNotice(`${balanceAction === 'ADD' ? 'Начислено' : 'Списано'} ${formatPoints(amount)}. Новый баланс: ${formatPoints(result.balance)}.`);
      setBalanceAmount('');
      setBalanceReason('');
      const [fresh] = await Promise.all([
        api.managerUserOverview(openId),
        load(),
        loadLedger(openId),
      ]);
      setOverview(fresh);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return users.filter((user) => {
      if (onlyNotStarted && (user.deletedAt || user.status !== 'ACTIVE' || user.activeCount + user.historyCount > 0)) {
        return false;
      }
      if (!q) return true;
      return (user.displayName || '').toLowerCase().includes(q)
        || (user.login || '').toLowerCase().includes(q)
        || user.id.toLowerCase().includes(q);
    });
  }, [onlyNotStarted, query, users]);

  const blockedCount = users.filter((user) => user.status === 'BLOCKED').length;
  const eligibleUsers = users.filter((user) => !user.deletedAt);
  const usersWithForecasts = eligibleUsers.filter((user) => user.activeCount + user.historyCount > 0);
  const notStartedUsers = eligibleUsers
    .filter((user) => user.status === 'ACTIVE' && user.activeCount + user.historyCount === 0)
    .sort((a, b) => (a.lastSeenAt ?? a.createdAt) - (b.lastSeenAt ?? b.createdAt));
  const activeLastWeek = eligibleUsers.filter(
    (user) => user.lastSeenAt !== null && user.lastSeenAt !== undefined && user.lastSeenAt >= Date.now() - 7 * 24 * 60 * 60 * 1000,
  ).length;

  return (
    <div className="space-y-3">
      {notice && <Banner tone="ok">{notice}</Banner>}
      {error && <Banner tone="err">{error}</Banner>}

      <Card>
        <CardTitle icon={<Users className="w-4 h-4 text-indigo-400" />}>
          Сводка по участникам
        </CardTitle>
        <div className="grid grid-cols-2 gap-1.5">
          <Metric label="Аккаунтов" value={eligibleUsers.length} />
          <Metric label="Входили за 7 дней" value={activeLastWeek} />
          <Metric label="Уже делали прогноз" value={usersWithForecasts.length} tone="ok" />
          <Metric label="Без первого прогноза" value={notStartedUsers.length} tone={notStartedUsers.length ? 'warn' : 'ok'} />
        </div>
        {notStartedUsers.length > 0 && (
          <div className="space-y-1.5 pt-1">
            <div className="text-[10px] font-bold uppercase tracking-wider text-amber-300">
              Возможно, нужна подсказка
            </div>
            <p className="text-[10px] leading-relaxed text-slate-500">
              Активные участники, у которых пока нет прогнозов. Откройте карточку, чтобы посмотреть детали.
            </p>
            {notStartedUsers.slice(0, 3).map((participant) => (
              <button
                key={participant.id}
                type="button"
                onClick={() => void openCard(participant.id)}
                className="flex min-h-10 w-full items-center justify-between gap-2 rounded-xl border border-slate-800 bg-[#0B1120] px-2.5 py-2 text-left hover:border-indigo-700/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
              >
                <span className="min-w-0">
                  <span className="block truncate text-[11px] font-bold text-slate-200">
                    {participant.displayName || participant.login || 'Без имени'}
                  </span>
                  <span className="block truncate text-[9.5px] text-slate-500">
                    {participant.lastSeenAt
                      ? `последний вход ${formatDateTime(participant.lastSeenAt)}`
                      : `регистрация ${formatDateTime(participant.createdAt)}`}
                  </span>
                </span>
                <span className="shrink-0 text-[10px] font-semibold text-indigo-300">Карточка</span>
              </button>
            ))}
            {notStartedUsers.length > 3 && (
              <div className="text-[9.5px] text-slate-500">И ещё {notStartedUsers.length - 3} без первого прогноза — используйте поиск ниже.</div>
            )}
          </div>
        )}
      </Card>

      <Card>
        <CardTitle
          icon={<Users className="w-4 h-4 text-blue-400" />}
          right={
            <span className="text-[10px] text-slate-500">
              всего {users.length}
              {blockedCount > 0 ? ` · заблокировано ${blockedCount}` : ''}
            </span>
          }
        >
          Участники
        </CardTitle>

        {notStartedUsers.length > 0 && (
          <button
            type="button"
            aria-pressed={onlyNotStarted}
            onClick={() => setOnlyNotStarted((value) => !value)}
            className={`min-h-8 rounded-lg border px-2.5 py-1.5 text-[10.5px] font-bold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 ${
              onlyNotStarted
                ? 'border-indigo-500/60 bg-indigo-500/20 text-indigo-200'
                : 'border-amber-700/50 bg-amber-950/20 text-amber-200 hover:bg-amber-950/40'
            }`}
          >
            {onlyNotStarted ? 'Показать всех участников' : `Только без первого прогноза · ${notStartedUsers.length}`}
          </button>
        )}

        <div className="flex gap-2">
          <div className="relative flex-1">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Имя, логин или ID"
              className="w-full bg-[#0B1120] border border-slate-800 rounded-xl pl-8 pr-3 py-2 text-[12px] text-white outline-none focus:border-indigo-600"
            />
          </div>
          <button
            type="button"
            onClick={() => void load()}
            className="px-2.5 rounded-xl border border-slate-800 text-slate-400 hover:text-slate-200"
            title="Обновить"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>

        {!loading && filtered.length === 0 && (() => {
          const copy = managerUsersEmptyCopy({ query, total: users.length });
          return (
            <EmptyState
              variant="search"
              tone="manager"
              {...copy}
              size={92}
              className="mt-2 border-dashed"
            />
          );
        })()}

        {filtered.map((user) => {
          const isOpen = openId === user.id;
          return (
            <div key={user.id} className="bg-[#0B1120] border border-slate-800 rounded-xl overflow-hidden">
              <button
                type="button"
                onClick={() => void openCard(user.id)}
                className="w-full flex items-center gap-2 px-2.5 py-2 text-left hover:bg-[#1B2640]/40"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="text-[12px] font-bold text-white truncate">
                      {user.displayName || 'Без имени'}
                    </span>
                    <Badge tone={user.status === 'BLOCKED' ? 'err' : 'ok'}>
                      {STATUS_LABEL[user.status] ?? user.status}
                    </Badge>
                    {user.deletedAt && <Badge tone="muted">удалён</Badge>}
                  </div>
                  <div className="text-[10px] text-slate-500 truncate">
                    {user.login ? `@${user.login}` : 'без пароля (демо)'} · {formatPoints(user.balance)} ·
                    прогнозов {user.activeCount} активн. / {user.historyCount} всего
                  </div>
                </div>
                {isOpen ? (
                  <ChevronUp className="w-3.5 h-3.5 ml-auto text-slate-500" />
                ) : (
                  <ChevronDown className="w-3.5 h-3.5 ml-auto text-slate-500" />
                )}
              </button>

              {isOpen && (
                <div className="px-2.5 pb-2.5 space-y-2 border-t border-slate-800 pt-2">
                  {cardLoading && (
                    <div className="flex items-center gap-2 text-[11px] text-slate-400">
                      <Loader2 className="w-3.5 h-3.5 animate-spin" /> Загружаем карточку…
                    </div>
                  )}

                  {overview && (
                    <>
                      <div className="grid grid-cols-2 gap-1.5">
                        <Metric label="Баланс" value={formatPoints(overview.balance)} />
                        <Metric label="В прогнозах" value={formatPoints(overview.lockedStake)} />
                        <Metric
                          label="Сумма ledger"
                          value={formatPoints(overview.ledgerReconciliationSum)}
                          tone={overview.ledgerIntegrityOk ? 'ok' : 'err'}
                        />
                        <Metric
                          label="Винрейт"
                          value={overview.stats.winRatePct === null ? '—' : `${overview.stats.winRatePct}%`}
                        />
                      </div>

                      <div className="bg-[#131C31] border border-indigo-900/50 rounded-lg p-2 space-y-2">
                        <div className="text-[10.5px] font-bold text-slate-200">Корректировка бонусного счёта</div>
                        <div className="grid grid-cols-2 gap-1.5">
                          <button
                            type="button"
                            aria-pressed={balanceAction === 'ADD'}
                            onClick={() => setBalanceAction('ADD')}
                            className={`flex items-center justify-center gap-1 rounded-lg border py-1.5 text-[10.5px] font-bold ${balanceAction === 'ADD' ? 'bg-emerald-950/50 border-emerald-700 text-emerald-300' : 'border-slate-700 text-slate-400'}`}
                          >
                            <Plus className="w-3 h-3" /> Начислить
                          </button>
                          <button
                            type="button"
                            aria-pressed={balanceAction === 'REMOVE'}
                            onClick={() => setBalanceAction('REMOVE')}
                            className={`flex items-center justify-center gap-1 rounded-lg border py-1.5 text-[10.5px] font-bold ${balanceAction === 'REMOVE' ? 'bg-rose-950/50 border-rose-700 text-rose-300' : 'border-slate-700 text-slate-400'}`}
                          >
                            <Minus className="w-3 h-3" /> Списать
                          </button>
                        </div>
                        <input
                          type="number"
                          min="0.01"
                          step="0.01"
                          inputMode="decimal"
                          value={balanceAmount}
                          onChange={(event) => setBalanceAmount(event.target.value)}
                          aria-label="Сумма виртуальных баллов"
                          placeholder="Сумма, например 500"
                          className="w-full bg-[#0B1120] border border-slate-800 rounded-lg px-2 py-1.5 text-[12px] text-white outline-none focus:border-indigo-600"
                        />
                        <textarea
                          value={balanceReason}
                          onChange={(event) => setBalanceReason(event.target.value.slice(0, 300))}
                          rows={2}
                          aria-label="Причина корректировки бонусного счёта"
                          placeholder="Причина — попадёт в историю и аудит"
                          className="w-full bg-[#0B1120] border border-slate-800 rounded-lg px-2 py-1.5 text-[11px] text-white outline-none focus:border-indigo-600 resize-none"
                        />
                        <button
                          type="button"
                          disabled={saving || !balanceAmount || Number(balanceAmount) <= 0 || balanceReason.trim().length < 3}
                          onClick={() => void submitBalanceAdjustment()}
                          className={`w-full py-1.5 rounded-lg text-[10.5px] font-bold text-white disabled:opacity-50 ${balanceAction === 'ADD' ? 'bg-emerald-700 hover:bg-emerald-600' : 'bg-rose-700 hover:bg-rose-600'}`}
                        >
                          {saving ? 'Сохраняем…' : balanceAction === 'ADD' ? 'Начислить баллы' : 'Списать баллы'}
                        </button>
                        <div className="text-[9.5px] text-slate-500">Операция сохраняется в неизменяемый ledger и аудит. Можно менять только виртуальные баллы.</div>
                      </div>

                      <div
                        className={`flex items-center gap-1.5 text-[10.5px] font-bold ${
                          overview.ledgerIntegrityOk ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {overview.ledgerIntegrityOk ? (
                          <History className="w-3 h-3" />
                        ) : (
                          <AlertTriangle className="w-3 h-3" />
                        )}
                        Сверка ledger: {overview.ledgerIntegrityOk ? 'сходится' : 'расхождение'} · прогнозов{' '}
                        {overview.stats.totalForecasts} · сбросов баланса {overview.stats.resetsCount}
                      </div>

                      {overview.user.blockReason && overview.user.status === 'BLOCKED' && (
                        <div className="text-[10.5px] text-rose-300 bg-rose-950/30 border border-rose-900/50 rounded-lg px-2 py-1.5">
                          Причина блокировки: {overview.user.blockReason}
                        </div>
                      )}

                      {overview.activeForecasts.length > 0 && (
                        <div className="space-y-1">
                          <div className="text-[10px] uppercase tracking-wider text-slate-500 font-bold">
                            Активные прогнозы
                          </div>
                          {overview.activeForecasts.map((forecast) => (
                            <div
                              key={forecast.id}
                              className="flex items-center gap-2 text-[10.5px] bg-[#131C31] border border-slate-800 rounded-lg px-2 py-1"
                            >
                              <span className="font-bold text-slate-200">{forecast.symbol}</span>
                              <span className="text-slate-400">{forecast.direction}</span>
                              <span className="text-slate-400">{formatPoints(forecast.stake)}</span>
                              <span className="ml-auto text-slate-500">
                                до {formatDateTime(forecast.expiresAt)}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}

                      {overview.recentHistory.length > 0 && (
                        <div className="space-y-1">
                          <div className="text-[10px] uppercase tracking-wider text-slate-500 font-bold">
                            Последние итоги
                          </div>
                          {overview.recentHistory.slice(0, 5).map((forecast) => (
                            <div
                              key={forecast.id}
                              className="flex items-center gap-2 text-[10.5px] bg-[#131C31] border border-slate-800 rounded-lg px-2 py-1"
                            >
                              <span className="font-bold text-slate-200">{forecast.symbol}</span>
                              <span className="text-slate-400">{forecast.direction}</span>
                              <Badge
                                tone={
                                  forecast.status === 'WON'
                                    ? 'ok'
                                    : forecast.status === 'LOST'
                                      ? 'err'
                                      : 'muted'
                                }
                              >
                                {forecast.status}
                              </Badge>
                              <span
                                className={`ml-auto font-bold ${
                                  forecast.netDelta >= 0 ? 'text-emerald-400' : 'text-rose-400'
                                }`}
                              >
                                {forecast.netDelta >= 0 ? '+' : ''}
                                {formatPoints(forecast.netDelta)}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}

                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => void loadLedger(openId!)}
                          className="flex-1 py-1.5 rounded-lg bg-[#131C31] border border-slate-700 text-[10.5px] font-bold text-slate-300 hover:bg-[#1B2640]"
                        >
                          {ledger ? 'Обновить ledger' : 'Показать ledger'}
                        </button>
                        {overview.user.status === 'BLOCKED' ? (
                          <button
                            type="button"
                            onClick={() => {
                              setBlockMode('UNBLOCK');
                              setReason('');
                            }}
                            className="flex-1 flex items-center justify-center gap-1 py-1.5 rounded-lg bg-emerald-950/40 border border-emerald-800/60 text-[10.5px] font-bold text-emerald-300"
                          >
                            <Unlock className="w-3 h-3" /> Разблокировать
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setBlockMode('BLOCK');
                              setReason('');
                            }}
                            className="flex-1 flex items-center justify-center gap-1 py-1.5 rounded-lg bg-rose-950/40 border border-rose-800/60 text-[10.5px] font-bold text-rose-300"
                          >
                            <Lock className="w-3 h-3" /> Заблокировать
                          </button>
                        )}
                      </div>

                      {blockMode && (
                        <div className="bg-[#131C31] border border-slate-800 rounded-lg p-2 space-y-1.5">
                          <div className="text-[10.5px] text-slate-300 font-bold">
                            {blockMode === 'BLOCK'
                              ? 'Причина блокировки (её увидит пользователь и аудит-лог)'
                              : 'Причина разблокировки'}
                          </div>
                          <textarea
                            value={reason}
                            onChange={(event) => setReason(event.target.value.slice(0, 200))}
                            rows={2}
                            placeholder="Например: нарушение учебного регламента, п. 3"
                            className="w-full bg-[#0B1120] border border-slate-800 rounded-lg px-2 py-1.5 text-[12px] text-white outline-none focus:border-indigo-600 resize-none"
                          />
                          <div className="flex gap-2">
                            <button
                              type="button"
                              onClick={() => setBlockMode(null)}
                              className="flex-1 py-1.5 rounded-lg border border-slate-700 text-[10.5px] font-bold text-slate-400"
                            >
                              Отмена
                            </button>
                            <button
                              type="button"
                              disabled={saving || reason.trim().length < 5}
                              onClick={() =>
                                void submitStatus(blockMode === 'BLOCK' ? 'BLOCKED' : 'ACTIVE')
                              }
                              className={`flex-1 py-1.5 rounded-lg text-[10.5px] font-bold text-white disabled:opacity-50 ${
                                blockMode === 'BLOCK' ? 'bg-rose-600' : 'bg-emerald-600'
                              }`}
                            >
                              {saving ? 'Сохраняем…' : blockMode === 'BLOCK' ? 'Заблокировать' : 'Разблокировать'}
                            </button>
                          </div>
                          {reason.trim().length > 0 && reason.trim().length < 5 && (
                            <div className="text-[10px] text-amber-300">Причина короче 5 символов.</div>
                          )}
                        </div>
                      )}

                      {ledger && (
                        <div className="space-y-1 max-h-56 overflow-y-auto">
                          {ledger.length === 0 && (
                            <div className="text-[10.5px] text-slate-500">Операций нет.</div>
                          )}
                          {ledger.map((entry) => (
                            <div
                              key={entry.id}
                              className="flex items-center gap-2 text-[10px] bg-[#131C31] border border-slate-800 rounded-lg px-2 py-1"
                            >
                              <span className="shrink-0 text-slate-400">{entry.opType === 'MANAGER_CREDIT' ? 'Ручное начисление' : entry.opType === 'MANAGER_DEBIT' ? 'Ручное списание' : entry.opType}</span>
                              <span className={entry.delta >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                                {entry.delta >= 0 ? '+' : ''}
                                {entry.delta}
                              </span>
                              <span className="min-w-0 truncate text-slate-500" title={entry.note}>{entry.note}</span>
                              <span className="shrink-0 text-slate-500">{formatDateTime(entry.createdAt)}</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </Card>

      <p className="text-[10px] text-slate-400 leading-relaxed text-center">
        Руководитель видит баланс, историю и переписку — это часть учебного регламента и закреплено
        согласием 152-ФЗ. Менять котировки, коридор и исходы прогнозов через этот интерфейс нельзя.
      </p>
    </div>
  );
};

const Metric: React.FC<{ label: string; value: string | number; tone?: 'ok' | 'warn' | 'err' }> = ({ label, value, tone }) => (
  <div className="bg-[#131C31] border border-slate-800 rounded-lg px-2 py-1.5">
    <div className="text-[9.5px] text-slate-500 uppercase tracking-wider">{label}</div>
    <div
      className={`text-[12.5px] font-bold ${
        tone === 'err' ? 'text-rose-400' : tone === 'warn' ? 'text-amber-300' : tone === 'ok' ? 'text-emerald-300' : 'text-white'
      }`}
    >
      {value}
    </div>
  </div>
);
