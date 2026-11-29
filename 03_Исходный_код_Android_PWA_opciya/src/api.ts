import {
  Candle,
  ChatAttachment,
  ChatMessage,
  CorridorQuote,
  Direction,
  FeedMode,
  Forecast,
  InstrumentConfig,
  LedgerEntry,
  MarketSignal,
  MarketTick,
  SystemStatus,
  UserAccount,
  UserSession,
} from './types';
import { noteServerTime } from './utils/serverTime';

let currentUserId = localStorage.getItem('opciya_user_id') || 'usr-demo-001';

export function getStoredUserId(): string {
  return currentUserId;
}

export function setStoredUserId(id: string) {
  currentUserId = id;
  localStorage.setItem('opciya_user_id', id);
}

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'x-user-id': currentUserId,
    ...(init?.headers as Record<string, string> | undefined),
  };
  const sentAt = Date.now();
  const res = await fetch(path, { ...init, headers });
  const data = await res.json().catch(() => ({}));
  const serverUtc = (data as { system?: { serverTimeUtc?: number } })?.system?.serverTimeUtc;
  if (typeof serverUtc === 'number') {
    noteServerTime(serverUtc, Date.now(), Date.now() - sentAt);
  }
  if (!res.ok) {
    const err = new Error(data.message || data.error || `HTTP ${res.status}`) as Error & {
      code?: string;
      status?: number;
    };
    err.code = data.error;
    err.status = res.status;
    throw err;
  }
  return data as T;
}

export interface InstrumentWithTick extends InstrumentConfig {
  tick: MarketTick | null;
}

export const api = {
  authSession: (body: {
    displayName?: string;
    contact?: string;
    consent152Fz: boolean;
    acceptEduMode: boolean;
  }) =>
    apiFetch<{ user: UserAccount; balance: number; lockedStake: number }>('/api/v1/auth/session', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  getInstruments: () =>
    apiFetch<{ instruments: InstrumentWithTick[]; system: SystemStatus }>('/api/v1/instruments'),

  getCandles: (symbol: string, tf: '15s' | '1m' | '5m' | '15m' | '1h') =>
    apiFetch<{ symbol: string; tf: string; candles: Candle[]; tick: MarketTick | null }>(
      `/api/v1/market/${encodeURIComponent(symbol)}/candles?tf=${tf}`,
    ),

  requestCorridorQuote: (symbol: string, durationSec: number) =>
    apiFetch<{ quote: CorridorQuote }>('/api/v1/quotes/corridor', {
      method: 'POST',
      body: JSON.stringify({ symbol, durationSec }),
    }),

  placeForecast: (payload: {
    clientRequestId: string;
    symbol: string;
    direction: Direction;
    durationSec: number;
    stake: number;
    quoteId?: string;
  }) =>
    apiFetch<{ forecast: Forecast; balance: number; lockedStake: number }>('/api/v1/forecasts', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getActiveForecasts: () =>
    apiFetch<{ forecasts: Forecast[]; balance: number; lockedStake: number }>(
      '/api/v1/forecasts/active',
    ),

  getHistory: (params?: { symbol?: string; direction?: string; status?: string }) => {
    const q = new URLSearchParams();
    if (params?.symbol && params.symbol !== 'ALL') q.set('symbol', params.symbol);
    if (params?.direction && params.direction !== 'ALL') q.set('direction', params.direction);
    if (params?.status && params.status !== 'ALL') q.set('status', params.status);
    const qs = q.toString();
    return apiFetch<{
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
    }>(`/api/v1/forecasts/history${qs ? `?${qs}` : ''}`);
  },

  getSignals: (params?: { symbol?: string; direction?: string }) => {
    const q = new URLSearchParams();
    if (params?.symbol && params.symbol !== 'ALL') q.set('symbol', params.symbol);
    if (params?.direction && params.direction !== 'ALL') q.set('direction', params.direction);
    const qs = q.toString();
    return apiFetch<{ signals: MarketSignal[] }>(`/api/v1/signals${qs ? `?${qs}` : ''}`);
  },

  getAccount: () =>
    apiFetch<{
      user: UserAccount;
      balance: number;
      lockedStake: number;
      ledgerCount: number;
      sessions: UserSession[];
      system: SystemStatus;
    }>('/api/v1/account/me'),

  resetBalance: () =>
    apiFetch<{ balance: number; message: string }>('/api/v1/account/reset-balance', {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  getLedger: () =>
    apiFetch<{
      entries: LedgerEntry[];
      balance: number;
      reconciliationSum: number;
      integrityOk: boolean;
    }>('/api/v1/account/ledger'),

  revokeOtherSessions: () =>
    apiFetch<{ sessions: UserSession[]; revokedCount: number }>(
      '/api/v1/account/sessions/revoke-others',
      { method: 'POST', body: JSON.stringify({}) },
    ),

  getChatMessages: () => apiFetch<{ messages: ChatMessage[] }>('/api/v1/chat/messages'),

  sendChatMessage: (payload: {
    bodyText: string;
    clientMsgId: string;
    attachment?: ChatAttachment | null;
  }) =>
    apiFetch<{ message: ChatMessage }>('/api/v1/chat/messages', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  markChatRead: () =>
    apiFetch<{ updated: number }>('/api/v1/chat/read', { method: 'POST', body: JSON.stringify({}) }),

  setSystemMode: (payload: { feedMode?: FeedMode; forceStale?: boolean; forceClosed?: boolean }) =>
    apiFetch<{ system: SystemStatus }>('/api/v1/system/mode', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Manager API preview helpers (Stage 2 App #2 contract verification)
  managerOverview: (userId: string) =>
    apiFetch<Record<string, unknown>>(`/api/v1/manager/users/${encodeURIComponent(userId)}/overview`, {
      headers: { 'x-manager-role': 'MANAGER', 'x-manager-2fa': 'verified' },
    }),

  managerReplyChat: (userId: string, bodyText: string) =>
    apiFetch<{ message: ChatMessage }>(
      `/api/v1/manager/chats/${encodeURIComponent(userId)}/messages`,
      {
        method: 'POST',
        headers: { 'x-manager-role': 'MANAGER', 'x-manager-2fa': 'verified' },
        body: JSON.stringify({ bodyText }),
      },
    ),

  managerToggleBlock: (userId: string, status: 'ACTIVE' | 'BLOCKED', reason: string) =>
    apiFetch<{ user: UserAccount }>(`/api/v1/manager/users/${encodeURIComponent(userId)}/status`, {
      method: 'PATCH',
      headers: { 'x-manager-role': 'MANAGER', 'x-manager-2fa': 'verified' },
      body: JSON.stringify({ status, reason }),
    }),
};

export function createWebSocketUrl(userId: string): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws?userId=${encodeURIComponent(userId)}`;
}
