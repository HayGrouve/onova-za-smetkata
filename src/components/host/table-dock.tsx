import { useNavigate } from '@tanstack/react-router'
import { useMutation } from 'convex/react'
import { useState } from 'react'
import type { ReactNode } from 'react'
import { ChevronRightIcon, Share2Icon } from 'lucide-react'
import { toast } from 'sonner'
import { useConfirmAction } from '#/components/confirm-action-provider.tsx'
import type { HostSlipModel } from '#/components/host/host-slips.tsx'
import { UndoButton } from '#/components/receipt/table.tsx'
import type { UndoEntry } from '#/components/receipt/table.tsx'
import { Button } from '#/components/ui/button.tsx'
import { useSettled } from '#/hooks/use-settled.ts'
import { shareOrCopyText } from '#/lib/bill-share.ts'
import { getConvexErrorMessage } from '#/lib/convex-error.ts'
import { getCloseWithMoneyBackCopy } from '#/lib/destructive-action-copy.ts'
import type { ConfirmOptions } from '#/lib/destructive-action-copy.ts'
import { formatEur } from '#/lib/format-currency.ts'
import { HOST_SLIP_COPY } from '#/lib/money-back-copy.ts'
import { navigateToFinalBillSummary } from '#/lib/navigate-to-final-bill-summary.ts'
import {
  SPLIT_REST_ATTR,
  scrollToFirstGiveBack,
} from '#/lib/scroll-to-give-back.ts'
import { TABLE_DOCK_COPY as C } from '#/lib/table-dock-copy.ts'
import { cn } from '#/lib/utils.ts'
import { api } from '../../../convex/_generated/api'
import type { Id } from '../../../convex/_generated/dataModel'
import type { UnitRef } from '../../../shared/claim-groups.ts'
import type { GiveBack } from '../../../shared/overpay.ts'
import type { TableDock } from '../../../shared/table-dock.ts'
import { freeUnitsWord } from '../../../shared/unit-coverage.ts'

/** „Отмени“ after „Те са мои“ stays longer: a whole list moved at once. */
const LEFTOVERS_UNDO_MS = 30_000

export function DockBox({
  children,
  tight,
}: {
  children: ReactNode
  tight?: boolean
}) {
  return (
    <div
      className={cn(
        'rounded-[22px] bg-table md:bg-table-2',
        tight ? 'px-3 py-2' : 'p-3',
      )}
    >
      {children}
    </div>
  )
}

/** One quiet row with what nobody took; a tap offers „Раздели поравно“. */
export function FreeUnitsRow({
  count,
  amount,
  disabled,
  onSplit,
}: {
  count: number
  /** What the Host would pay for them: „22,15 € с бакшиша“. */
  amount: string
  disabled: boolean
  onSplit: () => void
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onSplit}
      // Outlined for a moment when „Още не можеш да приключиш“ leads here.
      className="-mx-2 flex min-h-11 w-[calc(100%+1rem)] items-center justify-between gap-3 rounded-lg px-2 text-left text-[12px] data-[flash]:ring-2 data-[flash]:ring-stamp motion-safe:transition-shadow"
      {...{ [SPLIT_REST_ATTR]: true }}
    >
      <span>
        {freeUnitsWord(count)}:{' '}
        <span className="whitespace-nowrap">{count} бр.,</span> {amount}
        <span className="sr-only">. Раздели поравно</span>
      </span>
      <ChevronRightIcon
        className="size-4 shrink-0"
        strokeWidth={1.75}
        aria-hidden
      />
    </button>
  )
}

/** What nobody took, as the dock names it. */
export interface Leftovers {
  units: UnitRef[]
  lines: Array<{ name: string; free: number }>
  /** The same sum as in the row over the lines. */
  amount: string
}

interface DockView {
  text: string | null
  /** After the bold line, in plain type. */
  details?: string
  /** Text above a button as wide as the dock. */
  stacked?: boolean
  button?: {
    label: string
    /** Outlined: it works, but is not the next step. */
    quiet?: boolean
    icon?: ReactNode
    onClick: () => void
  }
  link?: { label: string; onClick: () => void }
}

/**
 * What two lines beside the button hold on the narrowest phone. A longer text
 * goes above it: the sum is at its end and must not be the part that is cut.
 */
const BESIDE_REMIND = 34
const BESIDE_SHOW = 44

/**
 * The dock of „Маса“ and „Плащане“: the one next step (`tableDock`), with one
 * button. A payment that waits has its own card above, so this shows nothing.
 */
export function TableDockActions({
  billId,
  phase,
  dock,
  slips,
  leftovers,
  giveBack,
  hasLines,
  nobodyJoined,
  qrOpen,
  canShowQr,
  onShowQr,
  onPhase,
  reminderText,
  closeQuestion,
  undo,
  clearUndo,
  pushUndo,
}: {
  billId: Id<'bills'>
  phase: 'table' | 'settle'
  dock: TableDock
  slips: HostSlipModel[]
  leftovers: Leftovers
  giveBack: GiveBack | null
  hasLines: boolean
  nobodyJoined: boolean
  qrOpen: boolean
  canShowQr: boolean
  onShowQr: (open: boolean) => void
  onPhase?: (phase: 'table' | 'settle') => void
  /** One message naming everybody who owes. */
  reminderText: string
  /** „Приключваш ли?“, worked out when it is asked. */
  closeQuestion: () => ConfirmOptions
  undo: UndoEntry | null
  clearUndo: () => void
  pushUndo: (text: string, undo: () => void, ms?: number) => void
}) {
  const navigate = useNavigate()
  const takeLeftovers = useMutation(api.assignments.takeLeftovers)
  const undoLeftovers = useMutation(api.assignments.undoLeftovers)
  const finalizeBill = useMutation(api.bills.finalize)
  const { confirm, choose } = useConfirmAction()
  const [busy, setBusy] = useState(false)
  // The button may stand where „Потвърди“ just was, and the leftovers it
  // takes may change under the finger.
  const settled = useSettled(
    dock.kind === 'leftovers'
      ? leftovers.units.map((unit) => `${unit.itemId}:${unit.unitIndex}`).join()
      : dock.kind,
  )
  const labelOf = (id: string) =>
    slips.find((slip) => slip.seat.id === id)?.seat.label ?? 'Участник'

  async function takeThem() {
    const units = leftovers.units.map(({ itemId, unitIndex }) => ({
      itemId: itemId as Id<'items'>,
      unitIndex,
    }))
    setBusy(true)
    try {
      await takeLeftovers({ billId, units })
      pushUndo(
        C.tookThem(units.length),
        () => {
          void undoLeftovers({ billId, units }).then(
            ({ kept }) => {
              if (kept > 0) toast(C.keptSome(kept))
            },
            (error: unknown) => toast.error(getConvexErrorMessage(error)),
          )
        },
        LEFTOVERS_UNDO_MS,
      )
    } catch (error) {
      toast.error(getConvexErrorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  async function remind() {
    try {
      const result = await shareOrCopyText(
        reminderText,
        HOST_SLIP_COPY.remindTitle,
      )
      if (result === 'copied') toast.success(HOST_SLIP_COPY.remindCopied)
    } catch (error) {
      // The Host closed the share sheet.
      if (error instanceof Error && error.name === 'AbortError') return
      toast.error('Неуспешно копиране')
    }
  }

  function showGiveBack() {
    // Their slips are under the lines, not under the QR code.
    if (qrOpen) onShowQr(false)
    scrollToFirstGiveBack()
  }

  async function close() {
    // Nothing may sit on top of the dialog.
    toast.dismiss()
    if (await confirm(closeQuestion())) await closeBill()
  }

  async function closeWithMoneyBack() {
    if (!giveBack) return
    toast.dismiss()
    // „Приключи все пак“ closes as it is (the Guest left the money with the
    // Host), recording nothing.
    const choice = await choose(getCloseWithMoneyBackCopy(giveBack))
    if (choice === 'confirm') showGiveBack()
    if (choice === 'secondary') await closeBill()
  }

  async function closeBill() {
    setBusy(true)
    try {
      await finalizeBill({ billId })
      toast.success('Сметката е приключена')
      await navigateToFinalBillSummary(navigate, billId)
    } catch (error) {
      toast.error(getConvexErrorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  function viewOf(): DockView | null {
    switch (dock.kind) {
      case 'waits':
        return null
      case 'giveBack': {
        const text = C.giveBack(
          dock.to.map(({ toId, cents }) => ({ name: labelOf(toId), cents })),
        )
        return {
          text,
          stacked: text.length > BESIDE_SHOW,
          button: { label: C.show, onClick: showGiveBack },
          ...(dock.canClose
            ? {
                link: {
                  label: C.closeAnyway,
                  onClick: () => void closeWithMoneyBack(),
                },
              }
            : {}),
        }
      }
      case 'owes': {
        // Beside the QR code people are still coming in and choosing.
        if (qrOpen) return { text: nobodyJoined ? C.nobodyYet : C.choosing }
        const button = {
          label: C.remind,
          quiet: dock.unitsFree,
          icon: (
            <Share2Icon className="size-4" strokeWidth={1.75} aria-hidden />
          ),
          onClick: () => void remind(),
        }
        // „Плащане“ has the sums and „Получих“ on the paper already.
        if (phase === 'settle') return { text: null, stacked: true, button }
        const text = C.owes(dock.seatIds.map(labelOf), formatEur(dock.cents))
        return {
          text,
          stacked: text.length > BESIDE_REMIND,
          button,
          link: {
            label: C.gotItOtherwise,
            onClick: () => onPhase?.('settle'),
          },
        }
      }
      case 'leftovers': {
        const empty = dock.emptyIds.map(labelOf)
        return {
          text: C.who(dock.paidIds.map(labelOf), empty),
          details: C.left(
            leftovers.units.length,
            leftovers.amount,
            leftovers.lines,
          ),
          stacked: true,
          button: {
            label: C.mine(leftovers.units.length),
            quiet: empty.length > 0,
            onClick: () => void takeThem(),
          },
          ...(canShowQr && !qrOpen
            ? {
                link: {
                  label: C.somebodyMissing,
                  onClick: () => {
                    if (phase !== 'table') onPhase?.('table')
                    onShowQr(true)
                  },
                },
              }
            : {}),
        }
      }
      case 'close':
        return {
          text: slips.some((slip) => slip.status === 'paid')
            ? C.allPaid
            : C.nobodyOwes,
          button: { label: C.close, onClick: () => void close() },
        }
      case 'choosing': {
        const text = !hasLines
          ? C.noLines
          : nobodyJoined
            ? C.nobodyYet
            : C.choosing
        return phase === 'settle' && hasLines
          ? {
              text,
              button: {
                label: C.toLines,
                quiet: true,
                onClick: () => onPhase?.('table'),
              },
            }
          : { text }
      }
    }
  }

  const view = viewOf()
  const undoButton = undo ? (
    <UndoButton entry={undo} onDone={clearUndo} className="min-w-0 flex-1" />
  ) : null
  if (!view) return undoButton ? <DockBox tight>{undoButton}</DockBox> : null

  const { button, link, stacked } = view
  // „Отмени“ stands beside or under the step, never in place of its words.
  const undoBeside = undoButton && !stacked && !button
  return (
    <DockBox tight>
      <div
        className={cn(
          'flex gap-2',
          stacked ? 'flex-col gap-1.5' : 'items-center md:flex-wrap',
        )}
      >
        <div
          role="status"
          className={cn(
            'min-w-0 text-[12px] leading-snug',
            stacked
              ? 'contents'
              : // In a tablet's narrow column the button goes under the words.
                'flex min-h-11 flex-1 items-center md:basis-44',
          )}
        >
          {view.text ? (
            <p
              data-testid={
                dock.kind === 'giveBack' ? 'settle-money-back' : 'dock-text'
              }
            >
              <b className="line-clamp-2 font-semibold">{view.text}</b>
              {view.details ? (
                <>
                  {' '}
                  <span className="mt-0.5 line-clamp-2">{view.details}</span>
                </>
              ) : null}
            </p>
          ) : null}
        </div>
        {button ? (
          <Button
            type="button"
            variant={button.quiet ? 'outline' : 'default'}
            disabled={busy || !settled}
            className={cn(stacked ? 'w-full' : 'shrink-0')}
            onClick={button.onClick}
          >
            {button.icon}
            {button.label}
          </Button>
        ) : null}
        {undoBeside ? undoButton : null}
      </div>
      {(undoButton && !undoBeside) || link ? (
        <div
          className={cn(
            'flex items-center gap-3',
            undoButton && !undoBeside
              ? 'mt-1 justify-between'
              : // Its tap area runs into the padding under it.
                '-mb-2',
            stacked && !undoButton && 'justify-center',
          )}
        >
          {undoBeside ? null : undoButton}
          {link && !(view.details && undoButton) ? (
            <button
              type="button"
              disabled={busy}
              className="flex min-h-11 shrink-0 items-center text-[11px] underline decoration-dotted decoration-2 underline-offset-4"
              onClick={link.onClick}
            >
              {link.label}
            </button>
          ) : null}
        </div>
      ) : null}
    </DockBox>
  )
}
