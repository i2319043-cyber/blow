/// <reference types="vite/client" />

/**
 * Переменные сборки (v3.30).
 *
 * `VITE_API_BASE` — адрес API для APK: WebView отдаёт бандл с https://localhost,
 * поэтому относительные запросы нужно к чему-то прикрепить. Пусто в браузере.
 */
interface ImportMetaEnv {
  readonly VITE_API_BASE?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
