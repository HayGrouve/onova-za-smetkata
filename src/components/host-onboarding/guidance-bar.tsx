import { XIcon } from 'lucide-react'
import { cn } from '#/lib/utils.ts'
import { HOST_ONBOARDING_HINTS } from '../../../shared/host-onboarding-messages.ts'

export interface GuidanceBarProps {
  text: string
  /** The last word of Напътствия: the bill is with the table. */
  handoff?: boolean
  onDismiss: () => void
}

/**
 * Напътствия on the bill: one line for the step at hand, above the receipt and
 * scrolling with it, so it never lies over a field or a line.
 */
export function GuidanceBar({
  text,
  handoff = false,
  onDismiss,
}: GuidanceBarProps) {
  return (
    <div className="mx-auto w-full max-w-[1180px] px-3 pt-2 sm:px-6">
      <div
        className={cn(
          'mx-auto flex max-w-[460px] items-center rounded-full border bg-table-2 pl-4',
          handoff ? 'border-success/50' : 'border-stamp/40',
        )}
      >
        <p
          role="status"
          className="min-w-0 flex-1 py-1 text-[12px] leading-snug"
        >
          {text}
        </p>
        <button
          type="button"
          aria-label={HOST_ONBOARDING_HINTS.dismiss}
          onClick={onDismiss}
          className="tap-feedback -my-1.5 flex size-11 shrink-0 items-center justify-center"
        >
          <XIcon className="size-4" strokeWidth={1.75} aria-hidden />
        </button>
      </div>
    </div>
  )
}
