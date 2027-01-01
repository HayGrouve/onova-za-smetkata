import { joinLabels } from '#/lib/participant-labels.ts'
import type { GiveBack } from '../../shared/overpay.ts'
import {
  QUICK_BILL_SEATS_MAX,
  QUICK_BILL_TTL_MS,
} from '../../shared/quick-bill.ts'
import type { LeftBehind } from '../../shared/quick-bill-from-bill.ts'

/** The confirm button stays disabled until the field reads exactly `expected`. */
export type TypedConfirmation = {
  label: string
  expected: string
}

export type ConfirmOptions = {
  title: string
  description?: string
  /** One short line in bold above the points („По около 5,13 € на човек“). */
  lead?: string
  /** Separate points, shown left-aligned one under another. */
  reasons?: string[]
  /** „Мария … платени 28,40 €“, one per line; the description goes under. */
  rows?: Array<{ key: string; label: string; value: string }>
  confirmLabel?: string
  /** null: one button only, the dialog just tells something. */
  cancelLabel?: string | null
  /** A second way on, beside the main button (`choose` tells them apart). */
  secondaryLabel?: string | null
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
    lead: options.lead ?? '',
    reasons: options.reasons ?? [],
    rows: options.rows ?? [],
    confirmLabel: options.confirmLabel ?? DEFAULTS.confirmLabel,
    cancelLabel:
      options.cancelLabel === null
        ? null
        : (options.cancelLabel ?? DEFAULTS.cancelLabel),
    secondaryLabel: options.secondaryLabel ?? null,
    variant: options.variant ?? DEFAULTS.variant,
    typedConfirmation: options.typedConfirmation ?? null,
    title: options.title,
  }
}

export function getBillDeleteCopy(): ConfirmOptions {
  return withDefaults({
    title: 'Изтриване на сметка?',
    description:
      'Това действие е необратимо. Всички участници, редове и плащания ще бъдат изтрити.',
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

/** „Без линк, подаваме си телефона“: what changes and what does not go along. */
export function getMoveToPhoneCopy({
  left,
  replaces,
}: {
  left: LeftBehind
  /** A Бърза сметка is already on this phone. */
  replaces: boolean
}): ConfirmOptions {
  const lost = [
    ...(left.photos === 1 ? ['снимката'] : left.photos > 1 ? ['снимките'] : []),
    ...(left.note ? ['коментара към сметката'] : []),
    ...(left.lineNotes ? ['бележките към редовете'] : []),
    ...(left.claims ? ['кой какво е взел'] : []),
    ...(left.rate ? ['курсът на бележката'] : []),
  ]
  // „снимките“ and „бележките към редовете“ are many on their own.
  const lostOne = lost.length === 1 && left.photos <= 1 && !left.lineNotes
  return withDefaults({
    title: 'Без линк, само на този телефон?',
    reasons: [
      'Подаваш телефона и всеки отбелязва своето. Няма линк и QR код.',
      `Остане ли ${QUICK_BILL_TTL_MS / 3_600_000} часа без промени, сметката изчезва.`,
      ...(lost.length > 0
        ? [
            `${lostOne ? 'Не минава и се изтрива' : 'Не минават и се изтриват'}: ${lost.join(', ')}.`,
          ]
        : []),
      ...(left.seats > 0
        ? [`Минават първите ${QUICK_BILL_SEATS_MAX} души.`]
        : []),
      ...(replaces
        ? ['Бързата сметка, която вече е на телефона, ще бъде заменена.']
        : []),
    ],
    confirmLabel: 'Продължи без линк',
    variant: 'default',
  })
}

export function getItemDeleteCopy(name: string): ConfirmOptions {
  return withDefaults({
    title: 'Изтриване на ред?',
    description: `„${name}“ ще бъде премахнат от сметката заедно с отметките на хората по него. Не може да се върне.`,
    confirmLabel: 'Изтрий',
  })
}

export function getParticipantRemoveCopy(
  name: string,
  /** Whether they hold Units alone, and Units shared with others. */
  holds: { alone: boolean; shared: boolean },
): ConfirmOptions {
  const units = holds.alone
    ? holds.shared
      ? `Бройките на ${name} стават ничии, а споделените остават за другите. `
      : `Бройките на ${name} стават ничии. `
    : holds.shared
      ? `Каквото ${name} дели, остава за другите. `
      : ''
  return withDefaults({
    title: 'Премахване на участник?',
    description: `${units}До 30 секунди след това можеш да отмениш.`,
    confirmLabel: 'Премахни',
  })
}

/** „Не съм Ани“ on a seat that then leaves the bill. */
export function getNotMeCopy(name: string): ConfirmOptions {
  return withDefaults({
    title: `Не си ${name}?`,
    description: 'Мястото ще бъде махнато и ще избереш отново.',
    confirmLabel: 'Да, махни го',
    cancelLabel: 'Остави',
  })
}

/** „Освободи мястото“: the phone holding the seat lets go of it. */
export function getSeatFreeCopy(name: string): ConfirmOptions {
  return withDefaults({
    title: `Освободи мястото на ${name}?`,
    description: `Телефонът, на който е ${name}, излиза от мястото. Бройките остават, а ${name} може да влезе от друг телефон.`,
    confirmLabel: 'Освободи',
    variant: 'default',
  })
}

export function getSeatMergeCopy(from: string, into: string): ConfirmOptions {
  return withDefaults({
    title: `${from} и ${into} са един човек?`,
    description: `Бройките и плащанията на „${from}“ отиват при „${into}“, а „${from}“ изчезва от масата.`,
    confirmLabel: 'Слей',
    variant: 'default',
  })
}

export function getClearAllGuestsCopy(count: number): ConfirmOptions {
  const guestLabel = count === 1 ? '1 гост' : `${count} гости`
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

export function getStopGuidanceCopy(): ConfirmOptions {
  return withDefaults({
    title: 'Спиране на напътствията?',
    description:
      'Спират на всички твои устройства. Можеш да ги пуснеш пак от „Помощ и напътствия“.',
    confirmLabel: 'Спри напътствията',
    variant: 'default',
  })
}

export function getScanDismissCopy(): ConfirmOptions {
  return withDefaults({
    title: 'Да не добавяме редовете?',
    description:
      'Прочетените редове няма да влязат в сметката. Снимката остава и можеш да я прочетеш пак.',
    confirmLabel: 'Не добавяй',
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
    confirmLabel: 'Прочети отново',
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

/** „Раздели поравно“ words, one per branch, so tests check the branch. */
export const EVEN_SPLIT_COPY = {
  /** Every Guest paid: the free Units stay with the Host. */
  hostKeeps: {
    // No-break spaces: „за теб?“ never wraps onto a line of its own.
    one: {
      title: 'Ничията бройка остава\u00a0за\u00a0теб?',
      confirmLabel: 'Вземи я',
    },
    many: {
      title: 'Ничиите бройки остават\u00a0за\u00a0теб?',
      confirmLabel: 'Вземи ги',
    },
  },
  /** Why nobody else is in; sent money is not paid until confirmed. */
  guestsDone: {
    paid: 'Всички гости платиха.',
    sent: 'Плащанията на всички гости чакат потвърждение.',
    paidOrSent: 'Всички гости платиха или чакат потвърждение.',
  },
  splitTitle: {
    one: 'Раздели ничията бройка поравно?',
    many: 'Раздели ничиите поравно?',
  },
  units: (count: number) =>
    count === 1 ? '1 ничия бройка' : `${count} ничии бройки`,
  /** `extras`: „с бакшиша“, „с отстъпката и бакшиша“ (`withExtrasText`). */
  withExtras: (amount: string, extras: string) => `(${amount} ${extras})`,
  /** The bold first line: what each seat in the split gets, all included. */
  each: (amount: string) => `По около ${amount} на човек`,
  /** One seat in the split gets it all. */
  all: (amount: string, name: string) => `${amount} за ${name}`,
  among: (units: string, names: readonly string[] = []) =>
    `${units} между ${joinLabels([...names])}.`,
  goesTo: (units: string, name: string, one: boolean) =>
    `${units} ${one ? 'отива' : 'отиват'} при ${name}.`,
  /** The toast once they did, when nobody else was left to split with. */
  hostKept: (units: number) =>
    units === 1 ? 'Ничията бройка е твоя.' : 'Ничиите бройки са твои.',
  splitDone: (units: number) =>
    units === 1
      ? 'Ничията бройка е разделена поравно.'
      : 'Ничиите бройки са разделени поравно.',
  leftOut: {
    paid: (names: string[]) =>
      names.length === 1
        ? `${names[0]} вече плати`
        : `${joinLabels(names)} вече платиха`,
    sent: (names: string[]) =>
      names.length === 1
        ? `${names[0]} чака потвърждение`
        : `${joinLabels(names)} чакат потвърждение`,
  },
  /**
   * A seat in the split someone's overpay already pays for, and roughly what
   * that seat still adds („Мария доплаща около 4,40 €.“), or nothing.
   */
  alreadyGave: (
    from: string,
    amount: string,
    seat: string,
    toAdd: string | null = null,
  ) =>
    `${from} вече даде ${amount} за ${seat}. ${
      toAdd ? `${seat} доплаща около ${toAdd}.` : `${seat} не доплаща нищо.`
    }`,
} as const

/**
 * „Раздели поравно“ confirm. The food amount matches the bar behind it; the
 * extras the free Units carry are added in brackets. Names are as the Host reads
 * them, so the Host's own seat is „теб“.
 */
export function getEvenSplitCopy({
  freeUnits = 0,
  foodAmount = '',
  withExtrasAmount = '',
  extrasText = '',
  eachAmount = '',
  includedNames = [],
  paidNames = [],
  sentNames = [],
  onlyHostLeft = false,
  freeUnitName = '',
  alreadyGave = [],
}: {
  freeUnits?: number
  /** Free Units' price, as the bar shows it. */
  foodAmount?: string
  /** The same with the extras they carry; omitted when it is the same. */
  withExtrasAmount?: string
  /** What that includes (`withExtrasText`). */
  extrasText?: string
  /** Roughly what each included seat gets, extras included. */
  eachAmount?: string
  includedNames?: string[]
  paidNames?: string[]
  sentNames?: string[]
  /** Every Guest paid: the free Units stay with the Host. */
  onlyHostLeft?: boolean
  /** The one free Unit's line („Салата“), named instead of counted. */
  freeUnitName?: string
  /** Seats in the split someone's overpay already pays for (`alreadyGave`). */
  alreadyGave?: string[]
}): ConfirmOptions {
  const C = EVEN_SPLIT_COPY
  const one = freeUnits === 1
  const price =
    withExtrasAmount && withExtrasAmount !== foodAmount
      ? `${foodAmount} ${C.withExtras(withExtrasAmount, extrasText)}`
      : foodAmount
  const money = `за ${price}`
  // „Салата, 2,00 €“: one Unit reads better by name than as „1 бр.“.
  const named = one && freeUnitName ? `${freeUnitName}, ${price}` : null
  if (onlyHostLeft) {
    const guests =
      sentNames.length === 0
        ? C.guestsDone.paid
        : paidNames.length === 0
          ? C.guestsDone.sent
          : C.guestsDone.paidOrSent
    return withDefaults({
      ...(one ? C.hostKeeps.one : C.hostKeeps.many),
      description: `${guests} ${named ?? `${freeUnits} бр. ${money}`}.`,
      variant: 'default',
    })
  }
  // Two or three short lines: what each gets in bold, among whom, who is
  // out. The bar behind shows the free Units' price; the extras are in the lead.
  const units = one && freeUnitName ? freeUnitName : C.units(freeUnits)
  const single = includedNames.length === 1
  const left = [
    ...(paidNames.length > 0 ? [C.leftOut.paid(paidNames)] : []),
    ...(sentNames.length > 0 ? [C.leftOut.sent(sentNames)] : []),
  ]
  return withDefaults({
    title: one ? C.splitTitle.one : C.splitTitle.many,
    lead: single
      ? C.all(withExtrasAmount || foodAmount, includedNames[0])
      : C.each(eachAmount),
    reasons: [
      single
        ? C.goesTo(units, includedNames[0], one)
        : C.among(units, includedNames),
      ...(left.length > 0 ? [`${left.join(', ')}.`] : []),
      ...alreadyGave,
    ],
    confirmLabel: 'Раздели поравно',
    variant: 'default',
  })
}

/** Why Приключи cannot close yet: one sentence per reason. */
export const CLOSE_BLOCKED_COPY = {
  title: 'Още не можеш да приключиш',
  /** The button only closes the dialog. */
  understood: 'Разбрах',
  /** The button takes the Host where the fix is; „Затвори“ stays here. */
  show: 'Покажи',
  close: 'Затвори',
  freeUnits: (count: number) =>
    count === 1
      ? '1 бройка е ничия. Виж я в „Маса“.'
      : `${count} бройки са ничии. Виж ги в „Маса“.`,
  waits: (name: string) => `${name} чака твоето потвърждение.`,
  /** After the waiting transfers: the dock's „Потвърди“ is right below. */
  confirmBelow: (count: number) =>
    count === 1 ? 'Потвърди плащането долу.' : 'Потвърди плащанията долу.',
  owes: (name: string, amount: string) => `${name} дължи ${amount}.`,
} as const

/**
 * Приключи while something still blocks it (free Units, someone owes, a
 * transfer waits): the Host's footer and the header menu say what, one
 * reason per line.
 */
export function getCloseBlockedCopy(blocked: {
  /** What still stops it, one sentence each (`CLOSE_BLOCKED_COPY`). */
  open?: readonly string[]
  /** The button takes the Host to the fix („Покажи“), not just closes. */
  leadsToFix?: boolean
  /** How many transfers wait for the Host: points to „Потвърди“ below. */
  waiting?: number
}): ConfirmOptions {
  const waiting = blocked.waiting ?? 0
  return withDefaults({
    title: CLOSE_BLOCKED_COPY.title,
    reasons: [
      ...(blocked.open ?? []),
      ...(waiting > 0 ? [CLOSE_BLOCKED_COPY.confirmBelow(waiting)] : []),
    ],
    confirmLabel: blocked.leadsToFix
      ? CLOSE_BLOCKED_COPY.show
      : CLOSE_BLOCKED_COPY.understood,
    cancelLabel: blocked.leadsToFix ? CLOSE_BLOCKED_COPY.close : null,
    variant: 'default',
  })
}

export const CLOSE_WITH_MONEY_BACK_COPY = {
  title: 'Има пари за връщане',
  /** „Да върнеш: 8,80 € на Ани, 3,30 € на Боби.“ */
  toGiveBack: (text: string) => `Да върнеш: ${text}.`,
  leftWithHost: 'Ако са ги оставили у теб, приключи все пак.',
  /** Takes the Host to the first „Върнах ги“. */
  show: 'Покажи',
  closeAnyway: 'Приключи все пак',
} as const

/**
 * Приключи with overpay still to give back: asked once, never blocked. The
 * Guest may have left the money with the Host; closing records nothing.
 */
export function getCloseWithMoneyBackCopy(giveBack: GiveBack): ConfirmOptions {
  return withDefaults({
    title: CLOSE_WITH_MONEY_BACK_COPY.title,
    reasons: [
      CLOSE_WITH_MONEY_BACK_COPY.toGiveBack(giveBack.text),
      CLOSE_WITH_MONEY_BACK_COPY.leftWithHost,
    ],
    confirmLabel: CLOSE_WITH_MONEY_BACK_COPY.show,
    secondaryLabel: CLOSE_WITH_MONEY_BACK_COPY.closeAnyway,
    cancelLabel: null,
    variant: 'default',
  })
}
