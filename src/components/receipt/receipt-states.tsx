import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { Receipt, Rule } from '#/components/receipt/paper.tsx'
import { Button } from '#/components/ui/button.tsx'

/** Past this the connection is the likely reason, not a normal load. */
const SLOW_LOADING_MS = 8_000

/**
 * A receipt still printing: skeleton lines in the shape of the content. Convex
 * waits for the server without an error, so a long wait offers a reload.
 */
export function ReceiptLoading({ lines = 6 }: { lines?: number }) {
  const [slow, setSlow] = useState(false)

  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), SLOW_LOADING_MS)
    return () => clearTimeout(timer)
  }, [])

  return (
    <div className="mx-auto w-full max-w-[480px] px-3 pt-4 pb-24 sm:pt-10">
      <Receipt>
        {/* Text, not an aria-label: a label could be read out in place of the
            note that appears later. */}
        <div role="status">
          <span className="sr-only">Зареждане.</span>
          <div className="skeleton-print h-3 w-32" />
          <div className="skeleton-print mt-3 h-7 w-3/4" />
          <Rule />
          <div className="space-y-4 py-1">
            {Array.from({ length: lines }, (_, index) => (
              <div key={index} className="space-y-2">
                <div className="flex items-center gap-3">
                  <div
                    className="skeleton-print h-3.5"
                    style={{ width: `${45 + ((index * 17) % 35)}%` }}
                  />
                  <div className="flex-1" />
                  <div className="skeleton-print h-3.5 w-14" />
                </div>
                <div className="skeleton-print h-2.5 w-20" />
              </div>
            ))}
          </div>
          {slow ? (
            <p className="mt-4 text-[13px] leading-relaxed">
              Връзката е бавна. Провери интернета.
            </p>
          ) : null}
        </div>
        {slow ? (
          <Button
            type="button"
            variant="outline"
            className="mt-4 w-full"
            onClick={() => window.location.reload()}
          >
            Презареди
          </Button>
        ) : null}
      </Receipt>
    </div>
  )
}

/** A short printed note on paper: invalid link, nothing here, and so on. */
export function ReceiptMessage({
  title,
  headingLevel: Heading = 'h2',
  children,
  action,
}: {
  title?: string
  /** `h1` when the note is the whole page and the header's name is not. */
  headingLevel?: 'h1' | 'h2'
  children: ReactNode
  action?: ReactNode
}) {
  return (
    <div className="mx-auto w-full max-w-[480px] px-3 pt-6 pb-24 sm:pt-12">
      <Receipt>
        {title ? (
          <Heading className="font-display text-[20px] font-bold">
            {title}
          </Heading>
        ) : null}
        <div className="mt-2 text-[13px] leading-relaxed">{children}</div>
        {action ? <div className="mt-4">{action}</div> : null}
      </Receipt>
    </div>
  )
}
