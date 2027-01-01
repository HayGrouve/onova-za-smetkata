import { motion, useReducedMotion } from 'motion/react'
import { useRef, useState } from 'react'
import type { ReactNode, Ref } from 'react'
import { MinusIcon, PlusIcon, UsersIcon, XIcon } from 'lucide-react'
import { SeatAvatar, useSeats } from '#/components/receipt/seats.tsx'
import { Button } from '#/components/ui/button.tsx'
import { formatEur } from '#/lib/format-currency.ts'
import { joinLabels } from '#/lib/participant-labels.ts'
import { cn } from '#/lib/utils.ts'
import { unitKey } from '../../../shared/claim-groups.ts'
import type {
  ClaimGroup,
  ClaimGroupSeatView,
  UnitRef,
} from '../../../shared/claim-groups.ts'
import { splitUnitShareAmongAssignees } from '../../../shared/unit-share-allocation.ts'
import { freeUnitsWord } from '../../../shared/unit-coverage.ts'

/**
 * The small panel that opens under a receipt line. Once open, it scrolls clear
 * of the dock pinned over the page (the root's `scroll-padding-bottom`); with
 * reduced motion it jumps there. The panel, not the line with it: on a low
 * phone the two together are taller than the space the root leaves, and the
 * panel's buttons would stay under the dock.
 */
export function LinePanel({
  title,
  onClose,
  closeRef,
  children,
}: {
  title: string
  onClose: () => void
  /** „Затвори“: always there, for a focus whose own button goes away. */
  closeRef?: Ref<HTMLButtonElement>
  children: ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  const reduceMotion = useReducedMotion()
  function clearOfDock() {
    ref.current?.scrollIntoView({
      block: 'nearest',
      behavior: reduceMotion ? 'auto' : 'smooth',
    })
  }
  function close() {
    // The button goes away under the focus: back to what opened the panel.
    ref.current
      ?.closest('[data-line]')
      ?.querySelector<HTMLElement>('[aria-expanded]')
      ?.focus({ preventScroll: true })
    onClose()
  }
  return (
    <motion.div
      ref={ref}
      onAnimationComplete={(target) => {
        if (typeof target === 'object' && 'height' in target && target.height)
          clearOfDock()
      }}
      initial={{ height: 0, opacity: 0 }}
      animate={{ height: 'auto', opacity: 1 }}
      exit={{ height: 0, opacity: 0 }}
      transition={{ type: 'spring', stiffness: 380, damping: 36 }}
      className="overflow-hidden bg-paper-2"
      role="region"
      aria-label={title}
    >
      <div className="border-l-[3px] border-ink px-3 pt-1 pb-3">
        <div className="flex items-center justify-between">
          <h3 className="font-sans text-[11px] font-semibold tracking-wide text-ink-muted uppercase">
            {title}
          </h3>
          <button
            ref={closeRef}
            type="button"
            onClick={close}
            aria-label="Затвори"
            className="-mr-2 grid size-11 shrink-0 place-items-center text-ink-muted hover:text-ink"
          >
            <XIcon className="size-4" strokeWidth={1.75} aria-hidden />
          </button>
        </div>
        {children}
      </div>
    </motion.div>
  )
}

export interface LineActions {
  take: () => Promise<unknown>
  takeAll: () => Promise<unknown>
  release: () => Promise<unknown>
  /** False when refused: the panel then keeps the people picked. */
  share: (withIds: string[], unit?: UnitRef) => Promise<boolean>
  join: (unit: UnitRef) => Promise<unknown>
  leave: (unit: UnitRef) => Promise<unknown>
}

/**
 * Claiming one line for one seat: a quantity stepper, sharing a Unit with
 * chosen people (price preview), and joining a Unit someone already has.
 * Only what can be done now is there: with no Unit to share, joining one is.
 */
export function ClaimLineDrawer({
  group,
  view,
  actorId,
  title,
  forName,
  participants,
  labels,
  actions,
  onClose,
}: {
  group: ClaimGroup
  view: ClaimGroupSeatView
  actorId: string
  title: string
  /** Marking for a Covered seat: their name, where it else says „ти“. */
  forName?: string
  participants: Array<{ id: string; sortOrder: number }>
  labels: Record<string, string>
  actions: LineActions
  onClose: () => void
}) {
  const seats = useSeats()
  const [withIds, setWithIds] = useState<string[]>([])
  /** Editing who else is on one of the actor's Shared Units. */
  const [editing, setEditing] = useState<UnitRef | null>(null)
  const others = seats.filter((seat) => seat.id !== actorId)
  const canShare =
    editing !== null || view.mySoloUnits.length > 0 || view.freeUnits.length > 0
  const preview =
    withIds.length > 0
      ? (splitUnitShareAmongAssignees(
          group.unitPriceCents,
          [actorId, ...withIds],
          participants,
        ).find((portion) => portion.id === actorId)?.cents ?? 0)
      : 0
  /** With nothing of theirs and nothing free there is no count to change. */
  const canCount =
    group.units.length > 1 &&
    (view.myUnitCount > 0 || view.freeUnits.length > 0)
  const whose = forName ? `за ${forName}` : 'твои'
  const names = (ids: string[]) =>
    joinLabels(ids.map((id) => labels[id] ?? 'Участник'))

  const closeButton = useRef<HTMLButtonElement>(null)
  /** For a button its own action takes away: the focus goes to „Затвори“. */
  const thenGone = (act: () => Promise<unknown>) => () => {
    closeButton.current?.focus({ preventScroll: true })
    void act()
  }

  async function submitShare() {
    // Cleared at once, so a slow answer never invites a second share.
    setWithIds([])
    setEditing(null)
    if (!(await actions.share(withIds, editing ?? undefined))) {
      setWithIds(withIds)
      setEditing(editing)
    }
  }

  return (
    <LinePanel title={title} onClose={onClose} closeRef={closeButton}>
      {canCount ? (
        <div className="flex flex-wrap items-center gap-3 pb-3">
          <div
            className="flex items-center rounded-full border-2 border-ink"
            role="group"
            aria-label={`Бройки ${group.name}`}
          >
            <button
              type="button"
              aria-label={`Една ${group.name} по-малко`}
              disabled={view.mySoloUnits.length === 0}
              onClick={() => void actions.release()}
              className="grid size-11 place-items-center disabled:opacity-30"
            >
              <MinusIcon className="size-4" strokeWidth={2} aria-hidden />
            </button>
            <span
              className="w-8 text-center font-display text-[16px] font-bold"
              aria-live="polite"
            >
              {view.myUnitCount}
            </span>
            <button
              type="button"
              aria-label={`Още една ${group.name}`}
              disabled={view.freeUnits.length === 0}
              onClick={() => void actions.take()}
              className="grid size-11 place-items-center disabled:opacity-30"
            >
              <PlusIcon className="size-4" strokeWidth={2} aria-hidden />
            </button>
          </div>
          <span className="text-[11px] leading-snug text-ink-muted">
            {view.myUnitCount > 0
              ? `${whose} ${formatEur(view.myShareCents)}`
              : forName
                ? `${forName} още няма`
                : 'още нямаш'}
            <br />
            ничии {view.freeUnits.length} от {view.totalUnits}
          </span>
          {/* Its place stays when one Unit or none is left: a tap on the
              line with the panel open must not move the lines below. */}
          {group.units.length > 2 ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className={cn(
                'ml-auto',
                view.freeUnits.length < 2 && 'invisible',
              )}
              onClick={thenGone(actions.takeAll)}
            >
              Вземи всички {view.freeUnits.length}
            </Button>
          ) : null}
        </div>
      ) : null}

      {group.units.length === 1 &&
      view.mySoloUnits.length + view.freeUnits.length > 0 ? (
        <div className="flex min-h-11 items-center gap-2 pb-2 text-[12px]">
          <span className="min-w-0 flex-1">
            {view.freeUnits.length > 0
              ? freeUnitsWord(1)
              : forName
                ? `За ${forName}`
                : 'Твое'}
            , {formatEur(group.unitPriceCents)}
          </span>
          {view.freeUnits.length > 0 ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-label={`Вземи: ${group.name}`}
              onClick={thenGone(actions.take)}
            >
              Вземи
            </Button>
          ) : (
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-label={`Махни: ${group.name}`}
              onClick={thenGone(actions.release)}
            >
              Махни
            </Button>
          )}
        </div>
      ) : null}

      {view.mySharedUnits.length > 0 ? (
        <ul className="mb-3 space-y-1">
          {view.mySharedUnits.map((shared) => (
            <li
              key={unitKey(shared.unit)}
              className="flex min-h-11 items-center gap-2 text-[12px]"
            >
              <UsersIcon
                className="size-4 shrink-0 text-ink-muted"
                strokeWidth={1.75}
                aria-hidden
              />
              <span className="min-w-0 flex-1">
                {forName ? `${forName} дели` : 'Делиш'} с{' '}
                {names(shared.coMemberIds)}, {whose}{' '}
                {formatEur(shared.myShareCents)}
              </span>
              <button
                type="button"
                className="min-h-11 px-1.5 text-[11px] font-semibold underline decoration-dotted decoration-2 underline-offset-4"
                onClick={() => {
                  setEditing(shared.unit)
                  setWithIds(shared.coMemberIds)
                }}
              >
                Промени
              </button>
              <button
                type="button"
                className="min-h-11 px-1.5 text-[11px] font-semibold underline decoration-dotted decoration-2 underline-offset-4"
                onClick={thenGone(() => actions.leave(shared.unit))}
              >
                {forName ? `Махни ${forName}` : 'Махни ме'}
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      {canShare ? (
        <div className="rule pt-2">
          <p className="mb-1.5 text-[12px] font-semibold">
            {editing
              ? forName
                ? `С кого ${forName} дели тази бройка?`
                : 'С кого делиш тази бройка?'
              : forName
                ? `${forName} дели ли бройка? Сподели с:`
                : 'Дели ли бройка? Сподели с:'}
          </p>
          <div className="scroll-x-quiet -mx-1 flex gap-1 overflow-x-auto px-1">
            {others.map((seat) => {
              const on = withIds.includes(seat.id)
              return (
                <button
                  key={seat.id}
                  type="button"
                  aria-pressed={on}
                  onClick={() =>
                    setWithIds((ids) =>
                      on
                        ? ids.filter((id) => id !== seat.id)
                        : [...ids, seat.id],
                    )
                  }
                  className={cn(
                    'flex min-h-11 shrink-0 items-center gap-1.5 rounded-full border-2 py-1 pr-3 pl-1 text-[12px]',
                    on
                      ? 'border-ink bg-paper font-semibold'
                      : 'border-transparent',
                  )}
                >
                  <SeatAvatar seat={seat} size="sm" />
                  {seat.label}
                </button>
              )
            })}
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-3">
            <Button
              type="button"
              variant="secondary"
              disabled={withIds.length === 0}
              onClick={thenGone(submitShare)}
            >
              {editing ? 'Запази' : 'Сподели 1 бройка'}
            </Button>
            {editing ? (
              <button
                type="button"
                className="min-h-11 text-[11px] underline decoration-dotted decoration-2 underline-offset-4"
                onClick={() => {
                  setEditing(null)
                  setWithIds([])
                }}
              >
                Откажи
              </button>
            ) : null}
            <span className="text-[11px] text-ink-muted">
              {withIds.length > 0
                ? `${forName ? `${forName} плаща` : 'ти плащаш'} ${formatEur(preview)}`
                : 'Избери с кого.'}
            </span>
          </div>
        </div>
      ) : null}

      {view.joinOptions.length > 0 ? (
        // Parted from what is above it, when there is something.
        <div
          className={cn(
            (canCount || canShare || view.mySharedUnits.length > 0) &&
              'rule mt-3 pt-2',
          )}
        >
          <p className="mb-1 text-[12px] font-semibold">
            {forName
              ? `${forName} дели ли чужда бройка?`
              : 'Дели ли чужда бройка?'}
          </p>
          {view.joinOptions.slice(0, 3).map((option) => (
            <div
              key={option.memberIds.join('+')}
              className="flex min-h-11 items-center gap-2 text-[12px]"
            >
              <span className="min-w-0 flex-1">
                При {names(option.memberIds)}, {forName ?? 'ти'} ще{' '}
                {forName ? 'плати' : 'платиш'}{' '}
                <b>{formatEur(option.joinedShareCents)}</b>
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={thenGone(() => actions.join(option.units[0]))}
              >
                Споделихме я
              </Button>
            </div>
          ))}
        </div>
      ) : null}
    </LinePanel>
  )
}
