// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TipField } from './tip-field.tsx'
import { writeTipPreference } from '#/lib/tip-preferences-storage.ts'

afterEach(() => {
  cleanup()
  localStorage.clear()
})

function renderTip(
  value = '',
  itemsSubtotalCents = 2000,
  linesCents = itemsSubtotalCents,
) {
  const onValidCents = vi.fn()
  const onValueChange = vi.fn()
  const view = render(
    <TipField
      itemsSubtotalCents={itemsSubtotalCents}
      linesCents={linesCents}
      value={value}
      onValueChange={onValueChange}
      onValidCents={onValidCents}
    />,
  )
  const rerender = (nextValue: string, nextSubtotal: number) =>
    view.rerender(
      <TipField
        itemsSubtotalCents={nextSubtotal}
        linesCents={nextSubtotal}
        value={nextValue}
        onValueChange={onValueChange}
        onValidCents={onValidCents}
      />,
    )
  return { onValidCents, onValueChange, rerender }
}

const chip = (percent: number) =>
  screen.getByRole('button', { name: new RegExp(`^${percent}%`) })
const otherPill = () => screen.getByRole('button', { name: 'Друг' })
const lit = (percent: number) => chip(percent).getAttribute('aria-pressed')

describe('TipField', () => {
  it('never auto-applies a remembered tip', () => {
    writeTipPreference({ mode: 'percent', percent: 10 })
    const { onValidCents, onValueChange } = renderTip()

    expect(onValidCents).not.toHaveBeenCalled()
    expect(onValueChange).not.toHaveBeenCalled()
    expect(lit(0)).toBe('true')
    for (const percent of [10, 15, 20]) expect(lit(percent)).toBe('false')
    expect(screen.getByText('10% е обичайно за теб.')).toBeTruthy()
  })

  it('comes back with the percent that gives exactly this tip lit, and any other amount under „Друг“', () => {
    // 10% of 503,90 €, as tapped before the Host left „Бележка“.
    const { onValidCents, onValueChange, rerender } = renderTip('50,39', 50390)
    expect(lit(10)).toBe('true')
    expect(otherPill().getAttribute('aria-pressed')).toBe('false')
    expect(screen.queryByLabelText('Бакшиш')).toBeNull()
    expect(screen.queryByTestId('tip-drift')).toBeNull()
    expect(onValidCents).not.toHaveBeenCalled()
    expect(onValueChange).not.toHaveBeenCalled()

    // A line more: the amount stays, and the percent is one tap away.
    rerender('50,39', 60390)
    expect(lit(10)).toBe('false')
    const drift = () =>
      screen.getByTestId('tip-drift').textContent.replace(/\s/g, ' ')
    expect(drift()).toBe(
      'Бакшишът е 50,39 €, вече е 8%. Натисни 10% за 60,39 €.',
    )
    // Still 10% to the eye: no number that looks the same as the tap's.
    rerender('50,39', 51390)
    expect(drift()).toBe('Бакшишът е 50,39 €. Натисни 10% за 51,39 €.')

    cleanup()
    renderTip('50,40', 50390)
    for (const percent of [0, 10, 15, 20]) expect(lit(percent)).toBe('false')
    expect(otherPill().getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByLabelText('Бакшиш')).toHaveProperty('value', '50,40')

    // Being typed right now: an amount, whatever percent it passes.
    fireEvent.change(screen.getByLabelText('Бакшиш'), {
      target: { value: '50,39' },
    })
    expect(otherPill().getAttribute('aria-pressed')).toBe('true')
  })

  it('handles 100% discount amount mode and the no-priced-line rule (empty vs pre-existing tip)', () => {
    // 100% discount: amount input works without percentage chips.
    const { onValidCents } = renderTip('', 0, 4000)
    expect(screen.queryByTestId('tip-disabled')).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.getByText(/^Отстъпката покрива всичко/)).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Бакшиш'), {
      target: { value: '5' },
    })
    expect(onValidCents).toHaveBeenCalledWith(500, { tapped: false })

    // No priced lines and no tip: shows only the rule.
    cleanup()
    renderTip('', 0)
    expect(screen.queryByLabelText('Бакшиш')).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.getByTestId('tip-disabled').textContent).toBe(
      'Бакшишът идва след първия ред с цена.',
    )

    // No priced lines but a tip was already set: keeps the input reachable.
    cleanup()
    renderTip('2,00', 0)
    expect(screen.getByLabelText('Бакшиш')).toHaveProperty('value', '2,00')
    expect(screen.getByTestId('tip-disabled').textContent).toBe(
      'Няма редове с цена, затова бакшишът е за теб.',
    )
  })

  it('applies a tapped percent once, shows drift when lines change, and clears drift on re-tap or manual edit', () => {
    const { onValidCents, rerender } = renderTip('0,00')
    fireEvent.click(chip(10))
    expect(onValidCents).toHaveBeenLastCalledWith(200, { tapped: true })
    rerender('2,00', 2000)
    expect(lit(10)).toBe('true')
    expect(screen.queryByTestId('tip-drift')).toBeNull()

    // Subtotal grows to 30,00 €: saved 2,00 € stays, chip dims, drift notice appears.
    rerender('2,00', 3000)
    expect(onValidCents).toHaveBeenCalledTimes(1)
    expect(lit(10)).toBe('false')
    expect(
      screen.getByTestId('tip-drift').textContent.replace(/\s/g, ' '),
    ).toBe('Бакшишът е 2,00 €, вече е 7%. Натисни 10% за 3,00 €.')

    // Re-tapping 10% updates to 3,00 € and clears drift.
    fireEvent.click(chip(10))
    expect(onValidCents).toHaveBeenLastCalledWith(300, { tapped: true })
    rerender('3,00', 3000)
    expect(screen.queryByTestId('tip-drift')).toBeNull()

    // Drift also clears as soon as the Host types a manual amount.
    rerender('3,00', 4000)
    expect(screen.getByTestId('tip-drift')).toBeTruthy()
    fireEvent.click(otherPill())
    fireEvent.change(screen.getByLabelText('Бакшиш'), {
      target: { value: '3,50' },
    })
    rerender('3,50', 4000)
    expect(screen.queryByTestId('tip-drift')).toBeNull()
  })
})
