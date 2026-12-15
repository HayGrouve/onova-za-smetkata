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
  /** The Host's „Не виждам превода“ confirm. */
  hostRejectHint:
    'На телефона си {payer} ще види, че преводът не е дошъл. Пак ще дължи {amount}.',
  statusPending: 'Чака потвърждение от домакина',
  payForLabel: 'Плати и за',
  combinedTotalLabel: 'Общо за плащане',
  cancelPending: 'Отмени',
  hostConfirmPrompt: 'Маркира {payer} и {covered} като платени?',
  /** A marked transfer is not money yet: „отбеляза превод“, never „плати“. */
  hostBanner: '{payer} отбеляза превод {total} за {payer} и {covered}',
  coveredGuestBanner: '{payer} ще плати и за теб ({amount})',
  coveredGuestHint: 'Не е нужно да плащаш отделно засега.',
  confirm: 'Потвърди',
  reject: 'Отхвърли',
  combinedPaymentNote: 'Комбинирано плащане',
  soloHostBanner: '{payer} отбеляза превод {total}',
  soloHostConfirmPrompt: 'Маркира {payer} като платен?',
  transferNotInitiated: 'Първо отвори Revolut или копирай IBAN.',
  selectionLockedAfterTransfer:
    'Не можеш да промениш избора след изпращане на плащането.',
  duplicateCovered: 'Избран е един и същ участник повече от веднъж.',
  payerCoveredByOther: 'Друг гост вече плаща за теб.',
  /** This seat's transfer, sent from another phone, waits for the Host. */
  ownTransferWaiting:
    'Вече има изпратен превод от това име и чака домакина. Не плащай втори път.',
  participantHasTransfer:
    'За този участник има изпратен превод. Първо го потвърди или отхвърли.',
  transfersAwaitingHost:
    'Има изпратени преводи, които чакат потвърждение. Потвърди ги или ги отхвърли, преди да приключиш.',
} as const
