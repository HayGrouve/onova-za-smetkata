import { shownBillName } from '../../shared/default-bill-name.ts'
import { formatEur } from './format-currency.ts'

export function buildBillJoinPath(billId: string, shareToken?: string): string {
  const base = `/bills/${billId}/join`
  if (!shareToken) return base
  return `${base}?t=${encodeURIComponent(shareToken)}`
}

export function resolveAppOrigin(fallbackOrigin = ''): string {
  const fromEnv = import.meta.env.VITE_APP_ORIGIN?.trim()
  if (fromEnv) return fromEnv.replace(/\/$/, '')
  if (fallbackOrigin) return fallbackOrigin.replace(/\/$/, '')
  return ''
}

export function buildBillJoinUrl(
  billId: string,
  origin: string,
  shareToken?: string,
): string {
  const base = origin.replace(/\/$/, '')
  return `${base}${buildBillJoinPath(billId, shareToken)}`
}

/** What goes with the link: the bill, never the people or what they took. */
export function joinLinkMessage(bill: {
  restaurantName: string
  date: number
  totalCents: number
}): string {
  const sum = bill.totalCents > 0 ? `: ${formatEur(bill.totalCents)}` : ''
  return `${shownBillName(bill)}${sum}. Отвори линка и отбележи своето.`
}
