// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ItemFormSheet } from './item-form-sheet.tsx'

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function renderSheet(props: Partial<Parameters<typeof ItemFormSheet>[0]> = {}) {
  return render(
    <ItemFormSheet
      open
      onOpenChange={() => {}}
      onSave={() => Promise.resolve(true)}
      {...props}
    />,
  )
}

const nameField = () => screen.getByLabelText<HTMLInputElement>('Име на реда')
const priceField = () =>
  screen.getByLabelText<HTMLInputElement>('Цена за бройка (€)')
const qtyField = () => screen.getByLabelText<HTMLInputElement>('Бройки')

function fillLine(name: string, price: string) {
  fireEvent.change(nameField(), { target: { value: name } })
  fireEvent.change(priceField(), { target: { value: price } })
}

function pressEnter() {
  fireEvent.submit(nameField().form!)
}

function pendingSave() {
  const settles: {
    resolve: (saved: boolean) => void
    reject: (error: Error) => void
  }[] = []
  const onSave = vi.fn(
    () =>
      new Promise<boolean>((resolve, reject) => {
        settles.push({ resolve, reject })
      }),
  )
  return { onSave, settles }
}

describe('ItemFormSheet', () => {
  it('validates fields, handles quantity stepping & „Добави и още един“, and prefills receipt-line stand-ins', async () => {
    const { onSave, settles } = pendingSave()
    const onOpenChange = vi.fn()
    renderSheet({ onSave, onOpenChange })

    // Invalid empty/zero submission sets field errors and does not save.
    fireEvent.change(priceField(), { target: { value: '-1' } })
    fireEvent.change(qtyField(), { target: { value: '0' } })
    pressEnter()
    expect(onSave).not.toHaveBeenCalled()
    expect(nameField().getAttribute('aria-invalid')).toBe('true')
    expect(priceField().getAttribute('aria-invalid')).toBe('true')
    expect(qtyField().getAttribute('aria-invalid')).toBe('true')

    // Valid „Добави и още един“ saves with stepped quantity, resets form, and keeps sheet open.
    fillLine('Бира', '3,50')
    fireEvent.change(qtyField(), { target: { value: '1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Една бройка повече' }))
    const addAnother = screen.getByRole('button', {
      name: 'Добави и още един',
    })
    act(() => {
      addAnother.click()
      pressEnter()
    })
    expect(onSave).toHaveBeenCalledTimes(1)
    expect(onSave).toHaveBeenCalledWith(
      { name: 'Бира', unitPriceCents: 350, quantity: 2 },
      expect.anything(),
    )
    await act(async () => settles[0].resolve(true))
    expect(nameField().value).toBe('')
    expect(qtyField().value).toBe('1')
    expect(onOpenChange).not.toHaveBeenCalled()

    // Receipt line mode omits „Добави и още един“ and selects the stand-in name.
    cleanup()
    renderSheet({
      receiptLine: true,
      defaultName: 'Пропуснат ред',
      defaultPriceCents: 750,
    })
    expect(
      screen.queryByRole('button', { name: 'Добави и още един' }),
    ).toBeNull()
    expect(nameField().value).toBe('Пропуснат ред')
    expect(document.activeElement).toBe(nameField())
    expect(nameField().selectionEnd).toBe('Пропуснат ред'.length)
    expect(priceField().value).toBe('7,50')
  })

  it('prevents duplicate Enter submits (pending, between resolve & render, and while closing) and retries after refused/failed saves', async () => {
    // Rapid Enter during pending save and between resolve & render saves once.
    const { onSave, settles } = pendingSave()
    const onOpenChange = vi.fn()
    renderSheet({ onSave, onOpenChange })
    fillLine('Бира', '3,50')
    act(() => {
      pressEnter()
      pressEnter()
    })
    expect(onSave).toHaveBeenCalledTimes(1)
    await act(async () => {
      settles[0].resolve(true)
      for (let i = 0; i < 5; i++) await Promise.resolve()
      pressEnter()
    })
    expect(onSave).toHaveBeenCalledTimes(1)
    expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false)

    // Enter while closing animation keeps sheet mounted does not save again.
    cleanup()
    const realStyle = window.getComputedStyle.bind(window)
    vi.spyOn(window, 'getComputedStyle').mockImplementation((element) => {
      const style = realStyle(element)
      Object.defineProperty(style, 'animationName', {
        get: () =>
          element.getAttribute('data-state') === 'closed' ? 'exit' : 'enter',
      })
      return style
    })
    const onceSave = vi.fn(() => Promise.resolve(true))
    function Host() {
      const [open, setOpen] = useState(true)
      return (
        <ItemFormSheet open={open} onOpenChange={setOpen} onSave={onceSave} />
      )
    }
    render(<Host />)
    fillLine('Бира', '3,50')
    await act(async () => pressEnter())
    expect(screen.getByTestId('item-edit-sheet').dataset.state).toBe('closed')
    await act(async () => pressEnter())
    expect(onceSave).toHaveBeenCalledTimes(1)

    // Refused or rejected save preserves values and unlocks retry.
    cleanup()
    vi.restoreAllMocks()
    const retry = pendingSave()
    const retryClose = vi.fn()
    renderSheet({ onSave: retry.onSave, onOpenChange: retryClose })
    fillLine('Бира', '3,50')
    pressEnter()
    await act(async () => retry.settles[0].resolve(false))
    expect(retryClose).not.toHaveBeenCalled()
    expect(nameField().value).toBe('Бира')

    const others = process.listeners('unhandledRejection')
    const unhandled = vi.fn()
    process.removeAllListeners('unhandledRejection')
    process.on('unhandledRejection', unhandled)
    try {
      pressEnter()
      await act(async () => retry.settles[1].reject(new Error('offline')))
      await waitFor(() => expect(unhandled).toHaveBeenCalledTimes(1))
      expect(nameField().value).toBe('Бира')
      pressEnter()
      expect(retry.onSave).toHaveBeenCalledTimes(3)
    } finally {
      process.removeListener('unhandledRejection', unhandled)
      for (const listener of others) process.on('unhandledRejection', listener)
    }
  })

  it('isolates a reopened sheet from an earlier in-flight save (save, refused, or „Добави и още един“)', async () => {
    const { onSave, settles } = pendingSave()
    const onOpenChange = vi.fn()
    const sheet = (open: boolean) => (
      <ItemFormSheet open={open} onOpenChange={onOpenChange} onSave={onSave} />
    )
    const { rerender } = render(sheet(true))
    const reopen = () => {
      rerender(sheet(false))
      rerender(sheet(true))
    }

    // Earlier „Добави и още един“ resolving after reopen does not clear or close the new line.
    fillLine('Бира', '3,50')
    fireEvent.click(screen.getByRole('button', { name: 'Добави и още един' }))
    reopen()
    fillLine('Салата', '6,20')
    await act(async () => settles[0].resolve(true))
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(nameField().value).toBe('Салата')
    expect(priceField().value).toBe('6,20')

    // New line saves immediately without waiting; an earlier save settling does not unlock it early.
    pressEnter()
    expect(onSave).toHaveBeenCalledTimes(2)
    reopen()
    fillLine('Супа', '4,00')
    pressEnter()
    expect(onSave).toHaveBeenCalledTimes(3)
    await act(async () => settles[1].resolve(false))
    pressEnter()
    expect(onSave).toHaveBeenCalledTimes(3)
    await act(async () => settles[2].resolve(true))
    expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false)
  })
})
