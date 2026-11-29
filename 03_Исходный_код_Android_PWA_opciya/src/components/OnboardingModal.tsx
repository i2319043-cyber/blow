import React, { useState } from 'react';
import { ShieldCheck, Info, ArrowRight } from 'lucide-react';
import { api, setStoredUserId } from '../api';
import { UserAccount } from '../types';

interface OnboardingModalProps {
  onComplete: (user: UserAccount, balance: number, lockedStake: number) => void;
}

export const OnboardingModal: React.FC<OnboardingModalProps> = ({ onComplete }) => {
  const [displayName, setDisplayName] = useState('Игорь');
  const [contact, setContact] = useState('igor@opciya.local');
  const [consent152, setConsent152] = useState(true);
  const [acceptEdu, setAcceptEdu] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await api.authSession({
        displayName,
        contact,
        consent152Fz: consent152,
        acceptEduMode: acceptEdu,
      });
      setStoredUserId(res.user.id);
      localStorage.setItem('opciya_onboarded', '1');
      onComplete(res.user, res.balance, res.lockedStake);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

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

        <form onSubmit={handleSubmit} className="space-y-3">
          <div>
            <label className="block text-[11px] font-semibold text-slate-400 mb-1">
              Имя в профиле
            </label>
            <input
              type="text"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="Ваше имя"
              className="w-full px-3 py-2.5 rounded-xl bg-[#131C31] border border-slate-700 text-sm text-white focus:outline-none focus:border-blue-500"
              required
            />
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-slate-400 mb-1">
              Email или телефон
            </label>
            <input
              type="text"
              value={contact}
              onChange={(e) => setContact(e.target.value)}
              placeholder="name@example.com или +7..."
              className="w-full px-3 py-2.5 rounded-xl bg-[#131C31] border border-slate-700 text-sm text-white focus:outline-none focus:border-blue-500"
              required
            />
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
              Согласен на обработку данных (152-ФЗ) и уведомлён, что руководитель проекта видит мой
              профиль, баланс баллов, историю прогнозов и переписку в чате.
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
            {loading ? 'Вход…' : 'Начать работу в «Опции»'}
            <ArrowRight className="w-4 h-4" />
          </button>
        </form>
      </div>
    </div>
  );
};
