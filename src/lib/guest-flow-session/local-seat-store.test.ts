import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createGuestSessionToken,
  getOrCreateGuestDeviceId,
  joinNoticeStore,
  localSeatStore,
} from './local-seat-store.ts'

const STORAGE_KEY = 'onova-guest-participant'
const DEVICE_KEY = 'onova-guest-device'

function createStorage(): Storage {
  const store = new Map<string, string>()
  return {
    get length() {
      return store.size
    },
    clear() {
      store.clear()
    },
    getItem(key: string) {
      return store.get(key) ?? null
    },
    key(index: number) {
      return [...store.keys()][index] ?? null
    },
    removeItem(key: string) {
      store.delete(key)
    },
    setItem(key: string, value: string) {
      store.set(key, value)
    },
  }
}

describe('localSeatStore', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', createStorage())
    vi.stubGlobal('sessionStorage', createStorage())
    localStorage.clear()
    sessionStorage.clear()
  })

  it('returns null when nothing stored', () => {
    expect(localSeatStore.read('bill_a')).toBeNull()
  })

  it('stores and reads session for bill', () => {
    localSeatStore.write({
      billId: 'bill_a',
      participantId: 'participant_1',
      sessionToken: 'token-1',
      shareToken: 'share-1',
    })
    expect(localSeatStore.read('bill_a')).toEqual({
      billId: 'bill_a',
      participantId: 'participant_1',
      sessionToken: 'token-1',
      shareToken: 'share-1',
    })
  })

  it('keeps Covered seats for resume', () => {
    localSeatStore.write({
      billId: 'bill_a',
      participantId: 'participant_1',
      sessionToken: 'token-1',
      shareToken: 'share-1',
      coveredParticipantIds: ['participant_2'],
    })
    expect(localSeatStore.read('bill_a')?.coveredParticipantIds).toEqual([
      'participant_2',
    ])
  })

  it('createGuestSessionToken returns non-empty string', () => {
    expect(createGuestSessionToken().length).toBeGreaterThan(0)
  })

  it('getOrCreateGuestDeviceId persists in sessionStorage', () => {
    const first = getOrCreateGuestDeviceId()
    const second = getOrCreateGuestDeviceId()
    expect(first).toBe(second)
    expect(sessionStorage.getItem(DEVICE_KEY)).toBe(first)
  })

  it('clear removes session for matching bill only', () => {
    localSeatStore.write({
      billId: 'bill_a',
      participantId: 'participant_1',
      sessionToken: 'token-1',
      shareToken: 'share-1',
    })
    localSeatStore.clear('bill_b')
    expect(localSeatStore.read('bill_a')).not.toBeNull()
    localSeatStore.clear('bill_a')
    expect(localSeatStore.read('bill_a')).toBeNull()
  })

  it('new bill overwrites previous session', () => {
    localSeatStore.write({
      billId: 'bill_a',
      participantId: 'participant_1',
      sessionToken: 'token-1',
      shareToken: 'share-1',
    })
    localSeatStore.write({
      billId: 'bill_b',
      participantId: 'participant_2',
      sessionToken: 'token-2',
      shareToken: 'share-2',
    })
    expect(localSeatStore.read('bill_a')).toBeNull()
    expect(localSeatStore.read('bill_b')?.participantId).toBe('participant_2')
  })

  it('ignores malformed json', () => {
    localStorage.setItem(STORAGE_KEY, '{not-json')
    expect(localSeatStore.read('bill_a')).toBeNull()
  })

  it('ignores session without shareToken', () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        billId: 'bill_a',
        participantId: 'participant_1',
        sessionToken: 'token-1',
      }),
    )
    expect(localSeatStore.read('bill_a')).toBeNull()
  })
})

describe('a phone whose storage refuses to save', () => {
  const ani = {
    billId: 'bill_a',
    participantId: 'ani',
    sessionToken: 'ani-token',
    shareToken: 'share-1',
  }
  const bobi = { ...ani, participantId: 'bobi', sessionToken: 'bobi-token' }

  /** A page of its own: nothing remembered from the tests before. */
  async function openPage() {
    vi.resetModules()
    return await import('./local-seat-store.ts')
  }

  /** Reads work, writes throw — until `free()`. */
  function fullStorage() {
    const storage = createStorage()
    const setItem = storage.setItem.bind(storage)
    storage.setItem = () => {
      throw new DOMException('full', 'QuotaExceededError')
    }
    return {
      storage,
      /** Another tab, or this one once there is room. */
      saveAnyway: (session: object) =>
        setItem(STORAGE_KEY, JSON.stringify(session)),
      free: () => {
        storage.setItem = setItem
      },
    }
  }

  /** Touching the storage at all throws, as with cookies blocked. */
  function blockStorage(name: 'localStorage' | 'sessionStorage') {
    vi.stubGlobal(name, undefined)
    Object.defineProperty(globalThis, name, {
      configurable: true,
      get() {
        throw new DOMException('blocked', 'SecurityError')
      },
    })
  }

  beforeEach(() => {
    vi.stubGlobal('localStorage', createStorage())
    vi.stubGlobal('sessionStorage', createStorage())
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it.each([
    ['blocked', () => blockStorage('localStorage')],
    ['missing', () => vi.stubGlobal('localStorage', undefined)],
    ['full', () => vi.stubGlobal('localStorage', fullStorage().storage)],
  ])('%s: keeps the seat while the page is open', async (_, breakStorage) => {
    breakStorage()
    const { localSeatStore: store } = await openPage()
    expect(store.read('bill_a')).toBeNull()
    store.write({ ...ani, coveredParticipantIds: ['bobi'] })
    expect(store.read('bill_a')).toEqual({
      ...ani,
      coveredParticipantIds: ['bobi'],
    })
    expect(store.read('bill_b')).toBeNull()

    store.clear('bill_b')
    expect(store.read('bill_a')).not.toBeNull()
    store.clear('bill_a')
    expect(store.read('bill_a')).toBeNull()
  })

  it('the seat that could not be saved wins over the older saved one, and clears with it', async () => {
    const { storage, saveAnyway } = fullStorage()
    vi.stubGlobal('localStorage', storage)
    saveAnyway(ani)
    const { localSeatStore: store } = await openPage()
    store.write(bobi)
    expect(store.read('bill_a')).toEqual(bobi)
    store.clear('bill_a')
    expect(store.read('bill_a')).toBeNull()
  })

  it('a cleared seat stays gone when storage will not remove it', async () => {
    const { storage, saveAnyway } = fullStorage()
    storage.removeItem = () => {
      throw new DOMException('blocked', 'SecurityError')
    }
    vi.stubGlobal('localStorage', storage)
    saveAnyway(ani)
    const { localSeatStore: store } = await openPage()
    store.clear('bill_a')
    expect(store.read('bill_a')).toBeNull()
  })

  it('goes back to storage once a write lands there, from this tab or another', async () => {
    const { storage, saveAnyway, free } = fullStorage()
    vi.stubGlobal('localStorage', storage)
    const { localSeatStore: store } = await openPage()
    store.write(ani)
    // Another tab takes a seat, then lets it go: this one is gone with it.
    saveAnyway(bobi)
    expect(store.read('bill_a')).toEqual(bobi)
    storage.removeItem(STORAGE_KEY)
    expect(store.read('bill_a')).toBeNull()

    store.write(ani)
    free()
    store.write(bobi)
    storage.removeItem(STORAGE_KEY)
    expect(store.read('bill_a')).toBeNull()
  })

  it.each([
    ['blocked', () => blockStorage('sessionStorage')],
    ['missing', () => vi.stubGlobal('sessionStorage', undefined)],
    ['full', () => vi.stubGlobal('sessionStorage', fullStorage().storage)],
  ])('%s: the device id stays the same', async (_, breakStorage) => {
    breakStorage()
    const { getOrCreateGuestDeviceId: deviceId } = await openPage()
    const id = deviceId()
    expect(id).not.toBe('')
    expect(deviceId()).toBe(id)
  })
})

describe('joinNoticeStore', () => {
  beforeEach(() => {
    vi.useRealTimers()
    vi.stubGlobal('sessionStorage', createStorage())
  })

  it('hands news to the join page of the same bill, until cleared', () => {
    joinNoticeStore.write('bill_a', 'Домакинът освободи мястото ти.')
    expect(joinNoticeStore.read('bill_b')).toBeNull()
    expect(joinNoticeStore.read('bill_a')).toEqual({
      message: 'Домакинът освободи мястото ти.',
    })
    // Read again (a reload, a second render): still there.
    expect(joinNoticeStore.read('bill_a')).toEqual({
      message: 'Домакинът освободи мястото ти.',
    })
    joinNoticeStore.clear('bill_a')
    expect(joinNoticeStore.read('bill_a')).toBeNull()
  })

  it('keeps the seat the news is about', () => {
    joinNoticeStore.write('bill_a', 'Домакинът освободи мястото ти.', 'ani')
    expect(joinNoticeStore.read('bill_a')).toEqual({
      message: 'Домакинът освободи мястото ти.',
      seatId: 'ani',
    })
  })

  it('forgets news older than half an hour', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    joinNoticeStore.write('bill_a', 'Стара новина.')
    vi.setSystemTime(Date.now() + 31 * 60_000)
    expect(joinNoticeStore.read('bill_a')).toBeNull()
    vi.useRealTimers()
  })

  it('works without storage', () => {
    vi.stubGlobal('sessionStorage', undefined)
    joinNoticeStore.write('bill_a', 'Новина.')
    expect(joinNoticeStore.read('bill_a')).toBeNull()
    joinNoticeStore.clear('bill_a')
  })
})
