import React from 'react';
import {
  CandlestickChart,
  Zap,
  History,
  MessageCircle,
  User,
  X,
  Volume2,
  VolumeX,
  ShieldCheck,
  Star,
  Download,
  GraduationCap,
  Sun,
  Moon,
  Lock,
} from 'lucide-react';
import { NavTab } from './BottomNav';

export type AppMode = 'EDUCATIONAL' | 'REAL_STUB';
export type MenuLayout = 'bottom' | 'drawer';

interface MenuDrawerProps {
  open: boolean;
  onClose: () => void;
  activeTab: NavTab;
  onChangeTab: (tab: NavTab) => void;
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
  onOpenPin: () => void;
  onOpenEducation: () => void;
  canInstallPwa: boolean;
  onInstallPwa: () => void;
  balance: number;
  activeForecastCount: number;
  pendingSignalCount: number;
  unreadChatCount: number;
}

export const MenuDrawer: React.FC<MenuDrawerProps> = ({
  open,
  onClose,
  activeTab,
  onChangeTab,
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
  onOpenPin,
  onOpenEducation,
  canInstallPwa,
  onInstallPwa,
  balance,
  activeForecastCount,
  pendingSignalCount,
  unreadChatCount,
}) => {
  if (!open) return null;

  const isReal = appMode === 'REAL_STUB';

  const navItems: {
    id: NavTab;
    label: string;
    icon: React.FC<{ className?: string }>;
    badge?: number;
    badgeColor?: string;
  }[] = [
    {
      id: 'chart',
      label: 'График и прогноз',
      icon: CandlestickChart,
      badge: activeForecastCount > 0 ? activeForecastCount : undefined,
      badgeColor: 'bg-blue-700',
    },
    {
      id: 'signals',
      label: 'Сигналы',
      icon: Zap,
      badge: pendingSignalCount > 0 ? Math.min(pendingSignalCount, 99) : undefined,
      badgeColor: 'bg-amber-700',
    },
    { id: 'history', label: 'История прогнозов', icon: History },
    {
      id: 'chat',
      label: 'Чат с руководителем',
      icon: MessageCircle,
      badge: unreadChatCount > 0 ? unreadChatCount : undefined,
      badgeColor: 'bg-emerald-700',
    },
    { id: 'cabinet', label: 'Кабинет и QA', icon: User },
  ];

  return (
    <div
      className="absolute inset-0 z-40 bg-slate-950/75 backdrop-blur-[1px] flex"
      onClick={onClose}
    >
      <aside
        className="w-[286px] max-w-[86%] h-full bg-[#0F172A] border-r border-slate-700/90 shadow-2xl flex flex-col p-3.5 gap-3 overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
        aria-label="Главное меню"
      >
        {/* Header */}
        <div className="flex items-center justify-between pb-2.5 border-b border-slate-800">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-blue-600 to-indigo-800 flex items-center justify-center border border-blue-400/30">
              <span className="text-sm font-black text-white">О</span>
            </div>
            <div>
              <div className="text-xs font-bold text-white leading-tight">Меню · Опция</div>
              <div className="text-[10px] text-slate-400">Android-навигация</div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-xl bg-[#131C31] hover:bg-[#1B2640] border border-slate-700 flex items-center justify-center text-slate-300 cursor-pointer"
            title="Закрыть меню"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Mode Switcher: Учебный / Реальный (заглушка) */}
        <div className="card-elevated bg-[#131C31] border border-slate-800 rounded-2xl p-2.5 space-y-2">
          <div className="text-[10px] uppercase tracking-wider font-bold text-slate-400">
            Режим работы
          </div>
          <div className="grid grid-cols-2 gap-1 bg-[#0B1120] p-1 rounded-xl border border-slate-800">
            <button
              type="button"
              onClick={() => onChangeAppMode('EDUCATIONAL')}
              className={`flex items-center justify-center gap-1.5 py-1.5 rounded-lg text-[11.5px] font-bold transition cursor-pointer ${
                !isReal
                  ? 'bg-blue-600 text-white shadow-sm'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <span className="w-1.5 h-1.5 rounded-full bg-blue-300" />
              Учебный
            </button>
            <button
              type="button"
              onClick={() => onChangeAppMode('REAL_STUB')}
              className={`flex items-center justify-center gap-1.5 py-1.5 rounded-lg text-[11.5px] font-bold transition cursor-pointer ${
                isReal
                  ? 'bg-slate-700 text-slate-100 border border-slate-500'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <span className="w-1.5 h-1.5 rounded-full bg-slate-400" />
              Реальный
            </button>
          </div>
          <div className="text-[10.5px] text-slate-400 leading-snug">
            {isReal
              ? 'Реальный режим — заглушка (ничего не делает, действия отключены).'
              : `Учебный режим · виртуальные баллы (${balance.toLocaleString('ru-RU')} б.)`}
          </div>
        </div>

        {/* Navigation Links */}
        <div className="space-y-1">
          <div className="text-[10px] uppercase tracking-wider font-bold text-slate-500 px-1 mb-1">
            Разделы
          </div>
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  onChangeTab(item.id);
                  onClose();
                }}
                className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-xs font-bold border transition cursor-pointer ${
                  active
                    ? 'bg-blue-600/20 border-blue-500/50 text-white'
                    : 'bg-transparent border-transparent text-slate-300 hover:bg-[#131C31]'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <Icon className={`w-4 h-4 ${active ? 'text-blue-400' : 'text-slate-400'}`} />
                  {item.label}
                </span>
                {item.badge !== undefined && (
                  <span
                    className={`min-w-[18px] h-[18px] px-1.5 rounded-full text-[10px] font-bold text-white flex items-center justify-center tabular-nums ${item.badgeColor}`}
                  >
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Quick Android Ergonomics Toggles */}
        <div className="card-elevated bg-[#131C31] border border-slate-800 rounded-2xl p-2.5 space-y-1.5">
          <div className="text-[10px] uppercase tracking-wider font-bold text-slate-400">
            Быстрые настройки
          </div>
          <button
            type="button"
            onClick={onToggleSound}
            className="w-full flex items-center justify-between px-2 py-1.5 rounded-lg hover:bg-[#1B2640] text-[11px] font-semibold text-slate-200 cursor-pointer"
          >
            <span className="flex items-center gap-2">
              {soundEnabled ? (
                <Volume2 className="w-3.5 h-3.5 text-emerald-400" />
              ) : (
                <VolumeX className="w-3.5 h-3.5 text-slate-500" />
              )}
              Звуковые сигналы
            </span>
            <span className={`text-[10px] font-bold ${soundEnabled ? 'text-emerald-400' : 'text-slate-500'}`}>
              {soundEnabled ? 'ВКЛ' : 'ВЫКЛ'}
            </span>
          </button>

          <button
            type="button"
            onClick={onToggleRequireConfirm}
            className="w-full flex items-center justify-between px-2 py-1.5 rounded-lg hover:bg-[#1B2640] text-[11px] font-semibold text-slate-200 cursor-pointer"
          >
            <span className="flex items-center gap-2">
              <ShieldCheck className="w-3.5 h-3.5 text-blue-400" />
              Окно подтверждения
            </span>
            <span className={`text-[10px] font-bold ${requireConfirm ? 'text-blue-300' : 'text-slate-500'}`}>
              {requireConfirm ? 'ВКЛ' : '1-тап'}
            </span>
          </button>

          <button
            type="button"
            onClick={onToggleWatchlist}
            className="w-full flex items-center justify-between px-2 py-1.5 rounded-lg hover:bg-[#1B2640] text-[11px] font-semibold text-slate-200 cursor-pointer"
          >
            <span className="flex items-center gap-2">
              <Star className="w-3.5 h-3.5 text-amber-400" />
              Лента избранных пар
            </span>
            <span className={`text-[10px] font-bold ${showWatchlist ? 'text-amber-300' : 'text-slate-500'}`}>
              {showWatchlist ? 'ВКЛ' : 'СКРЫТА'}
            </span>
          </button>

          <button
            type="button"
            onClick={onToggleTheme}
            className="w-full flex items-center justify-between px-2 py-1.5 rounded-lg hover:bg-[#1B2640] text-[11px] font-semibold text-slate-200 cursor-pointer"
          >
            <span className="flex items-center gap-2">
              {theme === 'light' ? (
                <Sun className="w-3.5 h-3.5 text-amber-400" />
              ) : (
                <Moon className="w-3.5 h-3.5 text-indigo-400" />
              )}
              Тема оформления
            </span>
            <span className="text-[10px] font-bold text-blue-300">
              {theme === 'light' ? 'Светлая' : 'Тёмная'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              onClose();
              onOpenPin();
            }}
            className="w-full flex items-center justify-between px-2 py-1.5 rounded-lg hover:bg-[#1B2640] text-[11px] font-semibold text-slate-200 cursor-pointer"
          >
            <span className="flex items-center gap-2">
              <Lock className="w-3.5 h-3.5 text-sky-400" />
              {hasPin ? 'Заблокировать экран' : 'Установить PIN-код'}
            </span>
            <span className={`text-[10px] font-bold ${hasPin ? 'text-emerald-400' : 'text-slate-500'}`}>
              {hasPin ? 'PIN ВКЛ' : 'Нет'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              onClose();
              onOpenEducation();
            }}
            className="w-full mt-1 flex items-center justify-center gap-1.5 py-2 rounded-xl bg-indigo-600/20 hover:bg-indigo-600/30 border border-indigo-500/40 text-[11px] font-bold text-indigo-200 cursor-pointer"
          >
            <GraduationCap className="w-3.5 h-3.5" />
            Обучение и калькулятор EV
          </button>

          {canInstallPwa && (
            <button
              type="button"
              onClick={onInstallPwa}
              className="w-full mt-1 flex items-center justify-center gap-1.5 py-2 rounded-xl bg-blue-600/20 hover:bg-blue-600/30 border border-blue-500/40 text-[11px] font-bold text-blue-200 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Установить «Опцию» на Android
            </button>
          )}
        </div>

        {/* Menu Layout Switcher */}
        <div className="mt-auto card-elevated bg-[#131C31] border border-slate-800 rounded-2xl p-2.5 space-y-2">
          <div className="text-[10px] uppercase tracking-wider font-bold text-slate-400">
            Переключатель меню
          </div>
          <div className="grid grid-cols-2 gap-1 bg-[#0B1120] p-1 rounded-xl border border-slate-800">
            <button
              type="button"
              onClick={() => onChangeMenuLayout('bottom')}
              className={`py-1.5 rounded-lg text-[11px] font-bold transition cursor-pointer ${
                menuLayout === 'bottom'
                  ? 'bg-blue-600 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Нижнее
            </button>
            <button
              type="button"
              onClick={() => onChangeMenuLayout('drawer')}
              className={`py-1.5 rounded-lg text-[11px] font-bold transition cursor-pointer ${
                menuLayout === 'drawer'
                  ? 'bg-blue-600 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Только ☰
            </button>
          </div>
          <div className="text-[10px] text-slate-500 leading-snug">
            Скрывает или показывает нижнюю панель вкладок Android.
          </div>

          {/* Приложение №2 (v3.19): ссылка, чтобы руководитель нашёл вход с телефона */}
          <a
            href="/manager"
            className="flex items-center justify-center gap-1.5 pt-2 mt-1 border-t border-slate-800 text-[10.5px] font-semibold text-slate-500 hover:text-slate-300"
          >
            <ShieldCheck className="w-3 h-3" />
            Вход руководителя (Приложение №2)
          </a>
        </div>
      </aside>
    </div>
  );
};
