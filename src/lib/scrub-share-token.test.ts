import { describe, expect, it } from 'vitest'
import { scrubEventUrl, scrubShareToken } from './scrub-share-token.ts'

describe('scrubShareToken', () => {
  it('strips t= share tokens from URLs and analytics events while keeping other params and paths intact', () => {
    for (const [input, expected] of [
      ['/bills/abc/join?t=secret', '/bills/abc/join'],
      [
        'https://smetkata.onovaza.com/bills/abc/claim?t=secret&mode=x',
        'https://smetkata.onovaza.com/bills/abc/claim?mode=x',
      ],
      ['/bills/abc/pay?mode=x&t=secret', '/bills/abc/pay?mode=x'],
      ['/bills/abc/pay?a=1&t=secret&b=2#top', '/bills/abc/pay?a=1&b=2#top'],
      ['/bills/abc/join?t=secret#top', '/bills/abc/join#top'],
      ['GET /bills/abc/join?t=secret 200', 'GET /bills/abc/join 200'],
      ['/join?t=one&t=two', '/join'],
      ['/bills/abc?at=1&format=2', '/bills/abc?at=1&format=2'],
      ['/login?redirect=%2Fbills%2Fabc', '/login?redirect=%2Fbills%2Fabc'],
      ['/bills/t=1', '/bills/t=1'],
    ] as const) {
      expect(scrubShareToken(input)).toBe(expected)
    }

    expect(
      scrubEventUrl({ type: 'pageview', url: '/bills/a/join?t=x' }),
    ).toEqual({ type: 'pageview', url: '/bills/a/join' })
  })
})
