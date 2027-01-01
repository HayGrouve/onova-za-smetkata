/** A full stop, unless the name already ends in one („Мария К.“). */
const stop = (text: string) => (text.endsWith('.') ? text : `${text}.`)

/** What a Guest reads on the receipt and on the slip under it. */
export const CLAIM_COPY = {
  /** `name`: the phone marks for someone else now. */
  hint: (name: string | null) =>
    name
      ? stop(`Докосни това, което е за ${name}`)
      : 'Докосни това, което е твое.',
  /** On the slip before the first line is taken. */
  empty: 'Докосни ред, за да видиш колко плащаш.',
  partlyPaid: (paid: string, share: string) => `Платени ${paid} от ${share}`,
  notTaken: 'Още не са взети',
  allTaken: 'Всичко е взето',
  cover: (already: boolean) =>
    already ? 'Промени за кого плащаш' : 'Плащам и за още някого',
  toPay: 'Към плащане',
  seePayment: 'Виж плащането',
  breakdown: 'Разбивка',
  /** On the slip, over the name of the dish tapped last. */
  took: (units: number, inAll: number, name: string | null) =>
    [
      units > 1 ? `Взе ${units}` : 'Взе',
      name ? ` за ${name}` : '',
      inAll > units ? `, общо ${inAll}` : '',
    ].join(''),
  giveBack: (units: number) => (units > 1 ? `Махни ${units}` : 'Махни'),
  share: 'Делим',
  /** In the same place, with nothing tapped last. */
  more: 'Докосни ред, за да добавиш още.',
  /** In the place for words, while nothing else is said there. */
  giveBackHow: 'Махаш и делиш от ⋯.',
  /** A tap on a line with nothing free, where this seat has a Unit. */
  alreadyTaken: (units: number, name: string | null) => {
    if (units > 1) return 'Друга свободна бройка няма.'
    return name ? stop(`Вече е за ${name}`) : 'Вече е твое.'
  },
  /** The same where only others have it. */
  takenBy: (names: string) => `${stop(`Взето от ${names}`)} Делите ли го?`,
  /** One line on the slip: what it is about is a notice at the top. */
  notSeen: (host: string) => `${host} не вижда плащането ти.`,
  notKnown: (host: string) => `${host} още не знае за плащането ти.`,
  paymentNews: 'Има новина за плащането ти.',
  see: 'Виж',
} as const
