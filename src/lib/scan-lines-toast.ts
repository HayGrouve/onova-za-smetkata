/** „1 ред“, „11 реда“. */
export function linesCopy(count: number): string {
  return count === 1 ? '1 ред' : `${count} реда`
}
