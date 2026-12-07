import crypto from 'node:crypto';
import { SqliteStore, type PersistedSnapshot } from './db.js';
import { emptyDirtyHints, type DirtyHints } from './snapshotDiff.js';
import { PgStore } from './pg.js';
import type { RefreshRecord } from './refreshTokens.js';
import type { PushSubscriptionRecord } from './push.js';
import type { FcmTokenRecord } from './fcm.js';
import {
  checkInvite,
  generateInviteCode,
  inviteExpiry,
  normalizeInviteCode,
  type InviteRecord,
} from './invites.js';
import fs from 'node:fs';
import path from 'node:path';
import { v4 as uuidv4 } from 'uuid';
import {
  AdminAuditEntry,
  ChatAttachment,
  ChatMessage,
  Forecast,
  INITIAL_VIRTUAL_BALANCE,
  LedgerEntry,
  LedgerOpType,
  MarketSignal,
  UserAccount,
  UserRole,
  UserSession,
  UserStatus,
} from '../src/types.js';

/**
 * Каталог данных. `DATA_DIR` позволяет запускать второй инстанс (и автотесты)
 * на отдельной копии стора, не задевая рабочие `server/data`.
 */
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(process.cwd(), 'server/data'));
const STORE_PATH = path.join(DATA_DIR, 'store.json');
const STORE_TMP_PATH = path.join(DATA_DIR, 'store.json.tmp');
const STORE_BAK_PATH = path.join(DATA_DIR, 'store.json.bak');
const DB_PATH = path.join(DATA_DIR, 'store.sqlite');

/**
 * Бэкенд хранения: `sqlite` (по умолчанию, Этап 4) или `json` (прежний способ).
 * Переключается переменной STORE_BACKEND — удобно для отката и сравнения.
 */
type StoreBackend = 'sqlite' | 'json' | 'postgres';

/**
 * Бэкенд хранения (v3.25): `sqlite` (по умолчанию), `json` (прежний способ) или
 * `postgres` (несколько инстансов, аналитика, реплики). PostgreSQL включается
 * явно: `STORE_BACKEND=postgres` + `DATABASE_URL`. Если база недоступна —
 * приложение не стартует: молча писать мимо выбранного бэкенда хуже, чем
 * понятная ошибка в логе.
 */
const STORE_BACKEND: StoreBackend =
  process.env.STORE_BACKEND === 'json'
    ? 'json'
    : process.env.STORE_BACKEND === 'postgres'
      ? 'postgres'
      : 'sqlite';

/**
 * Задержка отложенной записи. Снапшот-бэкенд переписывает все сущности целиком,
 * поэтому при сотнях пользователей 300 мс — слишком часто; на проде разумно
 * 1000–2000 мс (данные всё равно фиксируются немедленно на терминальных
 * операциях — см. persistNow в settleForecast/appendLedger).
 */
const SAVE_DEBOUNCE_MS =
  Number(process.env.STORE_SAVE_DEBOUNCE_MS) > 0 ? Number(process.env.STORE_SAVE_DEBOUNCE_MS) : 300;

/**
 * Как часто делать полную сверку снимка с базой (v3.34).
 *
 * Инкрементальная запись опирается на подсказки стора «что изменилось».
 * Пропущенная подсказка означала бы потерянную строку, поэтому раз в минуту
 * выполняется полный diff — он и есть проверка: сравнивает всё и дописывает
 * то, чего в базе нет. Стоимость сверки (~30 мс на 1000 участниках) раз в
 * минуту несравнима с её пользой.
 */
const RECONCILE_EVERY_MS = Number(process.env.STORE_RECONCILE_MS) > 0
  ? Number(process.env.STORE_RECONCILE_MS)
  : 60_000;

interface PersistedData {
  users: UserAccount[];
  sessions: Record<string, UserSession[]>;
  ledger: LedgerEntry[];
  forecasts: Forecast[];
  signals: MarketSignal[];
  /**
   * Счётчики по сигналам, вытесненным из ленты при её очистке.
   * Благодаря им статистика стратегий не «обнуляется» после 1500 записей.
   */
  signalEvicted?: {
    byStrategy: Record<string, SignalCounter>;
    bySymbol: Record<string, SignalCounter>;
  };
  chatMessages: ChatMessage[];
  auditLog: AdminAuditEntry[];
  nextLedgerId: number;
  nextAuditId: number;
  /**
   * Номер запуска сервера. Растёт при каждом старте и попадает в идентификаторы
   * тиков, чтобы нумерация не «сбрасывалась» после перезапуска.
   */
  meta?: {
    bootSeq: number;
    /** Секрет HMAC для сессионных токенов (генерируется один раз). */
    sessionSecret?: string;
    /**
     * Refresh-токены (только SHA-256 от значения). Хранятся в meta, чтобы
     * работать одинаково в SQLite- и JSON-бэкенде без миграции схемы.
     */
    refreshTokens?: RefreshRecord[];
    /** Инвайт-коды (v3.17). Хранятся в meta — схема SQLite не меняется. */
    invites?: InviteRecord[];
    /**
     * Подписи Web Push (v3.19). Тоже в meta: отдельная таблица потребовала бы
     * миграции схемы, а объём — единицы записей на пользователя.
     */
    pushSubscriptions?: PushSubscriptionRecord[];
    /**
     * Токены FCM для APK (v3.22). Web Push и FCM — разные каналы: в браузере
     * работает первый, в установленном приложении (WebView) — только второй.
     */
    fcmTokens?: FcmTokenRecord[];
  };
}

/** Счётчик исходов сигналов (используется для агрегатов вне окна ленты) */
export interface SignalCounter {
  wins: number;
  losses: number;
  refunds: number;
}

/** `postgres://user:secret@host/db` → `postgres://user@host/db` (для логов). */
export function redactDatabaseUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.password) url.password = '***';
    return url.toString();
  } catch {
    return 'postgres://…';
  }
}

export class AppStore {
  private data: PersistedData;
  private saveTimer: NodeJS.Timeout | null = null;
  /** Последний успешно записанный (валидный) снимок — источник бэкапа. */
  private lastPayload: string | null = null;
  private lastBackupAt = 0;
  /** Счётчик изменений и последняя сохранённая версия — чтобы не писать без нужды. */
  private mutationSeq = 0;
  private savedSeq = 0;
  /** SQLite-хранилище (null в json-режиме или при недоступности) */
  private sqlite: SqliteStore | null = null;
  /** PostgreSQL-хранилище (v3.25): асинхронное, включается явно */
  private pg: PgStore | null = null;
  /** Очередь записи в PG: сохранения выполняются строго по порядку */
  private pgQueue: Promise<void> = Promise.resolve();
  private pgReady = false;
  private backend: StoreBackend = 'json';

  constructor() {
    fs.mkdirSync(DATA_DIR, { recursive: true });

    if (STORE_BACKEND === 'postgres') {
      const url = process.env.DATABASE_URL;
      if (!url) {
        throw new Error('STORE_BACKEND=postgres требует DATABASE_URL (пример — deploy/opciya.env.example)');
      }
      this.pg = new PgStore(url);
      this.backend = 'postgres';
      // Данные подтянет initPostgres(): у `pg` нет синхронного API, и делать вид,
      // что он есть (блокирующий обход через процесс), хуже честного await в main().
      this.data = this.createInitialData();
      return;
    }

    let loaded: PersistedData | null = null;

    if (STORE_BACKEND === 'sqlite') {
      try {
        this.sqlite = new SqliteStore(DB_PATH);
        this.backend = 'sqlite';
        const fromDb = this.sqlite.load();
        if (fromDb) {
          loaded = fromDb as PersistedData;
        } else {
          // Первый запуск в SQLite: переносим данные из прежнего store.json
          const fromJson = this.readStoreFile(STORE_PATH) ?? this.readStoreFile(STORE_BAK_PATH);
          if (fromJson) {
            console.log('[store] миграция store.json → SQLite: данные перенесены');
            loaded = fromJson;
          }
        }
      } catch (err) {
        console.error('[store] SQLite недоступен, откат на JSON:', (err as Error).message);
        this.sqlite = null;
        this.backend = 'json';
      }
    }

    if (!loaded) {
      loaded = this.readStoreFile(STORE_PATH) ?? this.readStoreFile(STORE_BAK_PATH);
    }

    this.data = loaded ?? this.createInitialData();
    this.afterLoad(Boolean(loaded));
  }

  /**
   * Загрузка PostgreSQL-бэкенда. Вызывается из main() до старта HTTP-сервера:
   * сервер не должен принимать запросы, пока стора нет в памяти.
   */
  public async initPostgres(): Promise<void> {
    if (!this.pg) return;
    await this.pg.init();
    const loaded = await this.pg.load();
    this.data = (loaded as PersistedData | null) ?? this.createInitialData();
    this.pgReady = true;
    this.afterLoad(Boolean(loaded));
    await this.flush();
    console.log(`[store] PostgreSQL подключён: пользователей ${this.data.users.length}`);
  }

  /**
   * Проверка доступности хранилища для /ready: для PostgreSQL — живой запрос
   * (SELECT 1), для файловых бэкендов — каталог данных на запись.
   */
  public async pingStorage(): Promise<boolean> {
    if (this.backend === 'postgres' && this.pg) return this.pg.ping();
    const infoPath = (this.storageInfo() as { path?: string }).path;
    if (!infoPath) return false;
    try {
      fs.accessSync(path.dirname(infoPath), fs.constants.W_OK);
      return true;
    } catch {
      return false;
    }
  }

  /** Нужно ли дождаться initPostgres() перед стартом сервера. */
  public get requiresAsyncInit(): boolean {
    return this.backend === 'postgres' && !this.pgReady;
  }

  /**
   * Общая часть после загрузки данных: номер запуска, первый снимок, секрет.
   * В PG-режиме записи встают в очередь — поэтому сразу flush().
   */
  private afterLoad(hadData: boolean) {
    if (!hadData) this.persistNow();

    // Каждый старт получает новый номер — идентификаторы тиков остаются
    // монотонными и после перезапуска сервера.
    const prevBoot = this.data.meta?.bootSeq ?? 0;
    this.data.meta = { ...(this.data.meta ?? { bootSeq: 0 }), bootSeq: prevBoot + 1 };
    this.persistNow();

    // Секрет сессий должен существовать до первого запроса
    this.getSessionSecret();
  }

  /**
   * Читает файл стора и валидирует его. Битый JSON — не повод терять данные:
   * пробуем бэкап, и только если и он нечитаем, начинаем с чистого состояния.
   */
  private readStoreFile(file: string): PersistedData | null {
    if (!fs.existsSync(file)) return null;
    try {
      const raw = fs.readFileSync(file, 'utf-8');
      if (!raw.trim()) return null;
      const parsed = JSON.parse(raw) as PersistedData;
      if (!Array.isArray(parsed.users) || parsed.users.length === 0) return null;
      if (!parsed.signalEvicted) parsed.signalEvicted = { byStrategy: {}, bySymbol: {} };
      if (!Array.isArray(parsed.ledger)) parsed.ledger = [];
      if (!Array.isArray(parsed.forecasts)) parsed.forecasts = [];
      if (!Array.isArray(parsed.signals)) parsed.signals = [];
      if (!parsed.sessions || typeof parsed.sessions !== 'object') parsed.sessions = {};
      if (!Array.isArray(parsed.chatMessages)) parsed.chatMessages = [];
      if (!Array.isArray(parsed.auditLog)) parsed.auditLog = [];
      if (file !== STORE_PATH) {
        console.warn(`[store] основное хранилище нечитаемо — восстановлено из ${path.basename(file)}`);
      }
      // Бэкап делается только из валидных снимков — запоминаем загруженный
      this.lastPayload = raw;
      return parsed;
    } catch (err) {
      console.error(`[store] не удалось прочитать ${path.basename(file)}:`, (err as Error).message);
      return null;
    }
  }

  private createInitialData(): PersistedData {
    const now = Date.now();
    const defaultUserId = 'usr-demo-001';
    const secondUserId = 'usr-demo-002';

    const users: UserAccount[] = [
      {
        id: defaultUserId,
        displayName: 'Игорь (Учебный профиль)',
        contact: 'igor@opciya.local',
        role: 'USER',
        status: 'ACTIVE',
        blockReason: null,
        consent152FzAt: now - 3600_000 * 24,
        eduModeAcceptedAt: now - 3600_000 * 24,
        createdAt: now - 3600_000 * 24,
      },
      {
        id: secondUserId,
        displayName: 'Алексей С.',
        contact: 'alexey@opciya.local',
        role: 'USER',
        status: 'ACTIVE',
        blockReason: null,
        consent152FzAt: now - 3600_000 * 48,
        eduModeAcceptedAt: now - 3600_000 * 48,
        createdAt: now - 3600_000 * 48,
      },
    ];

    const ledger: LedgerEntry[] = [
      {
        id: 1,
        userId: defaultUserId,
        opType: 'INITIAL_GRANT',
        delta: INITIAL_VIRTUAL_BALANCE,
        balanceAfter: INITIAL_VIRTUAL_BALANCE,
        refForecastId: null,
        idempotencyKey: `init:${defaultUserId}`,
        note: 'Стартовый учебный баланс виртуальных баллов',
        createdAt: now - 3600_000 * 24,
      },
      {
        id: 2,
        userId: secondUserId,
        opType: 'INITIAL_GRANT',
        delta: INITIAL_VIRTUAL_BALANCE,
        balanceAfter: INITIAL_VIRTUAL_BALANCE,
        refForecastId: null,
        idempotencyKey: `init:${secondUserId}`,
        note: 'Стартовый учебный баланс виртуальных баллов',
        createdAt: now - 3600_000 * 48,
      },
    ];

    const chatMessages: ChatMessage[] = [
      {
        id: uuidv4(),
        threadUserId: defaultUserId,
        senderId: 'mgr-001',
        senderRole: 'MANAGER',
        senderName: 'Руководитель проекта',
        bodyText:
          'Добро пожаловать в тренажёр «Опция»! Здесь можно отрабатывать прогнозы «Выше», «Ниже» и «Коридор» на виртуальных баллах по бесплатным рыночным котировкам. Если появятся вопросы по графикам, сигналам или расчётам — пишите прямо в этот чат.',
        clientMsgId: 'welcome-msg-1',
        attachment: null,
        status: 'DELIVERED',
        createdAt: now - 600_000,
        readAt: null,
      },
    ];

    return {
      users,
      sessions: {
        [defaultUserId]: [
          {
            id: 'sess-android-1',
            deviceName: 'Android PWA · Chrome Mobile',
            ip: '127.0.0.1',
            createdAt: now - 1800_000,
            lastSeenAt: now,
            current: true,
          },
        ],
      },
      ledger,
      forecasts: [],
      signals: [],
      signalEvicted: { byStrategy: {}, bySymbol: {} },
      chatMessages,
      auditLog: [],
      nextLedgerId: 3,
      nextAuditId: 1,
    };
  }

  /* ------------------------- что изменилось (v3.34) ------------------------ */

  /**
   * Подсказки для инкрементальной записи. Стор знает о каждой своей мутации —
   * здесь это знание собирается в наборы id, чтобы бэкенд сериализовал десяток
   * изменившихся строк вместо всей базы (см. `server/snapshotDiff.ts`).
   */
  private dirty: DirtyHints = emptyDirtyHints();
  /** Когда последний раз делали полную сверку (`full: true`). */
  private lastReconcileAt = 0;

  private touchUser(id: string) {
    this.dirty.users.add(id);
  }
  private touchSession(userId: string) {
    this.dirty.sessions.add(userId);
  }
  private touchForecast(id: string) {
    this.dirty.forecasts.add(id);
  }
  private touchChat(id: string) {
    this.dirty.chat.add(id);
  }
  private touchSignals() {
    this.dirty.signals = true;
  }
  private touchEvicted() {
    this.dirty.evicted = true;
  }

  /**
   * Забрать накопленные подсказки (и обнулить счётчик изменений).
   * Полная сверка включается сама, если прошла минута с предыдущей, — это
   * страховка от забытой подсказки.
   */
  private takeHints(): DirtyHints {
    const now = Date.now();
    const full = this.dirty.full || now - this.lastReconcileAt >= RECONCILE_EVERY_MS;
    const hints: DirtyHints = {
      users: new Set(this.dirty.users),
      sessions: new Set(this.dirty.sessions),
      forecasts: new Set(this.dirty.forecasts),
      ledger: new Set(this.dirty.ledger),
      chat: new Set(this.dirty.chat),
      signals: this.dirty.signals,
      evicted: this.dirty.evicted,
      full,
    };
    this.dirty = emptyDirtyHints();
    if (full) this.lastReconcileAt = now;
    return hints;
  }

  /** Запись не удалась — подсказки возвращаются, чтобы их не потерять. */
  private restoreHints(hints: DirtyHints) {
    for (const id of hints.users) this.dirty.users.add(id);
    for (const id of hints.sessions) this.dirty.sessions.add(id);
    for (const id of hints.forecasts) this.dirty.forecasts.add(id);
    for (const id of hints.ledger) this.dirty.ledger.add(id);
    for (const id of hints.chat) this.dirty.chat.add(id);
    if (hints.signals) this.dirty.signals = true;
    if (hints.evicted) this.dirty.evicted = true;
    if (hints.full) this.dirty.full = true;
  }

  private scheduleSave() {
    this.mutationSeq += 1;
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.persistNow();
    }, SAVE_DEBOUNCE_MS);
  }

  /**
   * Поставить сохранение в очередь PostgreSQL. Записи идут строго по порядку
   * (одна транзакция за другой), а лишние схлопываются: если за время записи
   * пришли новые изменения, задача просто увидит `savedSeq < seq` и не станет
   * писать устаревший снимок.
   */
  private enqueuePgSave(prepared?: DirtyHints) {
    if (!this.pg) return;
    const seq = this.mutationSeq;
    const hints = prepared ?? this.takeHints();
    this.pgQueue = this.pgQueue.then(async () => {
      // savedSeq >= seq: этот диапазон изменений уже записан более поздним
      // снимком, значит подсказки покрыты им и возвращать их не нужно.
      if (!this.pg || this.savedSeq >= seq) return;
      try {
        const snapshot = this.data as unknown as PersistedSnapshot;
        await this.pg.save(snapshot, hints);
        this.savedSeq = seq;
      } catch (err) {
        this.restoreHints(hints);
        console.error('[store] PostgreSQL save error:', err instanceof Error ? err.message : err);
        // Одна отложенная попытка: без неё подсказки ждали бы следующей мутации.
        setTimeout(() => this.persistNow(), 1000).unref?.();
      }
    });
  }

  /**
   * Дождаться, пока всё записано. Для SQLite/JSON запись синхронная и метод
   * ничего не ждёт. Для PG — до трёх кругов очереди, чтобы покрыть изменения,
   * пришедшие во время записи.
   */
  public async flush(): Promise<void> {
    this.persistNow();
    if (this.backend !== 'postgres' || !this.pg) return;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await this.pgQueue;
      if (this.savedSeq >= this.mutationSeq) return;
      this.enqueuePgSave();
    }
    await this.pgQueue;
  }

  /**
   * Атомарная запись: сначала во временный файл + fsync, затем rename поверх
   * основного. Прежнее содержимое сохраняется как store.json.bak, поэтому
   * падение процесса посреди записи не оставляет «полузаписанный» JSON.
   */
  public persistNow() {
    // Ничего не менялось с прошлой удачной записи — не трогаем диск.
    // (savedSeq > 0: на старте нужно записать хотя бы снимок состояния.)
    if (this.savedSeq > 0 && this.mutationSeq === this.savedSeq) return;
    const hints = this.takeHints();
    if (this.backend === 'postgres' && this.pg) {
      if (!this.pgReady) {
        this.restoreHints(hints);
        return;
      }
      this.enqueuePgSave(hints);
      return;
    }
    if (this.backend === 'sqlite' && this.sqlite) {
      try {
        this.sqlite.save(
          this.data as unknown as Parameters<SqliteStore['save']>[0],
          hints,
        );
        this.savedSeq = this.mutationSeq;
        return;
      } catch (err) {
        this.restoreHints(hints);
        console.error('[store] SQLite save error:', err);
        setTimeout(() => this.persistNow(), 1000).unref?.();
        return;
      }
    }
    try {
      const payload = JSON.stringify(this.data, null, 2);
      const fd = fs.openSync(STORE_TMP_PATH, 'w');
      try {
        fs.writeFileSync(fd, payload, 'utf-8');
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }

      // Бэкап пишем из последнего ЗАВЕДОМО валидного снимка (а не из файла на
      // диске: он может оказаться повреждённым). Не чаще раза в 30 секунд.
      const now = Date.now();
      if (this.lastPayload && now - this.lastBackupAt > 30_000) {
        try {
          const bakTmp = `${STORE_BAK_PATH}.tmp`;
          const bfd = fs.openSync(bakTmp, 'w');
          try {
            fs.writeFileSync(bfd, this.lastPayload, 'utf-8');
            fs.fsyncSync(bfd);
          } finally {
            fs.closeSync(bfd);
          }
          fs.renameSync(bakTmp, STORE_BAK_PATH);
          this.lastBackupAt = now;
        } catch (err) {
          console.warn('[store] не удалось обновить бэкап:', (err as Error).message);
        }
      }

      fs.renameSync(STORE_TMP_PATH, STORE_PATH);
      this.lastPayload = payload;
      this.savedSeq = this.mutationSeq;
    } catch (err) {
      console.error('[store] save error:', err);
    }
  }

  /** Диагностика хранилища для /api/v1/health и тестов. */
  public storageInfo() {
    if (this.backend === 'postgres' && this.pg) {
      return {
        backend: 'postgres' as const,
        /** Хост и база без пароля: строка подключения — секрет. */
        target: redactDatabaseUrl(process.env.DATABASE_URL),
        /** Счётчики обновляются при записи; полный подсчёт — в /ready (async). */
        lastSave: this.pg.lastSave,
      };
    }
    if (this.backend === 'sqlite' && this.sqlite) {
      return { backend: 'sqlite' as const, path: DB_PATH, ...this.sqlite.stats() };
    }
    return {
      backend: 'json' as const,
      path: STORE_PATH,
      sizeBytes: fs.existsSync(STORE_PATH) ? fs.statSync(STORE_PATH).size : 0,
      backupExists: fs.existsSync(STORE_BAK_PATH),
    };
  }

  /** Номер текущего запуска сервера (используется для монотонных тиков). */
  public getBootSeq(): number {
    return this.data.meta?.bootSeq ?? 1;
  }

  /**
   * Секрет HMAC для сессионных токенов. Генерируется один раз и живёт в сторе;
   * env `SESSION_SECRET` имеет приоритет (например, для нескольких инстансов).
   */
  public getSessionSecret(): string {
    const fromEnv = process.env.SESSION_SECRET;
    if (fromEnv && fromEnv.length >= 16) return fromEnv;
    if (this.data.meta?.sessionSecret) return this.data.meta.sessionSecret;
    const generated = crypto.randomBytes(32).toString('hex');
    this.data.meta = { ...(this.data.meta ?? { bootSeq: 1 }), sessionSecret: generated };
    this.persistNow();
    return generated;
  }

  /** Все записи refresh-токенов (включая отработавшие — для детекта повтора). */
  public getRefreshTokens(): RefreshRecord[] {
    return this.data.meta?.refreshTokens ?? [];
  }

  public saveRefreshTokens(records: RefreshRecord[]) {
    this.data.meta = {
      ...(this.data.meta ?? { bootSeq: 1 }),
      refreshTokens: records,
    };
    this.persistNow();
  }

  public getUsers(): UserAccount[] {
    return this.data.users;
  }

  public getUser(userId: string): UserAccount | undefined {
    return this.data.users.find((u) => u.id === userId);
  }

  public getDefaultUser(): UserAccount {
    return this.data.users[0];
  }

  // ---------- Инвайты и учётные записи (v3.17) ----------

  /** Все инвайты, новые сверху. */
  public listInvites(): InviteRecord[] {
    return [...(this.data.meta?.invites ?? [])].sort((a, b) => b.createdAt - a.createdAt);
  }

  /**
   * Создание партии инвайтов. Код генерируется заново при коллизии
   * (вероятность ничтожна, но проверка дешёвая).
   */
  public createInvites(options: {
    count: number;
    note: string;
    days: number;
    createdBy: string;
    now?: number;
  }): InviteRecord[] {
    const now = options.now ?? Date.now();
    const existing = new Set((this.data.meta?.invites ?? []).map((i) => i.code));
    const created: InviteRecord[] = [];
    for (let i = 0; i < options.count; i += 1) {
      let code = generateInviteCode();
      while (existing.has(code)) code = generateInviteCode();
      existing.add(code);
      created.push({
        code,
        note: options.note,
        createdAt: now,
        createdBy: options.createdBy,
        expiresAt: inviteExpiry(now, options.days),
        maxUses: 1,
        uses: 0,
        usedBy: [],
        usedAt: null,
        revokedAt: null,
        revokedBy: null,
      });
    }
    this.data.meta = { ...(this.data.meta ?? { bootSeq: 1 }), invites: [...(this.data.meta?.invites ?? []), ...created] };
    this.scheduleSave();
    return created;
  }

  /** Поиск по коду в любом написании (регистр, дефисы, пробелы). */
  public findInvite(code: string): InviteRecord | null {
    const normalized = normalizeInviteCode(code);
    if (!normalized) return null;
    return (this.data.meta?.invites ?? []).find((i) => i.code === normalized) ?? null;
  }

  /**
   * Погашение инвайта. Проверка и запись — в одном месте, чтобы нельзя было
   * погасить один код дважды параллельными запросами.
   */
  public consumeInvite(code: string, userId: string, now = Date.now()): InviteRecord | null {
    const invite = this.findInvite(code);
    if (!checkInvite(invite, now).ok || !invite) return null;
    invite.uses += 1;
    invite.usedBy = [...invite.usedBy, userId];
    invite.usedAt = now;
    this.scheduleSave();
    return invite;
  }

  public revokeInvite(code: string, actorId: string, now = Date.now()): InviteRecord | null {
    const invite = this.findInvite(code);
    if (!invite || invite.revokedAt) return null;
    invite.revokedAt = now;
    invite.revokedBy = actorId;
    this.scheduleSave();
    return invite;
  }

  // ---------- FCM для APK (v3.22) ----------

  public listFcmTokens(userId?: string): FcmTokenRecord[] {
    const all = this.data.meta?.fcmTokens ?? [];
    return userId ? all.filter((item) => item.userId === userId) : [...all];
  }

  /** Один токен — одна запись: повторная регистрация обновляет владельца. */
  public upsertFcmToken(record: FcmTokenRecord): void {
    const rest = (this.data.meta?.fcmTokens ?? []).filter((item) => item.token !== record.token);
    this.data.meta = { ...(this.data.meta ?? { bootSeq: 1 }), fcmTokens: [...rest, record] };
    this.scheduleSave();
  }

  public removeFcmToken(token: string): boolean {
    const all = this.data.meta?.fcmTokens ?? [];
    const next = all.filter((item) => item.token !== token);
    if (next.length === all.length) return false;
    this.data.meta = { ...(this.data.meta ?? { bootSeq: 1 }), fcmTokens: next };
    this.scheduleSave();
    return true;
  }

  public patchFcmToken(token: string, patch: Partial<FcmTokenRecord>): void {
    const all = this.data.meta?.fcmTokens ?? [];
    const index = all.findIndex((item) => item.token === token);
    if (index < 0) return;
    const next = [...all];
    next[index] = { ...next[index], ...patch, token: next[index].token, userId: next[index].userId };
    this.data.meta = { ...(this.data.meta ?? { bootSeq: 1 }), fcmTokens: next };
    this.scheduleSave();
  }

  public deleteFcmTokensForUser(userId: string): number {
    const all = this.data.meta?.fcmTokens ?? [];
    const next = all.filter((item) => item.userId !== userId);
    const removed = all.length - next.length;
    if (removed > 0) {
      this.data.meta = { ...(this.data.meta ?? { bootSeq: 1 }), fcmTokens: next };
      this.scheduleSave();
    }
    return removed;
  }

  // ---------- Web Push (v3.19) ----------

  /** Подписи устройств: все или конкретного пользователя. */
  public listPushSubscriptions(userId?: string): PushSubscriptionRecord[] {
    const all = this.data.meta?.pushSubscriptions ?? [];
    return userId ? all.filter((item) => item.userId === userId) : [...all];
  }

  /**
   * Добавление/замена подписи по endpoint. Endpoint уникален: одно устройство —
   * одна запись, повторная подписка обновляет ключи, а не плодит дубликаты.
   */
  public upsertPushSubscription(record: PushSubscriptionRecord): void {
    const rest = (this.data.meta?.pushSubscriptions ?? []).filter((item) => item.endpoint !== record.endpoint);
    this.data.meta = { ...(this.data.meta ?? { bootSeq: 1 }), pushSubscriptions: [...rest, record] };
    this.scheduleSave();
  }

  public removePushSubscription(endpoint: string): boolean {
    const all = this.data.meta?.pushSubscriptions ?? [];
    const next = all.filter((item) => item.endpoint !== endpoint);
    if (next.length === all.length) return false;
    this.data.meta = { ...(this.data.meta ?? { bootSeq: 1 }), pushSubscriptions: next };
    this.scheduleSave();
    return true;
  }

  public patchPushSubscription(endpoint: string, patch: Partial<PushSubscriptionRecord>): void {
    const all = this.data.meta?.pushSubscriptions ?? [];
    const index = all.findIndex((item) => item.endpoint === endpoint);
    if (index < 0) return;
    const next = [...all];
    next[index] = { ...next[index], ...patch, endpoint: next[index].endpoint, userId: next[index].userId };
    this.data.meta = { ...(this.data.meta ?? { bootSeq: 1 }), pushSubscriptions: next };
    this.scheduleSave();
  }

  /** Удаление всех подписей пользователя (удаление аккаунта, 152-ФЗ). */
  public deletePushSubscriptionsForUser(userId: string): number {
    const all = this.data.meta?.pushSubscriptions ?? [];
    const next = all.filter((item) => item.userId !== userId);
    const removed = all.length - next.length;
    if (removed > 0) {
      this.data.meta = { ...(this.data.meta ?? { bootSeq: 1 }), pushSubscriptions: next };
      this.scheduleSave();
    }
    return removed;
  }

  /** Поиск пользователя по логину (регистр не важен). */
  public getUserByLogin(login: string): UserAccount | null {
    const clean = login.trim().toLowerCase();
    if (!clean) return null;
    return this.data.users.find((u) => (u.login ?? '').toLowerCase() === clean) ?? null;
  }

  /** Создание учётной записи с паролем (регистрация по инвайту). */
  public createUserWithCredentials(input: {
    login: string;
    passwordHash: string;
    displayName: string;
    contact: string;
    inviteCode: string;
    now?: number;
  }): UserAccount {
    const now = input.now ?? Date.now();
    const user: UserAccount = {
      id: `usr-${uuidv4().slice(0, 8)}`,
      displayName: input.displayName.trim() || 'Участник',
      contact: input.contact.trim().toLowerCase(),
      role: 'USER',
      status: 'ACTIVE',
      blockReason: null,
      consent152FzAt: now,
      eduModeAcceptedAt: now,
      createdAt: now,
      login: input.login.trim().toLowerCase(),
      passwordHash: input.passwordHash,
      deletedAt: null,
      inviteCode: input.inviteCode,
    };
    this.data.users.push(user);
    this.data.sessions[user.id] = [
      {
        id: `sess-${uuidv4().slice(0, 8)}`,
        deviceName: 'Android PWA · Текущее устройство',
        ip: '127.0.0.1',
        createdAt: now,
        lastSeenAt: now,
        current: true,
      },
    ];
    this.touchUser(user.id);
    this.touchSession(user.id);
    this.appendLedger(
      user.id,
      'INITIAL_GRANT',
      INITIAL_VIRTUAL_BALANCE,
      null,
      `init:${user.id}`,
      'Стартовый учебный баланс виртуальных баллов',
    );
    this.scheduleSave();
    return user;
  }

  /**
   * Удаление аккаунта пользователем (152-ФЗ, право на удаление).
   *
   * Ledger append-only не трогаем: удалять записи нельзя (иначе ломается
   * аудит и сверка), поэтому персональные данные анонимизируются, а вход
   * закрывается. История прогнозов остаётся обезличенной.
   */
  public deleteAccount(userId: string, now = Date.now()): boolean {
    const user = this.getUser(userId);
    if (!user || user.deletedAt) return false;
    user.displayName = 'Удалённый участник';
    user.contact = `deleted-${user.id}@local`;
    user.login = null;
    user.passwordHash = undefined;
    user.deletedAt = now;
    user.status = 'BLOCKED';
    user.blockReason = 'Аккаунт удалён по запросу пользователя';
    this.data.sessions[user.id] = [];
    this.touchUser(user.id);
    this.touchSession(user.id);
    // Подписи Web Push привязаны к устройству пользователя — после удаления
    // аккаунта они не должны получать уведомления (152-ФЗ).
    const subs = this.data.meta?.pushSubscriptions ?? [];
    if (subs.some((item) => item.userId === user.id)) {
      this.data.meta = {
        ...(this.data.meta ?? { bootSeq: 1 }),
        pushSubscriptions: subs.filter((item) => item.userId !== user.id),
      };
    }
    const fcm = this.data.meta?.fcmTokens ?? [];
    if (fcm.some((item) => item.userId === user.id)) {
      this.data.meta = {
        ...(this.data.meta ?? { bootSeq: 1 }),
        fcmTokens: fcm.filter((item) => item.userId !== user.id),
      };
    }
    this.scheduleSave();
    return true;
  }

  public registerOrLogin(displayName: string, contact: string): UserAccount {
    const cleanContact = contact.trim().toLowerCase();
    const existing = this.data.users.find((u) => u.contact.toLowerCase() === cleanContact);
    if (existing) {
      if (displayName.trim()) {
        existing.displayName = displayName.trim();
        this.touchUser(existing.id);
      }
      this.scheduleSave();
      return existing;
    }
    const now = Date.now();
    const user: UserAccount = {
      id: `usr-${uuidv4().slice(0, 8)}`,
      displayName: displayName.trim() || 'Участник',
      contact: cleanContact,
      role: 'USER',
      status: 'ACTIVE',
      blockReason: null,
      consent152FzAt: now,
      eduModeAcceptedAt: now,
      createdAt: now,
    };
    this.data.users.push(user);
    this.data.sessions[user.id] = [
      {
        id: `sess-${uuidv4().slice(0, 8)}`,
        deviceName: 'Android PWA · Текущее устройство',
        ip: '127.0.0.1',
        createdAt: now,
        lastSeenAt: now,
        current: true,
      },
    ];
    this.touchUser(user.id);
    this.touchSession(user.id);
    this.appendLedger(
      user.id,
      'INITIAL_GRANT',
      INITIAL_VIRTUAL_BALANCE,
      null,
      `init:${user.id}`,
      'Стартовый учебный баланс виртуальных баллов',
    );
    this.addChatMessage(
      user.id,
      'mgr-001',
      'MANAGER',
      'Руководитель проекта',
      `Здравствуйте, ${user.displayName}! Добро пожаловать в учебный тренажёр «Опция». На ваш баланс начислено 10 000 виртуальных баллов.`,
      `welcome:${user.id}`,
      null,
    );
    this.scheduleSave();
    return user;
  }

  public getSessions(userId: string): UserSession[] {
    return this.data.sessions[userId] || [];
  }

  /** Обновляет отметку активности при успешном входе или ротации сессии. */
  public markUserSeen(userId: string, now = Date.now()): void {
    const sessions = this.data.sessions[userId];
    if (!sessions?.length) return;

    let changed = false;
    for (const session of sessions) {
      if (session.current && now > session.lastSeenAt) {
        session.lastSeenAt = now;
        changed = true;
      }
    }
    if (!changed) return;

    this.touchSession(userId);
    this.scheduleSave();
  }

  public revokeOtherSessions(userId: string): { sessions: UserSession[]; revokedCount: number } {
    const all = this.data.sessions[userId] || [];
    const kept = all.filter((s) => s.current);
    const revokedCount = Math.max(0, all.length - kept.length);
    this.data.sessions[userId] = kept;
    this.touchSession(userId);
    this.scheduleSave();
    return { sessions: kept, revokedCount };
  }

  /**
   * Append-only ledger invariant: balance is ALWAYS SUM(delta) across immutable records.
   * Existing ledger entries are NEVER updated or deleted.
   */
  public getBalance(userId: string): number {
    const sum = this.data.ledger
      .filter((e) => e.userId === userId)
      .reduce((acc, e) => acc + e.delta, 0);
    return Math.round(sum * 100) / 100;
  }

  public getLockedStake(userId: string): number {
    const sum = this.data.forecasts
      .filter((f) => f.userId === userId && (f.status === 'OPEN' || f.status === 'SETTLING'))
      .reduce((acc, f) => acc + f.stake, 0);
    return Math.round(sum * 100) / 100;
  }

  public getLedger(userId: string): LedgerEntry[] {
    return this.data.ledger
      .filter((e) => e.userId === userId)
      .sort((a, b) => b.id - a.id);
  }

  public appendLedger(
    userId: string,
    opType: LedgerOpType,
    delta: number,
    refForecastId: string | null,
    idempotencyKey: string,
    note: string,
  ): LedgerEntry {
    const existing = this.data.ledger.find(
      (e) => e.userId === userId && e.idempotencyKey === idempotencyKey,
    );
    if (existing) return existing;

    const current = this.getBalance(userId);
    const roundedDelta = Math.round(delta * 100) / 100;
    const balanceAfter = Math.round((current + roundedDelta) * 100) / 100;
    if (balanceAfter < 0) {
      throw new Error('INSUFFICIENT_BALANCE');
    }

    const entry: LedgerEntry = {
      id: this.data.nextLedgerId++,
      userId,
      opType,
      delta: roundedDelta,
      balanceAfter,
      refForecastId,
      idempotencyKey,
      note,
      createdAt: Date.now(),
    };
    this.data.ledger.push(entry);
    this.dirty.ledger.add(entry.id);
    this.scheduleSave();
    return entry;
  }

  public resetBalance(userId: string): { balance: number; entry: LedgerEntry } {
    const activeCount = this.data.forecasts.filter(
      (f) => f.userId === userId && (f.status === 'OPEN' || f.status === 'SETTLING'),
    ).length;
    if (activeCount > 0) {
      throw new Error('ACTIVE_FORECASTS_EXIST');
    }
    const current = this.getBalance(userId);
    const delta = Math.round((INITIAL_VIRTUAL_BALANCE - current) * 100) / 100;
    const entry = this.appendLedger(
      userId,
      'BALANCE_RESET',
      delta,
      null,
      `reset:${userId}:${Date.now()}`,
      `Сброс виртуального баланса до ${INITIAL_VIRTUAL_BALANCE} б. (история сохранена)`,
    );
    return { balance: entry.balanceAfter, entry };
  }

  public findForecastByClientRequest(userId: string, clientRequestId: string): Forecast | undefined {
    return this.data.forecasts.find(
      (f) => f.userId === userId && f.clientRequestId === clientRequestId,
    );
  }

  public addForecast(forecast: Forecast): Forecast {
    this.data.forecasts.push(forecast);
    this.touchForecast(forecast.id);
    this.scheduleSave();
    return forecast;
  }

  public getOpenForecasts(userId?: string): Forecast[] {
    return this.data.forecasts
      .filter(
        (f) =>
          (f.status === 'OPEN' || f.status === 'SETTLING') &&
          (!userId || f.userId === userId),
      )
      .sort((a, b) => a.expiresAt - b.expiresAt);
  }

  public getUserForecastHistory(userId: string): Forecast[] {
    return this.data.forecasts
      .filter((f) => f.userId === userId && f.status !== 'OPEN' && f.status !== 'SETTLING')
      .sort((a, b) => (b.settledAt || b.openedAt) - (a.settledAt || a.openedAt));
  }

  public getAllUserForecasts(userId: string): Forecast[] {
    return this.data.forecasts
      .filter((f) => f.userId === userId)
      .sort((a, b) => b.openedAt - a.openedAt);
  }

  /** Сохранить личную заметку по уже рассчитанному прогнозу. */
  public saveForecastReflection(
    userId: string,
    forecastId: string,
    reflection: string,
    now = Date.now(),
  ): { forecast: Forecast } | { error: 'NOT_FOUND' | 'FORECAST_NOT_SETTLED' } {
    const forecast = this.data.forecasts.find((item) => item.id === forecastId && item.userId === userId);
    if (!forecast) return { error: 'NOT_FOUND' };
    if (forecast.status === 'OPEN' || forecast.status === 'SETTLING') {
      return { error: 'FORECAST_NOT_SETTLED' };
    }

    const trimmed = reflection.trim();
    forecast.reflection = trimmed || null;
    forecast.reflectionAt = trimmed ? now : null;
    this.touchForecast(forecast.id);
    this.scheduleSave();
    return { forecast };
  }

  public settleForecast(
    forecastId: string,
    status: 'WON' | 'LOST' | 'REFUNDED' | 'VOIDED',
    pEnd: number,
    settlementTickId: number,
    noteOverride?: string,
  ): { forecast: Forecast; balanceAfter: number } | null {
    const f = this.data.forecasts.find((item) => item.id === forecastId);
    if (!f) return null;
    // Immutable terminal states
    if (f.status !== 'OPEN' && f.status !== 'SETTLING') return null;

    const now = Date.now();
    f.status = status;
    f.pEnd = pEnd;
    f.settlementTickId = settlementTickId;
    f.settledAt = now;

    if (status === 'WON') {
      const payout = Math.round(f.stake * (1 + f.payoutK) * 100) / 100;
      f.payoutAmount = payout;
      f.netDelta = Math.round((payout - f.stake) * 100) / 100;
      this.appendLedger(
        f.userId,
        'CREDIT_PAYOUT',
        payout,
        f.id,
        `settle:${f.id}`,
        `Верный прогноз ${f.symbol} (${f.direction}), начисление ×${(1 + f.payoutK).toFixed(2)}`,
      );
    } else if (status === 'REFUNDED' || status === 'VOIDED') {
      f.payoutAmount = f.stake;
      f.netDelta = 0;
      this.appendLedger(
        f.userId,
        'REFUND_STAKE',
        f.stake,
        f.id,
        `settle:${f.id}`,
        noteOverride ??
          (status === 'REFUNDED'
            ? `Равенство цен ${f.symbol} — возврат баллов`
            : `Превышена задержка котировок ${f.symbol} — возврат баллов`),
      );
    } else {
      f.payoutAmount = 0;
      f.netDelta = -f.stake;
    }

    this.touchForecast(f.id);
    this.scheduleSave();
    return { forecast: f, balanceAfter: this.getBalance(f.userId) };
  }

  // Signals (never deleted — immutable telemetry)
  public getSignals(): MarketSignal[] {
    return this.data.signals;
  }

  /**
   * Движок сигналов правит их на месте (исход, статистика) — подсказку о записи
   * он сообщает этим методом, иначе изменения ждали бы страховочной сверки.
   */
  public markSignalsChanged() {
    this.touchSignals();
  }

  public setSignals(signals: MarketSignal[]) {
    this.data.signals = signals;
    this.touchSignals();
    this.scheduleSave();
  }

  public addSignal(sig: MarketSignal) {
    this.data.signals.unshift(sig);
    // Ленту ограничиваем по памяти, но исходы вытесненных сигналов
    // переносим в агрегаты, чтобы статистика стратегий не терялась
    if (this.data.signals.length > 1500) {
      const evicted = this.data.signals.slice(1500);
      this.data.signals = this.data.signals.slice(0, 1500);
      this.absorbEvictedSignals(evicted);
      this.touchSignals();
      this.touchEvicted();
    }
    this.scheduleSave();
  }

  private absorbEvictedSignals(list: MarketSignal[]) {
    if (!this.data.signalEvicted) {
      this.data.signalEvicted = { byStrategy: {}, bySymbol: {} };
    }
    const bump = (counter: SignalCounter | undefined, outcome: MarketSignal['outcome']): SignalCounter => {
      const c = counter ?? { wins: 0, losses: 0, refunds: 0 };
      if (outcome === 'WON') c.wins += 1;
      else if (outcome === 'LOST') c.losses += 1;
      else if (outcome === 'REFUNDED') c.refunds += 1;
      return c;
    };
    for (const sig of list) {
      if (sig.outcome === 'PENDING' || sig.outcome === 'VOIDED') continue;
      const { byStrategy, bySymbol } = this.data.signalEvicted;
      byStrategy[sig.strategyCode] = bump(byStrategy[sig.strategyCode], sig.outcome);
      const key = `${sig.strategyCode}|${sig.symbol}|${sig.durationSec}`;
      bySymbol[key] = bump(bySymbol[key], sig.outcome);
    }
  }

  public getEvictedForStrategy(strategyCode: string): SignalCounter {
    return this.data.signalEvicted?.byStrategy[strategyCode] ?? { wins: 0, losses: 0, refunds: 0 };
  }

  public getEvictedForSymbol(
    strategyCode: string,
    symbol: string,
    durationSec: number,
  ): SignalCounter {
    const key = `${strategyCode}|${symbol}|${durationSec}`;
    return this.data.signalEvicted?.bySymbol[key] ?? { wins: 0, losses: 0, refunds: 0 };
  }

  // Chat
  public getChatMessages(threadUserId: string): ChatMessage[] {
    return this.data.chatMessages
      .filter((m) => m.threadUserId === threadUserId)
      .sort((a, b) => a.createdAt - b.createdAt);
  }

  public addChatMessage(
    threadUserId: string,
    senderId: string,
    senderRole: UserRole,
    senderName: string,
    bodyText: string,
    clientMsgId: string,
    attachment: ChatAttachment | null,
  ): ChatMessage {
    const existing = this.data.chatMessages.find(
      (m) => m.senderId === senderId && m.clientMsgId === clientMsgId,
    );
    if (existing) return existing;

    const msg: ChatMessage = {
      id: uuidv4(),
      threadUserId,
      senderId,
      senderRole,
      senderName,
      bodyText: bodyText.trim(),
      clientMsgId,
      attachment,
      status: 'DELIVERED',
      createdAt: Date.now(),
      readAt: null,
    };
    this.data.chatMessages.push(msg);
    this.touchChat(msg.id);
    this.scheduleSave();
    return msg;
  }

  /**
   * Список диалогов для кабинета руководителя (ТЗ: GET /api/v1/manager/chats).
   * Возвращает последнее сообщение, время, кто написал последним и число
   * непрочитанных руководителем — без полного тела истории.
   */
  public getChatThreads(): Array<{
    userId: string;
    displayName: string;
    status: UserStatus;
    lastMessageAt: number;
    lastMessagePreview: string;
    lastSenderRole: UserRole;
    unreadForManager: number;
    total: number;
  }> {
    const byUser = new Map<string, ChatMessage[]>();
    for (const m of this.data.chatMessages) {
      const list = byUser.get(m.threadUserId) ?? [];
      list.push(m);
      byUser.set(m.threadUserId, list);
    }

    const threads = [];
    for (const [userId, messages] of byUser) {
      messages.sort((a, b) => a.createdAt - b.createdAt);
      const last = messages[messages.length - 1];
      const user = this.getUser(userId);
      const preview = last.attachment
        ? `📎 ${last.bodyText || 'Вложение'}`
        : last.bodyText;
      threads.push({
        userId,
        displayName: user?.displayName ?? 'Неизвестный участник',
        status: (user?.status ?? 'ACTIVE') as UserStatus,
        lastMessageAt: last.createdAt,
        lastMessagePreview: preview.slice(0, 120),
        lastSenderRole: last.senderRole,
        unreadForManager: messages.filter(
          (m) => m.senderRole === 'USER' && m.status !== 'READ',
        ).length,
        total: messages.length,
      });
    }

    return threads.sort((a, b) => b.lastMessageAt - a.lastMessageAt);
  }

  public markChatRead(threadUserId: string, readerRole: UserRole): number {
    const now = Date.now();
    let updated = 0;
    for (const m of this.data.chatMessages) {
      if (m.threadUserId === threadUserId && m.senderRole !== readerRole && m.status !== 'READ') {
        m.status = 'READ';
        m.readAt = now;
        this.touchChat(m.id);
        updated++;
      }
    }
    if (updated > 0) this.scheduleSave();
    return updated;
  }

  // Manager status updates + immutable audit log
  public setUserStatus(
    targetUserId: string,
    status: UserStatus,
    reason: string,
    actorId: string,
    actorName: string,
  ): UserAccount | null {
    const u = this.getUser(targetUserId);
    if (!u) return null;
    u.status = status;
    u.blockReason = status === 'BLOCKED' ? reason : null;
    this.touchUser(targetUserId);
    this.appendAudit(
      actorId,
      actorName,
      status === 'BLOCKED' ? 'USER_BLOCK' : 'USER_UNBLOCK',
      targetUserId,
      reason,
    );
    this.scheduleSave();
    return u;
  }

  public appendAudit(
    actorId: string,
    actorName: string,
    actionType: AdminAuditEntry['actionType'],
    targetUserId: string,
    reason: string,
  ): AdminAuditEntry {
    const entry: AdminAuditEntry = {
      id: this.data.nextAuditId++,
      actorId,
      actorName,
      actionType,
      targetUserId,
      reason,
      createdAt: Date.now(),
    };
    this.data.auditLog.unshift(entry);
    this.scheduleSave();
    return entry;
  }

  public getAuditLog(): AdminAuditEntry[] {
    return this.data.auditLog;
  }
}

export const store = new AppStore();
