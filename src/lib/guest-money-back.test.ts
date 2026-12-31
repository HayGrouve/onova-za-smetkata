import { describe, expect, it } from 'vitest'
import { moneyBackForPhone, settledBigNumber } from './guest-money-back.ts'
import { GUEST_MONEY_COPY } from './money-back-copy.ts'

const seat = (
  id: string,
  name: string,
  overpaid: Array<{ toId: string; cents: number }> = [],
  returned: Array<{ toId: string; cents: number }> = [],
) => ({ id, name, overpaid, returned })

describe('guest-money-back', () => {
  it('aggregates own and covered overpay per sender and counts only returns to this phone’s seat', () => {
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

    // Merges one sender across own + covered seat into a single line
    expect(
      moneyBackForPhone(
        [
          seat('bobi', 'Боби', [{ toId: 'bobi', cents: 3 }]),
          seat('maria', 'Мария', [{ toId: 'bobi', cents: 330 }]),
        ],
        'bobi',
      ),
    ).toMatchObject({
      overpaidCents: 333,
      overpaid: [{ cents: 333, forName: 'теб и Мария', fromName: null }],
    })

    // Keeps covered seat's own cash separate from sender's transfer; ignores returns to covered seat
    expect(
      moneyBackForPhone(
        [
          seat('bobi', 'Боби', [], [{ toId: 'bobi', cents: 150 }]),
          seat(
            'maria',
            'Мария',
            [
              { toId: 'bobi', cents: 100 },
              { toId: 'maria', cents: 200 },
            ],
            [{ toId: 'maria', cents: 200 }],
          ),
        ],
        'bobi',
      ),
    ).toEqual({
      overpaidCents: 300,
      returnedCents: 150,
      overpaid: [
        { cents: 100, forName: 'Мария', fromName: null },
        { cents: 200, forName: null, fromName: 'Мария' },
      ],
    })
  })

  it('settledBigNumber chooses net gave, paidFor, or share label accurately', () => {
    const C = GUEST_MONEY_COPY
    const me = (owedCents: number) => ({ name: 'теб', owedCents })
    const maria = (owedCents: number) => ({ name: 'Мария', owedCents })

    expect(
      settledBigNumber({
        sentByMeCents: 770,
        returnedCents: 330,
        seats: [me(440), maria(0)],
      }),
    ).toEqual({ cents: 440, label: C.gave })
    expect(
      settledBigNumber({
        sentByMeCents: 550,
        returnedCents: 0,
        seats: [me(220), maria(330)],
      }),
    ).toEqual({ cents: 550, label: C.paidFor(['теб', 'Мария']) })
    expect(
      settledBigNumber({
        sentByMeCents: 770,
        returnedCents: 0,
        seats: [me(220), maria(330)],
      }),
    ).toEqual({ cents: 770, label: C.gave })
    expect(
      settledBigNumber({
        sentByMeCents: 0,
        returnedCents: 0,
        seats: [me(330)],
      }),
    ).toEqual({ cents: 330, label: C.share })
  })
})
