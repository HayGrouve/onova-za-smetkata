import { useNavigate } from '@tanstack/react-router'
import { useQuery } from 'convex/react'
import { CameraIcon, SparklesIcon } from 'lucide-react'
import { QuickCameraButton } from '#/components/quick-bill/quick-camera-button.tsx'
import { Button } from '#/components/ui/button.tsx'
import {
  Sheet,
  SheetContent,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '#/components/ui/sheet.tsx'
import { HostProPlanPicker } from '#/components/subscription/host-pro-plan-picker.tsx'
import { useHostProStatus } from '#/hooks/use-host-pro.ts'
import { ICON } from '#/lib/app-icons.ts'
import { focusContentInsteadOfField } from '#/lib/dialog-focus.ts'
import type { QuotaErrorCode } from '../../../shared/subscription-messages.ts'
import { api } from '../../../convex/_generated/api'

export interface QuotaPaywallSheetProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  code: QuotaErrorCode
  message: string
}

export function QuotaPaywallSheet({
  open,
  onOpenChange,
  code,
  message,
}: QuotaPaywallSheetProps) {
  const hostPro = useHostProStatus()
  const canUpgrade = hostPro?.enabled === true

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="bottom"
        className="mx-auto max-w-lg rounded-t-xl"
        onOpenAutoFocus={focusContentInsteadOfField}
      >
        <SheetHeader>
          <SheetTitle className="flex items-center gap-2">
            <SparklesIcon className={ICON.section} aria-hidden />
            Надгради до Pro
          </SheetTitle>
        </SheetHeader>

        <p className="px-4 text-sm text-muted-foreground">{message}</p>

        {code === 'QUOTA_BILLS' ? (
          <QuickBillInstead onStarted={() => onOpenChange(false)} />
        ) : null}

        {canUpgrade ? <HostProPlanPicker className="px-4" /> : null}

        <SheetFooter className="border-t">
          <Button
            type="button"
            variant={canUpgrade ? 'outline' : 'default'}
            className="h-11 w-full"
            onClick={() => onOpenChange(false)}
          >
            Затвори
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  )
}

/** No bills left this month, but scans are: the table can go without a link. */
function QuickBillInstead({ onStarted }: { onStarted: () => void }) {
  const navigate = useNavigate()
  const limits = useQuery(api.startLimits.get, {})
  if (!limits || limits.scan.some((limit) => limit.until > Date.now())) {
    return null
  }
  return (
    <div className="flex flex-col gap-2 px-4">
      <p className="text-sm text-muted-foreground">
        И сега можеш да минеш без линк: снимаш бележката и си подавате твоя
        телефон.
      </p>
      <QuickCameraButton
        mode="new"
        variant="outline"
        onStarted={() => {
          onStarted()
          void navigate({ to: '/quick-bill', search: {} })
        }}
      >
        <CameraIcon className={ICON.button} aria-hidden />
        Без линк, подаваме си телефона
      </QuickCameraButton>
    </div>
  )
}
