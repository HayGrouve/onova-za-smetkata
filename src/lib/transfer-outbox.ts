import { getConvexErrorData } from '#/lib/convex-error.ts'
import { isSessionOver } from '#/lib/guest-flow-session/guest-flow-session.ts'
import type { KeptValue } from '#/lib/kept-value.ts'
import { INTENT_LIFETIME_MS } from '../../shared/combined-payment.ts'
import { GUEST_FLOW_MESSAGES } from '../../shared/guest-flow-messages.ts'

/**
 * A payment this phone marked (Revolut opened, IBAN copied, „Ще дам в брой“),
 * kept on the phone until the server is known to have it. The phone goes to
 * the bank app the moment it is made, so the page may sleep, reload or lose its
 * seat before any answer comes.
 */
export type TransferIntent = {
  /** One tap. The server takes it once, however often it is sent. */
  intentId: string
  billId: string
  /** The Guest's own seat at the tap. */
  seatId: string
  /** The other Guests picked on the Pay step. */
  otherIds: string[]
  method?: 'cash'
  /** What the slip read at the tap, to show again. */
  amountCents: number
  /**
   * The same by seat. The Host is told no more than this, whatever the seat
   * came to owe since. Missing on a tap saved by an earlier release.
   */
  seatCents?: Record<string, number>
  at: number
  /** The answer is slow or an attempt failed: time to tell the Guest. */
  late?: true
  /** The server said no, and why. Sent again only when the Guest asks. */
  refused?: string
  /** Since when the server crashes on every attempt, without a reason. */
  crashedAt?: number
  /** The server answered; the page's live queries may still be behind. */
  delivered?: true
  /** The Guest took it back; now that is what the server has to hear. */
  withdrawn?: true
  /**
   * It arrived after this Guest had paid for the seat, so the Host was told of
   * nothing. Kept only for the notice.
   */
  coveredBy?: string
  /**
   * What the Host was told, when that is less than was marked, or 0: the bill
   * changed first. Kept only for the notice.
   */
  arrivedCents?: number
  /** The Guest closed the notice about it (`dismiss`). */
  dismissed?: true
}

export interface TransferServer {
  deliver: (
    args: {
      billId: string
      sessionToken: string
      intentId: string
      otherParticipantIds: string[]
      method?: 'cash'
      withdrawnIntentIds?: string[]
      /** By seat, or the total alone when the phone knows no more. */
      markedCents?: number | Record<string, number>
      /** The age of the tap, so that no two clocks are compared. */
      markedMsAgo?: number
    },
    signal: AbortSignal,
  ) => Promise<unknown>
  withdraw: (
    args: { billId: string; sessionToken: string; intentId: string },
    signal: AbortSignal,
  ) => Promise<unknown>
}

/** No answer for this long: the Guest is told the Host does not know yet. */
export const SLOW_ANSWER_MS = 2_500
/** Two crashes this far apart are no passing hiccup. */
const CRASHES_APART_MS = 1_000
/** An attempt without an answer by then is given up, and the next one starts. */
export const ATTEMPT_MS = 10_000

function isIntent(value: unknown): value is TransferIntent {
  if (!value || typeof value !== 'object') return false
  const intent = value as Partial<TransferIntent>
  return (
    typeof intent.intentId === 'string' &&
    typeof intent.billId === 'string' &&
    typeof intent.seatId === 'string' &&
    typeof intent.amountCents === 'number' &&
    typeof intent.at === 'number' &&
    Array.isArray(intent.otherIds) &&
    intent.otherIds.every((id) => typeof id === 'string')
  )
}

function parse(raw: string | null): TransferIntent[] {
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter(isIntent) : []
  } catch {
    return []
  }
}

/**
 * What a failed attempt means: `seat`: the phone has to take its seat again
 * first (the join page does that); `refused`: the server will not take it;
 * `passing`: network, server or rate limit, worth another try.
 */
function classifyFailure(error: unknown): 'seat' | 'refused' | 'passing' {
  if (isSessionOver(error)) return 'seat'
  const reason = getConvexErrorData(error)
  return reason === null || reason === GUEST_FLOW_MESSAGES.tooManyRequests
    ? 'passing'
    : 'refused'
}

/**
 * The function itself failed, without a reason. Production says no more than
 * this, also when it does not know an argument.
 */
function isServerCrash(error: unknown): boolean {
  return (
    getConvexErrorData(error) === null &&
    error instanceof Error &&
    /^\[Request ID: \w+\] Server Error/.test(error.message)
  )
}

/**
 * The marked payments of this phone, and getting them to the server. A tap is
 * `keep` (saved, before anything leaves the page) and then `send`; every
 * return to the page calls `resend`, until the server has it.
 */
export function createTransferOutbox(deps: {
  kept: KeptValue
  server: TransferServer
  newId: () => string
  now?: () => number
}) {
  const { kept, server } = deps
  const now = deps.now ?? Date.now
  const listeners = new Set<() => void>()
  const attempts = new Map<
    string,
    { controller: AbortController; startedAt: number }
  >()
  let cache: { raw: string | null; intents: TransferIntent[] } = {
    raw: null,
    intents: [],
  }

  function changed() {
    for (const listener of listeners) listener()
  }

  /** The same array while nothing changed, as `useSyncExternalStore` needs. */
  function list(): TransferIntent[] {
    const raw = kept.read()
    if (raw !== cache.raw) cache = { raw, intents: parse(raw).filter(isFresh) }
    return cache.intents
  }

  function isFresh(intent: TransferIntent): boolean {
    return now() - intent.at < INTENT_LIFETIME_MS
  }

  function save(intents: TransferIntent[]) {
    const fresh = intents.filter(isFresh)
    kept.write(fresh.length > 0 ? JSON.stringify(fresh) : null)
    changed()
  }

  function patch(intentId: string, fields: Partial<TransferIntent>) {
    if (!list().some((intent) => intent.intentId === intentId)) return
    save(
      list().map((intent) =>
        intent.intentId === intentId ? { ...intent, ...fields } : intent,
      ),
    )
  }

  function drop(intentId: string) {
    if (!list().some((intent) => intent.intentId === intentId)) return
    save(list().filter((intent) => intent.intentId !== intentId))
  }

  /** Runs up to the request itself without a pause: it must leave in the tap. */
  function send(intentId: string, sessionToken: string) {
    const intent = list().find((one) => one.intentId === intentId)
    if (!intent || intent.delivered) return
    if (!isFresh(intent)) return drop(intentId)
    const running = attempts.get(intentId)
    if (running && now() - running.startedAt < ATTEMPT_MS) return
    running?.controller.abort()

    const { billId, withdrawn } = intent
    const attempt = { controller: new AbortController(), startedAt: now() }
    const { signal } = attempt.controller
    attempts.set(intentId, attempt)
    const isCurrent = () => attempts.get(intentId) === attempt
    const slow = setTimeout(() => {
      if (isCurrent()) patch(intentId, { late: true })
    }, SLOW_ANSWER_MS)
    const giveUp = setTimeout(() => attempt.controller.abort(), ATTEMPT_MS)

    // Whatever the Guest took back before this goes with it: the server must
    // not find it still waiting and take this tap for the same payment.
    const takenBack = list()
      .filter((one) => one.withdrawn && one.billId === billId)
      .map((one) => one.intentId)
    const tap = {
      billId,
      sessionToken,
      intentId,
      otherParticipantIds: intent.otherIds,
      ...(intent.method ? { method: intent.method } : {}),
      ...(takenBack.length > 0 ? { withdrawnIntentIds: takenBack } : {}),
    }
    // Cash is for what the slip says when it is handed over.
    const marked =
      intent.method === 'cash'
        ? {}
        : {
            markedCents: intent.seatCents ?? intent.amountCents,
            // A clock set back does not know it, and „just now“ would hide
            // what the Host marked by hand since.
            ...(now() >= intent.at ? { markedMsAgo: now() - intent.at } : {}),
          }
    const answer = withdrawn
      ? server.withdraw({ billId, sessionToken, intentId }, signal)
      : server
          .deliver({ ...tap, ...marked }, signal)
          .catch((error: unknown) => {
            // A server rolled back to before `markedCents` crashes on it every
            // time, and the payment must still get there. Not at the first
            // crash: without the sums the Host may be told too much.
            const sure =
              isServerCrash(error) &&
              'markedCents' in marked &&
              intent.crashedAt !== undefined &&
              // Also when the clock was set back meanwhile.
              Math.abs(now() - intent.crashedAt) >= CRASHES_APART_MS
            if (!sure) throw error
            return server.deliver(tap, signal)
          })
    void answer
      .then(
        () => {
          if (!isCurrent()) return
          if (withdrawn) drop(intentId)
          else patch(intentId, { delivered: true, refused: undefined })
        },
        (error: unknown) => {
          if (!isCurrent()) return
          const failure = classifyFailure(error)
          // A withdrawal the server refuses has nothing left to take back.
          if (failure === 'refused' && withdrawn) return drop(intentId)
          patch(intentId, {
            ...(failure === 'passing' ? { late: true } : {}),
            ...(failure === 'refused'
              ? { refused: getConvexErrorData(error) ?? undefined }
              : {}),
            // An attempt given up says nothing about the server.
            ...(signal.aborted
              ? {}
              : {
                  crashedAt: isServerCrash(error)
                    ? (intent.crashedAt ?? now())
                    : undefined,
                }),
          })
        },
      )
      .finally(() => {
        clearTimeout(slow)
        clearTimeout(giveUp)
        if (isCurrent()) attempts.delete(intentId)
      })
  }

  return {
    list,
    subscribe(listener: () => void): () => void {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    /** Another tab of this phone changed the list. */
    changed,
    /** Saves a tap on the phone, before the page can go anywhere. */
    keep(
      tap: Pick<
        TransferIntent,
        | 'billId'
        | 'seatId'
        | 'otherIds'
        | 'method'
        | 'amountCents'
        | 'seatCents'
      >,
    ): string {
      const intentId = deps.newId()
      save([...list(), { ...tap, intentId, at: now() }])
      return intentId
    },
    drop,
    /**
     * The server has it, but the Host was told of nothing (someone else had
     * paid, or nothing is owed) or of less than was marked: the Guest is told.
     */
    mismatched: (
      intentId: string,
      what: Pick<TransferIntent, 'coveredBy' | 'arrivedCents'>,
    ) =>
      patch(intentId, {
        ...what,
        delivered: true,
        refused: undefined,
        dismissed: undefined,
      }),
    /** The Guest read that the Host does not know of it. Still sent if it can be. */
    dismiss: (intentId: string) => patch(intentId, { dismissed: true }),
    send,
    /** Sends what the server has not answered; a refused one only when `asked`. */
    resend(
      intents: TransferIntent[],
      sessionToken: string,
      { asked = false }: { asked?: boolean } = {},
    ) {
      for (const intent of intents) {
        if (intent.refused === undefined || asked || intent.withdrawn) {
          send(intent.intentId, sessionToken)
        }
      }
    },
    /** „Отмени“: whatever is on its way must not count any more. */
    withdraw(intentId: string, sessionToken: string) {
      attempts.get(intentId)?.controller.abort()
      attempts.delete(intentId)
      patch(intentId, { withdrawn: true, delivered: undefined })
      send(intentId, sessionToken)
    },
  }
}

export type TransferOutbox = ReturnType<typeof createTransferOutbox>
