import type { ConfirmOptions } from '#/lib/destructive-action-copy.ts'
import { formatEur } from '#/lib/format-currency.ts'
import type { MoneyMove } from '../../shared/money-moves.ts'

const DONE: Record<MoneyMove['how'], (name: string) => string> = {
  paid: (name) => `${name} вече плати.`,
  sent: (name) => `${name} вече отбеляза плащане.`,
  covered: (name) => `За ${name} вече е платено.`,
}

const THEN: Record<MoneyMove['kind'], (amount: string) => string> = {
  owesMore: (amount) => `Ще дължи още ${amount}.`,
  owesLess: (amount) => `Ще дължи ${amount} по-малко.`,
  getsBack: (amount) => `Ще получи обратно ${amount}.`,
  getsBackLess: (amount) => `Ще получи обратно ${amount} по-малко.`,
}

/** „Мария вече плати. Ще дължи още 2,84 €.“, one line per person. */
export function moneyMoveLines(
  moves: readonly MoneyMove[],
  nameOf: (seatId: string) => string,
): string[] {
  const seatIds = [...new Set(moves.map((move) => move.seatId))]
  return seatIds.map((seatId) => {
    const own = moves.filter((move) => move.seatId === seatId)
    return [
      DONE[own[0].how](nameOf(seatId)),
      ...own.map((move) => THEN[move.kind](formatEur(move.cents))),
    ].join(' ')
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
