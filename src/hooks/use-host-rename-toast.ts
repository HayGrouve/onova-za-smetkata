import { useEffect, useRef } from 'react'
import { toast } from 'sonner'

/**
 * A change of this phone's seat name that it did not make is the Host's: say
 * so once. The phone marks its own rename with `saving(name)` before sending
 * and `settled(ok)` after the answer; only a change to that name stays quiet.
 */
export function useHostRenameToast(name: string): {
  saving: (name: string) => void
  settled: (ok: boolean) => void
} {
  const previous = useRef(name)
  /** The name this phone is saving, until the seat shows it. */
  const expected = useRef<string | null>(null)
  useEffect(() => {
    const before = previous.current
    previous.current = name
    if (!before || before === name) return
    if (expected.current === name) {
      expected.current = null
      return
    }
    toast(`Домакинът смени името ти на „${name}“.`, { duration: 8_000 })
  }, [name])
  return {
    saving: (next) => {
      expected.current = next
    },
    settled: (ok) => {
      // Failed, already shown, or the server saw no change: nothing to wait
      // for. Otherwise the new name is still on its way.
      if (!ok || expected.current === previous.current) expected.current = null
    },
  }
}
