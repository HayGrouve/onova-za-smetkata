/** Bulgarian copy for first-time Host onboarding (#63). */

export const HOST_ONBOARDING_WELCOME = {
  introTitle: 'Здравей!',
  introBody:
    'Направи първата си сметка стъпка по стъпка: от касовата бележка до споделянето с гостите.',
  introPrimary: 'Да започваме',
  introSecondary: 'Не сега',
  creating: 'Създаване...',
  existingBillsTitle: 'Вече имаш сметки',
  existingBillsBlocked:
    'Първоначалните напътствия са само докато още нямаш сметки. Можеш да започнеш нова сметка с напътствия или да затвориш този прозорец.',
  startGuidedWithExistingBills: 'Създай сметка с напътствия',
  closeWelcome: 'Затвори',
} as const

export const HOST_ONBOARDING_HOME = {
  resumeGuidedBill: 'Продължи първата сметка',
  startNewGuidedBill: 'Започни нова сметка с напътствия',
  stopGuidance: 'Спри напътствията',
  helpAndGuidance: 'Помощ и напътствия',
  replayToast: 'Напътствията са включени за тази сесия.',
} as const

/** One short line per step: it has to fit beside × on a phone. */
export const HOST_ONBOARDING_HINTS = {
  content: 'Снимай бележката с всички редове в кадър.',
  restaurant: 'Напиши заведението, гостите го виждат.',
  items: 'Добави редовете: име и цена.',
  missingPrice: 'Сложи цена на всеки ред.',
  share: 'Прати линка. Всеки се добавя сам.',
  /** Guests may not add themselves: they pick from the names on the bill. */
  shareNamesOnly: 'Прати линка. Всеки избира името си.',
  claims: 'Всеки отбелязва своето. Изчакай ги.',
  /** Someone already paid while the rest still claim. */
  claimsPaying: 'Първо потвърди плащанията.',
  leftovers: 'Раздай остатъка: избери човек, после ред.',
  review: 'Потвърди плащанията и приключи.',
  handoff: 'Готово! Приключи, щом всички платят.',
  dismiss: 'Скрий напътствието',
} as const

export const HOST_ONBOARDING_PAYMENT_CHECKPOINT = {
  title: 'Как да ти платят гостите?',
  body: 'Добави Revolut или IBAN и гостите ще ти плащат направо от сметката. Без тях ще ти дават в брой. Питаме само веднъж.',
  setupPrimary: 'Настрой плащане',
  shareWithoutPayment: 'Сподели без начин на плащане',
  formTitle: 'Настройки за плащане',
  saveAndShare: 'Запази и сподели',
  needOneMethod: 'Въведи Revolut потребителско име или IBAN.',
  back: 'Назад',
} as const
