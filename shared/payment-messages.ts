/** Server messages about payments the Host records by hand. */
export const PAYMENT_MESSAGES = {
  nothingToReturn: 'Няма надплатени пари за връщане.',
  /** „Върнах ги“ for an amount that moved since the Host looked. */
  refundAmountChanged: 'Сумата се промени. Погледни пак.',
  /** „Отмени връщането“ when there is no refund to that person. */
  noRefundToUndo: 'Няма връщане за отмяна.',
  /** Note on a refund row („Върнах ги“). */
  refundNote: 'Върнати',
  /** Removing a seat whose payments still count. */
  seatHasPayments: (name: string) =>
    `${name} има записано плащане. Първо го отмени или върни надплатеното с „Върнах ги“.`,
  /** Removing a seat whose money paid for other seats. */
  seatPaidForOthers: (name: string) =>
    `С пари от ${name} е платено за друг на масата. Първо отмени това плащане или върни парите с „Върнах ги“.`,
} as const
