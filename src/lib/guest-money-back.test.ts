import { describe, expect, it } from 'vitest'
import { moneyBackForPhone, settledBigNumber } from './guest-money-back.ts'
import { GUEST_MONEY_COPY } from './money-back-copy.ts'

const seat = (
  id: string,
  name: string,
  overpaid: Array<{ toId: string; cents: number }> = [],
  returned: Array<{ toId: string; cents: number }> = [],
) => ({ id, name, overpaid, returned })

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

  it('merges one sender’s money over every seat into one line', () => {
    // 3 cents on Боби's own seat and 3,30 € on Мария's: one ask, never a
    // separate 3-cent one.
    const result = moneyBackForPhone(
      [
        seat('bobi', 'Боби', [{ toId: 'bobi', cents: 3 }]),
        seat('maria', 'Мария', [{ toId: 'bobi', cents: 330 }]),
      ],
      'bobi',
    )
    expect(result.overpaid).toEqual([
      { cents: 333, forName: 'теб и Мария', fromName: null },
    ])
    expect(result.overpaidCents).toBe(333)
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
})

describe('settledBigNumber', () => {
  const C = GUEST_MONEY_COPY
  const me = (owedCents: number) => ({ name: 'теб', owedCents })
  const maria = (owedCents: number) => ({ name: 'Мария', owedCents })
  it.each([
    // Боби sent 7,70 € for himself and Мария, whose Share went to 0, and got
    // 3,30 € back: he gave 4,40 €, all of it for himself.
    [
      'net of what came back, once the other seat owes nothing',
      770,
      330,
      [me(440), maria(0)],
      440,
      C.gave,
    ],
    [
      'for both, when both owe and the net is their Shares',
      550,
      0,
      [me(220), maria(330)],
      550,
      C.paidFor(['теб', 'Мария']),
    ],
    [
      'for both, money back to come',
      770,
      0,
      [me(220), maria(330)],
      770,
      C.gave,
    ],
    ['one seat, money back', 1210, 880, [me(330)], 330, C.gave],
    ['one seat, a few cents short', 100, 0, [me(101)], 100, C.gave],
    ['nothing sent from this phone', 0, 0, [me(330)], 330, C.share],
  ] as const)('%s', (_, sentByMeCents, returnedCents, seats, cents, label) => {
    expect(settledBigNumber({ sentByMeCents, returnedCents, seats })).toEqual({
      cents,
      label,
    })
  })
})
