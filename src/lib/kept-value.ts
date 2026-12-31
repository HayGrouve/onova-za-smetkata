/** One string in localStorage that survives storage refusing it. */
export interface KeptValue {
  read: () => string | null
  /** null removes it. */
  write: (raw: string | null) => void
}

/**
 * What storage would not take (blocked or full) is kept in memory for as long
 * as the page is open: `raw` stands in for the `over` that storage still
 * holds. Once storage holds anything else, a later write landed there, here or
 * in another tab, and that one counts.
 */
export function createKeptValue(key: string): KeptValue {
  let unsaved: { raw: string | null; over: string | null } | null = null

  function saved(): string | null {
    try {
      return localStorage.getItem(key)
    } catch {
      return null
    }
  }

  return {
    read() {
      const now = saved()
      if (unsaved && unsaved.over !== now) unsaved = null
      return unsaved ? unsaved.raw : now
    },
    write(raw) {
      try {
        if (raw === null) localStorage.removeItem(key)
        else localStorage.setItem(key, raw)
        unsaved = null
      } catch {
        unsaved = { raw, over: saved() }
      }
    },
  }
}
