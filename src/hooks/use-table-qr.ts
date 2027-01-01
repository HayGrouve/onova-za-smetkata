import { useCallback, useEffect, useSyncExternalStore } from 'react'
import {
  isTableQrOpen,
  readTableQrChoice,
  setTableQrChoice,
  subscribeTableQr,
} from '#/lib/table-qr.ts'

const useChoice = (billId: string) =>
  useSyncExternalStore(
    subscribeTableQr,
    () => readTableQrChoice(billId),
    () => null,
  )

/** The Host picked the QR or the lines, or a payment did it for them. */
export function useTableQrDecided(billId: string): boolean {
  return useChoice(billId) !== null
}

/** `anyPayment`: undefined until it is known whether one waits. */
export function useTableQr(billId: string, anyPayment: boolean | undefined) {
  const choice = useChoice(billId)

  // Folded by the first payment, it stays so even if that one is rejected.
  useEffect(() => {
    if (anyPayment && choice === null) setTableQrChoice(billId, 'folded')
  }, [anyPayment, billId, choice])

  return {
    open: isTableQrOpen(choice, anyPayment ?? false),
    /** „QR“ and „Виж редовете“: the Host's own wish, kept from here on. */
    choose: useCallback(
      (open: boolean) => setTableQrChoice(billId, open ? 'open' : 'folded'),
      [billId],
    ),
    /**
     * „Покажи QR кода“ on „Бележка“: shows it whatever came before, and while
     * nobody has paid the first payment still folds it. Not known yet counts
     * as the Host's wish: a payment loaded after the tap must not undo it.
     */
    start: useCallback(
      () => setTableQrChoice(billId, anyPayment === false ? null : 'open'),
      [anyPayment, billId],
    ),
  }
}
