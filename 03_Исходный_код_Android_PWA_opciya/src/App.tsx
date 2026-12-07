import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { v4 as uuidv4 } from 'uuid';
import { Smartphone, Monitor } from 'lucide-react';
import {
  api,
  createWebSocketUrl,
  getStoredUserId,
  InstrumentWithTick,
} from './api';
import {
  Candle,
  ChatAttachment,
  ChatMessage,
  CorridorQuote,
  DEFAULT_PAYOUT_K,
  Direction,
  FeedMode,
  Forecast,
  ForecastTag,
  MarketSignal,
  MarketTick,
  OfflineChatItem,
  SystemStatus,
  UserAccount,
  UserSession,
} from './types';
import { TopBar } from './components/TopBar';
import { BottomNav, NavTab } from './components/BottomNav';
import { AppMode, MenuDrawer, MenuLayout } from './components/MenuDrawer';
import { noteServerTime } from './utils/serverTime';
import { TickSampler, TickSamples } from './utils/sparkline';
import { feedState } from './utils/feedWatchdog';
import { OnboardingModal } from './components/OnboardingModal';
import { FirstRunGuide } from './components/FirstRunGuide';
import { SettlementReview } from './components/SettlementReview';
import { PriceChart, PriceLevel } from './components/PriceChart';
import { ForecastPanel } from './components/ForecastPanel';
import { ActiveForecasts } from './components/ActiveForecasts';
import { SignalsView } from './components/SignalsView';
import { HistoryView } from './components/HistoryView';
import { ChatView } from './components/ChatView';
import { CabinetView } from './components/CabinetView';
import { ToastItem, ToastLayer } from './components/ToastLayer';
import { EducationModal } from './components/EducationModal';
import { UpdateBanner } from './components/UpdateBanner';
import { useServiceWorkerUpdate } from './pwa/useServiceWorkerUpdate';
import { listenNotificationTaps, refreshNativePushToken } from './utils/nativePush';
import { bindAndroidBackButton, isNative, syncStatusBar } from './utils/native';
import { PinLockOverlay } from './components/PinLockOverlay';
import { Backdrop } from './brand/Backdrop';
import { Splash } from './brand/Splash';
import { playSound } from './utils/sound';
import { haptic } from './utils/haptics';
import { pushLocalNotification } from './utils/notifications';
import {
  clearPinHash,
  migrateLegacyPin,
  readPinHash,
  writePinHash,
} from './utils/pin';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export const App: React.FC = () => {
  const { updateAvailable, applyUpdate, dismiss: dismissUpdate } = useServiceWorkerUpdate();

  /**
   * Заставка (v3.28). Показывается один раз за сессию и не ждёт данных:
   * приложение под ней уже живёт, поэтому медленный сервер не превращается
   * в «заставку навсегда».
   */
  const [splashDone, setSplashDone] = useState(false);

  const [onboarded, setOnboarded] = useState<boolean>(
    () => localStorage.getItem('opciya_onboarded') === '1',
  );
  const [firstRunGuideOpen, setFirstRunGuideOpen] = useState(false);
  const [settlementReviewQueue, setSettlementReviewQueue] = useState<Forecast[]>([]);
  const [connectionRevision, setConnectionRevision] = useState(0);
  const [androidFrame, setAndroidFrame] = useState<boolean>(true);
  // Стартовая вкладка: ?tab=… из manifest.shortcuts (PWA-ярлыки) или «График»
  // APK: тап по FCM-уведомлению открывает нужный экран, а токен FCM мог
  // смениться после переустановки/очистки данных — перерегистрируем на старте.
  useEffect(() => {
    let dispose: (() => void) | undefined;
    void listenNotificationTaps().then((off) => {
      dispose = off;
    });
    void refreshNativePushToken();
    return () => dispose?.();
  }, []);

  const [activeTab, setActiveTab] = useState<NavTab>(() => {
    const fromUrl = new URLSearchParams(window.location.search).get('tab');
    const allowed: NavTab[] = ['chart', 'signals', 'history', 'chat', 'cabinet'];
    return allowed.includes(fromUrl as NavTab) ? (fromUrl as NavTab) : 'chart';
  });
  const [appMode, setAppMode] = useState<AppMode>('EDUCATIONAL');
  const [menuOpen, setMenuOpen] = useState<boolean>(false);
  const [menuLayout, setMenuLayout] = useState<MenuLayout>('bottom');
  const [soundEnabled, setSoundEnabled] = useState<boolean>(
    () => localStorage.getItem('opciya_sound') !== '0',
  );
  const [requireConfirm, setRequireConfirm] = useState<boolean>(
    () => localStorage.getItem('opciya_confirm') === '1',
  );
  const [showWatchlist, setShowWatchlist] = useState<boolean>(
    () => localStorage.getItem('opciya_watchlist') !== '0',
  );
  const [dailyRiskLimit, setDailyRiskLimit] = useState<number | null>(() => {
    const raw = localStorage.getItem('opciya_risk_limit');
    return raw ? Number(raw) : 2000;
  });
  const [favorites, setFavorites] = useState<string[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('opciya_favorites') || 'null');
      if (Array.isArray(saved) && saved.length > 0) return saved;
    } catch {
      // default
    }
    return ['EUR/USD', 'GBP/USD', 'USD/JPY', 'XAU/USD', 'BTC/USD'];
  });
  const [deferredInstallPrompt, setDeferredInstallPrompt] =
    useState<BeforeInstallPromptEvent | null>(null);
  const [theme, setTheme] = useState<'dark' | 'light'>(
    () => (localStorage.getItem('opciya_theme') === 'light' ? 'light' : 'dark'),
  );
  const [educationOpen, setEducationOpen] = useState<boolean>(false);
  // PIN хранится только как хэш (см. utils/pin.ts), открытый код в localStorage не пишется
  const [pinHash, setPinHash] = useState<string | null>(() => readPinHash());
  const [pinLocked, setPinLocked] = useState<boolean>(() => Boolean(readPinHash()));
  const [pinSetupOpen, setPinSetupOpen] = useState<boolean>(false);

  // Офлайн-очередь чата: живёт на уровне App и сохраняется в localStorage,
  // поэтому не теряется при переключении вкладок и перезапуске PWA
  const [chatOfflineQueue, setChatOfflineQueue] = useState<OfflineChatItem[]>(() => {
    try {
      const raw = localStorage.getItem('opciya_chat_queue');
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? (parsed as OfflineChatItem[]) : [];
    } catch {
      return [];
    }
  });

  // Состояние оверлеев для нативной кнопки «Назад» читаем через ref,
  // чтобы не переподписывать слушатель Capacitor на каждый рендер.
  const backStateRef = useRef({ menuOpen: false, educationOpen: false, pinSetupOpen: false, tab: 'chart' as NavTab });

  useEffect(() => {
    backStateRef.current = { menuOpen, educationOpen, pinSetupOpen, tab: activeTab };
  }, [menuOpen, educationOpen, pinSetupOpen, activeTab]);

  // Статус-бар Android — часть темы, а не отдельная настройка
  useEffect(() => {
    void syncStatusBar(theme);
  }, [theme]);

  useEffect(() => bindAndroidBackButton({
    onCloseOverlay: () => {
      const s = backStateRef.current;
      if (s.menuOpen) { setMenuOpen(false); return true; }
      if (s.educationOpen) { setEducationOpen(false); return true; }
      if (s.pinSetupOpen) { setPinSetupOpen(false); return true; }
      return false;
    },
    onGoBack: () => {
      if (backStateRef.current.tab !== 'chart') { setActiveTab('chart'); return true; }
      return false;
    },
  }), []);
  const [priceLevels, setPriceLevels] = useState<PriceLevel[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('opciya_levels') || '[]');
      if (Array.isArray(saved)) return saved;
    } catch {
      // ignore
    }
    return [];
  });
  const soundEnabledRef = useRef<boolean>(soundEnabled);
  soundEnabledRef.current = soundEnabled;

  const [user, setUser] = useState<UserAccount | null>(null);

  useEffect(() => {
    if (!user?.id) return;
    if (localStorage.getItem(`opciya_first_run_pending:${user.id}`) === '1') {
      setFirstRunGuideOpen(true);
    }
  }, [user?.id]);

  const [balance, setBalance] = useState<number>(10000);
  const [lockedStake, setLockedStake] = useState<number>(0);
  const [ledgerCount, setLedgerCount] = useState<number>(1);
  const [sessions, setSessions] = useState<UserSession[]>([]);
  const [system, setSystem] = useState<SystemStatus | null>(null);
  const [wsConnected, setWsConnected] = useState<boolean>(false);

  const [instruments, setInstruments] = useState<InstrumentWithTick[]>([]);
  const [ticksMap, setTicksMap] = useState<Record<string, MarketTick>>({});
  /**
   * Сторожевой таймер потока (v3.33).
   *
   * Системные флаги `forceStale` приходят с сервера — но если сеть пропала
   * молча (Wi-Fi без интернета, залипший прокси), сообщение об этом прийти не
   * может. Тогда приложение показывало «живой» график, активную кнопку
   * прогноза и цену минутной давности. Аудит поймал это офлайном: 14 секунд
   * без сети — и ни одной подсказки на экране.
   *
   * Поэтому клиент считает поток сам: нет новых котировок дольше
   * FEED_SILENCE_MS или `navigator.onLine === false` — считаем поток мёртвым.
   */
  const lastFeedAtRef = useRef<number>(Date.now());
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [deviceOffline, setDeviceOffline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine === false : false,
  );
  // История живых тиков для спарклайнов (v3.32). Копим в ref на каждом тике —
  // это дёшево, — а в состояние отдаём раз в 2 с: график в списке не должен
  // перерисовываться десять раз в секунду.
  const tickSamplerRef = useRef(new TickSampler());
  const [tickSamples, setTickSamples] = useState<TickSamples>({});
  const [selectedSymbol, setSelectedSymbol] = useState<string>('EUR/USD');
  const [timeframe, setTimeframe] = useState<'15s' | '1m' | '5m' | '15m' | '1h'>('1m');
  const [candles, setCandles] = useState<Candle[]>([]);

  const [direction, setDirection] = useState<Direction>('HIGHER');
  const [durationSec, setDurationSec] = useState<number>(60);
  const [corridorQuote, setCorridorQuote] = useState<CorridorQuote | null>(null);
  const [corridorLoading, setCorridorLoading] = useState<boolean>(false);
  const [submitting, setSubmitting] = useState<boolean>(false);

  const [activeForecasts, setActiveForecasts] = useState<Forecast[]>([]);
  const [historyData, setHistoryData] = useState<{
    forecasts: Forecast[];
    summary: {
      total: number;
      wins: number;
      losses: number;
      refunds: number;
      winRatePct: number | null;
      breakevenPct: number;
      netPoints: number;
    };
    equityCurve: { ts: number; balance: number; opType: string }[];
  }>({
    forecasts: [],
    summary: {
      total: 0,
      wins: 0,
      losses: 0,
      refunds: 0,
      winRatePct: null,
      breakevenPct: 55.6,
      netPoints: 0,
    },
    equityCurve: [],
  });
  const [signals, setSignals] = useState<MarketSignal[]>([]);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const wsRef = useRef<WebSocket | null>(null);
  const lastPingSentAtRef = useRef<number>(0);
  const reconnectTimerRef = useRef<number | null>(null);
  const activeTabRef = useRef<NavTab>(activeTab);
  activeTabRef.current = activeTab;

  const notify = useCallback((message: string, tone: 'info' | 'ok' | 'err' = 'info') => {
    const id = uuidv4();
    setToasts((prev) => [...prev.slice(-2), { id, message, tone }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4200);
  }, []);

  const loadPublicMarketData = useCallback(async () => {
    try {
      const instRes = await api.getInstruments();
      setInstruments(instRes.instruments);
      const tMap: Record<string, MarketTick> = {};
      for (const instrument of instRes.instruments) {
        if (instrument.tick) tMap[instrument.symbol] = instrument.tick;
      }
      setTicksMap(tMap);
      setSystem(instRes.system);
    } catch (err) {
      console.error('[market] load error:', err);
    }
  }, []);

  const loadAccountAndAll = useCallback(async () => {
    try {
      const [accRes, actRes, histRes, sigRes, chatRes] = await Promise.all([
        api.getAccount(),
        api.getActiveForecasts(),
        api.getHistory(),
        api.getSignals(),
        api.getChatMessages(),
      ]);

      setUser(accRes.user);
      setBalance(accRes.balance);
      setLockedStake(accRes.lockedStake);
      setLedgerCount(accRes.ledgerCount);
      setSessions(accRes.sessions);

      setActiveForecasts(actRes.forecasts);
      setHistoryData(histRes);
      setSignals(sigRes.signals);
      setChatMessages(chatRes.messages);
    } catch (err) {
      console.error('[init] load error:', err);
    }
  }, []);

  const applyForecastUpdate = useCallback((forecast: Forecast) => {
    setHistoryData((previous) => ({
      ...previous,
      forecasts: previous.forecasts.some((item) => item.id === forecast.id)
        ? previous.forecasts.map((item) => item.id === forecast.id ? forecast : item)
        : [forecast, ...previous.forecasts],
    }));
    setSettlementReviewQueue((queue) => queue.map((item) => item.id === forecast.id ? forecast : item));
  }, []);

  const saveForecastReflection = useCallback(async (forecastId: string, reflection: string) => {
    const result = await api.saveForecastReflection(forecastId, reflection);
    applyForecastUpdate(result.forecast);
    return result.forecast;
  }, [applyForecastUpdate]);

  const closeSettlementReview = useCallback(() => {
    setSettlementReviewQueue((queue) => queue.slice(1));
  }, []);

  const dismissFirstRunGuide = useCallback(() => {
    if (user?.id) localStorage.removeItem(`opciya_first_run_pending:${user.id}`);
    setFirstRunGuideOpen(false);
  }, [user?.id]);

  const openHistoryFromFirstRun = useCallback(() => {
    setActiveTab('history');
    dismissFirstRunGuide();
  }, [dismissFirstRunGuide]);

  useEffect(() => {
    void loadPublicMarketData();
  }, [loadPublicMarketData]);

  useEffect(() => {
    if (onboarded) void loadAccountAndAll();
  }, [onboarded, loadAccountAndAll]);

  useEffect(() => {
    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setDeferredInstallPrompt(e as BeforeInstallPromptEvent);
    };
    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    return () => window.removeEventListener('beforeinstallprompt', onBeforeInstall);
  }, []);

  // Load candles whenever symbol or timeframe changes
  const loadCandles = useCallback(async (sym: string, tf: '15s' | '1m' | '5m' | '15m' | '1h') => {
    try {
      const res = await api.getCandles(sym, tf);
      setCandles(res.candles);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void loadCandles(selectedSymbol, timeframe);
  }, [selectedSymbol, timeframe, loadCandles]);

  const retryMarketData = useCallback(() => {
    setConnectionRevision((revision) => revision + 1);
    void loadPublicMarketData();
    void loadCandles(selectedSymbol, timeframe);
  }, [loadCandles, loadPublicMarketData, selectedSymbol, timeframe]);

  // Refresh candles every 15s so closed candles appear cleanly
  useEffect(() => {
    const t = window.setInterval(() => {
      void loadCandles(selectedSymbol, timeframe);
    }, 15_000);
    return () => window.clearInterval(t);
  }, [selectedSymbol, timeframe, loadCandles]);

  // Request Corridor Quote whenever CORRIDOR is selected + auto-refresh before expiry
  const fetchCorridorQuote = useCallback(async () => {
    setCorridorLoading(true);
    try {
      const res = await api.requestCorridorQuote(selectedSymbol, durationSec);
      setCorridorQuote(res.quote);
    } catch {
      setCorridorQuote(null);
    } finally {
      setCorridorLoading(false);
    }
  }, [selectedSymbol, durationSec]);

  useEffect(() => {
    if (direction !== 'CORRIDOR') return;
    void fetchCorridorQuote();
    const intervalMs = durationSec <= 30 ? 1300 : 2600;
    const t = window.setInterval(() => {
      void fetchCorridorQuote();
    }, intervalMs);
    return () => window.clearInterval(t);
  }, [direction, durationSec, selectedSymbol, fetchCorridorQuote]);

  // Resilient WebSocket connection with exponential backoff & auto-resync
  useEffect(() => {
    let cancelled = false;
    let attempt = 0;

    const connect = () => {
      if (cancelled) return;
      const uid = user?.id || getStoredUserId();
      const ws = new WebSocket(createWebSocketUrl(uid));
      wsRef.current = ws;

      ws.onopen = () => {
        attempt = 0;
        setWsConnected(true);
      };

      ws.onmessage = (evt) => {
        try {
          const msg = JSON.parse(evt.data);
          if (msg.op === 'pong' && typeof msg.ts === 'number') {
            const sentAt = lastPingSentAtRef.current;
            noteServerTime(msg.ts, Date.now(), sentAt ? Date.now() - sentAt : 0);
          }
          if (msg.ch === 'system:snapshot') {
            if (msg.system) setSystem(msg.system);
            if (Array.isArray(msg.ticks)) {
              const map: Record<string, MarketTick> = {};
              for (const t of msg.ticks as MarketTick[]) map[t.symbol] = t;
              setTicksMap((prev) => ({ ...prev, ...map }));
            }
            if (Array.isArray(msg.activeForecasts)) setActiveForecasts(msg.activeForecasts);
            if (typeof msg.balance === 'number') setBalance(msg.balance);
            if (typeof msg.lockedStake === 'number') setLockedStake(msg.lockedStake);
          } else if (msg.ch === 'quotes:tick' && msg.tick) {
            const tick = msg.tick as MarketTick;
            setTicksMap((prev) => ({ ...prev, [tick.symbol]: tick }));
          } else if (msg.ch === 'system:status' && msg.system) {
            setSystem(msg.system as SystemStatus);
          } else if (msg.ch === 'forecasts:self') {
            if (typeof msg.balanceAfter === 'number') setBalance(msg.balanceAfter);
            if (typeof msg.lockedStake === 'number') setLockedStake(msg.lockedStake);
            if (msg.event === 'FORECAST_OPENED' && msg.forecast) {
              setActiveForecasts((prev) => {
                if (prev.some((f) => f.id === msg.forecast.id)) return prev;
                return [msg.forecast, ...prev];
              });
              setLedgerCount((c) => c + 1);
            } else if (msg.event === 'FORECAST_SETTLED' && msg.forecast) {
              const f = msg.forecast as Forecast;
              setSettlementReviewQueue((queue) => queue.some((item) => item.id === f.id) ? queue : [...queue, f]);
              setActiveForecasts((prev) => prev.filter((item) => item.id !== f.id));
              void api.getHistory().then(setHistoryData).catch(() => {});
              setLedgerCount((c) => c + 1);
              if (f.status === 'WON') {
                haptic('win');
                pushLocalNotification(
                  'Опция · прогноз рассчитан',
                  `${f.symbol}: верно, +${f.netDelta} б.`,
                  `forecast-${f.id}`,
                );
                playSound('win', soundEnabledRef.current);
                notify(`Верный прогноз ${f.symbol}! Начислено +${f.netDelta} б.`, 'ok');
              } else if (f.status === 'LOST') {
                haptic('lose');
                pushLocalNotification(
                  'Опция · прогноз рассчитан',
                  `${f.symbol}: не оправдался (${f.netDelta} б.)`,
                  `forecast-${f.id}`,
                );
                playSound('loss', soundEnabledRef.current);
                notify(`Прогноз ${f.symbol} не оправдался (${f.netDelta} б.)`, 'err');
              } else if (f.status === 'VOIDED') {
                notify(
                  `Прогноз ${f.symbol} отменён (источник котировок недоступен) — возврат ${f.stake} б.`,
                  'info',
                );
              } else {
                notify(`Возврат по прогнозу ${f.symbol} (${f.stake} б.)`, 'info');
              }
            }
          } else if (msg.ch === 'signals:new' && msg.signal) {
            setSignals((prev) => [msg.signal as MarketSignal, ...prev].slice(0, 60));
          } else if (msg.ch === 'signals:updated') {
            void api.getSignals().then((r) => setSignals(r.signals)).catch(() => {});
          } else if (msg.ch === 'chat:thread') {
            if (msg.event === 'MESSAGE_NEW' && msg.message) {
              const m = msg.message as ChatMessage;
              setChatMessages((prev) => (prev.some((x) => x.id === m.id) ? prev : [...prev, m]));
              if (m.senderRole === 'MANAGER') {
                pushLocalNotification('Опция · сообщение руководителя', m.bodyText.slice(0, 120), 'chat-manager');
              }
              if (m.senderRole === 'MANAGER' && activeTabRef.current !== 'chat') {
                playSound('chat', soundEnabledRef.current);
                notify('Новое сообщение от руководителя в Чате', 'info');
              }
            } else if (msg.event === 'MESSAGES_READ') {
              void api.getChatMessages().then((r) => setChatMessages(r.messages)).catch(() => {});
            }
          } else if (msg.ch === 'account:status' && msg.user) {
            setUser(msg.user as UserAccount);
          }
        } catch {
          // ignore malformed messages
        }
      };

      ws.onclose = () => {
        setWsConnected(false);
        if (cancelled) return;
        const delay = Math.min(30_000, 1000 * Math.pow(2, attempt++));
        reconnectTimerRef.current = window.setTimeout(connect, delay);
      };

      ws.onerror = () => {
        ws.close();
      };
    };

    connect();
    const pingTimer = window.setInterval(() => {
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        lastPingSentAtRef.current = Date.now();
        wsRef.current.send(JSON.stringify({ op: 'ping' }));
      }
    }, 15_000);

    return () => {
      cancelled = true;
      window.clearInterval(pingTimer);
      if (reconnectTimerRef.current) window.clearTimeout(reconnectTimerRef.current);
      wsRef.current?.close();
    };
  }, [user?.id, notify, connectionRevision]);

  useEffect(() => {
    for (const symbol of Object.keys(ticksMap)) {
      const mid = ticksMap[symbol]?.mid;
      if (typeof mid === 'number') tickSamplerRef.current.add(symbol, mid);
    }
  }, [ticksMap]);

  // Раз в 2 с отдаём накопленное в состояние: спарклайны не должны
  // перерисовываться на каждом тике, но и «застывать» не имеют права.
  useEffect(() => {
    const timer = window.setInterval(() => {
      const next = tickSamplerRef.current.takeIfDirty();
      if (next) setTickSamples(next);
    }, 2000);
    return () => window.clearInterval(timer);
  }, []);

  const enrichedInstruments: InstrumentWithTick[] = useMemo(() => {
    return instruments.map((inst) => ({
      ...inst,
      tick: ticksMap[inst.symbol] || inst.tick,
    }));
  }, [instruments, ticksMap]);

  const activeInstrument = useMemo(
    () => enrichedInstruments.find((i) => i.symbol === selectedSymbol) || enrichedInstruments[0],
    [enrichedInstruments, selectedSymbol],
  );
  const activeTick = activeInstrument?.tick || null;

  // Тик пришёл — поток живой. Метка в ref: на каждом тике не нужен рендер.
  useEffect(() => {
    if (Object.keys(ticksMap).length === 0) return;
    lastFeedAtRef.current = Date.now();
  }, [ticksMap]);

  // Раз в секунду пересчитываем «возраст» последней котировки и слушаем сеть.
  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    const onOnline = () => setDeviceOffline(false);
    const onOffline = () => setDeviceOffline(true);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  // Одно место правды: баннеры и блокировка кнопки читают одно состояние.
  const feed = useMemo(
    () =>
      feedState({
        deviceOnline: !deviceOffline,
        wsConnected,
        lastTickAt: lastFeedAtRef.current,
        now: nowMs,
      }),
    [deviceOffline, wsConnected, nowMs],
  );

  const forecastDisabledReason = useMemo(() => {
    if (appMode === 'REAL_STUB') return 'Реальный режим — заглушка';
    if (feed.reason) return feed.reason;
    if (user?.status === 'BLOCKED') return 'Аккаунт заблокирован';
    if (system?.forceClosed || activeTick?.status === 'CLOSED') return 'Рынок закрыт';
    if (system?.forceStale || activeTick?.status === 'STALE') return 'Котировки задерживаются';
    return null;
  }, [
    appMode,
    feed.reason,
    user?.status,
    system?.forceClosed,
    system?.forceStale,
    activeTick?.status,
  ]);

  const handleChangeAppMode = useCallback(
    (next: AppMode) => {
      if (next === appMode) return;
      setAppMode(next);
      if (next === 'REAL_STUB') {
        notify('Реальный режим: заглушка (ничего не делает)', 'info');
      } else {
        notify('Включён учебный режим · виртуальные баллы', 'ok');
      }
    },
    [appMode, notify],
  );

  const handleChangeMenuLayout = useCallback(
    (next: MenuLayout) => {
      if (next === menuLayout) return;
      setMenuLayout(next);
      notify(
        next === 'drawer' ? 'Нижнее меню скрыто — навигация через ☰' : 'Нижнее меню включено',
        'info',
      );
    },
    [menuLayout, notify],
  );

  const handleToggleFavorite = useCallback((sym: string) => {
    setFavorites((prev) => {
      const next = prev.includes(sym) ? prev.filter((s) => s !== sym) : [...prev, sym];
      localStorage.setItem('opciya_favorites', JSON.stringify(next));
      return next;
    });
  }, []);

  const handleToggleSound = useCallback(() => {
    setSoundEnabled((prev) => {
      const next = !prev;
      localStorage.setItem('opciya_sound', next ? '1' : '0');
      if (next) playSound('open', true);
      return next;
    });
  }, []);

  const handleToggleRequireConfirm = useCallback(() => {
    setRequireConfirm((prev) => {
      const next = !prev;
      localStorage.setItem('opciya_confirm', next ? '1' : '0');
      notify(next ? 'Окно подтверждения прогноза включено' : 'Включён быстрый прогноз в 1 тап', 'info');
      return next;
    });
  }, [notify]);

  const handleToggleWatchlist = useCallback(() => {
    setShowWatchlist((prev) => {
      const next = !prev;
      localStorage.setItem('opciya_watchlist', next ? '1' : '0');
      return next;
    });
  }, []);

  const handleToggleTheme = useCallback(() => {
    setTheme((prev) => {
      const next = prev === 'dark' ? 'light' : 'dark';
      localStorage.setItem('opciya_theme', next);
      notify(next === 'light' ? 'Включена светлая (дневная) тема' : 'Включена тёмная AMOLED-тема', 'info');
      return next;
    });
  }, [notify]);

  const handleAddLevel = useCallback(
    (price: number, withAlert: boolean) => {
      const curPrice = ticksMap[selectedSymbol]?.mid ?? price;
      const lvl: PriceLevel = {
        id: uuidv4(),
        symbol: selectedSymbol,
        price,
        alertEnabled: withAlert,
        triggered: false,
        initialSide: curPrice >= price ? 'above' : 'below',
      };
      setPriceLevels((prev) => {
        const next = [lvl, ...prev].slice(0, 30);
        localStorage.setItem('opciya_levels', JSON.stringify(next));
        return next;
      });
      notify(
        withAlert
          ? `🔔 Алерт ${selectedSymbol} установлен на ${price}`
          : `Уровень ${selectedSymbol} добавлен на ${price}`,
        'ok',
      );
    },
    [selectedSymbol, ticksMap, notify],
  );

  const handleToggleLevelAlert = useCallback((id: string) => {
    setPriceLevels((prev) => {
      const next = prev.map((l) =>
        l.id === id ? { ...l, alertEnabled: !l.alertEnabled, triggered: false } : l,
      );
      localStorage.setItem('opciya_levels', JSON.stringify(next));
      return next;
    });
  }, []);

  const handleRemoveLevel = useCallback((id: string) => {
    setPriceLevels((prev) => {
      const next = prev.filter((l) => l.id !== id);
      localStorage.setItem('opciya_levels', JSON.stringify(next));
      return next;
    });
  }, []);

  // Monitor live ticks against active price alerts
  useEffect(() => {
    if (priceLevels.length === 0) return;
    let changed = false;
    const triggeredLabels: string[] = [];

    const next = priceLevels.map((lvl) => {
      if (!lvl.alertEnabled || lvl.triggered) return lvl;
      const t = ticksMap[lvl.symbol];
      if (!t) return lvl;
      const crossed =
        (lvl.initialSide === 'below' && t.mid >= lvl.price) ||
        (lvl.initialSide === 'above' && t.mid <= lvl.price);
      if (crossed) {
        changed = true;
        const inst = instruments.find((i) => i.symbol === lvl.symbol);
        const dec = inst?.decimals ?? 4;
        triggeredLabels.push(`${lvl.symbol} достиг ${lvl.price.toFixed(dec)}`);
        return { ...lvl, triggered: true };
      }
      return lvl;
    });

    if (changed) {
      setPriceLevels(next);
      localStorage.setItem('opciya_levels', JSON.stringify(next));
      playSound('win', soundEnabledRef.current);
      for (const lbl of triggeredLabels) {
        notify(`🔔 Ценовой алерт: ${lbl}`, 'ok');
      }
    }
  }, [ticksMap, priceLevels, instruments, notify]);

  const handleSavePin = useCallback(
    (hash: string) => {
      writePinHash(hash);
      setPinHash(hash);
      setPinSetupOpen(false);
      notify('PIN-код установлен (хранится в виде хэша)', 'ok');
    },
    [notify],
  );

  const handleClearPin = useCallback(() => {
    clearPinHash();
    setPinHash(null);
    setPinLocked(false);
    notify('PIN-блокировка отключена', 'info');
  }, [notify]);

  // Миграция старого открытого PIN (opciya_pin) в хэш
  useEffect(() => {
    void migrateLegacyPin().then((hash) => {
      if (hash) {
        setPinHash(hash);
        if (!readPinHash()) setPinLocked(true);
      }
    });
  }, []);

  // Автоблокировка при возврате в приложение после долгого сворачивания.
  // Порог 30 с нужен, чтобы не блокировать экран при выборе фото в чате.
  useEffect(() => {
    let hiddenAt = 0;
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        hiddenAt = Date.now();
        return;
      }
      if (hiddenAt && Date.now() - hiddenAt > 30_000 && readPinHash()) {
        setPinLocked(true);
      }
      hiddenAt = 0;
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);

  // Сохранение очереди чата
  useEffect(() => {
    try {
      localStorage.setItem('opciya_chat_queue', JSON.stringify(chatOfflineQueue));
    } catch {
      // переполнение квоты (например, крупные вложения) — очередь продолжит жить в памяти
    }
  }, [chatOfflineQueue]);

  const handleChangeDailyRiskLimit = useCallback(
    (val: number | null) => {
      setDailyRiskLimit(val);
      if (val === null) localStorage.removeItem('opciya_risk_limit');
      else localStorage.setItem('opciya_risk_limit', String(val));
      notify(
        val === null
          ? 'Учебный дневной стоп-лимит отключён'
          : `Установлен учебный дневной стоп-лимит −${val.toLocaleString('ru-RU')} б.`,
        'info',
      );
    },
    [notify],
  );

  const handleRevokeOtherSessions = useCallback(async () => {
    try {
      const res = await api.revokeOtherSessions();
      setSessions(res.sessions);
      notify(
        res.revokedCount > 0
          ? `Завершено других сессий: ${res.revokedCount}`
          : 'Других активных сессий нет',
        'ok',
      );
    } catch (err) {
      notify((err as Error).message, 'err');
    }
  }, [notify]);

  const handleInstallPwa = useCallback(async () => {
    if (deferredInstallPrompt) {
      await deferredInstallPrompt.prompt();
      const choice = await deferredInstallPrompt.userChoice;
      if (choice.outcome === 'accepted') {
        notify('Приложение «Опция» устанавливается на устройство!', 'ok');
      }
      setDeferredInstallPrompt(null);
    } else {
      notify(
        'В Chrome на Android: нажмите ⋮ (вверху справа) → «Установить приложение» / «На главный экран»',
        'info',
      );
    }
  }, [deferredInstallPrompt, notify]);

  const todayNetPoints = useMemo(() => {
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);
    const cutoff = startOfDay.getTime();
    return (
      Math.round(
        historyData.forecasts
          .filter((f) => (f.settledAt || f.openedAt) >= cutoff)
          .reduce((acc, f) => acc + f.netDelta, 0) * 100,
      ) / 100
    );
  }, [historyData.forecasts]);

  const handleSubmitForecast = async (
    stake: number,
    meta?: { tag?: ForecastTag | null; note?: string | null },
  ) => {
    if (submitting || appMode === 'REAL_STUB') return;
    setSubmitting(true);
    try {
      const res = await api.placeForecast({
        clientRequestId: uuidv4(),
        symbol: selectedSymbol,
        direction,
        durationSec,
        stake,
        quoteId: direction === 'CORRIDOR' ? corridorQuote?.quoteId : undefined,
        tag: meta?.tag ?? null,
        note: meta?.note ?? null,
      });
      setBalance(res.balance);
      setLockedStake(res.lockedStake);
      if (firstRunGuideOpen) dismissFirstRunGuide();
      haptic('open');
      playSound('open', soundEnabledRef.current);
      notify(
        `Прогноз открыт: ${selectedSymbol} · ${
          direction === 'HIGHER' ? 'Выше' : direction === 'LOWER' ? 'Ниже' : 'Коридор'
        } (${stake} б.)`,
        'info',
      );
      if (direction === 'CORRIDOR') {
        void fetchCorridorQuote();
      }
    } catch (err) {
      const e = err as Error & { code?: string };
      haptic('error');
      notify(e.message, 'err');
      if (e.code === 'QUOTE_SLIPPAGE' || e.code === 'QUOTE_EXPIRED') {
        void fetchCorridorQuote();
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleSwitchFeedMode = async () => {
    const next: FeedMode = system?.feedMode === 'DEMO_SIM' ? 'LIVE_FREE' : 'DEMO_SIM';
    try {
      const res = await api.setSystemMode({ feedMode: next });
      setSystem(res.system);
      notify(
        next === 'DEMO_SIM'
          ? 'Включён тестовый поток (1 тик/с) для быстрой проверки прогнозов'
          : 'Включены бесплатные реальные котировки (Kraken / ECB / GoldAPI)',
        'info',
      );
    } catch (err) {
      notify((err as Error).message, 'err');
    }
  };

  const handleChangeSystemMode = async (opts: {
    feedMode?: FeedMode;
    forceStale?: boolean;
    forceClosed?: boolean;
  }) => {
    try {
      const res = await api.setSystemMode(opts);
      setSystem(res.system);
    } catch (err) {
      notify((err as Error).message, 'err');
    }
  };

  // Авто-фолбэк источника котировок: сообщаем пользователю один раз на переход
  const prevAutoFallbackRef = useRef(false);
  useEffect(() => {
    const auto = Boolean(system?.autoFallback);
    if (auto && !prevAutoFallbackRef.current) {
      notify('Живой фид недоступен — включён демо-поток (симуляция котировок)', 'info');
      void api
        .getActiveForecasts()
        .then((r) => setActiveForecasts(r.forecasts))
        .catch(() => {});
    }
    prevAutoFallbackRef.current = auto;
  }, [system?.autoFallback, notify]);

  const handleResetBalance = async () => {
    try {
      const res = await api.resetBalance();
      setBalance(res.balance);
      setLedgerCount((c) => c + 1);
      notify(res.message, 'ok');
      void api.getHistory().then(setHistoryData).catch(() => {});
    } catch (err) {
      notify((err as Error).message, 'err');
    }
  };

  const handleSendChat = async (bodyText: string, attachment: ChatAttachment | null) => {
    const res = await api.sendChatMessage({
      bodyText,
      clientMsgId: uuidv4(),
      attachment,
    });
    setChatMessages((prev) =>
      prev.some((m) => m.id === res.message.id) ? prev : [...prev, res.message],
    );
  };

  const handleMarkChatRead = useCallback(() => {
    void api.markChatRead().catch(() => {});
    setChatMessages((prev) =>
      prev.map((m) => (m.senderRole === 'MANAGER' ? { ...m, status: 'READ' } : m)),
    );
  }, []);

  const unreadChatCount = useMemo(
    () => chatMessages.filter((m) => m.senderRole === 'MANAGER' && m.status !== 'READ').length,
    [chatMessages],
  );

  const pendingSignalCount = useMemo(
    () => signals.filter((s) => s.outcome === 'PENDING').length,
    [signals],
  );

  const handleOpenSignalOnChart = (sym: string, durSec: number, dir: Direction) => {
    setSelectedSymbol(sym);
    setDurationSec(durSec);
    setDirection(dir);
    setActiveTab('chart');
    notify(`Открыт ${sym} · проверьте условия и подтвердите прогноз вручную`, 'info');
  };

  return (
    <div
      className={`premium-app-root min-h-screen bg-[#060B16] flex flex-col items-center justify-start sm:py-3 ${
        theme === 'light' ? 'theme-light' : ''
      }`}
    >
      <Backdrop variant="client" />
      {!splashDone && <Splash variant="client" onDone={() => setSplashDone(true)} />}



      {/* Subtle Desktop-only Viewport Switcher (Android Mobile Frame vs Full Width) */}
      <div className="hidden sm:flex items-center justify-between w-full max-w-[430px] mb-2 px-1 text-[11px] text-slate-400">
        <div className="flex items-center gap-1.5">
          <span className="inline-block w-2 h-2 rounded-full bg-emerald-400" />
          <span className="font-semibold text-slate-300">Опция · Android PWA (Этап 1)</span>
        </div>
        <button
          type="button"
          onClick={() => setAndroidFrame((v) => !v)}
          className="flex items-center gap-1 px-2 py-1 rounded-lg bg-[#131C31] hover:bg-[#1B2640] border border-slate-700 text-slate-300 cursor-pointer"
        >
          {androidFrame ? (
            <>
              <Monitor className="w-3 h-3" /> Широкий экран
            </>
          ) : (
            <>
              <Smartphone className="w-3 h-3" /> Вид Android
            </>
          )}
        </button>
      </div>

      {/* Main Mobile App Container */}
      <div
        className={`premium-app-frame relative z-[1] w-full flex flex-col bg-[#0B1120]/88 backdrop-blur-[3px] text-slate-100 min-h-screen sm:min-h-[820px] ${
          androidFrame
            ? 'max-w-[430px] sm:rounded-[28px] sm:border sm:border-slate-700/80 sm:shadow-2xl sm:shadow-black/80 sm:overflow-hidden'
            : 'max-w-[960px] xl:max-w-[1280px] sm:rounded-2xl sm:border sm:border-slate-800 sm:overflow-hidden'
        }`}
      >
        <TopBar
          instruments={enrichedInstruments}
          tickSamples={tickSamples}
          selectedSymbol={selectedSymbol}
          onSelectSymbol={setSelectedSymbol}
          favorites={favorites}
          onToggleFavorite={handleToggleFavorite}
          showWatchlist={showWatchlist}
          balance={balance}
          lockedStake={lockedStake}
          wsConnected={wsConnected}
          feedSilent={feed.silent}
          deviceOffline={deviceOffline}
          system={system}
          user={user}
          onRetryConnection={retryMarketData}
          onSwitchFeedMode={handleSwitchFeedMode}
          appMode={appMode}
          onChangeAppMode={handleChangeAppMode}
          menuOpen={menuOpen}
          onToggleMenu={() => setMenuOpen((v) => !v)}
        />

        <main className="flex-1 overflow-y-auto">
          {/* Заголовок для скринридера: визуально его заменяет шапка, но h1 нужен
              на странице (v3.34), и он должен быть внутри landmark-области. */}
          <h1 className="sr-only">Опция</h1>
          {firstRunGuideOpen && activeTab === 'chart' && (
            <FirstRunGuide
              onDismiss={dismissFirstRunGuide}
              onOpenHistory={openHistoryFromFirstRun}
            />
          )}
          {activeTab === 'chart' && (
            <div
              className={`pb-2 ${
                androidFrame
                  ? ''
                  : 'lg:grid lg:grid-cols-[minmax(0,1fr)_360px] xl:grid-cols-[minmax(0,1fr)_400px] lg:items-start lg:gap-3 lg:px-1.5'
              }`}
            >
              <div className="min-w-0">
              <ActiveForecasts
                forecasts={activeForecasts}
                instruments={enrichedInstruments}
                ticksMap={ticksMap}
                onSelectSymbol={setSelectedSymbol}
              />

              <PriceChart
                symbol={selectedSymbol}
                decimals={activeInstrument?.decimals ?? 5}
                candles={candles}
                latestTick={activeTick}
                timeframe={timeframe}
                onChangeTimeframe={setTimeframe}
                corridorPreview={corridorQuote}
                showCorridorOverlay={direction === 'CORRIDOR'}
                activeForecasts={activeForecasts}
                settledForecasts={historyData.forecasts}
                levels={priceLevels}
                onAddLevel={handleAddLevel}
                onToggleLevelAlert={handleToggleLevelAlert}
                onRemoveLevel={handleRemoveLevel}
                theme={theme}
              />

              </div>

              <div className={androidFrame ? '' : 'lg:sticky lg:top-2'}>
              <ForecastPanel
                symbol={selectedSymbol}
                decimals={activeInstrument?.decimals ?? 5}
                payoutK={activeInstrument?.payoutK ?? DEFAULT_PAYOUT_K}
                balance={balance}
                latestTick={activeTick}
                disabledReason={forecastDisabledReason}
                direction={direction}
                onChangeDirection={setDirection}
                durationSec={durationSec}
                onChangeDuration={setDurationSec}
                corridorQuote={corridorQuote}
                corridorLoading={corridorLoading}
                onRefreshCorridor={fetchCorridorQuote}
                submitting={submitting}
                onSubmitForecast={handleSubmitForecast}
                requireConfirm={requireConfirm}
                dailyRiskLimit={dailyRiskLimit}
                todayNetPoints={todayNetPoints}
              />
              </div>
            </div>
          )}

          {activeTab === 'signals' && (
            <SignalsView
              signals={signals}
              instruments={enrichedInstruments}
              onOpenOnChart={handleOpenSignalOnChart}
            />
          )}

          {activeTab === 'history' && (
            <HistoryView
              forecasts={historyData.forecasts}
              summary={historyData.summary}
              equityCurve={historyData.equityCurve}
              instruments={enrichedInstruments}
              ledgerCount={ledgerCount}
              onForecastUpdated={applyForecastUpdate}
            />
          )}

          {activeTab === 'chat' && (
            <ChatView
              messages={chatMessages}
              userId={user?.id || getStoredUserId()}
              wsConnected={wsConnected}
              onSendMessage={handleSendChat}
              onMarkRead={handleMarkChatRead}
              offlineQueue={chatOfflineQueue}
              setOfflineQueue={setChatOfflineQueue}
            />
          )}

          {activeTab === 'cabinet' && (
            <CabinetView
              user={user}
              balance={balance}
              lockedStake={lockedStake}
              ledgerCount={ledgerCount}
              sessions={sessions}
              system={system}
              appMode={appMode}
              onChangeAppMode={handleChangeAppMode}
              menuLayout={menuLayout}
              onChangeMenuLayout={handleChangeMenuLayout}
              soundEnabled={soundEnabled}
              onToggleSound={handleToggleSound}
              requireConfirm={requireConfirm}
              onToggleRequireConfirm={handleToggleRequireConfirm}
              showWatchlist={showWatchlist}
              onToggleWatchlist={handleToggleWatchlist}
              theme={theme}
              onToggleTheme={handleToggleTheme}
              hasPin={Boolean(pinHash)}
              onSetupPin={() => setPinSetupOpen(true)}
              onLockNow={() => setPinLocked(true)}
              onClearPin={handleClearPin}
              onOpenEducation={() => setEducationOpen(true)}
              dailyRiskLimit={dailyRiskLimit}
              onChangeDailyRiskLimit={handleChangeDailyRiskLimit}
              onRevokeOtherSessions={handleRevokeOtherSessions}
              canInstallPwa={Boolean(deferredInstallPrompt)}
              onInstallPwa={() => void handleInstallPwa()}
              onResetBalance={handleResetBalance}
              onChangeSystemMode={handleChangeSystemMode}
              onUserUpdated={setUser}
              onNotify={notify}
            />
          )}
        </main>

        {menuLayout === 'bottom' && (
          <BottomNav
            activeTab={activeTab}
            onChangeTab={setActiveTab}
            activeForecastCount={activeForecasts.length}
            unreadChatCount={unreadChatCount}
            pendingSignalCount={pendingSignalCount}
          />
        )}

        <MenuDrawer
          open={menuOpen}
          onClose={() => setMenuOpen(false)}
          activeTab={activeTab}
          onChangeTab={setActiveTab}
          appMode={appMode}
          onChangeAppMode={handleChangeAppMode}
          menuLayout={menuLayout}
          onChangeMenuLayout={handleChangeMenuLayout}
          soundEnabled={soundEnabled}
          onToggleSound={handleToggleSound}
          requireConfirm={requireConfirm}
          onToggleRequireConfirm={handleToggleRequireConfirm}
          showWatchlist={showWatchlist}
          onToggleWatchlist={handleToggleWatchlist}
          theme={theme}
          onToggleTheme={handleToggleTheme}
          hasPin={Boolean(pinHash)}
          onOpenPin={() => {
            if (pinHash) setPinLocked(true);
            else setPinSetupOpen(true);
          }}
          onOpenEducation={() => setEducationOpen(true)}
          canInstallPwa={Boolean(deferredInstallPrompt)}
          onInstallPwa={() => void handleInstallPwa()}
          balance={balance}
          activeForecastCount={activeForecasts.length}
          pendingSignalCount={pendingSignalCount}
          unreadChatCount={unreadChatCount}
        />

        <EducationModal
          open={educationOpen}
          onClose={() => setEducationOpen(false)}
        />

        {pinSetupOpen && (
          <PinLockOverlay
            mode="setup"
            onPinSet={handleSavePin}
            onCancel={() => setPinSetupOpen(false)}
          />
        )}

        {pinLocked && pinHash && (
          <PinLockOverlay
            mode="unlock"
            expectedHash={pinHash}
            onUnlocked={() => setPinLocked(false)}
            onResetPin={handleClearPin}
          />
        )}
      </div>

      <UpdateBanner open={updateAvailable} onApply={applyUpdate} onDismiss={dismissUpdate} />

      <ToastLayer toasts={toasts} />

      {settlementReviewQueue[0] && (
        <SettlementReview
          forecast={settlementReviewQueue[0]}
          decimals={enrichedInstruments.find((instrument) => instrument.symbol === settlementReviewQueue[0].symbol)?.decimals ?? 5}
          onSave={saveForecastReflection}
          onClose={closeSettlementReview}
        />
      )}

      {!onboarded && (
        <OnboardingModal
          onComplete={(u, bal, locked) => {
            setUser(u);
            setBalance(bal);
            setLockedStake(locked);
            setOnboarded(true);
          }}
        />
      )}
    </div>
  );
};
