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
    notice: null as string | null,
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
    rerender() {
      view.rerender(
        <GuestJoinView billId={'bill' as Id<'bills'>} shareToken="link" />,
      )
    },
    update(nextParticipants: Seat[], nextTaken: string[] = []) {
      flow = joinFlow(nextParticipants, nextTaken)
      view.rerender(
        <GuestJoinView billId={'bill' as Id<'bills'>} shareToken="link" />,
      )
    },
  }
}

const nameField = () => screen.getByRole<HTMLInputElement>('textbox')
const goButton = () =>
  screen.getByRole<HTMLButtonElement>('button', { name: 'Влез' })
/** The one line under the field: a hint, or an error. */
const formMessage = () => document.getElementById('add-self-message')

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

  it('opens straight away when every listed name is on another phone, with nothing to close', () => {
    renderPage([host, ani], ['ani'])
    expect(nameField()).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Затвори' })).toBeNull()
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

    expect(formMessage()?.textContent).toContain(
      'Ани току-що се отвори другаде (друг телефон или браузър).',
    )
    expect(nameField().value).toBe('Ани ')
    expect(goButton().disabled).toBe(true)
  })

  it('the offered seat taken off the bill says the name is free, keeping it', () => {
    const page = offerAni()

    page.update([host, bobi])

    expect(formMessage()?.textContent).toBe(
      'Ани вече не е на масата. Натисни „Влез“, за да влезеш с това име.',
    )
    expect(nameField().value).toBe('ани')
    expect(goButton().disabled).toBe(false)
  })

  it('after „Не“ asks for a letter and never offers that seat again', () => {
    offerAni()

    fireEvent.click(screen.getByRole('button', { name: 'Не' }))
    expect(nameField().value).toBe('Ани ')
    const hint = formMessage()
    expect(hint?.textContent).toBe(
      'Ани вече е на масата. Добави буква от фамилията, напр. „Ани\u00a0К.“',
    )
    // A hint, not an error: normal text, the field not marked invalid.
    expect(hint?.getAttribute('role')).toBe('status')
    expect(nameField().getAttribute('aria-invalid')).toBe('false')

    // „Влез“ waits until the name differs from the one on the bill.
    expect(goButton().disabled).toBe(true)
    fireEvent.change(nameField(), { target: { value: ' ани' } })
    expect(goButton().disabled).toBe(true)
    expect(screen.queryByText('Ти ли си Ани?')).toBeNull()
    expect(flow.addSelf).not.toHaveBeenCalled()

    typeAndGo('Ани К.')
    expect(flow.addSelf).toHaveBeenCalledWith('Ани К.')
  })
})

describe('news about this phone’s seat', () => {
  it('shows above the names, not in a toast that runs out', () => {
    flow = joinFlow([host, ani, bobi])
    flow.notice =
      'Домакинът записа „Ани“ като „Боби“, но „Боби“ е на друг телефон.'
    render(<GuestJoinView billId={'bill' as Id<'bills'>} shareToken="link" />)

    const note = screen.getByRole('status')
    expect(note.textContent).toBe(flow.notice)
    const firstSeat = screen.getByRole('button', { name: /^Ани/ })
    expect(
      note.compareDocumentPosition(firstSeat) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
  })
})

describe('a typed name whose seat is free now', () => {
  it('after the Host frees it: says so instead of asking for a letter', () => {
    const view = renderPage([host, ani, bobi], ['ani'])
    fireEvent.click(screen.getByRole('button', { name: 'Няма ме' }))
    typeAndGo('Ани')
    expect(formMessage()?.textContent).toContain('Ани вече е отворено другаде')

    view.update([host, ani, bobi], [])
    expect(formMessage()?.textContent).toBe(
      'Мястото на Ани е свободно. Докосни го.',
    )
  })

  it('with adding switched off: points at the name instead', () => {
    const view = renderPage([host, ani, bobi])
    fireEvent.click(screen.getByRole('button', { name: 'Няма ме' }))
    fireEvent.change(nameField(), { target: { value: 'ани' } })
    flow = joinFlow([host, ani, bobi])
    flow.data.bill.guestsMayAdd = false
    view.rerender()
    expect(formMessage()?.textContent).toBe(
      'Мястото на Ани е свободно. Докосни го.',
    )
  })

  it('never for a name the Guest said „Не“ to', () => {
    renderPage([host, ani, bobi])
    fireEvent.click(screen.getByRole('button', { name: 'Няма ме' }))
    typeAndGo('Ани')
    fireEvent.click(screen.getByRole('button', { name: 'Не' }))
    expect(formMessage()?.textContent).toContain('Ани вече е на масата.')
  })
})

describe('a seat on another phone', () => {
  it('answers a tap with whose it is, without joining', () => {
    renderPage([host, ani, bobi], ['ani'])

    fireEvent.click(screen.getByRole('button', { name: /^Ани,/ }))

    expect(screen.getByRole('status').textContent).toBe(
      'Ани вече е отворено другаде (друг телефон или браузър). Ти си? Върни се там или помоли домакина да освободи мястото.',
    )
    expect(flow.join).not.toHaveBeenCalled()
  })

  it('typing that name says it once, in the form, and asks for a letter', () => {
    renderPage([host, ani, bobi], ['ani'])
    fireEvent.click(screen.getByRole('button', { name: /^Ани,/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Няма ме' }))

    typeAndGo('Ани')

    expect(formMessage()?.textContent).toBe(
      'Ани вече е отворено другаде (друг телефон или браузър). Ти си? Върни се там или помоли домакина да освободи мястото. Друг човек? Добави буква: „Ани\u00a0К.“',
    )
    // Once, in the form: the note from the tap above gives way to it.
    expect(screen.getAllByText(/вече е отворено другаде/)).toHaveLength(1)
    expect(nameField().value).toBe('Ани ')
    expect(goButton().disabled).toBe(true)
  })
})
