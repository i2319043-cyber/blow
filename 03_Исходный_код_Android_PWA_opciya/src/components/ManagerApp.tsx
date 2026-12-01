import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  Copy,
  KeyRound,
  Loader2,
  LogOut,
  Plus,
  RefreshCw,
  ShieldCheck,
  Ticket,
  Trash2,
  XCircle,
} from 'lucide-react';
import { api, managerSignIn, managerSignOut, managerSignedIn } from '../api';
import type { ManagerInvite } from '../types';

/**
 * Приложение №2 — интерфейс руководителя (v3.19).
 *
 * Открывается по адресу `/manager` (или `/?app=manager`) и живёт в той же
 * сборке, что и клиентское приложение: отдельный бандл для одного экрана не
 * оправдан, а общий API-клиент уже умеет продлевать сессию руководителя.
 *
 * Что умеет сейчас: выдача инвайтов пачкой, просмотр статусов, отзыв кода,
 * копирование в буфер. Всё остальное (пользователи, чат, блокировки) пока
 * доступно через API и появится здесь следующими шагами — экран специально
 * построен как «панель с карточками», чтобы новые карточки просто добавлялись.
 *
 * Чего здесь принципиально нет: изменения котировок, границ коридора и
 * исходов прогнозов. На сервере таких маршрутов не существует.
 */

const STATUS_LABEL: Record<ManagerInvite['status'], string> = {
  ACTIVE: 'Активен',
  USED: 'Использован',
  EXPIRED: 'Истёк',
  REVOKED: 'Отозван',
};

const STATUS_STYLE: Record<ManagerInvite['status'], string> = {
  ACTIVE: 'bg-emerald-500/15 text-emerald-300 border-emerald-700/60',
  USED: 'bg-slate-500/15 text-slate-300 border-slate-600/60',
  EXPIRED: 'bg-amber-500/15 text-amber-300 border-amber-700/60',
  REVOKED: 'bg-rose-500/15 text-rose-300 border-rose-700/60',
};

function formatDate(ms: number): string {
  if (!ms) return '—';
  return new Date(ms).toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: '2-digit' });
}

/** Копирование: clipboard API есть не везде (WebView, http), нужен запасной путь. */
async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* падаем в запасной вариант */
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.focus();
    area.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

export const ManagerApp: React.FC = () => {
  const [signedIn, setSignedIn] = useState<boolean>(() => managerSignedIn());

  // Форма входа
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const [totp, setTotp] = useState('');
  const [demoMode, setDemoMode] = useState(false);
  const [demoCode, setDemoCode] = useState('DEMO-MANAGER');
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  // Инвайты
  const [invites, setInvites] = useState<ManagerInvite[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Форма выдачи
  const [count, setCount] = useState(5);
  const [note, setNote] = useState('');
  const [days, setDays] = useState(0);
  const [creating, setCreating] = useState(false);
  const [freshCodes, setFreshCodes] = useState<string[]>([]);
  const [filter, setFilter] = useState<'ALL' | 'ACTIVE'>('ALL');
  const [revoking, setRevoking] = useState<string | null>(null);

  const loadInvites = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await api.managerInvites();
      setInvites(data.invites);
    } catch (err) {
      const message = (err as Error).message;
      // Сессия истекла: возвращаем на форму входа, а не показываем пустой список.
      if (/вход|401|UNAUTHORIZED|MANAGER_AUTH/i.test(message)) {
        managerSignOut();
        setSignedIn(false);
      }
      setError(message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (signedIn) void loadInvites();
  }, [signedIn, loadInvites]);

  const handleSignIn = async (event: React.FormEvent) => {
    event.preventDefault();
    setAuthBusy(true);
    setAuthError(null);
    const result = demoMode
      ? await managerSignIn({ managerCode: demoCode.trim() || 'DEMO-MANAGER' })
      : await managerSignIn({
          login: login.trim(),
          password,
          ...(totp.trim() ? { totp: totp.trim() } : {}),
        });
    setAuthBusy(false);
    if (!result.ok) {
      setAuthError(result.error);
      return;
    }
    setPassword('');
    setTotp('');
    setSignedIn(true);
  };

  const handleSignOut = () => {
    managerSignOut();
    setSignedIn(false);
    setInvites([]);
    setFreshCodes([]);
  };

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
      await loadInvites();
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
      await loadInvites();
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

  if (!signedIn) {
    return (
      <div className="min-h-screen bg-[#0B1120] text-slate-200 flex flex-col">
        <header className="px-4 py-3 border-b border-slate-800 flex items-center gap-2">
          <ShieldCheck className="w-5 h-5 text-indigo-400" />
          <div className="leading-tight">
            <div className="text-sm font-bold text-white">Приложение №2</div>
            <div className="text-[10.5px] text-slate-500">Вход руководителя</div>
          </div>
          <a
            href="/"
            className="ml-auto flex items-center gap-1 text-[11px] text-slate-400 hover:text-slate-200"
          >
            <ArrowLeft className="w-3.5 h-3.5" /> К приложению
          </a>
        </header>

        <form onSubmit={handleSignIn} className="p-4 space-y-3 max-w-md w-full mx-auto">
          {!demoMode ? (
            <>
              <label className="block space-y-1">
                <span className="text-[11px] text-slate-400">Логин</span>
                <input
                  value={login}
                  onChange={(event) => setLogin(event.target.value)}
                  autoComplete="username"
                  className="w-full bg-[#131C31] border border-slate-800 rounded-xl px-3 py-2 text-sm text-white outline-none focus:border-indigo-600"
                  placeholder="boss"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-[11px] text-slate-400">Пароль</span>
                <input
                  type="password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  autoComplete="current-password"
                  className="w-full bg-[#131C31] border border-slate-800 rounded-xl px-3 py-2 text-sm text-white outline-none focus:border-indigo-600"
                  placeholder="••••••••"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-[11px] text-slate-400">Код из аутентификатора (если включён)</span>
                <input
                  value={totp}
                  onChange={(event) => setTotp(event.target.value.replace(/\D/g, '').slice(0, 6))}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  className="w-full bg-[#131C31] border border-slate-800 rounded-xl px-3 py-2 text-sm text-white outline-none focus:border-indigo-600 font-mono tracking-[0.3em]"
                  placeholder="123456"
                />
              </label>
            </>
          ) : (
            <label className="block space-y-1">
              <span className="text-[11px] text-slate-400">Демо-код стенда</span>
              <input
                value={demoCode}
                onChange={(event) => setDemoCode(event.target.value)}
                className="w-full bg-[#131C31] border border-slate-800 rounded-xl px-3 py-2 text-sm text-white outline-none focus:border-indigo-600 font-mono"
              />
            </label>
          )}

          <button
            type="submit"
            disabled={authBusy || (!demoMode && (!login.trim() || !password))}
            className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-sm font-bold text-white cursor-pointer disabled:opacity-50"
          >
            {authBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <KeyRound className="w-4 h-4" />}
            Войти
          </button>

          <button
            type="button"
            onClick={() => {
              setDemoMode((value) => !value);
              setAuthError(null);
            }}
            className="w-full text-[11px] text-slate-400 hover:text-slate-200 underline underline-offset-2"
          >
            {demoMode ? 'Войти по логину и паролю' : 'Стенд: войти по демо-коду'}
          </button>

          {authError && (
            <div className="flex items-start gap-2 bg-rose-950/40 border border-rose-800/60 rounded-xl px-3 py-2 text-[11.5px] text-rose-200">
              <XCircle className="w-4 h-4 mt-0.5 shrink-0" />
              <span>{authError}</span>
            </div>
          )}

          <p className="text-[10.5px] text-slate-500 leading-relaxed pt-2 border-t border-slate-800">
            Вход руководителя выдаёт токен только на действия управления: просмотр пользователей,
            сверка ledger, чат, инвайты, блокировка с причиной. Менять котировки, коридор и исходы
            прогнозов через этот интерфейс невозможно — таких маршрутов на сервере нет.
          </p>
        </form>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#0B1120] text-slate-200 pb-10">
      <header className="sticky top-0 z-10 px-4 py-3 bg-[#0B1120]/95 backdrop-blur border-b border-slate-800 flex items-center gap-2">
        <ShieldCheck className="w-5 h-5 text-indigo-400" />
        <div className="leading-tight">
          <div className="text-sm font-bold text-white">Приложение №2</div>
          <div className="text-[10.5px] text-slate-500">
            Инвайты · активно {activeCount}, использовано {usedCount}
          </div>
        </div>
        <button
          type="button"
          onClick={() => void loadInvites()}
          className="ml-auto p-2 rounded-lg hover:bg-slate-800 text-slate-400"
          title="Обновить"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
        </button>
        <button
          type="button"
          onClick={handleSignOut}
          className="p-2 rounded-lg hover:bg-slate-800 text-slate-400"
          title="Выйти"
        >
          <LogOut className="w-4 h-4" />
        </button>
      </header>

      <main className="p-4 space-y-3 max-w-md w-full mx-auto">
        {notice && (
          <div className="flex items-start gap-2 bg-emerald-950/40 border border-emerald-800/60 rounded-xl px-3 py-2 text-[11.5px] text-emerald-200">
            <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0" />
            <span>{notice}</span>
          </div>
        )}
        {error && (
          <div className="flex items-start gap-2 bg-rose-950/40 border border-rose-800/60 rounded-xl px-3 py-2 text-[11.5px] text-rose-200">
            <XCircle className="w-4 h-4 mt-0.5 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {/* Выдача */}
        <section className="bg-[#131C31] border border-slate-800 rounded-2xl p-3.5 space-y-3">
          <div className="flex items-center gap-1.5 text-xs font-bold text-slate-200">
            <Plus className="w-4 h-4 text-indigo-400" /> Выдать инвайты
          </div>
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
        </section>

        {/* Список */}
        <section className="bg-[#131C31] border border-slate-800 rounded-2xl p-3.5 space-y-2.5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5 text-xs font-bold text-slate-200">
              <Ticket className="w-4 h-4 text-amber-300" /> Выданные инвайты
            </div>
            <div className="flex gap-1">
              {(['ALL', 'ACTIVE'] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => setFilter(value)}
                  className={`px-2 py-1 rounded-lg text-[10.5px] font-bold border ${
                    filter === value
                      ? 'bg-indigo-600/25 border-indigo-500 text-indigo-200'
                      : 'bg-[#0B1120] border-slate-800 text-slate-400'
                  }`}
                >
                  {value === 'ALL' ? 'Все' : 'Активные'}
                </button>
              ))}
            </div>
          </div>

          {loading && invites.length === 0 && (
            <div className="flex items-center gap-2 text-[11px] text-slate-400 py-3">
              <Loader2 className="w-3.5 h-3.5 animate-spin" /> Загружаем…
            </div>
          )}

          {!loading && visible.length === 0 && (
            <p className="text-[11px] text-slate-500 py-2">
              {filter === 'ACTIVE' ? 'Активных инвайтов нет.' : 'Инвайты ещё не выдавались.'}
            </p>
          )}

          {visible.map((invite) => (
            <div key={invite.code} className="bg-[#0B1120] border border-slate-800 rounded-xl p-2.5 space-y-1.5">
              <div className="flex items-center gap-2">
                <span className="font-mono text-[12.5px] tracking-wider text-white">{invite.code}</span>
                <span className={`ml-auto text-[9.5px] px-1.5 py-0.5 rounded border font-bold ${STATUS_STYLE[invite.status]}`}>
                  {STATUS_LABEL[invite.status]}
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
        </section>

        <a
          href="/"
          className="flex items-center justify-center gap-1.5 py-2.5 rounded-xl border border-slate-800 text-[11.5px] font-bold text-slate-400 hover:text-slate-200"
        >
          <ArrowLeft className="w-3.5 h-3.5" /> Открыть приложение №1
        </a>

        <p className="text-[10px] text-slate-600 leading-relaxed text-center">
          Уже использованный инвайт отзыв не отменяет: аккаунт остаётся, блокировка — отдельное
          действие с обязательной причиной и записью в аудит-логе.
        </p>
      </main>
    </div>
  );
};
