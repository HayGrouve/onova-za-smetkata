import type { ConfirmOptions } from '#/lib/destructive-action-copy.ts'
import { formatEur } from '#/lib/format-currency.ts'
import { HOST_SLIP_COPY } from '#/lib/money-back-copy.ts'
import { joinLabels } from '#/lib/participant-labels.ts'
import type { SeatStatus } from '../../shared/live-receipt.ts'

/** People or lines named in the dock; of more it says how many. */
const NAMED_MAX = 3

/** „Мария“, „Мария и Петър“, „Мария, Петър и още 4“. */
function shortList(names: string[]): string {
  return names.length > NAMED_MAX
    ? `${names.slice(0, NAMED_MAX - 1).join(', ')} и още ${names.length - NAMED_MAX + 1}`
    : joinLabels(names)
}

const many = (names: string[], one: string, more: string) =>
  `${shortList(names)} ${names.length === 1 ? one : more}`

const units = (count: number) => (count === 1 ? '1 бройка' : `${count} бройки`)

/** What the dock says and offers on „Маса“ and „Плащане“ (`tableDock`). */
export const TABLE_DOCK_COPY = {
  choosing: 'Хората още избират.',
  nobodyYet: 'Още никой не е отворил линка.',
  noLines: 'На бележката още няма редове.',
  toLines: 'Към редовете',
  owes: (names: string[], amount: string) =>
    `Чакаме ${shortList(names)}, ${amount}`,
  remind: 'Напомни в чата',
  /** Money that came by hand or by bank: „Получих“ is on „Плащане“. */
  gotItOtherwise: 'Платено в брой? Отбележи',
  paid: (names: string[]) => `${many(names, 'плати', 'платиха')}.`,
  /** Came in and took nothing: never among those who paid. */
  tookNothing: (names: string[]) =>
    `${many(names, 'още нищо не взе', 'още нищо не взеха')}.`,
  left: (count: number, amount: string) =>
    `${count === 1 ? 'Остава' : 'Остават'} ${units(count)} за ${amount}:`,
  /** „Снежанка, 2 × Бира и още 3“ */
  leftLines: (lines: ReadonlyArray<{ name: string; free: number }>) =>
    lines.length > NAMED_MAX
      ? shortList(lines.map(lineText))
      : lines.map(lineText).join(', '),
  mine: (count: number) => (count === 1 ? 'Моя е' : 'Те са мои'),
  tookThem: (count: number) =>
    count === 1 ? '1 бройка е твоя' : `${count} бройки са твои`,
  /** The undo left some with the Host: somebody is on them too by now. */
  keptSome: (count: number) =>
    count === 1
      ? '1 бройка остана при теб: някой вече я дели с теб.'
      : `${count} бройки останаха при теб: някой вече ги дели с теб.`,
  somebodyMissing: 'Липсва някой? Покажи QR кода',
  giveBack: (text: string) => `Да върнеш ${text}`,
  show: 'Покажи',
  closeAnyway: 'Приключи все пак',
  allPaid: 'Всичко е платено.',
  nobodyOwes: 'Никой не дължи нищо.',
  close: 'Приключи',
} as const

function lineText({ name, free }: { name: string; free: number }): string {
  return free === 1 ? name : `${free} × ${name}`
}

export interface CloseRow {
  id: string
  label: string
  status: SeatStatus
  units: number
  /** What the person paid, less what went back. */
  paidCents: number
  /** Somebody else paid for them. */
  paidByLabel: string | null
  owedCents: number
}

function closeValue(row: CloseRow): string {
  if (row.status === 'host') return formatEur(row.owedCents)
  if (row.status === 'paid' && row.paidCents > 0) {
    const amount = formatEur(row.paidCents)
    return row.paidByLabel
      ? HOST_SLIP_COPY.paidBy(row.paidByLabel, amount)
      : HOST_SLIP_COPY.paid(amount)
  }
  return row.units === 0 ? 'нищо не взе' : HOST_SLIP_COPY.owesNothing
}

/** „Приключваш ли?“: who paid what, who took nothing, and the Host's part. */
export function getCloseCopy(rows: readonly CloseRow[]): ConfirmOptions {
  const guestsFirst = [...rows].sort(
    (a, b) => Number(a.status === 'host') - Number(b.status === 'host'),
  )
  return {
    title: 'Приключваш ли?',
    rows: guestsFirst.map((row) => ({
      key: row.id,
      label: row.status === 'host' ? 'Ти' : row.label,
      value: closeValue(row),
    })),
    description: 'После сметката не може да се променя.',
    confirmLabel: TABLE_DOCK_COPY.close,
    cancelLabel: 'Назад',
    variant: 'default',
  }
}
