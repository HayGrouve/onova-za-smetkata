import { z } from 'zod'

const REVOLUT_USERNAME_PATTERN = /^[a-zA-Z0-9._-]{3,30}$/

/** „@name“, „revolut.me/name“ or the whole link the Revolut app shares. */
export function normalizeRevolutUsername(input: string): string {
  return input
    .trim()
    .replace(/^(?:https?:\/\/)?(?:www\.)?revolut\.me\/([^/?#\s]*).*$/i, '$1')
    .replace(/^@+/, '')
}

/** What banks take in the recipient field of a SEPA transfer. */
const RECIPIENT_NAME_MAX = 70

function normalizeRecipientName(input: string): string {
  return input.normalize('NFC').trim().replace(/\s+/g, ' ')
}

export function normalizeIban(input: string): string {
  return input.replace(/\s+/g, '').toUpperCase()
}

/** The IBAN as people read it: groups of four („BG80 BNBG 9661 …“). Copy the raw one. */
export function formatIbanGroups(input: string): string {
  return normalizeIban(input).replace(/(.{4})(?=.)/g, '$1 ')
}

function letterToIbanDigits(char: string): string {
  return String(char.charCodeAt(0) - 55)
}

export function isValidIbanChecksum(iban: string): boolean {
  const rearranged = iban.slice(4) + iban.slice(0, 4)
  const numeric = rearranged.replace(/[A-Z]/g, letterToIbanDigits)

  let remainder = 0
  for (let index = 0; index < numeric.length; index += 7) {
    remainder = Number(String(remainder) + numeric.slice(index, index + 7)) % 97
  }

  return remainder === 1
}

export function validateIban(
  input: string,
): { ok: true; value: string } | { ok: false; message: string } {
  const normalized = normalizeIban(input)

  if (!/^[A-Z]{2}[0-9]{2}[A-Z0-9]+$/.test(normalized)) {
    return { ok: false, message: 'Невалиден формат на IBAN' }
  }

  if (normalized.length < 15 || normalized.length > 34) {
    return { ok: false, message: 'Невалиден формат на IBAN' }
  }

  if (normalized.startsWith('BG')) {
    if (normalized.length !== 22) {
      return { ok: false, message: 'Невалиден български IBAN' }
    }
    if (!isValidIbanChecksum(normalized)) {
      return { ok: false, message: 'Невалиден български IBAN' }
    }
    return { ok: true, value: normalized }
  }

  if (!isValidIbanChecksum(normalized)) {
    return { ok: false, message: 'Невалиден IBAN' }
  }
  return { ok: true, value: normalized }
}

const paymentSettingsFormSchema = z
  .object({
    revolutUsername: z.string(),
    iban: z.string(),
    /** Absent: a page that does not know the field; nothing changes. */
    recipientName: z
      .string()
      .transform(normalizeRecipientName)
      .pipe(z.string().max(RECIPIENT_NAME_MAX, 'Името е твърде дълго'))
      .optional(),
  })
  .superRefine((values, context) => {
    const revolutRaw = values.revolutUsername.trim()
    if (revolutRaw) {
      const normalized = normalizeRevolutUsername(revolutRaw)
      if (!REVOLUT_USERNAME_PATTERN.test(normalized)) {
        context.addIssue({
          code: 'custom',
          path: ['revolutUsername'],
          message: 'Невалидно Revolut потребителско име',
        })
      }
    }

    const ibanRaw = values.iban.trim()
    if (ibanRaw) {
      const result = validateIban(ibanRaw)
      if (!result.ok) {
        context.addIssue({
          code: 'custom',
          path: ['iban'],
          message: result.message,
        })
      }
    }
  })
  .transform((values) => {
    const revolutRaw = values.revolutUsername.trim()
    const ibanRaw = values.iban.trim()

    return {
      revolutUsername: revolutRaw
        ? normalizeRevolutUsername(revolutRaw)
        : undefined,
      iban: ibanRaw ? normalizeIban(ibanRaw) : undefined,
      /** Empty when the Host cleared it. */
      recipientName: values.recipientName,
    }
  })

export type PaymentSettingsFormInput = z.input<typeof paymentSettingsFormSchema>

export function parsePaymentSettingsInput(input: PaymentSettingsFormInput) {
  return paymentSettingsFormSchema.safeParse(input)
}

export type PaymentSettingsField = 'revolutUsername' | 'iban' | 'recipientName'

export function formatPaymentSettingsErrors(
  error: z.ZodError,
): Partial<Record<PaymentSettingsField, string>> {
  const fieldErrors: Partial<Record<PaymentSettingsField, string>> = {}

  for (const issue of error.issues) {
    const field = issue.path[0]
    if (field === 'revolutUsername' && !fieldErrors.revolutUsername) {
      fieldErrors.revolutUsername = issue.message
    }
    if (field === 'iban' && !fieldErrors.iban) {
      fieldErrors.iban = issue.message
    }
    if (field === 'recipientName' && !fieldErrors.recipientName) {
      fieldErrors.recipientName = issue.message
    }
  }

  return fieldErrors
}

export const PAYMENT_SETTINGS_COPY = {
  revolut: 'Revolut име или линк',
  recipient: 'Получател (по желание)',
  recipientHint: 'Името на банковата сметка. Гостите го виждат до IBAN.',
} as const
