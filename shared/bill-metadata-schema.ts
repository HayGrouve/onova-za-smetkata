import { z } from 'zod'
import { formatZodFieldErrors } from './validation/errors'
import { parseEurInputStrict } from './validation/eur'
import {
  billDateSchema,
  nonNegativeCentsSchema,
  optionalNoteSchema,
  restaurantNameSchema,
} from './validation/fields'

export type BillMetadataField =
  'restaurantName' | 'note' | 'tip' | 'discount' | 'service' | 'date'

export type BillMetadataPatchInput = {
  restaurantName?: string
  note?: string
  tipCents?: number
  discountCents?: number
  serviceCents?: number
  date?: number
}

export type BillMetadataPatchData = {
  restaurantName?: string
  note?: string | undefined
  tipCents?: number
  discountCents?: number
  serviceCents?: number
  date?: number
}

/** The bill's own amounts, as their field and as the bill stores them. */
const AMOUNT_FIELDS = {
  tip: { key: 'tipCents', subject: 'Бакшишът' },
  discount: { key: 'discountCents', subject: 'Отстъпката' },
  service: { key: 'serviceCents', subject: 'Таксата' },
} as const

/**
 * An amount field's text in cents. Empty is none, and so is what is left
 * after the digits are deleted („,“, „€“).
 */
export function parseExtraInputToCents(
  value: string,
): { ok: true; cents: number } | { ok: false; message: string } {
  const trimmed = value.trim()
  if (/^[\s.,€]*$/.test(trimmed)) return { ok: true, cents: 0 }
  return parseEurInputStrict(trimmed)
}

function prefixIssues(issues: z.ZodIssue[], field: string): z.ZodIssue[] {
  return issues.map((issue) => ({
    ...issue,
    path: [field, ...issue.path],
  }))
}

export function parseBillMetadataPatch(patch: BillMetadataPatchInput) {
  const output: BillMetadataPatchData = {}
  const issues: z.ZodIssue[] = []

  if (patch.restaurantName !== undefined) {
    const parsed = restaurantNameSchema().safeParse(patch.restaurantName)
    if (!parsed.success) {
      issues.push(...prefixIssues(parsed.error.issues, 'restaurantName'))
    } else {
      output.restaurantName = parsed.data
    }
  }

  if (patch.note !== undefined) {
    const parsed = optionalNoteSchema().safeParse(patch.note)
    if (!parsed.success) {
      issues.push(...prefixIssues(parsed.error.issues, 'note'))
    } else {
      output.note = parsed.data
    }
  }

  for (const { key, subject } of Object.values(AMOUNT_FIELDS)) {
    const cents = patch[key]
    if (cents === undefined) continue
    const parsed = nonNegativeCentsSchema(subject).safeParse(cents)
    if (!parsed.success) {
      issues.push(...prefixIssues(parsed.error.issues, key))
    } else {
      output[key] = parsed.data
    }
  }

  if (patch.date !== undefined) {
    const parsed = billDateSchema.safeParse(patch.date)
    if (!parsed.success) {
      issues.push(...prefixIssues(parsed.error.issues, 'date'))
    } else {
      output.date = parsed.data
    }
  }

  if (issues.length > 0) {
    return {
      success: false as const,
      error: new z.ZodError(issues),
    }
  }

  return { success: true as const, data: output }
}

function formatBillMetadataErrors(error: z.ZodError) {
  const mapped = formatZodFieldErrors(error, [
    'restaurantName',
    'note',
    'tipCents',
    'discountCents',
    'serviceCents',
    'date',
  ] as const)
  return {
    restaurantName: mapped.restaurantName,
    note: mapped.note,
    tip: mapped.tipCents,
    discount: mapped.discountCents,
    service: mapped.serviceCents,
    date: mapped.date,
  }
}

export function validateBillMetadataField(
  field: BillMetadataField,
  value: string,
  options?: { dateMs?: number },
):
  { ok: true; patch: BillMetadataPatchInput } | { ok: false; message: string } {
  switch (field) {
    case 'restaurantName': {
      const result = parseBillMetadataPatch({ restaurantName: value })
      if (!result.success) {
        return {
          ok: false,
          message:
            formatBillMetadataErrors(result.error).restaurantName ??
            'Невалидно име',
        }
      }
      return { ok: true, patch: { restaurantName: value } }
    }
    case 'note': {
      const result = parseBillMetadataPatch({ note: value })
      if (!result.success) {
        return {
          ok: false,
          message:
            formatBillMetadataErrors(result.error).note ?? 'Невалиден коментар',
        }
      }
      return { ok: true, patch: { note: value } }
    }
    case 'tip':
    case 'discount':
    case 'service': {
      const amount = parseExtraInputToCents(value)
      if (!amount.ok) return { ok: false, message: amount.message }
      const patch = { [AMOUNT_FIELDS[field].key]: amount.cents }
      const result = parseBillMetadataPatch(patch)
      if (!result.success) {
        return {
          ok: false,
          message:
            formatBillMetadataErrors(result.error)[field] ?? 'Невалидна сума',
        }
      }
      return { ok: true, patch }
    }
    case 'date': {
      const dateMs = options?.dateMs
      if (dateMs === undefined || Number.isNaN(dateMs)) {
        return { ok: false, message: 'Невалидна дата.' }
      }
      const result = parseBillMetadataPatch({ date: dateMs })
      if (!result.success) {
        return {
          ok: false,
          message:
            formatBillMetadataErrors(result.error).date ?? 'Невалидна дата.',
        }
      }
      return { ok: true, patch: { date: dateMs } }
    }
  }
}
