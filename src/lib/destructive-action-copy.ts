import { joinLabels } from '#/lib/participant-labels.ts'
import type { GiveBack } from '../../shared/overpay.ts'

/** The confirm button stays disabled until the field reads exactly `expected`. */
export type TypedConfirmation = {
  label: string
  expected: string
}

export type ConfirmOptions = {
  title: string
  description?: string
  /** Separate points, shown left-aligned one under another. */
  reasons?: string[]
  confirmLabel?: string
  /** null: one button only, the dialog just tells something. */
  cancelLabel?: string | null
  variant?: 'destructive' | 'default'
  typedConfirmation?: TypedConfirmation | null
}

const DEFAULTS = {
  confirmLabel: 'Потвърди',
  cancelLabel: 'Отказ',
  variant: 'destructive' as const,
}

function withDefaults(options: ConfirmOptions): Required<ConfirmOptions> {
  return {
    description: options.description ?? '',
    reasons: options.reasons ?? [],
    confirmLabel: options.confirmLabel ?? DEFAULTS.confirmLabel,
    cancelLabel:
      options.cancelLabel === null
        ? null
        : (options.cancelLabel ?? DEFAULTS.cancelLabel),
    variant: options.variant ?? DEFAULTS.variant,
    typedConfirmation: options.typedConfirmation ?? null,
    title: options.title,
  }
}

export function getBillDeleteCopy(): ConfirmOptions {
  return withDefaults({
    title: 'Изтриване на сметка?',
    description:
      'Това действие е необратимо. Всички участници, артикули и плащания ще бъдат изтрити.',
    confirmLabel: 'Изтрий сметката',
  })
}

export function getQuickBillCloseCopy(): ConfirmOptions {
  return withDefaults({
    title: 'Затваряне на бързата сметка?',
    description:
      'Тя се пази само на този телефон и затварянето я изтрива. Изпрати или копирай сумите, ако ще ти трябват.',
    confirmLabel: 'Затвори',
  })
}

export function getQuickBillReplaceCopy(): ConfirmOptions {
  return withDefaults({
    title: 'Нова бърза сметка?',
    description:
      'Текущата бърза сметка вече е започната. Новата снимка ще я замени.',
    confirmLabel: 'Започни нова',
  })
}

export function getItemDeleteCopy(name: string): ConfirmOptions {
  return withDefaults({
    title: 'Изтриване на артикул?',
    description: `„${name}“ ще бъде премахнат от сметката.`,
    confirmLabel: 'Изтрий',
  })
}

export function getParticipantRemoveCopy(name: string): ConfirmOptions {
  return withDefaults({
    title: 'Премахване на участник?',
    description: `„${name}“ и разпределенията му ще бъдат премахнати.`,
    confirmLabel: 'Премахни',
  })
}

export function getClearAllGuestsCopy(count: number): ConfirmOptions {
  const guestLabel = count === 1 ? '1 гост' : `${count} госта`
  return withDefaults({
    title: 'Изчистване на всички гости?',
    description: `${guestLabel} и разпределенията им ще бъдат премахнати от сметката. Домакинът остава.`,
    confirmLabel: 'Изчисти всички',
  })
}

export function getFriendGroupDeleteCopy(name: string): ConfirmOptions {
  return withDefaults({
    title: 'Изтриване на групата?',
    description: `Групата „${name}“ ще бъде изтрита завинаги.`,
    confirmLabel: 'Изтрий групата',
  })
}

export function getFriendGroupMemberRemoveCopy(name: string): ConfirmOptions {
  return withDefaults({
    title: 'Премахване от групата?',
    description: `„${name}“ ще бъде премахнат от списъка (промяната се записва при „Запази“).`,
    confirmLabel: 'Премахни',
  })
}

export function getPaymentUndoCopy(): ConfirmOptions {
  return withDefaults({
    title: 'Отмяна на последното плащане?',
    description: 'Последното записано плащане ще бъде отменено.',
    confirmLabel: 'Отмени плащането',
  })
}

export function getRefundUndoCopy(): ConfirmOptions {
  return withDefaults({
    title: 'Отмяна на връщането?',
    description: 'Парите пак ще се водят надплатени, за връщане.',
    confirmLabel: 'Отмени връщането',
  })
}

export function getKeptUndoCopy(): ConfirmOptions {
  return withDefaults({
    title: 'Отмяна на задържането?',
    description: 'Парите пак ще се водят надплатени, за връщане.',
    confirmLabel: 'Отмени задържането',
  })
}

export function getStopGuidanceCopy(): ConfirmOptions {
  return withDefaults({
    title: 'Спиране на напътствията?',
    description:
      'Това действие е необратимо. Напътствията и напомнянето за начин на плащане ще спрат на всички твои устройства. Ще останат достъпни от „Помощ и напътствия“.',
    confirmLabel: 'Спри напътствията',
    variant: 'default',
  })
}

export function getScanDismissCopy(): ConfirmOptions {
  return withDefaults({
    title: 'Отказ от сканирането?',
    description:
      'Разпознатите артикули няма да бъдат добавени. За да ги върнеш, ще трябва да снимаш бележката отново.',
    confirmLabel: 'Откажи сканирането',
    cancelLabel: 'Назад',
  })
}

/** Replacing every line on the bill with a scan, when some are assigned. */
export function getScanReplaceAllCopy(): ConfirmOptions {
  return withDefaults({
    title: 'Ще изтриеш сегашните редове',
    description:
      'Някои редове вече са разпределени между хората. Замяната ще изтрие редовете и отметките по тях. Продължаваш ли?',
    confirmLabel: 'Замени',
  })
}

/** Scanning a receipt again, when some of its lines are assigned. */
export function getReceiptRescanCopy(): ConfirmOptions {
  return withDefaults({
    title: 'Ще замениш редовете от тази бележка',
    description:
      'Някои от тях вече са разпределени между хората. Новите редове ще ги заменят и отметките по тях ще се изтрият. Продължаваш ли?',
    confirmLabel: 'Разпознай отново',
  })
}

export function getReceiptRemoveCopy(): ConfirmOptions {
  return withDefaults({
    title: 'Премахване на снимката?',
    description:
      'Снимката на бележката ще бъде изтрита. Редовете от нея остават в сметката.',
    confirmLabel: 'Премахни снимката',
  })
}

/** Изтрий данните: the Данни sheet in the kebab's host settings. */
export const DELETE_MY_DATA_COPY = {
  menuLabel: 'Данни',
  title: 'Изтрий данните си в онова за сметката',
  body: 'Изтриваме всичките ти сметки, групи и настройки за плащане. Акаунтът ти остава. Ако имаш абонамент, той спира веднага, без връщане на пари за оставащия период.',
  button: 'Изтрий данните',
  akauntQuestion: 'Искаш да изтриеш целия си Акаунт? Това става в',
  akauntLink: 'Акаунт',
  privacyLink: 'Поверителност',
  done: 'Данните ти са изтрити. Започваш на чисто.',
  failed: 'Неуспешно изтриване. Опитай пак.',
} as const

export function getDeleteMyDataCopy(): ConfirmOptions {
  return withDefaults({
    title: 'Изтриване на данните?',
    description:
      'Това не може да се отмени. Сметките, групите и настройките ти за плащане се изтриват завинаги.',
    confirmLabel: DELETE_MY_DATA_COPY.button,
    typedConfirmation: { label: 'Напиши ИЗТРИЙ', expected: 'ИЗТРИЙ' },
  })
}

/**
 * „Раздели поравно“ confirm. The food amount matches the bar behind it; the
 * tip the free Units carry is added in brackets. Names are as the Host reads
 * them, so the Host's own seat is „теб“.
 */
export function getEvenSplitCopy({
  freeUnits = 0,
  foodAmount = '',
  withTipAmount = '',
  eachAmount = '',
  includedNames = [],
  paidNames = [],
  sentNames = [],
  onlyHostLeft = false,
}: {
  freeUnits?: number
  /** Free Units' price, as the bar shows it. */
  foodAmount?: string
  /** The same plus the tip they carry; omitted when it is the same. */
  withTipAmount?: string
  /** Roughly what each included seat gets, tip included. */
  eachAmount?: string
  includedNames?: string[]
  paidNames?: string[]
  sentNames?: string[]
  /** Every Guest paid: the free Units stay with the Host. */
  onlyHostLeft?: boolean
}): ConfirmOptions {
  const money =
    withTipAmount && withTipAmount !== foodAmount
      ? `за ${foodAmount} (${withTipAmount} с бакшиша)`
      : `за ${foodAmount}`
  const units =
    freeUnits === 1
      ? `1 ничия бройка ${money}`
      : `${freeUnits} ничии бройки ${money}`
  if (onlyHostLeft) {
    // A Sent transfer is not paid until the Host confirms it.
    const guests =
      sentNames.length === 0
        ? 'Всички гости платиха.'
        : paidNames.length === 0
          ? 'Всички гости пратиха превод.'
          : 'Всички гости платиха или пратиха превод.'
    const one = freeUnits === 1
    return withDefaults({
      title: one
        ? 'Ничията бройка остава за теб?'
        : 'Ничиите бройки остават за теб?',
      description: `${guests} ${freeUnits} бр. ${money}.`,
      confirmLabel: one ? 'Вземи я' : 'Вземи ги',
      variant: 'default',
    })
  }
  const who =
    includedNames.length === 1
      ? `${units} ${freeUnits === 1 ? 'отива' : 'отиват'} при ${includedNames[0]}.`
      : `${units} ${freeUnits === 1 ? 'се дели' : 'се делят'} между ${joinLabels(includedNames)}, около ${eachAmount} на човек.`
  const left: string[] = []
  if (paidNames.length > 0) {
    left.push(
      paidNames.length === 1
        ? `${paidNames[0]} вече плати и не участва.`
        : `${joinLabels(paidNames)} вече платиха и не участват.`,
    )
  }
  if (sentNames.length > 0) {
    left.push(
      sentNames.length === 1
        ? `${sentNames[0]} прати превод и не участва.`
        : `${joinLabels(sentNames)} пратиха превод и не участват.`,
    )
  }
  return withDefaults({
    title:
      freeUnits === 1
        ? 'Раздели ничията бройка поравно?'
        : 'Раздели ничиите поравно?',
    description: [who, ...left].join(' '),
    confirmLabel: 'Раздели поравно',
    variant: 'default',
  })
}

/**
 * Приключи while overpay is still to give back: the Host's footer and the
 * header menu both say who gets what and wait.
 */
export function getCloseBlockedCopy(blocked: {
  /** What still stops it, one sentence each („Мария дължи 3,30 €.“). */
  open?: readonly string[]
  /** Overpay still to go back: „Първо върни 3,30 € на Боби.“ */
  giveBack?: GiveBack | null
}): ConfirmOptions {
  const lines = [...(blocked.open ?? [])]
  const giveBack = blocked.giveBack
  if (giveBack) {
    const where =
      giveBack.names.length === 1
        ? `на листчето на ${giveBack.names[0]}`
        : 'на листчетата им'
    lines.push(`${giveBack.text} Натисни „Върнах ги“ ${where}.`)
  }
  return withDefaults({
    title: 'Още не можеш да приключиш',
    reasons: lines,
    confirmLabel: 'Разбрах',
    cancelLabel: null,
    variant: 'default',
  })
}
