import { toast } from 'sonner'

/** „1 ред“, „11 реда“. */
export function linesCopy(count: number): string {
  return count === 1 ? '1 ред' : `${count} реда`
}

/** „11 реда добавени“: the lines a read put on the bill. */
export function linesAddedCopy(count: number): string {
  return count === 1 ? '1 ред добавен' : `${count} реда добавени`
}

/**
 * The toast after lines go onto the bill: a short note, gone before it gets
 * in the way. „Отмени“ lives under the photos, not here.
 */
export function showLinesAddedToast(count: number): void {
  toast.success(linesAddedCopy(count), { duration: 2500 })
}
