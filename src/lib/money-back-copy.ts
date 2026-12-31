import { joinLabels } from '#/lib/participant-labels.ts'

/**
 * Whose seats a person's overpay sits on, after „за“: „Мария“, or „себе си и
 * Мария“ when it is also on their own seat. null: only their own seat.
 */
export function overpayForWhom(input: {
  self: boolean
  others: readonly string[]
}): string | null {
  if (input.others.length === 0) return null
  return joinLabels([...(input.self ? ['себе си'] : []), ...input.others])
}

const forPart = (whom: string | null) => (whom ? ` за ${whom}` : '')

/** Everything a Host's Slip says. Amounts come in already formatted. */
export const HOST_SLIP_COPY = {
  host: 'домакин',
  hostShare: (amount: string) => `твой дял ${amount}`,
  owesNothing: 'не дължи',
  paidStamp: 'Платено',
  waitStamp: 'Чака',
  /** Subtitle, one figure each so a label never wraps away from its number. */
  paid: (amount: string) => `платени ${amount}`,
  /** A Covered seat: all its money came from one other person. */
  paidBy: (name: string, amount: string) => `платено от ${name} ${amount}`,
  share: (amount: string) => `дял ${amount}`,
  units: (count: number) => `${count} бр.`,
  tipOnly: (amount: string) => `още нищо, бакшиш ${amount}`,
  nothingYet: 'още нищо не е отбелязано',
  transferMarked: (amount: string) => `отбеляза превод ${amount}`,
  cashPromised: (amount: string) => `ще даде ${amount} в брой`,
  paysOther: (name: string) => `плаща ${name}`,
  /** What the person sent in all, when they also paid for others. */
  gaveInAll: (amount: string) => `даде общо ${amount}`,
  /** On the sender's own Slip, with „Върнах ги“: the sum across the bill. */
  overpaid: (name: string, amount: string, whom: string | null) =>
    `${name} даде ${amount} повече${forPart(whom)}.`,
  returned: (amount: string, name: string, whom: string | null) =>
    `Върнати ${amount} на ${name}${forPart(whom)}.`,
  /**
   * On a seat someone else paid for: a note only, with no amount, since the
   * sender's own Slip has the sum and the button.
   */
  coveredOverpaid: (from: string, seat: string) =>
    `${from} даде повече за ${seat}. Връщаш ги на ${from}.`,
  coveredReturned: (from: string) => `Върнати на ${from}.`,
  gaveBack: 'Върнах ги',
  gaveBackAria: (amount: string, name: string) => `Върнах ${amount} на ${name}`,
  gaveBackToast: (amount: string, name: string) =>
    `Върнати ${amount} на ${name}`,
  /** Takes back the newest „Върнах ги“ only, so it names its amount. */
  undoRefund: (amount: string) => `Отмени връщането на ${amount}`,
  refundUndone: 'Връщането е отменено',
  /** Money that came outside the app: in hand or by bank, we do not ask. */
  received: 'Получих',
  receivedAria: (name: string) => `Получих парите от ${name}`,
  /** Kept with the payment; says nothing about how the money came. */
  receivedNote: 'Получено',
  remind: 'Напомни',
  remindTitle: 'Напомняне',
  remindText: (name: string, where: string, amount: string, link: string) =>
    `Здрасти, ${name}! За ${where} остава ${amount}.${link ? ` Може да платиш от линка: ${link}` : ''}`,
  remindCopied: 'Напомнянето е копирано',
  paidToast: (name: string) => `${name}: платено`,
  breakdownAria: (name: string) => `Разбивка за ${name}`,
} as const

/** What a Guest phone says about money paid above a Share. */
export const GUEST_MONEY_COPY = {
  /** This phone's own money. */
  overpaidMine: (amount: string, forName: string | null) =>
    `Даде ${amount} повече${forPart(forName)}.`,
  askMine: (host: string) => `Кажи на ${host} да ти ги върне.`,
  /** A Covered seat's own cash. */
  overpaidOther: (from: string, amount: string, forName: string | null) =>
    `${from} даде ${amount} повече${forPart(forName)}.`,
  askOther: (host: string, from: string) =>
    `Кажи на ${host} да ги върне на ${from}.`,
  returned: (host: string, amount: string) => `${host} ти върна ${amount}.`,
  returnedAfterSent: (sent: string, host: string, amount: string) =>
    `Ти прати ${sent}, ${host} ти върна ${amount}.`,
  settled: 'Сметката ти е чиста.',
  /** Money for this phone's seats, marked from another phone, waits. */
  waitingOwn: 'Вече е отбелязано плащане за теб. Не плащай втори път.',
  waitingOther: (names: string) =>
    `Вече е отбелязано плащане за ${names}. Не плащай втори път.`,
  waitingAsk: (host: string) =>
    `Чака потвърждение от ${host}. Ако е грешка, помоли ${host} да отхвърли плащането.`,
  waitingDrop: (names: string) =>
    `За да платиш само останалото, върни се при бележката и махни ${names} от хората, за които плащаш.`,
  /** The Pay step's big number once settled (`settledBigNumber`). */
  gave: 'Ти даде',
  paidFor: (names: readonly string[]) => `Платено за ${joinLabels([...names])}`,
  share: 'Твоят дял',
} as const
