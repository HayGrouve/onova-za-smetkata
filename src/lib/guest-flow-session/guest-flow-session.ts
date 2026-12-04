import {
  getConvexErrorData,
  getConvexErrorMessage,
  getConvexErrorPayload,
} from '#/lib/convex-error.ts'
import { GUEST_FLOW_MESSAGES } from '../../../shared/guest-flow-messages.ts'
import { participantNameKey } from '../../../shared/participant-schema.ts'

/** What a phone remembers about its Guest session between visits. */
export type StoredGuestSession = {
  billId: string
  participantId: string
  sessionToken: string
  shareToken: string
  /** Covered seats — re-sent when the phone resumes its seat. */
  coveredParticipantIds?: string[]
}

/** A seat being added whose answer has not come back yet. */
export type PendingAdd = { nameKey: string; sessionToken: string }

/**
 * Where the pending add's session token waits (sessionStorage in the app), so
 * a reload after a dropped answer still sends the same token.
 */
export interface PendingAddStore {
  read: (billId: string) => PendingAdd | null
  write: (billId: string, pending: PendingAdd) => void
  clear: (billId: string) => void
}

function memoryPendingAddStore(): PendingAddStore {
  const saved = new Map<string, PendingAdd>()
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

/** Where this phone keeps its Guest session (localStorage in the app). */
export interface SeatStore {
  read: (billId: string) => StoredGuestSession | null
  write: (session: StoredGuestSession) => void
  clear: (billId: string) => void
  /**
   * Counts the picks and adds started on this bill, at tap time, so a late
   * „Върни“ can tell that the Guest chose another seat meanwhile.
   */
  choices: (billId: string) => number
  startChoice: (billId: string) => void
}

/** The server calls the Guest journey makes (Convex in the app). */
export interface SeatServer {
  /** Take a seat; `coveredParticipantIds` undefined keeps the Covered seats as they are. */
  claim: (args: {
    billId: string
    shareToken: string
    participantId: string
    sessionToken: string
    deviceId: string
    coveredParticipantIds?: string[]
  }) => Promise<unknown>
  /** Add the Guest's own seat by name and hold it (a Self-added seat). */
  joinAsNew: (args: {
    billId: string
    shareToken: string
    name: string
    sessionToken: string
    deviceId: string
  }) => Promise<{ participantId: string }>
  /** Let go of the seat; `removedName` when „Не съм …“ took it off the bill. */
  release: (args: {
    billId: string
    sessionToken: string
  }) => Promise<{ removedName: string | null }>
  /** „Върни“: the seat „Не съм …“ just took off the bill, back on this phone. */
  restoreSelf: (args: {
    billId: string
    shareToken: string
    sessionToken: string
    deviceId: string
  }) => Promise<{ participantId: string; coveredParticipantIds: string[] }>
}

/**
 * Where the Guest goes next, and what to tell them. `notice` marks news that
 * is not an error (the Host merged the seat), shown without the error look.
 */
export type FlowOutcome =
  | { to: 'claim'; message?: string; notice?: true }
  | { to: 'picker'; message: string; notice?: true }
  | { to: 'join'; shareToken: string; message?: string; notice?: true }

/**
 * Adding yourself: as `FlowOutcome`, or the name is already on the bill —
 * with that seat to offer („Ти ли си Иван?“), or null when it is the Host's.
 */
export type AddSelfOutcome =
  FlowOutcome | { to: 'same-name'; participantId: string | null }

/** The seat a „name already on the bill“ refusal offers, if it was one. */
function sameNameRefusal(
  error: unknown,
): { participantId: string | null } | null {
  if (getConvexErrorData(error) !== GUEST_FLOW_MESSAGES.nameOnBill) return null
  const payload = getConvexErrorPayload(error)
  const participantId =
    payload && typeof payload === 'object'
      ? Reflect.get(payload, 'participantId')
      : undefined
  return {
    participantId: typeof participantId === 'string' ? participantId : null,
  }
}

/** Answers that mean this phone's stored seat is gone for good. */
const SEAT_LOST_REASONS = new Set<string>([
  GUEST_FLOW_MESSAGES.nameTaken,
  GUEST_FLOW_MESSAGES.seatFreedByHost,
  GUEST_FLOW_MESSAGES.participantNotOnBill,
  GUEST_FLOW_MESSAGES.hostSeatNotJoinable,
  GUEST_FLOW_MESSAGES.sessionRequired,
  GUEST_FLOW_MESSAGES.invalidShareLink,
  GUEST_FLOW_MESSAGES.billNotFound,
])

const RATE_LIMITS = new Set<string>([
  GUEST_FLOW_MESSAGES.claimRateLimitActor,
  GUEST_FLOW_MESSAGES.claimRateLimitBill,
])

/**
 * Why a seat claim failed: the seat is gone for good, the phone is rate
 * limited, or something passing (network, server) that a retry may fix.
 */
export function classifyClaimFailure(
  error: unknown,
): 'seat-lost' | 'rate-limited' | 'passing' {
  if (RATE_LIMITS.has(getConvexErrorMessage(error))) return 'rate-limited'
  const reason = getConvexErrorData(error)
  if (reason !== null && SEAT_LOST_REASONS.has(reason)) return 'seat-lost'
  return 'passing'
}

/** The join page may resume this phone's seat: it holds one for this link. */
export function canResume(
  session: StoredGuestSession | null,
  shareToken: string,
): boolean {
  return session !== null && session.shareToken === shareToken
}

export type ClaimPageGate =
  | { status: 'loading' }
  | {
      status: 'leave'
      reason: 'missing-link' | 'missing-session' | 'seat-removed'
    }
  | {
      status: 'ready'
      shareToken: string
      session: StoredGuestSession
      participantId: string
    }

/**
 * Where a claim or pay page stands. The stored link wins over the URL's, so a
 * phone keeps the link it joined with.
 */
export function claimPageGate(input: {
  session: StoredGuestSession | null
  shareTokenFromUrl: string
  billData: { participants: Array<{ _id: string }> } | undefined
}): ClaimPageGate {
  const shareToken = input.session?.shareToken ?? input.shareTokenFromUrl
  if (!shareToken) return { status: 'leave', reason: 'missing-link' }
  if (input.billData === undefined) return { status: 'loading' }
  if (input.session === null) {
    return { status: 'leave', reason: 'missing-session' }
  }
  const { participantId } = input.session
  if (!input.billData.participants.some((p) => p._id === participantId)) {
    return { status: 'leave', reason: 'seat-removed' }
  }
  return { status: 'ready', shareToken, session: input.session, participantId }
}

export type ActiveGuestSeat = {
  participantId: string
  /** Set when the seat is a Covered seat — the holder's own seat. */
  heldByParticipantId?: string
}

/** The same seats held the same way, in the same order. */
export function sameActiveSeats(
  a: ActiveGuestSeat[] | undefined,
  b: ActiveGuestSeat[] | undefined,
): boolean {
  if (a === b) return true
  if (a === undefined || b === undefined || a.length !== b.length) return false
  return a.every(
    (seat, index) =>
      seat.participantId === b[index].participantId &&
      seat.heldByParticipantId === b[index].heldByParticipantId,
  )
}

/**
 * Seats other phones hold (this phone's own seats excluded). The value is the
 * holder's own seat for a Covered seat, `null` for someone's own seat.
 */
export function takenSeats(
  activeSeats: ActiveGuestSeat[] | undefined,
  ownParticipantId: string | undefined,
): Map<string, string | null> {
  const taken = new Map<string, string | null>()
  for (const seat of activeSeats ?? []) {
    const holder = seat.heldByParticipantId ?? seat.participantId
    if (ownParticipantId !== undefined && holder === ownParticipantId) continue
    taken.set(seat.participantId, seat.heldByParticipantId ?? null)
  }
  return taken
}

export type SeatMerge = { fromId: string; fromName: string; intoId: string }

/**
 * The Host merged this phone's seat away: its old name and the seat it became
 * (following later merges). Null when the seat was simply removed.
 */
export function seatMergedInto(
  merges: SeatMerge[],
  participantId: string,
  participants: Array<{ _id: string }>,
): { fromName: string; intoId: string } | null {
  const latestFrom = (id: string) =>
    [...merges].reverse().find((merge) => merge.fromId === id)
  const first = latestFrom(participantId)
  if (!first) return null
  let intoId = first.intoId
  // At most one hop per merge: a chain never loops forever.
  for (const _hop of merges) {
    const next = latestFrom(intoId)
    if (!next) break
    intoId = next.intoId
  }
  if (!participants.some((p) => p._id === intoId)) return null
  return { fromName: first.fromName, intoId }
}

/**
 * The Host merged this phone's seat into `intoId`, now named `intoName`;
 * `intoHost` when that is the Host's own seat.
 */
export type MergedSeat = {
  fromName: string
  intoId: string
  intoName: string
  intoHost?: boolean
}

/** The phone now holds the kept seat; „Не съм …“ is the way out. */
function mergedHereMessage(intoName: string): string {
  return `Домакинът те записа като „${intoName}“.`
}

/**
 * The phone had to let go: the kept seat is the Host's own, or another
 * phone holds it (which the Host can free).
 */
function mergedAwayMessage(merged: MergedSeat): string {
  if (merged.intoHost) {
    return 'Домакинът те записа при себе си. Избери името си или добави ново.'
  }
  return `Домакинът те записа като „${merged.intoName}“, но „${merged.intoName}“ е на друг телефон. Ти си? Помоли домакина да освободи мястото.`
}

/** The bill as the phone sees it now, to carry Covered seats through merges. */
export type BillNow = {
  seatMerges: SeatMerge[]
  participants: Array<{ _id: string }>
  hostParticipantId?: string
}

/**
 * The Covered seats to ask for again: each one the Host merged away becomes
 * the seat it went into; seats gone from the bill, the Host's and this
 * phone's own seat drop out. Without the bill at hand they stay as stored.
 */
export function coversNow(
  covers: string[] | undefined,
  ownParticipantId: string,
  bill?: BillNow,
): string[] | undefined {
  if (!covers?.length || !bill) return covers
  const onBill = new Set(bill.participants.map((p) => p._id))
  const moved = covers.map(
    (id) =>
      seatMergedInto(bill.seatMerges, id, bill.participants)?.intoId ?? id,
  )
  const kept = [...new Set(moved)].filter(
    (id) =>
      onBill.has(id) &&
      id !== ownParticipantId &&
      id !== bill.hostParticipantId,
  )
  return kept.length > 0 ? kept : undefined
}

function sameIds(a: string[] | undefined, b: string[] | undefined): boolean {
  const left = a ?? []
  const right = b ?? []
  return left.length === right.length && left.every((id, i) => id === right[i])
}

/** The stored session without an empty Covered seats list. */
function withoutEmptyCovers(session: StoredGuestSession): StoredGuestSession {
  if (session.coveredParticipantIds?.length) return session
  const { coveredParticipantIds: _none, ...rest } = session
  return rest
}

/** Covered seats to keep once the own seat became `intoId`. */
function coversAfterMerge(
  covers: string[] | undefined,
  fromId: string,
  intoId: string,
): string[] | undefined {
  const kept = (covers ?? []).filter((id) => id !== fromId && id !== intoId)
  return kept.length > 0 ? kept : undefined
}

/** Seats this phone handles, own seat first, that are still on the bill. */
export function mySeatIds(
  data: { mySeatIds?: string[]; participants: Array<{ _id: string }> },
  ownParticipantId: string,
): string[] {
  const onBill = new Set(data.participants.map((p) => p._id))
  const seats = [ownParticipantId, ...(data.mySeatIds ?? [])]
  return [...new Set(seats)].filter((id) => onBill.has(id))
}

/**
 * The Guest journey for one bill on this phone: resume or pick a seat on the
 * join page, recover when the claim or pay page loses its session, switch to
 * another seat. Every intent returns where the Guest goes next; the caller
 * navigates and shows the message.
 */
export function createGuestFlowSession(deps: {
  billId: string
  store: SeatStore
  server: SeatServer
  newSessionToken: () => string
  deviceId: () => string
  /**
   * The session token of a seat being added. Trying the same name again after
   * a lost answer sends the same token, so the server returns the seat it
   * already made instead of refusing the name as taken.
   */
  pending?: PendingAddStore
}) {
  const { billId, store, server } = deps
  const pending = deps.pending ?? memoryPendingAddStore()

  /**
   * „Върни“ after „Не съм …“: the server brings back the same seat for the
   * same session token (rights and the Covered seats nobody took meanwhile),
   * within a short window. Too late, or the name taken: back to the picker.
   */
  async function putSeatBack(
    session: StoredGuestSession,
  ): Promise<FlowOutcome | null> {
    // The Guest picked or added a seat meanwhile: that choice stands.
    if (store.read(billId) !== null) return null
    const choicesAtTap = store.choices(billId)
    try {
      const restored = await server.restoreSelf({
        billId,
        shareToken: session.shareToken,
        sessionToken: session.sessionToken,
        deviceId: deps.deviceId(),
      })
      if (store.choices(billId) !== choicesAtTap) {
        // A pick or add started after „Върни“ was tapped, whichever answers
        // first: that choice stands, and the seat that came back goes again.
        // Nothing saved, nowhere to go.
        server
          .release({ billId, sessionToken: session.sessionToken })
          .catch(() => {})
        return null
      }
      store.write({
        billId,
        participantId: restored.participantId,
        sessionToken: session.sessionToken,
        shareToken: session.shareToken,
        ...(restored.coveredParticipantIds.length > 0
          ? { coveredParticipantIds: restored.coveredParticipantIds }
          : {}),
      })
      return { to: 'claim' }
    } catch (error) {
      return { to: 'picker', message: getConvexErrorMessage(error) }
    }
  }

  return {
    /**
     * The join page opened with `shareToken`: take this phone's stored seat
     * again, silently. Null when there is nothing to resume.
     */
    async resume(
      shareToken: string,
      found: {
        /**
         * The bill says the Host merged this phone's seat away
         * (`seatMergedInto`): take the kept seat instead, if no phone has it.
         */
        merged?: MergedSeat
        /** The bill now, so Covered seats follow the Host's merges. */
        bill?: BillNow
      } = {},
    ): Promise<FlowOutcome | null> {
      const { merged } = found
      const stored = store.read(billId)
      if (!stored || !canResume(stored, shareToken)) return null
      if (merged?.intoHost) {
        store.clear(billId)
        return {
          to: 'picker',
          message: mergedAwayMessage(merged),
          notice: true,
        }
      }
      const ownId = merged ? merged.intoId : stored.participantId
      const covers = coversNow(
        merged
          ? coversAfterMerge(
              stored.coveredParticipantIds,
              stored.participantId,
              merged.intoId,
            )
          : stored.coveredParticipantIds,
        ownId,
        found.bill,
      )
      const seat = {
        ...stored,
        participantId: ownId,
        coveredParticipantIds: covers,
      }
      // The seats to ask for differ from the stored ones: send them
      // explicitly (an empty list too) and remember them once taken.
      const changed =
        merged !== undefined || !sameIds(covers, stored.coveredParticipantIds)
      const claim = (coveredParticipantIds: string[] | undefined) =>
        server.claim({
          billId,
          shareToken,
          participantId: seat.participantId,
          sessionToken: seat.sessionToken,
          deviceId: deps.deviceId(),
          coveredParticipantIds,
        })

      try {
        try {
          await claim(seat.coveredParticipantIds ?? (changed ? [] : undefined))
          if (changed) store.write(withoutEmptyCovers(seat))
        } catch (error) {
          if (
            !seat.coveredParticipantIds?.length ||
            classifyClaimFailure(error) === 'rate-limited'
          ) {
            throw error
          }
          // A Covered seat may be gone or taken meanwhile; keep the own seat.
          await claim([])
          store.write(
            withoutEmptyCovers({ ...seat, coveredParticipantIds: [] }),
          )
        }
        return merged
          ? {
              to: 'claim',
              message: mergedHereMessage(merged.intoName),
              notice: true,
            }
          : { to: 'claim' }
      } catch (error) {
        if (merged && classifyClaimFailure(error) !== 'rate-limited') {
          store.clear(billId)
          return {
            to: 'picker',
            message: mergedAwayMessage(merged),
            notice: true,
          }
        }
        if (classifyClaimFailure(error) === 'seat-lost') {
          store.clear(billId)
          // The Host freed the seat on purpose: news, not an error.
          return getConvexErrorData(error) ===
            GUEST_FLOW_MESSAGES.seatFreedByHost
            ? {
                to: 'picker',
                message: GUEST_FLOW_MESSAGES.seatFreedByHost,
                notice: true,
              }
            : { to: 'picker', message: GUEST_FLOW_MESSAGES.sessionLostRedirect }
        }
        // A rate limit, a dropped connection, a server hiccup: the seat may
        // still be ours, so keep the session — tapping the seat retries it.
        return { to: 'picker', message: getConvexErrorMessage(error) }
      }
    },

    /**
     * The Guest picks their own seat on the join page; Covered seats are added
     * later from the Slip. Picking this phone's seat again keeps its session
     * and Covered seats — its old session may still hold the seat for a while.
     */
    async pickSeat(
      shareToken: string,
      participantId: string,
    ): Promise<FlowOutcome> {
      store.startChoice(billId)
      const stored = store.read(billId)
      const ownSeatAgain =
        stored !== null &&
        stored.participantId === participantId &&
        stored.shareToken === shareToken
      const sessionToken = ownSeatAgain
        ? stored.sessionToken
        : deps.newSessionToken()
      try {
        await server.claim({
          billId,
          shareToken,
          participantId,
          sessionToken,
          deviceId: deps.deviceId(),
          coveredParticipantIds: ownSeatAgain ? undefined : [],
        })
      } catch (error) {
        return { to: 'picker', message: getConvexErrorMessage(error) }
      }
      if (!ownSeatAgain) {
        store.write({ billId, participantId, sessionToken, shareToken })
      }
      return { to: 'claim' }
    },

    /** The Guest is not on the list: add their seat by name and go claim. */
    async addSelf(shareToken: string, name: string): Promise<AddSelfOutcome> {
      store.startChoice(billId)
      const nameKey = participantNameKey(name)
      const pendingAdd = pending.read(billId)
      const sessionToken =
        pendingAdd?.nameKey === nameKey
          ? pendingAdd.sessionToken
          : deps.newSessionToken()
      pending.write(billId, { nameKey, sessionToken })
      let participantId: string
      try {
        ;({ participantId } = await server.joinAsNew({
          billId,
          shareToken,
          name,
          sessionToken,
          deviceId: deps.deviceId(),
        }))
      } catch (error) {
        const sameName = sameNameRefusal(error)
        if (sameName) {
          pending.clear(billId)
          return { to: 'same-name', participantId: sameName.participantId }
        }
        return { to: 'picker', message: getConvexErrorMessage(error) }
      }
      pending.clear(billId)
      store.write({ billId, participantId, sessionToken, shareToken })
      return { to: 'claim' }
    },

    /**
     * This phone tried to add `name` and never heard back: a seat with that
     * name may be its own, held by its pending token. The join page then asks
     * the server again instead of calling the name taken.
     */
    isOwnPendingName(name: string): boolean {
      return pending.read(billId)?.nameKey === participantNameKey(name)
    },

    /** The Covered seats changed on the claim page; resume with these. */
    rememberCoveredSeats(coveredParticipantIds: string[]): void {
      const stored = store.read(billId)
      if (stored) store.write({ ...stored, coveredParticipantIds })
    },

    /**
     * The claim or pay page cannot stay. A lost seat says so; a missing
     * session just goes to the join page, which resumes or offers the picker.
     */
    leaveClaimPage(
      reason: 'missing-link' | 'missing-session' | 'seat-removed',
      shareToken: string,
      seen: {
        /** The seat the page saw leave the bill. */
        removedSeatId?: string
        /**
         * The seat was merged away; `heldHere` when the server already moved
         * this phone's session onto the kept seat (no other phone had it).
         */
        merged?: MergedSeat & { heldHere: boolean }
      } = {},
    ): FlowOutcome {
      const { merged } = seen
      if (reason === 'missing-link') return { to: 'join', shareToken: '' }
      if (reason === 'seat-removed') {
        const stored = store.read(billId)
        if (
          stored &&
          seen.removedSeatId !== undefined &&
          stored.participantId !== seen.removedSeatId
        ) {
          // The phone took another seat meanwhile: stay, on that one.
          return { to: 'claim' }
        }
        if (merged?.heldHere && !merged.intoHost && stored) {
          store.write({
            ...stored,
            participantId: merged.intoId,
            coveredParticipantIds: coversAfterMerge(
              stored.coveredParticipantIds,
              stored.participantId,
              merged.intoId,
            ),
          })
          return {
            to: 'claim',
            message: mergedHereMessage(merged.intoName),
            notice: true,
          }
        }
        store.clear(billId)
        return merged
          ? {
              to: 'join',
              shareToken,
              message: mergedAwayMessage(merged),
              notice: true,
            }
          : { to: 'join', shareToken, message: GUEST_FLOW_MESSAGES.seatRemoved }
      }
      return { to: 'join', shareToken }
    },

    /**
     * The session lapsed (the phone slept past the TTL, the link changed, the
     * seat went away). The join page resumes the same seat silently when it
     * is still free, and only falls back to the picker when it is not.
     */
    sessionLost(shareToken: string): FlowOutcome {
      return { to: 'join', shareToken }
    },

    /**
     * „Не съм …“: give the seat back and pick again. When that took the
     * phone's own untouched seat off the bill, `onSeatRemoved` hears its
     * name, so the page can offer to put it back.
     */
    switchIdentity(
      session: StoredGuestSession,
      onSeatRemoved?: (
        name: string,
        putBack: () => Promise<FlowOutcome | null>,
      ) => void,
    ): FlowOutcome {
      // Best effort: the phone may be offline; the TTL frees the seat anyway.
      server
        .release({ billId, sessionToken: session.sessionToken })
        .then(({ removedName }) => {
          if (removedName !== null) {
            onSeatRemoved?.(removedName, () => putSeatBack(session))
          }
        })
        .catch(() => undefined)
      store.clear(billId)
      return { to: 'join', shareToken: session.shareToken }
    },
  }
}

export type GuestFlowSession = ReturnType<typeof createGuestFlowSession>
