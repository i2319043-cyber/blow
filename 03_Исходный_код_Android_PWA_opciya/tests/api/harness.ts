/**
 * Харнесс интеграционных тестов: поднимает настоящий сервер (`tsx server/index.ts`)
 * на свободном порту с отдельным каталогом данных и общается с ним по HTTP.
 *
 * Почему отдельный процесс, а не supertest на импортированном app:
 *  • сервер запускает таймеры (расчёт прогнозов, демо-фид, сигналы), и их
 *    нужно останавливать между тестами;
 *  • так проверяется реальный бутстрап: порт, статика, health, миграция стора.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export interface QaServer {
  base: string;
  port: number;
  dataDir: string;
  logs: () => string;
  stop: () => Promise<void>;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const address = srv.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface StartOptions {
  /** Переиспользовать каталог данных (проверка перезапуска: прогноз пережил рестарт). */
  dataDir?: string;
  /** Дополнительные переменные окружения (например, MANAGER_LOGIN/PASSWORD_HASH). */
  env?: Record<string, string | undefined>;
}

export async function startQaServer(options: StartOptions = {}): Promise<QaServer> {
  const port = await freePort();
  const dataDir = options.dataDir ?? mkdtempSync(join(tmpdir(), 'opciya-qa-'));
  let output = '';

  // Запускаем `node <tsx-cli> server/index.ts` напрямую, без npx/`sh -c`:
  // у npx SIGTERM не доходит до дочернего tsx, сервер оставался жить после
  // теста и «досчитывал» прогнозы в общем DATA_DIR (реально поймано на QA-10b).
  const tsxCli = join(process.cwd(), 'node_modules', 'tsx', 'dist', 'cli.mjs');
  const child: ChildProcess = spawn(process.execPath, [tsxCli, 'server/index.ts'], {
    cwd: process.cwd(),
    // Своя группа процессов: убиваем всё дерево одним kill(-pid)
    detached: true,
    env: {
      ...process.env,
      API_PORT: String(port),
      DATA_DIR: dataDir,
      STORE_BACKEND: 'json',
      // Демо-код руководителя и комфортные лимиты: тесты не должны упираться
      // в 5 попыток входа руководителя, это отдельный сценарий QA-14.
      MANAGER_DEMO_CODE: 'QA-MANAGER',
      SESSION_SECRET: 'qa-secret-0123456789abcdef',
      NODE_ENV: 'test',
      ...options.env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  child.stdout?.on('data', (d: Buffer) => {
    output += d.toString();
  });
  child.stderr?.on('data', (d: Buffer) => {
    output += d.toString();
  });

  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 30_000;
  for (;;) {
    if (child.exitCode !== null) {
      throw new Error(`сервер завершился при старте (код ${child.exitCode}):\n${output}`);
    }
    try {
      const res = await fetch(`${base}/api/v1/health`);
      if (res.ok) break;
    } catch {
      /* сервер ещё поднимается */
    }
    if (Date.now() > deadline) throw new Error(`сервер не поднялся за 30 с:\n${output}`);
    await sleep(200);
  }

  return {
    base,
    port,
    dataDir,
    logs: () => output,
    stop: async () => {
      if (child.exitCode !== null) return;
      const pid = child.pid;
      const killTree = (signal: NodeJS.Signals) => {
        if (!pid) return;
        try {
          process.kill(-pid, signal);
        } catch {
          try {
            child.kill(signal);
          } catch {
            /* процесс уже завершился */
          }
        }
      };
      killTree('SIGTERM');
      const stopDeadline = Date.now() + 10_000;
      while (child.exitCode === null && Date.now() < stopDeadline) await sleep(50);
      // Группа могла пережить родителя (tsx завершается раньше дочернего node) —
      // SIGKILL по группе обязателен, иначе сервер остаётся жить после теста.
      killTree('SIGKILL');
    },
  };
}

export interface ApiResponse<T = any> {
  status: number;
  data: T;
  headers: Headers;
}

export function makeApi(base: string) {
  return async function api<T = any>(
    path: string,
    init: { method?: string; body?: unknown; token?: string; headers?: Record<string, string> } = {},
  ): Promise<ApiResponse<T>> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(init.token ? { 'x-session-token': init.token } : {}),
      ...init.headers,
    };
    const res = await fetch(`${base}${path}`, {
      method: init.method ?? (init.body ? 'POST' : 'GET'),
      headers,
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
    const text = await res.text();
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    return { status: res.status, data: data as T, headers: res.headers };
  };
}

export interface Session {
  token: string;
  refreshToken: string;
  userId: string;
  balance: number;
}

/** Вход пользователя (152-ФЗ + учебный режим) со своим контактом. */
export async function login(
  api: ReturnType<typeof makeApi>,
  contact: string,
): Promise<Session> {
  const res = await api<{
    user: { id: string };
    balance: number;
    sessionToken: string;
    refreshToken: string;
  }>('/api/v1/auth/session', {
    body: { displayName: 'QA', contact, consent152Fz: true, acceptEduMode: true },
  });
  if (res.status !== 200) throw new Error(`login failed: ${res.status} ${JSON.stringify(res.data)}`);
  return {
    token: res.data.sessionToken,
    refreshToken: res.data.refreshToken,
    userId: res.data.user.id,
    balance: res.data.balance,
  };
}

/** Токен руководителя (демо-код из env, 2FA уже подтверждена выдачей). */
export async function managerLogin(api: ReturnType<typeof makeApi>): Promise<string> {
  const res = await api<{ sessionToken: string }>('/api/v1/auth/manager-session', {
    body: { managerCode: 'QA-MANAGER' },
  });
  if (res.status !== 200) throw new Error(`manager login failed: ${res.status}`);
  return res.data.sessionToken;
}

export { sleep };
