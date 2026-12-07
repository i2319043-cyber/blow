import React from 'react';
import { CandlestickChart, Zap, History, MessageCircle, User } from 'lucide-react';

export type NavTab = 'chart' | 'signals' | 'history' | 'chat' | 'cabinet';

interface BottomNavProps {
  activeTab: NavTab;
  onChangeTab: (tab: NavTab) => void;
  activeForecastCount: number;
  unreadChatCount: number;
  pendingSignalCount: number;
}

export const BottomNav: React.FC<BottomNavProps> = ({
  activeTab,
  onChangeTab,
  activeForecastCount,
  unreadChatCount,
  pendingSignalCount,
}) => {
  const items: {
    id: NavTab;
    label: string;
    icon: React.FC<{ className?: string }>;
    badge?: number;
    badgeColor?: string;
  }[] = [
    {
      id: 'chart',
      label: 'График',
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
    { id: 'history', label: 'История', icon: History },
    {
      id: 'chat',
      label: 'Чат',
      icon: MessageCircle,
      badge: unreadChatCount > 0 ? unreadChatCount : undefined,
      badgeColor: 'bg-emerald-700',
    },
    { id: 'cabinet', label: 'Кабинет', icon: User },
  ];

  return (
    <nav className="premium-bottom-nav sticky bottom-0 z-30 bg-[#0B1120]/85 backdrop-blur-xl border-t border-slate-800/80 px-1 pb-[max(env(safe-area-inset-bottom),6px)] pt-1.5 shadow-[0_-14px_34px_-20px_rgba(2,6,23,0.95)]">
      {/* Тонкая цветная линия сверху: связывает панель с фоном приложения */}
      <div className="pointer-events-none absolute inset-x-0 -top-px h-px bg-gradient-to-r from-transparent via-blue-500/40 to-transparent" />
      <div className="grid grid-cols-5 gap-0.5">
        {items.map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onChangeTab(item.id)}
              className={`relative flex flex-col items-center justify-center py-1.5 rounded-xl transition cursor-pointer ${
                active ? 'text-sky-300' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <div
                className={`relative flex items-center justify-center w-11 h-7 rounded-full transition-all duration-300 ${
                  active
                    ? 'bg-gradient-to-br from-sky-400/35 via-blue-500/25 to-emerald-400/25 ring-1 ring-sky-300/50 shadow-[0_10px_24px_-12px_rgba(56,189,248,0.85),inset_0_1px_0_rgba(255,255,255,0.18)]'
                    : ''
                }`}
              >
                <Icon className="w-5 h-5" />
                {item.badge !== undefined && (
                  <span
                    className={`absolute -top-0.5 right-1 min-w-[16px] h-4 px-1 rounded-full text-[9.5px] font-bold text-white flex items-center justify-center tabular-nums ring-1 ring-black/30 shadow-md shadow-black/40 ${item.badgeColor}`}
                  >
                    {item.badge}
                  </span>
                )}
              </div>
              <span className={`text-[10.5px] mt-0.5 transition ${active ? 'font-bold' : 'font-medium'}`}>
                {item.label}
              </span>
              {active && (
                <span className="absolute -top-[3px] h-[2px] w-6 rounded-full bg-gradient-to-r from-sky-400 to-emerald-400" />
              )}
            </button>
          );
        })}
      </div>
    </nav>
  );
};
