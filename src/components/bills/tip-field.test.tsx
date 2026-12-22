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
const lit = (percent: number) => chip(percent).getAttribute('aria-pressed')

describe('TipField', () => {
  it('never applies the remembered tip and lights only 0 % on a new bill', () => {
    writeTipPreference({ mode: 'percent', percent: 10 })
    const { onValidCents, onValueChange } = renderTip()

    expect(onValidCents).not.toHaveBeenCalled()
    expect(onValueChange).not.toHaveBeenCalled()
    expect(lit(0)).toBe('true')
    for (const percent of [10, 15, 20]) expect(lit(percent)).toBe('false')
    expect(chip(10).textContent).toContain('обичайно за теб')
    expect(chip(15).textContent).not.toContain('обичайно')
    expect(screen.queryByText(/Без бакшиш/)).toBeNull()
  })

  it('under a 100 % discount takes an amount, not a percent of nothing', () => {
    const { onValidCents } = renderTip('', 0, 4000)
    expect(screen.queryByTestId('tip-disabled')).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.getByText(/^Отстъпката покрива всичко/)).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Бакшиш'), {
      target: { value: '5' },
    })
    expect(onValidCents).toHaveBeenCalledWith(500)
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

    expect(screen.queryByTestId('tip-drift')).toBeNull()

    // A 10,00 € line is added: the saved 2,00 € stays, the chip goes dark,
    // and one line says so.
    rerender('2,00', 3000)
    expect(onValidCents).toHaveBeenCalledTimes(1)
    expect(lit(10)).toBe('false')
    expect(
      screen.getByTestId('tip-drift').textContent.replace(/\s/g, ' '),
    ).toBe('Бакшишът е 2,00 €, вече е 7%. Натисни 10% за 3,00 €.')

    // Only a tap applies the percent again.
    fireEvent.click(chip(10))
    expect(onValidCents).toHaveBeenLastCalledWith(300)
    rerender('3,00', 3000)
    expect(screen.queryByTestId('tip-drift')).toBeNull()
  })

  it('says nothing about drift when the Host never tapped a percent', () => {
    // A reopened bill: 2,00 € was 10 % of 20,00 € once, now lines are 30,00 €.
    renderTip('2,00', 3000)
    expect(screen.queryByTestId('tip-drift')).toBeNull()
  })

  it('stops the drift line once the Host types a tip', () => {
    const { rerender } = renderTip('0,00')
    fireEvent.click(chip(10))
    rerender('2,00', 3000)
    expect(screen.getByTestId('tip-drift')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Бакшиш'), {
      target: { value: '2,50' },
    })
    rerender('2,50', 3000)
    expect(screen.queryByTestId('tip-drift')).toBeNull()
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
