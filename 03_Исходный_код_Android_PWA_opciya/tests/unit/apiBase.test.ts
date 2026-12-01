/**
 * Адрес API для APK (v3.30).
 *
 * Ошибка здесь не видна в браузере вообще: PWA работает на относительных
 * запросах, а в установленном APK WebView отдаёт бандл с `https://localhost`,
 * и `/api/v1/...` уходит в пустоту. Поэтому правила разбора проверяются тестом,
 * а не «попробуем на телефоне».
 */
import { describe, expect, it } from 'vitest';
import { apiUrl, readApiBase, warnMissingApiBase, wsUrl } from '../../src/utils/apiBase.js';

describe('readApiBase', () => {
  it('принимает https и убирает хвостовой слэш', () => {
    expect(readApiBase('https://opciya.example.com')).toBe('https://opciya.example.com');
    expect(readApiBase('https://opciya.example.com/')).toBe('https://opciya.example.com');
    expect(readApiBase('  https://opciya.example.com//  ')).toBe('https://opciya.example.com');
  });

  it('кириллический домен приводится к punycode — так его и понимает браузер', () => {
    // Это не ошибка: URL со «опция.рф» браузер сам превращает в xn--…,
    // и запрос уходит на правильный хост.
    expect(readApiBase('https://опция.рф')).toBe('https://xn--h1ald2a9b.xn--p1ai');
  });

  it('сохраняет путь, если API живёт под префиксом', () => {
    expect(readApiBase('https://example.com/opciya')).toBe('https://example.com/opciya');
    expect(readApiBase('https://example.com/opciya/')).toBe('https://example.com/opciya');
  });

  it('пустое значение и мусор дают пустую базу, а не «относительные запросы наугад»', () => {
    expect(readApiBase(undefined)).toBe('');
    expect(readApiBase(null)).toBe('');
    expect(readApiBase('   ')).toBe('');
    expect(readApiBase('опция.рф')).toBe('');
    expect(readApiBase('//опция.рф')).toBe('');
    expect(readApiBase('ftp://опция.рф')).toBe('');
  });

  it('http разрешён — для локального стенда и отладки на устройстве', () => {
    expect(readApiBase('http://192.168.1.10:3001')).toBe('http://192.168.1.10:3001');
  });
});

describe('apiUrl', () => {
  it('без базы оставляет относительный путь (браузер и PWA)', () => {
    expect(apiUrl('', '/api/v1/health')).toBe('/api/v1/health');
  });

  it('с базой делает абсолютный адрес', () => {
    expect(apiUrl('https://opciya.example.com', '/api/v1/health')).toBe('https://opciya.example.com/api/v1/health');
    expect(apiUrl('https://example.com/opciya', 'api/v1/health')).toBe(
      'https://example.com/opciya/api/v1/health',
    );
  });

  it('абсолютные адреса не переписывает', () => {
    expect(apiUrl('https://opciya.example.com', 'https://other.example.org/api')).toBe('https://other.example.org/api');
  });
});

describe('wsUrl', () => {
  const location = { protocol: 'https:', host: 'opciya.example.com' };

  it('без базы использует текущий хост и wss для https', () => {
    expect(wsUrl('', location, { token: 'abc' })).toBe('wss://opciya.example.com/ws?token=abc');
    expect(wsUrl('', { protocol: 'http:', host: '127.0.0.1:5173' }, { userId: 'u1' })).toBe(
      'ws://127.0.0.1:5173/ws?userId=u1',
    );
  });

  it('с базой берёт хост API: в APK страница живёт на localhost', () => {
    expect(wsUrl('https://opciya.example.com', { protocol: 'https:', host: 'localhost' }, { token: 'abc' })).toBe(
      'wss://opciya.example.com/ws?token=abc',
    );
    // Локальный стенд по http — сокет тоже ws
    expect(wsUrl('http://192.168.1.10:3001', { protocol: 'https:', host: 'localhost' }, { token: 't' })).toBe(
      'ws://192.168.1.10:3001/ws?token=t',
    );
  });

  it('токен приоритетнее userId, спецсимволы кодируются', () => {
    const url = wsUrl('https://opciya.example.com', location, { token: 'a b+c', userId: 'u1' });
    expect(url).toBe('wss://opciya.example.com/ws?token=a+b%2Bc');
    expect(url).not.toContain('userId');
  });

  it('без токена и без userId — просто /ws', () => {
    expect(wsUrl('https://opciya.example.com', location, {})).toBe('wss://opciya.example.com/ws');
  });
});

describe('warnMissingApiBase', () => {
  it('молчит в браузере и когда база задана', () => {
    const calls: unknown[] = [];
    const original = console.warn;
    console.warn = (...args: unknown[]) => calls.push(args);
    try {
      warnMissingApiBase(undefined, false);
      warnMissingApiBase('https://opciya.example.com', true);
    } finally {
      console.warn = original;
    }
    expect(calls).toHaveLength(0);
  });

  it('предупреждает в оболочке без базы', () => {
    const calls: string[] = [];
    const original = console.warn;
    console.warn = (...args: unknown[]) => calls.push(args.join(' '));
    try {
      warnMissingApiBase(undefined, true);
    } finally {
      console.warn = original;
    }
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('VITE_API_BASE');
  });
});
