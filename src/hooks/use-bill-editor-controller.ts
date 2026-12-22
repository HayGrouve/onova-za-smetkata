import { useMutation, useQuery } from 'convex/react'
import type { FunctionReturnType } from 'convex/server'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { BillStep } from '#/lib/bill-steps.ts'
import { useHostOnboarding } from '#/components/host-onboarding/host-onboarding-provider.tsx'
import { useNow } from '#/hooks/use-now.ts'
import { useReceiptScan } from '#/hooks/use-receipt-scan.ts'
import { useGuidanceFocus } from '#/lib/guidance-focus/use-guidance-focus.ts'
import type { BillEditorRelations } from '../../shared/bill-editing-controller.ts'
import {
  buildBillEditorDerivedState,
  createInitialBillEditorMetadata,
  isReceiptUploadedForEditor,
  resolveOcrRestaurantApply,
  shouldResetBillEditorMetadata,
} from '../../shared/bill-editing-controller.ts'
import { getConvexErrorMessage } from '#/lib/convex-error.ts'
import { validateBillMetadataField } from '../../shared/bill-metadata-schema.ts'
import type { BillMetadataPatchInput } from '../../shared/bill-metadata-schema.ts'
import { buildParticipantLabels } from '#/lib/participant-labels.ts'
import { GUIDANCE_FOCUS_TIMING } from '../../shared/guidance-controller.ts'
import { formatEurInputValue } from '../../shared/tip-calculations.ts'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'

type BillData = NonNullable<FunctionReturnType<typeof api.bills.get>>

function mapBillRelations(data: BillData): BillEditorRelations {
  return {
    participants: data.participants.map((participant) => ({
      id: participant._id,
      name: participant.name,
      sortOrder: participant.sortOrder,
    })),
    items: data.items.map((item) => ({
      id: item._id,
      name: item.name,
      unitPriceCents: item.unitPriceCents,
      quantity: item.quantity,
    })),
    assignments: data.assignments.map((assignment) => ({
      itemId: assignment.itemId,
      participantId: assignment.participantId,
      unitIndex: assignment.unitIndex,
    })),
  }
}

export interface UseBillEditorControllerOptions {
  billId: Id<'bills'>
  data: BillData
  step: BillStep
  goToStep: (next: BillStep, options?: { resetScroll?: boolean }) => void
}

export function useBillEditorController({
  billId,
  data,
  step,
  goToStep,
}: UseBillEditorControllerOptions) {
  const { bill, participants, items, assignments } = data
  const updateBill = useMutation(api.bills.update)
  const recordPreparedIfNeeded = useMutation(
    api.hostOnboarding.recordPreparedIfNeeded,
  )
  const { guidanceHintsEnabledForBill, guidanceFor } = useHostOnboarding()
  const pendingRequests = useQuery(
    api.combinedPayments.listPendingForBill,
    bill.status === 'final' ? 'skip' : { billId },
  )
  const paymentsWaiting = (pendingRequests ?? []).length > 0

  const relations = useMemo(() => mapBillRelations(data), [data])
  // Bridges an upload until the receipt list shows it.
  const [receiptUploadedForGuidance, setReceiptUploadedForGuidance] =
    useState(false)

  const receiptScan = useReceiptScan({
    billId,
    items,
    assignments,
    extras: bill,
    // Reading starts by itself: no step to point at until it fails.
    onReceiptUploaded: () => setReceiptUploadedForGuidance(true),
    onLastReceiptRemoved: () => setReceiptUploadedForGuidance(false),
  })

  const [metadata, setMetadata] = useState(() =>
    createInitialBillEditorMetadata(bill, formatEurInputValue),
  )
  const [fieldErrors, setFieldErrors] = useState<{
    restaurantName?: string
    note?: string
    tip?: string
    date?: string
  }>({})
  const [addGuestFocused, setAddGuestFocused] = useState(false)
  const initializedBillId = useRef(bill._id)
  const appliedRestaurantFromScanRef = useRef<Id<'receiptScans'> | null>(null)
  const saveTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingSaveRef = useRef<{
    billId: Id<'bills'>
    patch: BillMetadataPatchInput
  } | null>(null)

  useEffect(() => {
    if (shouldResetBillEditorMetadata(initializedBillId.current, bill._id)) {
      initializedBillId.current = bill._id
      appliedRestaurantFromScanRef.current = null
      setMetadata(createInitialBillEditorMetadata(bill, formatEurInputValue))
    }
  }, [bill])

  /** Send every field edited since the last save in one update. */
  function flushSave() {
    if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current)
    saveTimeoutRef.current = null
    const pending = pendingSaveRef.current
    pendingSaveRef.current = null
    if (!pending) return
    void updateBill({ billId: pending.billId, ...pending.patch }).catch(
      (error: unknown) => {
        toast.error(getConvexErrorMessage(error))
      },
    )
  }

  function scheduleSave(patch: BillMetadataPatchInput) {
    // Edits to different fields within the debounce window are merged, never
    // dropped; a pending save for another bill goes out first.
    if (pendingSaveRef.current && pendingSaveRef.current.billId !== billId) {
      flushSave()
    }
    pendingSaveRef.current = {
      billId,
      patch: { ...pendingSaveRef.current?.patch, ...patch },
    }
    if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current)
    saveTimeoutRef.current = setTimeout(flushSave, 500)
  }

  function clearFieldError(field: keyof typeof fieldErrors) {
    setFieldErrors((prev) => {
      if (!prev[field]) return prev
      const next = { ...prev }
      delete next[field]
      return next
    })
  }

  function scheduleValidatedSave(
    field: 'restaurantName' | 'note' | 'tip' | 'date',
    rawValue: string,
    options?: { dateMs?: number },
  ) {
    const validated = validateBillMetadataField(field, rawValue, options)
    if (!validated.ok) {
      setFieldErrors((prev) => ({ ...prev, [field]: validated.message }))
      return
    }
    clearFieldError(field)
    scheduleSave(validated.patch)
  }

  // Leaving the editor inside the debounce window still saves the last edit.
  const flushSaveRef = useRef(flushSave)
  flushSaveRef.current = flushSave
  useEffect(() => {
    return () => flushSaveRef.current()
  }, [])

  useEffect(() => {
    if (!receiptScan.completedScan?.extractedRestaurantName?.trim()) return

    const apply = resolveOcrRestaurantApply({
      scanId: receiptScan.completedScan._id,
      extractedRestaurantName:
        receiptScan.completedScan.extractedRestaurantName,
      appliedScanId: appliedRestaurantFromScanRef.current,
      currentRestaurantName: bill.restaurantName,
      restaurantNameDraft: metadata.restaurantName,
    })
    if (!apply) return

    appliedRestaurantFromScanRef.current =
      apply.appliedScanId as Id<'receiptScans'>
    setMetadata((prev) => ({ ...prev, restaurantName: apply.restaurantName }))
    scheduleSave({ restaurantName: apply.restaurantName })
  }, [bill.restaurantName, receiptScan.completedScan])

  const labels = useMemo(
    () => buildParticipantLabels(participants),
    [participants],
  )

  const derived = useMemo(
    () =>
      buildBillEditorDerivedState({
        relations,
        hostParticipantId: bill.hostParticipantId,
      }),
    [relations, bill.hostParticipantId],
  )

  const onboardingActive = guidanceHintsEnabledForBill(billId)
  const receiptUploaded = isReceiptUploadedForEditor({
    receiptCount: receiptScan.receipts.length,
    receiptUploadedForGuidance,
  })

  const unreviewedScanId = receiptScan.unreviewedScan?._id
  // Only „have the Guests had their chance“ depends on the clock.
  const now = useNow(onboardingActive && step === 3, 30_000)
  const guidance = useMemo(() => {
    const guests = participants.filter(
      (participant) => participant._id !== bill.hostParticipantId,
    )
    return guidanceFor({
      billId,
      step,
      restaurantName: metadata.restaurantName,
      guests: guests.map((guest) => ({
        id: guest._id,
        seatedAt: guest._creationTime,
      })),
      claims: assignments.map((assignment) => ({
        participantId: assignment.participantId,
        takenAt: assignment._creationTime,
      })),
      linkUsed: guests.some((guest) => guest.addedByGuest),
      guestsMayAdd: bill.guestsMayAdd,
      items: relations.items,
      assignments: relations.assignments,
      receiptUploaded,
      // Uploading counts as reading; a read closed unchecked still waits.
      receiptScanning: receiptScan.isReading,
      scanReviewOpen:
        receiptScan.reviewSheetOpen || unreviewedScanId !== undefined,
      paymentsWaiting,
      now,
    })
  }, [
    guidanceFor,
    billId,
    step,
    metadata.restaurantName,
    participants,
    assignments,
    bill.hostParticipantId,
    bill.guestsMayAdd,
    relations,
    receiptUploaded,
    receiptScan.isReading,
    receiptScan.reviewSheetOpen,
    unreviewedScanId,
    paymentsWaiting,
    now,
  ])

  const prevReviewSheetOpenRef = useRef(receiptScan.reviewSheetOpen)
  const [reviewSheetSettling, setReviewSheetSettling] = useState(
    () => receiptScan.reviewSheetOpen,
  )

  useLayoutEffect(() => {
    if (receiptScan.reviewSheetOpen) {
      prevReviewSheetOpenRef.current = true
      setReviewSheetSettling(true)
      return
    }

    if (prevReviewSheetOpenRef.current) {
      prevReviewSheetOpenRef.current = false
      setReviewSheetSettling(true)
      const timer = window.setTimeout(
        () => setReviewSheetSettling(false),
        GUIDANCE_FOCUS_TIMING.SHEET_CLOSE_SETTLE_MS,
      )
      return () => window.clearTimeout(timer)
    }

    setReviewSheetSettling(false)
  }, [receiptScan.reviewSheetOpen])

  const guidanceFocus = useGuidanceFocus({
    enabled: onboardingActive,
    activeStep: guidance.state.activeStep,
    currentEditorStep: step,
    editorStepGuidanceComplete: guidance.state.editorStepGuidanceComplete,
    blockAutoNavigation: addGuestFocused,
    canShowNextButtonPop: !receiptScan.reviewSheetOpen && !reviewSheetSettling,
  })

  useEffect(() => {
    if (step !== 2) {
      setAddGuestFocused(false)
    }
  }, [step])

  useEffect(() => {
    if (!onboardingActive) return
    void recordPreparedIfNeeded({
      billId,
      restaurantName: metadata.restaurantName,
      items: relations.items.map(({ id, unitPriceCents, quantity }) => ({
        id,
        unitPriceCents,
        quantity,
      })),
      assignments: relations.assignments,
    })
  }, [
    onboardingActive,
    billId,
    metadata.restaurantName,
    relations,
    recordPreparedIfNeeded,
  ])

  function handleTipValidCents(cents: number) {
    scheduleSave({ tipCents: cents })
  }

  function handleExtraCents(kind: 'discount' | 'service', cents: number) {
    scheduleSave(
      kind === 'discount' ? { discountCents: cents } : { serviceCents: cents },
    )
  }

  return {
    bill,
    participants,
    items,
    assignments,
    labels,
    metadata,
    fieldErrors,
    setAddGuestFocused,
    derived,
    onboardingActive,
    receiptUploaded,
    guidanceBar: guidance.bar,
    guidanceFocus,
    receiptScan,
    clearFieldError,
    scheduleValidatedSave,
    handleTipValidCents,
    handleExtraCents,
    setMetadata,
    setFieldErrors,
    goToStep,
  }
}
