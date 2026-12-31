// @vitest-environment edge-runtime
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from './_generated/api'
import { SUBSCRIPTION_MESSAGES } from '../shared/subscription-messages'
import { BILL_PARTICIPANTS_MAX } from '../shared/validation/constants'
import { FREE_FRIEND_GROUPS } from './lib/hostTier'
import { HOST_IDENTITY, seedBill, setupConvex } from './test.setup'
import type { SeededBill, TestConvex } from './test.setup'

const STRANGER = { subject: 'user_stranger', name: 'Непознат' }

afterEach(() => {
  vi.unstubAllEnvs()
})

async function participantNames(t: TestConvex, billId: SeededBill['billId']) {
  const rows = await t.run((ctx) =>
    ctx.db
      .query('participants')
      .withIndex('by_billId', (q) => q.eq('billId', billId))
      .collect(),
  )
  return rows
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((participant) => participant.name)
}

describe('friend groups', () => {
  it('enforces strict Host ownership on read, update, delete, and addToBill in both directions', async () => {
    const t = setupConvex()
    const bill = await seedBill(t)
    const groupId = await bill.host.mutation(api.friendGroups.create, {
      name: 'Колеги',
      memberNames: ['Вики', 'Гошо'],
    })
    const strangerBill = await seedBill(t, {
      hostIdentity: STRANGER,
      guests: [],
    })

    for (const attempt of [
      strangerBill.host.mutation(api.friendGroups.update, {
        groupId,
        name: 'Хак',
        memberNames: ['Хакер'],
      }),
      strangerBill.host.mutation(api.friendGroups.remove, { groupId }),
      strangerBill.host.mutation(api.friendGroups.addToBill, {
        billId: strangerBill.billId,
        groupId,
      }),
    ]) {
      await expect(attempt).rejects.toThrow('Групата не е намерена.')
    }
    expect(
      await bill.host.query(api.friendGroups.get, { groupId }),
    ).toMatchObject({ name: 'Колеги', memberNames: ['Вики', 'Гошо'] })
    expect(await strangerBill.host.query(api.friendGroups.listAll, {})).toEqual(
      [],
    )
    expect(await participantNames(t, strangerBill.billId)).toEqual([
      STRANGER.name,
    ])

    // A bill owner cannot attach someone else's group to their own bill either.
    const strangerGroupId = await strangerBill.host.mutation(
      api.friendGroups.create,
      { name: 'Чужда', memberNames: ['Вики'] },
    )
    await expect(
      bill.host.mutation(api.friendGroups.addToBill, {
        billId: bill.billId,
        groupId: strangerGroupId,
      }),
    ).rejects.toThrow('Групата не е намерена.')
  })

  it('caps Free Hosts at one group (freeing room on delete) while Pro and billing-off Hosts have no cap', async () => {
    const makeGroup = (host: SeededBill['host'], name: string) =>
      host.mutation(api.friendGroups.create, { name, memberNames: ['Вики'] })

    // Billing off: multiple groups allowed.
    const tOff = setupConvex()
    const hostOff = tOff.withIdentity(HOST_IDENTITY)
    await makeGroup(hostOff, 'Първа')
    await makeGroup(hostOff, 'Втора')
    expect(await hostOff.query(api.friendGroups.listAll, {})).toHaveLength(2)

    // Billing on: Free capped at FREE_FRIEND_GROUPS (1), delete frees slot, Pro lifts cap.
    vi.stubEnv('BILLING_ENABLED', 'true')
    const tOn = setupConvex()
    const host = tOn.withIdentity(HOST_IDENTITY)
    expect(FREE_FRIEND_GROUPS).toBe(1)

    const first = await makeGroup(host, 'Първа')
    await expect(makeGroup(host, 'Втора')).rejects.toMatchObject({
      data: {
        code: 'QUOTA_GROUPS',
        message: SUBSCRIPTION_MESSAGES.QUOTA_GROUPS,
      },
    })

    await host.mutation(api.friendGroups.remove, { groupId: first })
    await makeGroup(host, 'Втора')

    await tOn.run(async (ctx) => {
      const user = await ctx.db.query('users').first()
      await ctx.db.patch(user!._id, {
        plan: 'pro',
        subscriptionStatus: 'active',
      })
    })
    await makeGroup(host, 'Трета')
    expect(await host.query(api.friendGroups.listAll, {})).toHaveLength(2)
  })

  it('deduplicates existing and normalized names on addToBill and caps at BILL_PARTICIPANTS_MAX', async () => {
    const t = setupConvex()
    const bill = await seedBill(t, { guests: ['Ани'] })
    const groupId = await bill.host.mutation(api.friendGroups.create, {
      name: 'Колеги',
      memberNames: ['Ани', 'Вики', 'Гошо'],
    })

    await expect(
      bill.host.mutation(api.friendGroups.addToBill, {
        billId: bill.billId,
        groupId,
      }),
    ).resolves.toEqual({ added: 2, skipped: 1 })
    expect(await participantNames(t, bill.billId)).toEqual([
      HOST_IDENTITY.name,
      'Ани',
      'Вики',
      'Гошо',
    ])
    await expect(
      bill.host.mutation(api.friendGroups.addToBill, {
        billId: bill.billId,
        groupId,
      }),
    ).resolves.toEqual({ added: 0, skipped: 3 })

    // Case/whitespace normalization and blank filtering on explicit names.
    const bill2 = await seedBill(t, { guests: ['Ани'] })
    await expect(
      bill2.host.mutation(api.friendGroups.addToBill, {
        billId: bill2.billId,
        groupId,
        names: ['  аНи ', 'Вики', 'вики', ' ', 'Гошо'],
      }),
    ).resolves.toEqual({ added: 2, skipped: 2 })
    expect(await participantNames(t, bill2.billId)).toEqual([
      HOST_IDENTITY.name,
      'Ани',
      'Вики',
      'Гошо',
    ])

    // Stops cleanly at BILL_PARTICIPANTS_MAX (Host seat counts toward limit).
    const guests = Array.from(
      { length: BILL_PARTICIPANTS_MAX - 3 },
      (_, index) => `Гост ${index + 1}`,
    )
    const fullBill = await seedBill(t, { guests })
    const bigGroup = await fullBill.host.mutation(api.friendGroups.create, {
      name: 'Голяма',
      memberNames: ['Вики', 'Гошо', 'Дани', 'Ела'],
    })
    await expect(
      fullBill.host.mutation(api.friendGroups.addToBill, {
        billId: fullBill.billId,
        groupId: bigGroup,
      }),
    ).resolves.toEqual({ added: 2, skipped: 2 })
    expect(await participantNames(t, fullBill.billId)).toHaveLength(
      BILL_PARTICIPANTS_MAX,
    )
  })
})
