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
import { Backdrop } from '../brand/Backdrop';
import { BrandLockup } from '../brand/Logo';
import { Splash } from '../brand/Splash';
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
  /** Заставка один раз за сессию (v3.28) — своя, индиго-золотая. */
  const [splashDone, setSplashDone] = useState(false);

  // Заголовок вкладки/окна: в списке открытых страниц кабинет не должен
  // называться так же, как клиентское приложение.
  React.useEffect(() => {
    const previous = document.title;
    document.title = 'Опция №2 · Кабинет руководителя';
    // Тёмная строка состояния — как в приложении №1 (Android/iOS).
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', '#0B1120');
    return () => {
      document.title = previous;
    };
  }, []);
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
      <div className="relative min-h-screen bg-[#060B16] text-slate-200 flex flex-col">
        <Backdrop variant="manager" />
        {!splashDone && <Splash variant="manager" onDone={() => setSplashDone(true)} />}

        <div className="relative z-[1] flex flex-col flex-1">
          <header className="px-4 py-3 flex items-center gap-2">
            <BrandLockup variant="manager" size={38} />
            <a href="/" className="ml-auto flex min-h-7 items-center gap-1 px-1 py-1 text-[11px] text-slate-400 hover:text-slate-200">
              <ArrowLeft className="w-3.5 h-3.5" /> К приложению №1
            </a>
          </header>

          <main>
          <h1 className="sr-only">Опция №2 — кабинет руководителя</h1>
          {/* «Паспорт» экрана: с первого взгляда видно, что это кабинет
              руководителя, а не клиентское приложение. */}
          <div className="px-4 pt-4 pb-2 text-center">
            <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded-full bg-amber-400/10 border border-amber-400/25 text-[10px] font-bold tracking-wider text-amber-200">
              <ShieldCheck className="w-3.5 h-3.5" /> ДОСТУП РУКОВОДИТЕЛЯ
            </div>
            <h1 className="mt-3 text-[26px] leading-tight font-black text-gradient-manager">Кабинет руководителя</h1>
            <p className="mt-1.5 text-[11.5px] text-slate-400 max-w-[19rem] mx-auto">
              Инвайты, участники, чат и блокировки. Котировки и исходы прогнозов отсюда не
              меняются — таких действий нет на сервере.
            </p>
          </div>

          {/* Раньше здесь было `w-full` + `mx-4`: ширина считалась как 100 %
              родителя, а отступы добавлялись сверху — карточка вылезала за
              правый край экрана на 16 px (поймано скриншотом v3.32). Отступ
              задаёт обёртка, карточка занимает её ширину целиком. */}
          <div className="mx-4 mt-4 mb-6 w-auto max-w-md sm:mx-auto">
          <form
            onSubmit={handleSignIn}
            className="glass-card accent-edge accent-edge-manager p-4 space-y-3 rounded-2xl"
          >
            {!demoMode ? (
              <>
                <label className="block space-y-1">
                  <span className="text-[11px] text-slate-400">Логин</span>
                  <input
                    value={login}
                    onChange={(event) => setLogin(event.target.value)}
                    autoComplete="username"
                    className="w-full bg-[#0B1120]/70 border border-slate-800 rounded-xl px-3 py-2.5 text-sm text-white outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/25 transition"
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
                    className="w-full bg-[#0B1120]/70 border border-slate-800 rounded-xl px-3 py-2.5 text-sm text-white outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/25 transition"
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
                    className="w-full bg-[#0B1120]/70 border border-slate-800 rounded-xl px-3 py-2.5 text-sm text-white outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/25 transition font-mono tracking-[0.3em]"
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
                  className="w-full bg-[#0B1120]/70 border border-slate-800 rounded-xl px-3 py-2.5 text-sm text-white outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/25 transition font-mono"
                />
              </label>
            )}

            <button
              type="submit"
              disabled={authBusy || (!demoMode && (!login.trim() || !password))}
              className="btn-3d btn-sheen w-full flex items-center justify-center gap-2 py-2.5 rounded-xl bg-gradient-to-r from-indigo-600 to-indigo-500 hover:from-indigo-500 hover:to-indigo-400 text-sm font-bold text-white cursor-pointer disabled:opacity-50"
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
              className="min-h-8 w-full py-1.5 text-[11px] text-slate-400 hover:text-slate-200 underline underline-offset-2"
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
              сверка ledger, чат, инвайты, блокировка с причиной.
            </p>
          </form>
          </div>
          </main>
        </div>
      </div>
    );
  }

  return (
    <div className="relative min-h-screen bg-[#060B16] text-slate-200 pb-10">
      <Backdrop variant="manager" />
      {!splashDone && <Splash variant="manager" onDone={() => setSplashDone(true)} />}

      <header className="sticky top-0 z-10 px-4 py-3 bg-[#0B1120]/80 backdrop-blur-md border-b border-slate-800">
        <div className="flex items-center gap-2">
          <BrandLockup variant="manager" size={34} />
          <button
            type="button"
            onClick={handleSignOut}
            className="ml-auto p-2 rounded-lg hover:bg-slate-800 text-slate-300 border border-slate-700/60"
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
              className={`flex-1 flex items-center justify-center gap-1.5 py-2 rounded-xl text-[11px] font-bold border transition ${
                tab === item.id
                  ? 'bg-indigo-500/20 border-indigo-400/70 text-indigo-100 shadow-[0_10px_24px_-18px_rgba(79,70,229,0.9)]'
                  : 'bg-[#131C31]/70 border-slate-800 text-slate-400 hover:text-slate-200'
              }`}
            >
              {item.icon}
              {item.label}
            </button>
          ))}
        </nav>
      </header>

      <main className="relative z-[1] p-4 max-w-md w-full mx-auto">
        <h1 className="sr-only">Кабинет руководителя</h1>
        {tab === 'invites' && <ManagerInvites onAuthLost={handleAuthLost} />}
        {tab === 'users' && <ManagerUsers onAuthLost={handleAuthLost} />}
        {tab === 'chats' && <ManagerChats onAuthLost={handleAuthLost} />}
        {tab === 'audit' && <ManagerAudit onAuthLost={handleAuthLost} />}

        <a
          href="/"
          className="mt-3 flex items-center justify-center gap-1.5 py-2.5 rounded-xl border border-slate-800 bg-[#131C31]/60 text-[11.5px] font-bold text-slate-400 hover:text-slate-200 transition"
        >
          <ArrowLeft className="w-3.5 h-3.5" /> Открыть приложение №1
        </a>
      </main>
    </div>
  );
};
