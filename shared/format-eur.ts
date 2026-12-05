const eurFormatter = new Intl.NumberFormat('bg-BG', {
  style: 'currency',
  currency: 'EUR',
})

/** „12,90 €“ (with a no-break space), as everywhere in the app. */
export function formatEur(cents: number): string {
  return eurFormatter.format(cents / 100)
}
