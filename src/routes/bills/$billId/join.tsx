import { createFileRoute } from '@tanstack/react-router'
import { withReducedMotion } from '#/components/motion-root.tsx'
import { GuestJoinView } from '#/components/guest/guest-join-view.tsx'
import { InvalidLinkMessage } from '#/components/guest/invalid-link-message.tsx'
import { QueryErrorBoundary } from '#/components/ui/query-error-boundary.tsx'
import { looksLikeConvexId } from '#/lib/convex-id.ts'
import { GUEST_FLOW_MESSAGES } from '../../../../shared/guest-flow-messages.ts'
import { buildJoinShareHead } from '#/lib/site-meta.ts'
import type { Id } from '../../../../convex/_generated/dataModel'

export const Route = createFileRoute('/bills/$billId/join')({
  head: ({ params }) => buildJoinShareHead(params.billId),
  validateSearch: (search: Record<string, unknown>) => ({
    t: typeof search.t === 'string' ? search.t : '',
  }),
  component: withReducedMotion(BillJoinPage),
})

function BillJoinPage() {
  const { billId: billIdParam } = Route.useParams()
  const { t: shareToken } = Route.useSearch()
  const billId = billIdParam as Id<'bills'>

  if (!shareToken) {
    return <InvalidLinkMessage message={GUEST_FLOW_MESSAGES.invalidJoinLink} />
  }
  // A mangled link: answer here rather than send it to every query.
  if (!looksLikeConvexId(billIdParam)) return <InvalidLinkMessage />

  return (
    <QueryErrorBoundary resetKey={`${billId}:${shareToken}`}>
      <GuestJoinView billId={billId} shareToken={shareToken} />
    </QueryErrorBoundary>
  )
}
