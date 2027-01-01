/** What the Pay step says about the ways to pay and what waits. */
export const PAY_COPY = {
  /** The phone could not confirm its seat: no amount to pay meanwhile. */
  waitsForConnection: 'Проверяваме връзката',
  waitsForConnectionWhy:
    'Сумата ще се покаже, щом се свържем. Опитваме сами. Ако се бави, провери интернета.',
  cash: 'Ще дам в брой',
  /** Under the big number while the Host has not confirmed yet. */
  cashLabel: 'Ще дадеш в брой',
  transferLabel: 'За превод',
  next: (host: string) =>
    `Тук ще се появи печат „Платено“, щом ${host} потвърди.`,
  cashNext: (host: string) =>
    `Дай парите на ${host}. После тук ще се появи печат „Платено“.`,
  cancelCash: 'Отмени, ще платя по друг начин',
  cancelTransfer: 'Отмени, няма превод',
  /**
   * The payment is marked only on this phone so far. „Съобщението“, never
   * „преводът“: what goes by itself is the news, not the money.
   */
  undelivered: (host: string, cash: boolean) =>
    cash
      ? `${host} още не знае, че ще дадеш в брой. Съобщението ще тръгне само, щом има връзка.`
      : `${host} още не знае за превода ти. Съобщението ще тръгне само, щом има връзка. Не плащай втори път.`,
  /** Nobody but the Guest can say it now, so the last word is to say it. */
  refused: (host: string, why: string, cash: boolean) =>
    `Съобщението не стигна до ${host}. ${why} Ако вече ${cash ? 'даде парите' : 'прати парите'}, кажи на ${host}.`,
  /** Someone else's payment settled the seat; this one is on nobody's list. */
  coveredByOther: (
    payer: string,
    host: string,
    amount: string,
    cash: boolean,
  ) =>
    `${payer} вече плати вместо теб. Ако и ти ${cash ? `даде ${amount} в брой` : `прати ${amount}`}, кажи на ${host}.`,
  /** The bill changed first: the Host sees a part (`arrived`), or nothing. */
  arrivedForLess: (host: string, amount: string, arrived: string | null) =>
    `Отбеляза превод ${amount}, но ${host} ${arrived ? `вижда само ${arrived}` : 'не го вижда, защото сметката се промени'}. Ако прати ${amount}, кажи на ${host}.`,
  retryNow: 'Опитай сега',
  /** The phone cannot send it any more, its seat is gone: the Guest has to. */
  lost: (host: string, amount: string, cash: boolean) =>
    cash
      ? `Отбеляза, че ще дадеш ${amount} в брой, но ${host} не знае. Кажи на ${host}.`
      : `Отбеляза превод ${amount}, но ${host} не знае. Кажи на ${host} и не плащай втори път.`,
  /** The bill closed meanwhile, so nobody can say whether it got there. */
  lostOnClosed: (host: string, amount: string, cash: boolean) =>
    cash
      ? `Отбеляза, че ще дадеш ${amount} в брой. Сметката вече е приключена. Попитай ${host} дали знае.`
      : `Отбеляза превод ${amount}. Сметката вече е приключена. Попитай ${host} дали знае за него.`,
  noDetails: (host: string) =>
    `Още няма Revolut или IBAN за плащане. Дай парите в брой или питай ${host}.`,
  /** „Копирай IBAN“ copied nothing: nothing is marked until the Guest says so. */
  copyFailed:
    'IBAN не се копира. Задръж върху него и го копирай. После отбележи превода, за да го види домакинът.',
  copyFailedSent: 'IBAN не се копира. Задръж върху него и го копирай.',
  markTransfer: 'Ще платя по този IBAN',
  /** The browser blocked the Revolut window. */
  revolutBlocked:
    'Браузърът спря прозореца на Revolut. Отвори го от линка или го копирай и го постави в друг браузър.',
  revolutOpen: 'Отвори Revolut',
  revolutCopyLink: 'Копирай линка',
  revolutLinkCopied: 'Линкът за Revolut е копиран',
  recipient: 'Получател',
  recipientCopied: 'Получателят е копиран',
  reason: 'Основание',
  reasonCopied: 'Основанието е копирано',
  copyField: (label: string) => `Копирай: ${label}`,
} as const
