import { useNavigate } from '@tanstack/react-router'
import { useMutation, useQuery } from 'convex/react'
import { CheckCircleIcon } from 'lucide-react'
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
import { formatEur } from '#/lib/format-currency.ts'
import { closeBlockersOfBill } from '#/lib/close-blockers.ts'
import { stepForPhase } from '#/components/receipt/timeline.tsx'
import {
  flashSplitRest,
  scrollToFirstGiveBack,
} from '#/lib/scroll-to-give-back.ts'
import { setTableQrChoice } from '#/lib/table-qr.ts'
import { getConvexErrorMessage } from '#/lib/convex-error.ts'
import { navigateToFinalBillSummary } from '#/lib/navigate-to-final-bill-summary.ts'
import { buildParticipantLabels } from '#/lib/participant-labels.ts'
import { shownBillName } from '../../shared/default-bill-name.ts'
import { ICON } from '#/lib/app-icons.ts'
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
  unpaidCount: number
  /** Overpay still to give back: Приключи asks once before closing. */
  giveBack?: GiveBack | null
}

export function useBillHeaderMenuActions({
  billId,
  billData,
  unpaidCount,
  giveBack = null,
}: UseBillHeaderMenuActionsOptions) {
  const navigate = useNavigate()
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
  const [finalizeOpen, setFinalizeOpen] = useState(false)
  const [isFinalizing, setIsFinalizing] = useState(false)
  const [isDeleting, setIsDeleting] = useState(false)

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

  /** The tap on „Приключи сметката“: the footer's reasons, then its asks. */
  async function startFinalize() {
    // Nothing may sit on top of either dialog.
    toast.dismiss()
    if (closeBlockers) {
      const understood = await confirm(closeBlockers.copy)
      if (understood && closeBlockers.leadsToTable && billId) {
        // „Раздели поравно“ is with the lines.
        setTableQrChoice(billId, 'folded')
        await navigate({
          to: '/bills/$billId',
          params: { billId },
          search: { step: stepForPhase('table') },
        })
        flashSplitRest()
      }
      return
    }
    if (giveBack) {
      // Money still to give back is asked once, then closing goes on.
      const choice = await choose(getCloseWithMoneyBackCopy(giveBack))
      if (choice === 'confirm') scrollToFirstGiveBack()
      if (choice === 'secondary') await handleFinalize()
      return
    }
    setFinalizeOpen(true)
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
    setIsFinalizing(true)
    try {
      await finalizeBill({ billId })
      setFinalizeOpen(false)
      toast.success('Сметката е приключена')
      await navigateToFinalBillSummary(navigate, billId)
    } catch (error) {
      toast.error(getConvexErrorMessage(error))
    } finally {
      setIsFinalizing(false)
    }
  }

  async function handleDeleteWithConfirm() {
    if (!billId) return
    const confirmed = await confirm(getBillDeleteCopy())
    if (!confirmed) return
    setIsDeleting(true)
    try {
      // Off the bill first: its page would go on reading what is deleted.
      await navigate({ to: '/', replace: true })
      await removeBill({ billId })
    } catch {
      toast.error('Неуспешно изтриване на сметката')
    } finally {
      setIsDeleting(false)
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

      {totals ? (
        <Dialog open={finalizeOpen} onOpenChange={setFinalizeOpen}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Приключване на сметката?</DialogTitle>
              <DialogDescription asChild>
                <div className="flex flex-col gap-2 text-sm text-muted-foreground">
                  <p>
                    Обща сума:{' '}
                    <span className="money font-medium text-foreground">
                      {formatEur(totals.billTotalCents)}
                    </span>
                  </p>
                  {unpaidCount > 0 ? (
                    <p>
                      {unpaidCount} участник{unpaidCount === 1 ? '' : 'а'} все
                      още не {unpaidCount === 1 ? 'е' : 'са'} платил
                      {unpaidCount === 1 ? '' : 'и'} напълно.
                    </p>
                  ) : (
                    <p>Всички участници са платили.</p>
                  )}
                  <p>
                    След приключване бележката се заключва: гостите не могат да
                    променят редовете, а плащанията не могат да се отменят или
                    добавят.
                  </p>
                </div>
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setFinalizeOpen(false)}
                disabled={isFinalizing}
              >
                Отказ
              </Button>
              <Button
                onClick={() => void handleFinalize()}
                disabled={isFinalizing || unpaidCount > 0 || isDeleting}
              >
                <CheckCircleIcon className={ICON.button} aria-hidden />
                {isFinalizing ? 'Приключване...' : 'Приключи'}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  )

  return {
    handleBillAction,
    dialogs,
    closeBlocked: closeBlockers !== null,
  }
}
