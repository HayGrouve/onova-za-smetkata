import { Link } from '@tanstack/react-router'
import type { FunctionReturnType } from 'convex/server'
import { ArrowRightIcon } from 'lucide-react'
import { formatEur } from '#/lib/format-currency.ts'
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
  if (bill.nextAction !== 'finish') return 'Разплащане'
  // The lines are in (or someone already sent money): people are claiming.
  const atTheTable =
    (bill.guestCount > 0 && bill.firstIncompleteStep >= 3) ||
    (bill.waitingCents ?? 0) > 0
  return atTheTable ? 'На масата' : 'Сглобяване'
}

export interface OpenBillsListProps {
  bills: OpenBill[]
  truncated: boolean
}

/** „На масата“: the live receipts, each a stub with its next step. */
export function OpenBillsList({ bills, truncated }: OpenBillsListProps) {
  if (bills.length === 0) return null
  const sorted = [...bills].sort((a, b) => orderOf(a) - orderOf(b))

  return (
    <section aria-labelledby="home-open-title" className="flex flex-col gap-4">
      <h2 id="home-open-title" className="text-[15px] font-bold">
        На масата
      </h2>
      <ul className="grid grid-cols-1 gap-5 sm:grid-cols-2">
        {sorted.map((bill, index) => (
          <li key={bill.billId} className="list-none">
            <OpenBillStub bill={bill} tilt={index % 2 === 0 ? -0.7 : 0.6} />
          </li>
        ))}
      </ul>
      {truncated ? (
        <p className="text-[11px] text-on-table-muted">
          Показани са последните 50 чернови. По-старите намери чрез търсене
          по-долу.
        </p>
      ) : null}
    </section>
  )
}

function OpenBillStub({ bill, tilt }: { bill: OpenBill; tilt: number }) {
  const waitingCents = bill.waitingCents ?? 0
  // Payments are confirmed from the dock, there on step 4 whatever is missing.
  const step =
    bill.nextAction === 'finish' && waitingCents === 0
      ? bill.firstIncompleteStep
      : 4
  const name = bill.restaurantName.trim()

  return (
    <Link
      to="/bills/$billId"
      params={{ billId: bill.billId }}
      search={{ step }}
      className="block text-ink transition-transform hover:-translate-y-0.5 active:scale-[0.99] motion-reduce:transition-none motion-reduce:hover:translate-y-0 motion-reduce:active:scale-100"
      style={{ rotate: `${tilt}deg` }}
    >
      <div className="paper-lift">
        <div className="paper stub thermal px-4 py-4">
          <div className="flex items-baseline justify-between gap-2 text-[11px] text-ink-muted">
            <span>{shortDate.format(new Date(bill.date))}</span>
            <span className="tabular-nums">
              {formatEur(bill.billTotalCents)}
            </span>
          </div>
          <p
            className={
              name
                ? 'mt-1 truncate font-display text-[15px] font-bold uppercase'
                : 'mt-1 truncate font-display text-[15px] font-bold text-ink-muted uppercase italic'
            }
          >
            {name || 'Без име'}
          </p>
          <div className="mt-2 flex items-center gap-2">
            <span className="rounded-full bg-ink px-2.5 py-1 font-display text-[10px] font-bold text-paper">
              {phaseOf(bill)}
            </span>
          </div>
          <div className="mt-3 flex items-end justify-between gap-3">
            <p className="min-w-0 text-[11px] leading-snug text-ink-muted">
              {bill.nextAction === 'finish'
                ? (bill.missing ?? 'Провери сметката')
                : bill.owingGuestCount > 0
                  ? `${bill.paidGuestCount} от ${bill.owingGuestCount} платили`
                  : 'Никой не дължи'}
            </p>
            {waitingCents > 0 ? (
              <span className="stamp stamp-wait shrink-0 text-[10px] tabular-nums">
                Чакат {formatEur(waitingCents)}
              </span>
            ) : bill.nextAction === 'collect' ? (
              <span className="stamp stamp-wait shrink-0 text-[10px] tabular-nums">
                Дължат {formatEur(bill.outstandingCents)}
              </span>
            ) : bill.nextAction === 'close' ? (
              <span className="stamp shrink-0 text-[11px]">Всички платиха</span>
            ) : (
              <span className="stamp stamp-wait shrink-0 text-[10px]">
                Чернова
              </span>
            )}
          </div>
          <p className="mt-3 flex items-center justify-end gap-1 text-[12px] font-semibold">
            {waitingCents > 0
              ? 'Потвърди'
              : bill.nextAction === 'close'
                ? 'Приключи'
                : bill.nextAction === 'collect'
                  ? 'Плащания'
                  : 'Продължи'}
            <ArrowRightIcon className="size-4" strokeWidth={1.75} aria-hidden />
          </p>
        </div>
      </div>
    </Link>
  )
}
