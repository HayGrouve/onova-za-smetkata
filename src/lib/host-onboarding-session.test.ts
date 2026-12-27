// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  clearAllDismissedHintsThisSession,
  clearHostOnboardingSession,
  deferWelcomeThisSession,
  dismissHandoffThisSession,
  dismissHintThisSession,
  isHandoffDismissedThisSession,
  isReplayActiveThisSession,
  isWelcomeDeferredThisSession,
  markSharedThisSession,
  readDismissedHintIds,
  readSharedAt,
  startReplayThisSession,
  stopReplayThisSession,
} from './host-onboarding-session.ts'

function everyWrite() {
  deferWelcomeThisSession()
  startReplayThisSession()
  dismissHintThisSession('b1', 'share')
  dismissHandoffThisSession('b1')
  markSharedThisSession('b1', 5)
}

const everyRead = () => ({
  deferred: isWelcomeDeferredThisSession(),
  replay: isReplayActiveThisSession(),
  hints: readDismissedHintIds('b1'),
  handoff: isHandoffDismissedThisSession('b1'),
  sharedAt: readSharedAt('b1'),
})

const NOTHING = {
  deferred: false,
  replay: false,
  hints: [],
  handoff: false,
  sharedAt: undefined,
}

beforeEach(() => sessionStorage.clear())
afterEach(() => {
  vi.restoreAllMocks()
})

it('remembers for the session, and forgets only its own keys', () => {
  sessionStorage.setItem('other', '1')
  everyWrite()
  expect(everyRead()).toEqual({
    deferred: true,
    replay: true,
    hints: ['share'],
    handoff: true,
    sharedAt: 5,
  })
  clearAllDismissedHintsThisSession()
  stopReplayThisSession()
  expect(everyRead()).toMatchObject({ hints: [], replay: false, handoff: true })
  clearHostOnboardingSession()
  expect(everyRead()).toEqual(NOTHING)
  expect(sessionStorage.getItem('other')).toBe('1')
})

it.each([
  [
    'blocked',
    () =>
      vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(() => {
        throw new DOMException('blocked', 'SecurityError')
      }),
  ],
  [
    'full',
    () =>
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new DOMException('full', 'QuotaExceededError')
      }),
  ],
])('storage %s: remembers nothing and never throws', (_, breakStorage) => {
  breakStorage()
  everyWrite()
  stopReplayThisSession()
  clearAllDismissedHintsThisSession()
  clearHostOnboardingSession()
  expect(everyRead()).toEqual(NOTHING)
})
