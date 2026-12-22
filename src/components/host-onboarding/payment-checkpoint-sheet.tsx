import { useEffect, useState } from 'react'
import { PaymentSettingsFields } from '#/components/bills/payment-settings-fields.tsx'
import { Button } from '#/components/ui/button.tsx'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '#/components/ui/sheet.tsx'
import { usePaymentSettingsForm } from '#/hooks/use-payment-settings-form.ts'
import { focusContentInsteadOfField } from '#/lib/dialog-focus.ts'
import { HOST_ONBOARDING_PAYMENT_CHECKPOINT as C } from '../../../shared/host-onboarding-messages.ts'

export interface PaymentCheckpointSheetProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onShareWithoutPayment: () => void
  onSavedAndShare: () => void
}

export function PaymentCheckpointSheet({
  open,
  onOpenChange,
  onShareWithoutPayment,
  onSavedAndShare,
}: PaymentCheckpointSheetProps) {
  const [showForm, setShowForm] = useState(false)
  const form = usePaymentSettingsForm(open)

  useEffect(() => {
    if (!open) setShowForm(false)
  }, [open])

  async function handleSaveAndShare() {
    // „Настрой плащане“ with neither would share with no way to pay;
    // „Сподели без начин на плащане“ is the button for that.
    if (!form.values.revolutUsername.trim() && !form.values.iban.trim()) {
      form.setErrors({ revolutUsername: C.needOneMethod })
      return
    }
    if (await form.save()) onSavedAndShare()
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="bottom"
        className="mx-auto max-h-[92dvh] max-w-lg overflow-y-auto rounded-t-xl"
        onOpenAutoFocus={focusContentInsteadOfField}
      >
        {!showForm ? (
          <>
            <SheetHeader>
              <SheetTitle>{C.title}</SheetTitle>
              <SheetDescription>{C.body}</SheetDescription>
            </SheetHeader>
            <SheetFooter>
              <Button className="h-11 w-full" onClick={() => setShowForm(true)}>
                {C.setupPrimary}
              </Button>
              <Button
                variant="outline"
                className="h-11 w-full"
                onClick={onShareWithoutPayment}
              >
                {C.shareWithoutPayment}
              </Button>
            </SheetFooter>
          </>
        ) : (
          <>
            <SheetHeader>
              <SheetTitle>{C.formTitle}</SheetTitle>
            </SheetHeader>
            <PaymentSettingsFields form={form} />
            <SheetFooter>
              <Button
                className="h-11 w-full"
                disabled={form.saving || !form.ready}
                onClick={() => void handleSaveAndShare()}
              >
                {form.saving ? 'Запазване...' : C.saveAndShare}
              </Button>
              <Button
                variant="outline"
                className="h-11 w-full"
                onClick={() => setShowForm(false)}
              >
                {C.back}
              </Button>
            </SheetFooter>
          </>
        )}
      </SheetContent>
    </Sheet>
  )
}
