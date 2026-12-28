import type { z } from 'zod'
import { BILL_PARTICIPANTS_MAX } from './validation/constants'
import { personNameSchema } from './validation/fields'

export type ParticipantAddInput = { name: string }

export type ParticipantAddContext = {
  existingNames: string[]
  participantCount: number
}

const DUPLICATE_MESSAGE = 'Този участник вече е на сметката'
const CAP_MESSAGE = `Максимум ${BILL_PARTICIPANTS_MAX} участници на сметка`

/**
 * Duplicate check key: names that look the same on a phone — differing only
 * in spacing, invisible format marks, Unicode composition or compatibility
 * forms (full-width „Ｉｖａｎ“) — are one name.
 */
export function participantNameKey(name: string): string {
  return name
    .normalize('NFKC')
    .replace(/\p{Cf}/gu, '')
    .replace(/\s+/gu, ' ')
    .trim()
    .toLowerCase()
}

export function parseParticipantName(name: string) {
  return personNameSchema.safeParse(name)
}

function formatParticipantNameError(error: z.ZodError): string {
  return error.issues[0]?.message ?? 'Невалидно име'
}

export function validateParticipantAdd(
  input: ParticipantAddInput,
  context: ParticipantAddContext,
): { ok: true; name: string } | { ok: false; message: string; field?: 'name' } {
  const parsed = parseParticipantName(input.name)
  if (!parsed.success) {
    return {
      ok: false,
      message: formatParticipantNameError(parsed.error),
      field: 'name',
    }
  }

  const trimmedName = parsed.data
  const key = participantNameKey(trimmedName)
  const existingKeys = new Set(
    context.existingNames.map((existing) => participantNameKey(existing)),
  )

  if (existingKeys.has(key)) {
    return { ok: false, message: DUPLICATE_MESSAGE, field: 'name' }
  }

  const room = validateParticipantCount(context.participantCount)
  if (!room.ok) return { ...room, field: 'name' }

  return { ok: true, name: trimmedName }
}

/** One more person fits on a bill that has `count`. */
export function validateParticipantCount(
  count: number,
): { ok: true } | { ok: false; message: string } {
  return count >= BILL_PARTICIPANTS_MAX
    ? { ok: false, message: CAP_MESSAGE }
    : { ok: true }
}

/** The seat whose name looks the same as `name` on a phone, if any. */
export function findSeatNamed<T extends { name: string }>(
  seats: readonly T[],
  name: string,
): T | undefined {
  const key = participantNameKey(name)
  return seats.find((seat) => participantNameKey(seat.name) === key)
}

/**
 * A new name for an existing seat: valid, and no other seat has it. The seat's
 * own name is not in `otherNames`, so it may change only its spelling.
 */
export function validateParticipantRename(
  name: string,
  context: { otherNames: string[] },
): { ok: true; name: string } | { ok: false; message: string } {
  const parsed = parseParticipantName(name)
  if (!parsed.success) {
    return { ok: false, message: formatParticipantNameError(parsed.error) }
  }
  if (
    findSeatNamed(
      context.otherNames.map((other) => ({ name: other })),
      parsed.data,
    )
  ) {
    return { ok: false, message: DUPLICATE_MESSAGE }
  }
  return { ok: true, name: parsed.data }
}

/**
 * A name a Guest typed, saved with a capital at the start of each word — after
 * a space, a hyphen or dash, a full stop, „(“ or „„“ — and the rest as typed:
 * „дани к“ → „Дани К“, „и.к.“ → „И.К.“. „van der berg“ becomes „Van Der Berg“
 * (accepted: a Guest fixes it with „Поправи името“).
 */
export function capitalizeNameWords(name: string): string {
  return name.replace(
    /(^|[\s\-–—.(„])(\p{Ll})/gu,
    (_match, before: string, letter: string) =>
      before + letter.toLocaleUpperCase('bg'),
  )
}
