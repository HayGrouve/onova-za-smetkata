import { useLocation, useNavigate } from '@tanstack/react-router'
import { useQuery } from 'convex/react'
import { CameraIcon, SparklesIcon } from 'lucide-react'
import type { FunctionReturnType } from 'convex/server'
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

type Limits = FunctionReturnType<typeof api.startLimits.get>

// The months of the limits turn at midnight UTC.
const dayFormatter = new Intl.DateTimeFormat('bg-BG', {
  day: 'numeric',
  month: 'long',
  timeZone: 'UTC',
})

/** With nothing on sale: what ran out, and until when. */
function ranOutCopy(code: QuotaErrorCode, limits: Limits | undefined): string {
  if (code === 'QUOTA_GROUPS') return 'Можеш да имаш 1 група.'
  const monthly = [...(limits?.bill ?? []), ...(limits?.scan ?? [])].filter(
    (limit) => limit.quota !== null && limit.until > Date.now(),
  )
  const ranOut = new Set([code, ...monthly.map((limit) => limit.quota)])
  const what =
    ranOut.has('QUOTA_BILLS') && ranOut.has('QUOTA_OCR')
      ? 'За месеца свършиха и новите сметки, и четенето на бележки.'
      : ranOut.has('QUOTA_BILLS')
        ? 'Новите сметки за месеца свършиха.'
        : 'Четенето на бележки за месеца свърши.'
  const until = monthly.at(0)?.until
  return until === undefined
    ? what
    : `${what} Пак можеш от ${dayFormatter.format(until)}.`
}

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
  const limits = useQuery(api.startLimits.get, {})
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
            {!nothingToBuy
              ? 'Надгради до Pro'
              : code === 'QUOTA_GROUPS'
                ? 'Стигна лимита'
                : 'Стигна лимита за месеца'}
          </SheetTitle>
        </SheetHeader>

        <p className="px-4 text-sm text-muted-foreground">
          {/* `message` ends in „Надгради до Pro“. */}
          {nothingToBuy ? ranOutCopy(code, limits) : message}
        </p>

        {code === 'QUOTA_BILLS' ? (
          <QuickBillInstead
            limits={limits}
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
              void start({ kind: 'manual' }).then((opened) => {
                // Given up on or refused: the sheet stays with its way on.
                if (opened) onStarted()
              })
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
function QuickBillInstead({
  limits,
  leads,
  onStarted,
}: WayOnProps & { limits: Limits | undefined }) {
  const navigate = useNavigate()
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
