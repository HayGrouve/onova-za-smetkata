import { describe, expect, it, vi } from 'vitest'
import { GUEST_FLOW_MESSAGES } from '../../../shared/guest-flow-messages.ts'
import {
  claimPageGate,
  coversNow,
  createGuestFlowSession,
  mySeatIds,
  sameActiveSeats,
  seatMergedInto,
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
const refusal = (reason: string) =>
  Object.assign(new Error(reason), { data: reason })

function memoryStore(initial: StoredGuestSession | null = null): SeatStore & {
  current: () => StoredGuestSession | null
} {
  let saved = initial
  return {
    read: (billId) => (saved?.billId === billId ? saved : null),
    write: (session) => {
      saved = session
    },
    clear: (billId) => {
      if (saved?.billId === billId) saved = null
    },
    current: () => saved,
  }
}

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

function fakeServer(...answers: Array<Error | 'ok'>) {
  const claims: Array<Parameters<SeatServer['claim']>[0]> = []
  const added: Array<Parameters<SeatServer['joinAsNew']>[0]> = []
  const released: string[] = []
  const server: SeatServer = {
    claim: (args) => {
      claims.push(args)
      const answer = answers.shift() ?? 'ok'
      return answer === 'ok'
        ? Promise.resolve({
            coveredParticipantIds: args.coveredParticipantIds ?? [],
          })
        : Promise.reject(answer)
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
      return Promise.resolve(null)
    },
  }
  return { server, claims, added, released }
}

const flowWith = (
  store: SeatStore,
  server: SeatServer,
  newSessionToken: () => string = () => 'new-token',
  pending?: PendingAddStore,
) =>
  createGuestFlowSession({
    billId: BILL,
    store,
    server,
    newSessionToken,
    deviceId: () => 'device',
    ...(pending ? { pending } : {}),
  })

const aniOnThisPhone: StoredGuestSession = {
  billId: BILL,
  participantId: 'ani',
  sessionToken: 'ani-token',
  shareToken: LINK,
  coveredParticipantIds: ['bobi'],
}

describe('guest-flow-session', () => {
  it('resumes own + Covered seats, falls back to own seat when a cover is taken, and skips rotated/other bills', async () => {
    const store = memoryStore(aniOnThisPhone)
    const ok = fakeServer()
    expect(await flowWith(store, ok.server).resume(LINK)).toEqual({
      to: 'claim',
    })
    expect(ok.claims[0]).toMatchObject({
      participantId: 'ani',
      sessionToken: 'ani-token',
      coveredParticipantIds: ['bobi'],
    })

    // Covered seat taken -> retries own seat alone and drops cover from storage
    const fallbackStore = memoryStore(aniOnThisPhone)
    const fallback = fakeServer(refusal(GUEST_FLOW_MESSAGES.coveredSeatTaken))
    expect(await flowWith(fallbackStore, fallback.server).resume(LINK)).toEqual(
      {
        to: 'claim',
      },
    )
    expect(fallback.claims.map((c) => c.coveredParticipantIds)).toEqual([
      ['bobi'],
      [],
    ])
    expect(fallbackStore.current()?.coveredParticipantIds).toBeUndefined()

    // Server dropping a freed cover also clears it locally; rotated link / other bill do not resume
    const dropStore = memoryStore(aniOnThisPhone)
    const dropServer: SeatServer = {
      ...fakeServer().server,
      claim: () => Promise.resolve({ coveredParticipantIds: [] }),
    }
    expect(await flowWith(dropStore, dropServer).resume(LINK)).toEqual({
      to: 'claim',
    })
    expect(dropStore.current()?.coveredParticipantIds).toBeUndefined()

    const unused = fakeServer()
    expect(
      await flowWith(memoryStore(aniOnThisPhone), unused.server).resume(
        'rotated',
      ),
    ).toBeNull()
    expect(
      await flowWith(
        memoryStore({ ...aniOnThisPhone, billId: 'other-bill' }),
        unused.server,
      ).resume(LINK),
    ).toBeNull()
    expect(unused.claims).toEqual([])
  })

  it('resume preserves session on rate limit or network drop, and clears with notice on taken, removed, or freed seat', async () => {
    const rlStore = memoryStore(aniOnThisPhone)
    const rl = fakeServer(refusal(GUEST_FLOW_MESSAGES.claimRateLimitActor))
    expect(await flowWith(rlStore, rl.server).resume(LINK)).toEqual({
      to: 'picker',
      message: GUEST_FLOW_MESSAGES.claimRateLimitActor,
    })
    expect(rl.claims).toHaveLength(1)
    expect(rlStore.current()).toEqual(aniOnThisPhone)

    const netStore = memoryStore(aniOnThisPhone)
    expect(
      (
        await flowWith(
          netStore,
          fakeServer(new Error('fetch failed'), new Error('again')).server,
        ).resume(LINK)
      )?.to,
    ).toBe('picker')
    expect(netStore.current()).toEqual(aniOnThisPhone)

    const rmStore = memoryStore({
      ...aniOnThisPhone,
      coveredParticipantIds: [],
    })
    expect(
      await flowWith(
        rmStore,
        fakeServer(refusal(GUEST_FLOW_MESSAGES.participantNotOnBill)).server,
      ).resume(LINK),
    ).toEqual({
      to: 'picker',
      message: GUEST_FLOW_MESSAGES.seatRemoved,
      notice: true,
    })
    expect(rmStore.current()).toBeNull()

    const freedStore = memoryStore(aniOnThisPhone)
    const freed = refusal(GUEST_FLOW_MESSAGES.seatFreedByHost)
    expect(
      await flowWith(freedStore, fakeServer(freed, freed).server).resume(LINK),
    ).toEqual({
      to: 'picker',
      message: GUEST_FLOW_MESSAGES.seatFreedByHost,
      notice: true,
    })
    expect(freedStore.current()).toBeNull()
  })

  it('resume handles Host merges (kept seat, Host seat, taken kept seat, merged cover) and silent restored seats', async () => {
    const anniMerge = { fromName: 'Ани', intoId: 'anna', intoName: 'Анна' }

    // Merged into kept seat
    const s1 = memoryStore({
      ...aniOnThisPhone,
      coveredParticipantIds: ['bobi', 'anna'],
    })
    const f1 = fakeServer()
    expect(
      await flowWith(s1, f1.server).resume(LINK, { merged: anniMerge }),
    ).toEqual({
      to: 'claim',
      message: 'Домакинът те записа като „Анна“.',
      notice: true,
    })
    expect(s1.current()).toMatchObject({
      participantId: 'anna',
      coveredParticipantIds: ['bobi'],
    })

    // Merged into Host seat -> picker without claiming
    const s2 = memoryStore(aniOnThisPhone)
    const f2 = fakeServer()
    expect(
      await flowWith(s2, f2.server).resume(LINK, {
        merged: { ...anniMerge, intoId: 'host', intoHost: true },
      }),
    ).toMatchObject({ to: 'picker', notice: true })
    expect(f2.claims).toEqual([])
    expect(s2.current()).toBeNull()

    // Kept seat taken by another phone -> tells whom to ask
    const s3 = memoryStore(aniOnThisPhone)
    const taken = refusal(GUEST_FLOW_MESSAGES.nameTaken)
    expect(
      await flowWith(s3, fakeServer(taken, taken).server).resume(LINK, {
        merged: anniMerge,
      }),
    ).toMatchObject({ to: 'picker', notice: true })
    expect(s3.current()).toBeNull()

    // Covered seat merged away is remapped to kept seat (never Host)
    const s4 = memoryStore({
      ...aniOnThisPhone,
      coveredParticipantIds: ['vanka', 'gone'],
    })
    const f4 = fakeServer()
    await flowWith(s4, f4.server).resume(LINK, {
      bill: {
        seatMerges: [{ fromId: 'vanka', fromName: 'Ванката', intoId: 'ivan' }],
        participants: [{ _id: 'ani' }, { _id: 'ivan' }],
        hostParticipantId: 'host',
      },
    })
    expect(s4.current()?.coveredParticipantIds).toEqual(['ivan'])

    // Restored seat retaken silently; if taken meanwhile, falls back to sessionLostRedirect
    const aniBack = {
      fromName: 'Ани',
      intoId: 'ani-2',
      intoName: 'Ани',
      restored: true as const,
    }
    const s5 = memoryStore(aniOnThisPhone)
    expect(
      await flowWith(s5, fakeServer().server).resume(LINK, { merged: aniBack }),
    ).toEqual({
      to: 'claim',
    })
    expect(s5.current()?.participantId).toBe('ani-2')
    const s6 = memoryStore(aniOnThisPhone)
    expect(
      await flowWith(s6, fakeServer(taken, taken).server).resume(LINK, {
        merged: aniBack,
      }),
    ).toEqual({
      to: 'picker',
      message: GUEST_FLOW_MESSAGES.sessionLostRedirect,
    })
  })

  it('pickSeat reuses session for own seat, starts clean for new seat, and keeps state on refusal', async () => {
    const ownStore = memoryStore(aniOnThisPhone)
    const ownSrv = fakeServer()
    await flowWith(ownStore, ownSrv.server).pickSeat(LINK, 'ani')
    expect(ownSrv.claims[0]).toMatchObject({
      sessionToken: 'ani-token',
      coveredParticipantIds: undefined,
    })

    const newStore = memoryStore(aniOnThisPhone)
    const newSrv = fakeServer()
    expect(
      await flowWith(newStore, newSrv.server).pickSeat(LINK, 'vicky'),
    ).toEqual({
      to: 'claim',
    })
    expect(newSrv.claims[0]).toMatchObject({
      sessionToken: 'new-token',
      coveredParticipantIds: [],
    })
    expect(newStore.current()?.coveredParticipantIds).toBeUndefined()

    const failStore = memoryStore(aniOnThisPhone)
    expect(
      await flowWith(
        failStore,
        fakeServer(refusal(GUEST_FLOW_MESSAGES.nameTaken)).server,
      ).pickSeat(LINK, 'vicky'),
    ).toEqual({ to: 'picker', message: GUEST_FLOW_MESSAGES.nameTaken })
    expect(failStore.current()).toEqual(aniOnThisPhone)
  })

  it('addSelf persists pending token across reloads for retries, rotates on new name, and maps same-name / Host refusals', async () => {
    let n = 0
    const counter = () => `token-${++n}`
    const pending = memoryPending()
    const { server, added } = fakeServer(new Error('network'))
    await flowWith(memoryStore(), server, counter, pending).addSelf(
      LINK,
      'Мими',
    )

    // Reload reuses the same pending token for the same name
    const store = memoryStore()
    const reloaded = flowWith(store, server, () => 'other', pending)
    expect(reloaded.isOwnPendingName('мими ')).toBe(true)
    expect(reloaded.isOwnPendingName('Ива')).toBe(false)
    expect(await reloaded.addSelf(LINK, 'Мими')).toEqual({ to: 'claim' })
    expect(added.map((a) => a.sessionToken)).toEqual(['token-1', 'token-1'])
    expect(reloaded.isOwnPendingName('Мими')).toBe(false)
    expect(store.current()?.participantId).toBe('seat-of-token-1')

    // Different name gets a fresh token
    const diff = fakeServer(new Error('network'))
    const fDiff = flowWith(memoryStore(), diff.server, counter)
    await fDiff.addSelf(LINK, 'Иван')
    await fDiff.addSelf(LINK, 'Мария')
    expect(diff.added.map((a) => a.sessionToken)).toEqual([
      'token-2',
      'token-3',
    ])

    // Same-name Guest vs Host vs adding-off refusals
    expect(
      await flowWith(
        memoryStore(),
        fakeServer(
          Object.assign(new Error('taken'), {
            data: {
              message: GUEST_FLOW_MESSAGES.nameOnBill,
              participantId: 'ivan',
            },
          }),
        ).server,
      ).addSelf(LINK, 'Иван'),
    ).toEqual({ to: 'same-name', participantId: 'ivan' })
    expect(
      await flowWith(
        memoryStore(),
        fakeServer(
          Object.assign(new Error('taken'), {
            data: { message: GUEST_FLOW_MESSAGES.nameOnBill },
          }),
        ).server,
      ).addSelf(LINK, 'Цвети'),
    ).toEqual({ to: 'same-name', participantId: null })
    expect(
      await flowWith(
        memoryStore(),
        fakeServer(refusal(GUEST_FLOW_MESSAGES.guestsMayNotAdd)).server,
      ).addSelf(LINK, 'Иван'),
    ).toEqual({ to: 'picker', message: GUEST_FLOW_MESSAGES.guestsMayNotAdd })
  })

  it('claimPageGate, leaveClaimPage, sessionLost, and switchIdentity handle removals, merges, and offline release', () => {
    const bill = { participants: [{ _id: 'ani' }, { _id: 'bobi' }] }
    expect(
      claimPageGate({
        session: aniOnThisPhone,
        shareTokenFromUrl: LINK,
        billData: undefined,
      }),
    ).toEqual({ status: 'loading' })
    expect(
      claimPageGate({ session: null, shareTokenFromUrl: '', billData: bill }),
    ).toEqual({ status: 'leave', reason: 'missing-link' })
    expect(
      claimPageGate({
        session: aniOnThisPhone,
        shareTokenFromUrl: LINK,
        billData: { participants: [{ _id: 'bobi' }] },
      }),
    ).toEqual({ status: 'leave', reason: 'seat-removed' })

    // Server moved phone on merge -> stays on kept seat with notice
    const mergeStore = memoryStore({
      ...aniOnThisPhone,
      coveredParticipantIds: ['ani', 'maria', 'bobi'],
    })
    expect(
      flowWith(mergeStore, fakeServer().server).leaveClaimPage(
        'seat-removed',
        LINK,
        {
          removedSeatId: 'ani',
          merged: {
            fromName: 'Ани',
            intoId: 'maria',
            intoName: 'Мария',
            heldHere: true,
          },
        },
      ),
    ).toEqual({
      to: 'claim',
      message: 'Домакинът те записа като „Мария“.',
      notice: true,
    })
    expect(mergeStore.current()).toMatchObject({
      participantId: 'maria',
      coveredParticipantIds: ['bobi'],
    })

    // Already on another seat -> stays; sessionLost keeps stored session; switchIdentity releases even if offline
    const stayStore = memoryStore({ ...aniOnThisPhone, participantId: 'bobi' })
    expect(
      flowWith(stayStore, fakeServer().server).leaveClaimPage(
        'seat-removed',
        LINK,
        {
          removedSeatId: 'ani',
        },
      ),
    ).toEqual({ to: 'claim' })

    const lostStore = memoryStore(aniOnThisPhone)
    expect(flowWith(lostStore, fakeServer().server).sessionLost(LINK)).toEqual({
      to: 'join',
      shareToken: LINK,
    })
    expect(lostStore.current()).toEqual(aniOnThisPhone)

    const swStore = memoryStore(aniOnThisPhone)
    const offlineSrv: SeatServer = {
      claim: vi.fn(),
      joinAsNew: vi.fn(),
      release: () => Promise.reject(new Error('offline')),
    }
    expect(
      flowWith(swStore, offlineSrv).switchIdentity(aniOnThisPhone).to,
    ).toBe('join')
    expect(swStore.current()).toBeNull()
  })

  it('resolves takenSeats, mySeatIds, coversNow (excluding Host), and chained seatMergedInto', () => {
    const seats = [
      { participantId: 'alice' },
      { participantId: 'bob', heldByParticipantId: 'alice' },
    ]
    expect(sameActiveSeats(seats, structuredClone(seats))).toBe(true)
    expect(sameActiveSeats(seats, seats.slice(0, 1))).toBe(false)
    expect(takenSeats(seats, 'alice')).toEqual(new Map())
    expect(takenSeats(seats, 'carol')).toEqual(
      new Map([
        ['alice', null],
        ['bob', 'alice'],
      ]),
    )
    expect(
      mySeatIds(
        {
          participants: [{ _id: 'ani' }, { _id: 'bobi' }],
          mySeatIds: ['bobi', 'gone', 'ani'],
        },
        'ani',
      ),
    ).toEqual(['ani', 'bobi'])
    expect(
      coversNow(['host', 'bobi'], 'ani', {
        seatMerges: [{ fromId: 'bobi', fromName: 'Боби', intoId: 'host' }],
        participants: [{ _id: 'host' }, { _id: 'ani' }],
        hostParticipantId: 'host',
      }),
    ).toBeUndefined()

    const merges = [
      {
        fromId: 'mimi',
        fromName: 'Мими',
        intoId: 'mari',
        restored: true as const,
      },
      { fromId: 'mari', fromName: 'Мари', intoId: 'maria' },
    ]
    expect(seatMergedInto(merges, 'mimi', [{ _id: 'maria' }])).toEqual({
      fromName: 'Мими',
      intoId: 'maria',
    })
    expect(seatMergedInto(merges, 'mimi', [{ _id: 'ani' }])).toBeNull()
  })
})
