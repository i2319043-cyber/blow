/**
 * Расчёт разницы между снимком стора и тем, что уже записано в базу (v3.25).
 *
 * Зачем отдельный модуль: и SQLite, и PostgreSQL должны писать ровно одно и то
 * же подмножество строк. Пока diff жил внутри `SqliteStore`, второй бэкенд
 * неизбежно разошёлся бы с первым в мелочах (забыли удалить вытесненный сигнал,
 * переписали неизменившегося пользователя) — и это выяснилось бы на проде.
 * Здесь логика одна, бэкенды различаются только SQL.
 *
 * Принципы:
 *  • payload сущностей сравнивается строкой JSON — сериализация всё равно нужна
 *    для записи, а сравнение строк дешевле глубокого равенства;
 *  • журналы (`balance_ledger`, `admin_audit_log`) append-only: только новые id,
 *    удаления по ним не формируются никогда;
 *  • исчезнувшие сущности (например, сигнал, вытесненный из ленты) попадают
 *    в `deleted*` и удаляются точечно.
 */
import type { AdminAuditEntry, ChatMessage, Forecast, LedgerEntry, MarketSignal } from '../src/types.js';
import type { PersistedSnapshot } from './db.js';

/**
 * Канонический JSON: ключи объектов сортируются рекурсивно.
 *
 * Зачем: `jsonb` в PostgreSQL меняет порядок ключей (и нормализует литералы),
 * поэтому `JSON.stringify` одного и того же объекта до записи и после `load()`
 * может отличаться. Без канонизации такое сравнение даёт **ложные изменения** —
 * и запись превращается в «переписать всё», то есть в ту самую проблему, из-за
 * которой делалась инкрементальность. Проверено на реальном PG в CI.
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object') {
    const source = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) sorted[key] = sortKeys(source[key]);
    return sorted;
  }
  return value;
}

/** Теневое представление того, что уже лежит в базе. */
export interface WrittenState {
  users: Map<string, string>;
  sessions: Map<string, string>;
  forecasts: Map<string, string>;
  signals: Map<string, string>;
  chat: Map<string, string>;
  ledger: Set<number>;
  audit: Set<number>;
  evicted: Map<string, string>;
  meta: string | null;
}

export function emptyWrittenState(): WrittenState {
  return {
    users: new Map(),
    sessions: new Map(),
    forecasts: new Map(),
    signals: new Map(),
    chat: new Map(),
    ledger: new Set(),
    audit: new Set(),
    evicted: new Map(),
    meta: null,
  };
}

/**
 * Собрать состояние из снимка (после загрузки из базы или первой записи).
 * `canonical: true` — для PostgreSQL: jsonb не сохраняет порядок ключей.
 */
export function buildWrittenState(
  snapshot: PersistedSnapshot,
  options: { canonical?: boolean } = {},
): WrittenState {
  const stringify = options.canonical ? canonicalJson : (value: unknown) => JSON.stringify(value);
  const state = emptyWrittenState();
  for (const user of snapshot.users) state.users.set(user.id, stringify(user));
  for (const [userId, list] of Object.entries(snapshot.sessions)) {
    state.sessions.set(userId, stringify(list));
  }
  for (const forecast of snapshot.forecasts) state.forecasts.set(forecast.id, stringify(forecast));
  for (const signal of snapshot.signals) state.signals.set(signal.id, stringify(signal));
  for (const message of snapshot.chatMessages) state.chat.set(message.id, stringify(message));
  for (const entry of snapshot.ledger) state.ledger.add(entry.id);
  for (const entry of snapshot.auditLog) state.audit.add(entry.id);

  const evicted = snapshot.signalEvicted;
  if (evicted) {
    for (const [key, c] of Object.entries(evicted.byStrategy)) {
      state.evicted.set(evictedKey('byStrategy', key), `${c.wins},${c.losses},${c.refunds}`);
    }
    for (const [key, c] of Object.entries(evicted.bySymbol)) {
      state.evicted.set(evictedKey('bySymbol', key), `${c.wins},${c.losses},${c.refunds}`);
    }
  }
  // meta хранится одной строкой; delete из стора означает {}, поэтому
  // сравниваем именно сериализованное значение, как оно попадёт в базу
  state.meta = stringify(snapshot.meta ?? {});
  return state;
}

/** Составной ключ `signal_evicted`: kind + '\0' + key. */
export function evictedKey(kind: string, key: string): string {
  return `${kind}\u0000${key}`;
}

export function splitEvictedKey(compound: string): { kind: string; key: string } {
  const index = compound.indexOf('\u0000');
  return { kind: compound.slice(0, index), key: compound.slice(index + 1) };
}

export interface SnapshotDiff {
  changedUsers: Array<[string, string]>;
  deletedUsers: string[];
  changedSessions: Array<[string, string]>;
  deletedSessions: string[];
  changedForecasts: Array<{ payload: string; entity: Forecast }>;
  deletedForecasts: string[];
  changedSignals: Array<{ payload: string; entity: MarketSignal }>;
  deletedSignals: string[];
  changedChat: Array<{ payload: string; entity: ChatMessage }>;
  deletedChat: string[];
  newLedger: LedgerEntry[];
  newAudit: AdminAuditEntry[];
  changedEvicted: Array<[string, string]>;
  deletedEvicted: string[];
  metaChanged: boolean;
  metaValue: string;
  /** Сколько строк нужно записать (без meta). */
  written: number;
  /** Сколько строк нужно удалить. */
  deleted: number;
}

/**
 * Сравнить записанное состояние с новым.
 * `next` можно получить из `buildWrittenState(snapshot)` — бэкенд применяет его
 * только после успешного COMMIT.
 */
export function diffSnapshots(
  prev: WrittenState,
  next: WrittenState,
  snapshot: PersistedSnapshot,
  options: { canonical?: boolean } = {},
): SnapshotDiff {
  const changedUsers: Array<[string, string]> = [];
  for (const [id, payload] of next.users) {
    if (prev.users.get(id) !== payload) changedUsers.push([id, payload]);
  }

  const changedSessions: Array<[string, string]> = [];
  for (const [userId, payload] of next.sessions) {
    if (prev.sessions.get(userId) !== payload) changedSessions.push([userId, payload]);
  }

  const changedForecasts: Array<{ payload: string; entity: Forecast }> = [];
  for (const forecast of snapshot.forecasts) {
    const payload = next.forecasts.get(forecast.id);
    if (payload !== undefined && prev.forecasts.get(forecast.id) !== payload) {
      changedForecasts.push({ payload, entity: forecast });
    }
  }

  const changedSignals: Array<{ payload: string; entity: MarketSignal }> = [];
  for (const signal of snapshot.signals) {
    const payload = next.signals.get(signal.id);
    if (payload !== undefined && prev.signals.get(signal.id) !== payload) {
      changedSignals.push({ payload, entity: signal });
    }
  }

  const changedChat: Array<{ payload: string; entity: ChatMessage }> = [];
  for (const message of snapshot.chatMessages) {
    const payload = next.chat.get(message.id);
    if (payload !== undefined && prev.chat.get(message.id) !== payload) {
      changedChat.push({ payload, entity: message });
    }
  }

  const newLedger = snapshot.ledger.filter((entry) => !prev.ledger.has(entry.id));
  const newAudit = snapshot.auditLog.filter((entry) => !prev.audit.has(entry.id));

  const changedEvicted: Array<[string, string]> = [];
  for (const [key, value] of next.evicted) {
    if (prev.evicted.get(key) !== value) changedEvicted.push([key, value]);
  }

  const metaValue = options.canonical
    ? canonicalJson(snapshot.meta ?? {})
    : JSON.stringify(snapshot.meta ?? {});
  const diff: SnapshotDiff = {
    changedUsers,
    deletedUsers: [...prev.users.keys()].filter((id) => !next.users.has(id)),
    changedSessions,
    deletedSessions: [...prev.sessions.keys()].filter((id) => !next.sessions.has(id)),
    changedForecasts,
    deletedForecasts: [...prev.forecasts.keys()].filter((id) => !next.forecasts.has(id)),
    changedSignals,
    deletedSignals: [...prev.signals.keys()].filter((id) => !next.signals.has(id)),
    changedChat,
    deletedChat: [...prev.chat.keys()].filter((id) => !next.chat.has(id)),
    newLedger,
    newAudit,
    changedEvicted,
    deletedEvicted: [...prev.evicted.keys()].filter((key) => !next.evicted.has(key)),
    metaChanged: prev.meta !== metaValue,
    metaValue,
    written: 0,
    deleted: 0,
  };

  diff.written =
    diff.changedUsers.length +
    diff.changedSessions.length +
    diff.changedForecasts.length +
    diff.changedSignals.length +
    diff.changedChat.length +
    diff.newLedger.length +
    diff.newAudit.length +
    diff.changedEvicted.length +
    (diff.metaChanged ? 1 : 0);
  diff.deleted =
    diff.deletedUsers.length +
    diff.deletedSessions.length +
    diff.deletedForecasts.length +
    diff.deletedSignals.length +
    diff.deletedChat.length +
    diff.deletedEvicted.length;
  return diff;
}
