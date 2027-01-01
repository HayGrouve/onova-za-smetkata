import { useMutation, useQuery } from 'convex/react'
import type { FunctionReturnType } from 'convex/server'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { BillStep } from '#/lib/bill-steps.ts'
import { useHostOnboarding } from '#/components/host-onboarding/host-onboarding-provider.tsx'
import { useActiveSeats } from '#/hooks/use-active-seats.ts'
import { useMoneyMoveGuard } from '#/hooks/use-money-move-guard.ts'
import { whenTyped } from '#/lib/when-typed.ts'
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
import { changeExtras } from '../../shared/money-moves.ts'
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

/** The part of a save that changes what people owe; null when there is none. */
function moneyPartOf(patch: BillMetadataPatchInput) {
  const { tipCents, discountCents, serviceCents } = patch
  const part = {
    ...(tipCents !== undefined ? { tipCents } : {}),
    ...(discountCents !== undefined ? { discountCents } : {}),
    ...(serviceCents !== undefined ? { serviceCents } : {}),
  }
  return Object.keys(part).length > 0 ? part : null
}

/** The amount field being typed in: a question now would cut the number short. */
function amountFieldInUse(): HTMLInputElement | null {
  const field = document.activeElement
  return field instanceof HTMLInputElement && field.inputMode === 'decimal'
    ? field
    : null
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
  const recordShared = useMutation(api.hostOnboarding.recordShared)
  const fillDefaultName = useMutation(api.bills.fillDefaultName)
  const { guidanceHintsEnabledForBill, guidanceFor } = useHostOnboarding()
  const pendingRequests = useQuery(
    api.combinedPayments.listPendingForBill,
    bill.status === 'final' ? 'skip' : { billId },
  )
  const joinedSeats = useActiveSeats(
    billId,
    bill.status === 'final' ? undefined : bill.shareToken,
  )
  const paymentsWaiting = (pendingRequests ?? []).length > 0

  const relations = useMemo(() => mapBillRelations(data), [data])
  // Bridges an upload until the receipt list shows it.
  const [receiptUploadedForGuidance, setReceiptUploadedForGuidance] =
    useState(false)

  const moneyGuard = useMoneyMoveGuard(billId)
  const receiptScan = useReceiptScan({
    billId,
    items,
    assignments,
    extras: bill,
    money: moneyGuard,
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
  /** Changes when the Host takes an amount back: its field starts afresh. */
  const [amountsKey, setAmountsKey] = useState(0)
  const billRef = useRef(bill)
  billRef.current = bill
  const initializedBillId = useRef(bill._id)
  const appliedRestaurantFromScanRef = useRef<Id<'receiptScans'> | null>(null)
  const saveTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const stopWaitingRef = useRef(() => {})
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

  // The server names the bill from a receipt it read by itself (also while
  // this phone was away). What the Host is typing stays.
  const savedName = bill.restaurantNameIsDefault ? '' : bill.restaurantName
  const seenNameRef = useRef(savedName)
  useEffect(() => {
    const before = seenNameRef.current
    if (before === savedName) return
    seenNameRef.current = savedName
    if (pendingSaveRef.current?.patch.restaurantName !== undefined) return
    setMetadata((prev) =>
      prev.restaurantName === before
        ? { ...prev, restaurantName: savedName }
        : prev,
    )
  }, [savedName])

  async function sendSave(
    toBill: Id<'bills'>,
    patch: BillMetadataPatchInput,
  ): Promise<boolean> {
    try {
      await updateBill({ billId: toBill, ...patch })
      return true
    } catch (error) {
      toast.error(getConvexErrorMessage(error))
      return false
    }
  }

  /**
   * Send every field edited since the last save in one update. An amount that
   * moves the sum of somebody who already paid is asked about first, once the
   * Host is done typing it (`whenTyped`), or at once when `leaving` the
   * fields. False when it did not go through (it says so, or the Host said
   * „Назад“).
   */
  async function flushSave({ leaving = false } = {}): Promise<boolean> {
    if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current)
    saveTimeoutRef.current = null
    const pending = pendingSaveRef.current
    if (!pending) return true
    const money = moneyPartOf(pending.patch)
    const asks = money !== null && moneyGuard.moves(changeExtras(money))
    const field = asks && !leaving ? amountFieldInUse() : null
    if (field) {
      // The tap that ends the typing („Покажи QR кода“, a stage) goes first:
      // the question comes over what it opened and does not swallow it. With
      // no tap it comes after some quiet seconds, so a reload loses nothing.
      stopWaitingRef.current()
      stopWaitingRef.current = whenTyped(
        field,
        (how) => void flushSaveRef.current({ leaving: how === 'quiet' }),
      )
      return false
    }
    stopWaitingRef.current()
    pendingSaveRef.current = null
    if (!asks) {
      return await sendSave(pending.billId, pending.patch)
    }
    const rest = Object.fromEntries(
      Object.entries(pending.patch).filter(([key]) => !(key in money)),
    ) as BillMetadataPatchInput
    const restSaved =
      Object.keys(rest).length === 0 || (await sendSave(pending.billId, rest))
    if (await moneyGuard.allows(changeExtras(money))) {
      return (await sendSave(pending.billId, money)) && restSaved
    }
    const { tip } = createInitialBillEditorMetadata(
      billRef.current,
      formatEurInputValue,
    )
    setMetadata((prev) => ({ ...prev, tip }))
    clearFieldError('tip')
    setAmountsKey((key) => key + 1)
    return false
  }

  function scheduleSave(patch: BillMetadataPatchInput) {
    // Edits to different fields within the debounce window are merged, never
    // dropped; a pending save for another bill goes out first.
    if (pendingSaveRef.current && pendingSaveRef.current.billId !== billId) {
      void flushSave()
    }
    pendingSaveRef.current = {
      billId,
      patch: { ...pendingSaveRef.current?.patch, ...patch },
    }
    if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current)
    saveTimeoutRef.current = setTimeout(() => void flushSaveRef.current(), 500)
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
    return () => void flushSaveRef.current({ leaving: true })
  }, [])
  // On „Маса“ the amount fields are gone, without always saying so.
  const amountsOnScreen = step < 3
  useEffect(() => {
    if (!amountsOnScreen) void flushSaveRef.current({ leaving: true })
  }, [amountsOnScreen])

  useEffect(() => {
    if (!receiptScan.completedScan?.extractedRestaurantName?.trim()) return

    const apply = resolveOcrRestaurantApply({
      scanId: receiptScan.completedScan._id,
      extractedRestaurantName:
        receiptScan.completedScan.extractedRestaurantName,
      appliedScanId: appliedRestaurantFromScanRef.current,
      // „Сметка 31.12“ gives way to what the receipt says.
      currentRestaurantName: bill.restaurantNameIsDefault
        ? ''
        : bill.restaurantName,
      restaurantNameDraft: metadata.restaurantName,
    })
    if (!apply) return

    appliedRestaurantFromScanRef.current =
      apply.appliedScanId as Id<'receiptScans'>
    setMetadata((prev) => ({ ...prev, restaurantName: apply.restaurantName }))
    scheduleSave({ restaurantName: apply.restaurantName })
  }, [
    bill.restaurantName,
    bill.restaurantNameIsDefault,
    receiptScan.completedScan,
  ])

  // What was just edited is on the bill before another stage shows it.
  useEffect(() => void flushSaveRef.current(), [step])

  // At the table by any way (the button, the phase, a link) a bill has a name:
  // the one just typed goes out first, and only without one it is „Сметка 31.12“.
  const needsDefaultName =
    step >= 3 &&
    bill.status === 'draft' &&
    items.length > 0 &&
    !bill.restaurantName.trim()
  useEffect(() => {
    if (!needsDefaultName) return
    // Nothing waits for it: closing fills the name in as well.
    void fillDefaultName({ billId }).catch(() => undefined)
  }, [needsDefaultName, billId, fillDefaultName])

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

  const linkUsed =
    (joinedSeats ?? []).length > 0 ||
    participants.some((participant) => participant.addedByGuest)
  useEffect(() => {
    // Scanned from this screen, the link is as shared as a sent one.
    if (onboardingActive && linkUsed) void recordShared({ billId })
  }, [onboardingActive, linkUsed, billId, recordShared])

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
      guests: guests.map((guest) => ({
        id: guest._id,
        seatedAt: guest._creationTime,
      })),
      claims: assignments.map((assignment) => ({
        participantId: assignment.participantId,
        takenAt: assignment._creationTime,
      })),
      linkUsed,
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
    linkUsed,
    participants,
    assignments,
    bill.hostParticipantId,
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
      items: relations.items.map(({ id, unitPriceCents, quantity }) => ({
        id,
        unitPriceCents,
        quantity,
      })),
      assignments: relations.assignments,
    })
  }, [onboardingActive, billId, relations, recordPreparedIfNeeded])

  function handleTipValidCents(cents: number, { tapped }: { tapped: boolean }) {
    scheduleSave({ tipCents: cents })
    // „Общо“ follows a tapped percent at once.
    if (tapped) void flushSave()
  }

  /**
   * An amount that turned invalid: what was typed on the way to it („5“, then
   * „5a“) is not meant any more.
   */
  function forgetAmount(kind: 'tip' | 'discount' | 'service') {
    const pending = pendingSaveRef.current
    if (!pending) return
    const patch = { ...pending.patch }
    delete patch[`${kind}Cents`]
    pendingSaveRef.current =
      Object.keys(patch).length > 0 ? { ...pending, patch } : null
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
    amountsKey,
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
    forgetAmount,
    setMetadata,
    setFieldErrors,
    /** Send what is still waiting to be saved now. */
    saveEdits: () => flushSave({ leaving: true }),
    goToStep,
  }
}
