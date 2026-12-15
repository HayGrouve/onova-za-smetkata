import type { ReactNode } from 'react'
import { useDockInset } from '#/hooks/use-dock-inset.ts'
import { HUB_PRIVACY_URL } from '#/lib/hub-links.ts'

/** Title and one line of help, on the table above the paper. */
export function QuickPageHeader({
  title,
  hint,
  children,
}: {
  title: ReactNode
  hint?: ReactNode
  children?: ReactNode
}) {
  return (
    <header>
      <h1 className="font-display text-[24px] leading-tight font-bold sm:text-[28px]">
        {title}
      </h1>
      {hint ? (
        <p className="mt-1.5 max-w-[42ch] text-[12px] leading-relaxed text-on-table-muted">
          {hint}
        </p>
      ) : null}
      {children}
    </header>
  )
}

/**
 * Where the photo goes, said before and while it is taken. Promises only what
 * Сметката does with its own copy: Google keeps requests for a while (the
 * privacy policy says how long).
 */
export function QuickPhotoNote() {
  return (
    <>
      Снимката отива при Google, за да се разчетат редовете, а нашето копие се
      изтрива веднага след това.{' '}
      <a
        href={HUB_PRIVACY_URL}
        target="_blank"
        rel="noreferrer"
        className="underline underline-offset-4"
      >
        Поверителност
      </a>
    </>
  )
}

/** Pinned to the bottom of the phone: the step's one main action. */
export function QuickActionBar({ children }: { children: ReactNode }) {
  const barRef = useDockInset<HTMLDivElement>()
  return (
    <div
      ref={barRef}
      className="fixed inset-x-0 bottom-0 z-40 bg-gradient-to-t from-background from-60% to-transparent pt-6"
    >
      <div className="mx-auto w-full max-w-[480px] px-3 pb-[max(12px,env(safe-area-inset-bottom))]">
        {children}
      </div>
    </div>
  )
}
