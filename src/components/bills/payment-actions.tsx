import { CheckIcon, CoinsIcon, Undo2Icon } from 'lucide-react'
import { useMutation } from 'convex/react'
import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { useConfirmAction } from '#/components/confirm-action-provider.tsx'
import { Button } from '#/components/ui/button.tsx'
import { Input } from '#/components/ui/input.tsx'
import type { ParticipantTotals } from '../../../shared/bill-calculations.ts'
import { ICON } from '#/lib/app-icons.ts'
import { formatEur } from '#/lib/format-currency.ts'
import { getPaymentUndoCopy } from '#/lib/destructive-action-copy.ts'
import { getConvexErrorMessage } from '#/lib/convex-error.ts'
import { validatePaymentAddForm } from '../../../shared/payment-amount-schema.ts'
import { api } from '../../../convex/_generated/api'
import type { Doc, Id } from '../../../convex/_generated/dataModel'

const paidAtFormatter = new Intl.DateTimeFormat('bg-BG', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
})

export interface PaymentActionsProps {
  billId: Id<'bills'>
  participantId: Id<'participants'>
  label: string
  totals: ParticipantTotals
  payments?: Doc<'payments'>[]
  readOnly?: boolean
}

export function PaymentActions({
  billId,
  participantId,
  label,
  totals,
  payments = [],
  readOnly = false,
}: PaymentActionsProps) {
  const addPayment = useMutation(api.payments.add)
  const undoLastPayment = useMutation(api.payments.undoLast)
  const { confirm } = useConfirmAction()
  const [partialAmount, setPartialAmount] = useState('')
  const [amountError, setAmountError] = useState<string | undefined>()
  const [isUndoing, setIsUndoing] = useState(false)
  const remainingCents = Math.max(0, totals.balanceCents)

  const partialValidation = validatePaymentAddForm(
    { amountInput: partialAmount },
    { remainingCents },
  )
  const canSubmitPartial = partialValidation.ok

  const participantPayments = useMemo(
    () =>
      payments
        .filter((payment) => payment.participantId === participantId)
        .sort((a, b) => b.paidAt - a.paidAt),
    [participantId, payments],
  )

  async function handleMarkPaid() {
    if (remainingCents <= 0) return
    try {
      await addPayment({ billId, participantId, amountCents: remainingCents })
      toast.success(`${label} плати ${formatEur(remainingCents)}`)
    } catch (error) {
      toast.error(getConvexErrorMessage(error))
    }
  }

  async function handlePartialPayment() {
    const validated = validatePaymentAddForm(
      { amountInput: partialAmount },
      { remainingCents },
    )
    if (!validated.ok) {
      setAmountError(validated.message)
      return
    }

    setAmountError(undefined)
    setPartialAmount('')
    try {
      await addPayment({
        billId,
        participantId,
        amountCents: validated.data.amountCents,
        note: validated.data.note,
      })
      toast.success(`${label} плати ${formatEur(validated.data.amountCents)}`)
    } catch (error) {
      toast.error(getConvexErrorMessage(error))
    }
  }

  async function handleUndoLastWithConfirm() {
    const confirmed = await confirm(getPaymentUndoCopy())
    if (!confirmed) return
    await handleUndoLast()
  }

  async function handleUndoLast() {
    setIsUndoing(true)
    try {
      await undoLastPayment({ billId, participantId })
      toast.success('Последното плащане е отменено')
    } catch (error) {
      toast.error(getConvexErrorMessage(error))
    } finally {
      setIsUndoing(false)
    }
  }

  if (remainingCents <= 0 && participantPayments.length === 0) return null

  return (
    <div className="flex flex-col gap-2 pt-1">
      {participantPayments.length > 0 ? (
        <div className="flex flex-col gap-1 border-t pt-2">
          <p className="text-xs font-medium text-muted-foreground">Плащания</p>
          <ul className="flex flex-col gap-1 text-sm">
            {participantPayments.map((payment) => (
              <li
                key={payment._id}
                className="money flex items-center justify-between gap-2"
              >
                <span>
                  {payment.amountCents < 0
                    ? `Върнати ${formatEur(-payment.amountCents)}`
                    : payment.keptCents !== undefined
                      ? `Задържани ${formatEur(payment.keptCents)}`
                      : formatEur(payment.amountCents)}
                </span>
                <span className="text-xs text-muted-foreground">
                  {paidAtFormatter.format(new Date(payment.paidAt))}
                </span>
              </li>
            ))}
          </ul>
          {!readOnly ? (
            <Button
              type="button"
              variant="ghost"
              className="h-11 w-full justify-start px-0"
              onClick={() => void handleUndoLastWithConfirm()}
              disabled={isUndoing}
            >
              <Undo2Icon className={ICON.button} aria-hidden />
              Отмени последно плащане
            </Button>
          ) : null}
        </div>
      ) : null}

      {!readOnly && remainingCents > 0 ? (
        <>
          <Button className="h-11 w-full" onClick={handleMarkPaid}>
            <CheckIcon className={ICON.button} aria-hidden />
            Платено
          </Button>
          <div className="flex gap-2">
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <Input
                value={partialAmount}
                onChange={(e) => {
                  setPartialAmount(e.target.value)
                  if (amountError) setAmountError(undefined)
                }}
                inputMode="decimal"
                autoComplete="off"
                placeholder="Частична сума"
                aria-label="Частична сума (€)"
                className="h-11 min-w-0 flex-1"
                aria-invalid={Boolean(amountError)}
                aria-describedby={
                  amountError
                    ? `partial-amount-error-${participantId}`
                    : undefined
                }
              />
              {amountError ? (
                <p
                  id={`partial-amount-error-${participantId}`}
                  className="text-xs text-destructive"
                >
                  {amountError}
                </p>
              ) : null}
            </div>
            <Button
              variant="outline"
              className="h-11 shrink-0"
              onClick={() => void handlePartialPayment()}
              disabled={!canSubmitPartial}
            >
              <CoinsIcon className={ICON.button} aria-hidden />
              Плати
            </Button>
          </div>
        </>
      ) : null}
    </div>
  )
}
