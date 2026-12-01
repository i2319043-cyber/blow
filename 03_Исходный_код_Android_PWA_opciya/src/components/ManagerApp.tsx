import React, { useCallback, useState } from 'react';
import {
  ArrowLeft,
  KeyRound,
  Loader2,
  LogOut,
  MessageSquare,
  ShieldCheck,
  ScrollText,
  Ticket,
  Users,
  XCircle,
} from 'lucide-react';
import { managerSignIn, managerSignOut, managerSignedIn } from '../api';
import { ManagerInvites } from './manager/ManagerInvites';
import { ManagerUsers } from './manager/ManagerUsers';
import { ManagerAudit } from './manager/ManagerAudit';
import { ManagerChats } from './manager/ManagerChats';

/**
 * Приложение №2 — интерфейс руководителя.
 *
 * Открывается по `/manager` (или `/?app=manager`) в той же сборке, что и
 * Приложение №1: отдельный бандл для панели не оправдан, а API-клиент уже умеет
 * продлевать сессию руководителя.
 *
 * Состав (v3.20):
 *  • вход — логин+пароль+TOTP на VPS или демо-код на стенде;
 *  • инвайты — выдача пачкой, статусы, отзыв;
 *  • участники — баланс, сверка ledger, история, блокировка с причиной;
 *  • аудит — журнал действий только для чтения.
 *
 * Чего здесь принципиально нет: изменения котировок, границ коридора и исходов
 * прогнозов — на сервере таких маршрутов не существует.
 */

type Tab = 'invites' | 'users' | 'chats' | 'audit';

const TABS: Array<{ id: Tab; label: string; icon: React.ReactNode }> = [
  { id: 'invites', label: 'Инвайты', icon: <Ticket className="w-3.5 h-3.5" /> },
  { id: 'users', label: 'Участники', icon: <Users className="w-3.5 h-3.5" /> },
  { id: 'chats', label: 'Чат', icon: <MessageSquare className="w-3.5 h-3.5" /> },
  { id: 'audit', label: 'Аудит', icon: <ScrollText className="w-3.5 h-3.5" /> },
];

export const ManagerApp: React.FC = () => {
  const [signedIn, setSignedIn] = useState<boolean>(() => managerSignedIn());
  const [tab, setTab] = useState<Tab>('invites');

  // Форма входа
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const [totp, setTotp] = useState('');
  const [demoMode, setDemoMode] = useState(false);
  const [demoCode, setDemoCode] = useState('DEMO-MANAGER');
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const handleAuthLost = useCallback(() => {
    managerSignOut();
    setSignedIn(false);
  }, []);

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
    setTab('invites');
  };

  if (!signedIn) {
    return (
      <div className="min-h-screen bg-[#0B1120] text-slate-200 flex flex-col">
        <header className="px-4 py-3 border-b border-slate-800 flex items-center gap-2">
          <ShieldCheck className="w-5 h-5 text-indigo-400" />
          <div className="leading-tight">
            <div className="text-sm font-bold text-white">Приложение №2</div>
            <div className="text-[10.5px] text-slate-500">Вход руководителя</div>
          </div>
          <a href="/" className="ml-auto flex items-center gap-1 text-[11px] text-slate-400 hover:text-slate-200">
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
      <header className="sticky top-0 z-10 px-4 py-3 bg-[#0B1120]/95 backdrop-blur border-b border-slate-800">
        <div className="flex items-center gap-2">
          <ShieldCheck className="w-5 h-5 text-indigo-400" />
          <div className="leading-tight">
            <div className="text-sm font-bold text-white">Приложение №2</div>
            <div className="text-[10.5px] text-slate-500">Кабинет руководителя</div>
          </div>
          <button
            type="button"
            onClick={handleSignOut}
            className="ml-auto p-2 rounded-lg hover:bg-slate-800 text-slate-400"
            title="Выйти"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>

        <nav className="flex gap-1 mt-2.5">
          {TABS.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded-xl text-[11px] font-bold border transition ${
                tab === item.id
                  ? 'bg-indigo-600/25 border-indigo-500 text-indigo-200'
                  : 'bg-[#131C31] border-slate-800 text-slate-400'
              }`}
            >
              {item.icon}
              {item.label}
            </button>
          ))}
        </nav>
      </header>

      <main className="p-4 max-w-md w-full mx-auto">
        {tab === 'invites' && <ManagerInvites onAuthLost={handleAuthLost} />}
        {tab === 'users' && <ManagerUsers onAuthLost={handleAuthLost} />}
        {tab === 'chats' && <ManagerChats onAuthLost={handleAuthLost} />}
        {tab === 'audit' && <ManagerAudit onAuthLost={handleAuthLost} />}

        <a
          href="/"
          className="mt-3 flex items-center justify-center gap-1.5 py-2.5 rounded-xl border border-slate-800 text-[11.5px] font-bold text-slate-400 hover:text-slate-200"
        >
          <ArrowLeft className="w-3.5 h-3.5" /> Открыть приложение №1
        </a>
      </main>
    </div>
  );
};
