import type { ConfirmOptions } from '#/lib/destructive-action-copy.ts'
import { formatEur } from '#/lib/format-currency.ts'
import { HOST_SLIP_COPY } from '#/lib/money-back-copy.ts'
import { joinLabels } from '#/lib/participant-labels.ts'
import type { SeatStatus } from '../../shared/live-receipt.ts'

/** People named in the dock; of more it says how many. */
const NAMED_MAX = 2
const LINES_MAX = 3
/** A longer name is cut, so the sum and the button keep their place. */
const NAME_CHARS = 14
/** About two lines of the narrowest phone. */
const WHO_CHARS = 76
/** Two such lines for sure, however the words break. */
const SURE_CHARS = 64

/** „Александрина…“; the „(2)“ that tells two people apart stays. */
export function cutName(name: string): string {
  const [, own, twin] = /^(.*?)( \(\d+\))?$/.exec(name) ?? [name, name, '']
  const letters = [...own]
  return letters.length > NAME_CHARS
    ? `${letters
        .slice(0, NAME_CHARS - 1)
        .join('')
        .replace(/[\s-]+$/, '')}…${twin || ''}`
    : name
}

/** „Мария“, „Мария и Петър“, „Мария, Петър и още 4“. */
function shortList(names: string[], max = NAMED_MAX): string {
  const shown = names.slice(0, max).map(cutName)
  return names.length > max
    ? `${shown.join(', ')} и още ${names.length - max}`
    : joinLabels(shown)
}

const many = (names: string[], one: string, more: string) =>
  `${shortList(names)} ${names.length === 1 ? one : more}.`

const units = (count: number) => (count === 1 ? '1 бройка' : `${count} бройки`)

/** What the dock says and offers on „Маса“ and „Плащане“ (`tableDock`). */
export const TABLE_DOCK_COPY = {
  choosing: 'Хората още избират.',
  nobodyYet: 'Още никой не е отворил линка.',
  noLines: 'На бележката още няма редове.',
  toLines: 'Към редовете',
  owes: (names: string[], amount: string) =>
    // After „и още 5“ a comma would count on.
    `Чакаме ${shortList(names)}${names.length > NAMED_MAX ? ':' : ','} ${amount}`,
  remind: 'Напомни в чата',
  /** Money that came by hand or by bank: „Получих“ is on „Плащане“. */
  gotItOtherwise: 'Платено в брой? Отбележи',
  /**
   * „Мария и Петър платиха. Иван още нищо не взе.“ Who came and took nothing
   * is never among those who paid. With no room for both, those who paid are
   * only counted: the faces have their marks.
   */
  who: (paid: string[], empty: string[]) => {
    const took = many(paid, 'плати', 'платиха')
    if (empty.length === 0) return took
    const nothing =
      empty.length > NAMED_MAX
        ? // „… и още 2 още нищо не взеха“ trips over itself.
          `Още нищо не взеха: ${shortList(empty)}.`
        : many(empty, 'още нищо не взе', 'още нищо не взеха')
    const paidText =
      `${took} ${nothing}`.length > WHO_CHARS && paid.length > 1
        ? `${paid.length} души платиха.`
        : took
    const both = `${paidText} ${nothing}`
    // How many took nothing matters more than a second name.
    return empty.length > NAMED_MAX && both.length > SURE_CHARS
      ? `${paidText} Още нищо не взеха: ${shortList(empty, 1)}.`
      : both
  },
  /** „Остават 5 бройки за 22,15 €: Снежанка, 2 × Бира и още 3 реда“ */
  left: (
    count: number,
    amount: string,
    lines: ReadonlyArray<{ name: string; free: number }>,
  ) => {
    const named = lines.slice(0, lines.length > LINES_MAX ? 2 : LINES_MAX)
    const list = named.map(lineText).join(', ')
    const more = lines.length - named.length
    return `${count === 1 ? 'Остава' : 'Остават'} ${units(count)} за ${amount}: ${list}${more > 0 ? ` и още ${more} реда` : ''}`
  },
  mine: (count: number) => (count === 1 ? 'Моя е' : 'Те са мои'),
  tookThem: (count: number) =>
    count === 1 ? '1 бройка е твоя' : `${count} бройки са твои`,
  /** The undo left some with the Host: somebody is on them too by now. */
  keptSome: (count: number) =>
    count === 1
      ? '1 бройка остана при теб: някой вече я дели с теб.'
      : `${count} бройки останаха при теб: някой вече ги дели с теб.`,
  somebodyMissing: 'Липсва някой? Покажи QR кода',
  /** „Да върнеш 8,80 € на Ани, 3,30 € на Боби“; of more people, the total. */
  giveBack: (to: ReadonlyArray<{ name: string; cents: number }>) =>
    `Да върнеш ${
      to.length > NAMED_MAX
        ? `${formatEur(to.reduce((sum, { cents }) => sum + cents, 0))} на ${shortList(to.map(({ name }) => name))}`
        : to
            .map(({ name, cents }) => `${formatEur(cents)} на ${cutName(name)}`)
            .join(', ')
    }`,
  show: 'Покажи',
  closeAnyway: 'Приключи все пак',
  allPaid: 'Всичко е платено.',
  nobodyOwes: 'Никой не дължи нищо.',
  close: 'Приключи',
} as const

function lineText({ name, free }: { name: string; free: number }): string {
  return free === 1 ? cutName(name) : `${free} × ${cutName(name)}`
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
