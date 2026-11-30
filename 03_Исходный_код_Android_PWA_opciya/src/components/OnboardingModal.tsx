import React, { useState } from 'react';
import { ShieldCheck, Info, ArrowRight, KeyRound, Ticket, LogIn } from 'lucide-react';
import { api, setStoredUserId } from '../api';
import { UserAccount } from '../types';

interface OnboardingModalProps {
  onComplete: (user: UserAccount, balance: number, lockedStake: number) => void;
}

type Mode = 'register' | 'login';

export const OnboardingModal: React.FC<OnboardingModalProps> = ({ onComplete }) => {
  const [mode, setMode] = useState<Mode>('register');

  // Регистрация
  const [inviteCode, setInviteCode] = useState('');
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [contact, setContact] = useState('');

  // Вход
  const [loginName, setLoginName] = useState('');
  const [loginPassword, setLoginPassword] = useState('');

  const [consent152, setConsent152] = useState(true);
  const [acceptEdu, setAcceptEdu] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const finish = (res: { user: UserAccount; balance: number; lockedStake: number }) => {
    setStoredUserId(res.user.id);
    localStorage.setItem('opciya_onboarded', '1');
    onComplete(res.user, res.balance, res.lockedStake);
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await api.register({
        inviteCode: inviteCode.trim(),
        login: login.trim(),
        password,
        displayName: displayName.trim() || undefined,
        contact: contact.trim() || undefined,
        consent152Fz: consent152,
        acceptEduMode: acceptEdu,
      });
      finish(res);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await api.login({ login: loginName.trim(), password: loginPassword });
      finish(res);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  const tab = (value: Mode, label: string, icon: React.ReactNode) => (
    <button
      type="button"
      onClick={() => {
        setMode(value);
        setError(null);
      }}
      aria-pressed={mode === value}
      className={`flex-1 flex items-center justify-center gap-1.5 py-2 rounded-xl text-xs font-bold transition cursor-pointer ${
        mode === value
          ? 'bg-blue-600 text-white shadow shadow-blue-900/40'
          : 'bg-[#131C31] text-slate-400 border border-slate-700'
      }`}
    >
      {icon}
      {label}
    </button>
  );

  const inputClass =
    'w-full px-3 py-2.5 rounded-xl bg-[#131C31] border border-slate-700 text-sm text-white focus:outline-none focus:border-blue-500';

  return (
    <div className="fixed inset-0 z-50 bg-[#060B16]/95 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
      <div className="w-full max-w-[400px] bg-[#0F172A] border border-slate-700/80 rounded-2xl p-5 shadow-2xl">
        <div className="flex items-center gap-3 mb-4">
          <div className="w-11 h-11 rounded-2xl bg-gradient-to-br from-blue-600 to-indigo-800 flex items-center justify-center shadow-lg shadow-blue-900/40 border border-blue-400/30">
            <span className="text-xl font-black text-white">О</span>
          </div>
          <div>
            <h1 className="text-lg font-bold text-white leading-tight">Опция</h1>
            <p className="text-xs text-blue-300 font-medium">
              Учебный тренажёр прогнозов · Android PWA
            </p>
          </div>
        </div>

        <div className="bg-blue-950/50 border border-blue-800/60 rounded-xl p-3 mb-4 text-xs text-blue-100 space-y-1.5">
          <div className="flex items-center gap-1.5 font-bold text-blue-200">
            <Info className="w-4 h-4 text-blue-400 shrink-0" />
            Как работает тренажёр
          </div>
          <p className="text-[11.5px] leading-relaxed text-slate-300">
            Все прогнозы («Выше», «Ниже», «Коридор» от 30 с до 6 ч) выполняются на{' '}
            <strong className="text-white">виртуальные баллы</strong> (старт 10 000 б.) на базе
            бесплатных рыночных котировок. Баллы нельзя купить, вывести или обменять на деньги.
          </p>
        </div>

        <div className="flex gap-2 mb-4">
          {tab('register', 'По инвайту', <Ticket className="w-3.5 h-3.5" />)}
          {tab('login', 'Вход', <LogIn className="w-3.5 h-3.5" />)}
        </div>

        {mode === 'register' ? (
          <form onSubmit={handleRegister} className="space-y-3">
            <div>
              <label className="block text-[11px] font-semibold text-slate-400 mb-1">
                Код приглашения
              </label>
              <input
                type="text"
                value={inviteCode}
                onChange={(e) => setInviteCode(e.target.value.toUpperCase())}
                placeholder="OPC-XXXX-XXXX"
                autoCapitalize="characters"
                autoComplete="one-time-code"
                className={`${inputClass} font-mono tracking-wider`}
                required
              />
              <p className="text-[10.5px] text-slate-500 mt-1">
                Код выдаёт руководитель проекта — один код на одного участника.
              </p>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-[11px] font-semibold text-slate-400 mb-1">Логин</label>
                <input
                  type="text"
                  value={login}
                  onChange={(e) => setLogin(e.target.value)}
                  placeholder="ivan"
                  autoComplete="username"
                  className={inputClass}
                  required
                  minLength={3}
                  maxLength={32}
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-400 mb-1">Пароль</label>
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="от 10 символов"
                  autoComplete="new-password"
                  className={inputClass}
                  required
                  minLength={10}
                />
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-slate-400 mb-1">
                Имя в профиле
              </label>
              <input
                type="text"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="Как вас показывать в чате"
                className={inputClass}
                maxLength={80}
              />
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-slate-400 mb-1">
                Контакт (необязательно)
              </label>
              <input
                type="text"
                value={contact}
                onChange={(e) => setContact(e.target.value)}
                placeholder="name@example.com или +7…"
                className={inputClass}
                maxLength={120}
              />
              <p className="text-[10.5px] text-slate-500 mt-1">
                Нужен только руководителю для связи. На вход не влияет — вход по логину и паролю.
              </p>
            </div>

            <label className="flex items-start gap-2.5 text-[11.5px] text-slate-300 cursor-pointer pt-1">
              <input
                type="checkbox"
                checked={acceptEdu}
                onChange={(e) => setAcceptEdu(e.target.checked)}
                className="mt-0.5 rounded accent-blue-600"
              />
              <span>
                Подтверждаю, что приложение работает в <strong>учебном режиме</strong> на виртуальных
                баллах без реальных ставок, пополнений и вывода средств.
              </span>
            </label>

            <label className="flex items-start gap-2.5 text-[11.5px] text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={consent152}
                onChange={(e) => setConsent152(e.target.checked)}
                className="mt-0.5 rounded accent-blue-600"
              />
              <span>
                Согласен на обработку данных (152-ФЗ): логин, контакт, история прогнозов и переписка.
                Данные можно выгрузить или удалить в личном кабинете.
              </span>
            </label>

            {error && (
              <div className="p-2.5 rounded-xl bg-rose-950/70 border border-rose-700/60 text-xs text-rose-200">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={loading || !consent152 || !acceptEdu}
              className="w-full flex items-center justify-center gap-2 py-3 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:bg-slate-700 disabled:text-slate-400 text-sm font-bold text-white transition cursor-pointer mt-2 shadow-lg shadow-blue-900/40"
            >
              <ShieldCheck className="w-4 h-4" />
              {loading ? 'Создаём аккаунт…' : 'Начать работу в «Опции»'}
              <ArrowRight className="w-4 h-4" />
            </button>
          </form>
        ) : (
          <form onSubmit={handleLogin} className="space-y-3">
            <div>
              <label className="block text-[11px] font-semibold text-slate-400 mb-1">Логин</label>
              <input
                type="text"
                value={loginName}
                onChange={(e) => setLoginName(e.target.value)}
                autoComplete="username"
                className={inputClass}
                required
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-400 mb-1">Пароль</label>
              <input
                type="password"
                value={loginPassword}
                onChange={(e) => setLoginPassword(e.target.value)}
                autoComplete="current-password"
                className={inputClass}
                required
              />
            </div>

            {error && (
              <div className="p-2.5 rounded-xl bg-rose-950/70 border border-rose-700/60 text-xs text-rose-200">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full flex items-center justify-center gap-2 py-3 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:bg-slate-700 disabled:text-slate-400 text-sm font-bold text-white transition cursor-pointer mt-2 shadow-lg shadow-blue-900/40"
            >
              <KeyRound className="w-4 h-4" />
              {loading ? 'Вход…' : 'Войти'}
              <ArrowRight className="w-4 h-4" />
            </button>

            <p className="text-[11px] text-slate-500 leading-relaxed">
              Нет аккаунта? Возьмите инвайт у руководителя и зарегистрируйтесь на вкладке
              «По инвайту». Ваш прогресс и баланс сохраняются за логином, а не за устройством.
            </p>
          </form>
        )}
      </div>
    </div>
  );
};
