// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ExtraFields } from './extra-fields.tsx'
import { EXTRA_LABELS } from '../../../shared/bill-extras.ts'

afterEach(cleanup)

function renderFields(start: { lines: number; discount?: number }) {
  const onChange = vi.fn()
  const view = render(<div />)
  const show = (lines: number, discount: number) =>
    view.rerender(
      <ExtraFields
        linesCents={lines}
        discountCents={discount}
        serviceCents={0}
        onChange={onChange}
      />,
    )
  show(start.lines, start.discount ?? 0)
  return { onChange, show }
}

const field = () => screen.getByLabelText(EXTRA_LABELS.discount)
const add = () =>
  fireEvent.click(screen.getByRole('button', { name: EXTRA_LABELS.discount }))
const typeIn = (value: string) =>
  fireEvent.change(field(), { target: { value } })

describe('ExtraFields', () => {
  it('is one button until used, then sends the typed cents', () => {
    const { onChange } = renderFields({ lines: 4000 })
    expect(screen.queryByRole('textbox')).toBeNull()
    add()
    typeIn('4,50')
    expect(onChange).toHaveBeenLastCalledWith('discount', 450)
  })

  it('turns a percent into cents once; lines edited later only offer the new amount', () => {
    const { onChange, show } = renderFields({ lines: 4000 })
    add()
    fireEvent.click(screen.getByRole('button', { name: 'В проценти' }))
    typeIn('10')
    expect(onChange).toHaveBeenLastCalledWith('discount', 400)
    show(4000, 400)
    expect(screen.queryByRole('button', { name: /Промени/ })).toBeNull()

    show(5000, 400)
    expect(onChange).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: /Промени/ }))
    expect(onChange).toHaveBeenLastCalledWith('discount', 500)
  })

  it('keeps what is being typed when an older save comes back', () => {
    const { show } = renderFields({ lines: 4000 })
    add()
    typeIn('1')
    typeIn('12')
    show(4000, 100)
    expect(field()).toHaveProperty('value', '12')
  })

  it('shows an amount a receipt read put on the bill', () => {
    const { show } = renderFields({ lines: 4000, discount: 450 })
    expect(field()).toHaveProperty('value', '4,50')
    show(4000, 700)
    expect(field()).toHaveProperty('value', '7,00')
  })

  it('says a discount over the lines was limited to them', () => {
    const { show } = renderFields({ lines: 4396 })
    add()
    typeIn('150')
    show(4396, 15000)
    expect(field()).toHaveProperty('value', '150')
    expect(screen.getByText(/^Ограничена до 43,96/)).toBeTruthy()
    show(20000, 15000)
    expect(screen.queryByText(/^Ограничена/)).toBeNull()
  })

  it.each(['', ' ', ',', '€'])('reads „%s“ as no discount', (left) => {
    const { onChange, show } = renderFields({ lines: 4000 })
    add()
    typeIn('5')
    show(4000, 500)
    typeIn(left || ' ')
    if (left === '') typeIn('')
    expect(onChange).toHaveBeenLastCalledWith('discount', 0)
    expect(field().getAttribute('aria-invalid')).toBe('false')
  })

  it('refuses a percent above 100 and sends nothing for it', () => {
    const { onChange } = renderFields({ lines: 4000 })
    add()
    fireEvent.click(screen.getByRole('button', { name: 'В проценти' }))
    typeIn('120')
    expect(onChange).not.toHaveBeenCalled()
    expect(field().getAttribute('aria-invalid')).toBe('true')
  })
})
