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

function fillLine(name: string, price: string) {
  fireEvent.change(nameField(), { target: { value: name } })
  fireEvent.change(priceField(), { target: { value: price } })
}

/** What Enter in a field does: it submits the form, whatever the buttons say. */
function pressEnter() {
  fireEvent.submit(nameField().form!)
}

/** A save that stays pending until the test settles it. */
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
  it('adds an item, with „Добави и още един“, by default', () => {
    renderSheet()
    expect(screen.getByText('Нов ред')).toBeTruthy()
    expect(
      screen.getByRole('button', { name: 'Добави и още един' }),
    ).toBeTruthy()
  })

  it('adds one receipt line from the photos, its stand-in name selected', () => {
    renderSheet({
      receiptLine: true,
      defaultName: 'Пропуснат ред',
      defaultPriceCents: 750,
    })
    expect(screen.getByText('Нов ред')).toBeTruthy()
    expect(
      screen.queryByRole('button', { name: 'Добави и още един' }),
    ).toBeNull()
    const name = screen.getByLabelText('Име на реда')
    expect(name).toHaveProperty('value', 'Пропуснат ред')
    expect(document.activeElement).toBe(name)
    expect(name).toHaveProperty('selectionEnd', 'Пропуснат ред'.length)
    expect(screen.getByLabelText('Цена за бройка (€)')).toHaveProperty(
      'value',
      '7,50',
    )
  })

  it('saves once when Enter is pressed again while the save is pending', async () => {
    const { onSave, settles } = pendingSave()
    const onOpenChange = vi.fn()
    renderSheet({ onSave, onOpenChange })
    fillLine('Бира', '3,50')

    // Both in one act: the second comes before any re-render.
    act(() => {
      pressEnter()
      pressEnter()
    })
    pressEnter()
    expect(onSave).toHaveBeenCalledTimes(1)

    await act(async () => settles[0].resolve(true))
    expect(onSave).toHaveBeenCalledTimes(1)
    expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false)
  })

  it('saves once when Enter lands between the save and its render', async () => {
    const { onSave, settles } = pendingSave()
    renderSheet({ onSave })
    fillLine('Бира', '3,50')
    pressEnter()

    await act(async () => {
      settles[0].resolve(true)
      // The save ends here; act holds its render back until the end.
      for (let i = 0; i < 5; i++) await Promise.resolve()
      pressEnter()
    })
    expect(onSave).toHaveBeenCalledTimes(1)
  })

  it('takes no Enter while the sheet slides out after a finished save', async () => {
    // jsdom runs no CSS animations: name one, so the closing sheet stays.
    const realStyle = window.getComputedStyle.bind(window)
    vi.spyOn(window, 'getComputedStyle').mockImplementation((element) => {
      const style = realStyle(element)
      // Read live, as a browser does: the sheet keeps this object.
      Object.defineProperty(style, 'animationName', {
        get: () =>
          element.getAttribute('data-state') === 'closed' ? 'exit' : 'enter',
      })
      return style
    })
    const onSave = vi.fn(() => Promise.resolve(true))
    function Host() {
      const [open, setOpen] = useState(true)
      return (
        <ItemFormSheet open={open} onOpenChange={setOpen} onSave={onSave} />
      )
    }
    render(<Host />)
    fillLine('Бира', '3,50')

    await act(async () => pressEnter())
    expect(screen.getByTestId('item-edit-sheet').dataset.state).toBe('closed')
    await act(async () => pressEnter())
    expect(onSave).toHaveBeenCalledTimes(1)
  })

  it('keeps the values and saves again after a refused save', async () => {
    const { onSave, settles } = pendingSave()
    const onOpenChange = vi.fn()
    renderSheet({ onSave, onOpenChange })
    fillLine('Бира', '3,50')

    pressEnter()
    await act(async () => settles[0].resolve(false))
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(nameField().value).toBe('Бира')
    expect(priceField().value).toBe('3,50')

    pressEnter()
    expect(onSave).toHaveBeenCalledTimes(2)
    await act(async () => settles[1].resolve(true))
    expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false)
  })

  it('keeps the values and saves again after a save that throws', async () => {
    // The error is left to the page's handler: stand in for it here.
    const others = process.listeners('unhandledRejection')
    const unhandled = vi.fn()
    process.removeAllListeners('unhandledRejection')
    process.on('unhandledRejection', unhandled)
    try {
      const { onSave, settles } = pendingSave()
      renderSheet({ onSave })
      fillLine('Бира', '3,50')

      pressEnter()
      await act(async () => settles[0].reject(new Error('offline')))
      await waitFor(() => expect(unhandled).toHaveBeenCalledTimes(1))
      expect(nameField().value).toBe('Бира')
      expect(priceField().value).toBe('3,50')

      pressEnter()
      expect(onSave).toHaveBeenCalledTimes(2)
    } finally {
      process.removeListener('unhandledRejection', unhandled)
      for (const listener of others) process.on('unhandledRejection', listener)
    }
  })

  it('„Добави и още един“ adds one line per finished save', async () => {
    const { onSave, settles } = pendingSave()
    const onOpenChange = vi.fn()
    renderSheet({ onSave, onOpenChange })
    const addAnother = () =>
      screen.getByRole('button', { name: 'Добави и още един' })

    fillLine('Бира', '3,50')
    act(() => {
      addAnother().click()
      pressEnter()
    })
    expect(onSave).toHaveBeenCalledTimes(1)
    await act(async () => settles[0].resolve(true))
    expect(nameField().value).toBe('')

    fillLine('Салата', '6,20')
    fireEvent.click(addAnother())
    expect(onSave).toHaveBeenCalledTimes(2)
    expect(onSave).toHaveBeenLastCalledWith(
      { name: 'Салата', unitPriceCents: 620, quantity: 1 },
      expect.anything(),
    )
    await act(async () => settles[1].resolve(true))
    expect(onOpenChange).not.toHaveBeenCalled()
  })

  describe('closed during a slow save and opened again', () => {
    function reopenDuringSave() {
      const { onSave, settles } = pendingSave()
      const onOpenChange = vi.fn()
      const sheet = (open: boolean) => (
        <ItemFormSheet
          open={open}
          onOpenChange={onOpenChange}
          onSave={onSave}
        />
      )
      const { rerender } = render(sheet(true))
      return {
        onSave,
        settles,
        onOpenChange,
        reopen: () => {
          rerender(sheet(false))
          rerender(sheet(true))
        },
      }
    }

    it.each([
      ['saved', true],
      ['refused', false],
    ])('the first line being %s leaves the new one alone', async (_, saved) => {
      const { onSave, settles, onOpenChange, reopen } = reopenDuringSave()
      fillLine('Бира', '3,50')
      pressEnter()
      reopen()
      fillLine('Салата', '6,20')

      await act(async () => settles[0].resolve(saved))
      expect(onOpenChange).not.toHaveBeenCalled()
      expect(nameField().value).toBe('Салата')

      pressEnter()
      expect(onSave).toHaveBeenCalledTimes(2)
      await act(async () => settles[1].resolve(true))
      expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false)
    })

    it('„Добави и още един“ does not clear the new line', async () => {
      const { settles, reopen } = reopenDuringSave()
      fillLine('Бира', '3,50')
      fireEvent.click(screen.getByRole('button', { name: 'Добави и още един' }))
      reopen()
      fillLine('Салата', '6,20')
      await act(async () => settles[0].resolve(true))
      expect(nameField().value).toBe('Салата')
      expect(priceField().value).toBe('6,20')
    })

    it('the new line saves without waiting, and only its own save frees it', async () => {
      const { onSave, settles, reopen } = reopenDuringSave()
      fillLine('Бира', '3,50')
      pressEnter()
      reopen()
      fillLine('Салата', '6,20')
      pressEnter()
      expect(onSave).toHaveBeenCalledTimes(2)
      await act(async () => settles[0].resolve(true))
      pressEnter()
      expect(onSave).toHaveBeenCalledTimes(2)
    })
  })
})
