import { AnimatePresence, motion } from 'motion/react'
import type { ReactNode } from 'react'
import { AlertTriangleIcon, MinusIcon, MoreHorizontalIcon } from 'lucide-react'
import { SeatAvatar, useSeatLookup } from '#/components/receipt/seats.tsx'
import { useLongPress } from '#/hooks/use-long-press.ts'
import { formatEur } from '#/lib/format-currency.ts'
import { cn } from '#/lib/utils.ts'
import { unitKey } from '../../../shared/claim-groups.ts'
import type { ClaimGroup, UnitRef } from '../../../shared/claim-groups.ts'

/**
 * paint: host has a seat as the brush, a tap gives that seat a Unit.
 * inspect: host without a brush, a tap opens the line's Units.
 * claim: guest, a tap takes a Unit.
 * readonly: final or settling, no taps.
 */
export type LineMode = 'paint' | 'inspect' | 'claim' | 'readonly'

/** „Ани, Боби и още 3“: a whole table in one hint would push the line wide. */
function fewNames(names: string[], max: number) {
  if (names.length <= max) return names.join(', ')
  return `${names.slice(0, max).join(', ')} и още ${names.length - max}`
}

/**
 * One receipt line (a Claim group). The whole line is the tap target; one
 * slot per Unit shows who has it: dashed when free, seat avatars when taken.
 */
export function ClaimLine({
  group,
  membersOf,
  mode,
  highlightIds = [],
  countIds = highlightIds,
  countFor,
  open = false,
  error,
  onTap,
  onMore,
  onReleaseUnit,
  tapLabel,
  after,
}: {
  group: ClaimGroup
  membersOf: (unit: UnitRef) => string[]
  mode: LineMode
  /** Seats to emphasise: the guest's own seats, or the host's brush. */
  highlightIds?: string[]
  /** Seats counted in „твои N“ (the seat being marked for). */
  countIds?: string[]
  /** Guest phone marking for someone else: their name, instead of „твои“. */
  countFor?: string
  open?: boolean
  error?: string | null
  onTap?: () => void
  onMore?: () => void
  /** Guest: tapping your own avatar in a slot gives that Unit back. */
  onReleaseUnit?: (unit: UnitRef, seatId: string) => void
  /** Accessible name of the tap action, e.g. „Мое“. */
  tapLabel?: string
  /** Rendered inside the line under it (the line's Units panel). */
  after?: ReactNode
}) {
  const count = group.units.length
  const members = group.units.map((unit) => membersOf(unit))
  const claimed = members.filter((ids) => ids.length > 0).length
  const free = count - claimed
  const untouched = claimed === 0
  const mine = members.filter((ids) =>
    ids.some((id) => countIds.includes(id)),
  ).length
  const seatOf = useSeatLookup()
  /** Everyone on these Units but the seat counted in „твои N“, each once. */
  const othersOn = (units: string[][]) =>
    [...new Set(units.flat())]
      .filter((id) => !countIds.includes(id))
      .map((id) => seatOf(id)?.label ?? 'друг')
  const others = othersOn(members)
  const sharedWith = othersOn(
    members.filter((ids) => ids.some((id) => countIds.includes(id))),
  )
  // The Host's brush is somebody else: their Units are not „твои“.
  const whose =
    mode === 'paint'
      ? `за ${seatOf(countIds[0])?.label ?? 'друг'}`
      : countFor
        ? `за ${countFor}`
        : 'твои'
  /** Who taps here takes one Unit, so its price is what the line says. */
  const perUnit = mode === 'claim'
  // The avatars are hidden from screen readers: the name says who they are.
  const heldBy = [
    mine > 0 ? `, ${whose} ${mine}` : '',
    others.length > 0
      ? `, взето ${mine > 0 ? 'и ' : ''}от ${fewNames(others, 3)}`
      : '',
  ].join('')
  const tappable = mode !== 'readonly' && !!onTap
  const hold = useLongPress(
    onMore && mode !== 'readonly' ? () => onMore() : undefined,
  )

  const hint =
    mode === 'claim' && mine > 0 ? (
      <>
        {count > 1 ? (
          <>
            {whose}:{' '}
            <span data-testid={`claim-count-${group.itemIds[0]}`}>{mine}</span>
            <span className="font-normal text-ink-muted"> от {count}</span>
          </>
        ) : (
          (countFor && whose) || 'твое'
        )}
        {sharedWith.length > 0 ? `, делиш с ${fewNames(sharedWith, 2)}` : null}
      </>
    ) : untouched && mode !== 'readonly' ? (
      'никой още'
    ) : null

  return (
    <motion.li
      data-line={group.key}
      data-testid={`claim-group-${group.itemIds[0]}`}
      layout="position"
      className={cn('relative -mx-2 list-none', open && 'bg-paper-2')}
    >
      <div className="flex items-stretch">
        <div className="relative min-w-0 flex-1">
          <button
            type="button"
            disabled={!tappable}
            onClick={() => {
              if (hold.endedHold()) return
              if (tappable) onTap()
            }}
            {...hold.holdProps(undefined)}
            className={cn(
              'absolute inset-0 transition-colors disabled:cursor-default',
              tappable && 'hover:bg-paper-2 active:bg-paper-2',
            )}
            aria-label={`${tapLabel ? `${tapLabel}: ` : ''}${group.name}, ${formatEur(group.unitPriceCents)} за бройка, свободни ${free} от ${count}${heldBy}`}
          />
          <div className="pointer-events-none relative min-h-[60px] px-2 py-2.5">
            <span
              className={cn(
                'flex items-baseline',
                untouched &&
                  mode !== 'readonly' &&
                  !perUnit &&
                  'text-ink-muted',
              )}
            >
              <span
                className={cn(
                  'min-w-0 font-medium',
                  untouched && mode !== 'readonly' && !perUnit && 'italic',
                )}
              >
                {group.name}
              </span>
              <span className="leader" aria-hidden />
              <span
                className={cn(
                  'shrink-0',
                  perUnit ? 'text-[14px] font-bold' : 'font-semibold',
                )}
              >
                {formatEur(group.unitPriceCents * (perUnit ? 1 : count))}
              </span>
            </span>
            <span className="mt-1.5 flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5">
              <span className="min-w-0 text-[11px] text-ink-muted">
                {perUnit && mine > 0
                  ? null
                  : count > 1 && !perUnit
                    ? `${count} × ${formatEur(group.unitPriceCents)}`
                    : `${count} бр.`}
                {hint ? (
                  <>
                    {perUnit && mine > 0 ? null : <span aria-hidden> / </span>}
                    <span className={cn(mine > 0 && 'font-semibold text-ink')}>
                      {hint}
                    </span>
                  </>
                ) : null}
              </span>
              <Slots
                group={group}
                members={members}
                highlightIds={highlightIds}
                onReleaseUnit={mode === 'claim' ? onReleaseUnit : undefined}
              />
            </span>
          </div>
        </div>
        {onMore && mode !== 'readonly' ? (
          <button
            type="button"
            onClick={onMore}
            aria-expanded={open}
            aria-label={`Бройки на ${group.name}`}
            className={cn(
              'flex w-11 shrink-0 items-center justify-center text-ink-muted hover:text-ink',
              open && 'text-ink',
            )}
          >
            <MoreHorizontalIcon
              className="size-5"
              strokeWidth={1.75}
              aria-hidden
            />
          </button>
        ) : null}
      </div>
      <AnimatePresence initial={false}>
        {error ? (
          <motion.p
            role="alert"
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            className="flex items-center gap-1.5 overflow-hidden px-2 pb-2 text-[11px] font-semibold text-ink"
          >
            <AlertTriangleIcon
              className="size-3.5 shrink-0 text-stamp"
              strokeWidth={2}
              aria-hidden
            />
            {error}
          </motion.p>
        ) : null}
      </AnimatePresence>
      {after}
    </motion.li>
  )
}

/**
 * One slot per Unit: dashed when free, seat avatars when taken (stacked when
 * shared). On a guest phone your own slots are buttons with a minus badge,
 * a finger wide each; only where many Units share a line do they sit closer
 * (the line's panel has the big „−“ for those).
 */
function Slots({
  group,
  members,
  highlightIds,
  onReleaseUnit,
}: {
  group: ClaimGroup
  members: string[][]
  highlightIds: string[]
  onReleaseUnit?: (unit: UnitRef, seatId: string) => void
}) {
  const seatOf = useSeatLookup()
  const many = group.units.length > 6
  const releasable =
    !!onReleaseUnit &&
    members.some((ids) => ids.some((id) => highlightIds.includes(id)))
  return (
    <span
      data-slots
      className={cn(
        'ml-auto flex min-w-0 flex-wrap items-center justify-end',
        // The buttons' height goes into the line's own padding.
        releasable ? '-my-[11px] gap-x-1' : 'gap-2',
      )}
    >
      {group.units.map((unit, unitIdx) => {
        const ids = members[unitIdx] ?? []
        const key = unitKey(unit)
        if (ids.length === 0) {
          return (
            <span
              key={key}
              data-free
              className={cn(
                'inline-block rounded-full border-[1.5px] border-dashed border-ink-muted',
                many ? 'size-4' : 'size-[22px]',
              )}
            />
          )
        }
        const heldBy = ids.find((id) => highlightIds.includes(id))
        const avatars = (
          <AnimatePresence initial={false}>
            {ids.map((id, i) => {
              const seat = seatOf(id)
              if (!seat) return null
              return (
                <motion.span
                  key={id}
                  initial={{ scale: 0.2, y: -18, opacity: 0 }}
                  animate={{ scale: 1, y: 0, opacity: 1 }}
                  exit={{ scale: 0.2, opacity: 0 }}
                  transition={{
                    type: 'spring',
                    stiffness: 520,
                    damping: 18,
                    delay: 0.35,
                  }}
                  className={cn('inline-flex', i > 0 && '-ml-1')}
                  title={seat.label}
                >
                  <SeatAvatar
                    seat={seat}
                    size="xs"
                    className="ring-[1.5px] ring-paper"
                  />
                </motion.span>
              )
            })}
          </AnimatePresence>
        )
        const slotClass = cn(
          'relative inline-flex items-center rounded-full',
          ids.length > 1 && 'bg-paper-2 p-px pr-1',
          heldBy && 'outline-2 outline-offset-1 outline-ink outline-solid',
        )
        const share =
          ids.length > 1 ? (
            <span className="ml-0.5 text-[10px] font-semibold text-ink-muted">
              1/{ids.length}
            </span>
          ) : null
        if (heldBy && onReleaseUnit) {
          return (
            <button
              key={key}
              type="button"
              onClick={() => onReleaseUnit(unit, heldBy)}
              aria-label={`Върни бройка ${unitIdx + 1} от ${group.name}${ids.length > 1 ? ', махни ме от споделената' : ''}`}
              className={cn(
                'pointer-events-auto grid h-11 place-items-center',
                many ? 'min-w-8' : 'min-w-11',
              )}
            >
              <span className={slotClass}>
                {avatars}
                {share}
                <span className="absolute -right-1.5 -bottom-1.5 grid size-[14px] place-items-center rounded-full bg-ink text-paper ring-[1.5px] ring-paper">
                  <MinusIcon
                    className="size-2.5"
                    strokeWidth={3.5}
                    aria-hidden
                  />
                </span>
              </span>
            </button>
          )
        }
        return (
          <span key={key} className={slotClass}>
            {avatars}
            {share}
          </span>
        )
      })}
    </span>
  )
}
