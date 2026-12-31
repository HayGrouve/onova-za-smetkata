export interface LaunchRevolutOptions {
  url: string
  openWindow: (url: string) => Window | null
  /** Saves the payment on the phone. */
  keep: () => void
  /** Forgets it again: nothing opened. */
  drop: () => void
  /** Sends it to the server. */
  send: () => void
  copyAmount: () => void
}

/**
 * Opens Revolut and marks the payment, all within the tap: once the phone
 * switches apps the page may never run again. Nothing here may wait.
 *
 * Saved before the window opens, so not even a page that dies in between loses
 * it; sent right after, in the same turn, so a blocked window never reaches
 * the Host. The browser says „blocked“ at once, by returning no window.
 */
export function launchRevolut({
  url,
  openWindow,
  keep,
  drop,
  send,
  copyAmount,
}: LaunchRevolutOptions): 'blocked' | 'opened' {
  keep()
  if (!openWindow(url)) {
    drop()
    return 'blocked'
  }
  send()
  copyAmount()
  return 'opened'
}
