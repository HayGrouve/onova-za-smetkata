// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ItemFormSheet } from './item-form-sheet.tsx'

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

afterEach(cleanup)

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

describe('ItemFormSheet', () => {
  it('adds an item, with „Добави и още един“, by default', () => {
    renderSheet()
    expect(screen.getByText('Нов артикул')).toBeTruthy()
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
    const name = screen.getByLabelText('Наименование')
    expect(name).toHaveProperty('value', 'Пропуснат ред')
    expect(document.activeElement).toBe(name)
    expect(name).toHaveProperty('selectionEnd', 'Пропуснат ред'.length)
    expect(screen.getByLabelText('Цена за бройка (€)')).toHaveProperty(
      'value',
      '7,50',
    )
  })
})
