import { Link } from '@tanstack/react-router'
import type { FunctionReturnType } from 'convex/server'
import { ChevronRightIcon } from 'lucide-react'
import { formatEur } from '#/lib/format-currency.ts'
import { cn } from '#/lib/utils.ts'
import type { api } from '../../../convex/_generated/api'

type OpenBill = FunctionReturnType<
  typeof api.bills.homeOverview
>['openBills'][number]
type OpenBillAction = OpenBill['nextAction']

const shortDate = new Intl.DateTimeFormat('bg-BG', {
  day: '2-digit',
  month: 'short',
  timeZone: 'Europe/Sofia',
})

/** Quickest wins first: bills ready to close, then collecting, then drafts. */
const ORDER: Record<OpenBillAction, number> = {
  close: 0,
  collect: 1,
  finish: 2,
}

/** Money that waits for the Host lifts an unfinished bill to the collecting. */
function orderOf(bill: OpenBill): number {
  return bill.waitingCents
    ? Math.min(ORDER[bill.nextAction], ORDER.collect)
    : ORDER[bill.nextAction]
}

/** The bill's phase, in the words of its own timeline. */
function phaseOf(bill: OpenBill): string {
  if (bill.nextAction !== 'finish') return 'Плащане'
  // The lines are in (or someone already sent money): people are claiming.
  const atTheTable =
    (bill.guestCount > 0 && bill.firstIncompleteStep >= 3) ||
    (bill.waitingCents ?? 0) > 0
  return atTheTable ? 'Маса' : 'Бележка'
}

export interface OpenBillsListProps {
  bills: OpenBill[]
  truncated: boolean
}

/** What the bill waits for, after its phase. */
function stateOf(bill: OpenBill): string {
  if (bill.waitingCents) return `чакат ${formatEur(bill.waitingCents)}`
  switch (bill.nextAction) {
    case 'finish':
      return lowerFirst(bill.missing ?? 'Провери сметката')
    case 'collect':
      return `дължат ${formatEur(bill.outstandingCents)}`
    case 'close':
      return 'всички платиха'
  }
}

function lowerFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1)
}

/** „Отворени сметки“: each a row with its phase and what it waits for. */
export function OpenBillsList({ bills, truncated }: OpenBillsListProps) {
  if (bills.length === 0) return null
  const sorted = [...bills].sort((a, b) => orderOf(a) - orderOf(b))

  return (
    <section aria-labelledby="home-open-title" className="flex flex-col gap-2">
      <h2 id="home-open-title" className="text-[15px] font-bold">
        Отворени сметки
      </h2>
      <div className="paper-shadow">
        <ul className="paper paper-edge thermal px-3">
          {sorted.map((bill) => (
            <li
              key={bill.billId}
              className="list-none [&+&]:border-t-2 [&+&]:border-dashed [&+&]:border-rule"
            >
              <OpenBillRow bill={bill} />
            </li>
          ))}
        </ul>
      </div>
      {truncated ? (
        <p className="text-[11px] text-on-table-muted">
          Показани са последните 50 чернови. По-старите намери чрез търсене
          по-долу.
        </p>
      ) : null}
    </section>
  )
}

function OpenBillRow({ bill }: { bill: OpenBill }) {
  // Payments are confirmed from the dock, there on step 4 whatever is missing.
  const step =
    bill.nextAction === 'finish' && !bill.waitingCents
      ? bill.firstIncompleteStep
      : 4
  const name = bill.restaurantName.trim()

  return (
    <Link
      to="/bills/$billId"
      params={{ billId: bill.billId }}
      search={{ step }}
      className="-mx-2 flex min-h-16 items-center gap-3 px-2 py-2.5 text-ink! hover:bg-paper-2"
    >
      <span className="min-w-0 flex-1">
        <span
          className={cn(
            'block truncate font-medium',
            !name && 'text-ink-muted italic',
          )}
        >
          {name || 'Без име'}, {shortDate.format(new Date(bill.date))}
        </span>
        <span className="mt-0.5 block text-[11px] leading-snug text-ink-muted">
          {phaseOf(bill)} · {stateOf(bill)}
        </span>
      </span>
      <span className="shrink-0 font-display text-[14px] font-bold">
        {formatEur(bill.billTotalCents)}
      </span>
      <ChevronRightIcon
        className="size-4 shrink-0 text-ink-muted"
        strokeWidth={2}
        aria-hidden
      />
    </Link>
  )
}
