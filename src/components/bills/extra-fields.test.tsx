// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ExtraFields } from './extra-fields.tsx'
import { EXTRA_LABELS } from '../../../shared/bill-extras.ts'

afterEach(cleanup)

function renderFields(start: {
  lines: number
  discount?: number
  service?: number
}) {
  const onChange = vi.fn()
  const onInvalid = vi.fn()
  const view = render(<div />)
  const show = (lines: number, discount: number, service = 0) =>
    view.rerender(
      <ExtraFields
        linesCents={lines}
        discountCents={discount}
        serviceCents={service}
        onChange={onChange}
        onInvalid={onInvalid}
      />,
    )
  show(start.lines, start.discount ?? 0, start.service ?? 0)
  return { onChange, onInvalid, show }
}

const discountField = () => screen.getByLabelText(EXTRA_LABELS.discount)
const addDiscount = () =>
  fireEvent.click(screen.getByRole('button', { name: EXTRA_LABELS.discount }))
const typeDiscount = (value: string) =>
  fireEvent.change(discountField(), { target: { value } })

describe('ExtraFields', () => {
  it('handles discount & service € input, preserves in-progress typing over stale saves, and reflects external updates', () => {
    const { onChange, onInvalid, show } = renderFields({ lines: 4000 })
    expect(screen.queryByRole('textbox')).toBeNull()

    addDiscount()
    typeDiscount('4,50')
    expect(onChange).toHaveBeenLastCalledWith('discount', 450)
    expect(onInvalid).not.toHaveBeenCalled()
    // What was typed on the way to no amount must not be saved.
    typeDiscount('4,50a')
    expect(onInvalid).toHaveBeenLastCalledWith('discount')
    expect(onChange).toHaveBeenCalledOnce()

    // Stale save coming back does not clobber what is currently being typed.
    typeDiscount('1')
    typeDiscount('12')
    show(4000, 100)
    expect(discountField()).toHaveProperty('value', '12')

    // Service input sends cents independently.
    fireEvent.click(screen.getByRole('button', { name: EXTRA_LABELS.service }))
    fireEvent.change(screen.getByLabelText(EXTRA_LABELS.service), {
      target: { value: '2,50' },
    })
    expect(onChange).toHaveBeenLastCalledWith('service', 250)

    // External update (e.g. receipt scan) populates and updates displayed value.
    cleanup()
    const scanned = renderFields({ lines: 4000, discount: 450 })
    expect(discountField()).toHaveProperty('value', '4,50')
    scanned.show(4000, 700)
    expect(discountField()).toHaveProperty('value', '7,00')
  })

  it('converts percent input once, offers a drift button when lines change, and rejects percent > 100', () => {
    const { onChange, show } = renderFields({ lines: 4000 })
    addDiscount()
    fireEvent.click(screen.getByRole('button', { name: 'В проценти' }))

    typeDiscount('120')
    expect(onChange).not.toHaveBeenCalled()
    expect(discountField().getAttribute('aria-invalid')).toBe('true')

    typeDiscount('10')
    expect(onChange).toHaveBeenLastCalledWith('discount', 400)
    show(4000, 400)
    expect(screen.queryByRole('button', { name: /Промени/ })).toBeNull()

    // Lines change -> saved amount stays until the drift button is clicked.
    show(5000, 400)
    expect(onChange).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: /Промени/ }))
    expect(onChange).toHaveBeenLastCalledWith('discount', 500)
  })

  it('notes when discount exceeds subtotal and clears empty/punctuation inputs to 0', () => {
    const { onChange, show } = renderFields({ lines: 4396 })
    addDiscount()
    typeDiscount('150')
    show(4396, 15000)
    expect(discountField()).toHaveProperty('value', '150')
    expect(screen.getByText(/^Ограничена до 43,96/)).toBeTruthy()

    show(20000, 15000)
    expect(screen.queryByText(/^Ограничена/)).toBeNull()

    for (const emptyLike of ['', ' ', ',', '€']) {
      typeDiscount('5')
      show(20000, 500)
      typeDiscount(emptyLike || ' ')
      if (emptyLike === '') typeDiscount('')
      expect(onChange).toHaveBeenLastCalledWith('discount', 0)
      expect(discountField().getAttribute('aria-invalid')).toBe('false')
    }
  })
})
