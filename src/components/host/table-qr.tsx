import type { ReactNode } from 'react'
import { usePaymentSettings } from '#/components/bills/payment-settings-provider.tsx'
import { JoinQr } from '#/components/host/join-qr.tsx'
import { RestaurantTitle } from '#/components/receipt/paper.tsx'
import { SeatAvatar } from '#/components/receipt/seats.tsx'
import type { RailSeat } from '#/components/receipt/table.tsx'
import { Button } from '#/components/ui/button.tsx'
import { formatEur } from '#/lib/format-currency.ts'
import { GuidanceTarget } from '#/lib/guidance-focus/guidance-target.tsx'
import type { GuidanceFocusHandle } from '#/lib/guidance-focus/use-guidance-focus.ts'
import { linesCopy } from '#/lib/scan-lines-toast.ts'

/**
 * „Маса“ while people scan: the QR code in place of the lines, and who has
 * come in under it.
 */
export function TableQr({
  restaurantName,
  joinUrl,
  picksName,
  lineCount,
  totalCents,
  joinedSeats,
  onSeat,
  onShowLines,
  guidanceFocus,
}: {
  restaurantName: string
  joinUrl: string
  /** Names are on the bill already, so a Guest picks one. */
  picksName: boolean
  lineCount: number
  totalCents: number
  joinedSeats: RailSeat[]
  onSeat: (id: string) => void
  onShowLines: () => void
  guidanceFocus?: GuidanceFocusHandle
}) {
  const showLines = (
    <button
      type="button"
      onClick={onShowLines}
      className="min-h-11 font-semibold underline decoration-dotted decoration-2 underline-offset-4"
    >
      Виж редовете
    </button>
  )
  return (
    <>
      <NoWayToPay />
      <div className="paper-shadow">
        <div className="paper paper-top thermal px-4 pb-1 text-center">
          {/* Small enough for most names to keep to one line. */}
          <div className="[&>h2]:line-clamp-2 [&>h2]:text-[18px]">
            <RestaurantTitle name={restaurantName} />
          </div>
          <div className="mt-2">
            <JoinQr url={joinUrl} />
          </div>
          <p className="mt-2 text-[12px] leading-snug text-balance">
            {picksName
              ? 'Сканирай, избери име, отбележи своето.'
              : 'Сканирай, въведи име, отбележи своето.'}
          </p>
        </div>
        <div className="paper-end -mt-0.5" aria-hidden />
      </div>
      <div className="flex items-center justify-between gap-3 px-1 text-[13px]">
        <span className="money">
          {linesCopy(lineCount)} · {formatEur(totalCents)}
        </span>
        {guidanceFocus ? (
          // Giving out the leftovers starts from the lines.
          <GuidanceTarget stepId="allocation" focus={guidanceFocus}>
            {showLines}
          </GuidanceTarget>
        ) : (
          showLines
        )}
      </div>
      {joinedSeats.length > 0 ? (
        // Wider screens have the people in their own column.
        <div
          role="group"
          aria-labelledby="table-qr-joined"
          className="scroll-x-quiet flex items-center gap-3 overflow-x-auto px-1 text-[13px] md:hidden"
        >
          <span id="table-qr-joined" className="shrink-0">
            Влязоха:
          </span>
          {joinedSeats.map(({ seat, presence }) => (
            <button
              key={seat.id}
              type="button"
              onClick={() => onSeat(seat.id)}
              aria-label={`${seat.label}. ${presence}`}
              className="flex min-h-11 shrink-0 items-center gap-1.5"
            >
              <SeatAvatar seat={seat} />
              <span className="max-w-[12ch] truncate">{seat.label}</span>
            </button>
          ))}
        </div>
      ) : null}
    </>
  )
}

/** Exactly when the Pay step would show a Guest neither Revolut nor IBAN. */
function NoWayToPay(): ReactNode {
  const { status, openPaymentSettings } = usePaymentSettings()
  if (status !== 'unconfigured') return null
  return (
    <div className="mb-2 flex items-center justify-between gap-3 border-l-4 border-stamp bg-paper py-1.5 pr-2 pl-3 text-[13px] leading-snug text-ink">
      <p className="min-w-0">Няма как да ти преведат</p>
      <Button
        type="button"
        variant="outline"
        className="h-auto min-h-11 shrink-0 px-3 py-1 text-[12px] leading-tight whitespace-normal max-[419px]:w-[calc(15ch+1.75rem)]"
        onClick={openPaymentSettings}
      >
        Добави Revolut или IBAN
      </Button>
    </div>
  )
}
