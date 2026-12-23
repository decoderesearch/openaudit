import { describe, expect, it } from 'vitest';
import { isBadRequest } from './bad-request';

describe('isBadRequest', () => {
  it('knows a malformed action body', () => {
    expect(isBadRequest(new Error('Invalid reference.'), 'action')).toBe(true);
    expect(isBadRequest(new Error('Connection closed.'), 'action')).toBe(true);
  });
  it.each([
    'The router state header was sent but could not be parsed.',
    'The router state header was too large.',
    'Multiple router state headers were sent. This is not allowed.',
  ])('knows a malformed router state header: %s', (message) => {
    expect(isBadRequest(new Error(message), 'render')).toBe(true);
    expect(isBadRequest(new Error(message), 'action')).toBe(false);
    expect(isBadRequest(new Error(message), 'route')).toBe(false);
    expect(isBadRequest(new Error(message), undefined)).toBe(false);
  });
  it('leaves other errors alone', () => {
    expect(isBadRequest(new Error('Invalid reference.'), 'render')).toBe(false);
    expect(isBadRequest(new TypeError("Cannot read properties of undefined (reading 'id')"), 'action')).toBe(false);
    expect(isBadRequest(new TypeError("Cannot read properties of undefined (reading 'id')"), 'render')).toBe(false);
    expect(isBadRequest('Invalid reference.', 'action')).toBe(false);
    expect(isBadRequest('The router state header was too large.', 'render')).toBe(false);
  });
});
