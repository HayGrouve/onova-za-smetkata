import { useEffect, useState } from 'react'

/** The phone's clock, moving on every `everyMs` while `enabled`. */
export function useNow(enabled: boolean, everyMs: number): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!enabled) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), everyMs)
    return () => window.clearInterval(timer)
  }, [enabled, everyMs])
  return now
}
