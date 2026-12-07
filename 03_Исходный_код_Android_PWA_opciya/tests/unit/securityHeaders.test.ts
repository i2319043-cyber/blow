import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { securityHeaders } from '../../server/images.js';

describe('production CSP', () => {
  it('разрешает только same-origin скрипты, а boot script вынесен из inline', () => {
    const headers = new Map<string, string>();
    let continued = false;
    const response = { setHeader: (name: string, value: string) => headers.set(name, value) };
    securityHeaders(true)({ path: '/' }, response, () => { continued = true; });

    const csp = headers.get('Content-Security-Policy') ?? '';
    expect(csp).toContain("script-src 'self'");
    expect(csp).not.toContain("script-src 'self' 'unsafe-inline'");
    expect(continued).toBe(true);

    const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
    expect(html).toContain('<script src="/boot.js"></script>');
    expect(html).not.toMatch(/<script\s*>(?!\s*<\/script>)/i);
  });

  it('сохраняет базовые заголовки безопасности и строгий CSP в production', () => {
    const headers = new Map<string, string>();
    const response = { setHeader: (name: string, value: string) => headers.set(name, value) };
    securityHeaders(true)({ path: '/' }, response, () => undefined);
    expect(headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(headers.get('X-Frame-Options')).toBe('SAMEORIGIN');
    expect(headers.get('Strict-Transport-Security')).toContain('max-age=31536000');
  });
});
