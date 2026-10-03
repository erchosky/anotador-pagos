import { describe, expect, it } from 'vitest';
import { clientAddress, loginRules } from './login-rules';

describe('login rate-limit rules', () => {
  it('limits identity + address tightly, address and identity alone more loosely', () => {
    const rules = loginRules('Chosky', '203.0.113.9');
    expect(rules.map((r) => r.key)).toEqual(['login:chosky:203.0.113.9', 'login-ip:203.0.113.9', 'login-id:chosky']);
    const [pair, ip, id] = rules;
    expect(pair!.limit).toBeLessThan(ip!.limit);
    expect(ip!.limit).toBeLessThan(id!.limit);
    // Five wrong passwords from one place lock that place out, not the account.
    expect(pair!.limit).toBe(5);
  });

  it('reads the first forwarded address, falls back to x-real-ip, then to unknown', () => {
    expect(clientAddress(new Headers({ 'x-forwarded-for': '198.51.100.7, 10.0.0.1' }))).toBe('198.51.100.7');
    expect(clientAddress(new Headers({ 'x-real-ip': '198.51.100.8' }))).toBe('198.51.100.8');
    expect(clientAddress(new Headers())).toBe('unknown');
    expect(clientAddress(new Headers({ 'x-forwarded-for': 'x'.repeat(200) })).length).toBe(64);
  });
});
