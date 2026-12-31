export const GUEST_FLOW_MESSAGES = {
  billNotFound: 'Сметката не е намерена.',
  invalidShareLink: 'Невалиден или изтекъл линк за споделяне.',
  participantNotOnBill: 'Участникът не принадлежи на тази сметка.',
  claimRateLimitActor:
    'Твърде много опити за присъединяване. Опитай отново след малко.',
  claimRateLimitBill:
    'Твърде много опити за присъединяване към тази сметка. Опитай отново след малко.',
  tooManyRequests: 'Твърде много заявки. Опитай отново след малко.',
  nameTaken: 'Това име вече е заето от друг телефон.',
  sessionExpired: 'Сесията изтече. Избери името си отново.',
  sessionRequired: 'Изисква се валидна гост-сесия.',
  hostSeatNotJoinable: 'Това място е на домакина. Избери своето име.',
  billFinalNoEdit: 'Сметката е приключена и не може да се редактира.',
  sessionLostRedirect: 'Сесията изтече или името е заето. Избери отново.',
  seatRemoved: 'Домакинът премахна името ти от сметката. Избери отново.',
  invalidJoinLink:
    'Невалиден линк за присъединяване. Поискай нов линк от домакина.',
  coveredSeatTaken: 'Някое от избраните имена вече е заето от друг телефон.',
  coveredSeatIsOwn: 'Твоето име вече е избрано.',
  coveredSeatIsHost: 'Домакинът не може да бъде избран.',
  guestsMayNotAdd: 'Домакинът спря добавянето. Помоли домакина да те добави.',
  nameOnBill: 'Това име вече е на масата.',
  selfAddRateLimit:
    'Твърде много нови имена от този телефон. Опитай след малко.',
  selfAddBillRateLimit:
    'Твърде много нови имена на тази маса. Опитай след малко.',
  selfAddFull: 'Масата е пълна. Помоли домакина да те добави.',
  notSelfAdded: 'Можеш да поправиш само име, въведено от този телефон.',
  /** The Host freed the seat for another phone; this one picks again. */
  seatFreedByHost:
    'Домакинът освободи мястото ти за друг телефон. Избери името си отново.',
  /** The same news once the other phone has taken that seat: nothing to pick. */
  seatFreedByHostTaken: 'Домакинът освободи мястото ти за друг телефон.',
  /** „Плащам и за…“ on a seat the Host just freed from this phone's covers. */
  coverFreedByHost: 'Домакинът освободи това място за друг телефон.',
  /** The Host cannot free a seat whose phone already sent its transfer. */
  seatFreeLocked:
    'Този телефон вече изпрати плащане. Потвърди или откажи го първо.',
  renameSelfTouched:
    'Името вече има бройки или плащане. Помоли домакина да го поправи.',
  coveredSeatsLocked:
    'Не можеш да промениш хората, за които плащаш, след изпращане на плащането.',
} as const

/** The Host fixing two seats of one person. */
export const SEAT_MERGE_MESSAGES = {
  sameSeat: 'Избери друг човек.',
  hostSeatAway: 'Твоето място не може да се слее с друго.',
  /** Payments on the Host seat are not „collected“, so the money would vanish. */
  paidIntoHost: (name: string) =>
    `${name} има записано плащане, затова не може да се слее с твоето място.`,
  /** Pooling the two seats' money would move another person's money. */
  movesOthersMoney: (sender: string) =>
    `Сливането ще размести парите на ${sender}. Първо върни или отмени плащането, после слей.`,
} as const
