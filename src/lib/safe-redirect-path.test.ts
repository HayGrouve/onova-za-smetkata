import { describe, expect, it } from 'vitest'
import { safeRedirectPath } from './safe-redirect-path.ts'

describe('safeRedirectPath', () => {
  it('allows same-origin paths and refuses protocol-relative, encoded, cross-origin, and non-string redirects', () => {
    expect(safeRedirectPath('/bills/abc?x=1#h')).toBe('/bills/abc?x=1#h')
    expect(safeRedirectPath('/')).toBe('/')

    for (const bad of [
      '//evil.com',
      '///evil.com',
      '/\\evil.com',
      '/\\/evil.com',
      '/\t/evil.com',
      '/%2F%2Fevil.com',
      '/%5Cevil.com',
      '/%',
      'https://evil.com',
      'https://evil.com/bills',
      'javascript:alert(1)',
      'bills/abc',
      '',
      undefined,
      ['/bills'],
    ]) {
      expect(safeRedirectPath(bad)).toBeUndefined()
    }
  })
})
