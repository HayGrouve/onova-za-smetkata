// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { getFunctionName } from 'convex/server'
import { useMutation, useQuery } from 'convex/react'
import { toast } from 'sonner'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Doc, Id } from '../../../convex/_generated/dataModel'
import { ConfirmActionProvider } from '#/components/confirm-action-provider.tsx'
import { ItemEditSheet } from './item-edit-sheet.tsx'

vi.mock('convex/react', () => ({ useMutation: vi.fn(), useQuery: vi.fn() }))
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn() }) }))

const removeItem = vi.fn(() => Promise.resolve(null))
const updateItem = vi.fn(() => Promise.resolve(null))
const ITEM = {
  _id: 'item1' as Id<'items'>,
  _creationTime: 0,
  billId: 'bill1' as Id<'bills'>,
  name: 'Пица',
  unitPriceCents: 1200,
  quantity: 2,
  sortOrder: 0,
} as Doc<'items'>

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(useMutation).mockImplementation(((ref: never) =>
    getFunctionName(ref) === 'items:remove'
      ? removeItem
      : getFunctionName(ref) === 'items:update'
        ? updateItem
        : vi.fn()) as unknown as typeof useMutation)
})
afterEach(cleanup)

it('says who-took-what goes with the line, and offers no undo that loses it', async () => {
  render(
    <ConfirmActionProvider>
      <ItemEditSheet
        open
        onOpenChange={() => {}}
        billId={ITEM.billId}
        item={ITEM}
      />
    </ConfirmActionProvider>,
  )
  fireEvent.click(screen.getByRole('button', { name: /^Изтрий/ }))
  expect(
    await screen.findByText(
      '„Пица“ ще бъде премахнат от сметката заедно с отметките на хората по него. Не може да се върне.',
    ),
  ).toBeTruthy()
  const buttons = screen.getAllByRole('button', { name: 'Изтрий' })
  fireEvent.click(buttons[buttons.length - 1])
  await vi.waitFor(() => expect(toast).toHaveBeenCalledWith('Редът е изтрит'))
  expect(removeItem).toHaveBeenCalledWith({ itemId: ITEM._id })
})

/** Мария has one of the two pizzas and paid for it. */
function mariaPaid() {
  const bill = {
    bill: { status: 'draft', hostParticipantId: 'host' },
    participants: [
      { _id: 'host', name: 'Цвети', sortOrder: 0 },
      { _id: 'maria', name: 'Мария', sortOrder: 1 },
    ],
    items: [ITEM],
    assignments: [{ itemId: ITEM._id, participantId: 'maria', unitIndex: 0 }],
    payments: [{ participantId: 'maria', amountCents: 1200, paidAt: 1 }],
  }
  vi.mocked(useQuery).mockImplementation(((ref: never) =>
    getFunctionName(ref) === 'bills:get' ? bill : []) as typeof useQuery)
}

function openSheet(onOpenChange = vi.fn()) {
  render(
    <ConfirmActionProvider>
      <ItemEditSheet
        open
        onOpenChange={onOpenChange}
        billId={ITEM.billId}
        item={ITEM}
      />
    </ConfirmActionProvider>,
  )
  return onOpenChange
}

it('asks before a new price moves the sum of somebody who paid', async () => {
  mariaPaid()
  const onOpenChange = openSheet()
  fireEvent.change(screen.getByLabelText(/^Цена/), {
    target: { value: '14,84' },
  })
  fireEvent.click(screen.getByRole('button', { name: /^Запази/ }))
  expect(
    await screen.findByText('Мария вече плати. Ще дължи още 2,84 €.'),
  ).toBeTruthy()

  // „Назад“: nothing is saved and the sheet stays.
  fireEvent.click(screen.getByRole('button', { name: 'Назад' }))
  await vi.waitFor(() => expect(screen.queryByText(/вече плати/)).toBeNull())
  expect(updateItem).not.toHaveBeenCalled()
  expect(onOpenChange).not.toHaveBeenCalled()

  fireEvent.click(await screen.findByRole('button', { name: /^Запази/ }))
  fireEvent.click(await screen.findByRole('button', { name: 'Промени' }))
  await vi.waitFor(() =>
    expect(updateItem).toHaveBeenCalledWith({
      itemId: ITEM._id,
      unitPriceCents: 1484,
    }),
  )
})

it('puts who paid into the one question about deleting a line', async () => {
  mariaPaid()
  openSheet()
  fireEvent.click(screen.getByRole('button', { name: /^Изтрий/ }))
  expect(
    await screen.findByText('Мария вече плати. Ще получи обратно 12,00 €.'),
  ).toBeTruthy()
  expect(screen.getByText('Изтриване на ред?')).toBeTruthy()
  expect(screen.getByText(/^„Пица“ ще бъде премахнат/)).toBeTruthy()
})
