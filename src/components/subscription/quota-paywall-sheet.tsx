import { useLocation, useNavigate } from '@tanstack/react-router'
import { useQuery } from 'convex/react'
import { CameraIcon, SparklesIcon } from 'lucide-react'
import { SlowStart } from '#/components/home/slow-start.tsx'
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
import { useStartBill } from '#/hooks/use-start-bill.ts'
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
  const nothingToBuy = hostPro?.enabled === false

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="bottom"
        className="mx-auto max-h-[92dvh] max-w-lg overflow-y-auto rounded-t-xl"
        onOpenAutoFocus={focusContentInsteadOfField}
      >
        <SheetHeader>
          <SheetTitle className="flex items-center gap-2">
            <SparklesIcon className={ICON.section} aria-hidden />
            {nothingToBuy ? 'Стигна лимита за месеца' : 'Надгради до Pro'}
          </SheetTitle>
        </SheetHeader>

        {/* It ends in „Надгради до Pro“. */}
        {nothingToBuy ? null : (
          <p className="px-4 text-sm text-muted-foreground">{message}</p>
        )}

        {code === 'QUOTA_BILLS' ? (
          <QuickBillInstead
            leads={nothingToBuy}
            onStarted={() => onOpenChange(false)}
          />
        ) : null}
        {code === 'QUOTA_OCR' ? (
          <ByHandInstead
            leads={nothingToBuy}
            onStarted={() => onOpenChange(false)}
          />
        ) : null}

        {canUpgrade ? <HostProPlanPicker className="px-4" /> : null}

        <SheetFooter className="border-t">
          <Button
            type="button"
            variant={
              canUpgrade || code !== 'QUOTA_GROUPS' ? 'outline' : 'default'
            }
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

interface WayOnProps {
  /** Nothing to buy here: this is the sheet's main button. */
  leads: boolean
  onStarted: () => void
}

/** No scans left this month: typing the lines stays free. */
function ByHandInstead({ leads, onStarted }: WayOnProps) {
  const onHome = useLocation({
    select: (location) => location.pathname === '/',
  })
  const { mayStart, start, starting, slowStart, giveUp } = useStartBill()
  return (
    <div className="flex flex-col gap-2 px-4">
      <p className="text-sm text-muted-foreground">
        Без снимка е безплатно: добави редовете на ръка.
      </p>
      {onHome ? (
        <Button
          type="button"
          variant={leads ? 'default' : 'outline'}
          disabled={starting}
          onClick={() => {
            if (mayStart('manual'))
              void start({ kind: 'manual' }).then(onStarted)
          }}
        >
          Въведи на ръка
        </Button>
      ) : null}
      <SlowStart slowStart={slowStart} giveUp={giveUp} />
    </div>
  )
}

/** No bills left this month, but scans are: the table can go without a link. */
function QuickBillInstead({ leads, onStarted }: WayOnProps) {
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
        variant={leads ? 'default' : 'outline'}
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
