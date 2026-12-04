export const PERSON_NAME_MAX = 50
export const RESTAURANT_NAME_MAX = 80
export const GROUP_NAME_MAX = 40
export const NOTE_MAX = 500
export const PAYMENT_NOTE_MAX = 200
export const ITEM_NAME_MAX = 120
export const QUANTITY_MAX = 999
export const EUR_CENTS_MAX = 999_900
export const BILL_PARTICIPANTS_MAX = 50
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
 * New self-added seats per phone per bill per window. Per phone, so a whole
 * table joining at once is never blocked; add-and-drop loops from one phone
 * are. The bill-wide guard is GUEST_ADDED_SEATS_MAX on seats still there.
 */
export const GUEST_ADD_RATE_MAX = 6
export const GUEST_ADD_RATE_WINDOW_MS = 10 * 60_000
