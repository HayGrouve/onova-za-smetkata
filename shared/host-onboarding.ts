import type { AssignmentInput, ItemInput } from './bill-calculations'
import {
  hasPricedItems,
  isAllocationReady,
  isRestaurantReady,
} from './bill-readiness'
import { HOST_ONBOARDING_HINTS as HINTS } from './host-onboarding-messages'

export { isPreparedBill } from './bill-readiness'

export const HOST_ONBOARDING_VERSION = 1

export type HostOnboardingLifecycle =
  'notStarted' | 'active' | 'skipped' | 'completed'

export type GuidanceStepNumber = 1 | 2 | 3 | 4

export interface GuidanceStep {
  id: string
  step: GuidanceStepNumber
  /**
   * The step's one short line. Absent when the screen already says it (a photo
   * being read, a table still empty): Напътствия never repeat the page.
   */
  text?: string
  done: boolean
}

export interface HostOnboardingBillContext {
  restaurantName: string
  guestCount: number
  items: ItemInput[]
  assignments: AssignmentInput[]
  receiptUploaded: boolean
  receiptScanning: boolean
  scanReviewOpen: boolean
  /** The link is out: sent from this phone, or a Guest has already used it. */
  shared: boolean
  /** `guestsHadTheirChance`: only then are lines still free „leftovers“. */
  guestsHadChance: boolean
  /** Absent means allowed, as on the bill. */
  guestsMayAdd?: boolean
  /** Sent payments wait for the Host's „Потвърди“. */
  paymentsWaiting: boolean
}

export interface DeriveGuidanceInput {
  bill: HostOnboardingBillContext
  dismissedHintIds: string[]
}

/** Nothing moved for this long and every Guest holds something: they are done. */
export const TABLE_SETTLED_MS = 2 * 60_000
/** Nothing moved for this long: whoever holds nothing is not going to. */
export const TABLE_SILENT_MS = 10 * 60_000

/**
 * Whether the people at the table have had time to mark their own, so the Host
 * may be told to give out what is left. Read from what the phone already has:
 * when the link went out, when Guests sat down, and when lines were taken.
 */
export function guestsHadTheirChance(input: {
  guests: Array<{ id: string; seatedAt: number }>
  claims: Array<{ participantId: string; takenAt: number }>
  /** When the link was sent, if it was sent from this phone. */
  sharedAt?: number
  now: number
}): boolean {
  const { guests, claims, sharedAt, now } = input
  if (guests.length === 0) return false
  const lastMove = Math.max(
    sharedAt ?? 0,
    ...guests.map((guest) => guest.seatedAt),
    ...claims.map((claim) => claim.takenAt),
  )
  const quietMs = now - lastMove
  if (quietMs >= TABLE_SILENT_MS) return true
  const holding = new Set(claims.map((claim) => claim.participantId))
  return (
    quietMs >= TABLE_SETTLED_MS &&
    guests.every((guest) => holding.has(guest.id))
  )
}

export function isTerminalOnboardingLifecycle(
  lifecycle: HostOnboardingLifecycle,
): boolean {
  return lifecycle === 'skipped' || lifecycle === 'completed'
}

export function isEligibleForAutomaticOnboarding(input: {
  lifecycle: HostOnboardingLifecycle
  billCount: number
}): boolean {
  return (
    !isTerminalOnboardingLifecycle(input.lifecycle) &&
    input.billCount === 0 &&
    input.lifecycle === 'notStarted'
  )
}

/** What the empty receipt is waiting for: a photo, or what was read from it. */
function contentStep(bill: HostOnboardingBillContext): GuidanceStep {
  const step = { step: 1 as const, done: bill.items.length > 0 }
  // The photo's own status line says what is going on with it.
  if (bill.scanReviewOpen) return { ...step, id: 'scan-review' }
  if (bill.receiptScanning) return { ...step, id: 'scan-processing' }
  if (bill.receiptUploaded) return { ...step, id: 'scan-run-ocr' }
  return { ...step, id: 'scan-upload', text: HINTS.content }
}

/**
 * Contextual curriculum derived from real bill state (#56, #63): lines in →
 * share the link → watch people claim → give out the leftovers → confirm
 * payments.
 */
export function deriveHostOnboardingGuidance(
  input: DeriveGuidanceInput,
): GuidanceStep[] {
  const { bill, dismissedHintIds } = input
  const allocationReady = isAllocationReady({
    items: bill.items,
    assignments: bill.assignments,
  })
  // A Host who waved „Прати линка“ away paints the table alone: nobody to
  // wait for.
  const nobodyComing = !bill.shared && dismissedHintIds.includes('share')

  return [
    contentStep(bill),
    {
      id: 'restaurant',
      step: 1,
      text: HINTS.restaurant,
      done: isRestaurantReady(bill.restaurantName),
    },
    {
      id: 'items',
      step: 1,
      text: bill.items.length > 0 ? HINTS.missingPrice : HINTS.items,
      done: hasPricedItems(bill.items),
    },
    // Names are optional: Guests add themselves from the link. So once the
    // lines are in, the Host shares first and paints only what is left.
    {
      id: 'share',
      step: 3,
      text: bill.guestsMayAdd === false ? HINTS.shareNamesOnly : HINTS.share,
      done: bill.shared,
    },
    {
      id: 'claims',
      step: 3,
      // With nobody seated the dock already says „Чакаме гостите“.
      text: bill.paymentsWaiting
        ? HINTS.claimsPaying
        : bill.guestCount > 0
          ? HINTS.claims
          : undefined,
      done: allocationReady || nobodyComing || bill.guestsHadChance,
    },
    {
      id: 'allocation',
      step: 3,
      // An empty receipt has its own way back to Сглобяване.
      text: bill.items.length > 0 ? HINTS.leftovers : undefined,
      done: allocationReady,
    },
    {
      id: 'review',
      step: 4,
      text: HINTS.review,
      done: !bill.shared,
    },
  ]
}

export function currentGuidanceStep(
  steps: GuidanceStep[],
  dismissedHintIds: string[],
): GuidanceStep | undefined {
  return steps.find((step) => !step.done && !dismissedHintIds.includes(step.id))
}

export function guidanceForEditorStep(
  steps: GuidanceStep[],
  editorStep: GuidanceStepNumber,
  dismissedHintIds: string[],
): GuidanceStep | undefined {
  return steps.find(
    (step) =>
      !step.done &&
      step.step === editorStep &&
      !dismissedHintIds.includes(step.id),
  )
}

/** True when every onboarding hint for an editor step is done or dismissed. */
export function isEditorStepGuidanceComplete(
  steps: GuidanceStep[],
  editorStep: GuidanceStepNumber,
  dismissedHintIds: string[],
): boolean {
  const relevant = steps.filter((step) => step.step === editorStep)
  if (relevant.length === 0) return false
  return relevant.every(
    (step) => step.done || dismissedHintIds.includes(step.id),
  )
}
