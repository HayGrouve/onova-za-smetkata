// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { getFunctionName } from 'convex/server'
import { useMutation } from 'convex/react'
import { toast } from 'sonner'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Doc, Id } from '../../../convex/_generated/dataModel'
import { ParticipantList } from './participant-list.tsx'

vi.mock('convex/react', () => ({ useMutation: vi.fn(), useQuery: vi.fn() }))
vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }),
}))
vi.mock('#/components/confirm-action-provider.tsx', () => ({
  useConfirmAction: () => ({ confirm: vi.fn() }),
}))
vi.mock('#/components/bills/friend-groups-provider.tsx', () => ({
  useFriendGroups: () => ({ openNewFriendGroup: vi.fn() }),
}))

const BILL_ID = 'bill1' as Id<'bills'>
const HOST = {
  _id: 'p1' as Id<'participants'>,
  billId: BILL_ID,
  name: 'Домакин',
} as Doc<'participants'>

let answer: { accept: () => void; refuse: () => void }
const addParticipant = vi.fn(
  () =>
    new Promise<void>((resolve, reject) => {
      answer = {
        accept: () => resolve(),
        refuse: () => reject(new Error('Отказ')),
      }
    }),
)

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(useMutation).mockImplementation(((ref: never) =>
    getFunctionName(ref) === 'participants:add'
      ? addParticipant
      : vi.fn()) as unknown as typeof useMutation)
})
afterEach(cleanup)

function renderList() {
  render(<ParticipantList billId={BILL_ID} participants={[HOST]} labels={{}} />)
  return screen.getByRole<HTMLInputElement>('textbox')
}

function type(field: HTMLInputElement, value: string) {
  fireEvent.change(field, { target: { value } })
}

function submit() {
  fireEvent.click(screen.getByRole('button', { name: 'Добави' }))
}

it('gives a refused name back to the field', async () => {
  const field = renderList()
  type(field, 'Ани')
  submit()
  expect(field.value).toBe('')
  await act(async () => answer.refuse())
  expect(toast.error).toHaveBeenCalledOnce()
  expect(field.value).toBe('Ани')
})

it('keeps what was typed while the server was answering', async () => {
  const field = renderList()
  type(field, 'Ани')
  submit()
  type(field, 'Боби')
  await act(async () => answer.refuse())
  expect(field.value).toBe('Боби')
})

it('leaves the field empty once the name is in', async () => {
  const field = renderList()
  type(field, 'Ани')
  submit()
  await act(async () => answer.accept())
  expect(field.value).toBe('')
})

it('ties a name that cannot be added to its field', () => {
  const field = renderList()
  type(field, HOST.name)
  submit()
  expect(addParticipant).not.toHaveBeenCalled()
  expect(field.getAttribute('aria-invalid')).toBe('true')
  const errorId = field.getAttribute('aria-describedby')
  expect(errorId && document.getElementById(errorId)?.textContent).toBeTruthy()
})
