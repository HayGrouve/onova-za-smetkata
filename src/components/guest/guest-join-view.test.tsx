// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Id } from '../../../convex/_generated/dataModel'
import { GuestJoinView } from './guest-join-view.tsx'

type Seat = { _id: string; name: string; sortOrder: number }

const host: Seat = { _id: 'host', name: 'Цвети', sortOrder: 0 }
const ani: Seat = { _id: 'ani', name: 'Ани', sortOrder: 1 }
const bobi: Seat = { _id: 'bobi', name: 'Боби', sortOrder: 2 }

/** What the join flow hook hands the page; tests change it and re-render. */
let flow: ReturnType<typeof joinFlow>

function joinFlow(participants: Seat[], taken: string[] = []) {
  return {
    gate: 'ready' as const,
    data: {
      bill: {
        status: 'draft' as const,
        guestsMayAdd: true,
        date: Date.UTC(2026, 11, 4),
        restaurantName: 'Механа',
      },
      participants,
      hostParticipantId: 'host',
      items: [],
      assignments: [],
      seatMerges: [],
    },
    takenSeats: new Map<string, string | null>(taken.map((id) => [id, null])),
    joining: false,
    join: vi.fn(),
    addSelf: vi.fn(() => Promise.resolve(null)),
    isOwnPendingName: () => false,
  }
}

vi.mock('#/hooks/use-guest-join-flow.ts', () => ({
  useGuestJoinFlow: () => flow,
}))

afterEach(cleanup)

function renderPage(participants: Seat[], taken: string[] = []) {
  flow = joinFlow(participants, taken)
  const view = render(
    <GuestJoinView billId={'bill' as Id<'bills'>} shareToken="link" />,
  )
  return {
    update(nextParticipants: Seat[], nextTaken: string[] = []) {
      flow = joinFlow(nextParticipants, nextTaken)
      view.rerender(
        <GuestJoinView billId={'bill' as Id<'bills'>} shareToken="link" />,
      )
    },
  }
}

const nameField = () => screen.getByRole<HTMLInputElement>('textbox')

function typeAndGo(name: string) {
  fireEvent.change(nameField(), { target: { value: name } })
  fireEvent.click(screen.getByRole('button', { name: 'Влез' }))
}

describe('the name field on the join page', () => {
  it('keeps the half-typed name and focus when another Guest’s seat appears', () => {
    const page = renderPage([host])
    fireEvent.change(nameField(), { target: { value: 'Ив' } })
    nameField().focus()

    page.update([host, ani])

    expect(nameField().value).toBe('Ив')
    expect(document.activeElement).toBe(nameField())
  })

  it('opens straight away when every listed name is on another phone', () => {
    renderPage([host, ani], ['ani'])
    expect(nameField()).toBeTruthy()
  })
})

describe('a name already on the bill', () => {
  function offerAni() {
    const page = renderPage([host, ani, bobi])
    fireEvent.click(screen.getByRole('button', { name: 'Няма ме' }))
    typeAndGo('ани')
    expect(screen.getByText('Ти ли си Ани?')).toBeTruthy()
    return page
  }

  it('the offered seat taken live says so and leaves room for a letter', () => {
    const page = offerAni()

    page.update([host, ani, bobi], ['ani'])

    expect(screen.getByRole('alert').textContent).toContain(
      'Ани току-що влезе от друг телефон',
    )
    expect(nameField().value).toBe('Ани ')
  })

  it('the offered seat taken off the bill says the name is free, keeping it', () => {
    const page = offerAni()

    page.update([host, bobi])

    expect(screen.getByRole('alert').textContent).toBe(
      'Ани вече не е на масата. Натисни „Влез“, за да влезеш с това име.',
    )
    expect(nameField().value).toBe('ани')
  })

  it('after „Не“ asks for a letter and never offers that seat again', () => {
    offerAni()

    fireEvent.click(screen.getByRole('button', { name: 'Не' }))
    expect(nameField().value).toBe('Ани ')
    expect(screen.getByRole('alert').textContent).toBe(
      'Ани вече е на масата. Добави буква от фамилията, напр. „Ани\u00a0К.“',
    )

    typeAndGo('Ани')
    expect(screen.queryByText('Ти ли си Ани?')).toBeNull()
    expect(screen.getByRole('alert')).toBeTruthy()
    expect(flow.addSelf).not.toHaveBeenCalled()
  })
})

describe('a seat on another phone', () => {
  it('answers a tap with whose it is, without joining', () => {
    renderPage([host, ani, bobi], ['ani'])

    fireEvent.click(screen.getByRole('button', { name: /^Ани,/ }))

    expect(screen.getByRole('status').textContent).toContain(
      'Мястото на Ани е заето от друг телефон. Ако си ти, помоли домакина.',
    )
    expect(flow.join).not.toHaveBeenCalled()
  })
})
