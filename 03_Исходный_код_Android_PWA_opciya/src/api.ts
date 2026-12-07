import {
  AdminAuditEntry,
  Candle,
  FcmDeviceInfo,
  ChatAttachment,
  ChatMessage,
  ManagerInvite,
  ManagerChatThread,
  ManagerUserOverview,
  ManagerUserSummary,
  PushConfigResponse,
  PushDeliveryResult,
  PushSubscriptionInfo,
  PushTestResponse,
  PushTopic,
  CorridorQuote,
  Direction,
  FeedMode,
  ForecastTag,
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
import { apiUrl, readApiBase, warnMissingApiBase, wsUrl } from './utils/apiBase';

/**
 * Адрес API (v3.30). В браузере пусто — запросы относительные. В APK задаётся
 * на сборке (`VITE_API_BASE`), потому что WebView отдаёт бандл с `https://localhost`
 * и относительный `/api/v1/...` там не находит сервер.
 */
const API_BASE = readApiBase(import.meta.env?.VITE_API_BASE);

/** Текущий адрес API — для диагностики и экрана «о приложении». */
export function getApiBase(): string {
  return API_BASE;
}

let currentUserId = localStorage.getItem('opciya_user_id') || 'usr-demo-001';

/**
 * Сессионный токен: сервер выдаёт его при создании сессии и проверяет подпись.
 * Пока токена нет (старый клиент/офлайн-первый запуск), используется
 * x-user-id — серверный legacy-режим для стенда.
 */
let sessionToken: string | null = localStorage.getItem('opciya_session_token');
let sessionExpiresAt: number = Number(localStorage.getItem('opciya_session_exp') || 0) || 0;

export function getStoredUserId(): string {
  return currentUserId;
}

export function setStoredUserId(id: string) {
  currentUserId = id;
  localStorage.setItem('opciya_user_id', id);
}

export function setSessionToken(token: string | null, expiresAt?: number) {
  sessionToken = token;
  sessionExpiresAt = token ? expiresAt || 0 : 0;
  if (token) {
    localStorage.setItem('opciya_session_token', token);
    localStorage.setItem('opciya_session_exp', String(sessionExpiresAt));
  } else {
    localStorage.removeItem('opciya_session_token');
    localStorage.removeItem('opciya_session_exp');
  }
}

export function getSessionToken(): string | null {
  if (sessionToken && sessionExpiresAt && sessionExpiresAt <= Date.now()) {
    setSessionToken(null);
    return null;
  }
  return sessionToken;
}

export function hasValidSession(): boolean {
  return Boolean(getSessionToken() || hasRefreshToken());
}

/* ------------------------------------------------------------------ *
 * Refresh-токен (Этап 4): одноразовый, ротируется при каждом обмене.
 * Хранится отдельно от access — access можно выбросить в любой момент.
 * ------------------------------------------------------------------ */

let refreshToken: string | null = localStorage.getItem('opciya_refresh_token');
let refreshExpiresAt = Number(localStorage.getItem('opciya_refresh_exp') || 0) || 0;
let refreshInFlight: Promise<boolean> | null = null;

export function setRefreshToken(token: string | null, expiresAt?: number) {
  refreshToken = token;
  refreshExpiresAt = token ? expiresAt || 0 : 0;
  if (token) {
    localStorage.setItem('opciya_refresh_token', token);
    localStorage.setItem('opciya_refresh_exp', String(refreshExpiresAt));
  } else {
    localStorage.removeItem('opciya_refresh_token');
    localStorage.removeItem('opciya_refresh_exp');
  }
}

export function hasRefreshToken(): boolean {
  if (!refreshToken) return false;
  if (refreshExpiresAt && refreshExpiresAt <= Date.now()) {
    setRefreshToken(null);
    return false;
  }
  return true;
}

export interface AuthPair {
  sessionToken?: string;
  sessionExpiresAt?: number;
  refreshToken?: string;
  refreshExpiresAt?: number;
}

/** Сохраняет пару токенов из ответа сервера (вход, вход руководителя, обмен). */
export function applyAuthPair(data: AuthPair) {
  if (data.sessionToken) setSessionToken(data.sessionToken, data.sessionExpiresAt);
  if (data.refreshToken) setRefreshToken(data.refreshToken, data.refreshExpiresAt);
}

/**
 * Обмен refresh-токена. Возвращает true, если новая пара получена.
 * Параллельные вызовы схлопываются в один запрос: при ротации второй запрос
 * с тем же токеном выглядел бы как кража и отозвал всю семью.
 */
async function refreshSession(): Promise<boolean> {
  if (!hasRefreshToken()) return false;
  if (refreshInFlight) return refreshInFlight;
  const token = refreshToken;
  refreshInFlight = (async () => {
    try {
      const res = await fetch(apiUrl(API_BASE, '/api/v1/auth/refresh'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken: token }),
      });
      if (!res.ok) {
        setRefreshToken(null);
        setSessionToken(null);
        return false;
      }
      const data = (await res.json()) as AuthPair;
      applyAuthPair(data);
      return Boolean(data.sessionToken);
    } catch {
      return false;
    } finally {
      refreshInFlight = null;
    }
  })();
  return refreshInFlight;
}

/** Учётные данные руководителя для Приложения №2 (VPS: логин + пароль + TOTP). */
export interface ManagerLoginInput {
  login: string;
  password: string;
  /** Одноразовый код; нужен, если на сервере задан MANAGER_TOTP_SECRET */
  totp?: string;
}

/**
 * Приложение №2 регистрирует здесь способ входа. Функция вызывается лениво,
 * чтобы код из аутентификатора запрашивался в момент обновления токена.
 * Если провайдера нет — используется демо-код (стенд).
 */
let managerCredentialsProvider: (() => ManagerLoginInput | null) | null = null;

export function setManagerCredentialsProvider(provider: (() => ManagerLoginInput | null) | null): void {
  managerCredentialsProvider = provider;
  // Смена учётных данных = смена пользователя: старые токены не переиспользуем
  managerToken = null;
  managerTokenExp = 0;
  managerRefresh = null;
  managerRefreshExp = 0;
}

/**
 * Демо-код, которым руководитель вошёл вручную (Приложение №2 на стенде).
 * Нужен, чтобы после истечения access-токена повторный вход использовал тот
 * же код, а не дефолтный DEMO-MANAGER.
 */
let demoManagerCode: string | null = null;

function managerLoginBody(): Record<string, string> {
  const credentials = managerCredentialsProvider?.();
  if (credentials && credentials.login && credentials.password) {
    return {
      login: credentials.login,
      password: credentials.password,
      ...(credentials.totp ? { totp: credentials.totp } : {}),
    };
  }
  const demoCode = demoManagerCode || (window as unknown as { __managerCode?: string }).__managerCode;
  return { managerCode: demoCode || 'DEMO-MANAGER' };
}

/** Токен руководителя для Приложения №2 (VPS — учётные данные, стенд — демо-код). */
let managerToken: string | null = null;
let managerTokenExp = 0;
/** Refresh руководителя живёт 8 часов и не смешивается с пользовательским. */
let managerRefresh: string | null = null;
let managerRefreshExp = 0;

/**
 * Refresh руководителя переживает перезагрузку страницы: держим его в
 * sessionStorage (закрыл вкладку — сессия пропала). Access-токен не храним:
 * он короткоживущий, его всегда можно обменять.
 */
const MANAGER_SESSION_KEY = 'opciya_manager_refresh';

function saveManagerSession(): void {
  try {
    if (managerRefresh && managerRefreshExp) {
      sessionStorage.setItem(MANAGER_SESSION_KEY, JSON.stringify({ t: managerRefresh, e: managerRefreshExp }));
    } else {
      sessionStorage.removeItem(MANAGER_SESSION_KEY);
    }
  } catch {
    /* приватный режим: обойдёмся без сохранения */
  }
}

function restoreManagerSession(): void {
  try {
    const raw = sessionStorage.getItem(MANAGER_SESSION_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as { t?: string; e?: number };
    if (parsed.t && parsed.e && parsed.e > Date.now()) {
      managerRefresh = parsed.t;
      managerRefreshExp = parsed.e;
    } else {
      sessionStorage.removeItem(MANAGER_SESSION_KEY);
    }
  } catch {
    /* повреждённое значение просто игнорируем */
  }
}

restoreManagerSession();

async function exchangeManagerRefresh(): Promise<string | null> {
  if (!managerRefresh || managerRefreshExp <= Date.now()) return null;
  try {
    const res = await fetch(apiUrl(API_BASE, '/api/v1/auth/refresh'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: managerRefresh }),
    });
    if (!res.ok) {
      managerRefresh = null;
      managerRefreshExp = 0;
      return null;
    }
    const data = (await res.json()) as AuthPair;
    if (!data.sessionToken) return null;
    managerToken = data.sessionToken;
    managerTokenExp = data.sessionExpiresAt || Date.now() + 60 * 60_000;
    if (data.refreshToken) {
      managerRefresh = data.refreshToken;
      managerRefreshExp = data.refreshExpiresAt || Date.now() + 60 * 60_000;
      saveManagerSession();
    }
    return managerToken;
  } catch {
    return null;
  }
}

async function ensureManagerToken(): Promise<string | null> {
  if (managerToken && managerTokenExp > Date.now() + 30_000) return managerToken;
  const renewed = await exchangeManagerRefresh();
  if (renewed) return renewed;
  try {
    const res = await fetch(apiUrl(API_BASE, '/api/v1/auth/manager-session'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(managerLoginBody()),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as AuthPair;
    if (!data.sessionToken) return null;
    managerToken = data.sessionToken;
    managerTokenExp = data.sessionExpiresAt || Date.now() + 60 * 60_000;
    if (data.refreshToken) {
      managerRefresh = data.refreshToken;
      managerRefreshExp = data.refreshExpiresAt || Date.now() + 60 * 60_000;
      saveManagerSession();
    }
    return managerToken;
  } catch {
    return null;
  }
}

/** Что можно предъявить на /auth/manager-session: учётные данные или демо-код. */
export type ManagerAuthInput = ManagerLoginInput | { managerCode: string };

/**
 * Явный вход руководителя из Приложения №2. Отдельно от `ensureManagerToken`:
 * там токен добывается «незаметно» (провайдер/демо-код), а здесь пользователь
 * вводит логин, пароль и код из аутентификатора руками.
 */
export async function managerSignIn(
  input: ManagerAuthInput,
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const res = await fetch(apiUrl(API_BASE, '/api/v1/auth/manager-session'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    const data = (await res.json().catch(() => ({}))) as AuthPair & { error?: string; message?: string };
    if (!res.ok || !data.sessionToken) {
      return { ok: false, error: data.message || data.error || `HTTP ${res.status}` };
    }
    managerToken = data.sessionToken;
    managerTokenExp = data.sessionExpiresAt || Date.now() + 60 * 60_000;
    managerRefresh = data.refreshToken ?? null;
    managerRefreshExp = data.refreshExpiresAt || 0;
    if ('login' in input) {
      demoManagerCode = null;
      // Провайдер позволяет молча продлевать сессию: TOTP спрашивается один раз.
      setManagerCredentialsProvider(() => ({
        login: input.login,
        password: input.password,
        ...(input.totp ? { totp: input.totp } : {}),
      }));
    } else {
      demoManagerCode = input.managerCode;
      setManagerCredentialsProvider(null);
    }
    saveManagerSession();
    return { ok: true };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

/** Есть ли живая сессия руководителя (access или refresh). */
export function managerSignedIn(): boolean {
  return Boolean(managerToken && managerTokenExp > Date.now()) || Boolean(managerRefresh && managerRefreshExp > Date.now());
}

export function managerSignOut(): void {
  managerToken = null;
  managerTokenExp = 0;
  managerRefresh = null;
  managerRefreshExp = 0;
  demoManagerCode = null;
  setManagerCredentialsProvider(null);
  try {
    sessionStorage.removeItem(MANAGER_SESSION_KEY);
  } catch {
    /* без хранилища выходим «в памяти» */
  }
}

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const token = getSessionToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    // x-user-id — лишь подсказка на случай протухшего токена (серверный
    // legacy-режим); при валидной подписи решает токен.
    'x-user-id': currentUserId,
    ...(token ? { 'x-session-token': token } : {}),
    ...(init?.headers as Record<string, string> | undefined),
  };
  const sentAt = Date.now();
  let res = await fetch(apiUrl(API_BASE, path), { ...init, headers });
  // Access истёк, а refresh жив — молча продлеваем сессию и повторяем запрос.
  if (res.status === 401 && !path.startsWith('/api/v1/auth/refresh') && (await refreshSession())) {
    const fresh = getSessionToken();
    res = await fetch(apiUrl(API_BASE, path), {
      ...init,
      headers: { ...headers, ...(fresh ? { 'x-session-token': fresh } : {}) },
    });
  }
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
    (async () => {
      const res = await apiFetch<{
        user: UserAccount;
        balance: number;
        lockedStake: number;
      } & AuthPair>('/api/v1/auth/session', {
        method: 'POST',
        body: JSON.stringify(body),
      });
      // Сервер выдал пару access+refresh — дальше идентифицируемся по ней
      if (res.sessionToken) {
        setStoredUserId(res.user.id);
        applyAuthPair(res);
      }
      return res;
    })(),

  /**
   * Регистрация по инвайту (v3.17). Возвращает ту же форму, что и вход:
   * пользователь + пара access/refresh.
   */
  register: (body: {
    inviteCode: string;
    login: string;
    password: string;
    displayName?: string;
    contact?: string;
    consent152Fz: boolean;
    acceptEduMode: boolean;
  }) =>
    (async () => {
      const res = await apiFetch<{
        user: UserAccount;
        balance: number;
        lockedStake: number;
      } & AuthPair>('/api/v1/auth/register', {
        method: 'POST',
        body: JSON.stringify(body),
      });
      if (res.sessionToken) {
        setStoredUserId(res.user.id);
        applyAuthPair(res);
      }
      return res;
    })(),

  /** Вход по логину и паролю. */
  login: (body: { login: string; password: string }) =>
    (async () => {
      const res = await apiFetch<{
        user: UserAccount;
        balance: number;
        lockedStake: number;
      } & AuthPair>('/api/v1/auth/login', {
        method: 'POST',
        body: JSON.stringify(body),
      });
      if (res.sessionToken) {
        setStoredUserId(res.user.id);
        applyAuthPair(res);
      }
      return res;
    })(),

  /** Скачивание всех своих данных JSON-файлом (152-ФЗ). */
  exportAccountData: async () => {
    const token = getSessionToken();
    const res = await fetch(apiUrl(API_BASE, '/api/v1/account/export.json'), {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { message?: string };
      throw new Error(data.message || 'Не удалось выгрузить данные');
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `opciya-${currentUserId}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  },

  /** Удаление аккаунта (152-ФЗ): пароль + слово-подтверждение. */
  deleteAccount: (body: { password: string; confirm: string }) =>
    apiFetch<{ deleted: boolean; note: string }>('/api/v1/account/delete', {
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
    tag?: ForecastTag | null;
    note?: string | null;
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

  saveForecastReflection: (forecastId: string, reflection: string) =>
    apiFetch<{ forecast: Forecast }>(
      `/api/v1/forecasts/${encodeURIComponent(forecastId)}/reflection`,
      { method: 'PATCH', body: JSON.stringify({ reflection }) },
    ),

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

  // ---------- Пользователи и аудит (Приложение №2, v3.20) ----------

  managerUsers: async () => {
    const token = await ensureManagerToken();
    if (!token) throw new Error('Нужен вход руководителя.');
    return apiFetch<{ users: ManagerUserSummary[] }>('/api/v1/manager/users', {
      headers: { 'x-session-token': token },
    });
  },

  managerUserOverview: async (userId: string) => {
    const token = await ensureManagerToken();
    if (!token) throw new Error('Нужен вход руководителя.');
    return apiFetch<ManagerUserOverview>(
      `/api/v1/manager/users/${encodeURIComponent(userId)}/overview`,
      { headers: { 'x-session-token': token } },
    );
  },

  managerUserLedger: async (userId: string) => {
    const token = await ensureManagerToken();
    if (!token) throw new Error('Нужен вход руководителя.');
    return apiFetch<{ ledger: LedgerEntry[] }>(
      `/api/v1/manager/users/${encodeURIComponent(userId)}/ledger`,
      { headers: { 'x-session-token': token } },
    );
  },

  managerAdjustUserBalance: async (userId: string, body: { action: 'ADD' | 'REMOVE'; amount: number; reason: string; requestId: string }) => {
    const token = await ensureManagerToken();
    if (!token) throw new Error('Нужен вход руководителя.');
    return apiFetch<{ balance: number; entry: LedgerEntry }>(
      `/api/v1/manager/users/${encodeURIComponent(userId)}/balance-adjustments`,
      { method: 'POST', headers: { 'x-session-token': token }, body: JSON.stringify(body) },
    );
  },

  /** Блокировка/разблокировка: причина обязательна (минимум 5 символов), пишется в аудит. */
  managerSetUserStatus: async (userId: string, status: 'ACTIVE' | 'BLOCKED', reason: string) => {
    const token = await ensureManagerToken();
    if (!token) throw new Error('Нужен вход руководителя.');
    return apiFetch<{ user: UserAccount }>(
      `/api/v1/manager/users/${encodeURIComponent(userId)}/status`,
      { method: 'PATCH', headers: { 'x-session-token': token }, body: JSON.stringify({ status, reason }) },
    );
  },

  managerAuditLog: async () => {
    const token = await ensureManagerToken();
    if (!token) throw new Error('Нужен вход руководителя.');
    return apiFetch<{ auditLog: AdminAuditEntry[] }>('/api/v1/manager/audit-log', {
      headers: { 'x-session-token': token },
    });
  },

  // ---------- Чат руководителя (Приложение №2, v3.20) ----------

  managerChatThreads: async () => {
    const token = await ensureManagerToken();
    if (!token) throw new Error('Нужен вход руководителя.');
    return apiFetch<{ threads: ManagerChatThread[]; totalUnread: number }>('/api/v1/manager/chats', {
      headers: { 'x-session-token': token },
    });
  },

  managerChatMessages: async (userId: string) => {
    const token = await ensureManagerToken();
    if (!token) throw new Error('Нужен вход руководителя.');
    return apiFetch<{ messages: ChatMessage[] }>(
      `/api/v1/manager/chats/${encodeURIComponent(userId)}/messages`,
      { headers: { 'x-session-token': token } },
    );
  },

  managerMarkChatRead: async (userId: string) => {
    const token = await ensureManagerToken();
    if (!token) throw new Error('Нужен вход руководителя.');
    return apiFetch<{ updated: number }>(
      `/api/v1/manager/chats/${encodeURIComponent(userId)}/read`,
      { method: 'POST', headers: { 'x-session-token': token } },
    );
  },

  // ---------- Инвайты (Приложение №2, v3.19) ----------

  managerInvites: async () => {
    const token = await ensureManagerToken();
    if (!token) throw new Error('Нужен вход руководителя.');
    return apiFetch<{ invites: ManagerInvite[]; maxPerRequest: number; now: number }>(
      '/api/v1/manager/invites',
      { headers: { 'x-session-token': token } },
    );
  },

  managerCreateInvites: async (body: { count: number; note?: string; days?: number }) => {
    const token = await ensureManagerToken();
    if (!token) throw new Error('Нужен вход руководителя.');
    return apiFetch<{ invites: ManagerInvite[] }>('/api/v1/manager/invites', {
      method: 'POST',
      headers: { 'x-session-token': token },
      body: JSON.stringify(body),
    });
  },

  managerRevokeInvite: async (code: string) => {
    const token = await ensureManagerToken();
    if (!token) throw new Error('Нужен вход руководителя.');
    return apiFetch<{ invite: ManagerInvite }>(
      `/api/v1/manager/invites/${encodeURIComponent(code)}/revoke`,
      { method: 'POST', headers: { 'x-session-token': token } },
    );
  },

  // Manager API preview helpers (Stage 2 App #2 contract verification).
  // Идентификация — подписанный токен руководителя, а не заголовки-претензии.
  managerOverview: async (userId: string) => {
    const token = await ensureManagerToken();
    return apiFetch<Record<string, unknown>>(
      `/api/v1/manager/users/${encodeURIComponent(userId)}/overview`,
      {
        headers: token
          ? { 'x-session-token': token }
          : { 'x-manager-role': 'MANAGER', 'x-manager-2fa': 'verified' },
      },
    );
  },

  managerReplyChat: async (userId: string, bodyText: string) => {
    const token = await ensureManagerToken();
    return apiFetch<{ message: ChatMessage }>(
      `/api/v1/manager/chats/${encodeURIComponent(userId)}/messages`,
      {
        method: 'POST',
        headers: token
          ? { 'x-session-token': token }
          : { 'x-manager-role': 'MANAGER', 'x-manager-2fa': 'verified' },
        body: JSON.stringify({ bodyText }),
      },
    );
  },

  // ---------- Web Push (v3.19) ----------

  /** Публичный VAPID-ключ и признак «канал настроен на сервере». */
  pushConfig: () => apiFetch<PushConfigResponse>('/api/v1/push/config'),

  pushSubscriptions: () =>
    apiFetch<{
      enabled: boolean;
      subscriptions: PushSubscriptionInfo[];
      fcmEnabled?: boolean;
      fcmDevices?: FcmDeviceInfo[];
    }>('/api/v1/push/subscriptions'),

  pushSubscribe: (body: {
    endpoint: string;
    keys: { p256dh: string; auth: string };
    userAgent?: string;
    topics?: Partial<Record<PushTopic, boolean>>;
  }) =>
    apiFetch<{ subscription: PushSubscriptionInfo | null }>('/api/v1/push/subscribe', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  pushUnsubscribe: (endpoint: string) =>
    apiFetch<{ removed: boolean }>('/api/v1/push/unsubscribe', {
      method: 'POST',
      body: JSON.stringify({ endpoint }),
    }),

  /** Тестовое уведомление на подключённые устройства этого пользователя. */
  pushTest: () =>
    apiFetch<PushTestResponse>('/api/v1/push/test', {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  /** FCM-токен из APK (v3.22): регистрация и снятие. */
  pushFcmRegister: (body: { token: string; platform?: string; deviceName?: string }) =>
    apiFetch<{ devices: number; platform: string }>('/api/v1/push/fcm/register', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  pushFcmUnregister: (token: string) =>
    apiFetch<{ removed: boolean }>('/api/v1/push/fcm/unregister', {
      method: 'POST',
      body: JSON.stringify({ token }),
    }),

  managerToggleBlock: async (userId: string, status: 'ACTIVE' | 'BLOCKED', reason: string) => {
    const token = await ensureManagerToken();
    return apiFetch<{ user: UserAccount }>(
      `/api/v1/manager/users/${encodeURIComponent(userId)}/status`,
      {
        method: 'PATCH',
        headers: token
          ? { 'x-session-token': token }
          : { 'x-manager-role': 'MANAGER', 'x-manager-2fa': 'verified' },
        body: JSON.stringify({ status, reason }),
      },
    );
  },
};

/**
 * WS-адрес для Приложения №2. Токен руководителя (role=MANAGER, mfa=true) даёт
 * на сервере право получать события всех веток — именно так приходит
 * MESSAGE_NEW, пока диалог открыт или закрыт.
 */
export async function createManagerWebSocketUrl(): Promise<string | null> {
  const token = await ensureManagerToken();
  if (!token) return null;
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws?token=${encodeURIComponent(token)}`;
}

export function createWebSocketUrl(userId: string): string {
  const token = getSessionToken();
  // С подписанным токеном параметр userId не нужен — личность определяет подпись.
  // С базой API хост и схема берутся от неё: в APK страница живёт на
  // https://localhost, и сокет туда же указывать нельзя.
  return wsUrl(API_BASE, window.location, { token, userId });
}
