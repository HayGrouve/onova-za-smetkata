import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import { formatEurInput, parseEurInputStrict } from './eur'
import { EUR_CENTS_MAX } from './constants'

describe('validation/eur', () => {
  it('parses valid Bulgarian/dot/spaced/leading-decimal EUR inputs and rejects partial, negative, or overflow inputs', () => {
    expect(parseEurInputStrict('12,50')).toEqual({ ok: true, cents: 1250 })
    expect(parseEurInputStrict('12.50')).toEqual({ ok: true, cents: 1250 })
    expect(parseEurInputStrict('1 234,50')).toEqual({ ok: true, cents: 123450 })
    expect(parseEurInputStrict('1\u00a0234')).toEqual({
      ok: true,
      cents: 123400,
    })
    expect(parseEurInputStrict(',50')).toEqual({ ok: true, cents: 50 })
    expect(parseEurInputStrict('.5')).toEqual({ ok: true, cents: 50 })

    const overflow = (EUR_CENTS_MAX / 100 + 1).toFixed(2)
    for (const bad of [
      '',
      ',',
      'abc',
      '-1',
      overflow,
      '12 345,67',
      '1.234,50',
      '1,234.50',
      '1e3',
      '12abc',
      '1,2,3',
      '12 3',
      '0x10',
      '4,567',
    ]) {
      expect(parseEurInputStrict(bad).ok).toBe(false)
    }
  })

  it('formatEurInput round-trips cleanly through parseEurInputStrict (fast-check)', () => {
    expect(formatEurInput(5)).toBe('0,05')
    expect(formatEurInput(0)).toBe('0,00')
    fc.assert(
      fc.property(fc.integer({ min: 0, max: EUR_CENTS_MAX }), (cents) => {
        expect(parseEurInputStrict(formatEurInput(cents))).toEqual({
          ok: true,
          cents,
        })
      }),
    )
  })
})
