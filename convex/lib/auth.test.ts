// @vitest-environment edge-runtime
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '../_generated/api'
import { setupConvex } from '../test.setup'
import type { TestConvex } from '../test.setup'

const SMETKATA = 'https://smetkata.onovaza.com'
const KUHNYATA = 'https://kuhnyata.onovaza.com'

afterEach(() => {
  vi.unstubAllEnvs()
})

async function storedUser(t: TestConvex, subject: string) {
  return await t.run(async (ctx) =>
    ctx.db
      .query('users')
      .withIndex('by_clerkSubject', (q) => q.eq('clerkSubject', subject))
      .unique(),
  )
}

describe('convex/lib/auth', () => {
  it('enforces CLERK_AUTHORIZED_PARTIES when set and allows any azp when unset', async () => {
    const t = setupConvex()
    await t
      .withIdentity({ subject: 'user_a', azp: KUHNYATA })
      .mutation(api.bills.create, {})
    expect(
      await t
        .withIdentity({ subject: 'user_a' })
        .query(api.users.viewer, { nowMs: Date.now() }),
    ).not.toBeNull()

    // With env set: missing or foreign azp is signed out and creates no user row
    vi.stubEnv('CLERK_AUTHORIZED_PARTIES', `${KUHNYATA}, ${SMETKATA},`)
    vi.stubEnv('CLERK_AUTHORIZED_PARTIES', SMETKATA)
    for (const identity of [
      { subject: 'user_a' },
      { subject: 'user_a', azp: KUHNYATA },
    ]) {
      const host = t.withIdentity(identity)
      await expect(host.mutation(api.bills.create, {})).rejects.toThrow(
        'Изисква се вход',
      )
      expect(
        await host.query(api.users.viewer, { nowMs: Date.now() }),
      ).toBeNull()
    }
    await expect(
      t
        .withIdentity({ subject: 'user_new', azp: KUHNYATA })
        .mutation(api.users.ensureCurrent, {}),
    ).rejects.toThrow('Изисква се вход')
    expect(await storedUser(t, 'user_new')).toBeNull()

    // Listed azp among multiple comma-separated origins succeeds
    vi.stubEnv('CLERK_AUTHORIZED_PARTIES', `${KUHNYATA}, ${SMETKATA},`)
    const allowed = t.withIdentity({ subject: 'user_a', azp: SMETKATA })
    expect(await allowed.mutation(api.bills.create, {})).toBeTruthy()
  })

  it('stores picture claim on new users and falls back to pictureUrl', async () => {
    const t = setupConvex()
    await t
      .withIdentity({
        subject: 'u_both',
        picture: 'https://img.example/new.png',
        pictureUrl: 'https://img.example/old.png',
      })
      .mutation(api.users.ensureCurrent, {})
    await t
      .withIdentity({
        subject: 'u_old',
        pictureUrl: 'https://img.example/old.png',
      })
      .mutation(api.users.ensureCurrent, {})
    expect((await storedUser(t, 'u_both'))?.image).toBe(
      'https://img.example/new.png',
    )
    expect((await storedUser(t, 'u_old'))?.image).toBe(
      'https://img.example/old.png',
    )
  })
})
