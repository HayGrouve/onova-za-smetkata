// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Doc, Id } from '../../../convex/_generated/dataModel'
import { FriendGroupAddPreviewSheet } from './friend-group-add-preview-sheet.tsx'
import type { FriendGroupPreview } from './friend-group-add-preview-sheet.tsx'

const addToBill = vi.fn((_args: { names?: string[] }) =>
  Promise.resolve({ added: 1, skipped: 0 }),
)

vi.mock('convex/react', () => ({ useMutation: () => addToBill }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

const BILL_ID = 'bill1' as Id<'bills'>
const WORK: FriendGroupPreview = {
  _id: 'g1' as Id<'friendGroups'>,
  name: 'Работа',
  memberNames: ['Ани', 'Боби', 'Вики'],
}
const FAMILY: FriendGroupPreview = {
  _id: 'g2' as Id<'friendGroups'>,
  name: 'Семейство',
  memberNames: ['Ани', 'Боби'],
}

function seats(...names: string[]) {
  return names.map(
    (name) => ({ _id: name, billId: BILL_ID, name }) as Doc<'participants'>,
  )
}

function sheet(
  props: {
    open?: boolean
    group?: FriendGroupPreview
    participants?: Doc<'participants'>[]
  } = {},
) {
  return (
    <FriendGroupAddPreviewSheet
      open={props.open ?? true}
      onOpenChange={() => {}}
      group={props.group ?? WORK}
      billId={BILL_ID}
      participants={props.participants ?? seats('Домакин')}
    />
  )
}

function box(name: string) {
  return screen.getByRole('checkbox', { name: new RegExp(`^${name}`) })
}

function ticked(name: string) {
  return box(name).getAttribute('aria-checked') === 'true'
}

beforeEach(() => vi.clearAllMocks())
afterEach(cleanup)

it('keeps an unticked person unticked while the bill updates', () => {
  const { rerender } = render(sheet())
  fireEvent.click(box('Боби'))
  expect(ticked('Боби')).toBe(false)

  rerender(sheet({ participants: seats('Домакин', 'Някой') }))

  expect(ticked('Боби')).toBe(false)
  expect(ticked('Ани')).toBe(true)
})

it('locks someone who joined meanwhile and does not add them again', async () => {
  const { rerender } = render(sheet())
  fireEvent.click(box('Боби'))

  rerender(sheet({ participants: seats('Домакин', 'Ани') }))

  expect(box('Ани').hasAttribute('disabled')).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: /^Добави избраните/ }))
  await vi.waitFor(() => expect(addToBill).toHaveBeenCalledOnce())
  expect(addToBill.mock.calls[0][0].names).toEqual(['Вики'])
})

it('ticks everyone afresh when the sheet opens again', () => {
  const { rerender } = render(sheet())
  fireEvent.click(box('Боби'))

  rerender(sheet({ open: false }))
  rerender(sheet())

  expect(ticked('Боби')).toBe(true)
})

it('ticks everyone afresh for another group', () => {
  const { rerender } = render(sheet())
  fireEvent.click(box('Боби'))

  rerender(sheet({ group: FAMILY }))

  expect(ticked('Ани')).toBe(true)
  expect(ticked('Боби')).toBe(true)
})
