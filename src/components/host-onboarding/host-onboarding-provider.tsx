import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import type { ReactNode } from 'react'
import { useHostAuth } from '#/hooks/use-host-auth.ts'
import { useQuickBill } from '#/hooks/use-quick-bill.ts'
import { useMutation, useQuery } from 'convex/react'
import { toast } from 'sonner'
import { useConfirmAction } from '#/components/confirm-action-provider.tsx'
import { usePaymentSettings } from '#/components/bills/payment-settings-provider.tsx'
import type { BillStep } from '#/lib/bill-steps.ts'
import {
  MountOnFirstOpen,
  lazySheet,
  usePreloadWhenIdle,
} from '#/components/lazy-sheet.tsx'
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
  markSharedThisSession,
  readDismissedHintIds,
  readSharedAt,
  clearAllDismissedHintsThisSession,
  startReplayThisSession,
  stopReplayThisSession,
} from '#/lib/host-onboarding-session.ts'
import { shareLink } from '#/lib/share-link.ts'
import type { ShareLinkResult } from '#/lib/share-link.ts'
import { computeGuidanceState } from '../../../shared/guidance-controller.ts'
import type { GuidanceState } from '../../../shared/guidance-controller.ts'
import {
  guestsHadTheirChance,
  isEligibleForAutomaticOnboarding,
} from '../../../shared/host-onboarding.ts'
import {
  HOST_ONBOARDING_HINTS,
  HOST_ONBOARDING_HOME,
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

export interface BillGuidanceInput {
  billId: Id<'bills'>
  step: BillStep
  guests: Array<{ id: string; seatedAt: number }>
  claims: Array<{ participantId: string; takenAt: number }>
  /** A Guest came in by the link or the QR code: it is out, however. */
  linkUsed: boolean
  items: { id: string; unitPriceCents: number; quantity: number }[]
  assignments: {
    itemId: string
    participantId: string
    unitIndex: number
  }[]
  receiptUploaded: boolean
  receiptScanning: boolean
  scanReviewOpen: boolean
  /** A payment waits for the Host's „Потвърди“. */
  paymentsWaiting: boolean
  now: number
}

/** The one line Напътствия show on the bill right now. */
export interface GuidanceBarModel {
  text: string
  handoff?: boolean
  onDismiss: () => void
}

interface HostOnboardingContextValue {
  showWelcome: boolean
  dismissWelcome: () => void
  resumeGuidedBillId: Id<'bills'> | undefined
  needsAnotherGuidedBill: boolean
  guidanceOnForBill: (billId: Id<'bills'>) => boolean
  /** Session replay or first-run guided bill — drives hint cards and step bar. */
  guidanceHintsEnabledForBill: (billId: Id<'bills'>) => boolean
  guidanceFor: (input: BillGuidanceInput) => {
    state: GuidanceState
    bar: GuidanceBarModel | null
  }
  /**
   * Every way of sending a bill's join link goes through here: the first time
   * a Host with no payment details shares, it asks for them once, unless
   * „Няма как да ти преведат“ is on screen and has said it.
   */
  shareJoinLink: (
    billId: Id<'bills'>,
    joinUrl: string,
    message: string,
  ) => Promise<void>
  /** „Няма как да ти преведат“ came on screen; returns what takes it off. */
  noteNoWayToPayShown: () => () => void
  /** Напътствия are on: the first guided bill, or „Помощ и напътствия“. */
  guidanceOn: boolean
  stopGuidance: () => Promise<void>
  startReplay: () => void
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
  // Holds from the answer until the saved one comes back, and offline.
  const [checkpointAnswered, setCheckpointAnswered] = useState(false)
  const [pendingShare, setPendingShare] = useState<{
    billId: Id<'bills'>
    joinUrl: string
    message: string
  } | null>(null)
  const noWayToPayShownRef = useRef(0)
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

  const quickBill = useQuickBill()
  const showWelcome =
    welcomeForcedOpen ||
    // A Бърза сметка on the phone may be their first bill, gone on „Без линк“.
    (eligibleForWelcome && onboarding?.lifecycle === 'notStarted' && !quickBill)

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
      // Dismissals and shares live in sessionStorage: read them again.
      void billSessionVersion
      const sharedAt =
        readSharedAt(input.billId) ??
        (onboarding?.guidedBillId === input.billId
          ? onboarding.sharedAt
          : undefined)
      return computeGuidanceState({
        bill: {
          guestCount: input.guests.length,
          paymentsWaiting: input.paymentsWaiting,
          items: input.items,
          assignments: input.assignments,
          receiptUploaded: input.receiptUploaded,
          receiptScanning: input.receiptScanning,
          scanReviewOpen: input.scanReviewOpen,
          shared: sharedAt !== undefined || input.linkUsed,
          guestsHadChance: guestsHadTheirChance({
            guests: input.guests,
            claims: input.claims,
            sharedAt,
            now: input.now,
          }),
        },
        dismissedHintIds: readDismissedHintIds(input.billId),
        editorStep: input.step,
      })
    },
    [billSessionVersion, onboarding],
  )

  const performShare = useCallback(
    async (
      billId: Id<'bills'>,
      joinUrl: string,
      message: string,
    ): Promise<void> => {
      const result: ShareLinkResult = await shareLink({
        url: joinUrl,
        title: 'Онова за сметката',
        text: message,
      })
      if (result === 'failed') toast.error('Неуспешно споделяне')
      if (result !== 'shared' && result !== 'copied') return
      toast.success(
        result === 'shared' ? 'Линкът е споделен' : 'Линкът е копиран',
      )
      markSharedThisSession(billId, Date.now())
      refreshBillSession()
      if (guidanceOnForBill(billId)) await recordShared({ billId })
    },
    [guidanceOnForBill, recordShared, refreshBillSession],
  )

  const shareJoinLink = useCallback(
    async (billId: Id<'bills'>, joinUrl: string, message: string) => {
      // While either answer is still loading the link goes out: a lost tap is
      // worse than a question asked next time.
      if (
        paymentStatus === 'unconfigured' &&
        onboarding?.paymentCheckpointDismissed === false &&
        !checkpointAnswered &&
        noWayToPayShownRef.current === 0
      ) {
        setPendingShare({ billId, joinUrl, message })
        setCheckpointOpen(true)
        return
      }
      await performShare(billId, joinUrl, message)
    },
    [
      checkpointAnswered,
      onboarding?.paymentCheckpointDismissed,
      paymentStatus,
      performShare,
    ],
  )

  const noteNoWayToPayShown = useCallback(() => {
    noWayToPayShownRef.current++
    return () => {
      noWayToPayShownRef.current--
    }
  }, [])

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
    try {
      await skipOnboarding({})
    } catch (error) {
      toast.error(getConvexErrorMessage(error))
      return
    }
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
      guidanceFor: (input) => {
        const state = buildGuidance(input)
        if (
          onboarding?.lifecycle === 'completed' &&
          onboarding.guidedBillId === input.billId &&
          !isHandoffDismissedThisSession(input.billId) &&
          input.step === 4
        ) {
          return {
            state,
            bar: {
              // Not „Готово!“ while there is something left to confirm.
              text: input.paymentsWaiting
                ? HOST_ONBOARDING_HINTS.review
                : HOST_ONBOARDING_HINTS.handoff,
              handoff: !input.paymentsWaiting,
              onDismiss: () => {
                dismissHandoffThisSession(input.billId)
                refreshBillSession()
              },
            },
          }
        }
        const step = state.editorStepGuidance
        if (!step?.text || !guidanceHintsEnabledForBill(input.billId)) {
          return { state, bar: null }
        }
        return {
          state,
          bar: {
            text: step.text,
            onDismiss: () => {
              dismissHintThisSession(input.billId, step.id)
              refreshBillSession()
            },
          },
        }
      },
      shareJoinLink,
      noteNoWayToPayShown,
      guidanceOn: replayActive || onboarding?.lifecycle === 'active',
      stopGuidance,
      startReplay,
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
      shareJoinLink,
      noteNoWayToPayShown,
      stopGuidance,
      startReplay,
      refreshBillSession,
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

  /** Asked once: whatever the Host answers, the next share goes straight out. */
  function answerCheckpoint() {
    setCheckpointAnswered(true)
    setCheckpointOpen(false)
    setPendingShare(null)
    void dismissCheckpoint({}).catch((error: unknown) =>
      toast.error(getConvexErrorMessage(error)),
    )
  }

  function shareAfterCheckpoint() {
    if (!pendingShare) return
    const { billId, joinUrl, message } = pendingShare
    // The share sheet opens only from a tap: nothing may be awaited before it.
    void performShare(billId, joinUrl, message)
    answerCheckpoint()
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
            if (!open) answerCheckpoint()
          }}
          onShareWithoutPayment={shareAfterCheckpoint}
          onSavedAndShare={shareAfterCheckpoint}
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
