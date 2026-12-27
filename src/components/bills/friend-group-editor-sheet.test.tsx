// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { getFunctionName } from 'convex/server'
import { useMutation } from 'convex/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { FriendGroupEditorSheet } from './friend-group-editor-sheet.tsx'

vi.mock('convex/react', () => ({ useMutation: vi.fn(), useQuery: vi.fn() }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock('#/components/confirm-action-provider.tsx', () => ({
  useConfirmAction: () => ({ confirm: vi.fn() }),
}))
vi.mock('#/components/subscription/subscription-provider.tsx', () => ({
  useSubscriptionPaywall: () => ({ handleMutationError: () => false }),
}))

const createGroup = vi.fn(() => Promise.resolve('g1'))
const onOpenChange = vi.fn()
const MEMBERS = ['Ани']

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(useMutation).mockImplementation(((ref: never) =>
    getFunctionName(ref) === 'friendGroups:create'
      ? createGroup
      : vi.fn()) as unknown as typeof useMutation)
})
afterEach(cleanup)

function openWithTyped(typed: string) {
  render(
    <FriendGroupEditorSheet
      open
      onOpenChange={onOpenChange}
      initialName="Работа"
      initialMemberNames={MEMBERS}
    />,
  )
  const field = screen.getByPlaceholderText<HTMLInputElement>('Име на участник')
  fireEvent.change(field, { target: { value: typed } })
  return field
}

function save() {
  fireEvent.click(screen.getByRole('button', { name: 'Запази' }))
}

/** The text a screen reader gives with the field, when it is marked invalid. */
function fieldErrorOf(field: HTMLElement) {
  if (field.getAttribute('aria-invalid') !== 'true') return null
  const id = field.getAttribute('aria-describedby')
  return id ? (document.getElementById(id)?.textContent ?? null) : null
}

it('saves a name that was typed but not added', async () => {
  openWithTyped(' Боби ')
  save()
  await vi.waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
  expect(createGroup).toHaveBeenCalledWith({
    name: 'Работа',
    memberNames: ['Ани', 'Боби'],
  })
})

it('saves the list as it is when the field holds only spaces', async () => {
  openWithTyped('  ')
  save()
  await vi.waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
  expect(createGroup).toHaveBeenCalledWith({
    name: 'Работа',
    memberNames: ['Ани'],
  })
})

it.each([
  ['a name already in the group', 'ани'],
  ['a name that is not valid', 'х'.repeat(500)],
])('stays open with the error on the field for %s', (_case, typed) => {
  const field = openWithTyped(typed)
  save()
  expect(fieldErrorOf(field)).toBeTruthy()
  expect(field.value).toBe(typed)
  expect(createGroup).not.toHaveBeenCalled()
  expect(onOpenChange).not.toHaveBeenCalled()
})
