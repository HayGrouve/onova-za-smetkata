import { findSeatNamed, participantNameKey } from './participant-schema'

/**
 * A name typed on the join page that is already on the bill: offer that seat
 * („Ти ли си Ани?“) or ask for a letter from the surname.
 */
export type SameNameAnswer =
  | { kind: 'offer'; seatId: string }
  | {
      kind: 'letter'
      reason: 'on-bill' | 'other-phone'
      /** The clashing name's key: „Влез“ waits until the name differs. */
      clashKey: string
    }

export type NameCheckInput = {
  participants: ReadonlyArray<{ _id: string; name: string }>
  hostParticipantId: string | undefined
  /** Seats other phones hold or cover right now. */
  takenSeatIds: { has: (id: string) => boolean }
  /** Name keys the Guest answered „Не“ to: never offered again. */
  declinedKeys: ReadonlySet<string>
  /** This phone tried to add the name and never heard back. */
  ownPending: boolean
}

/** The name is on the bill as `seatId` (null: the Host's, or not told). */
export function answerSameName(
  seatId: string | null,
  typed: string,
  input: Omit<NameCheckInput, 'ownPending'>,
): SameNameAnswer {
  const clashKey = participantNameKey(typed)
  if (seatId !== null && input.takenSeatIds.has(seatId)) {
    return { kind: 'letter', reason: 'other-phone', clashKey }
  }
  if (
    seatId === null ||
    seatId === input.hostParticipantId ||
    input.declinedKeys.has(clashKey)
  ) {
    return { kind: 'letter', reason: 'on-bill', clashKey }
  }
  return { kind: 'offer', seatId }
}

/**
 * Before asking the server: a clash the live seat list already shows, or
 * null to send the name. A name this phone may have added already (its answer
 * got lost) always goes to the server, which returns that seat.
 */
export function checkTypedName(
  typed: string,
  input: NameCheckInput,
): SameNameAnswer | null {
  const onBill = findSeatNamed(input.participants, typed)
  if (!onBill || input.ownPending) return null
  return answerSameName(onBill._id, typed, input)
}

/** A typed name echoed back starts with a capital: „ива“ → „Ива“. */
export function displayName(name: string): string {
  const trimmed = name.trim()
  return trimmed.charAt(0).toLocaleUpperCase('bg') + trimmed.slice(1)
}

/** The field keeps the name with room for a letter: „Ани “. */
export function letterPrefill(name: string): string {
  return `${displayName(name)} `
}

/**
 * A seat open on another phone or browser: where to go back to, and whom to
 * ask. Said on tapping the taken name and in the typed-name hint alike.
 */
export function takenElsewhereNote(name: string): string {
  return `${displayName(name)} вече е отворено другаде (друг телефон или браузър). Ти си? Върни се там или помоли домакина да освободи мястото.`
}

/**
 * What the join page says. The example keeps „Ани К.“ on one line (a no-break
 * space); the copy stays gender-neutral.
 */
export function nameHint(
  reason: 'on-bill' | 'other-phone' | 'just-taken' | 'removed' | 'free-now',
  name: string,
): string {
  const shown = displayName(name)
  const example = `„${shown}\u00a0К.“`
  switch (reason) {
    case 'on-bill':
      return `${shown} вече е на масата. Добави буква от фамилията, напр. ${example}`
    case 'other-phone':
      return `${takenElsewhereNote(name)} Друг човек? Добави буква: ${example}`
    case 'just-taken':
      return `${shown} току-що се отвори другаде (друг телефон или браузър). Ти си? Върни се там или помоли домакина да освободи мястото. Друг човек? Добави буква: ${example}`
    case 'removed':
      return `${shown} вече не е на масата. Натисни „Влез“, за да влезеш с това име.`
    case 'free-now':
      // The seat the name clashed with is free again (the Host freed it).
      return `Мястото на ${shown} е свободно. Докосни го.`
  }
}
