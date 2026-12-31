import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { createSessionToken, FIRST_TOKEN_MS } from './session-token.ts'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

const jwt = (sid: string, n: number) =>
  `h.${btoa(JSON.stringify({ sid, n }))}.s`
const refusal = (status: number) =>
  Object.assign(new Error('Clerk said no'), { status })

function browser() {
  const listeners = {
    session: new Set<() => void>(),
    wake: new Set<() => void>(),
  }
  const on = (set: Set<() => void>) => (listener: () => void) => {
    set.add(listener)
    return () => void set.delete(listener)
  }
  const clerk = {
    current: 'ana' as string | null | undefined,
    isOnline: true,
    fails: null as Error | null,
    delay: 0,
    calls: 0,
  }
  const late = vi.fn()
  const open = (sessionId: string) =>
    createSessionToken({
      sessionId,
      session: {
        currentId: () => clerk.current,
        onChange: (listener) => {
          const stop = on(listeners.session)(listener)
          listener()
          return stop
        },
        getToken: async () => {
          const [who, n] = [clerk.current, ++clerk.calls]
          if (clerk.delay)
            await new Promise((done) => setTimeout(done, clerk.delay))
          if (!who || !clerk.isOnline) return null
          if (clerk.fails) throw clerk.fails
          return jwt(who, n)
        },
      },
      network: { isOnline: () => clerk.isOnline, onWake: on(listeners.wake) },
      onLateToken: late,
    })
  const ask = (token: ReturnType<typeof open>, forceRefreshToken = true) => {
    const answer = { is: 'waiting' as string | null }
    void token.fetch({ forceRefreshToken }).then((value) => (answer.is = value))
    return answer
  }
  const goOnline = (isOnline: boolean) => {
    clerk.isOnline = isOnline
    if (isOnline) listeners.wake.forEach((listener) => listener())
  }
  const signIn = (id: string | null) => {
    clerk.current = id
    listeners.session.forEach((listener) => listener())
  }
  const listening = () => listeners.session.size + listeners.wake.size
  return { clerk, open, ask, goOnline, signIn, late, listening }
}
const pass = (ms = 0) => vi.advanceTimersByTimeAsync(ms)

async function signedInThenOffline() {
  const phone = browser()
  const ana = phone.open('ana')
  phone.ask(ana, false)
  await pass()
  phone.goOnline(false)
  return { ...phone, ana }
}

test('waits out long outages and resumes immediately when network returns', async () => {
  const { ana, ask, goOnline, late, listening } = await signedInThenOffline()
  const answer = ask(ana)
  await pass(10 * 60_000)
  expect(answer.is).toBe('waiting')
  goOnline(true)
  await pass()
  expect(answer.is).toContain('h.')
  expect(late).not.toHaveBeenCalled()
  expect(listening()).toBe(0)
})

test('survives flapping networks and transient Clerk 503/429/fetch errors without flooding or signing out', async () => {
  const { ana, ask, goOnline, clerk } = await signedInThenOffline()
  clerk.delay = 3_000
  const before = clerk.calls
  const flap = ask(ana)
  for (let i = 0; i < 40; i++) {
    goOnline(true)
    await pass(500)
    goOnline(false)
    await pass(500)
  }
  expect(flap.is).toBe('waiting')
  expect(clerk.calls - before).toBeLessThan(45)
  goOnline(true)
  await pass(10_000)
  expect(flap.is).toContain('h.')

  clerk.delay = 0
  for (const error of [
    new TypeError('Failed to fetch'),
    refusal(503),
    refusal(429),
  ]) {
    clerk.fails = error
    const retry = ask(ana)
    await pass(3 * 60_000)
    expect(retry.is).toBe('waiting')
    clerk.fails = null
    await pass(30_000)
    expect(retry.is).toContain('h.')
  }
})

test('returns null immediately and cleans up listeners when already signed out or signed out offline', async () => {
  const ended = browser()
  const dead = ended.open('ana')
  ended.signIn(null)
  const deadAns = ended.ask(dead)
  await pass()
  expect(deadAns.is).toBeNull()
  expect(ended.listening()).toBe(0)
  expect(ended.clerk.calls).toBe(0)

  const off = await signedInThenOffline()
  const offAns = off.ask(off.ana)
  await pass(60_000)
  off.signIn(null)
  await pass()
  expect(offAns.is).toBeNull()
  expect(off.listening()).toBe(0)
})

test('ends session on 401 and notifies onLateToken after non-fatal 404 recovery', async () => {
  const expired = await signedInThenOffline()
  const expAns = expired.ask(expired.ana)
  await pass(90_000)
  expired.clerk.fails = refusal(401)
  expired.goOnline(true)
  await pass()
  expect(expAns.is).toBeNull()
  expired.signIn(null)
  expect(expired.late).not.toHaveBeenCalled()
  expect(expired.listening()).toBe(0)

  const transient404 = await signedInThenOffline()
  transient404.clerk.fails = refusal(404)
  transient404.goOnline(true)
  const ans404 = transient404.ask(transient404.ana)
  await pass()
  expect(ans404.is).toBeNull()
  transient404.clerk.fails = null
  await pass(30_000)
  expect(transient404.late).toHaveBeenCalledTimes(1)
})

test('never leaks another account’s or session’s JWT across account switches', async () => {
  const { ana, open, ask, goOnline, clerk, signIn } =
    await signedInThenOffline()
  clerk.delay = 1_000
  goOnline(true)
  const forAna = ask(ana)
  await pass(500)
  signIn('boris')
  await pass()
  expect(forAna.is).toBeNull()
  const forBoris = ask(open('boris'), false)
  await pass(5_000)
  expect(forBoris.is).toBe(jwt('boris', clerk.calls))
  expect(forAna.is).toBeNull()

  const wrongSid = createSessionToken({
    sessionId: 'ana',
    session: {
      currentId: () => 'ana',
      onChange: () => () => {},
      getToken: async () => jwt('boris', 1),
    },
    network: { isOnline: () => true, onWake: () => () => {} },
    onLateToken: () => {},
  })
  const mismatch = wrongSid.fetch({ forceRefreshToken: false })
  await pass(FIRST_TOKEN_MS)
  expect(await mismatch).toBeNull()
})

test('times out first token for public pages then notifies late, and waits while Clerk is still loading', async () => {
  const { open, ask, clerk, late } = browser()
  clerk.fails = refusal(503)
  const answer = ask(open('ana'), false)
  await pass(FIRST_TOKEN_MS - 1)
  expect(answer.is).toBe('waiting')
  await pass(1)
  expect(answer.is).toBeNull()
  clerk.fails = null
  await pass(30_000)
  expect(late).toHaveBeenCalledTimes(1)

  const loading = browser()
  loading.clerk.current = undefined
  const waitLoad = loading.ask(loading.open('ana'), false)
  await pass(1_500)
  expect(waitLoad.is).toBe('waiting')
  loading.clerk.current = 'ana'
  await pass(5_000)
  expect(waitLoad.is).toContain('h.')
})
