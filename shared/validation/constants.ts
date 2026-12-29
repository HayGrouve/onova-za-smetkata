export const PERSON_NAME_MAX = 50
export const RESTAURANT_NAME_MAX = 80
export const GROUP_NAME_MAX = 40
export const NOTE_MAX = 500
export const PAYMENT_NOTE_MAX = 200
export const ITEM_NAME_MAX = 120
export const QUANTITY_MAX = 999
export const EUR_CENTS_MAX = 999_900
export const BILL_PARTICIPANTS_MAX = 50
/** Lines on one bill: ten long receipts. Past it a bill gets slow to open. */
export const BILL_ITEMS_MAX = 300
export const DEVICE_ID_MAX = 64
/** Guest session tokens are client-made UUIDs (36 chars). */
export const SESSION_TOKEN_MIN = 16
export const SESSION_TOKEN_MAX = 128
export const FRIEND_GROUP_MAX_MEMBERS = 20

export const BILL_DATE_MIN_MS = Date.UTC(2000, 0, 1)
export const BILL_DATE_MAX_FUTURE_MS = 365 * 24 * 60 * 60 * 1000
/** Seats Guests may add themselves on one bill (within BILL_PARTICIPANTS_MAX). */
export const GUEST_ADDED_SEATS_MAX = 30
/**
 * New self-added seats per phone per bill per window. „Per phone“ is the
 * device id the app keeps in sessionStorage, or the session token when a
 * client sends none — and a fresh session token costs nothing, so this only
 * slows an honest phone tapping „Няма ме“ again and again.
 */
export const GUEST_ADD_RATE_MAX = 6
export const GUEST_ADD_RATE_WINDOW_MS = 10 * 60_000
/**
 * New self-added seats per bill per window, whoever sends them: the guard a
 * script with fresh tokens cannot dodge. Roomy enough for a whole table
 * joining at once. Only seats actually made count.
 */
export const GUEST_ADD_BILL_RATE_MAX = 25
export const GUEST_ADD_BILL_RATE_WINDOW_MS = 5 * 60_000
/** `joinAsNew` retries of one session token (cheap: no claim limits). */
export const GUEST_JOIN_RETRY_RATE_MAX = 30
export const GUEST_JOIN_RETRY_RATE_WINDOW_MS = 60_000
/** A Guest session lapses without a heartbeat for this long. */
export const GUEST_SESSION_TTL_MS = 90_000
