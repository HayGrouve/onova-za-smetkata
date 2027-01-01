import { Button } from '#/components/ui/button.tsx'
import type { useStartBill } from '#/hooks/use-start-bill.ts'

/** Under the start buttons once making the bill takes more than a moment. */
export function SlowStart({
  slowStart,
  giveUp,
}: Pick<ReturnType<typeof useStartBill>, 'slowStart' | 'giveUp'>) {
  return (
    <div role="status" className="empty:hidden">
      {slowStart ? (
        <div className="flex items-center justify-between gap-3 text-[13px] leading-snug">
          <p>
            Връзката е бавна.{' '}
            {slowStart === 'photos' ? 'Снимката чака, а сметката' : 'Сметката'}{' '}
            ще се отвори сама.
          </p>
          <Button
            type="button"
            variant="link"
            className="shrink-0 px-2"
            onClick={giveUp}
          >
            Откажи
          </Button>
        </div>
      ) : null}
    </div>
  )
}
