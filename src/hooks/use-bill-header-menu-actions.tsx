import { useNavigate, useRouter } from '@tanstack/react-router'
import { useMutation, useQuery } from 'convex/react'
import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { useConfirmAction } from '#/components/confirm-action-provider.tsx'
import { useHostOnboarding } from '#/components/host-onboarding/host-onboarding-provider.tsx'
import { Button } from '#/components/ui/button.tsx'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '#/components/ui/dialog.tsx'
import { calculateBillTotals } from '../../shared/bill-calculations.ts'
import {
  billContextOf,
  toBillCalculationSnapshot,
} from '../../shared/bill-calculation-snapshot.ts'
import {
  buildBillJoinUrl,
  joinLinkMessage,
  resolveAppOrigin,
} from '#/lib/bill-join-url.ts'
import { formatBillShareText, shareOrCopyText } from '#/lib/bill-share.ts'
import {
  getBillDeleteCopy,
  getCloseWithMoneyBackCopy,
} from '#/lib/destructive-action-copy.ts'
import {
  closeBlockersOfBill,
  closeQuestionOfBill,
} from '#/lib/close-blockers.ts'
import { stepForPhase } from '#/components/receipt/timeline.tsx'
import {
  scrollToFirstGiveBack,
  scrollToFreeUnits,
} from '#/lib/scroll-to-give-back.ts'
import { setTableQrChoice } from '#/lib/table-qr.ts'
import { getConvexErrorMessage } from '#/lib/convex-error.ts'
import { nextBillStop } from '#/hooks/use-final-bill-steps.ts'
import { buildParticipantLabels } from '#/lib/participant-labels.ts'
import { shownBillName } from '../../shared/default-bill-name.ts'
import type { AppHeaderMenuBillActionId } from '../../shared/app-header-menu-config.ts'
import type { GiveBack } from '../../shared/overpay.ts'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'

export interface BillData {
  bill: {
    _id: Id<'bills'>
    status: 'draft' | 'final'
    restaurantName: string
    date: number
    note?: string
    shareToken?: string
    discountCents?: number
    serviceCents?: number
    tipCents?: number
    hostParticipantId?: Id<'participants'>
    guestsMayAdd?: boolean
  }
  participants: Array<{
    _id: Id<'participants'>
    name: string
    sortOrder: number
  }>
  items: Array<{
    _id: Id<'items'>
    name: string
    unitPriceCents: number
    quantity: number
  }>
  assignments: Array<{
    itemId: Id<'items'>
    participantId: Id<'participants'>
    unitIndex: number
  }>
  payments: Array<{
    participantId: Id<'participants'>
    amountCents: number
  }>
}

export interface UseBillHeaderMenuActionsOptions {
  billId: Id<'bills'> | undefined
  billData: BillData | undefined
  /** Overpay still to give back: Приключи asks once before closing. */
  giveBack?: GiveBack | null
}

export function useBillHeaderMenuActions({
  billId,
  billData,
  giveBack = null,
}: UseBillHeaderMenuActionsOptions) {
  const navigate = useNavigate()
  const router = useRouter()
  const { confirm, choose } = useConfirmAction()
  const { shareJoinLink } = useHostOnboarding()
  const finalizeBill = useMutation(api.bills.finalize)
  const pendingRequests = useQuery(
    api.combinedPayments.listPendingForBill,
    billId && billData?.bill.status === 'draft' ? { billId } : 'skip',
  )
  const removeBill = useMutation(api.bills.remove)
  const rotateShareToken = useMutation(api.bills.rotateShareToken)
  const setGuestsMayAdd = useMutation(api.bills.setGuestsMayAdd)

  const [rotateOpen, setRotateOpen] = useState(false)
  const [isRotating, setIsRotating] = useState(false)

  const billSnapshot = useMemo(() => {
    if (!billData) return null
    return toBillCalculationSnapshot(
      {
        participants: billData.participants,
        items: billData.items,
        assignments: billData.assignments,
        payments: billData.payments,
      },
      billContextOf(billData.bill),
    )
  }, [billData])

  const totals = useMemo(() => {
    if (!billSnapshot) return null
    return calculateBillTotals(billSnapshot.calculationInput)
  }, [billSnapshot])

  // Why the bill cannot close yet, as in the footer.
  const closeBlockers = useMemo(() => {
    if (billData?.bill.status !== 'draft') return null
    return closeBlockersOfBill({
      ...billData,
      sentRequests: pendingRequests ?? [],
    })
  }, [billData, pendingRequests])

  /** „Покажи“ leads to lines and slips, from any stage. */
  async function openPhase(phase: 'table' | 'settle') {
    if (!billId) return
    setTableQrChoice(billId, 'folded')
    const step = stepForPhase(phase)
    const { search } = router.state.location
    await navigate({
      to: '/bills/$billId',
      params: { billId },
      search: { step },
      state: 'step' in search && search.step === step ? true : nextBillStop,
    })
  }

  /** The tap on „Приключи сметката“: the footer's reasons, then its asks. */
  async function startFinalize() {
    // Nothing may sit on top of either dialog.
    toast.dismiss()
    if (!billData) return
    if (closeBlockers) {
      const understood = await confirm(closeBlockers.copy)
      if (understood && closeBlockers.leadsToTable) {
        await openPhase('table')
        scrollToFreeUnits()
      }
      return
    }
    if (giveBack) {
      // Money still to give back is asked once, then closing goes on.
      const choice = await choose(getCloseWithMoneyBackCopy(giveBack))
      if (choice === 'confirm') {
        // „Върнах ги“ is not on „Бележка“, nor under the QR code.
        await openPhase('settle')
        scrollToFirstGiveBack()
      }
      if (choice === 'secondary') await handleFinalize()
      return
    }
    const question = closeQuestionOfBill({
      ...billData,
      sentRequests: pendingRequests ?? [],
    })
    if (await confirm(question)) await handleFinalize()
  }

  async function handleShareJoinLink() {
    if (!billId || !billData?.bill.shareToken) return
    const origin = resolveAppOrigin(window.location.origin)
    const joinUrl = buildBillJoinUrl(billId, origin, billData.bill.shareToken)
    await shareJoinLink(
      billId,
      joinUrl,
      joinLinkMessage({
        restaurantName: billData.bill.restaurantName,
        date: billData.bill.date,
        totalCents: totals?.billTotalCents ?? 0,
      }),
    )
  }

  async function handleRotateConfirm() {
    if (!billId) return
    setIsRotating(true)
    try {
      await rotateShareToken({ billId })
      setRotateOpen(false)
      toast.success('Линкът е обновен')
    } catch (error) {
      toast.error(getConvexErrorMessage(error))
    } finally {
      setIsRotating(false)
    }
  }

  async function handleToggleGuestsMayAdd() {
    if (!billId || !billData) return
    const allowed = billData.bill.guestsMayAdd === false
    try {
      await setGuestsMayAdd({ billId, allowed })
      toast.success(
        allowed
          ? 'Гостите могат да се добавят сами'
          : 'Само ти добавяш хора на масата',
      )
    } catch (error) {
      toast.error(getConvexErrorMessage(error))
    }
  }

  async function handleFinalize() {
    if (!billId) return
    try {
      await finalizeBill({ billId })
      toast.success('Сметката е приключена')
    } catch (error) {
      toast.error(getConvexErrorMessage(error))
    }
  }

  async function handleDeleteWithConfirm() {
    if (!billId) return
    const confirmed = await confirm(getBillDeleteCopy())
    if (!confirmed) return
    try {
      // Off the bill first: its page would go on reading what is deleted.
      await navigate({ to: '/', replace: true })
      await removeBill({ billId })
    } catch {
      toast.error('Неуспешно изтриване на сметката')
    }
  }

  async function handleShareBillText() {
    if (!billData || !billSnapshot || !totals) return
    const labels = buildParticipantLabels(billData.participants)
    const text = formatBillShareText({
      restaurantName: billData.bill.restaurantName,
      date: new Date(billData.bill.date),
      note: billData.bill.note,
      billTotalCents: totals.billTotalCents,
      breakdown: billSnapshot.breakdownInput,
      participants: billData.participants.map((participant) => ({
        id: participant._id,
        label: labels[participant._id] ?? participant.name,
        sortOrder: participant.sortOrder,
        totals: totals.byParticipant[participant._id],
      })),
    })

    try {
      const result = await shareOrCopyText(text, shownBillName(billData.bill))
      toast.success(result === 'shared' ? 'Споделено' : 'Копирано')
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        return
      }
      toast.error('Неуспешно копиране')
    }
  }

  function handleBillAction(actionId: AppHeaderMenuBillActionId) {
    if (!billId) return
    switch (actionId) {
      case 'shareJoinLink':
        void handleShareJoinLink()
        break
      case 'rotateShareToken':
        setRotateOpen(true)
        break
      case 'finalizeBill':
        void startFinalize()
        break
      case 'deleteBill':
        void handleDeleteWithConfirm()
        break
      case 'editBill':
      case 'goToEditor':
        void navigate({
          to: '/bills/$billId',
          params: { billId },
          search: { step: 1 },
        })
        break
      case 'shareBillText':
        void handleShareBillText()
        break
      case 'toggleGuestsMayAdd':
        void handleToggleGuestsMayAdd()
        break
    }
  }

  const dialogs = (
    <>
      <Dialog open={rotateOpen} onOpenChange={setRotateOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Обнови линка за покана?</DialogTitle>
            <DialogDescription>
              Старите линкове и QR кодове ще спрат да работят.{' '}
              {billData?.bill.status === 'final'
                ? 'Никой от масата няма да вижда сметката.'
                : 'Сподели новия линк с хората на масата.'}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button
              type="button"
              variant="outline"
              disabled={isRotating}
              onClick={() => setRotateOpen(false)}
            >
              Отказ
            </Button>
            <Button
              type="button"
              disabled={isRotating}
              onClick={() => void handleRotateConfirm()}
            >
              {isRotating ? 'Обновяване...' : 'Обнови линка'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )

  return {
    handleBillAction,
    dialogs,
    closeBlocked: closeBlockers !== null,
  }
}
