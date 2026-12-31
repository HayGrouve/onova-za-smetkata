// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Id } from '../../../convex/_generated/dataModel'
import { PAY_COPY } from '#/lib/pay-copy.ts'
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
    lostPayments: {
      lost: [] as { intentId: string; amountCents: number; method?: 'cash' }[],
      dismiss: vi.fn(),
    },
    joining: false,
    join: vi.fn(),
    addSelf: vi.fn(() => Promise.resolve(null)),
    isOwnPendingName: () => false,
  }
}

vi.mock('#/hooks/use-guest-join-flow.ts', () => ({
  useGuestJoinFlow: () => flow,
}))

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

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

const yesButton = () => screen.getByRole('button', { name: 'Да, аз съм' })

/** Enter on whatever has the focus, as a browser does it: a press nobody stops clicks a button. */
function pressEnter({ repeat = false } = {}) {
  const target = document.activeElement
  if (!target) return
  const goesOn = fireEvent.keyDown(target, { key: 'Enter', repeat })
  if (goesOn && target instanceof HTMLButtonElement) fireEvent.click(target)
}

describe('the Enter that sends the name', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['performance'] })
    renderPage([host, ani, bobi])
    fireEvent.click(screen.getByRole('button', { name: 'Няма ме' }))
    typeAndGo('Ани')
    expect(document.activeElement).toBe(yesButton())
  })
  afterEach(() => vi.useRealTimers())

  const wait = (ms: number) => vi.advanceTimersByTime(ms)

  it('held down, never answers „Ти ли си …?“', () => {
    for (let held = 0; held < 3000; held += 50) {
      pressEnter({ repeat: true })
      wait(50)
    }
    expect(flow.join).not.toHaveBeenCalled()
  })

  it.each([0, 80, 200, 400])(
    'pressed twice, %i ms apart, does not answer it either',
    (gap) => {
      wait(gap)
      pressEnter()
      expect(flow.join).not.toHaveBeenCalled()
    },
  )

  it('a press on purpose afterwards takes the seat', () => {
    pressEnter({ repeat: true })
    wait(600)
    pressEnter()
    expect(flow.join).toHaveBeenCalledWith('ani')
  })

  it('so does a tap or a screen reader, which send no key', () => {
    wait(600)
    fireEvent.click(yesButton())
    expect(flow.join).toHaveBeenCalledWith('ani')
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

  it('the question takes the focus to „Да, аз съм“, which carries it', () => {
    offerAni()

    const yes = yesButton()
    expect(document.activeElement).toBe(yes)
    const question = document.getElementById(
      yes.getAttribute('aria-describedby') ?? '',
    )
    expect(question?.textContent).toBe('Ти ли си Ани?')
    // Focus announces it; a live region around it would say it twice.
    expect(question?.closest('[aria-live], [role="status"]')).toBeNull()
  })

  it('„Не“ gives the focus back to the field, after the name', async () => {
    offerAni()
    fireEvent.click(screen.getByRole('button', { name: 'Не' }))
    await waitFor(() => expect(document.activeElement).toBe(nameField()))
    expect(nameField().selectionStart).toBe(nameField().value.length)
  })

  it('the offered seat taken live says so and leaves room for a letter', () => {
    const page = offerAni()

    page.update([host, ani, bobi], ['ani'])

    expect(formMessage()?.textContent).toContain(
      'Мястото на Ани току-що беше заето на друг телефон.',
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
      'Ани вече е на масата. Добави буква: „Ани\u00a0К.“',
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

it.each([
  ['draft', PAY_COPY.lost],
  ['final', PAY_COPY.lostOnClosed],
] as const)(
  'a payment the Host does not know of, on a %s bill',
  (status, text) => {
    flow = joinFlow([host, ani])
    Object.assign(flow.data.bill, { status })
    flow.lostPayments.lost = [
      { intentId: 'tap', amountCents: 300, method: 'cash' },
    ]
    render(<GuestJoinView billId={'bill' as Id<'bills'>} shareToken="link" />)
    expect(screen.getByTestId('lost-payment').textContent).toBe(
      text('Цвети', '3,00\u00a0€', true),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Разбрах, скрий' }))
    expect(flow.lostPayments.dismiss).toHaveBeenCalledWith('tap')
  },
)

describe('a typed name whose seat is free now', () => {
  it('after the Host frees it: „Влез“ asks „Ти ли си Ани?“, and „Да“ takes the seat', () => {
    const view = renderPage([host, ani, bobi], ['ani'])
    fireEvent.click(screen.getByRole('button', { name: 'Няма ме' }))
    typeAndGo('Ани')
    expect(formMessage()?.textContent).toContain(
      'Мястото на Ани е заето на друг телефон.',
    )

    view.update([host, ani, bobi], [])
    // The field stays (the Guest may be typing a letter); the stale „taken“
    // hint goes and „Влез“ wakes up.
    expect(screen.queryByText('Ти ли си Ани?')).toBeNull()
    expect(formMessage()).toBeNull()
    expect(goButton().disabled).toBe(false)

    fireEvent.click(goButton())
    expect(screen.getByText('Ти ли си Ани?')).toBeTruthy()
    expect(screen.queryByRole('textbox', { name: 'Твоето име' })).toBeNull()
    vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 600)
    fireEvent.click(yesButton())
    expect(flow.join).toHaveBeenCalledWith('ani')
  })

  it('after the Host frees it, „Не“ asks for a letter and never asks again', () => {
    const view = renderPage([host, ani, bobi], ['ani'])
    fireEvent.click(screen.getByRole('button', { name: 'Няма ме' }))
    typeAndGo('Ани')
    view.update([host, ani, bobi], [])
    fireEvent.click(goButton())

    fireEvent.click(screen.getByRole('button', { name: 'Не' }))
    expect(formMessage()?.textContent).toBe(
      'Ани вече е на масата. Добави буква: „Ани\u00a0К.“',
    )
    expect(nameField().value).toBe('Ани ')
    expect(goButton().disabled).toBe(true)
    expect(screen.queryByText('Ти ли си Ани?')).toBeNull()
    expect(flow.join).not.toHaveBeenCalled()
  })

  function addingOffPage() {
    const view = renderPage([host, ani, bobi])
    fireEvent.click(screen.getByRole('button', { name: 'Няма ме' }))
    flow = joinFlow([host, ani, bobi])
    flow.data.bill.guestsMayAdd = false
    view.rerender()
    return view
  }

  it('with adding switched off: typing a listed name keeps the field; „Влез“ asks', () => {
    addingOffPage()
    // „Ани“ on the way to „Анита“: the field and the keyboard stay.
    fireEvent.change(nameField(), { target: { value: 'ани' } })
    expect(screen.queryByText('Ти ли си Ани?')).toBeNull()
    expect(document.activeElement).toBe(nameField())
    fireEvent.change(nameField(), { target: { value: 'анита' } })
    expect(goButton().disabled).toBe(true)

    fireEvent.change(nameField(), { target: { value: 'ани' } })
    fireEvent.click(goButton())
    expect(screen.getByText('Ти ли си Ани?')).toBeTruthy()
  })

  it('with adding switched off: after „Не“ the field comes back, never the question', () => {
    addingOffPage()
    typeAndGo('ани')
    fireEvent.click(screen.getByRole('button', { name: 'Не' }))

    expect(nameField()).toBeTruthy()
    expect(screen.queryByText('Ти ли си Ани?')).toBeNull()
    // Adding is off and the name was declined: nothing for „Влез“ to do.
    expect(goButton().disabled).toBe(true)
    expect(formMessage()?.textContent).toBe(
      'Домакинът спря добавянето. Помоли домакина да те добави.',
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
      'Мястото на Ани е заето на друг телефон. Ти си? Върни се там или помоли домакина.',
    )
    expect(flow.join).not.toHaveBeenCalled()
  })

  it('typing that name says it once, in the form, and asks for a letter', () => {
    renderPage([host, ani, bobi], ['ani'])
    fireEvent.click(screen.getByRole('button', { name: /^Ани,/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Няма ме' }))

    typeAndGo('Ани')

    expect(formMessage()?.textContent).toBe(
      'Мястото на Ани е заето на друг телефон. Ти си? Върни се там или помоли домакина. Друг човек? Добави буква: „Ани\u00a0К.“',
    )
    // Once, in the form: the note from the tap above gives way to it.
    expect(screen.getAllByText(/е заето на друг телефон/)).toHaveLength(1)
    expect(nameField().value).toBe('Ани ')
    expect(goButton().disabled).toBe(true)
  })
})
