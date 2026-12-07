import type express from 'express';
import { describe, expect, it } from 'vitest';
import { clientKey } from '../../server/rateLimit.js';

describe('rate limit client identity', () => {
  it('uses Express trusted-proxy result rather than parsing a client-supplied XFF', () => {
    const req = {
      ip: '203.0.113.8',
      socket: { remoteAddress: '127.0.0.1' },
      header: () => '198.51.100.77',
    } as unknown as express.Request;
    expect(clientKey(req)).toBe('203.0.113.8');
  });
});
