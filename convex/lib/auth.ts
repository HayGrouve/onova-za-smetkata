import { ConvexError } from 'convex/values'
import type { UserIdentity } from 'convex/server'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { assertBillOwnedBy } from './bill_ownership'
import { wasAkauntJustDeleted } from './deletedAkaunt'
import { nextSyncedAuthName } from '../../shared/host-profile'

export { assertBillOwnedBy } from './bill_ownership'

function isMutationCtx(ctx: QueryCtx | MutationCtx): ctx is MutationCtx {
  return 'insert' in ctx.db
}

/**
 * Origins allowed to mint a token for this deployment, from the comma
 * separated `CLERK_AUTHORIZED_PARTIES`. Empty (unset) turns the `azp` check off.
 */
function authorizedParties(): string[] {
  return (
    process.env.CLERK_AUTHORIZED_PARTIES?.split(',')
      .map((party) => party.trim())
      .filter(Boolean) ?? []
  )
}

/**
 * The caller's identity, or `null` when signed out. The only
 * `getUserIdentity()` call in `convex/`. Every онова за subdomain shares one
 * Clerk session, so once `CLERK_AUTHORIZED_PARTIES` is set, a token whose
 * `azp` (the origin that minted it) is missing or not listed counts as signed
 * out. `azp` reaches us only because `auth.config.ts` uses `customJwt`.
 */
async function getAuthorizedIdentity(
  ctx: QueryCtx | MutationCtx,
): Promise<UserIdentity | null> {
  const identity = await ctx.auth.getUserIdentity()
  if (!identity?.subject) return null

  const parties = authorizedParties()
  if (
    parties.length > 0 &&
    (typeof identity.azp !== 'string' || !parties.includes(identity.azp))
  ) {
    return null
  }
  return identity
}

/**
 * Profile photo URL. Under `customJwt` Clerk's `picture` claim arrives as a
 * custom claim of that name; `pictureUrl` is where the old `domain` config put it.
 */
function pictureFromIdentity(identity: UserIdentity): string | undefined {
  const { picture } = identity
  if (typeof picture === 'string' && picture) return picture
  return identity.pictureUrl || undefined
}

function newUserFields(identity: UserIdentity) {
  return {
    clerkSubject: identity.subject,
    email: identity.email,
    name: identity.name,
    image: pictureFromIdentity(identity),
    plan: 'free' as const,
  }
}

async function findUserByIdentity(
  ctx: QueryCtx | MutationCtx,
  identity: UserIdentity,
): Promise<Doc<'users'> | null> {
  return await ctx.db
    .query('users')
    .withIndex('by_clerkSubject', (q) => q.eq('clerkSubject', identity.subject))
    .unique()
}

async function syncAuthNameFromIdentity(
  ctx: MutationCtx,
  user: Doc<'users'>,
  identity: UserIdentity,
) {
  const nextName = nextSyncedAuthName(user.name, identity.name)
  if (!nextName) return
  await ctx.db.patch(user._id, { name: nextName })
}

export async function requireAuth(ctx: MutationCtx): Promise<Id<'users'>>
export async function requireAuth(ctx: QueryCtx): Promise<Id<'users'>>
export async function requireAuth(
  ctx: QueryCtx | MutationCtx,
): Promise<Id<'users'>> {
  const identity = await getAuthorizedIdentity(ctx)
  if (!identity) {
    throw new ConvexError('Изисква се вход')
  }

  const existing = await findUserByIdentity(ctx, identity)
  if (existing) {
    if (isMutationCtx(ctx)) {
      await syncAuthNameFromIdentity(ctx, existing, identity)
    }
    return existing._id
  }

  if (
    !isMutationCtx(ctx) ||
    (await wasAkauntJustDeleted(ctx, identity.subject))
  ) {
    throw new ConvexError('Изисква се вход')
  }

  return await ctx.db.insert('users', newUserFields(identity))
}

/** The signed-in Host's own row, made on their first call. */
export async function requireHost(ctx: MutationCtx): Promise<Doc<'users'>> {
  const host = await ctx.db.get(await requireAuth(ctx))
  if (!host) throw new ConvexError('Потребителят не е намерен.')
  return host
}

export async function getOptionalAuthUserId(
  ctx: QueryCtx | MutationCtx,
): Promise<Id<'users'> | null> {
  const identity = await getAuthorizedIdentity(ctx)
  if (!identity) return null

  const existing = await findUserByIdentity(ctx, identity)
  return existing?._id ?? null
}

export async function requireBillOwner(
  ctx: QueryCtx | MutationCtx,
  billId: Id<'bills'>,
): Promise<Doc<'bills'>> {
  const userId = await requireAuth(ctx)
  const bill = await ctx.db.get(billId)
  if (!bill?.ownerId) {
    throw new ConvexError('Сметката не е намерена')
  }
  assertBillOwnedBy(bill, userId)
  return bill
}
