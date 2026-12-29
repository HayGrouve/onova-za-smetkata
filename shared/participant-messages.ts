/**
 * How long the server still takes back the removal of a person. The Host's
 * „Отмени“ stays on screen for less (`use-seat-removal.ts`): the rest is for a
 * tap that waits out a dead connection.
 */
export const SEAT_UNDO_MS = 5 * 60_000

/** Nothing half restored: what to do instead. */
const ADD_AGAIN = 'Добави името отново и отметни бройките.'

/** Server messages about the seats on a bill. */
export const PARTICIPANT_MESSAGES = {
  /** The Host tried to remove their own seat. */
  hostSeatStays: 'Твоето място остава на сметката. Махат се само гости.',
  undoExpired: `Вече е късно за отмяна. ${ADD_AGAIN}`,
  undoNameTaken: (name: string) =>
    `На масата вече има „${name}“, затова премахнатото място не е върнато.`,
  undoUnitChanged: (name: string, item: string) =>
    `Междувременно „${item}“ е разпределено другояче. Мястото на ${name} не е върнато. ${ADD_AGAIN}`,
  undoItemChanged: (name: string, item: string) =>
    `Междувременно редът „${item}“ е променен или изтрит. Мястото на ${name} не е върнато. ${ADD_AGAIN}`,
  undoMoneyChanged: (name: string) =>
    `Междувременно има ново плащане. Мястото на ${name} не е върнато. ${ADD_AGAIN}`,
} as const
