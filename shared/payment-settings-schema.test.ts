import { describe, expect, it } from 'vitest'
import {
  formatIbanGroups,
  formatPaymentSettingsErrors,
  isValidIbanChecksum,
  normalizeRevolutUsername,
  parsePaymentSettingsInput,
  validateIban,
} from './payment-settings-schema'

const VALID_BG_IBAN = 'BG80BNBG96611020345678'

describe('payment-settings-schema', () => {
  it('extracts Revolut handles from @handles and pasted links, and rejects foreign URLs or short handles', () => {
    expect(normalizeRevolutUsername('  @haygrouve  ')).toBe('haygrouve')
    for (const link of [
      'revolut.me/haygrouve',
      'https://www.revolut.me/haygrouve/',
      'HTTPS://Revolut.Me/@haygrouve?amount=500&currency=EUR',
      ' http://revolut.me/haygrouve#pay ',
    ]) {
      expect(normalizeRevolutUsername(link)).toBe('haygrouve')
    }
    expect(
      parsePaymentSettingsInput({
        revolutUsername: 'https://example.com/haygrouve',
        iban: '',
      }).success,
    ).toBe(false)
    expect(
      parsePaymentSettingsInput({ revolutUsername: 'ab', iban: '' }).success,
    ).toBe(false)
    expect(
      parsePaymentSettingsInput({ revolutUsername: '', iban: '' }),
    ).toEqual({ success: true, data: {} })
  })

  it('tidies, clears, and length-validates optional recipientName', () => {
    expect(
      parsePaymentSettingsInput({
        revolutUsername: '',
        iban: '',
        recipientName: '  Ана  Петрова ',
      }).data?.recipientName,
    ).toBe('Ана Петрова')
    expect(
      parsePaymentSettingsInput({
        revolutUsername: '',
        iban: '',
        recipientName: ' ',
      }).data?.recipientName,
    ).toBe('')
    const tooLong = parsePaymentSettingsInput({
      revolutUsername: '',
      iban: '',
      recipientName: 'А'.repeat(71),
    })
    expect(tooLong.success).toBe(false)
    if (!tooLong.success) {
      expect(
        formatPaymentSettingsErrors(tooLong.error).recipientName,
      ).toBeTruthy()
    }
  })

  it('validates BG and foreign IBAN checksums and formats IBAN in groups of four', () => {
    expect(formatIbanGroups(' bg80bnbg 9661102034 5678 ')).toBe(
      'BG80 BNBG 9661 1020 3456 78',
    )
    expect(isValidIbanChecksum(VALID_BG_IBAN)).toBe(true)
    expect(isValidIbanChecksum('BG00BNBG96611020345678')).toBe(false)

    expect(validateIban('bg80 bnbg 9661 1020 3456 78')).toEqual({
      ok: true,
      value: VALID_BG_IBAN,
    })
    expect(validateIban('DE89370400440532013000').ok).toBe(true)
    expect(validateIban('BG81BNBG96611020345678').ok).toBe(false)
    expect(validateIban('DE88370400440532013000').ok).toBe(false)
    expect(validateIban('not an iban').ok).toBe(false)
  })
})
