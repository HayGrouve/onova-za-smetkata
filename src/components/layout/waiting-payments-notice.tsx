import { Link, useRouterState } from '@tanstack/react-router'
import { useConvexAuth, useQuery } from 'convex/react'
import { ChevronRightIcon, Clock3Icon } from 'lucide-react'
import { useHostAuth } from '#/hooks/use-host-auth.ts'
import { api } from '../../../convex/_generated/api'
import {
  isGuestRouteContext,
  resolveAppHeaderRouteContext,
} from '../../../shared/app-header-route-context.ts'

export const WAITING_NOTICE_COPY = {
  /** What is read out goes on where the short line on screen stops. */
  who: (names: readonly string[]) =>
    names.length === 1 ? `${names[0]} чака` : `${names.length} души чакат`,
  whoRest: ' потвърждение.',
  moreBills: (count: number) => `и още ${count}`,
  moreBillsRest: (count: number) => (count === 1 ? ' сметка' : ' сметки'),
  open: '. Отвори сметката',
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
 * table: that phone is in someone else's hands.
 */
export function WaitingPaymentsNotice() {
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
  const C = WAITING_NOTICE_COPY
  return (
    // 32 px on screen, 44 to the thumb: the rest falls in the page's margin.
    <Link
      to="/bills/$billId"
      params={{ billId: first.billId }}
      search={{ step: 4 }}
      data-waiting-notice
      className="group -mb-3 block h-11 text-[12px] outline-none"
    >
      <span className="block h-8 bg-on-table text-table group-focus-visible:underline">
        <span className="mx-auto flex h-full max-w-[1180px] items-center gap-2 px-3 sm:px-6">
          <Clock3Icon className="size-4 shrink-0" strokeWidth={2} aria-hidden />
          <span className="max-w-[55%] shrink-0 truncate font-semibold">
            {C.who(first.names)}
            <span className="sr-only">{C.whoRest}</span>
          </span>{' '}
          <span aria-hidden>·</span>
          <span className="min-w-0 flex-1 truncate">
            {first.restaurantName.trim() || C.unnamed}
          </span>{' '}
          {rest.length > 0 ? (
            <span className="shrink-0">
              {C.moreBills(rest.length)}
              <span className="sr-only">{C.moreBillsRest(rest.length)}</span>
            </span>
          ) : null}
          <span className="sr-only">{C.open}</span>
          <ChevronRightIcon
            className="size-4 shrink-0"
            strokeWidth={2}
            aria-hidden
          />
        </span>
      </span>
    </Link>
  )
}
