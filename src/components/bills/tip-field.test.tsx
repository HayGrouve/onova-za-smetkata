// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TipField } from './tip-field.tsx'
import { writeTipPreference } from '#/lib/tip-preferences-storage.ts'

afterEach(() => {
  cleanup()
  localStorage.clear()
})

function renderTip(value = '', itemsSubtotalCents = 2000) {
  const onValidCents = vi.fn()
  const onValueChange = vi.fn()
  const view = render(
    <TipField
      itemsSubtotalCents={itemsSubtotalCents}
      value={value}
      onValueChange={onValueChange}
      onValidCents={onValidCents}
    />,
  )
  const rerender = (nextValue: string, nextSubtotal: number) =>
    view.rerender(
      <TipField
        itemsSubtotalCents={nextSubtotal}
        value={nextValue}
        onValueChange={onValueChange}
        onValidCents={onValidCents}
      />,
    )
  return { onValidCents, onValueChange, rerender }
}

const chip = (percent: number) =>
  screen.getByRole('button', { name: new RegExp(`^${percent}%`) })
const lit = (percent: number) => chip(percent).getAttribute('aria-pressed')

describe('TipField', () => {
  it('never applies the remembered tip and lights no chip on its own', () => {
    writeTipPreference({ mode: 'percent', percent: 10 })
    const { onValidCents, onValueChange } = renderTip()

    expect(onValidCents).not.toHaveBeenCalled()
    expect(onValueChange).not.toHaveBeenCalled()
    for (const percent of [0, 10, 15, 20]) expect(lit(percent)).toBe('false')
    expect(chip(10).textContent).toContain('обичайно за теб')
    expect(chip(15).textContent).not.toContain('обичайно')
    expect(screen.queryByText(/Без бакшиш/)).toBeNull()
  })

  it('keeps a reopened bill’s tip as it is, even when it matches a percent', () => {
    // 3,00 € is 15 % of 20,00 €, but the Host did not pick 15 % here.
    const { onValidCents } = renderTip('3,00')
    expect(onValidCents).not.toHaveBeenCalled()
    expect(lit(15)).toBe('false')
  })

  it('does not follow line edits after a percent was tapped', () => {
    const { onValidCents, rerender } = renderTip('0,00')
    fireEvent.click(chip(10))
    expect(onValidCents).toHaveBeenLastCalledWith(200)
    rerender('2,00', 2000)
    expect(lit(10)).toBe('true')

    // A 10,00 € line is added: the saved 2,00 € stays, the chip goes dark.
    rerender('2,00', 3000)
    expect(onValidCents).toHaveBeenCalledTimes(1)
    expect(lit(10)).toBe('false')

    // Only a tap applies the percent again.
    fireEvent.click(chip(10))
    expect(onValidCents).toHaveBeenLastCalledWith(300)
  })

  it('shows only the rule until the bill has a priced line', () => {
    renderTip('', 0)
    expect(screen.queryByLabelText('Бакшиш')).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.getByTestId('tip-disabled').textContent).toBe(
      'Бакшишът идва след първия ред с цена.',
    )
  })

  it('keeps a tip set before the lines went away in reach', () => {
    renderTip('2,00', 0)
    expect(screen.getByLabelText('Бакшиш')).toHaveProperty('value', '2,00')
    expect(screen.getByTestId('tip-disabled').textContent).toBe(
      'Няма редове с цена, затова бакшишът е за теб.',
    )
  })
})
