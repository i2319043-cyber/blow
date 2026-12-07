export type Direction = 'HIGHER' | 'LOWER' | 'CORRIDOR';
export type ForecastStatus = 'OPEN' | 'SETTLING' | 'WON' | 'LOST' | 'REFUNDED' | 'VOIDED';
export type FeedMode = 'LIVE_FREE' | 'DEMO_SIM';
export type InstrumentFeedStatus = 'ONLINE' | 'STALE' | 'CLOSED';
export type UserRole = 'USER' | 'MANAGER';
export type UserStatus = 'ACTIVE' | 'BLOCKED';
export type LedgerOpType =
  | 'INITIAL_GRANT'
  | 'DEBIT_STAKE'
  | 'CREDIT_PAYOUT'
  | 'REFUND_STAKE'
  | 'BALANCE_RESET'
  | 'MANAGER_CREDIT'
  | 'MANAGER_DEBIT';

export interface InstrumentConfig {
  symbol: string;
  label: string;
  assetClass: 'FX' | 'METAL' | 'CRYPTO';
  sourceLabel: string;
  /**
   * Частота обновления источника:
   * STREAM — поток котировок, POLL_20S — опрос раз в 20 с, DAILY — дневной референс.
   */
  refreshCadence?: 'STREAM' | 'POLL_20S' | 'DAILY';
  decimals: number;
  tickSize: number;
  pipSize: number;
  payoutK: number;
  corridorEnabled: boolean;
  krakenSymbol?: string;
  krakenRestPair?: string;
  basePrice: number;
  baseSpread: number;
  baseVol1m: number;
}

export interface MarketTick {
  tickId: number;
  symbol: string;
  ts: number; // UTC ms
  bid: number;
  ask: number;
  mid: number;
  spread: number;
  source: string;
  status: InstrumentFeedStatus;
  changePct24h: number;
}

export interface Candle {
  time: number; // UTC seconds (start of bucket)
  open: number;
  high: number;
  low: number;
  close: number;
  closed: boolean;
}

export interface CorridorQuote {
  quoteId: string;
  symbol: string;
  durationSec: number;
  p0: number;
  lower: number;
  upper: number;
  halfWidthPips: number;
  sigmaT: number;
  qVal: number;
  /** Откуда взята квантиль: калибровка по истории или гауссов fallback */
  qSource?: 'CALIBRATED' | 'GAUSS_DEFAULT';
  /** Версия таблицы калибровки (для аудита) */
  quantileVersion?: string;
  /** Какой короткий контур применён для сроков ≤ 1 мин (ТЗ п.2.4.4) */
  contour?: '5s' | '15s' | null;
  algoVersion: string;
  createdAt: number;
  expiresAt: number;
  ttlMs: number;
  available: boolean;
  unavailableReason?: string;
}

/** Теги дневника прогнозов (необязательная причина входа) */
export const FORECAST_TAGS = [
  { code: 'SIGNAL', label: 'По сигналу' },
  { code: 'TREND', label: 'Тренд' },
  { code: 'LEVEL', label: 'Уровень S/R' },
  { code: 'RANGE', label: 'Коридор/флэт' },
  { code: 'TEST', label: 'Тест' },
] as const;

export type ForecastTag = (typeof FORECAST_TAGS)[number]['code'];

export interface Forecast {
  id: string;
  clientRequestId: string;
  userId: string;
  symbol: string;
  direction: Direction;
  stake: number;
  payoutK: number;
  durationSec: number;
  p0: number;
  lowerBound: number | null;
  upperBound: number | null;
  entryTickId: number;
  openedAt: number;
  expiresAt: number;
  pEnd: number | null;
  settlementTickId: number | null;
  settledAt: number | null;
  status: ForecastStatus;
  payoutAmount: number;
  netDelta: number;
  feedMode: FeedMode;
  algoVersion?: string;
  /** Причина входа из дневника прогнозов */
  tag?: ForecastTag | null;
  /** Короткая заметка к прогнозу */
  note?: string | null;
  /** Необязательная рефлексия после расчёта прогноза */
  reflection?: string | null;
  reflectionAt?: number | null;
}

export interface LedgerEntry {
  id: number;
  userId: string;
  opType: LedgerOpType;
  delta: number;
  balanceAfter: number;
  refForecastId: string | null;
  idempotencyKey: string;
  note: string;
  createdAt: number;
}

export interface SignalStats {
  strategyCode: string;
  strategyVersion: string;
  symbol: string;
  durationSec: number;
  total: number;
  wins: number;
  losses: number;
  refunds: number;
  enoughData: boolean; // N >= 50
  minSampleRequired: number;
  winRatePct: number | null;
  wilsonLowPct: number | null;
  wilsonHighPct: number | null;
  breakevenPct: number;
  periodLabel: string;
}

export interface MarketSignal {
  id: string;
  strategyCode: 'TREND_UP_V1' | 'TREND_DOWN_V1' | 'MEAN_REV_V1' | 'RANGE_FLAT_V1';
  strategyName: string;
  strategyVersion: string;
  symbol: string;
  direction: Direction;
  durationSec: number;
  timeframe: string;
  entryPrice: number;
  lowerBound: number | null;
  upperBound: number | null;
  reasonText: string;
  indicators: Record<string, number>;
  publishedAt: number;
  ttlUntil: number;
  expiresAt: number;
  outcome: 'PENDING' | 'WON' | 'LOST' | 'REFUNDED' | 'VOIDED';
  pEnd: number | null;
  stats: SignalStats;
}

export interface ChatAttachment {
  id: string;
  mimeType: string;
  sizeBytes: number;
  dataUrl: string;
  exifStripped: boolean;
}

/** Неотправленное сообщение чата (офлайн-очередь, переживает перезапуск PWA) */
export interface OfflineChatItem {
  localId: string;
  bodyText: string;
  attachment: ChatAttachment | null;
  createdAt: number;
}

export interface ChatMessage {
  id: string;
  threadUserId: string;
  senderId: string;
  senderRole: UserRole;
  senderName: string;
  bodyText: string;
  clientMsgId: string;
  attachment: ChatAttachment | null;
  status: 'SENT' | 'DELIVERED' | 'READ';
  createdAt: number;
  readAt: number | null;
}

export interface UserSession {
  id: string;
  deviceName: string;
  ip: string;
  createdAt: number;
  lastSeenAt: number;
  current: boolean;
}

export interface UserAccount {
  id: string;
  displayName: string;
  contact: string;
  role: UserRole;
  status: UserStatus;
  blockReason: string | null;
  consent152FzAt: number;
  eduModeAcceptedAt: number;
  createdAt: number;
  /** Логин для входа (v3.17). null — учётная запись без пароля (legacy/демо). */
  login?: string | null;
  /** Время удаления аккаунта пользователем; данные анонимизированы. */
  deletedAt?: number | null;
  /** Код инвайта, по которому зарегистрирован (для аудита руководителя). */
  inviteCode?: string | null;
  /** scrypt-хеш пароля (v3.17). В клиентские ответы не попадает (см. sanitizeUser). */
  passwordHash?: string | null;
}

export interface AdminAuditEntry {
  id: number;
  actorId: string;
  actorName: string;
  actionType: 'USER_BLOCK' | 'USER_UNBLOCK' | 'VIEW_PROFILE' | 'CHAT_REPLY' | 'INVITE_CREATED' | 'INVITE_REVOKED' | 'BALANCE_ADJUSTMENT';
  targetUserId: string;
  reason: string;
  createdAt: number;
}

/**
 * Web Push (v3.19). Темы разделены, чтобы «ответы руководителя» можно было
 * оставить, а служебные уведомления — выключить.
 */
export type PushTopic = 'chat' | 'security' | 'system';

/** Метаданные подписи без секретов: endpoint и ключи клиенту не возвращаются. */
export interface PushSubscriptionInfo {
  id: string;
  createdAt: number;
  lastSuccessAt: number;
  failCount: number;
  topics: Record<PushTopic, boolean>;
  userAgent: string;
}

export interface PushConfigResponse {
  enabled: boolean;
  publicKey: string;
  ephemeral: boolean;
  topics: PushTopic[];
  reason?: string;
}

export interface PushDeliveryResult {
  sent: number;
  failed: number;
  removed: number;
  skipped?: 'DISABLED' | 'NO_SUBSCRIPTIONS' | 'TOPIC_OFF';
}

/** Ветка чата в списке руководителя (v3.20). */
export interface ManagerChatThread {
  userId: string;
  displayName: string;
  status: UserStatus;
  lastMessageAt: number;
  lastMessagePreview: string;
  lastSenderRole: UserRole;
  unreadForManager: number;
  total: number;
}

/** Сводка пользователя для списка в Приложении №2 (v3.20). */
export interface ManagerUserSummary extends Omit<UserAccount, 'passwordHash'> {
  balance: number;
  lockedStake: number;
  activeCount: number;
  historyCount: number;
  /** Последний успешный вход или обновление сессии; наружу не передаются IP и deviceName. */
  lastSeenAt?: number | null;
}

/** Карточка пользователя: баланс, сверка ledger, история, блокировки. */
export interface ManagerUserOverview {
  user: Omit<UserAccount, 'passwordHash'>;
  balance: number;
  ledgerReconciliationSum: number;
  ledgerIntegrityOk: boolean;
  lockedStake: number;
  activeForecasts: Forecast[];
  recentHistory: Forecast[];
  stats: {
    totalForecasts: number;
    winRatePct: number | null;
    resetsCount: number;
  };
  apiContractNote?: string;
}

/** Устройство APK с FCM-токеном (v3.22): токен наружу не отдаётся. */
export interface FcmDeviceInfo {
  platform: string;
  deviceName: string;
  createdAt: number;
  lastSuccessAt: number;
  failCount: number;
}

/** Что вернул /push/test по каналам. */
export interface PushTestResponse {
  delivery: PushDeliveryResult;
  devices: number;
  fcmDelivery?: { sent: number; failed: number; received?: number; removed: number; skipped?: string };
  fcmDevices?: number;
}

/** Инвайт-код в интерфейсе руководителя (v3.19). */
export interface ManagerInvite {
  code: string;
  note: string;
  createdAt: number;
  createdBy: string;
  /** 0 — бессрочный */
  expiresAt: number;
  maxUses: number;
  uses: number;
  usedBy: string[];
  usedAt: number | null;
  revokedAt: number | null;
  revokedBy: string | null;
  status: 'ACTIVE' | 'USED' | 'EXPIRED' | 'REVOKED';
}

export interface SystemStatus {
  /** Номер текущего запуска сервера (сквозная нумерация тиков) */
  bootSeq?: number;
  feedMode: FeedMode;
  krakenConnected: boolean;
  forceStale: boolean;
  forceClosed: boolean;
  /** Сервер сам перешёл на демо-поток: живой фид недоступен */
  autoFallback?: boolean;
  /** Возраст последнего тика по всем инструментам, мс (индикатор живости фида) */
  lastTickAgeMs?: number;
  /** Порог, после которого тик считается задержанным, мс */
  tickStaleAfterMs?: number;
  /** Сколько аномальных выбросов цены отброшено Spike Filter'ом */
  spikesFiltered?: number;
  /** Сессия FX/металлов (BTC торгуется круглосуточно) */
  fxSession?: 'OPEN' | 'CLOSED' | 'ROLLOVER';
  /** Ближайшее открытие рынка FX, мс */
  nextFxOpenAt?: number;
  serverTimeUtc: number;
  freeSourcesSummary: string;
}

export const DURATION_OPTIONS: { sec: number; label: string; short: string }[] = [
  { sec: 30, label: '30 сек', short: '30с' },
  { sec: 60, label: '1 мин', short: '1м' },
  { sec: 180, label: '3 мин', short: '3м' },
  { sec: 300, label: '5 мин', short: '5м' },
  { sec: 900, label: '15 мин', short: '15м' },
  { sec: 1800, label: '30 мин', short: '30м' },
  { sec: 3600, label: '1 час', short: '1ч' },
  { sec: 7200, label: '2 часа', short: '2ч' },
  { sec: 14400, label: '4 часа', short: '4ч' },
  { sec: 21600, label: '6 часов', short: '6ч' },
];

export const INITIAL_VIRTUAL_BALANCE = 10000;
export const DEFAULT_PAYOUT_K = 0.8;
