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
      badgeColor: 'bg-blue-500',
    },
    {
      id: 'signals',
      label: 'Сигналы',
      icon: Zap,
      badge: pendingSignalCount > 0 ? Math.min(pendingSignalCount, 99) : undefined,
      badgeColor: 'bg-amber-500',
    },
    { id: 'history', label: 'История', icon: History },
    {
      id: 'chat',
      label: 'Чат',
      icon: MessageCircle,
      badge: unreadChatCount > 0 ? unreadChatCount : undefined,
      badgeColor: 'bg-emerald-500',
    },
    { id: 'cabinet', label: 'Кабинет', icon: User },
  ];

  return (
    <nav className="sticky bottom-0 z-30 bg-[#0B1120]/98 backdrop-blur-md border-t border-slate-800 px-1 pb-[max(env(safe-area-inset-bottom),6px)] pt-1.5">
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
                active ? 'text-blue-400' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <div
                className={`relative flex items-center justify-center w-11 h-7 rounded-full transition ${
                  active ? 'bg-blue-500/20' : ''
                }`}
              >
                <Icon className="w-5 h-5" />
                {item.badge !== undefined && (
                  <span
                    className={`absolute -top-0.5 right-1 min-w-[16px] h-4 px-1 rounded-full text-[9.5px] font-bold text-white flex items-center justify-center tabular-nums ${item.badgeColor}`}
                  >
                    {item.badge}
                  </span>
                )}
              </div>
              <span className={`text-[10.5px] mt-0.5 ${active ? 'font-bold' : 'font-medium'}`}>
                {item.label}
              </span>
            </button>
          );
        })}
      </div>
    </nav>
  );
};
