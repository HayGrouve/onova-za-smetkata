import { ChevronDownIcon } from 'lucide-react'
import type { ReactNode } from 'react'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '#/components/ui/collapsible.tsx'

/** A part of „Бележка“ most bills never need: one row until it is opened. */
export function Fold({
  title,
  detail,
  open,
  onOpenChange,
  children,
}: {
  title: string
  /** What is inside, at the end of the row („3“, „31.12“). */
  detail?: ReactNode
  open: boolean
  onOpenChange: (open: boolean) => void
  children: ReactNode
}) {
  return (
    <Collapsible open={open} onOpenChange={onOpenChange}>
      <CollapsibleTrigger className="group tap-feedback -mx-2 flex min-h-12 w-[calc(100%+1rem)] items-center gap-2 px-2 text-left text-[13px] font-medium hover:bg-paper-2">
        <span className="min-w-0 flex-1">{title}</span>
        {detail ? (
          <span className="shrink-0 text-[12px] font-normal text-ink-muted">
            {detail}
          </span>
        ) : null}
        <ChevronDownIcon
          className="size-4 shrink-0 text-ink-muted transition-transform duration-200 group-data-[state=open]:rotate-180 motion-reduce:transition-none"
          aria-hidden
        />
      </CollapsibleTrigger>
      <CollapsibleContent className="pt-1 pb-4">{children}</CollapsibleContent>
    </Collapsible>
  )
}
