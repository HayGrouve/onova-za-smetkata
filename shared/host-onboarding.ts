import type { AssignmentInput, ItemInput } from './bill-calculations'
import {
  hasPricedItems,
  isAllocationReady,
  isRestaurantReady,
} from './bill-readiness'
import {
  HOST_ONBOARDING_CLAIMS,
  HOST_ONBOARDING_CONTENT_ROUTE,
  HOST_ONBOARDING_ITEMS,
  HOST_ONBOARDING_LEFTOVERS,
  HOST_ONBOARDING_REVIEW,
  HOST_ONBOARDING_SCAN,
  HOST_ONBOARDING_SHARE,
} from './host-onboarding-messages'

export { isPreparedBill } from './bill-readiness'

export const HOST_ONBOARDING_VERSION = 1

export type HostOnboardingLifecycle =
  'notStarted' | 'active' | 'skipped' | 'completed'

export type HostOnboardingContentRoute = 'scan' | 'manual'

export type GuidanceAnchor =
  'content' | 'bill-details' | 'participants' | 'allocation' | 'share'

export type GuidanceStepNumber = 1 | 2 | 3 | 4

export interface GuidanceStep {
  id: string
  anchor: GuidanceAnchor
  step: GuidanceStepNumber
  title: string
  body: string
  done: boolean
}

export interface HostOnboardingBillContext {
  restaurantName: string
  restaurantFromOcr: boolean
  hostParticipantName: string
  guestCount: number
  items: ItemInput[]
  assignments: AssignmentInput[]
  contentRoute?: HostOnboardingContentRoute
  receiptUploaded: boolean
  receiptScanning: boolean
  scanReviewOpen: boolean
  sharedAt?: number
  /** Absent means allowed, as on the bill. */
  guestsMayAdd?: boolean
}

export interface DeriveGuidanceInput {
  bill: HostOnboardingBillContext
  dismissedHintIds: string[]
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

function hasMultiUnitItem(items: ItemInput[]): boolean {
  return items.some((item) => item.quantity > 1)
}

/**
 * Contextual curriculum derived from real bill state (#56, #63): lines in →
 * share the link → watch people claim → give out the leftovers → confirm
 * payments.
 */
export function deriveHostOnboardingGuidance(
  input: DeriveGuidanceInput,
): GuidanceStep[] {
  const { bill } = input

  const content: GuidanceStep = (() => {
    if (!bill.contentRoute) {
      return {
        id: 'content-route',
        anchor: 'content',
        step: 1,
        title: HOST_ONBOARDING_CONTENT_ROUTE.title,
        body: HOST_ONBOARDING_CONTENT_ROUTE.body,
        done: false,
      }
    }
    if (bill.contentRoute === 'scan' && bill.items.length === 0) {
      if (bill.scanReviewOpen) {
        return {
          id: 'scan-review',
          anchor: 'content',
          step: 1,
          title: HOST_ONBOARDING_SCAN.reviewTitle,
          body: HOST_ONBOARDING_SCAN.reviewBody,
          done: false,
        }
      }
      if (bill.receiptScanning) {
        return {
          id: 'scan-processing',
          anchor: 'content',
          step: 1,
          title: HOST_ONBOARDING_SCAN.processingTitle,
          body: HOST_ONBOARDING_SCAN.processingBody,
          done: false,
        }
      }
      if (bill.receiptUploaded) {
        return {
          id: 'scan-run-ocr',
          anchor: 'content',
          step: 1,
          title: HOST_ONBOARDING_SCAN.runOcrTitle,
          body: HOST_ONBOARDING_SCAN.runOcrBody,
          done: false,
        }
      }
      return {
        id: 'scan-upload',
        anchor: 'content',
        step: 1,
        title: HOST_ONBOARDING_SCAN.uploadTitle,
        body: HOST_ONBOARDING_SCAN.uploadBody,
        done: bill.receiptUploaded,
      }
    }
    return {
      id: 'content-route',
      anchor: 'content',
      step: 1,
      title: HOST_ONBOARDING_CONTENT_ROUTE.title,
      body: '',
      done: true,
    }
  })()

  const details: GuidanceStep = {
    id: 'restaurant',
    anchor: 'bill-details',
    step: 1,
    title: bill.restaurantFromOcr ? 'Провери ресторанта' : 'Добави ресторанта',
    body: bill.restaurantFromOcr
      ? 'Името е разпознато от бележката. Потвърди го или го поправи.'
      : 'Името се вижда от гостите, когато отворят линка.',
    done: isRestaurantReady(bill.restaurantName),
  }

  const itemsStep: GuidanceStep = {
    id: 'items',
    anchor: 'content',
    step: 1,
    title: HOST_ONBOARDING_ITEMS.title,
    body: bill.items.some((item) => item.unitPriceCents <= 0)
      ? HOST_ONBOARDING_ITEMS.bodyMissingPrice
      : HOST_ONBOARDING_ITEMS.body,
    done: hasPricedItems(bill.items),
  }

  // Names are optional: Guests add themselves from the link. So once the
  // lines are in, the Host shares first and paints only what is left.
  const share: GuidanceStep = {
    id: 'share',
    anchor: 'share',
    step: 3,
    title: HOST_ONBOARDING_SHARE.title,
    body:
      bill.guestsMayAdd === false
        ? HOST_ONBOARDING_SHARE.bodyNamesOnly
        : HOST_ONBOARDING_SHARE.body,
    done: bill.sharedAt !== undefined,
  }

  const allocationReady = isAllocationReady({
    items: bill.items,
    assignments: bill.assignments,
  })

  const claims: GuidanceStep = {
    id: 'claims',
    anchor: 'allocation',
    step: 3,
    title: HOST_ONBOARDING_CLAIMS.title,
    body: HOST_ONBOARDING_CLAIMS.body,
    done: bill.guestCount > 0 || allocationReady,
  }

  const allocation: GuidanceStep = {
    id: 'allocation',
    anchor: 'allocation',
    step: 3,
    title: HOST_ONBOARDING_LEFTOVERS.title,
    body:
      bill.items.length === 0
        ? HOST_ONBOARDING_LEFTOVERS.bodyNoLines
        : hasMultiUnitItem(bill.items)
          ? HOST_ONBOARDING_LEFTOVERS.bodyMultiUnit
          : HOST_ONBOARDING_LEFTOVERS.body,
    done: allocationReady,
  }

  const review: GuidanceStep = {
    id: 'review',
    anchor: 'share',
    step: 4,
    title: HOST_ONBOARDING_REVIEW.title,
    body: HOST_ONBOARDING_REVIEW.body,
    done: bill.sharedAt === undefined,
  }

  return [content, details, itemsStep, share, claims, allocation, review]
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

function nextGuidanceStep(
  steps: GuidanceStep[],
  dismissedHintIds: string[],
): GuidanceStep | undefined {
  return currentGuidanceStep(steps, dismissedHintIds)
}

export function stepBarGuidanceLabel(input: {
  steps: GuidanceStep[]
  currentStep: GuidanceStepNumber
  dismissedHintIds: string[]
  stepLabels: readonly string[]
}):
  | { kind: 'on' }
  | { kind: 'pointer'; step: GuidanceStepNumber; label: string }
  | null {
  const stepGuidance = guidanceForEditorStep(
    input.steps,
    input.currentStep,
    input.dismissedHintIds,
  )
  if (stepGuidance) {
    return { kind: 'on' }
  }

  const next = nextGuidanceStep(input.steps, input.dismissedHintIds)
  if (!next || next.step === input.currentStep) {
    return null
  }

  return {
    kind: 'pointer',
    step: next.step,
    label: input.stepLabels[next.step - 1] ?? '',
  }
}
