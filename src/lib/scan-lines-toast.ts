import { toast } from 'sonner'

/** „1 ред“, „11 реда“. */
export function linesCopy(count: number): string {
  return count === 1 ? '1 ред' : `${count} реда`
}

/** „11 реда добавени“: the lines a read put on the bill. */
export function linesAddedCopy(count: number): string {
  return count === 1 ? '1 ред добавен' : `${count} реда добавени`
}

/** What „Отмени“ did: took the lines off, or left some that are in use. */
export function linesUndoneCopy(result: {
  removed: number
  kept: number
}): string {
  if (result.removed === 0 && result.kept === 0) {
    return 'Редовете вече не са в сметката.'
  }
  if (result.kept === 0) return 'Редовете са махнати'
  const kept =
    result.kept === 1 ? '1 ред остана' : `${result.kept} реда останаха`
  return `${kept}: вече са взети или променени.`
}

/**
 * The toast after lines go onto the bill, with „Отмени“ when it can undo.
 * Its id, to close it when the lines are taken back another way.
 */
export function showLinesAddedToast(
  count: number,
  onUndo?: () => void,
): string | number {
  return toast.success(linesAddedCopy(count), {
    duration: 8000,
    ...(onUndo ? { action: { label: 'Отмени', onClick: onUndo } } : {}),
  })
}
