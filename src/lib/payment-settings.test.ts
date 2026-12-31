import { describe, expect, it } from 'vitest'
import {
  buildRevolutPaymentNote,
  buildRevolutUrl,
  getPaymentSettingsStatus,
} from './payment-settings.ts'

describe('payment-settings', () => {
  it('derives settings status, builds Revolut URLs (stripping @ and encoding note), and caps notes at 64 chars', () => {
    expect(getPaymentSettingsStatus(undefined)).toBe('loading')
    expect(getPaymentSettingsStatus(null)).toBe('unconfigured')
    expect(getPaymentSettingsStatus({})).toBe('unconfigured')
    expect(getPaymentSettingsStatus({ revolutUsername: 'user' })).toBe(
      'configured',
    )
    expect(getPaymentSettingsStatus({ iban: 'BG00TEST' })).toBe('configured')

    expect(buildRevolutUrl('@yourname', 1250)).toBe(
      'https://revolut.me/yourname?amount=1250&currency=EUR',
    )
    expect(
      buildRevolutUrl('yourname', 1250, 'Pizza Palace сметка за Иван и Мария'),
    ).toBe(
      'https://revolut.me/yourname?amount=1250&currency=EUR&note=Pizza+Palace+%D1%81%D0%BC%D0%B5%D1%82%D0%BA%D0%B0+%D0%B7%D0%B0+%D0%98%D0%B2%D0%B0%D0%BD+%D0%B8+%D0%9C%D0%B0%D1%80%D0%B8%D1%8F',
    )

    expect(buildRevolutPaymentNote('Pizza Palace', ['Иван'])).toBe(
      'Pizza Palace сметка за Иван',
    )
    expect(buildRevolutPaymentNote('', ['Иван', 'Мария'])).toBe(
      'сметка за Иван и Мария',
    )
    const longNote = buildRevolutPaymentNote('Механа Крайречна при Бай Иван', [
      'Иван',
      'Мария',
      'Петър',
      'Ани',
      'Боби',
    ])!
    expect(longNote.length).toBeLessThanOrEqual(64)
    expect(longNote.endsWith('…')).toBe(true)
  })
})
