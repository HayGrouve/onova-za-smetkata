export const COMBINED_PAYMENT_MESSAGES = {
  sameParticipant: 'Не можеш да платиш за себе си.',
  coveredAlreadyPaid: 'Дялът на участника вече е платен.',
  payerNothingOwed: 'Нямаш оставащ дял за плащане.',
  coveredPendingExists: 'Вече има чакащо плащане за този участник.',
  requestNotFound: 'Заявката не е намерена.',
  requestNotPending: 'Заявката вече е обработена.',
  /** Shown once on the Guest phone whose Sent transfer the Host rejected. */
  transferRejected:
    '{host} не вижда превода ти от {amount}. Провери банката си. Минал е? Покажи го на {host}. Не е? Плати пак.',
  /** The same for cash the Host did not get. */
  cashRejected:
    'Парите в брой ({amount}) не са стигнали до {host}. Дай ги или плати по друг начин.',
  /** The Host's „Не виждам превода“ confirm. */
  hostRejectHint:
    'На телефона си {payer} ще види, че преводът не е дошъл. Пак ще дължи {amount}.',
  /** The Host's „Парите не са при мен“ confirm. */
  hostRejectCashHint:
    'На телефона си {payer} ще види, че парите не са при теб. Пак ще дължи {amount}.',
  statusPending: 'Чака потвърждение от домакина',
  payForLabel: 'Плати и за',
  combinedTotalLabel: 'Общо за плащане',
  cancelPending: 'Отмени',
  coveredGuestBanner: '{payer} ще плати и за теб ({amount})',
  coveredGuestHint: 'Не е нужно да плащаш отделно засега.',
  confirm: 'Потвърди',
  reject: 'Отхвърли',
  combinedPaymentNote: 'Комбинирано плащане',
  cashPaymentNote: 'В брой',
  transferNotInitiated: 'Първо отвори Revolut или копирай IBAN.',
  selectionLockedAfterTransfer:
    'Не можеш да промениш избора след изпращане на плащането.',
  duplicateCovered: 'Избран е един и същ участник повече от веднъж.',
  payerCoveredByOther: 'Друг гост вече плаща за теб.',
  /** This seat's payment, sent from another phone, waits for the Host. */
  ownTransferWaiting:
    'Вече е отбелязано плащане от това име и чака домакина. Не плащай втори път.',
  /** A bill remembers so many taps at most (`PAY_INTENTS_PER_BILL`). */
  tooManyTaps: 'По тази сметка вече има твърде много отбелязани плащания.',
  /** The sums a phone says it marked; the app never sends such. */
  invalidMarked: 'Невалидна сума.',
  participantHasTransfer:
    'За този участник има отбелязано плащане. Първо го потвърди или отхвърли.',
  transfersAwaitingHost:
    'Има плащания, които чакат потвърждение. Потвърди ги или ги отхвърли, преди да приключиш.',
} as const
