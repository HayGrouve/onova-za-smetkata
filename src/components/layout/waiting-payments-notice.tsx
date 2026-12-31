import { CatchBoundary, Link, useRouterState } from '@tanstack/react-router'
import { useConvexAuth, useQuery } from 'convex/react'
import { ChevronRightIcon, Clock3Icon } from 'lucide-react'
import { useHostAuth } from '#/hooks/use-host-auth.ts'
import { api } from '../../../convex/_generated/api'
import {
  isGuestRouteContext,
  resolveAppHeaderRouteContext,
} from '../../../shared/app-header-route-context.ts'

const COPY = {
  people: (count: number) => `${count} души`,
  waits: (count: number) =>
    count === 1 ? 'чака потвърждение' : 'чакат потвърждение',
  moreBills: (count: number) =>
    count === 1 ? 'и още 1 сметка' : `и още ${count} сметки`,
  open: 'Отвори сметката',
  unnamed: 'Без име',
} as const

/** The bill id in `/bills/<id>…`; the shell sits above the bill's route. */
function billIdOf(pathname: string): string | undefined {
  return /^\/bills\/([^/]+)/.exec(pathname)?.[1]
}

/**
 * On every Host screen but the bill's own (its dock has the payment): money on
 * another bill waits for „Потвърди“. A strip under the header, one tap from
 * the bill. Never on a Guest page, and not while a quick bill goes around the
 * table: that phone is in someone else's hands. It sits in the app shell, above
 * every route's error screen, so when its query fails (a server without it) it
 * shows nothing and tries again on the next screen.
 */
export function WaitingPaymentsNotice() {
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  return (
    <CatchBoundary getResetKey={() => pathname} errorComponent={() => null}>
      <LiveNotice />
    </CatchBoundary>
  )
}

function LiveNotice() {
  const { isSignedIn } = useHostAuth()
  const { isAuthenticated } = useConvexAuth()
  const { pathname, searchStr } = useRouterState({ select: (s) => s.location })
  const billId = billIdOf(pathname)
  const view = new URLSearchParams(searchStr).get('view')
  const passedAround =
    pathname === '/quick-bill' && (view === 'seats' || view === 'turn')
  const shows =
    isSignedIn === true &&
    isAuthenticated &&
    !passedAround &&
    !isGuestRouteContext(
      resolveAppHeaderRouteContext(pathname, searchStr, billId),
    )
  const waiting = useQuery(api.waitingPayments.listForHost, shows ? {} : 'skip')

  if (!shows) return null
  const bills = (waiting ?? []).filter((bill) => bill.billId !== billId)
  // The live region is there before the news, or nothing is read out.
  return (
    <div role="status">
      {bills.length > 0 ? <Notice bills={bills} /> : null}
    </div>
  )
}

function Notice({
  bills,
}: {
  bills: Array<{ billId: string; restaurantName: string; names: string[] }>
}) {
  const [first, ...rest] = bills
  const count = first.names.length
  const who = count === 1 ? first.names[0] : COPY.people(count)
  const waits = COPY.waits(count)
  const where = first.restaurantName.trim() || COPY.unnamed
  const more = rest.length > 0 ? COPY.moreBills(rest.length) : null
  return (
    <Link
      to="/bills/$billId"
      params={{ billId: first.billId }}
      search={{ step: 4 }}
      className="group block outline-none"
    >
      {/* Read out as sentences; on screen the names give way, nothing else. */}
      <span className="sr-only">
        {`${who} ${waits}. ${more ? `${where} ${more}` : where}. ${COPY.open}`}
      </span>
      <span
        aria-hidden
        className="block bg-on-table text-[12px] leading-snug text-table group-focus-visible:underline"
      >
        <span className="mx-auto flex h-11 max-w-[1180px] items-center gap-2 px-3 sm:px-6">
          <Clock3Icon className="size-4 shrink-0" strokeWidth={2} />
          <span className="min-w-0 flex-1">
            <span className="flex gap-[1ch] font-semibold">
              <span className="truncate">{who}</span>
              <span className="shrink-0">{waits}</span>
            </span>
            <span className="flex gap-[1ch]">
              <span className="truncate">{where}</span>
              {more ? <span className="shrink-0">{more}</span> : null}
            </span>
          </span>
          <ChevronRightIcon className="size-4 shrink-0" strokeWidth={2} />
        </span>
      </span>
    </Link>
  )
}
