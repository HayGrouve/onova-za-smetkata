import type { BillStepNumber } from './bill-step-completion'
import { isHostParticipant } from './host-bill-participant'
import { calculateItemsSubtotalCents } from './tip-calculations'

export type { BillStepNumber as BillEditorStep }

export function clampBillEditorStep(value: unknown): BillStepNumber {
  const n = Number(value)
  if (n === 2 || n === 3 || n === 4) return n
  return 1
}

export function shouldRedirectFinalBillToSummary(
  billStatus: 'draft' | 'final',
  currentStep: BillStepNumber,
): boolean {
  return billStatus === 'final' && currentStep !== 4
}

export function toBillEditorDateInputValue(ms: number): string {
  const date = new Date(ms)
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

export function fromBillEditorDateInputValue(value: string): number {
  const [year, month, day] = value.split('-').map(Number)
  return new Date(year, month - 1, day).getTime()
}

export interface BillEditorParticipant {
  id: string
  name: string
  sortOrder: number
}

export interface BillEditorItem {
  id: string
  name: string
  unitPriceCents: number
  quantity: number
}

export interface BillEditorAssignment {
  itemId: string
  participantId: string
  unitIndex: number
}

export interface BillEditorRelations {
  participants: BillEditorParticipant[]
  items: BillEditorItem[]
  assignments: BillEditorAssignment[]
}

export interface BillEditorDerivedInput {
  relations: BillEditorRelations
  hostParticipantId?: string
}

export interface BillEditorDerivedState {
  itemsSubtotalCents: number
  guestCount: number
}

export function buildBillEditorDerivedState(
  input: BillEditorDerivedInput,
): BillEditorDerivedState {
  const { relations, hostParticipantId } = input

  const itemsSubtotalCents = calculateItemsSubtotalCents(
    relations.items.map((item) => ({
      id: item.id,
      unitPriceCents: item.unitPriceCents,
      quantity: item.quantity,
    })),
  )

  const guestCount = relations.participants.filter(
    (participant) => !isHostParticipant(participant.id, hostParticipantId),
  ).length

  return {
    itemsSubtotalCents,
    guestCount,
  }
}

/** A receipt photo is on the bill, or one was just uploaded on this phone. */
export function isReceiptUploadedForEditor(input: {
  receiptCount: number
  receiptUploadedForGuidance: boolean
}): boolean {
  return input.receiptCount > 0 || input.receiptUploadedForGuidance
}

export interface OcrRestaurantApplyResult {
  restaurantName: string
  appliedScanId: string
}

export function resolveOcrRestaurantApply(input: {
  scanId: string
  extractedRestaurantName?: string | null
  appliedScanId: string | null
  /** The name saved on the bill. */
  currentRestaurantName: string
  /** What the name field holds now, typed but maybe not saved yet. */
  restaurantNameDraft?: string
}): OcrRestaurantApplyResult | null {
  const extracted = input.extractedRestaurantName?.trim()
  if (!extracted) return null
  if (input.appliedScanId === input.scanId) return null
  // The name fills in only while the bill has none and the Host typed none.
  if (input.currentRestaurantName.trim()) return null
  if (input.restaurantNameDraft?.trim()) return null
  return { restaurantName: extracted, appliedScanId: input.scanId }
}

export interface BillEditorMetadataFields {
  restaurantName: string
  date: string
  note: string
  tip: string
}

export function createInitialBillEditorMetadata(
  bill: {
    _id: string
    restaurantName: string
    restaurantNameIsDefault?: boolean
    date: number
    note?: string
    tipCents?: number
  },
  formatTip: (cents: number) => string,
): BillEditorMetadataFields {
  return {
    // „Сметка 31.12“ stands behind the empty field: nothing to erase first.
    restaurantName: bill.restaurantNameIsDefault ? '' : bill.restaurantName,
    date: toBillEditorDateInputValue(bill.date),
    note: bill.note ?? '',
    tip: formatTip(bill.tipCents ?? 0),
  }
}

export function shouldResetBillEditorMetadata(
  initializedBillId: string,
  nextBillId: string,
): boolean {
  return initializedBillId !== nextBillId
}
