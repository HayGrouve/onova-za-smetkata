import { describe, expect, it, vi } from 'vitest'
import { GUEST_FLOW_MESSAGES } from '../../../shared/guest-flow-messages.ts'
import {
  claimPageGate,
  coversNow,
  createGuestFlowSession,
  seatMergedInto,
  mySeatIds,
  sameActiveSeats,
  takenSeats,
} from './guest-flow-session.ts'
import type {
  PendingAddStore,
  SeatServer,
  SeatStore,
  StoredGuestSession,
} from './guest-flow-session.ts'

const BILL = 'bill-1'
const LINK = 'share-link'

/** The server's answer when it refuses on purpose (`ConvexError`). */
const refusal = (reason: string) =>
  Object.assign(new Error(reason), { data: reason })

function memoryStore(initial: StoredGuestSession | null = null): SeatStore & {
  current: () => StoredGuestSession | null
} {
  let saved = initial
  let choices = 0
  return {
    read: (billId) => (saved?.billId === billId ? saved : null),
    write: (session) => {
      saved = session
    },
    clear: (billId) => {
      if (saved?.billId === billId) saved = null
    },
    choices: () => choices,
    startChoice: () => {
      choices += 1
    },
    current: () => saved,
  }
}

/** The tab's pending add (sessionStorage in the app); shared by flows to model a reload. */
function memoryPending(): PendingAddStore {
  const saved = new Map<string, { nameKey: string; sessionToken: string }>()
  return {
    read: (billId) => saved.get(billId) ?? null,
    write: (billId, pending) => {
      saved.set(billId, pending)
    },
    clear: (billId) => {
      saved.delete(billId)
    },
  }
}

/** A server that answers each claim or new seat from `answers` in turn (ok when empty). */
function fakeServer(...answers: Array<Error | 'ok'>) {
  const claims: Array<Parameters<SeatServer['claim']>[0]> = []
  const added: Array<Parameters<SeatServer['joinAsNew']>[0]> = []
  const released: string[] = []
  const server: SeatServer = {
    claim: (args) => {
      claims.push(args)
      const answer = answers.shift() ?? 'ok'
      return answer === 'ok' ? Promise.resolve() : Promise.reject(answer)
    },
    joinAsNew: (args) => {
      added.push(args)
      const answer = answers.shift() ?? 'ok'
      return answer === 'ok'
        ? Promise.resolve({ participantId: `seat-of-${args.sessionToken}` })
        : Promise.reject(answer)
    },
    release: (args) => {
      released.push(args.sessionToken)
      return Promise.resolve({ removedName: removedOnRelease })
    },
    restoreSelf: (args) => {
      restored.push(args.sessionToken)
      const answer = answers.shift() ?? 'ok'
      return answer === 'ok'
        ? Promise.resolve({
            participantId: `back-${args.sessionToken}`,
            coveredParticipantIds: coversOnRestore,
          })
        : Promise.reject(answer)
    },
  }
  let removedOnRelease: string | null = null
  let coversOnRestore: string[] = []
  const restored: string[] = []
  return {
    server,
    claims,
    added,
    released,
    restored,
    /** „Върни“ brings these Covered seats back too. */
    restoreCovers: (covers: string[]) => {
      coversOnRestore = covers
    },
    /** „Не съм …“ takes the seat off the bill, with this name. */
    removeSeatOnRelease: (name: string) => {
      removedOnRelease = name
    },
  }
}

function flowWith(
  store: SeatStore,
  server: SeatServer,
  newSessionToken: () => string = () => 'new-token',
  pending?: PendingAddStore,
) {
  return createGuestFlowSession({
    billId: BILL,
    store,
    server,
    newSessionToken,
    deviceId: () => 'device',
    ...(pending ? { pending } : {}),
  })
}

const aniOnThisPhone: StoredGuestSession = {
  billId: BILL,
  participantId: 'ani',
  sessionToken: 'ani-token',
  shareToken: LINK,
  coveredParticipantIds: ['bobi'],
}

describe('opening the join link again', () => {
  it('takes the same seat back, Covered seats too, and goes to claiming', async () => {
    const store = memoryStore(aniOnThisPhone)
    const { server, claims } = fakeServer()

    expect(await flowWith(store, server).resume(LINK)).toEqual({ to: 'claim' })
    expect(claims).toEqual([
      expect.objectContaining({
        participantId: 'ani',
        sessionToken: 'ani-token',
        coveredParticipantIds: ['bobi'],
      }),
    ])
  })

  it('keeps the own seat when a Covered seat went to someone else', async () => {
    const store = memoryStore(aniOnThisPhone)
    const { server, claims } = fakeServer(
      refusal(GUEST_FLOW_MESSAGES.coveredSeatTaken),
    )

    expect(await flowWith(store, server).resume(LINK)).toEqual({ to: 'claim' })
    expect(claims.map((claim) => claim.coveredParticipantIds)).toEqual([
      ['bobi'],
      [],
    ])
    expect(store.current()?.coveredParticipantIds).toBeUndefined()
  })

  it('a rate limit keeps the session and says why, without retrying', async () => {
    const store = memoryStore(aniOnThisPhone)
    const { server, claims } = fakeServer(
      refusal(GUEST_FLOW_MESSAGES.claimRateLimitActor),
    )

    expect(await flowWith(store, server).resume(LINK)).toEqual({
      to: 'picker',
      message: GUEST_FLOW_MESSAGES.claimRateLimitActor,
    })
    expect(claims).toHaveLength(1)
    expect(store.current()).toEqual(aniOnThisPhone)
  })

  it('a seat that is gone for good is forgotten', async () => {
    const store = memoryStore({ ...aniOnThisPhone, coveredParticipantIds: [] })
    const { server } = fakeServer(refusal(GUEST_FLOW_MESSAGES.nameTaken))

    expect(await flowWith(store, server).resume(LINK)).toEqual({
      to: 'picker',
      message: GUEST_FLOW_MESSAGES.sessionLostRedirect,
    })
    expect(store.current()).toBeNull()
  })

  it('a dropped connection keeps the session for a tap to retry', async () => {
    const store = memoryStore(aniOnThisPhone)
    const { server } = fakeServer(new Error('fetch failed'), new Error('again'))

    const outcome = await flowWith(store, server).resume(LINK)

    expect(outcome?.to).toBe('picker')
    expect(store.current()).toEqual(aniOnThisPhone)
  })

  const anniMerge = { fromName: 'Ани', intoId: 'anna', intoName: 'Анна' }

  it('a seat the Host merged away: the phone takes the kept seat and hears so', async () => {
    const store = memoryStore({
      ...aniOnThisPhone,
      coveredParticipantIds: ['bobi', 'anna'],
    })
    const { server, claims } = fakeServer()

    expect(
      await flowWith(store, server).resume(LINK, { merged: anniMerge }),
    ).toEqual({
      to: 'claim',
      message: 'Домакинът те записа като „Анна“.',
      notice: true,
    })
    expect(claims).toEqual([
      expect.objectContaining({
        participantId: 'anna',
        sessionToken: 'ani-token',
        coveredParticipantIds: ['bobi'],
      }),
    ])
    expect(store.current()).toEqual({
      ...aniOnThisPhone,
      participantId: 'anna',
      coveredParticipantIds: ['bobi'],
    })
  })

  it('a seat merged into the Host’s: no claim, the phone picks again', async () => {
    const store = memoryStore(aniOnThisPhone)
    const { server, claims } = fakeServer()

    expect(
      await flowWith(store, server).resume(LINK, {
        merged: { ...anniMerge, intoId: 'host', intoHost: true },
      }),
    ).toEqual({
      to: 'picker',
      message:
        'Домакинът те записа при себе си. Избери името си или добави ново.',
      notice: true,
    })
    expect(claims).toEqual([])
    expect(store.current()).toBeNull()
  })

  it('a Covered seat the Host merged away is asked for as the seat it became', async () => {
    const store = memoryStore({
      ...aniOnThisPhone,
      coveredParticipantIds: ['vanka', 'gone'],
    })
    const { server, claims } = fakeServer()
    const bill = {
      seatMerges: [{ fromId: 'vanka', fromName: 'Ванката', intoId: 'ivan' }],
      participants: [{ _id: 'ani' }, { _id: 'ivan' }],
      hostParticipantId: 'host',
    }

    expect(await flowWith(store, server).resume(LINK, { bill })).toEqual({
      to: 'claim',
    })
    expect(claims).toEqual([
      expect.objectContaining({
        participantId: 'ani',
        coveredParticipantIds: ['ivan'],
      }),
    ])
    expect(store.current()?.coveredParticipantIds).toEqual(['ivan'])
  })

  it('Covered seats all gone from the bill: the own seat alone, asked for as such', async () => {
    const store = memoryStore(aniOnThisPhone)
    const { server, claims } = fakeServer()

    await flowWith(store, server).resume(LINK, {
      bill: { seatMerges: [], participants: [{ _id: 'ani' }] },
    })
    expect(claims).toEqual([
      expect.objectContaining({
        participantId: 'ani',
        coveredParticipantIds: [],
      }),
    ])
    expect(store.current()).toEqual({
      billId: BILL,
      participantId: 'ani',
      sessionToken: 'ani-token',
      shareToken: LINK,
    })
  })

  it('a seat the Host freed for another phone says so and picks again', async () => {
    const store = memoryStore(aniOnThisPhone)
    const freed = refusal(GUEST_FLOW_MESSAGES.seatFreedByHost)
    const { server } = fakeServer(freed, freed)

    expect(await flowWith(store, server).resume(LINK)).toEqual({
      to: 'picker',
      message: GUEST_FLOW_MESSAGES.seatFreedByHost,
      notice: true,
    })
    expect(store.current()).toBeNull()
  })

  it('a merged seat whose kept seat is on another phone lets go, saying whom to ask', async () => {
    const store = memoryStore(aniOnThisPhone)
    const taken = refusal(GUEST_FLOW_MESSAGES.nameTaken)
    // Refused with the Covered seats, and again without them.
    const { server } = fakeServer(taken, taken)

    expect(
      await flowWith(store, server).resume(LINK, { merged: anniMerge }),
    ).toEqual({
      to: 'picker',
      message:
        'Домакинът те записа като „Анна“, но „Анна“ е на друг телефон. Ти си? Помоли домакина да освободи мястото.',
      notice: true,
    })
    expect(store.current()).toBeNull()
  })

  it('has nothing to resume from another link or another bill', async () => {
    const { server, claims } = fakeServer()

    expect(
      await flowWith(memoryStore(aniOnThisPhone), server).resume('rotated'),
    ).toBeNull()
    expect(
      await flowWith(
        memoryStore({ ...aniOnThisPhone, billId: 'other-bill' }),
        server,
      ).resume(LINK),
    ).toBeNull()
    expect(claims).toEqual([])
  })
})

describe('picking a seat', () => {
  it('a new seat gets a new session and starts without Covered seats', async () => {
    const store = memoryStore(aniOnThisPhone)
    const { server, claims } = fakeServer()

    expect(await flowWith(store, server).pickSeat(LINK, 'vicky')).toEqual({
      to: 'claim',
    })
    expect(claims[0]).toMatchObject({
      sessionToken: 'new-token',
      coveredParticipantIds: [],
    })
    expect(store.current()).toEqual({
      billId: BILL,
      participantId: 'vicky',
      sessionToken: 'new-token',
      shareToken: LINK,
    })
  })

  it('the own seat again reuses this phone’s session and keeps Covered seats', async () => {
    const store = memoryStore(aniOnThisPhone)
    const { server, claims } = fakeServer()

    await flowWith(store, server).pickSeat(LINK, 'ani')

    expect(claims[0]).toMatchObject({
      sessionToken: 'ani-token',
      coveredParticipantIds: undefined,
    })
    expect(store.current()).toEqual(aniOnThisPhone)
  })

  it('a refused pick leaves the phone as it was and says why', async () => {
    const store = memoryStore(aniOnThisPhone)
    const { server } = fakeServer(refusal(GUEST_FLOW_MESSAGES.nameTaken))

    expect(await flowWith(store, server).pickSeat(LINK, 'vicky')).toEqual({
      to: 'picker',
      message: GUEST_FLOW_MESSAGES.nameTaken,
    })
    expect(store.current()).toEqual(aniOnThisPhone)
  })
})

describe('adding yourself', () => {
  function counter() {
    let n = 0
    return () => `token-${++n}`
  }

  it('makes a seat, remembers it on this phone and goes to claiming', async () => {
    const store = memoryStore()
    const { server, added } = fakeServer()

    expect(await flowWith(store, server).addSelf(LINK, 'Иван')).toEqual({
      to: 'claim',
    })
    expect(added).toEqual([
      expect.objectContaining({
        name: 'Иван',
        sessionToken: 'new-token',
        shareToken: LINK,
      }),
    ])
    expect(store.current()).toEqual({
      billId: BILL,
      participantId: 'seat-of-new-token',
      sessionToken: 'new-token',
      shareToken: LINK,
    })
  })

  it('the pending token survives a reload of the page, and the name counts as this phone’s', async () => {
    const pending = memoryPending()
    const { server, added } = fakeServer(new Error('network'))
    const first = flowWith(memoryStore(), server, counter(), pending)
    await first.addSelf(LINK, 'Мими')

    // The page reloads: a new flow on the same tab storage.
    const again = flowWith(memoryStore(), server, () => 'other', pending)
    expect(again.isOwnPendingName('мими ')).toBe(true)
    expect(again.isOwnPendingName('Ива')).toBe(false)
    expect(await again.addSelf(LINK, 'Мими')).toEqual({ to: 'claim' })
    expect(added.map((args) => args.sessionToken)).toEqual([
      'token-1',
      'token-1',
    ])
    expect(again.isOwnPendingName('Мими')).toBe(false)
  })

  it('a name someone else has clears the pending token', async () => {
    const pending = memoryPending()
    const { server } = fakeServer(
      new Error('network'),
      Object.assign(new Error('taken'), {
        data: { message: GUEST_FLOW_MESSAGES.nameOnBill, participantId: 'm' },
      }),
    )
    const flow = flowWith(memoryStore(), server, counter(), pending)
    await flow.addSelf(LINK, 'Мими')
    await flow.addSelf(LINK, 'Мими')
    expect(flow.isOwnPendingName('Мими')).toBe(false)
  })

  it('after a dropped connection, trying the same name again reuses the session token', async () => {
    const store = memoryStore()
    const { server, added } = fakeServer(new Error('network'))
    const flow = flowWith(store, server, counter())

    expect(await flow.addSelf(LINK, 'Иван')).toMatchObject({ to: 'picker' })
    expect(store.current()).toBeNull()
    expect(await flow.addSelf(LINK, ' иван ')).toEqual({ to: 'claim' })
    expect(added.map((args) => args.sessionToken)).toEqual([
      'token-1',
      'token-1',
    ])
  })

  it('a different name gets a fresh session token', async () => {
    const { server, added } = fakeServer(new Error('network'))
    const flow = flowWith(memoryStore(), server, counter())
    await flow.addSelf(LINK, 'Иван')
    await flow.addSelf(LINK, 'Мария')
    expect(added.map((args) => args.sessionToken)).toEqual([
      'token-1',
      'token-2',
    ])
  })

  it('a name already on the bill comes back as that seat, to ask „Ти ли си…?“', async () => {
    const store = memoryStore()
    const { server } = fakeServer(
      Object.assign(new Error('taken'), {
        data: {
          message: GUEST_FLOW_MESSAGES.nameOnBill,
          participantId: 'ivan',
        },
      }),
    )
    expect(await flowWith(store, server).addSelf(LINK, 'Иван')).toEqual({
      to: 'same-name',
      participantId: 'ivan',
    })
    expect(store.current()).toBeNull()
  })

  it('the Host’s name comes back with no seat to offer', async () => {
    const { server } = fakeServer(
      Object.assign(new Error('taken'), {
        data: { message: GUEST_FLOW_MESSAGES.nameOnBill },
      }),
    )
    expect(
      await flowWith(memoryStore(), server).addSelf(LINK, 'Цвети'),
    ).toEqual({ to: 'same-name', participantId: null })
  })

  it('any other refusal stays on the join page and says why', async () => {
    const { server } = fakeServer(refusal(GUEST_FLOW_MESSAGES.guestsMayNotAdd))
    expect(await flowWith(memoryStore(), server).addSelf(LINK, 'Иван')).toEqual(
      { to: 'picker', message: GUEST_FLOW_MESSAGES.guestsMayNotAdd },
    )
  })
})

describe('on the claim and pay pages', () => {
  const bill = { participants: [{ _id: 'ani' }, { _id: 'bobi' }] }

  it('waits for the bill, then stands ready on the stored link', () => {
    const session = { ...aniOnThisPhone, shareToken: 'stored-link' }
    expect(
      claimPageGate({ session, shareTokenFromUrl: LINK, billData: undefined }),
    ).toEqual({ status: 'loading' })
    expect(
      claimPageGate({ session, shareTokenFromUrl: LINK, billData: bill }),
    ).toEqual({
      status: 'ready',
      shareToken: 'stored-link',
      session,
      participantId: 'ani',
    })
  })

  it('sends a phone without a link or a session back to join', () => {
    expect(
      claimPageGate({ session: null, shareTokenFromUrl: '', billData: bill }),
    ).toEqual({ status: 'leave', reason: 'missing-link' })
    expect(
      claimPageGate({ session: null, shareTokenFromUrl: LINK, billData: bill }),
    ).toEqual({ status: 'leave', reason: 'missing-session' })
  })

  it('a seat the Host removed is forgotten, with a reason', () => {
    const store = memoryStore(aniOnThisPhone)
    const gate = claimPageGate({
      session: aniOnThisPhone,
      shareTokenFromUrl: LINK,
      billData: { participants: [{ _id: 'bobi' }] },
    })
    expect(gate).toEqual({ status: 'leave', reason: 'seat-removed' })

    expect(
      flowWith(store, fakeServer().server).leaveClaimPage(
        'seat-removed',
        LINK,
        {
          removedSeatId: 'ani',
        },
      ),
    ).toEqual({
      to: 'join',
      shareToken: LINK,
      message: GUEST_FLOW_MESSAGES.seatRemoved,
    })
    expect(store.current()).toBeNull()
  })

  it('a lapsed session hands over to the join page with the seat kept', () => {
    const store = memoryStore(aniOnThisPhone)

    expect(flowWith(store, fakeServer().server).sessionLost(LINK)).toEqual({
      to: 'join',
      shareToken: LINK,
    })
    expect(store.current()).toEqual(aniOnThisPhone)
  })

  it('„Не съм …“ gives the seat back and forgets it', () => {
    const store = memoryStore(aniOnThisPhone)
    const { server, released } = fakeServer()

    expect(flowWith(store, server).switchIdentity(aniOnThisPhone)).toEqual({
      to: 'join',
      shareToken: LINK,
    })
    expect(released).toEqual(['ani-token'])
    expect(store.current()).toBeNull()
  })

  it('„Не съм Иван“ that took the seat off the bill says so, to offer it back', async () => {
    const store = memoryStore(aniOnThisPhone)
    const { server, removeSeatOnRelease } = fakeServer()
    removeSeatOnRelease('Иван')
    const removed = vi.fn()

    flowWith(store, server).switchIdentity(store.current()!, removed)
    await vi.waitFor(() =>
      expect(removed).toHaveBeenCalledWith('Иван', expect.any(Function)),
    )
  })

  /** „Не съм Иван“ took the seat off; resolves with „Върни“. */
  async function takenOff(
    store: ReturnType<typeof memoryStore>,
    server: SeatServer,
  ) {
    let putBack: (() => Promise<unknown>) | undefined
    flowWith(store, server).switchIdentity(store.current()!, (_name, back) => {
      putBack = back
    })
    await vi.waitFor(() => expect(putBack).toBeDefined())
    return putBack!
  }

  it('„Върни“ brings the same seat back to this phone, with its Covered seats', async () => {
    const store = memoryStore({
      ...aniOnThisPhone,
      coveredParticipantIds: ['bobi'],
    })
    const fake = fakeServer()
    fake.removeSeatOnRelease('Иван')
    fake.restoreCovers(['bobi'])

    const putBack = await takenOff(store, fake.server)
    expect(store.current()).toBeNull()

    expect(await putBack()).toEqual({ to: 'claim' })
    // The same session token: the server knows the phone that made the seat.
    expect(fake.restored).toEqual(['ani-token'])
    expect(fake.added).toEqual([])
    expect(store.current()).toEqual({
      billId: BILL,
      participantId: 'back-ani-token',
      sessionToken: 'ani-token',
      shareToken: LINK,
      coveredParticipantIds: ['bobi'],
    })
  })

  it('„Върни“ after picking another seat leaves that choice alone', async () => {
    const store = memoryStore(aniOnThisPhone)
    const fake = fakeServer()
    fake.removeSeatOnRelease('Иван')

    const putBack = await takenOff(store, fake.server)
    await flowWith(store, fake.server).pickSeat(LINK, 'bobi')

    expect(await putBack()).toBeNull()
    expect(fake.restored).toEqual([])
    expect(store.current()?.participantId).toBe('bobi')
  })

  it('a seat picked while „Върни“ is on its way stands; the seat that came back goes', async () => {
    const store = memoryStore(aniOnThisPhone)
    const fake = fakeServer()
    fake.removeSeatOnRelease('Иван')
    let answer: (seat: {
      participantId: string
      coveredParticipantIds: string[]
    }) => void = () => {}
    const server: SeatServer = {
      ...fake.server,
      restoreSelf: (args) => {
        fake.restored.push(args.sessionToken)
        return new Promise((resolve) => {
          answer = resolve
        })
      },
    }

    const putBack = await takenOff(store, server)
    const back = putBack()
    await flowWith(store, server).pickSeat(LINK, 'bobi')
    answer({ participantId: 'back-ani-token', coveredParticipantIds: [] })

    expect(await back).toBeNull()
    expect(store.current()?.participantId).toBe('bobi')
    // „Не съм Иван“, then the late „Върни“ undone.
    expect(fake.released).toEqual(['ani-token', 'ani-token'])
  })

  it('„Върни“ answering before a pick tapped after it: nothing saved, the pick stands, the seat that came back goes', async () => {
    const store = memoryStore(aniOnThisPhone)
    const fake = fakeServer()
    fake.removeSeatOnRelease('Иван')
    let claimAnswer: () => void = () => {}
    const server: SeatServer = {
      ...fake.server,
      claim: (args) => {
        fake.claims.push(args)
        return new Promise<void>((resolve) => {
          claimAnswer = resolve
        })
      },
    }

    const putBack = await takenOff(store, server)
    const back = putBack()
    const pick = flowWith(store, server).pickSeat(LINK, 'bobi')
    // „Върни“ lands first: it neither saves the seat nor opens the claim page.
    expect(await back).toBeNull()
    expect(store.current()).toBeNull()
    claimAnswer()
    expect(await pick).toEqual({ to: 'claim' })

    expect(store.current()).toMatchObject({
      participantId: 'bobi',
      sessionToken: 'new-token',
    })
    // „Не съм Иван“, then the restored seat let go again.
    expect(fake.released).toEqual(['ani-token', 'ani-token'])
  })

  it('a name added while „Върни“ is on its way stands too', async () => {
    const store = memoryStore(aniOnThisPhone)
    const fake = fakeServer()
    fake.removeSeatOnRelease('Иван')
    let answer: (seat: {
      participantId: string
      coveredParticipantIds: string[]
    }) => void = () => {}
    const server: SeatServer = {
      ...fake.server,
      restoreSelf: () =>
        new Promise((resolve) => {
          answer = resolve
        }),
    }
    const putBack = await takenOff(store, server)
    const back = putBack()
    await flowWith(store, server).addSelf(LINK, 'Мими')
    answer({ participantId: 'back-ani-token', coveredParticipantIds: [] })

    expect(await back).toBeNull()
    expect(store.current()?.participantId).toBe('seat-of-new-token')
    expect(fake.released).toEqual(['ani-token', 'ani-token'])
  })

  it('„Върни“ sends the device id, which counts toward the add limit', async () => {
    const store = memoryStore(aniOnThisPhone)
    const fake = fakeServer()
    fake.removeSeatOnRelease('Иван')
    const seen: Array<Parameters<SeatServer['restoreSelf']>[0]> = []
    const server: SeatServer = {
      ...fake.server,
      restoreSelf: (args) => {
        seen.push(args)
        return fake.server.restoreSelf(args)
      },
    }
    const putBack = await takenOff(store, server)
    await putBack()
    expect(seen[0]?.deviceId).toBe('device')
  })

  it('„Върни“ too late, or with the name taken meanwhile, says why and stays on the picker', async () => {
    const store = memoryStore(aniOnThisPhone)
    const fake = fakeServer(refusal(GUEST_FLOW_MESSAGES.seatNotRestorable))
    fake.removeSeatOnRelease('Иван')

    const putBack = await takenOff(store, fake.server)

    expect(await putBack()).toEqual({
      to: 'picker',
      message: GUEST_FLOW_MESSAGES.seatNotRestorable,
    })
    expect(store.current()).toBeNull()
  })

  it('„Не съм Ани“ that only let go of the seat offers nothing back', async () => {
    const store = memoryStore(aniOnThisPhone)
    const { server, released } = fakeServer()
    const removed = vi.fn()

    flowWith(store, server).switchIdentity(aniOnThisPhone, removed)
    await vi.waitFor(() => expect(released).toHaveLength(1))
    await Promise.resolve()
    expect(removed).not.toHaveBeenCalled()
  })

  it('a failed release still lets the Guest pick again', () => {
    const store = memoryStore(aniOnThisPhone)
    const server: SeatServer = {
      claim: vi.fn(),
      joinAsNew: vi.fn(),
      release: () => Promise.reject(new Error('offline')),
      restoreSelf: vi.fn(),
    }

    expect(flowWith(store, server).switchIdentity(aniOnThisPhone).to).toBe(
      'join',
    )
    expect(store.current()).toBeNull()
  })

  it('remembers changed Covered seats for the next resume', () => {
    const store = memoryStore(aniOnThisPhone)
    flowWith(store, fakeServer().server).rememberCoveredSeats(['vicky'])
    expect(store.current()?.coveredParticipantIds).toEqual(['vicky'])
  })
})

describe('seats other phones hold', () => {
  it('tells a changed seat list from the same one sent again', () => {
    const seats = [
      { participantId: 'alice' },
      { participantId: 'bob', heldByParticipantId: 'alice' },
    ]
    expect(sameActiveSeats(seats, structuredClone(seats))).toBe(true)
    expect(sameActiveSeats(undefined, undefined)).toBe(true)
    expect(sameActiveSeats(seats, undefined)).toBe(false)
    expect(sameActiveSeats(seats, seats.slice(0, 1))).toBe(false)
    expect(
      sameActiveSeats(seats, [
        { participantId: 'alice' },
        { participantId: 'bob' },
      ]),
    ).toBe(false)
  })

  it('leaves out this phone’s own seat and its Covered seats', () => {
    expect(
      takenSeats(
        [
          { participantId: 'self' },
          { participantId: 'partner', heldByParticipantId: 'self' },
          { participantId: 'bob' },
        ],
        'self',
      ),
    ).toEqual(new Map([['bob', null]]))
  })

  it('says who holds a Covered seat', () => {
    expect(
      takenSeats(
        [
          { participantId: 'alice' },
          { participantId: 'bob', heldByParticipantId: 'alice' },
        ],
        'carol',
      ),
    ).toEqual(
      new Map([
        ['alice', null],
        ['bob', 'alice'],
      ]),
    )
    expect(takenSeats(undefined, 'self')).toEqual(new Map())
  })
})

describe('seats this phone handles', () => {
  it('own seat first, without seats no longer on the bill', () => {
    const data = {
      participants: [{ _id: 'ani' }, { _id: 'bobi' }],
      mySeatIds: ['bobi', 'gone', 'ani'],
    }
    expect(mySeatIds(data, 'ani')).toEqual(['ani', 'bobi'])
    expect(mySeatIds({ participants: data.participants }, 'ani')).toEqual([
      'ani',
    ])
  })
})

describe('the Covered seats to ask for again', () => {
  const table = {
    seatMerges: [],
    participants: [{ _id: 'host' }, { _id: 'ani' }, { _id: 'bobi' }],
    hostParticipantId: 'host',
  }

  it('never the Host’s seat, even when stored', () => {
    expect(coversNow(['host', 'bobi'], 'ani', table)).toEqual(['bobi'])
  })

  it('a cover the Host merged into their own seat drops out', () => {
    expect(
      coversNow(['bobi'], 'ani', {
        ...table,
        participants: [{ _id: 'host' }, { _id: 'ani' }],
        seatMerges: [{ fromId: 'bobi', fromName: 'Боби', intoId: 'host' }],
      }),
    ).toBeUndefined()
  })
})

describe('a seat the Host merged away', () => {
  const participants = [
    { _id: 'maria', name: 'Мария' },
    { _id: 'ani', name: 'Ани' },
  ]

  it('names the seat it became, following later merges', () => {
    const merges = [
      { fromId: 'mimi', fromName: 'Мими', intoId: 'mari' },
      { fromId: 'mari', fromName: 'Мари', intoId: 'maria' },
    ]
    expect(seatMergedInto(merges, 'mimi', participants)).toEqual({
      fromName: 'Мими',
      intoId: 'maria',
    })
  })

  it('is nothing for a seat that was removed, or merged into one since removed', () => {
    expect(seatMergedInto([], 'mimi', participants)).toBeNull()
    expect(
      seatMergedInto(
        [{ fromId: 'mimi', fromName: 'Мими', intoId: 'gone' }],
        'mimi',
        participants,
      ),
    ).toBeNull()
  })

  const intoMaria = { fromName: 'Ани', intoId: 'maria', intoName: 'Мария' }

  it('a claim page that saw its seat go stays when the phone already holds another seat', () => {
    const store = memoryStore({ ...aniOnThisPhone, participantId: 'bobi' })
    const flow = flowWith(store, fakeServer().server)
    expect(
      flow.leaveClaimPage('seat-removed', LINK, { removedSeatId: 'ani' }),
    ).toEqual({ to: 'claim' })
    expect(store.current()?.participantId).toBe('bobi')
  })

  it('the claim page stays, on the kept seat, when the server moved this phone there', () => {
    const store = memoryStore({
      ...aniOnThisPhone,
      coveredParticipantIds: ['ani', 'maria', 'bobi'],
    })
    const flow = flowWith(store, fakeServer().server)
    expect(
      flow.leaveClaimPage('seat-removed', LINK, {
        removedSeatId: 'ani',
        merged: { ...intoMaria, heldHere: true },
      }),
    ).toEqual({
      to: 'claim',
      message: 'Домакинът те записа като „Мария“.',
      notice: true,
    })
    expect(store.current()).toEqual({
      ...aniOnThisPhone,
      participantId: 'maria',
      coveredParticipantIds: ['bobi'],
    })
  })

  it('merged into the Host’s seat: leave, and pick again', () => {
    const store = memoryStore(aniOnThisPhone)
    const flow = flowWith(store, fakeServer().server)
    expect(
      flow.leaveClaimPage('seat-removed', LINK, {
        removedSeatId: 'ani',
        merged: {
          ...intoMaria,
          intoId: 'host',
          intoHost: true,
          heldHere: false,
        },
      }),
    ).toEqual({
      to: 'join',
      shareToken: LINK,
      message:
        'Домакинът те записа при себе си. Избери името си или добави ново.',
      notice: true,
    })
    expect(store.current()).toBeNull()
  })

  it('the kept seat on another phone: leave, saying whom to ask', () => {
    const store = memoryStore(aniOnThisPhone)
    const flow = flowWith(store, fakeServer().server)
    expect(
      flow.leaveClaimPage('seat-removed', LINK, {
        removedSeatId: 'ani',
        merged: { ...intoMaria, heldHere: false },
      }),
    ).toEqual({
      to: 'join',
      shareToken: LINK,
      message:
        'Домакинът те записа като „Мария“, но „Мария“ е на друг телефон. Ти си? Помоли домакина да освободи мястото.',
      notice: true,
    })
    expect(store.current()).toBeNull()
  })
})
