/**
 * Типы для `restore-drill.mjs`: файл написан на чистом ESM без сборки, чтобы
 * запускаться на VPS без `npm install`, но тест на него импортирует.
 */
export interface DrillCheck {
  name: string;
  status: 'pass' | 'warn' | 'fail';
  detail: string;
}

export interface DrillReport {
  ok: boolean;
  fatal?: boolean;
  error?: string;
  backup?: string;
  restoredPath?: string | null;
  workDir?: string | null;
  counts?: Record<string, number>;
  money?: {
    ledgerRows: number;
    ledgerSum: number;
    ledgerMaxId: number;
    ledgerFirstAt: number | null;
    ledgerLastAt: number | null;
    forecastRows: number;
    forecastOpen: number;
  };
  elapsedMs: number;
  checks: DrillCheck[];
}

export interface DrillOptions {
  backup?: string;
  backupDir?: string;
  live?: string;
  outDir?: string;
  keep?: boolean;
}

export function runDrill(options?: DrillOptions): Promise<DrillReport>;
