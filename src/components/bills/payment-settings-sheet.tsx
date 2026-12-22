import { SaveIcon, WalletIcon } from 'lucide-react'
import { toast } from 'sonner'
import { PaymentSettingsFields } from '#/components/bills/payment-settings-fields.tsx'
import { Button } from '#/components/ui/button.tsx'
import {
  Sheet,
  SheetContent,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '#/components/ui/sheet.tsx'
import { usePaymentSettingsForm } from '#/hooks/use-payment-settings-form.ts'
import { ICON } from '#/lib/app-icons.ts'
import { focusContentInsteadOfField } from '#/lib/dialog-focus.ts'

export interface PaymentSettingsSheetProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function PaymentSettingsSheet({
  open,
  onOpenChange,
}: PaymentSettingsSheetProps) {
  const form = usePaymentSettingsForm(open)

  async function handleSave() {
    if (!(await form.save())) return
    toast.success('Настройките са запазени')
    onOpenChange(false)
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="bottom"
        className="mx-auto max-h-[92dvh] max-w-lg overflow-y-auto rounded-t-xl"
        onOpenAutoFocus={focusContentInsteadOfField}
      >
        <SheetHeader>
          <SheetTitle className="flex items-center gap-2">
            <WalletIcon className={ICON.section} aria-hidden />
            Настройки за плащане
          </SheetTitle>
        </SheetHeader>

        <PaymentSettingsFields form={form} />

        <SheetFooter className="border-t">
          <Button
            type="button"
            className="h-11 w-full"
            onClick={() => void handleSave()}
            disabled={form.saving || !form.ready}
          >
            <SaveIcon className={ICON.button} aria-hidden />
            Запази
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  )
}
