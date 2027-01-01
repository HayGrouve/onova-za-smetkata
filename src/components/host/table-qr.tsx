import { useEffect } from 'react'
import type { ReactNode } from 'react'
import { usePaymentSettings } from '#/components/bills/payment-settings-provider.tsx'
import { useHostOnboarding } from '#/components/host-onboarding/host-onboarding-provider.tsx'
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
  whatToDo,
  lineCount,
  totalCents,
  joinedSeats,
  onSeat,
  saysNoWayToPay,
  onShowLines,
  guidanceFocus,
}: {
  restaurantName: string
  joinUrl: string
  /** The one instruction under the code. */
  whatToDo: string
  lineCount: number
  totalCents: number
  joinedSeats: RailSeat[]
  onSeat: (id: string) => void
  saysNoWayToPay: boolean
  onShowLines: () => void
  guidanceFocus?: GuidanceFocusHandle
}) {
  const { status } = usePaymentSettings()
  const noWayToPay = saysNoWayToPay && status === 'unconfigured'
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
      {noWayToPay ? <NoWayToPay /> : null}
      <div className="paper-shadow">
        <div className="paper paper-top thermal px-4 pb-1 text-center short:pt-3.5 short:pb-0.5">
          {/* Small enough for most names to keep to one line. */}
          <div className="[&>h2]:line-clamp-2 [&>h2]:text-[18px]">
            <RestaurantTitle name={restaurantName} />
          </div>
          {/* Above the code, so that on a short phone it is in sight; the box
              of the code must not cover the button. */}
          <div className="relative z-10 -my-1 flex items-center justify-between gap-2 text-[13px] short:-my-2">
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
          <JoinQr url={joinUrl} besidesPx={noWayToPay ? 48 : 0} />
          <p className="mt-2 text-[12px] leading-snug text-balance short:mt-1">
            {whatToDo}
          </p>
        </div>
        <div className="paper-end -mt-0.5 short:h-4!" aria-hidden />
      </div>
      {joinedSeats.length > 0 ? (
        // Wider screens have the people in their own column.
        <div
          role="group"
          aria-labelledby="table-qr-joined"
          className="scroll-x-quiet flex items-center gap-3 overflow-x-auto px-1 text-[13px] short:-mt-1 md:hidden"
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
export function NoWayToPay(): ReactNode {
  const { status, openPaymentSettings } = usePaymentSettings()
  const { noteNoWayToPayShown } = useHostOnboarding()
  const shown = status === 'unconfigured'
  // Sharing beside it does not ask the same again.
  useEffect(
    () => (shown ? noteNoWayToPayShown() : undefined),
    [shown, noteNoWayToPayShown],
  )
  if (!shown) return null
  return (
    <div className="mb-2 flex items-center justify-between gap-2 border-l-4 border-stamp bg-paper pr-1 pl-2.5 text-[12px] leading-snug text-ink short:mb-1">
      <p className="min-w-0">Няма как да ти преведат</p>
      <Button
        type="button"
        variant="ghost"
        // On two lines on a phone, so the words before it keep to one.
        className="h-auto min-h-11 shrink-0 px-2 py-1 text-[11px] leading-tight underline decoration-dotted underline-offset-2 whitespace-normal max-[419px]:w-[calc(14ch+1.5rem)]"
        onClick={openPaymentSettings}
      >
        Добави Revolut или IBAN
      </Button>
    </div>
  )
}
