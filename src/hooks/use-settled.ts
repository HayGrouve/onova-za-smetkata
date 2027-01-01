import { useEffect, useState } from 'react'

/**
 * A button that just came under the Host's finger waits this long, so no tap
 * meant for what was there before confirms money or closes a bill.
 */
const SETTLE_MS = 700

/** False for a moment after `key` changes, from the very same render. */
export function useSettled(key: string): boolean {
  const [settledKey, setSettledKey] = useState<string | null>(null)
  useEffect(() => {
    const timer = window.setTimeout(() => setSettledKey(key), SETTLE_MS)
    return () => window.clearTimeout(timer)
  }, [key])
  return settledKey === key
}
