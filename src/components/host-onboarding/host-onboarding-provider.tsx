import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react'
import type { ReactNode } from 'react'
import { useHostAuth } from '#/hooks/use-host-auth.ts'
import { useMutation, useQuery } from 'convex/react'
import { toast } from 'sonner'
import { useConfirmAction } from '#/components/confirm-action-provider.tsx'
import { usePaymentSettings } from '#/components/bills/payment-settings-provider.tsx'
import { BILL_STEP_LABELS } from '#/lib/bill-steps.ts'
import type { BillStep } from '#/lib/bill-steps.ts'
import type { EditorGuidancePanel } from '#/components/host-onboarding/sticky-guidance-bar.tsx'
import {
  MountOnFirstOpen,
  lazySheet,
  usePreloadWhenIdle,
} from '#/components/lazy-sheet.tsx'
import { Button } from '#/components/ui/button.tsx'
import { getStopGuidanceCopy } from '#/lib/destructive-action-copy.ts'
import { getConvexErrorMessage } from '#/lib/convex-error.ts'
import {
  clearHostOnboardingSession,
  deferWelcomeThisSession,
  dismissHandoffThisSession,
  dismissHintThisSession,
  isHandoffDismissedThisSession,
  isReplayActiveThisSession,
  isWelcomeDeferredThisSession,
  readContentRoute,
  readDismissedHintIds,
  saveContentRoute,
  clearAllDismissedHintsThisSession,
  startReplayThisSession,
  stopReplayThisSession,
} from '#/lib/host-onboarding-session.ts'
import { shareLink } from '#/lib/share-link.ts'
import type { ShareLinkResult } from '#/lib/share-link.ts'
import { computeGuidanceState } from '../../../shared/guidance-controller.ts'
import type { GuidanceState } from '../../../shared/guidance-controller.ts'
import { isEligibleForAutomaticOnboarding } from '../../../shared/host-onboarding.ts'
import type {
  GuidanceAnchor,
  GuidanceStep,
  HostOnboardingContentRoute,
} from '../../../shared/host-onboarding.ts'
import {
  HOST_ONBOARDING_HANDOFF,
  HOST_ONBOARDING_HOME,
  HOST_ONBOARDING_STEP_BAR,
} from '../../../shared/host-onboarding-messages.ts'
import { api } from '../../../convex/_generated/api'
import type { Id } from '../../../convex/_generated/dataModel'

const welcomeSheet = lazySheet(() =>
  import('#/components/host-onboarding/welcome-sheet.tsx').then(
    (m) => m.WelcomeSheet,
  ),
)
const paymentCheckpointSheet = lazySheet(() =>
  import('#/components/host-onboarding/payment-checkpoint-sheet.tsx').then(
    (m) => m.PaymentCheckpointSheet,
  ),
)
const WelcomeSheet = welcomeSheet.Sheet
const PaymentCheckpointSheet = paymentCheckpointSheet.Sheet

const SHEET_LOADERS = [welcomeSheet.preload, paymentCheckpointSheet.preload]

export type GuidanceSlot = (anchor: GuidanceAnchor) => ReactNode

export type StepBarSignal =
  | { kind: 'on' }
  | { kind: 'pointer'; step: BillStep; label: string; actionLabel: string }

export interface BillGuidanceInput {
  billId: Id<'bills'>
  step: BillStep
  restaurantName: string
  restaurantFromOcr: boolean
  hostParticipantName: string
  guestCount: number
  guestsMayAdd?: boolean
  items: { id: string; unitPriceCents: number; quantity: number }[]
  assignments: {
    itemId: string
    participantId: string
    unitIndex: number
  }[]
  receiptUploaded: boolean
  receiptScanning: boolean
  scanReviewOpen: boolean
}

interface HostOnboardingContextValue {
  showWelcome: boolean
  dismissWelcome: () => void
  resumeGuidedBillId: Id<'bills'> | undefined
  needsAnotherGuidedBill: boolean
  guidanceOnForBill: (billId: Id<'bills'>) => boolean
  /** Session replay or first-run guided bill — drives hint cards and step bar. */
  guidanceHintsEnabledForBill: (billId: Id<'bills'>) => boolean
  makeGuidanceSlot: (input: BillGuidanceInput) => GuidanceSlot
  resolveEditorGuidancePanel: (
    input: BillGuidanceInput,
  ) => EditorGuidancePanel | null
  getStepBarSignal: (input: BillGuidanceInput) => StepBarSignal | null
  interceptGuestShare: (
    billId: Id<'bills'>,
    joinUrl: string,
  ) => Promise<boolean>
  stopGuidance: () => Promise<void>
  startReplay: () => void
  chooseContentRoute: (
    billId: Id<'bills'>,
    route: HostOnboardingContentRoute,
  ) => void
  getContentRoute: (
    billId: Id<'bills'>,
  ) => HostOnboardingContentRoute | undefined
  refreshBillSession: () => void
  /** Bumps when session-local onboarding flags change (dismissed hints, routes). */
  billSessionVersion: number
  /** From Convex — when the guided bill was shared during first-run onboarding. */
  onboardingSharedAt: number | undefined
  /** DEV only — reset state and open the welcome sheet for manual first-run testing. */
  triggerFirstRunForDevTesting: () => Promise<void>
}

const HostOnboardingContext = createContext<HostOnboardingContextValue | null>(
  null,
)

export function HostOnboardingProvider({ children }: { children: ReactNode }) {
  const { isSignedIn } = useHostAuth()
  usePreloadWhenIdle(Boolean(isSignedIn), SHEET_LOADERS)
  const onboarding = useQuery(
    api.hostOnboarding.getForViewer,
    isSignedIn ? {} : 'skip',
  )
  const createFirstBill = useMutation(api.hostOnboarding.createFirstBill)
  const startGuidedBillWithExistingBills = useMutation(
    api.hostOnboarding.startGuidedBillWithExistingBills,
  )
  const skipOnboarding = useMutation(api.hostOnboarding.skip)
  const dismissCheckpoint = useMutation(
    api.hostOnboarding.dismissPaymentCheckpoint,
  )
  const recordShared = useMutation(api.hostOnboarding.recordShared)
  const resetForDevTesting = useMutation(api.hostOnboarding.resetForDevTesting)
  const { confirm } = useConfirmAction()
  const { status: paymentStatus } = usePaymentSettings()

  const [welcomeForcedOpen, setWelcomeForcedOpen] = useState(false)
  const [welcomeDeferred, setWelcomeDeferred] = useState(() =>
    isWelcomeDeferredThisSession(),
  )
  const [checkpointOpen, setCheckpointOpen] = useState(false)
  const [pendingShare, setPendingShare] = useState<{
    billId: Id<'bills'>
    joinUrl: string
  } | null>(null)
  const [billSessionVersion, setBillSessionVersion] = useState(0)
  const [replayActive, setReplayActive] = useState(isReplayActiveThisSession)

  const refreshBillSession = useCallback(() => {
    setBillSessionVersion((value) => value + 1)
  }, [])

  const eligibleForWelcome = useMemo(() => {
    if (!onboarding) return false
    return (
      isEligibleForAutomaticOnboarding({
        lifecycle: onboarding.lifecycle,
        billCount: onboarding.billCount,
      }) && !welcomeDeferred
    )
  }, [onboarding, welcomeDeferred])

  const showWelcome =
    welcomeForcedOpen ||
    (eligibleForWelcome && onboarding?.lifecycle === 'notStarted')

  const guidanceOnForBill = useCallback(
    (billId: Id<'bills'>) => {
      if (!onboarding) return false
      if (onboarding.lifecycle !== 'active') return false
      if (onboarding.guidedBillId === undefined) return false
      return onboarding.guidedBillId === billId
    },
    [onboarding],
  )

  const guidanceHintsEnabledForBill = useCallback(
    (billId: Id<'bills'>) => replayActive || guidanceOnForBill(billId),
    [replayActive, guidanceOnForBill],
  )

  const buildGuidance = useCallback(
    (input: BillGuidanceInput): GuidanceState => {
      void billSessionVersion
      const dismissedHintIds = readDismissedHintIds(input.billId)
      return computeGuidanceState({
        bill: {
          restaurantName: input.restaurantName,
          restaurantFromOcr: input.restaurantFromOcr,
          hostParticipantName: input.hostParticipantName,
          guestCount: input.guestCount,
          guestsMayAdd: input.guestsMayAdd,
          items: input.items,
          assignments: input.assignments,
          contentRoute: readContentRoute(input.billId),
          receiptUploaded: input.receiptUploaded,
          receiptScanning: input.receiptScanning,
          scanReviewOpen: input.scanReviewOpen,
          sharedAt: onboarding?.sharedAt,
        },
        dismissedHintIds,
        editorStep: input.step,
        stepLabels: BILL_STEP_LABELS,
      })
    },
    [billSessionVersion, onboarding?.sharedAt],
  )

  const performShare = useCallback(
    async (billId: Id<'bills'>, joinUrl: string): Promise<boolean> => {
      const result: ShareLinkResult = await shareLink({
        url: joinUrl,
        title: 'Онова за сметката',
      })
      if (result === 'shared' || result === 'copied') {
        toast.success(
          result === 'shared' ? 'Линкът е споделен' : 'Линкът е копиран',
        )
        if (guidanceOnForBill(billId)) {
          await recordShared({ billId })
        }
        return true
      }
      if (result === 'failed') {
        toast.error('Неуспешно споделяне')
      }
      return false
    },
    [guidanceOnForBill, recordShared],
  )

  const interceptGuestShare = useCallback(
    async (billId: Id<'bills'>, joinUrl: string) => {
      if (!guidanceOnForBill(billId)) {
        return performShare(billId, joinUrl)
      }
      if (paymentStatus === 'loading') {
        return false
      }
      if (
        paymentStatus === 'configured' ||
        onboarding?.paymentCheckpointDismissed
      ) {
        return performShare(billId, joinUrl)
      }

      setPendingShare({ billId, joinUrl })
      setCheckpointOpen(true)
      return false
    },
    [
      guidanceOnForBill,
      onboarding?.paymentCheckpointDismissed,
      paymentStatus,
      performShare,
    ],
  )

  const dismissWelcome = useCallback(() => {
    deferWelcomeThisSession()
    setWelcomeDeferred(true)
    setWelcomeForcedOpen(false)
  }, [])

  const stopGuidance = useCallback(async () => {
    if (replayActive) {
      stopReplayThisSession()
      setReplayActive(false)
      refreshBillSession()
      return
    }
    const confirmed = await confirm(getStopGuidanceCopy())
    if (!confirmed) return
    await skipOnboarding({})
    setReplayActive(false)
    refreshBillSession()
  }, [confirm, refreshBillSession, replayActive, skipOnboarding])

  const startReplay = useCallback(() => {
    clearAllDismissedHintsThisSession()
    startReplayThisSession()
    setReplayActive(true)
    toast.message(HOST_ONBOARDING_HOME.replayToast)
    refreshBillSession()
  }, [refreshBillSession])

  const chooseContentRoute = useCallback(
    (billId: Id<'bills'>, route: HostOnboardingContentRoute) => {
      saveContentRoute(billId, route)
      refreshBillSession()
    },
    [refreshBillSession],
  )

  const triggerFirstRunForDevTesting = useCallback(async () => {
    clearHostOnboardingSession()
    setWelcomeDeferred(false)
    setReplayActive(false)
    try {
      await resetForDevTesting({})
    } catch (error) {
      toast.error(getConvexErrorMessage(error))
      return
    }
    setWelcomeForcedOpen(true)
    refreshBillSession()
    if (onboarding && onboarding.billCount > 0) {
      toast.message(
        'Напътствията са нулирани. Можеш да започнеш сметка с напътствия, без да изтриваш съществуващите.',
      )
    } else {
      toast.message('Напътствията са готови за тест.')
    }
  }, [onboarding, refreshBillSession, resetForDevTesting])

  useEffect(() => {
    if (!import.meta.env.DEV) return
    const windowWithE2e = window as Window & {
      __e2eResetHostOnboarding?: () => Promise<void>
    }
    windowWithE2e.__e2eResetHostOnboarding = triggerFirstRunForDevTesting
    return () => {
      delete windowWithE2e.__e2eResetHostOnboarding
    }
  }, [triggerFirstRunForDevTesting])

  const value = useMemo<HostOnboardingContextValue>(
    () => ({
      showWelcome,
      dismissWelcome,
      resumeGuidedBillId:
        onboarding?.lifecycle === 'active'
          ? onboarding.guidedBillId
          : undefined,
      needsAnotherGuidedBill:
        onboarding?.lifecycle === 'active' &&
        onboarding.guidedBillId === undefined,
      guidanceOnForBill,
      guidanceHintsEnabledForBill,
      makeGuidanceSlot: (input) => (anchor) => {
        if (
          onboarding?.lifecycle === 'completed' &&
          onboarding.guidedBillId === input.billId &&
          !isHandoffDismissedThisSession(input.billId)
        ) {
          if (anchor !== 'share' || input.step !== 4) return null
          return (
            <HandoffCard
              onDismiss={() => {
                dismissHandoffThisSession(input.billId)
                refreshBillSession()
              }}
            />
          )
        }

        if (!guidanceHintsEnabledForBill(input.billId)) return null

        const guidance = buildGuidance(input)
        const stepGuidance = guidance.editorStepGuidance
        if (!stepGuidance || stepGuidance.anchor !== anchor) return null
        return (
          <GuidanceCardView
            step={stepGuidance}
            onDismissHint={() => {
              dismissHintThisSession(input.billId, stepGuidance.id)
              refreshBillSession()
            }}
            onStopGuidance={() => void stopGuidance()}
          />
        )
      },
      resolveEditorGuidancePanel: (input) => {
        if (
          onboarding?.lifecycle === 'completed' &&
          onboarding.guidedBillId === input.billId &&
          !isHandoffDismissedThisSession(input.billId) &&
          input.step === 4
        ) {
          return {
            kind: 'handoff',
            hintId: 'handoff',
            onDismiss: () => {
              dismissHandoffThisSession(input.billId)
              refreshBillSession()
            },
          }
        }

        if (!guidanceHintsEnabledForBill(input.billId)) return null

        const guidance = buildGuidance(input)
        const stepGuidance = guidance.editorStepGuidance
        if (!stepGuidance) return null

        return {
          kind: 'hint',
          hintId: stepGuidance.id,
          step: stepGuidance,
          onDismissHint: () => {
            dismissHintThisSession(input.billId, stepGuidance.id)
            refreshBillSession()
          },
          onStopGuidance: () => void stopGuidance(),
        }
      },
      getStepBarSignal: (input) => {
        if (!guidanceHintsEnabledForBill(input.billId)) return null
        const signal = buildGuidance(input).stepBarLabel
        if (!signal) return null
        if (signal.kind === 'on') return { kind: 'on' }
        return {
          kind: 'pointer',
          step: signal.step,
          label: signal.label,
          actionLabel: HOST_ONBOARDING_STEP_BAR.goToStep(signal.step),
        }
      },
      interceptGuestShare,
      stopGuidance,
      startReplay,
      chooseContentRoute,
      getContentRoute: (billId) => readContentRoute(billId),
      refreshBillSession,
      billSessionVersion,
      onboardingSharedAt: onboarding?.sharedAt,
      triggerFirstRunForDevTesting,
    }),
    [
      showWelcome,
      dismissWelcome,
      onboarding,
      guidanceOnForBill,
      guidanceHintsEnabledForBill,
      replayActive,
      buildGuidance,
      interceptGuestShare,
      stopGuidance,
      startReplay,
      chooseContentRoute,
      refreshBillSession,
      billSessionVersion,
      triggerFirstRunForDevTesting,
    ],
  )

  async function handleCreateFirstBill() {
    const billId = await createFirstBill({})
    deferWelcomeThisSession()
    setWelcomeDeferred(true)
    setWelcomeForcedOpen(false)
    return billId
  }

  async function handleStartGuidedWithExistingBills() {
    const billId = await startGuidedBillWithExistingBills({})
    setWelcomeForcedOpen(false)
    deferWelcomeThisSession()
    return billId
  }

  async function handleShareWithoutPayment() {
    if (!pendingShare) return
    const { billId, joinUrl } = pendingShare
    setPendingShare(null)
    await dismissCheckpoint({})
    setCheckpointOpen(false)
    await performShare(billId, joinUrl)
  }

  async function handlePaymentSavedAndShare() {
    if (!pendingShare) return
    const { billId, joinUrl } = pendingShare
    setPendingShare(null)
    setCheckpointOpen(false)
    await performShare(billId, joinUrl)
  }

  return (
    <HostOnboardingContext.Provider value={value}>
      {children}
      <MountOnFirstOpen open={showWelcome}>
        <WelcomeSheet
          open={showWelcome}
          onOpenChange={(open) => {
            if (!open) {
              dismissWelcome()
              setWelcomeForcedOpen(false)
            }
          }}
          onDismiss={dismissWelcome}
          billCount={onboarding?.billCount ?? 0}
          onCreateFirstBill={handleCreateFirstBill}
          onStartGuidedWithExistingBills={handleStartGuidedWithExistingBills}
        />
      </MountOnFirstOpen>
      <MountOnFirstOpen
        open={checkpointOpen}
        onClose={() => {
          setCheckpointOpen(false)
          setPendingShare(null)
        }}
      >
        <PaymentCheckpointSheet
          open={checkpointOpen}
          onOpenChange={(open) => {
            setCheckpointOpen(open)
            if (!open) setPendingShare(null)
          }}
          onShareWithoutPayment={() => void handleShareWithoutPayment()}
          onSavedAndShare={() => void handlePaymentSavedAndShare()}
        />
      </MountOnFirstOpen>
    </HostOnboardingContext.Provider>
  )
}

export function useHostOnboarding(): HostOnboardingContextValue {
  const context = useContext(HostOnboardingContext)
  if (!context) {
    throw new Error(
      'useHostOnboarding must be used within HostOnboardingProvider',
    )
  }
  return context
}

function GuidanceCardView({
  step,
  onDismissHint,
  onStopGuidance,
}: {
  step: GuidanceStep
  onDismissHint: () => void
  onStopGuidance: () => void
}) {
  return (
    <div className="flex flex-col gap-3 rounded-xl border border-l-4 border-primary/40 border-l-primary bg-primary/5 p-4">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <p className="font-medium">{step.title}</p>
          {step.body ? (
            <p className="mt-1 text-sm text-muted-foreground">{step.body}</p>
          ) : null}
        </div>
        <button
          type="button"
          className="shrink-0 rounded-md px-2 py-1 text-muted-foreground hover:bg-muted"
          aria-label={HOST_ONBOARDING_STEP_BAR.dismissHint}
          onClick={onDismissHint}
        >
          ×
        </button>
      </div>
      <div className="flex justify-end">
        <Button
          type="button"
          variant="outline"
          size="xs"
          className="text-muted-foreground"
          onClick={onStopGuidance}
        >
          {HOST_ONBOARDING_HOME.stopGuidance}
        </Button>
      </div>
    </div>
  )
}

function HandoffCard({ onDismiss }: { onDismiss: () => void }) {
  return (
    <div className="flex items-start gap-3 rounded-xl border border-l-4 border-success/40 border-l-success bg-success/5 p-4">
      <div className="min-w-0 flex-1">
        <p className="font-medium">{HOST_ONBOARDING_HANDOFF.title}</p>
        <p className="mt-1 text-sm text-muted-foreground">
          {HOST_ONBOARDING_HANDOFF.body}
        </p>
      </div>
      <button
        type="button"
        className="shrink-0 rounded-md px-2 py-1 text-muted-foreground hover:bg-muted"
        aria-label={HOST_ONBOARDING_STEP_BAR.dismissHint}
        onClick={onDismiss}
      >
        ×
      </button>
    </div>
  )
}
