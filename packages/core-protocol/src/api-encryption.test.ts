import { expect, it } from 'vitest';
import { credentialHint } from './api-encryption.ts';

it('a credential shows its last characters, a password none', () => {
  expect(credentialHint({ token: 'glpat-0123456789' })).toBe('6789');
  expect(credentialHint({ token: 'short' })).toBe('');
  expect(credentialHint({ password: 'long-enough-password' })).toBe('');
  expect(credentialHint({})).toBe('');
});
