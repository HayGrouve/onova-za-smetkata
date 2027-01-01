import { shownBillName } from '../../shared/default-bill-name'

/**
 * Bills one search page may scan. A Host with more bills than this keeps
 * searching by loading the next page; the page just comes back short.
 */
export const HOME_BILL_SEARCH_MAX_ROWS_READ = 1000

export function normalizeHomeBillSearch(search: string | undefined): string {
  return (search ?? '').trim().toLowerCase()
}

export function billMatchesHomeSearch(
  bill: {
    restaurantName: string
    date: number
    listParticipantNames?: string[]
  },
  normalizedSearch: string,
): boolean {
  if (!normalizedSearch) return true
  // By the name Home shows: a nameless bill is „Сметка 31.12“ there.
  if (shownBillName(bill).toLowerCase().includes(normalizedSearch)) return true
  return (bill.listParticipantNames ?? []).some((name) =>
    name.toLowerCase().includes(normalizedSearch),
  )
}
