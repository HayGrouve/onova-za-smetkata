const WELCOME_DEFERRED_KEY = 'host-onboarding:welcome-deferred'
const REPLAY_KEY = 'host-onboarding:replay'
const DISMISSED_HINTS_PREFIX = 'host-onboarding:dismissed:'
const SHARED_PREFIX = 'host-onboarding:shared:'
const HANDOFF_DISMISSED_PREFIX = 'host-onboarding:handoff:'

// This runs on every page, Guest pages too. A browser that blocks cookies
// throws on reading `sessionStorage` itself, `typeof` included, so every
// access sits in a try: without storage nothing is remembered.

function readItem(key: string): string | null {
  try {
    return sessionStorage.getItem(key)
  } catch {
    return null
  }
}

function writeItem(key: string, value: string | null) {
  try {
    if (value === null) sessionStorage.removeItem(key)
    else sessionStorage.setItem(key, value)
  } catch {
    // Storage blocked or full: not remembered.
  }
}

function removeItems(matches: (key: string) => boolean) {
  try {
    for (const key of Object.keys(sessionStorage)) {
      if (matches(key)) sessionStorage.removeItem(key)
    }
  } catch {
    // Nothing to clear.
  }
}

function readSessionFlag(key: string): boolean {
  return readItem(key) === '1'
}

function writeSessionFlag(key: string, value: boolean) {
  writeItem(key, value ? '1' : null)
}

export function isWelcomeDeferredThisSession(): boolean {
  return readSessionFlag(WELCOME_DEFERRED_KEY)
}

export function deferWelcomeThisSession() {
  writeSessionFlag(WELCOME_DEFERRED_KEY, true)
}

export function isReplayActiveThisSession(): boolean {
  return readSessionFlag(REPLAY_KEY)
}

export function startReplayThisSession() {
  writeSessionFlag(REPLAY_KEY, true)
}

/** Clears session-local hint dismissals so replay runs the full scroll+pop chain (#71). */
export function clearAllDismissedHintsThisSession() {
  removeItems((key) => key.startsWith(DISMISSED_HINTS_PREFIX))
}

export function stopReplayThisSession() {
  writeSessionFlag(REPLAY_KEY, false)
}

function dismissedHintsKey(billId: string) {
  return `${DISMISSED_HINTS_PREFIX}${billId}`
}

export function readDismissedHintIds(billId: string): string[] {
  const raw = readItem(dismissedHintsKey(billId))
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed)
      ? parsed.filter((value): value is string => typeof value === 'string')
      : []
  } catch {
    return []
  }
}

export function dismissHintThisSession(billId: string, hintId: string) {
  const current = readDismissedHintIds(billId)
  if (current.includes(hintId)) return
  writeItem(dismissedHintsKey(billId), JSON.stringify([...current, hintId]))
}

/** When the bill's link was sent from this phone, if it was. */
export function readSharedAt(billId: string): number | undefined {
  const value = Number(readItem(`${SHARED_PREFIX}${billId}`))
  return value > 0 ? value : undefined
}

export function markSharedThisSession(billId: string, now: number) {
  writeItem(`${SHARED_PREFIX}${billId}`, String(now))
}

export function isHandoffDismissedThisSession(billId: string): boolean {
  return readSessionFlag(`${HANDOFF_DISMISSED_PREFIX}${billId}`)
}

export function dismissHandoffThisSession(billId: string) {
  writeSessionFlag(`${HANDOFF_DISMISSED_PREFIX}${billId}`, true)
}

/** Clears session-local onboarding flags (welcome defer, replay, hints, shares). */
export function clearHostOnboardingSession() {
  removeItems(
    (key) =>
      key === WELCOME_DEFERRED_KEY ||
      key === REPLAY_KEY ||
      key.startsWith(DISMISSED_HINTS_PREFIX) ||
      key.startsWith(SHARED_PREFIX) ||
      key.startsWith(HANDOFF_DISMISSED_PREFIX),
  )
}
