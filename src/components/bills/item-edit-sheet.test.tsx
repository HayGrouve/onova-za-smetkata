// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { getFunctionName } from 'convex/server'
import { useMutation } from 'convex/react'
import { toast } from 'sonner'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Doc, Id } from '../../../convex/_generated/dataModel'
import { ConfirmActionProvider } from '#/components/confirm-action-provider.tsx'
import { ItemEditSheet } from './item-edit-sheet.tsx'

vi.mock('convex/react', () => ({ useMutation: vi.fn() }))
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn() }) }))

const removeItem = vi.fn(() => Promise.resolve(null))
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
  await vi.waitFor(() =>
    expect(toast).toHaveBeenCalledWith('Артикулът е изтрит'),
  )
  expect(removeItem).toHaveBeenCalledWith({ itemId: ITEM._id })
})
