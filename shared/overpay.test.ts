import { describe, expect, it } from 'vitest'
import { giveBackFirstText, seatOverpay, sentBySeat } from './overpay'
import type { PaymentRecord } from './overpay'

const cash = (cents: number, paidAt: number): PaymentRecord => ({
  participantId: 'x',
  amountCents: cents,
  paidAt,
})
const coveredBy = (
  sender: string,
  cents: number,
  paidAt: number,
): PaymentRecord => ({
  participantId: 'x',
  amountCents: cents,
  paidAt,
  paidByParticipantId: sender,
})
const refund = (to: string, cents: number, paidAt: number): PaymentRecord => ({
  participantId: 'x',
  amountCents: -cents,
  paidAt,
  refundToParticipantId: to,
})

describe('seatOverpay', () => {
  it('is nothing while the seat paid at most its Share', () => {
    expect(
      seatOverpay({ seatId: 'x', owedCents: 500, payments: [cash(500, 1)] }),
    ).toEqual({ open: [], returned: [], paidCents: 500 })
  })

  it('splits the overpay by sender, newest payment first', () => {
    // X paid 5 € cash, then B covered X for 15 €; X's Units moved away.
    const payments = [cash(500, 1), coveredBy('b', 1500, 2)]
    expect(seatOverpay({ seatId: 'x', owedCents: 0, payments }).open).toEqual([
      { toId: 'b', cents: 1500 },
      { toId: 'x', cents: 500 },
    ])
    // With 6 € of Share left, only the newest money goes back.
    expect(seatOverpay({ seatId: 'x', owedCents: 600, payments }).open).toEqual(
      [{ toId: 'b', cents: 1400 }],
    )
  })

  it('takes a refund off the person it went to', () => {
    const payments = [
      cash(500, 1),
      coveredBy('b', 1500, 2),
      refund('b', 1500, 3),
    ]
    expect(seatOverpay({ seatId: 'x', owedCents: 0, payments })).toEqual({
      open: [{ toId: 'x', cents: 500 }],
      returned: [{ toId: 'b', cents: 1500 }],
      paidCents: 2000,
    })
  })

  it('has nothing open once everything went back', () => {
    const payments = [cash(1100, 1), refund('x', 800, 2)]
    expect(seatOverpay({ seatId: 'x', owedCents: 300, payments })).toEqual({
      open: [],
      returned: [{ toId: 'x', cents: 800 }],
      paidCents: 1100,
    })
  })

  it('ignores other seats and breaks paidAt ties by creation time', () => {
    const payments: PaymentRecord[] = [
      { ...coveredBy('a', 300, 5), _creationTime: 1 },
      { ...coveredBy('b', 300, 5), _creationTime: 2 },
      { participantId: 'y', amountCents: 999, paidAt: 9 },
    ]
    expect(seatOverpay({ seatId: 'x', owedCents: 400, payments }).open).toEqual(
      [{ toId: 'b', cents: 200 }],
    )
  })
})

describe('sentBySeat', () => {
  it('counts what the seats paid and covered, not refunds', () => {
    const payments: PaymentRecord[] = [
      { participantId: 'me', amountCents: 300, paidAt: 1 },
      {
        participantId: 'bobi',
        amountCents: 400,
        paidAt: 1,
        paidByParticipantId: 'me',
      },
      { participantId: 'bobi', amountCents: 200, paidAt: 2 },
      {
        participantId: 'bobi',
        amountCents: -200,
        paidAt: 3,
        refundToParticipantId: 'me',
      },
    ]
    expect(sentBySeat(payments, 'me')).toBe(700)
  })

  it("does not count a Covered seat's own cash as sent by the covering phone", () => {
    // Мария pays 2,00 € in cash; Боби transfers 8,00 € for her.
    const payments: PaymentRecord[] = [
      { participantId: 'maria', amountCents: 200, paidAt: 1 },
      {
        participantId: 'maria',
        amountCents: 800,
        paidAt: 2,
        paidByParticipantId: 'bobi',
      },
    ]
    expect(sentBySeat(payments, 'bobi')).toBe(800)
  })
})

describe('giveBackFirstText', () => {
  it('names one, two or three people', () => {
    expect(giveBackFirstText([{ name: 'Ани', amount: '1,50 €' }])).toBe(
      'Първо върни 1,50 € на Ани.',
    )
    expect(
      giveBackFirstText([
        { name: 'Ани', amount: '1,50 €' },
        { name: 'Боби', amount: '3,30 €' },
      ]),
    ).toBe('Първо върни 1,50 € на Ани и 3,30 € на Боби.')
    expect(
      giveBackFirstText([
        { name: 'Ани', amount: '1 €' },
        { name: 'Боби', amount: '2 €' },
        { name: 'Вики', amount: '3 €' },
      ]),
    ).toBe('Първо върни 1 € на Ани, 2 € на Боби и 3 € на Вики.')
  })
})
