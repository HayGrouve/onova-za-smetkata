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
  units: (count: number) => (count === 1 ? '1 бройка' : `${count} бройки`),
  /** For everyone this phone marks for, named right above it. */
  unitsTogether: (count: number) =>
    count === 1 ? 'Общо 1 бройка' : `Общо ${count} бройки`,
  partlyPaid: (paid: string, share: string) => `Платени ${paid} от ${share}`,
  notTaken: 'Още не са взети',
  cover: (already: boolean) =>
    already ? 'Промени за кого плащаш' : 'Плащам и за още някого',
  toPay: 'Към плащане',
  seePayment: 'Виж плащането',
  breakdown: 'Разбивка',
  /** Under the line tapped last. */
  took: (item: string) => `Взе ${item}`,
  tookFor: (name: string) => stop(`Взето за ${name}`),
  giveBack: (units: number) => (units > 1 ? `Махни ${units}` : 'Махни'),
  share: 'Делим',
  /** A tap on a line with nothing free, where this seat has a Unit. */
  alreadyTaken: (units: number, name: string | null) => {
    if (units > 1) return 'Друга свободна бройка няма.'
    return name ? stop(`Вече е за ${name}`) : 'Вече е твое.'
  },
  /** The same where only others have it. */
  takenBy: (names: string) => `${stop(`Взето от ${names}`)} Делите ли го?`,
} as const
