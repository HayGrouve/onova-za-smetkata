import { describe, expect, it } from 'vitest'
import {
  parsePaymentAmountInput,
  validatePaymentAdd,
  validatePaymentAddForm,
  validateReceivedTransfer,
} from './payment-amount-schema'
import { PAYMENT_NOTE_MAX } from './validation/constants'

describe('payment-amount-schema', () => {
  it('validates form inputs, remaining cap, and note limits', () => {
    expect(parsePaymentAmountInput('12,50')).toEqual({ ok: true, cents: 1250 })
    expect(parsePaymentAmountInput('abc').ok).toBe(false)

    expect(
      validatePaymentAddForm(
        { amountInput: '12,50' },
        { remainingCents: 2000 },
      ),
    ).toMatchObject({ ok: true, data: { amountCents: 1250 } })
    expect(
      validatePaymentAddForm({ amountInput: '5,00' }, { remainingCents: 500 })
        .ok,
    ).toBe(true)
    expect(
      validatePaymentAddForm({ amountInput: '0,00' }, { remainingCents: 2000 })
        .ok,
    ).toBe(false)
    expect(
      validatePaymentAddForm({ amountInput: '10,00' }, { remainingCents: 500 })
        .ok,
    ).toBe(false)
    expect(
      validatePaymentAddForm(
        { amountInput: '1,00', note: 'x'.repeat(PAYMENT_NOTE_MAX + 1) },
        { remainingCents: 500 },
      ).ok,
    ).toBe(false)
  })

  it('validates server payment adds (capped at owed) vs received transfers (allowed over owed)', () => {
    expect(
      validatePaymentAdd(
        { amountCents: 500, note: '   ' },
        { owedCents: 1000, paidCents: 500 },
      ),
    ).toEqual({ ok: true, data: { amountCents: 500, note: undefined } })
    expect(
      validatePaymentAdd({ amountCents: 0 }, { owedCents: 1000, paidCents: 0 })
        .ok,
    ).toBe(false)
    expect(
      validatePaymentAdd(
        { amountCents: 600 },
        { owedCents: 1000, paidCents: 500 },
      ).ok,
    ).toBe(false)

    expect(validateReceivedTransfer({ amountCents: 1100, note: 'x' })).toEqual({
      ok: true,
      data: { amountCents: 1100, note: 'x' },
    })
    expect(validateReceivedTransfer({ amountCents: 0 }).ok).toBe(false)
  })
})
