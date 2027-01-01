import type { ConfirmOptions } from '#/lib/destructive-action-copy.ts'
import { formatEur } from '#/lib/format-currency.ts'
import type { MoneyMove } from '../../shared/money-moves.ts'

const DONE: Record<MoneyMove['how'], (name: string) => string> = {
  paid: (name) => `${name} вече плати.`,
  sent: (name) => `${name} вече отбеляза плащане.`,
  covered: (name) => `За ${name} вече е платено.`,
  coveredSent: (name) => `За ${name} вече е отбелязано плащане.`,
}

function thenText(move: MoneyMove): string {
  const { owesCents, backCents, hadBackCents } = move
  const parts = [
    ...(backCents > 0
      ? [`ще получи обратно ${formatEur(backCents)}`]
      : hadBackCents > 0
        ? [`няма да получи обратно ${formatEur(hadBackCents)}`]
        : []),
    ...(owesCents > 0
      ? [`ще дължи ${hadBackCents > 0 ? '' : 'още '}${formatEur(owesCents)}`]
      : []),
  ]
  return parts.length > 0 ? parts.join(', ') : 'няма да дължи нищо повече'
}

/**
 * „Мария вече плати. Ще дължи още 2,84 €.“, one line per person; with money
 * already to give back just what comes of it: „Мария ще получи обратно
 * 8,77 €.“
 */
export function moneyMoveLines(
  moves: readonly MoneyMove[],
  nameOf: (seatId: string) => string,
): string[] {
  return moves.map((move) => {
    const name = nameOf(move.seatId)
    const then = thenText(move)
    return move.hadBackCents > 0
      ? `${name} ${then}.`
      : `${DONE[move.how](name)} ${then[0].toUpperCase()}${then.slice(1)}.`
  })
}

/**
 * Asked before a change that moves the sum of somebody who already paid.
 * `base` is the question the action asks anyway („Изтриване на ред?“): the
 * lines join it, so there is one dialog, never two.
 */
export function getMoneyMoveCopy(
  lines: string[],
  base?: ConfirmOptions,
): ConfirmOptions {
  if (base) {
    return {
      ...base,
      description: undefined,
      reasons: [
        ...lines,
        ...(base.description ? [base.description] : []),
        ...(base.reasons ?? []),
      ],
    }
  }
  return {
    title: 'Сумите се променят',
    reasons: lines,
    confirmLabel: 'Промени',
    cancelLabel: 'Назад',
    variant: 'default',
  }
}
