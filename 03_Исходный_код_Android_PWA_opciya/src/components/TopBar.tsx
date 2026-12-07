import React, { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ChevronDown,
  Wifi,
  WifiOff,
  Radio,
  FlaskConical,
  AlertTriangle,
  RefreshCw,
  Lock,
  Check,
  Menu,
  Star,
  Search,
} from 'lucide-react';
import { InstrumentWithTick } from '../api';
import { Sparkline } from './Sparkline';
import { SystemStatus, UserAccount } from '../types';
import { AppMode } from './MenuDrawer';

interface TopBarProps {
  instruments: InstrumentWithTick[];
  /** История живых тиков по инструментам — для спарклайнов */
  tickSamples?: Record<string, number[]>;
  selectedSymbol: string;
  onSelectSymbol: (sym: string) => void;
  favorites: string[];
  onToggleFavorite: (sym: string) => void;
  showWatchlist: boolean;
  balance: number;
  lockedStake: number;
  wsConnected: boolean;
  /** Сторожевой таймер клиента: поток котировок молчит дольше порога */
  feedSilent?: boolean;
  /** Устройство без сети (navigator.onLine === false) */
  deviceOffline?: boolean;
  system: SystemStatus | null;
  user: UserAccount | null;
  onRetryConnection: () => void;
  onSwitchFeedMode: () => void;
  appMode: AppMode;
  onChangeAppMode: (mode: AppMode) => void;
  menuOpen: boolean;
  onToggleMenu: () => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  instruments,
  tickSamples = {},
  selectedSymbol,
  onSelectSymbol,
  favorites,
  onToggleFavorite,
  showWatchlist,
  balance,
  lockedStake,
  wsConnected,
  feedSilent = false,
  deviceOffline = false,
  system,
  user,
  onRetryConnection,
  onSwitchFeedMode,
  appMode,
  onChangeAppMode,
  menuOpen,
  onToggleMenu,
}) => {
  const [pickerOpen, setPickerOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [category, setCategory] = useState<'ALL' | 'FAV' | 'FX' | 'METAL' | 'CRYPTO'>('ALL');

  const activeInst = instruments.find((i) => i.symbol === selectedSymbol) || instruments[0];
  const tick = activeInst?.tick;
  const decimals = activeInst?.decimals ?? 5;

  const isRealStub = appMode === 'REAL_STUB';
  const isDemo = system?.feedMode === 'DEMO_SIM';
  const isStale = tick?.status === 'STALE' || system?.forceStale;
  const isClosed = tick?.status === 'CLOSED' || system?.forceClosed;
  const isBlocked = user?.status === 'BLOCKED';

  const watchlistInstruments = useMemo(() => {
    const favs = instruments.filter((i) => favorites.includes(i.symbol));
    return favs.length > 0 ? favs : instruments.slice(0, 5);
  }, [instruments, favorites]);

  const filteredPicker = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return instruments.filter((inst) => {
      if (category === 'FAV' && !favorites.includes(inst.symbol)) return false;
      if (category !== 'ALL' && category !== 'FAV' && inst.assetClass !== category) return false;
      if (q && !inst.symbol.toLowerCase().includes(q) && !inst.label.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [instruments, favorites, category, searchQuery]);

  return (
    <header className="premium-topbar sticky top-0 z-30 bg-[#0B1120]/80 backdrop-blur-xl border-b border-slate-800/80">
      {/* 2 px «свет» по верхней кромке: шапка перестаёт сливаться с контентом */}
      <div className="pointer-events-none absolute inset-x-0 top-0 h-[2px] bg-gradient-to-r from-blue-600/0 via-sky-400/70 to-emerald-400/0" />
      {/* Mode Switcher Strip: Учебный / Реальный (заглушка) + Free Feed Badge */}
      <div
        className={`flex items-center justify-between gap-2 px-3 py-1 border-b text-[10.5px] transition-colors ${
          isRealStub
            ? 'bg-slate-800/95 border-slate-700'
            : 'bg-blue-950/80 border-blue-900/60'
        }`}
      >
        <div
          className="inline-flex items-center gap-0.5 bg-[#0B1120]/70 border border-slate-700/70 rounded-lg p-0.5"
          role="group"
          aria-label="Переключатель режима"
        >
          <button
            type="button"
            onClick={() => onChangeAppMode('EDUCATIONAL')}
            className={`flex items-center gap-1 min-h-7 px-2 py-1 rounded-md text-[10px] font-bold transition cursor-pointer ${
              !isRealStub
                ? 'btn-3d btn-primary-3d'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <span className="inline-block w-1.5 h-1.5 rounded-full bg-blue-300" />
            Учебный
          </button>
          <button
            type="button"
            onClick={() => onChangeAppMode('REAL_STUB')}
            className={`flex items-center gap-1 min-h-7 px-2 py-1 rounded-md text-[10px] font-bold transition cursor-pointer ${
              isRealStub
                ? 'bg-slate-700 text-slate-100 border border-slate-500'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <span className="inline-block w-1.5 h-1.5 rounded-full bg-slate-400" />
            Реальный
          </button>
        </div>

        {isRealStub ? (
          <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-slate-700/70 text-slate-300 border border-slate-600">
            Заглушка
          </span>
        ) : (
          <button
            type="button"
            onClick={onSwitchFeedMode}
            title={
              system?.autoFallback
                ? 'Живой фид недоступен — сервер автоматически включил демо-поток. Нажмите, чтобы вернуться на Live.'
                : 'Переключить источник котировок (Бесплатный Live / Тестовый 1 тик/с)'
            }
            className={`flex min-h-7 min-w-7 items-center justify-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold transition-colors cursor-pointer ${
              isDemo
                ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                : 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/35'
            }`}
          >
            {isDemo ? <FlaskConical className="w-2.5 h-2.5" /> : <Radio className="w-2.5 h-2.5" />}
            {isDemo
              ? system?.autoFallback
                ? 'Авто-демо · Live недоступен'
                : 'Тест · 1 тик/с'
              : 'Бесплатный Live'}
          </button>
        )}
      </div>

      {/* Main Android App Header */}
      <div className="flex items-center justify-between px-3 py-2 gap-2">
        {/* Menu Toggle + Brand + Instrument Selector */}
        <div className="flex items-center gap-1.5 min-w-0">
          <button
            type="button"
            onClick={onToggleMenu}
            title="Открыть меню"
            aria-label="Открыть меню"
            className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 border transition cursor-pointer ${
              menuOpen
                ? 'bg-blue-600/20 border-blue-500 text-blue-300'
                : 'bg-[#131C31] hover:bg-[#1B2640] border-slate-700/80 text-slate-200'
            }`}
          >
            <Menu className="w-4 h-4" />
          </button>

          <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-blue-500 via-blue-600 to-indigo-800 flex items-center justify-center shrink-0 shadow-[0_8px_18px_-8px_rgba(37,99,235,0.8),inset_0_1px_0_rgba(255,255,255,0.25)] border border-blue-400/40">
            <span className="text-sm font-black text-white tracking-tight">О</span>
          </div>

          <button
            type="button"
            onClick={() => setPickerOpen(true)}
            className="premium-instrument-picker card-elevated flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-[#131C31] hover:bg-[#1B2640] active:scale-[0.98] border border-slate-700/80 transition cursor-pointer min-w-0"
          >
            <div className="text-left min-w-0">
              <div className="flex items-center gap-1">
                <span className="text-xs font-bold text-white leading-none">{selectedSymbol}</span>
                <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              </div>
              <div className="flex items-center gap-1.5 mt-0.5">
                <span className="text-[11px] font-mono tabular-nums font-semibold text-slate-200">
                  {tick ? tick.mid.toFixed(decimals) : '—'}
                </span>
                {tick && (
                  <span
                    className={`text-[10px] tabular-nums font-semibold ${
                      tick.changePct24h >= 0 ? 'text-emerald-400' : 'text-rose-400'
                    }`}
                  >
                    {tick.changePct24h >= 0 ? '+' : ''}
                    {tick.changePct24h.toFixed(2)}%
                  </span>
                )}
              </div>
            </div>
          </button>
        </div>

        {/* Right: Connection dot + Virtual Balance / Stub */}
        <div className="flex items-center gap-1.5 shrink-0">
          <div
            className={`flex items-center gap-1 px-1.5 py-1 rounded-lg text-[10px] font-medium ${
              wsConnected ? 'text-emerald-400 bg-emerald-500/10' : 'text-rose-400 bg-rose-500/15'
            }`}
            title={wsConnected ? 'WebSocket активен' : 'Нет сети'}
          >
            {wsConnected ? <Wifi className="w-3 h-3" /> : <WifiOff className="w-3 h-3" />}
          </div>

          <div className="card-elevated text-right bg-[#131C31] px-2.5 py-1 rounded-xl border border-slate-700/80">
            <div className="text-[9px] uppercase tracking-wider text-slate-400 font-semibold leading-none">
              {isRealStub ? 'Реальный режим' : 'Опция · Баланс'}
            </div>
            <div className="text-xs font-bold text-white tabular-nums mt-0.5 leading-tight">
              {isRealStub
                ? 'Заглушка'
                : `${balance.toLocaleString('ru-RU', { maximumFractionDigits: 2 })} б.`}
            </div>
            {!isRealStub && lockedStake > 0 && (
              <div className="text-[9px] text-blue-300 tabular-nums leading-none mt-0.5">
                В игре: {lockedStake.toLocaleString('ru-RU')} б.
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Quick 1-Tap Favorites Watchlist Strip */}
      {showWatchlist && watchlistInstruments.length > 0 && (
        <div className="flex items-center gap-1.5 px-3 pb-1.5 overflow-x-auto no-scrollbar">
          {watchlistInstruments.map((inst) => {
            const active = inst.symbol === selectedSymbol;
            const t = inst.tick;
            return (
              <button
                key={inst.symbol}
                type="button"
                onClick={() => onSelectSymbol(inst.symbol)}
                className={`flex min-h-7 items-center gap-1.5 px-2 py-1 rounded-lg border text-[10.5px] shrink-0 transition cursor-pointer ${
                  active
                    ? 'bg-blue-600/20 border-blue-500/70 text-white'
                    : 'bg-[#131C31]/85 border-slate-800 text-slate-300 hover:border-slate-600'
                }`}
              >
                <span className="font-bold">{inst.symbol}</span>
                <span className="font-mono tabular-nums text-[10px] text-slate-300">
                  {t ? t.mid.toFixed(inst.decimals) : '—'}
                </span>
                <Sparkline values={tickSamples[inst.symbol] ?? []} width={34} height={16} />
                {t && (
                  <span
                    className={`text-[9.5px] font-bold tabular-nums ${
                      t.changePct24h >= 0 ? 'text-emerald-400' : 'text-rose-400'
                    }`}
                  >
                    {t.changePct24h >= 0 ? '+' : ''}
                    {t.changePct24h.toFixed(2)}%
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}

      {/* Real Mode Stub Notice */}
      {isRealStub && (
        <div className="flex items-center gap-2 px-3 py-1.5 bg-slate-800/95 border-t border-slate-700 text-[11px] text-slate-300">
          <span>
            Реальный режим (заглушка) — ничего не делает. Переключитесь на «Учебный» для работы с
            баллами.
          </span>
        </div>
      )}

      {/* System Warning Banners (TZ Sec. 6.3) */}
      {!isRealStub && !wsConnected && (
        <div className="flex items-center gap-2 px-3 py-1.5 bg-rose-950/90 border-t border-rose-800/70 text-[11px] text-rose-200">
          <WifiOff className="w-3.5 h-3.5 shrink-0" />
          <span className="min-w-0 flex-1">Нет соединения с сервером. Восстанавливаем связь… Новые прогнозы отключены.</span>
          <button type="button" onClick={onRetryConnection} className="inline-flex min-h-7 shrink-0 items-center gap-1 rounded-lg border border-rose-700/70 px-2 text-[10px] font-bold hover:bg-rose-900/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-300">
            <RefreshCw className="h-3 w-3" aria-hidden="true" /> Повторить
          </button>
        </div>
      )}
      {/* Соединение «есть», но данные не идут: Wi-Fi без интернета, залипший
          прокси, спящий сервер. Раньше в этом состоянии экран выглядел живым. */}
      {!isRealStub && wsConnected && !feedSilent && deviceOffline && (
        <div className="flex items-center gap-2 px-3 py-1.5 bg-rose-950/90 border-t border-rose-800/70 text-[11px] text-rose-200">
          <WifiOff className="w-3.5 h-3.5 shrink-0" />
          <span className="min-w-0 flex-1">Устройство без сети. Котировки не поступают, новые прогнозы отключены.</span>
          <button type="button" onClick={onRetryConnection} className="inline-flex min-h-7 shrink-0 items-center gap-1 rounded-lg border border-rose-700/70 px-2 text-[10px] font-bold hover:bg-rose-900/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-300">
            <RefreshCw className="h-3 w-3" aria-hidden="true" /> Повторить
          </button>
        </div>
      )}
      {!isRealStub && wsConnected && feedSilent && (
        <div className="flex items-center gap-2 px-3 py-1.5 bg-amber-950/90 border-t border-amber-700/70 text-[11px] text-amber-200">
          <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
          <span className="min-w-0 flex-1">
            Котировки не поступают {deviceOffline ? '(нет сети) ' : ''}— последняя цена могла
            устареть. Новые прогнозы отключены до восстановления потока.
          </span>
          <button type="button" onClick={onRetryConnection} className="inline-flex min-h-7 shrink-0 items-center gap-1 rounded-lg border border-amber-700/70 px-2 text-[10px] font-bold hover:bg-amber-900/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300">
            <RefreshCw className="h-3 w-3" aria-hidden="true" /> Повторить
          </button>
        </div>
      )}
      {!isRealStub && wsConnected && !isBlocked && !isClosed && !deviceOffline && !feedSilent && !tick && (
        <div className="flex items-center gap-2 px-3 py-1.5 bg-amber-950/90 border-t border-amber-700/70 text-[11px] text-amber-200">
          <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
          <span className="min-w-0 flex-1">Ждём котировки по выбранному инструменту. Создание прогнозов пока недоступно.</span>
          <button type="button" onClick={onRetryConnection} className="inline-flex min-h-7 shrink-0 items-center gap-1 rounded-lg border border-amber-700/70 px-2 text-[10px] font-bold hover:bg-amber-900/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300">
            <RefreshCw className="h-3 w-3" aria-hidden="true" /> Повторить
          </button>
        </div>
      )}
      {!isRealStub && wsConnected && isBlocked && (
        <div className="flex items-center gap-2 px-3 py-1.5 bg-rose-950/90 border-t border-rose-800/70 text-[11px] text-rose-200">
          <Lock className="w-3.5 h-3.5 shrink-0" />
          <span>Аккаунт заблокирован: {user?.blockReason || 'обратитесь в чат с руководителем'}.</span>
        </div>
      )}
      {!isRealStub && wsConnected && !isBlocked && isClosed && (
        <div className="flex items-center gap-2 px-3 py-1.5 bg-slate-800/95 border-t border-slate-700 text-[11px] text-slate-200">
          <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
          <span>Рынок закрыт. Создание новых прогнозов временно недоступно.</span>
        </div>
      )}
      {!isRealStub && wsConnected && !isBlocked && !isClosed && isStale && !feedSilent && (
        <div className="flex items-center gap-2 px-3 py-1.5 bg-amber-950/90 border-t border-amber-700/70 text-[11px] text-amber-200">
          <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
          <span className="min-w-0 flex-1">Котировки задерживаются (&gt; 2 с). Кнопка прогноза отключена до восстановления потока.</span>
          <button type="button" onClick={onRetryConnection} className="inline-flex min-h-7 shrink-0 items-center gap-1 rounded-lg border border-amber-700/70 px-2 text-[10px] font-bold hover:bg-amber-900/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300">
            <RefreshCw className="h-3 w-3" aria-hidden="true" /> Повторить
          </button>
        </div>
      )}

      {/* Android Bottom Sheet Instrument Picker (10 Instruments + Search + Favorites).
          Через портал в body: у шапки есть backdrop-blur, а он делает её
          containing block для position: fixed — шит «прилипал» к шапке и
          уезжал верх за экран (на телефоне была видна только последняя строка).
          Портал выносит окно из этого контекста. */}
      {pickerOpen &&
        createPortal(
        <div
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setPickerOpen(false)}
        >
          <div
            className="w-full max-w-[430px] bg-[#0F172A] border border-slate-700 rounded-t-2xl sm:rounded-2xl p-4 shadow-2xl space-y-2.5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-10 h-1 bg-slate-600 rounded-full mx-auto sm:hidden" />
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-white">Инструменты ({instruments.length})</h3>
                <p className="text-[11px] text-slate-400">
                  Бесплатные публичные котировки · FX · Металлы · 24/7
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPickerOpen(false)}
                className="text-xs text-slate-400 hover:text-white px-2 py-1 cursor-pointer"
              >
                Закрыть
              </button>
            </div>

            {/* Search Input */}
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Поиск пары (EUR, XAU, BTC…)"
                className="w-full bg-[#131C31] border border-slate-700 focus:border-blue-500 rounded-xl pl-8 pr-3 py-2 text-xs text-white focus:outline-none"
              />
            </div>

            {/* Category Pills */}
            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
              {[
                { id: 'ALL' as const, label: 'Все' },
                { id: 'FAV' as const, label: `★ Избранное (${favorites.length})` },
                { id: 'FX' as const, label: 'Валюта' },
                { id: 'METAL' as const, label: 'Металлы' },
                { id: 'CRYPTO' as const, label: '24/7' },
              ].map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setCategory(c.id)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold shrink-0 transition cursor-pointer ${
                    category === c.id
                      ? 'bg-blue-600 text-white'
                      : 'bg-[#131C31] text-slate-400 border border-slate-800'
                  }`}
                >
                  {c.label}
                </button>
              ))}
            </div>

            <div className="space-y-1.5 max-h-[55vh] overflow-y-auto pr-0.5">
              {filteredPicker.map((inst) => {
                const t = inst.tick;
                const selected = inst.symbol === selectedSymbol;
                const isFav = favorites.includes(inst.symbol);
                const spreadPips = t ? Math.round((t.spread / inst.pipSize) * 10) / 10 : null;
                return (
                  <div
                    key={inst.symbol}
                    className={`flex items-center justify-between p-2.5 rounded-xl border transition ${
                      selected
                        ? 'bg-blue-600/20 border-blue-500/70'
                        : 'bg-[#131C31] border-slate-800 hover:border-slate-600'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => onToggleFavorite(inst.symbol)}
                      className="p-1.5 mr-1 text-slate-400 hover:text-amber-400 cursor-pointer shrink-0"
                      title={isFav ? 'Убрать из избранного' : 'В избранное'}
                    >
                      <Star
                        className={`w-4 h-4 ${
                          isFav ? 'fill-amber-400 text-amber-400' : 'text-slate-500'
                        }`}
                      />
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        onSelectSymbol(inst.symbol);
                        setPickerOpen(false);
                      }}
                      className="flex-1 flex items-center justify-between text-left cursor-pointer min-w-0"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="text-sm font-bold text-white">{inst.symbol}</span>
                          <span
                            className={`text-[9.5px] px-1.5 py-0.5 rounded font-semibold ${
                              inst.assetClass === 'METAL'
                                ? 'bg-amber-500/20 text-amber-300'
                                : inst.assetClass === 'CRYPTO'
                                  ? 'bg-indigo-500/20 text-indigo-300'
                                  : 'bg-blue-500/20 text-blue-300'
                            }`}
                          >
                            {inst.assetClass === 'METAL'
                              ? 'Металл'
                              : inst.assetClass === 'CRYPTO'
                                ? '24/7'
                                : 'Валюта'}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-400 truncate">{inst.label}</div>
                        <div className="text-[9.5px] text-slate-500">
                          {inst.sourceLabel}
                          {inst.refreshCadence === 'DAILY'
                            ? ' · дневной референс'
                            : inst.refreshCadence === 'POLL_20S'
                              ? ' · опрос 20 с'
                              : ''}
                          {spreadPips !== null ? ` · спред ${spreadPips} п.` : ''}
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0 ml-2">
                        {/* Форма движения важнее двух чисел: по спарклайну видно
                            направление до чтения процента. */}
                        <Sparkline values={tickSamples[inst.symbol] ?? []} width={52} height={22} />
                        <div className="text-right">
                          <div className="text-sm font-mono tabular-nums font-bold text-white">
                            {t ? t.mid.toFixed(inst.decimals) : '—'}
                          </div>
                          {t && (
                            <div
                              className={`text-[11px] tabular-nums font-semibold ${
                                t.changePct24h >= 0 ? 'text-emerald-400' : 'text-rose-400'
                              }`}
                            >
                              {t.changePct24h >= 0 ? '+' : ''}
                              {t.changePct24h.toFixed(2)}%
                            </div>
                          )}
                        </div>
                        {selected && <Check className="w-4 h-4 text-blue-400" />}
                      </div>
                    </button>
                  </div>
                );
              })}

              {filteredPicker.length === 0 && (
                <div className="text-center py-6 text-xs text-slate-500">
                  Ничего не найдено по запросу «{searchQuery}»
                </div>
              )}
            </div>
          </div>
        </div>,
        document.body,
      )}
    </header>
  );
};
