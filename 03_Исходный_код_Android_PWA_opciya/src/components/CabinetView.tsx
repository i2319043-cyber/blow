import React, { useState } from 'react';
import { hapticsEnabled, setHapticsEnabled } from '../utils/haptics';
import {
  notificationsEnabled,
  notificationsSupported,
  setNotificationsEnabled,
} from '../utils/notifications';
import { useWebPush } from '../pwa/useWebPush';
import {
  disableNativePush,
  enableNativePush,
  isNativePushAvailable,
  nativePushEnabledLocally,
} from '../utils/nativePush';
import {
  User,
  RotateCcw,
  ShieldCheck,
  Radio,
  FlaskConical,
  Smartphone,
  Server,
  AlertTriangle,
  Lock,
  Unlock,
  CheckCircle2,
  Ban,
  Volume2,
  Activity,
  Bell,
  Download,
  Sliders,
  Sun,
  Moon,
  GraduationCap,
  BellRing,
} from 'lucide-react';
import { api } from '../api';
import { FeedMode, SystemStatus, UserAccount, UserSession } from '../types';
import { AppMode, MenuLayout } from './MenuDrawer';

interface CabinetViewProps {
  user: UserAccount | null;
  balance: number;
  lockedStake: number;
  ledgerCount: number;
  sessions: UserSession[];
  system: SystemStatus | null;
  appMode: AppMode;
  onChangeAppMode: (mode: AppMode) => void;
  menuLayout: MenuLayout;
  onChangeMenuLayout: (layout: MenuLayout) => void;
  soundEnabled: boolean;
  onToggleSound: () => void;
  requireConfirm: boolean;
  onToggleRequireConfirm: () => void;
  showWatchlist: boolean;
  onToggleWatchlist: () => void;
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  hasPin: boolean;
  onSetupPin: () => void;
  onLockNow: () => void;
  onClearPin: () => void;
  onOpenEducation: () => void;
  dailyRiskLimit: number | null;
  onChangeDailyRiskLimit: (val: number | null) => void;
  onRevokeOtherSessions: () => Promise<void>;
  canInstallPwa: boolean;
  onInstallPwa: () => void;
  onResetBalance: () => Promise<void>;
  onChangeSystemMode: (opts: {
    feedMode?: FeedMode;
    forceStale?: boolean;
    forceClosed?: boolean;
  }) => Promise<void>;
  onUserUpdated: (user: UserAccount) => void;
  onNotify: (msg: string, tone?: 'info' | 'ok' | 'err') => void;
}

export const CabinetView: React.FC<CabinetViewProps> = ({
  user,
  balance,
  lockedStake,
  ledgerCount,
  sessions,
  system,
  appMode,
  onChangeAppMode,
  menuLayout,
  onChangeMenuLayout,
  soundEnabled,
  onToggleSound,
  requireConfirm,
  onToggleRequireConfirm,
  showWatchlist,
  onToggleWatchlist,
  theme,
  onToggleTheme,
  hasPin,
  onSetupPin,
  onLockNow,
  onClearPin,
  onOpenEducation,
  dailyRiskLimit,
  onChangeDailyRiskLimit,
  onRevokeOtherSessions,
  canInstallPwa,
  onInstallPwa,
  onResetBalance,
  onChangeSystemMode,
  onUserUpdated,
  onNotify,
}) => {
  // Данные и аккаунт (152-ФЗ): выгрузка и удаление
  const [exporting, setExporting] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deletePassword, setDeletePassword] = useState('');
  const [deleteWord, setDeleteWord] = useState('');
  const [deleting, setDeleting] = useState(false);

  // Web Push (v3.19): подписка на уведомления при закрытом приложении.
  const push = useWebPush();
  // FCM в APK (v3.22): отдельный канал, потому что Push API в WebView нет.
  const nativePushAvailable = isNativePushAvailable();
  const [nativePushOn, setNativePushOn] = useState(() => nativePushEnabledLocally());
  const [nativePushBusy, setNativePushBusy] = useState(false);
  const [pushBusyLocal, setPushBusyLocal] = useState(false);

  const handleNativePushToggle = async () => {
    setNativePushBusy(true);
    try {
      if (nativePushOn) {
        await disableNativePush();
        setNativePushOn(false);
        onNotify('Push в приложении выключен', 'info');
      } else {
        const result = await enableNativePush();
        if (result.ok) {
          setNativePushOn(true);
          onNotify('Push в приложении включён', 'ok');
        } else {
          onNotify(result.error || 'Не удалось включить push', 'err');
        }
      }
    } finally {
      setNativePushBusy(false);
    }
  };

  const handlePushTest = async () => {
    setPushBusyLocal(true);
    try {
      const result = await push.sendTest();
      onNotify(result, result.startsWith('Отправлено') ? 'ok' : 'err');
    } finally {
      setPushBusyLocal(false);
    }
  };

  const handleExport = async () => {
    setExporting(true);
    try {
      await api.exportAccountData();
      onNotify('Файл с вашими данными скачан', 'ok');
    } catch (err) {
      onNotify((err as Error).message, 'err');
    } finally {
      setExporting(false);
    }
  };

  const handleDelete = async () => {
    setDeleting(true);
    try {
      await api.deleteAccount({ password: deletePassword, confirm: deleteWord.trim() });
      onNotify('Аккаунт удалён. Персональные данные обезличены.', 'ok');
      setDeleteOpen(false);
      // Выходим из приложения: текущая сессия больше не действительна
      setTimeout(() => window.location.reload(), 1200);
    } catch (err) {
      onNotify((err as Error).message, 'err');
    } finally {
      setDeleting(false);
    }
  };

  const [confirmReset, setConfirmReset] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [mgrOverview, setMgrOverview] = useState<Record<string, unknown> | null>(null);
  const [mgrLoading, setMgrLoading] = useState(false);
  const [vibro, setVibro] = useState(() => hapticsEnabled());
  const [notifyOn, setNotifyOn] = useState(() => notificationsEnabled());

  const handleConfirmReset = async () => {
    setResetting(true);
    try {
      await onResetBalance();
      setConfirmReset(false);
    } finally {
      setResetting(false);
    }
  };

  const handleLoadManagerOverview = async () => {
    if (!user) return;
    setMgrLoading(true);
    try {
      const data = await api.managerOverview(user.id);
      setMgrOverview(data);
    } catch (err) {
      onNotify((err as Error).message, 'err');
    } finally {
      setMgrLoading(false);
    }
  };

  const handleToggleBlockTest = async () => {
    if (!user) return;
    const nextStatus = user.status === 'ACTIVE' ? 'BLOCKED' : 'ACTIVE';
    const reason =
      nextStatus === 'BLOCKED'
        ? 'Тестовая проверка блокировки через Manager API (Этап 2)'
        : 'Снятие тестовой блокировки руководителем';
    try {
      const res = await api.managerToggleBlock(user.id, nextStatus, reason);
      onUserUpdated(res.user);
      onNotify(
        nextStatus === 'BLOCKED'
          ? 'Аккаунт временно заблокирован (тест Manager API)'
          : 'Аккаунт разблокирован руководителем',
        nextStatus === 'BLOCKED' ? 'err' : 'ok',
      );
    } catch (err) {
      onNotify((err as Error).message, 'err');
    }
  };

  return (
    <div className="p-3 space-y-3 pb-6">
      {/* Mode & Menu Switcher Card */}
      <section className="card-elevated bg-[#131C31] border border-slate-800 rounded-2xl p-3.5 space-y-2.5">
        <div className="flex items-center justify-between">
          <span className="text-xs font-bold text-white">Режим работы</span>
          <span
            className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
              appMode === 'REAL_STUB'
                ? 'bg-slate-700 text-slate-300'
                : 'bg-blue-600/20 text-blue-300 border border-blue-500/40'
            }`}
          >
            {appMode === 'REAL_STUB' ? 'Реальный (заглушка)' : 'Учебный'}
          </span>
        </div>

        <div className="grid grid-cols-2 gap-1 bg-[#0B1120] p-1 rounded-xl border border-slate-800">
          <button
            type="button"
            onClick={() => onChangeAppMode('EDUCATIONAL')}
            className={`py-2 rounded-lg text-[11.5px] font-bold transition cursor-pointer ${
              appMode === 'EDUCATIONAL'
                ? 'btn-3d btn-primary-3d'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            Учебный режим
          </button>
          <button
            type="button"
            onClick={() => onChangeAppMode('REAL_STUB')}
            className={`py-2 rounded-lg text-[11.5px] font-bold transition cursor-pointer ${
              appMode === 'REAL_STUB'
                ? 'bg-slate-700 text-slate-100 border border-slate-500'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            Реальный режим
          </button>
        </div>

        <p className="text-[11px] text-slate-400">
          {appMode === 'REAL_STUB'
            ? 'Реальный режим установлен как заглушка — ничего не делает.'
            : 'Активен учебный режим на виртуальных баллах.'}
        </p>

        <div className="pt-2.5 border-t border-slate-800 space-y-1.5">
          <div className="text-[10px] uppercase tracking-wider font-bold text-slate-400">
            Переключатель меню (навигация)
          </div>
          <div className="grid grid-cols-2 gap-1 bg-[#0B1120] p-1 rounded-xl border border-slate-800">
            <button
              type="button"
              onClick={() => onChangeMenuLayout('bottom')}
              className={`py-1.5 rounded-lg text-[11px] font-bold transition cursor-pointer ${
                menuLayout === 'bottom'
                  ? 'btn-3d btn-primary-3d'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Нижнее меню
            </button>
            <button
              type="button"
              onClick={() => onChangeMenuLayout('drawer')}
              className={`py-1.5 rounded-lg text-[11px] font-bold transition cursor-pointer ${
                menuLayout === 'drawer'
                  ? 'btn-3d btn-primary-3d'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Только боковое (☰)
            </button>
          </div>
        </div>
      </section>

      {/* Android UX & Educational Risk Guardrails */}
      <section className="card-elevated bg-[#131C31] border border-slate-800 rounded-2xl p-3.5 space-y-2.5">
        <div className="flex items-center justify-between">
          <span className="flex items-center gap-1.5 text-xs font-bold text-white">
            <Sliders className="w-4 h-4 text-blue-400" />
            Настройки тренажёра и риск-контроль
          </span>
        </div>

        <div className="space-y-1.5">
          <button
            type="button"
            onClick={() => {
              const next = !vibro;
              setVibro(next);
              setHapticsEnabled(next);
            }}
            className="w-full flex items-center justify-between bg-[#0B1120] border border-slate-800 rounded-xl px-3 py-2 text-xs cursor-pointer"
          >
            <span className="flex items-center gap-2 text-slate-200 font-semibold">
              <Activity className="w-3.5 h-3.5 text-sky-400" />
              Виброотклик
            </span>
            <span
              className={`text-[11px] font-bold ${vibro ? 'text-emerald-400' : 'text-slate-500'}`}
            >
              {vibro ? 'ВКЛ' : 'ВЫКЛ'}
            </span>
          </button>

          <button
            type="button"
            disabled={!notificationsSupported()}
            onClick={async () => {
              const next = await setNotificationsEnabled(!notifyOn);
              setNotifyOn(next);
            }}
            className={`w-full flex items-center justify-between bg-[#0B1120] border border-slate-800 rounded-xl px-3 py-2 text-xs ${
              notificationsSupported() ? 'cursor-pointer' : 'opacity-50 cursor-not-allowed'
            }`}
          >
            <span className="flex items-center gap-2 text-slate-200 font-semibold">
              <Bell className="w-3.5 h-3.5 text-amber-300" />
              Уведомления о расчётах
            </span>
            <span className={`text-[11px] font-bold ${notifyOn ? 'text-emerald-400' : 'text-slate-500'}`}>
              {notificationsSupported() ? (notifyOn ? 'ВКЛ' : 'ВЫКЛ') : 'НЕДОСТУПНО'}
            </span>
          </button>

          <button
            type="button"
            onClick={onToggleSound}
            className="w-full flex items-center justify-between bg-[#0B1120] border border-slate-800 rounded-xl px-3 py-2 text-xs cursor-pointer"
          >
            <span className="flex items-center gap-2 text-slate-200 font-semibold">
              <Volume2 className="w-3.5 h-3.5 text-emerald-400" />
              Звуки исходов и чата
            </span>
            <span className={`text-[11px] font-bold ${soundEnabled ? 'text-emerald-400' : 'text-slate-500'}`}>
              {soundEnabled ? 'ВКЛ' : 'ВЫКЛ'}
            </span>
          </button>

          <button
            type="button"
            onClick={onToggleRequireConfirm}
            className="w-full flex items-center justify-between bg-[#0B1120] border border-slate-800 rounded-xl px-3 py-2 text-xs cursor-pointer"
          >
            <span className="text-slate-200 font-semibold">Окно подтверждения прогноза</span>
            <span className={`text-[11px] font-bold ${requireConfirm ? 'text-blue-300' : 'text-slate-500'}`}>
              {requireConfirm ? 'ВКЛ (защита)' : 'Быстрый 1-тап'}
            </span>
          </button>

          <button
            type="button"
            onClick={onToggleWatchlist}
            className="w-full flex items-center justify-between bg-[#0B1120] border border-slate-800 rounded-xl px-3 py-2 text-xs cursor-pointer"
          >
            <span className="text-slate-200 font-semibold">Быстрая лента избранных пар</span>
            <span className={`text-[11px] font-bold ${showWatchlist ? 'text-amber-300' : 'text-slate-500'}`}>
              {showWatchlist ? 'Показана' : 'Скрыта'}
            </span>
          </button>

          <button
            type="button"
            onClick={onToggleTheme}
            className="w-full flex items-center justify-between bg-[#0B1120] border border-slate-800 rounded-xl px-3 py-2 text-xs cursor-pointer"
          >
            <span className="flex items-center gap-2 text-slate-200 font-semibold">
              {theme === 'light' ? (
                <Sun className="w-3.5 h-3.5 text-amber-400" />
              ) : (
                <Moon className="w-3.5 h-3.5 text-indigo-400" />
              )}
              Тема оформления
            </span>
            <span className="text-[11px] font-bold text-blue-300">
              {theme === 'light' ? 'Светлая (день)' : 'Тёмная (AMOLED)'}
            </span>
          </button>

          <div className="bg-[#0B1120] border border-slate-800 rounded-xl px-3 py-2 space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="flex items-center gap-2 text-slate-200 font-semibold">
                <Lock className="w-3.5 h-3.5 text-sky-400" />
                PIN-код (4 цифры)
              </span>
              <span className={`text-[11px] font-bold ${hasPin ? 'text-emerald-400' : 'text-slate-500'}`}>
                {hasPin ? 'Активен' : 'Не задан'}
              </span>
            </div>
            <div className="flex gap-1.5">
              {!hasPin ? (
                <button
                  type="button"
                  onClick={onSetupPin}
                  className="flex-1 py-1.5 rounded-lg bg-blue-600/20 border border-blue-500/40 text-[11px] font-bold text-blue-200 cursor-pointer"
                >
                  Задать PIN-код
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={onLockNow}
                    className="flex-1 py-1.5 rounded-lg bg-sky-600/20 border border-sky-500/40 text-[11px] font-bold text-sky-200 cursor-pointer"
                  >
                    Заблокировать сейчас
                  </button>
                  <button
                    type="button"
                    onClick={onClearPin}
                    className="px-3 py-1.5 rounded-lg bg-rose-600/15 border border-rose-500/35 text-[11px] font-bold text-rose-300 cursor-pointer"
                  >
                    Снять PIN
                  </button>
                </>
              )}
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={onOpenEducation}
          className="w-full flex items-center justify-center gap-1.5 py-2 rounded-xl bg-indigo-600/20 hover:bg-indigo-600/30 border border-indigo-500/40 text-xs font-bold text-indigo-200 cursor-pointer"
        >
          <GraduationCap className="w-4 h-4" />
          Открыть обучение и калькулятор EV
        </button>

        <div className="pt-2 border-t border-slate-800 space-y-1.5">
          <div className="text-[10.5px] font-semibold text-slate-400">
            Учебный дневной стоп-лимит (предупреждение о паузе):
          </div>
          <div className="grid grid-cols-4 gap-1.5">
            {[
              { val: null, label: 'Выкл' },
              { val: 1000, label: '−1 000' },
              { val: 2000, label: '−2 000' },
              { val: 5000, label: '−5 000' },
            ].map((opt) => (
              <button
                key={String(opt.val)}
                type="button"
                onClick={() => onChangeDailyRiskLimit(opt.val)}
                className={`py-1.5 rounded-lg text-[11px] font-bold border transition cursor-pointer tabular-nums ${
                  dailyRiskLimit === opt.val
                    ? 'bg-amber-500/20 border-amber-500 text-amber-200'
                    : 'bg-[#0B1120] border-slate-800 text-slate-400'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <button
          type="button"
          onClick={onInstallPwa}
          className="w-full flex items-center justify-center gap-1.5 py-2 rounded-xl bg-blue-600/20 hover:bg-blue-600/30 border border-blue-500/40 text-xs font-bold text-blue-200 cursor-pointer"
        >
          <Download className="w-3.5 h-3.5" />
          {canInstallPwa ? 'Установить «Опцию» на Android (PWA)' : 'Как установить на Android (Chrome / APK)'}
        </button>
        <div className="text-[10px] text-slate-500 text-center">
          Готов к сборке нативного Android APK: <code className="text-slate-400">capacitor.config.ts</code> (см. <code className="text-slate-400">ANDROID_APK.md</code>)
        </div>
      </section>

      {/* Profile Card */}
      <section className="card-elevated bg-[#131C31] border border-slate-800 rounded-2xl p-3.5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-11 h-11 rounded-2xl bg-blue-600/25 border border-blue-500/40 flex items-center justify-center shrink-0">
              <User className="w-5 h-5 text-blue-300" />
            </div>
            <div className="min-w-0">
              <div className="text-sm font-bold text-white truncate">
                {user?.displayName || 'Учебный профиль'}
              </div>
              <div className="text-[11px] text-slate-400 truncate">{user?.contact}</div>
              <div className="text-[10px] font-mono text-slate-500">ID: {user?.id}</div>
            </div>
          </div>

          <span
            className={`px-2.5 py-1 rounded-full text-[10.5px] font-bold shrink-0 ${
              user?.status === 'BLOCKED'
                ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
                : 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
            }`}
          >
            {user?.status === 'BLOCKED' ? 'Заблокирован' : 'Активен'}
          </span>
        </div>

        {/* Virtual Balance Box — витрина кабинета (v3.28) */}
        <div className="relative overflow-hidden accent-edge glass-card rounded-2xl p-3.5 space-y-2">
          {/* Мягкое свечение за цифрой: читается как «кошелёк», а не как строка */}
          <div className="pointer-events-none absolute -right-10 -top-12 h-36 w-36 rounded-full bg-blue-500/20 blur-2xl" />
          <div className="pointer-events-none absolute -left-8 -bottom-14 h-32 w-32 rounded-full bg-emerald-500/10 blur-2xl" />
          <div className="relative flex items-center justify-between">
            <span className="text-[11px] text-slate-400">Виртуальный баланс</span>
            <span className="text-[10px] text-blue-300 font-semibold">
              Учебные баллы · не деньги
            </span>
          </div>
          <div className="relative text-[28px] leading-none font-black tabular-nums bg-gradient-to-br from-white via-sky-100 to-emerald-200 bg-clip-text text-transparent">
            {balance.toLocaleString('ru-RU', { maximumFractionDigits: 2 })}
            <span className="text-[15px] font-bold text-slate-400"> б.</span>
          </div>
          <div className="relative flex items-center justify-between text-[11px] text-slate-400 tabular-nums pt-1.5 border-t border-slate-700/50">
            <span>В активных прогнозах: {lockedStake.toLocaleString('ru-RU')} б.</span>
            <span className="px-1.5 py-0.5 rounded-md bg-slate-800/60 border border-slate-700/50">
              ledger: {ledgerCount}
            </span>
          </div>
        </div>

        <button
          type="button"
          onClick={() => setConfirmReset(true)}
          className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl bg-[#1B2640] hover:bg-slate-700 border border-slate-700 text-xs font-bold text-white transition cursor-pointer"
        >
          <RotateCcw className="w-3.5 h-3.5 text-blue-400" />
          Сбросить баланс до 10 000 б. (история сохраняется)
        </button>
      </section>

      {/* Legal Scope Transparency Card (No MIR/SBP/Withdrawals) */}
      <section className="card-elevated bg-[#131C31] border border-slate-800 rounded-2xl p-3.5 space-y-1.5">
        <div className="flex items-center gap-2 text-xs font-bold text-slate-200">
          <Ban className="w-4 h-4 text-amber-400 shrink-0" />
          Финансовые операции исключены (учебный режим)
        </div>
        <p className="text-[11px] text-slate-400 leading-relaxed">
          В приложении «Опция» отсутствуют пополнение через МИР/СБП, вывод средств и реальные
          ставки (ст. 5 закона 244-ФЗ, ст. 171.2 УК РФ). Виртуальные баллы используются только для
          обучения прогнозированию и анализа графиков.
        </p>
      </section>

      {/* Free Market Data & QA State Simulator */}
      <section className="card-elevated bg-[#131C31] border border-slate-800 rounded-2xl p-3.5 space-y-2.5">
        <div className="flex items-center justify-between">
          <span className="text-xs font-bold text-white">Источники котировок (бесплатные)</span>
          <span className="text-[10px] font-semibold text-emerald-400">0 ₽ / мес</span>
        </div>
        <p className="text-[11px] text-slate-400 leading-snug">
          {system?.freeSourcesSummary || 'Kraken Public WS v2 · ECB Frankfurter · GoldAPI'}
        </p>

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => onChangeSystemMode({ feedMode: 'LIVE_FREE' })}
            className={`flex items-center justify-center gap-1.5 py-2 px-2 rounded-xl text-[11px] font-bold border transition cursor-pointer ${
              system?.feedMode === 'LIVE_FREE'
                ? 'bg-emerald-600/20 border-emerald-500 text-emerald-300'
                : 'bg-[#0B1120] border-slate-800 text-slate-400'
            }`}
          >
            <Radio className="w-3.5 h-3.5" />
            Бесплатный Live
          </button>

          <button
            type="button"
            onClick={() => onChangeSystemMode({ feedMode: 'DEMO_SIM' })}
            className={`flex items-center justify-center gap-1.5 py-2 px-2 rounded-xl text-[11px] font-bold border transition cursor-pointer ${
              system?.feedMode === 'DEMO_SIM'
                ? 'bg-amber-500/20 border-amber-500 text-amber-300'
                : 'bg-[#0B1120] border-slate-800 text-slate-400'
            }`}
          >
            <FlaskConical className="w-3.5 h-3.5" />
            Тест (1 тик/с)
          </button>
        </div>

        {/* QA State Toggles (TZ Sec. 6.3 / QA-08) */}
        <div className="pt-2 border-t border-slate-800 space-y-1.5">
          <div className="text-[10.5px] font-semibold text-slate-400 flex items-center gap-1">
            <AlertTriangle className="w-3 h-3 text-amber-400" />
            QA-проверка блокировок интерфейса (п. 6.3 ТЗ):
          </div>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => onChangeSystemMode({ forceStale: !system?.forceStale })}
              className={`py-1.5 px-2 rounded-xl text-[11px] font-semibold border transition cursor-pointer ${
                system?.forceStale
                  ? 'bg-amber-600/25 border-amber-500 text-amber-200'
                  : 'bg-[#0B1120] border-slate-800 text-slate-400'
              }`}
            >
              {system?.forceStale ? '✓ Задержка >2с (ВКЛ)' : 'Симулировать задержку'}
            </button>
            <button
              type="button"
              onClick={() => onChangeSystemMode({ forceClosed: !system?.forceClosed })}
              className={`py-1.5 px-2 rounded-xl text-[11px] font-semibold border transition cursor-pointer ${
                system?.forceClosed
                  ? 'bg-rose-600/25 border-rose-500 text-rose-200'
                  : 'bg-[#0B1120] border-slate-800 text-slate-400'
              }`}
            >
              {system?.forceClosed ? '✓ Рынок закрыт (ВКЛ)' : 'Симулировать закрытие'}
            </button>
          </div>
        </div>
      </section>

      {/* Dev-only: проверка контракта Manager API (в прод-сборке не показываем) */}
      {import.meta.env.DEV && (
      <section className="bg-[#131C31] border border-indigo-900/60 rounded-2xl p-3.5 space-y-2.5">
        <div className="flex items-center justify-between">
          <span className="flex items-center gap-1.5 text-xs font-bold text-indigo-300">
            <Server className="w-4 h-4" />
            Готовность к Приложению №2 (Manager API)
          </span>
          <span className="text-[10px] px-1.5 py-0.5 rounded bg-indigo-500/20 text-indigo-300 font-semibold">
            Этап 2 Ready
          </span>
        </div>
        <p className="text-[11px] text-slate-400 leading-snug">
          Сервер уже реализует защищённые маршруты <code>/api/v1/manager/*</code> для вашего
          управляющего приложения: карточка аккаунта, сверка неизменяемого баланса, чат и
          блокировки. Эндпоинты подмены котировок и исходов отсутствуют.
        </p>

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={handleLoadManagerOverview}
            disabled={mgrLoading}
            className="py-2 px-2.5 rounded-xl bg-indigo-600/25 hover:bg-indigo-600/35 border border-indigo-500/50 text-[11px] font-bold text-indigo-200 cursor-pointer"
          >
            {mgrLoading ? 'Запрос…' : 'Сверка Manager API'}
          </button>

          <button
            type="button"
            onClick={handleToggleBlockTest}
            className="flex items-center justify-center gap-1 py-2 px-2.5 rounded-xl bg-[#0B1120] hover:bg-[#1B2640] border border-slate-700 text-[11px] font-bold text-slate-200 cursor-pointer"
          >
            {user?.status === 'BLOCKED' ? (
              <>
                <Unlock className="w-3.5 h-3.5 text-emerald-400" /> Разблокировать
              </>
            ) : (
              <>
                <Lock className="w-3.5 h-3.5 text-rose-400" /> Тест блокировки
              </>
            )}
          </button>
        </div>

        {mgrOverview && (
          <div className="bg-[#0B1120] border border-slate-800 rounded-xl p-2.5 space-y-1">
            <div className="flex items-center gap-1.5 text-[10.5px] font-bold text-emerald-400">
              <CheckCircle2 className="w-3.5 h-3.5" />
              Сверка ledger == balance: {String(mgrOverview.ledgerIntegrityOk)} (
              {String(mgrOverview.ledgerReconciliationSum)} б.)
            </div>
            <pre className="text-[9.5px] font-mono text-slate-400 overflow-x-auto max-h-36">
              {JSON.stringify(mgrOverview, null, 2)}
            </pre>
          </div>
        )}
      </section>
      )}

      {/* Active Sessions & Security */}
      <section className="card-elevated bg-[#131C31] border border-slate-800 rounded-2xl p-3.5 space-y-2">
        <div className="flex items-center gap-1.5 text-xs font-bold text-slate-200">
          <ShieldCheck className="w-4 h-4 text-emerald-400" />
          Безопасность и активные сессии
        </div>
        {sessions.map((s) => (
          <div
            key={s.id}
            className="flex items-center justify-between bg-[#0B1120] border border-slate-800 rounded-xl px-3 py-2 text-[11px]"
          >
            <div className="flex items-center gap-2">
              <Smartphone className="w-4 h-4 text-blue-400" />
              <div>
                <div className="font-semibold text-slate-200">{s.deviceName}</div>
                <div className="text-[10px] text-slate-500">
                  Вход: {new Date(s.createdAt).toLocaleString('ru-RU')}
                </div>
              </div>
            </div>
            {s.current && (
              <span className="text-[10px] font-bold text-emerald-400">Текущая</span>
            )}
          </div>
        ))}
        <button
          type="button"
          onClick={() => void onRevokeOtherSessions()}
          className="w-full py-2 rounded-xl bg-[#0B1120] hover:bg-[#1B2640] border border-slate-700 text-[11px] font-bold text-slate-300 cursor-pointer"
        >
          Завершить все остальные сессии
        </button>
        <p className="text-[10.5px] text-slate-500">
          Вы уведомлены, что руководитель проекта видит ваш профиль, баланс баллов, историю
          прогнозов и переписку в чате.
        </p>
      </section>

      {/* Уведомления на телефон (Web Push, v3.19) */}
      <section className="card-elevated bg-[#131C31] border border-slate-800 rounded-2xl p-3.5 space-y-2">
        <div className="flex items-center gap-1.5 text-xs font-bold text-slate-200">
          <BellRing className="w-4 h-4 text-indigo-400" />
          Уведомления на телефон
        </div>

        {nativePushAvailable ? (
          <>
            <p className="text-[10.5px] text-slate-500 leading-relaxed">
              В приложении уведомления идут через Firebase (FCM). Разрешение выдаётся один раз,
              отключить можно здесь же.
            </p>
            <button
              type="button"
              onClick={() => void handleNativePushToggle()}
              disabled={nativePushBusy}
              className="w-full flex items-center justify-between bg-[#0B1120] border border-slate-800 rounded-xl px-3 py-2 text-xs cursor-pointer disabled:opacity-60"
            >
              <span className="flex items-center gap-2 text-slate-200 font-semibold">
                <Bell className="w-3.5 h-3.5 text-amber-300" />
                Push в приложении (FCM)
              </span>
              <span
                className={`text-[11px] font-bold ${nativePushOn ? 'text-emerald-400' : 'text-slate-500'}`}
              >
                {nativePushBusy ? '…' : nativePushOn ? 'ВКЛ' : 'ВЫКЛ'}
              </span>
            </button>
            {nativePushOn && (
              <button
                type="button"
                onClick={() => void handlePushTest()}
                disabled={pushBusyLocal || push.busy}
                className="w-full py-2 rounded-xl bg-[#0B1120] hover:bg-[#1B2640] border border-slate-700 text-[11px] font-bold text-slate-300 cursor-pointer disabled:opacity-60"
              >
                {pushBusyLocal ? 'Отправляем…' : 'Проверить уведомление'}
              </button>
            )}
          </>
        ) : !push.supported ? (
          <p className="text-[10.5px] text-slate-500 leading-relaxed">
            Этот браузер не поддерживает push. В Chrome на Android уведомления работают — откройте
            приложение в нём и добавьте на главный экран.
          </p>
        ) : !push.serverEnabled ? (
          <p className="text-[10.5px] text-amber-300/80 leading-relaxed">
            Канал не настроен на сервере: администратору нужно задать VAPID-ключи
            (<span className="font-mono">npm run push:vapid</span>).
          </p>
        ) : (
          <>
            <p className="text-[10.5px] text-slate-500 leading-relaxed">
              Приходят ответы руководителя в чате и события аккаунта, даже если приложение
              закрыто. Разрешение выдаётся один раз, отключить можно здесь же.
            </p>
            <button
              type="button"
              onClick={() => void (push.enabled ? push.disable() : push.enable())}
              disabled={push.busy}
              className="w-full flex items-center justify-between bg-[#0B1120] border border-slate-800 rounded-xl px-3 py-2 text-xs cursor-pointer disabled:opacity-60"
            >
              <span className="flex items-center gap-2 text-slate-200 font-semibold">
                <Bell className="w-3.5 h-3.5 text-amber-300" />
                Push на это устройство
              </span>
              <span className={`text-[11px] font-bold ${push.enabled ? 'text-emerald-400' : 'text-slate-500'}`}>
                {push.busy ? '…' : push.enabled ? 'ВКЛ' : 'ВЫКЛ'}
              </span>
            </button>
            {push.enabled && (
              <button
                type="button"
                onClick={() => void handlePushTest()}
                disabled={pushBusyLocal || push.busy}
                className="w-full py-2 rounded-xl bg-[#0B1120] hover:bg-[#1B2640] border border-slate-700 text-[11px] font-bold text-slate-300 cursor-pointer disabled:opacity-60"
              >
                {pushBusyLocal ? 'Отправляем…' : 'Проверить уведомление'}
              </button>
            )}
            <p className="text-[10px] text-slate-500">
              Устройств подключено: {push.devices.length}
              {push.ephemeral && ' · ключи временные (стенд), после рестарта сервера включите заново'}
            </p>
          </>
        )}

        {push.error && <p className="text-[10.5px] text-rose-300">{push.error}</p>}
      </section>

      {/* Данные и аккаунт (152-ФЗ) */}
      <section className="card-elevated bg-[#131C31] border border-slate-800 rounded-2xl p-3.5 space-y-2">
        <div className="flex items-center gap-1.5 text-xs font-bold text-slate-200">
          <User className="w-4 h-4 text-blue-400" />
          Данные и аккаунт
        </div>
        <div className="text-[11px] text-slate-400">
          Логин: <span className="font-mono text-slate-200">{user?.login || '—'}</span>
          {!user?.login && ' · учётная запись без пароля (демо)'}
        </div>
        <p className="text-[10.5px] text-slate-500 leading-relaxed">
          Мы храним логин, контакт (если указан), историю прогнозов, ledger операций и переписку в
          чате. Эти данные нужны для расчёта баллов и сверки руководителем. Вы можете скачать их
          или удалить аккаунт — персональные данные обезличиваются, история прогнозов остаётся
          обезличенной (append-only ledger не переписывается).
        </p>
        <button
          type="button"
          onClick={() => void handleExport()}
          disabled={exporting}
          className="w-full flex items-center justify-center gap-1.5 py-2 rounded-xl bg-[#0B1120] hover:bg-[#1B2640] border border-slate-700 text-[11px] font-bold text-slate-300 cursor-pointer disabled:opacity-60"
        >
          <Download className="w-3.5 h-3.5" />
          {exporting ? 'Готовим файл…' : 'Скачать мои данные (JSON)'}
        </button>
        {user?.login ? (
          <button
            type="button"
            onClick={() => setDeleteOpen(true)}
            className="w-full flex items-center justify-center gap-1.5 py-2 rounded-xl bg-rose-950/40 hover:bg-rose-900/50 border border-rose-800/60 text-[11px] font-bold text-rose-300 cursor-pointer"
          >
            <Ban className="w-3.5 h-3.5" />
            Удалить аккаунт
          </button>
        ) : (
          <p className="text-[10.5px] text-slate-500">
            Удаление доступно для учётных записей с паролем.
          </p>
        )}
      </section>

      {/* Подтверждение удаления аккаунта */}
      {deleteOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
          onClick={() => setDeleteOpen(false)}
        >
          <div
            className="w-full max-w-[360px] bg-[#0F172A] border border-rose-800/60 rounded-2xl p-4 space-y-3"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-sm font-bold text-white">Удалить аккаунт?</h3>
            <p className="text-xs text-slate-300 leading-relaxed">
              Вход будет закрыт, имя и контакт обезличены, все сессии отозваны. История прогнозов
              останется в обезличенном виде — её нельзя удалить, потому что ledger только
              дополняется. Действие необратимо.
            </p>
            <input
              type="password"
              value={deletePassword}
              onChange={(e) => setDeletePassword(e.target.value)}
              placeholder="Пароль"
              autoComplete="current-password"
              className="w-full px-3 py-2 rounded-xl bg-[#131C31] border border-slate-700 text-sm text-white focus:outline-none focus:border-rose-500"
            />
            <input
              type="text"
              value={deleteWord}
              onChange={(e) => setDeleteWord(e.target.value.toUpperCase())}
              placeholder="Введите УДАЛИТЬ"
              className="w-full px-3 py-2 rounded-xl bg-[#131C31] border border-slate-700 text-sm text-white focus:outline-none focus:border-rose-500"
            />
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setDeleteOpen(false)}
                className="flex-1 py-2 rounded-xl bg-[#131C31] border border-slate-700 text-xs font-bold text-slate-300 cursor-pointer"
              >
                Отмена
              </button>
              <button
                type="button"
                onClick={() => void handleDelete()}
                disabled={deleting || deleteWord.trim() !== 'УДАЛИТЬ' || !deletePassword}
                className="flex-1 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 disabled:bg-slate-700 disabled:text-slate-400 text-xs font-bold text-white cursor-pointer"
              >
                {deleting ? 'Удаляем…' : 'Удалить навсегда'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Reset Balance Confirmation Modal */}
      {confirmReset && (
        <div
          className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
          onClick={() => setConfirmReset(false)}
        >
          <div
            className="w-full max-w-[360px] bg-[#0F172A] border border-slate-700 rounded-2xl p-4 space-y-3"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-sm font-bold text-white">Сбросить виртуальный баланс?</h3>
            <p className="text-xs text-slate-300 leading-relaxed">
              Баланс будет установлен на <strong>10 000 виртуальных баллов</strong>. Вся история
              предыдущих прогнозов сохранится, а операция <code>BALANCE_RESET</code> зафиксируется в
              журнале.
            </p>
            <div className="grid grid-cols-2 gap-2 pt-1">
              <button
                type="button"
                onClick={() => setConfirmReset(false)}
                className="py-2 rounded-xl bg-slate-800 text-xs font-bold text-slate-300 cursor-pointer"
              >
                Отмена
              </button>
              <button
                type="button"
                disabled={resetting}
                onClick={handleConfirmReset}
                className="py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-xs font-bold text-white cursor-pointer"
              >
                {resetting ? 'Сброс…' : 'Сбросить'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
