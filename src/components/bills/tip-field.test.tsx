// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TipField } from './tip-field.tsx'
import { writeTipPreference } from '#/lib/tip-preferences-storage.ts'

afterEach(() => {
  cleanup()
  localStorage.clear()
})

function renderTip(storedTipCents: number | undefined, value = '') {
  const onValidCents = vi.fn()
  const onValueChange = vi.fn()
  render(
    <TipField
      itemsSubtotalCents={2000}
      storedTipCents={storedTipCents}
      value={value}
      onValueChange={onValueChange}
      onValidCents={onValidCents}
    />,
  )
  return { onValidCents, onValueChange }
}

const chip = (percent: number) =>
  screen.getByRole('button', { name: new RegExp(`^${percent}%`) })

describe('TipField and the remembered tip', () => {
  it('starts a new bill at 0 % and never applies the remembered tip', () => {
    writeTipPreference({ mode: 'percent', percent: 10 })
    const { onValidCents, onValueChange } = renderTip(undefined)

    expect(onValidCents).not.toHaveBeenCalled()
    expect(onValueChange).not.toHaveBeenCalled()
    expect(chip(0).getAttribute('aria-pressed')).toBe('true')
    expect(chip(10).getAttribute('aria-pressed')).toBe('false')
  })

  it('offers the remembered percent as a suggestion to tap', () => {
    writeTipPreference({ mode: 'percent', percent: 10 })
    renderTip(undefined)
    expect(chip(10).textContent).toContain('обичайно за теб')
    expect(chip(15).textContent).not.toContain('обичайно')
    expect(screen.getByTestId('tip-none').textContent).toBe(
      'Без бакшиш. Докосни процент, ако искаш.',
    )
  })

  it('never overwrites the tip a bill already has when it is reopened', () => {
    writeTipPreference({ mode: 'percent', percent: 10 })
    expect(renderTip(300, '3,00').onValidCents).not.toHaveBeenCalled()
    cleanup()

    writeTipPreference({ mode: 'custom', customCents: 500 })
    expect(renderTip(300, '3,00').onValidCents).not.toHaveBeenCalled()
  })

  it('lights the chip that matches the saved tip', () => {
    renderTip(300, '3,00')
    expect(chip(15).getAttribute('aria-pressed')).toBe('true')
    expect(chip(0).getAttribute('aria-pressed')).toBe('false')
    expect(screen.queryByTestId('tip-none')).toBeNull()
  })

  it('is off until the bill has a priced line, and says why', () => {
    render(
      <TipField
        itemsSubtotalCents={0}
        storedTipCents={undefined}
        value=""
        onValueChange={vi.fn()}
        onValidCents={vi.fn()}
      />,
    )
    expect(screen.getByLabelText('Бакшиш')).toHaveProperty('disabled', true)
    expect(screen.getByTestId('tip-disabled').textContent).toBe(
      'Бакшишът идва след първия ред с цена.',
    )
  })
})
