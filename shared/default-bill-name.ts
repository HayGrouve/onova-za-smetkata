/** Day and month as the receipts print them, where the bills are. */
const dayAndMonth = new Intl.DateTimeFormat('bg-BG', {
  day: '2-digit',
  month: '2-digit',
  timeZone: 'Europe/Sofia',
})

/** „Сметка 31.12“: what a bill is called when nobody typed a name. */
export function defaultBillName(dateMs: number): string {
  const parts = dayAndMonth.formatToParts(new Date(dateMs))
  const part = (type: 'day' | 'month') =>
    parts.find((p) => p.type === type)?.value ?? ''
  return `Сметка ${part('day')}.${part('month')}`
}

/**
 * The name everyone but the Host's own field reads (Guests, messages): while
 * it is empty, on a bill not at the table yet or being retyped, the default.
 */
export function shownBillName(bill: {
  restaurantName: string
  date: number
}): string {
  return bill.restaurantName.trim() || defaultBillName(bill.date)
}

/**
 * For wording only („сметката в …“ reads wrong around it). Whether the name on
 * a bill was typed is `bills.restaurantNameIsDefault`.
 */
export function readsAsDefaultBillName(name: string): boolean {
  return /^Сметка \d{2}\.\d{2}$/.test(name.trim())
}
