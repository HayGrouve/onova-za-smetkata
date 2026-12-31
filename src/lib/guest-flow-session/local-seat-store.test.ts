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

describe('localSeatStore and joinNoticeStore', () => {
  const ani = {
    billId: 'bill_a',
    participantId: 'ani',
    sessionToken: 'ani-token',
    shareToken: 'share-1',
  }
  const bobi = { ...ani, participantId: 'bobi', sessionToken: 'bobi-token' }

  beforeEach(() => {
    vi.stubGlobal('localStorage', createStorage())
    vi.stubGlobal('sessionStorage', createStorage())
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('persists sessions with Covered seats, scopes clear/overwrite by bill, ignores corrupt entries, and persists deviceId', () => {
    expect(localSeatStore.read('bill_a')).toBeNull()
    expect(createGuestSessionToken().length).toBeGreaterThan(0)
    const dev = getOrCreateGuestDeviceId()
    expect(getOrCreateGuestDeviceId()).toBe(dev)
    expect(sessionStorage.getItem(DEVICE_KEY)).toBe(dev)

    localSeatStore.write({ ...ani, coveredParticipantIds: ['bobi'] })
    expect(localSeatStore.read('bill_a')).toEqual({
      ...ani,
      coveredParticipantIds: ['bobi'],
    })
    localSeatStore.clear('bill_b')
    expect(localSeatStore.read('bill_a')).not.toBeNull()
    localSeatStore.write({ ...bobi, billId: 'bill_b' })
    expect(localSeatStore.read('bill_a')).toBeNull()
    expect(localSeatStore.read('bill_b')?.participantId).toBe('bobi')
    localSeatStore.clear('bill_b')
    expect(localSeatStore.read('bill_b')).toBeNull()

    localStorage.setItem(STORAGE_KEY, '{not-json')
    expect(localSeatStore.read('bill_a')).toBeNull()
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        billId: 'bill_a',
        participantId: 'p1',
        sessionToken: 't',
      }),
    )
    expect(localSeatStore.read('bill_a')).toBeNull()
  })

  it('falls back to in-memory storage when localStorage/sessionStorage is blocked, missing, or full, and resyncs when writes succeed', async () => {
    async function openPage() {
      vi.resetModules()
      return await import('./local-seat-store.ts')
    }
    function fullStorage() {
      const storage = createStorage()
      const setItem = storage.setItem.bind(storage)
      storage.setItem = () => {
        throw new DOMException('full', 'QuotaExceededError')
      }
      return {
        storage,
        saveAnyway: (session: object) =>
          setItem(STORAGE_KEY, JSON.stringify(session)),
        free: () => {
          storage.setItem = setItem
        },
      }
    }

    // Blocked localStorage & sessionStorage still keep session and stable deviceId in memory
    for (const name of ['localStorage', 'sessionStorage'] as const) {
      Object.defineProperty(globalThis, name, {
        configurable: true,
        get() {
          throw new DOMException('blocked', 'SecurityError')
        },
      })
    }
    const blocked = await openPage()
    blocked.localSeatStore.write({ ...ani, coveredParticipantIds: ['bobi'] })
    expect(blocked.localSeatStore.read('bill_a')).toEqual({
      ...ani,
      coveredParticipantIds: ['bobi'],
    })
    blocked.localSeatStore.clear('bill_a')
    expect(blocked.localSeatStore.read('bill_a')).toBeNull()
    expect(blocked.getOrCreateGuestDeviceId()).toBe(
      blocked.getOrCreateGuestDeviceId(),
    )

    // Full storage: unsaved write wins over stale saved value, cleared stays gone, and recovers when another tab writes
    const { storage, saveAnyway, free } = fullStorage()
    vi.stubGlobal('localStorage', storage)
    vi.stubGlobal('sessionStorage', createStorage())
    saveAnyway(ani)
    const { localSeatStore: store } = await openPage()
    store.write(bobi)
    expect(store.read('bill_a')).toEqual(bobi)
    store.clear('bill_a')
    expect(store.read('bill_a')).toBeNull()

    store.write(ani)
    saveAnyway(bobi)
    expect(store.read('bill_a')).toEqual(bobi)
    free()
    store.write(ani)
    storage.removeItem(STORAGE_KEY)
    expect(store.read('bill_a')).toBeNull()
  })

  it('joinNoticeStore scopes notices by bill, retains seatId, expires after 30m, and tolerates missing storage', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    joinNoticeStore.write('bill_a', 'Домакинът освободи мястото ти.', 'ani')
    expect(joinNoticeStore.read('bill_b')).toBeNull()
    expect(joinNoticeStore.read('bill_a')).toEqual({
      message: 'Домакинът освободи мястото ти.',
      seatId: 'ani',
    })
    vi.setSystemTime(Date.now() + 31 * 60_000)
    expect(joinNoticeStore.read('bill_a')).toBeNull()

    joinNoticeStore.write('bill_a', 'Новина.')
    joinNoticeStore.clear('bill_a')
    expect(joinNoticeStore.read('bill_a')).toBeNull()

    vi.stubGlobal('sessionStorage', undefined)
    joinNoticeStore.write('bill_a', 'Новина.')
    expect(joinNoticeStore.read('bill_a')).toBeNull()
  })
})
