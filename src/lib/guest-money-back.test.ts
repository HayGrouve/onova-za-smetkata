import { describe, expect, it } from 'vitest'
import { moneyBackForPhone, settledPaidCents } from './guest-money-back.ts'

const seat = (
  id: string,
  name: string,
  overpaid: Array<{ toId: string; cents: number }> = [],
  returned: Array<{ toId: string; cents: number }> = [],
  kept: Array<{ toId: string; cents: number }> = [],
) => ({ id, name, overpaid, returned, kept })

describe('moneyBackForPhone', () => {
  it('reads this phone’s own overpay as „Даде …“', () => {
    expect(
      moneyBackForPhone(
        [seat('ani', 'Ани', [{ toId: 'ani', cents: 880 }])],
        'ani',
      ),
    ).toEqual({
      overpaidCents: 880,
      returnedCents: 0,
      keptCents: 0,
      overpaid: [{ cents: 880, forName: null, fromName: null }],
    })
  })

  it('says whose Share this phone overpaid for', () => {
    const result = moneyBackForPhone(
      [
        seat('bobi', 'Боби'),
        seat('maria', 'Мария', [{ toId: 'bobi', cents: 330 }]),
      ],
      'bobi',
    )
    expect(result.overpaid).toEqual([
      { cents: 330, forName: 'Мария', fromName: null },
    ])
  })

  it('names the Covered seat when the overpay is its own money', () => {
    // Мария's own cash is the overpaid part, not Боби's transfer.
    const result = moneyBackForPhone(
      [
        seat('bobi', 'Боби'),
        seat('maria', 'Мария', [
          { toId: 'bobi', cents: 100 },
          { toId: 'maria', cents: 200 },
        ]),
      ],
      'bobi',
    )
    expect(result.overpaidCents).toBe(300)
    expect(result.overpaid).toEqual([
      { cents: 100, forName: 'Мария', fromName: null },
      { cents: 200, forName: null, fromName: 'Мария' },
    ])
  })

  it('counts only what came back to this phone’s own seat as returned', () => {
    const result = moneyBackForPhone(
      [
        seat('bobi', 'Боби', [], [{ toId: 'bobi', cents: 150 }]),
        seat('maria', 'Мария', [], [{ toId: 'maria', cents: 200 }]),
      ],
      'bobi',
    )
    expect(result.returnedCents).toBe(150)
    expect(result.overpaid).toEqual([])
  })

  it('counts only this phone’s own money the Host kept', () => {
    const result = moneyBackForPhone(
      [
        seat('bobi', 'Боби', [], [], [{ toId: 'bobi', cents: 120 }]),
        seat('maria', 'Мария', [], [], [{ toId: 'maria', cents: 90 }]),
      ],
      'bobi',
    )
    expect(result.keptCents).toBe(120)
    expect(result.overpaidCents).toBe(0)
  })
})

describe('settledPaidCents', () => {
  it('shows the Share once the overpay came back', () => {
    expect(
      settledPaidCents({
        sentByMeCents: 1210,
        returnedCents: 880,
        owedCents: 330,
      }),
    ).toBe(330)
  })

  it('shows what was sent while some of it is still to come back', () => {
    expect(
      settledPaidCents({
        sentByMeCents: 550,
        returnedCents: 0,
        owedCents: 220,
      }),
    ).toBe(550)
  })

  it('never shows less than the Share', () => {
    expect(
      settledPaidCents({ sentByMeCents: 0, returnedCents: 0, owedCents: 300 }),
    ).toBe(300)
  })
})
