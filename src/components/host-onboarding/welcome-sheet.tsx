import { CameraIcon } from 'lucide-react'
import { useRef, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { PhotoInput } from '#/components/home/photo-input.tsx'
import { SlowStart } from '#/components/home/slow-start.tsx'
import { Button } from '#/components/ui/button.tsx'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '#/components/ui/sheet.tsx'
import { useStartBill } from '#/hooks/use-start-bill.ts'
import { getConvexErrorMessage } from '#/lib/convex-error.ts'
import { HOST_ONBOARDING_WELCOME } from '../../../shared/host-onboarding-messages.ts'
import type { Id } from '../../../convex/_generated/dataModel'

export interface WelcomeSheetProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onDismiss: () => void
  billCount?: number
  onCreateFirstBill: () => Promise<Id<'bills'>>
  onStartGuidedWithExistingBills: () => Promise<Id<'bills'>>
}

export function WelcomeSheet({
  open,
  onOpenChange,
  onDismiss,
  billCount = 0,
  onCreateFirstBill,
  onStartGuidedWithExistingBills,
}: WelcomeSheetProps) {
  const navigate = useNavigate()
  const [error, setError] = useState<string | undefined>()
  const [submitting, setSubmitting] = useState(false)
  const hasExistingBills = billCount > 0
  const cameraRef = useRef<HTMLInputElement>(null)
  /** The first bill is the guided one, and made only once there is a photo. */
  const { mayStart, start, starting, slowStart, giveUp } =
    useStartBill(onCreateFirstBill)

  async function navigateToGuidedBill(billId: Id<'bills'>) {
    await navigate({
      to: '/bills/$billId',
      params: { billId },
      search: { step: 1 },
    })
  }

  async function handleStartGuidedWithExistingBills() {
    setSubmitting(true)
    setError(undefined)
    try {
      const billId = await onStartGuidedWithExistingBills()
      await navigateToGuidedBill(billId)
    } catch (startError) {
      setError(getConvexErrorMessage(startError))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="bottom"
        className="rounded-t-2xl"
        onInteractOutside={(event) => {
          // „Въведи на ръка“ in the limit's toast starts the bill from here.
          const { target } = event.detail.originalEvent
          if (
            target instanceof Element &&
            target.closest('[data-sonner-toast]')
          )
            event.preventDefault()
        }}
      >
        {hasExistingBills ? (
          <>
            <SheetHeader>
              <SheetTitle>
                {HOST_ONBOARDING_WELCOME.existingBillsTitle}
              </SheetTitle>
              <SheetDescription>
                {HOST_ONBOARDING_WELCOME.existingBillsBlocked}
              </SheetDescription>
            </SheetHeader>
            {error ? (
              <p className="px-4 text-sm text-destructive" role="alert">
                {error}
              </p>
            ) : null}
            <SheetFooter className="mt-6 flex-col gap-2 sm:flex-col">
              <Button
                className="h-11 w-full"
                disabled={submitting}
                onClick={() => void handleStartGuidedWithExistingBills()}
              >
                {submitting
                  ? HOST_ONBOARDING_WELCOME.creating
                  : HOST_ONBOARDING_WELCOME.startGuidedWithExistingBills}
              </Button>
              <Button
                variant="outline"
                className="h-11 w-full"
                disabled={submitting}
                onClick={onDismiss}
              >
                {HOST_ONBOARDING_WELCOME.closeWelcome}
              </Button>
            </SheetFooter>
          </>
        ) : (
          <>
            <SheetHeader>
              <SheetTitle>{HOST_ONBOARDING_WELCOME.introTitle}</SheetTitle>
              <SheetDescription>
                {HOST_ONBOARDING_WELCOME.introBody}
              </SheetDescription>
            </SheetHeader>
            <SheetFooter className="mt-6 flex-col gap-2 sm:flex-col">
              <PhotoInput
                ref={cameraRef}
                camera
                onPhotos={(files) => void start({ kind: 'photos', files })}
              />
              <Button
                size="lg"
                className="w-full"
                disabled={starting}
                onClick={() => {
                  if (mayStart('photos')) cameraRef.current?.click()
                }}
              >
                <CameraIcon strokeWidth={2} aria-hidden />
                {starting
                  ? HOST_ONBOARDING_WELCOME.creating
                  : HOST_ONBOARDING_WELCOME.introPrimary}
              </Button>
              <SlowStart slowStart={slowStart} giveUp={giveUp} />
              <Button
                variant="outline"
                className="h-11 w-full"
                disabled={starting}
                onClick={onDismiss}
              >
                {HOST_ONBOARDING_WELCOME.introSecondary}
              </Button>
            </SheetFooter>
          </>
        )}
      </SheetContent>
    </Sheet>
  )
}
