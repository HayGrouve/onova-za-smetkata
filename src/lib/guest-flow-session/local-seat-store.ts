import type {
  PendingAdd,
  PendingAddStore,
  SeatStore,
  StoredGuestSession,
} from './guest-flow-session.ts'

const STORAGE_KEY = 'onova-guest-participant'
const DEVICE_KEY = 'onova-guest-device'
const PENDING_ADD_KEY = 'onova-guest-pending-add'

function canUseSessionStorage(): boolean {
  try {
    return (
      typeof sessionStorage !== 'undefined' &&
      typeof sessionStorage.getItem === 'function'
    )
  } catch {
    return false
  }
}

function savedInStorage(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY)
  } catch {
    return null
  }
}

/**
 * What storage would not take (blocked or full), for as long as the page is
 * open: `raw` stands in for the `over` that storage still holds. Once storage
 * holds anything else, a later write landed there, here or in another tab,
 * and that one counts.
 */
let unsaved: { raw: string | null; over: string | null } | null = null

function readRaw(): string | null {
  const saved = savedInStorage()
  if (unsaved && unsaved.over !== saved) unsaved = null
  return unsaved ? unsaved.raw : saved
}

/** Save the session (null removes it), in memory when storage refuses. */
function writeRaw(raw: string | null): void {
  try {
    if (raw === null) localStorage.removeItem(STORAGE_KEY)
    else localStorage.setItem(STORAGE_KEY, raw)
    unsaved = null
  } catch {
    unsaved = { raw, over: savedInStorage() }
  }
}

function readSession(): StoredGuestSession | null {
  const raw = readRaw()
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Partial<StoredGuestSession>
    if (
      typeof parsed.billId === 'string' &&
      typeof parsed.participantId === 'string' &&
      typeof parsed.sessionToken === 'string' &&
      typeof parsed.shareToken === 'string' &&
      parsed.shareToken.length > 0
    ) {
      const covered = Array.isArray(parsed.coveredParticipantIds)
        ? parsed.coveredParticipantIds.filter(
            (id): id is string => typeof id === 'string',
          )
        : []
      return {
        billId: parsed.billId,
        participantId: parsed.participantId,
        sessionToken: parsed.sessionToken,
        shareToken: parsed.shareToken,
        ...(covered.length > 0 ? { coveredParticipantIds: covered } : {}),
      }
    }
    return null
  } catch {
    return null
  }
}

export function createGuestSessionToken(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID()
  }
  return `guest-${Date.now()}-${Math.random().toString(36).slice(2)}`
}

/** The device id when storage would not keep it, while the page is open. */
let unsavedDeviceId: string | null = null

export function getOrCreateGuestDeviceId(): string {
  try {
    const existing = sessionStorage.getItem(DEVICE_KEY)
    if (existing) return existing
  } catch {
    // Storage blocked: the page remembers it below.
  }
  const id = unsavedDeviceId ?? createGuestSessionToken()
  try {
    sessionStorage.setItem(DEVICE_KEY, id)
    unsavedDeviceId = null
  } catch {
    unsavedDeviceId = id
  }
  return id
}

function getStoredGuestSession(billId: string): StoredGuestSession | null {
  const session = readSession()
  if (!session || session.billId !== billId) return null
  return session
}

function setStoredGuestSession(session: StoredGuestSession): void {
  writeRaw(JSON.stringify(session))
}

function clearStoredGuestParticipant(billId: string): void {
  if (readSession()?.billId === billId) writeRaw(null)
}

/**
 * One Guest session per browser, kept in localStorage across visits — or, when
 * storage refuses it, until the page closes.
 */
export const localSeatStore: SeatStore = {
  read: getStoredGuestSession,
  write: setStoredGuestSession,
  clear: clearStoredGuestParticipant,
}

function readPendingAdd(billId: string): PendingAdd | null {
  if (!canUseSessionStorage()) return null
  try {
    const parsed = JSON.parse(
      sessionStorage.getItem(PENDING_ADD_KEY) ?? 'null',
    ) as Partial<PendingAdd & { billId: string }> | null
    if (
      parsed?.billId === billId &&
      typeof parsed.nameKey === 'string' &&
      typeof parsed.sessionToken === 'string'
    ) {
      return { nameKey: parsed.nameKey, sessionToken: parsed.sessionToken }
    }
  } catch {
    // Storage blocked or garbled: no pending add.
  }
  return null
}

/** The seat being added on this tab, kept across a reload (sessionStorage). */
export const sessionPendingAddStore: PendingAddStore = {
  read: readPendingAdd,
  write: (billId, pending) => {
    if (!canUseSessionStorage()) return
    try {
      sessionStorage.setItem(
        PENDING_ADD_KEY,
        JSON.stringify({ billId, ...pending }),
      )
    } catch {
      // Storage full or blocked: the retry falls back to a new token.
    }
  },
  clear: (billId) => {
    if (!canUseSessionStorage()) return
    try {
      if (readPendingAdd(billId)) sessionStorage.removeItem(PENDING_ADD_KEY)
    } catch {
      // Nothing to clear.
    }
  },
}

const JOIN_NOTICE_KEY = 'onova-guest-join-notice'
/** Older news is no longer about this visit. */
const JOIN_NOTICE_MS = 30 * 60_000

/** News for the join page, and the seat it is about when there is one. */
export type JoinNotice = { message: string; seatId?: string }

function readJoinNotice(billId: string): JoinNotice | null {
  if (!canUseSessionStorage()) return null
  try {
    const parsed = JSON.parse(
      sessionStorage.getItem(JOIN_NOTICE_KEY) ?? 'null',
    ) as {
      billId?: unknown
      message?: unknown
      seatId?: unknown
      at?: unknown
    } | null
    if (
      parsed?.billId === billId &&
      typeof parsed.message === 'string' &&
      typeof parsed.at === 'number' &&
      Date.now() - parsed.at < JOIN_NOTICE_MS
    ) {
      return typeof parsed.seatId === 'string'
        ? { message: parsed.message, seatId: parsed.seatId }
        : { message: parsed.message }
    }
  } catch {
    // Storage blocked or garbled: no news.
  }
  return null
}

/**
 * News for the join page (a Host merge, a freed seat), shown above the names
 * until the Guest picks a seat — kept across the claim page handing over and
 * a reload (sessionStorage).
 */
export const joinNoticeStore = {
  read: readJoinNotice,
  write(billId: string, message: string, seatId?: string): void {
    if (!canUseSessionStorage()) return
    try {
      sessionStorage.setItem(
        JOIN_NOTICE_KEY,
        JSON.stringify({ billId, message, seatId, at: Date.now() }),
      )
    } catch {
      // Storage full or blocked: the page still shows it while open.
    }
  },
  clear(billId: string): void {
    if (!canUseSessionStorage()) return
    try {
      if (readJoinNotice(billId)) sessionStorage.removeItem(JOIN_NOTICE_KEY)
    } catch {
      // Nothing to clear.
    }
  },
}
