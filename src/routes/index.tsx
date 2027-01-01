import { Component, useState } from 'react'
import type { ErrorInfo, ReactNode } from 'react'
import { LandingPage } from '#/components/landing/landing-page.tsx'
import { ReceiptLoading } from '#/components/receipt/receipt-states.tsx'
import { useHomeView } from '#/hooks/use-home-view.ts'
import { useFinishMoveToPhone } from '#/hooks/use-move-to-phone.ts'
import { BILL_NOT_MADE } from '#/hooks/use-start-bill.ts'
import { getConvexErrorData } from '#/lib/convex-error.ts'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useMutation, useQuery } from 'convex/react'
import { toast } from 'sonner'
import { Loader2Icon } from 'lucide-react'
import {
  PaymentSettingsOpenButton,
  usePaymentSettingsStatus,
} from '#/components/bills/payment-settings-open-button.tsx'
import { usePaymentSettingsSheet } from '#/components/bills/payment-settings-provider.tsx'
import { BillHistory } from '#/components/home/bill-history.tsx'
import { DebtorsList } from '#/components/home/debtors-list.tsx'
import { OpenBillsList } from '#/components/home/open-bills-list.tsx'
import { StartBill } from '#/components/home/start-bill.tsx'
import { QuickBillResume } from '#/components/quick-bill/quick-bill-resume.tsx'
import { Button } from '#/components/ui/button.tsx'
import { QueryErrorPanel } from '#/components/ui/query-error-panel.tsx'
import { Skeleton } from '#/components/ui/skeleton.tsx'
import { useSubscriptionPaywall } from '#/components/subscription/subscription-provider.tsx'
import { PwaInstallBanner } from '#/components/pwa-install-banner.tsx'
import { ICON } from '#/lib/app-icons.ts'
import { buildHomeHead, buildHomeStructuredData } from '#/lib/site-meta.ts'
import { cn } from '#/lib/utils.ts'
import { useHostOnboarding } from '#/components/host-onboarding/host-onboarding-provider.tsx'
import { HOST_ONBOARDING_HOME } from '../../shared/host-onboarding-messages.ts'
import { api } from '../../convex/_generated/api'

export const Route = createFileRoute('/')({
  head: () => ({
    ...buildHomeHead(),
    scripts: [
      { type: 'application/ld+json', children: buildHomeStructuredData() },
    ],
  }),
  validateSearch: (search: Record<string, unknown>): { q?: string } => ({
    q:
      typeof search.q === 'string' && search.q.trim()
        ? search.q.trim()
        : undefined,
  }),
  component: HomeGate,
})

class HomeSectionErrorBoundary extends Component<
  {
    resetKey: number
    onRetry: () => void
    children: ReactNode
  },
  { hasError: boolean }
> {
  state = { hasError: false }

  static getDerivedStateFromError(): { hasError: boolean } {
    return { hasError: true }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Home failed to load', error, info)
    toast.error('Неуспешно зареждане на сметките')
  }

  componentDidUpdate(prevProps: { resetKey: number }) {
    if (prevProps.resetKey !== this.props.resetKey && this.state.hasError) {
      this.setState({ hasError: false })
    }
  }

  render() {
    if (this.state.hasError) {
      return (
        <QueryErrorPanel
          message="Неуспешно зареждане."
          onRetry={this.props.onRetry}
        />
      )
    }
    return this.props.children
  }
}

/**
 * `/` is the signed-out front door and the signed-in Host's Home. Clerk's
 * session is read on the server (`clerkMiddleware`) and handed to the browser
 * as initial state, so `isLoaded` is already true during SSR: a signed-out
 * request is answered with the landing page's HTML, and a signed-in Host
 * never sees it. Only a browser Clerk has not loaded yet shows the skeleton.
 */
function HomeGate() {
  const view = useHomeView()

  if (view === 'loading') return <ReceiptLoading />
  if (view === 'landing') return <LandingPage />
  return <Home />
}

function Home() {
  const [resetKey, setResetKey] = useState(0)
  useFinishMoveToPhone()

  return (
    <div className="mx-auto w-full max-w-[1180px] px-4 pt-5 pb-24 sm:px-6 lg:pt-10">
      <HomeSectionErrorBoundary
        resetKey={resetKey}
        onRetry={() => setResetKey((n) => n + 1)}
      >
        <CollectionOverview
          key={resetKey}
          start={
            <div className="flex flex-col gap-4">
              <StartBill />
              <QuickBillResume />
              <HomeNudges />
            </div>
          }
        />
      </HomeSectionErrorBoundary>
    </div>
  )
}

/** What may wait for the Host besides a new bill; nothing on most days. */
function HomeNudges() {
  const navigate = useNavigate()
  const { handleMutationError } = useSubscriptionPaywall()
  const [isCreating, setIsCreating] = useState(false)
  const paymentSettingsStatus = usePaymentSettingsStatus()
  const { openPaymentSettings } = usePaymentSettingsSheet()
  const { resumeGuidedBillId, needsAnotherGuidedBill, stopGuidance } =
    useHostOnboarding()
  const startAnotherGuidedBill = useMutation(
    api.hostOnboarding.startAnotherGuidedBill,
  )
  const onboarding = useQuery(api.hostOnboarding.getForViewer, {})

  async function handleResumeGuidedBill() {
    if (!resumeGuidedBillId) return
    await navigate({
      to: '/bills/$billId',
      params: { billId: resumeGuidedBillId },
      search: { step: 1 },
    })
  }

  async function handleStartAnotherGuidedBill() {
    setIsCreating(true)
    try {
      const billId = await startAnotherGuidedBill({})
      await navigate({
        to: '/bills/$billId',
        params: { billId },
        search: { step: 1 },
      })
    } catch (error) {
      // A guided bill counts against the monthly quota like any other.
      if (!handleMutationError(error)) {
        toast.error(getConvexErrorData(error) ?? BILL_NOT_MADE)
      }
    } finally {
      setIsCreating(false)
    }
  }

  return (
    <div className="flex flex-col gap-2 empty:hidden">
      {onboarding?.lifecycle === 'active' &&
      resumeGuidedBillId !== undefined ? (
        <Button variant="outline" onClick={() => void handleResumeGuidedBill()}>
          {HOST_ONBOARDING_HOME.resumeGuidedBill}
        </Button>
      ) : null}

      {needsAnotherGuidedBill ? (
        <Button
          variant="outline"
          disabled={isCreating}
          onClick={() => void handleStartAnotherGuidedBill()}
        >
          {isCreating ? (
            <Loader2Icon
              className={cn(
                ICON.button,
                'animate-spin motion-reduce:animate-none',
              )}
              aria-hidden
            />
          ) : null}
          {HOST_ONBOARDING_HOME.startNewGuidedBill}
        </Button>
      ) : null}

      {onboarding?.lifecycle === 'active' ? (
        <Button variant="ghost" onClick={() => void stopGuidance()}>
          {HOST_ONBOARDING_HOME.stopGuidance}
        </Button>
      ) : null}

      {paymentSettingsStatus === 'unconfigured' ? (
        <PaymentSettingsOpenButton onClick={openPaymentSettings} />
      ) : null}
      <PwaInstallBanner />
    </div>
  )
}

/**
 * The start first, then what is still out there: the open bills, who owes,
 * and the closed ones. Two columns on a wide screen, the start and the money
 * on the left.
 */
function CollectionOverview({ start }: { start: ReactNode }) {
  const overview = useQuery(api.bills.homeOverview, {})

  return (
    <div className="flex flex-col gap-8 lg:grid lg:grid-cols-[minmax(0,400px)_minmax(0,1fr)] lg:grid-rows-[auto_auto_1fr] lg:gap-x-16 lg:gap-y-10">
      <div className="lg:col-start-1 lg:row-start-1">{start}</div>
      <div className="empty:hidden lg:col-start-2 lg:row-span-2 lg:row-start-1">
        {overview === undefined ? (
          <div className="space-y-3" aria-busy>
            <Skeleton className="h-4 w-40" />
            <Skeleton className="h-32 w-full" />
          </div>
        ) : overview.openBills.length === 0 ? (
          <section aria-label="Онова за сметката">
            <p className="font-display text-[26px] leading-tight font-bold sm:text-[32px]">
              Безплатен обяд няма!
            </p>
            <p className="mt-2 max-w-[36ch] text-[12px] leading-relaxed text-on-table-muted">
              Снимаш бележката, масата сканира QR кода, всеки отбелязва своето и
              плаща.
            </p>
          </section>
        ) : (
          <OpenBillsList
            bills={overview.openBills}
            truncated={overview.truncated}
          />
        )}
      </div>
      <div className="empty:hidden lg:col-start-1 lg:row-span-2 lg:row-start-2">
        {overview ? (
          <DebtorsList
            debtors={overview.debtors}
            owedCents={overview.owedCents}
          />
        ) : null}
      </div>
      <div className="lg:col-start-2 lg:row-start-3">
        <BillHistory />
      </div>
    </div>
  )
}
