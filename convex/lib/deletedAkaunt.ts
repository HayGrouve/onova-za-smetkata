import type { MutationCtx } from '../_generated/server'

/** A signed in tab keeps a working token for about a minute; ten is plenty. */
const DELETED_AKAUNT_REFUSED_MS = 10 * 60 * 1000

/** Kept in `rateLimitBuckets`, so the cleanup cron drops it within hours. */
function deletedKey(clerkSubject: string): string {
  return `deleted:${clerkSubject}`
}

async function noteFor(ctx: MutationCtx, clerkSubject: string) {
  return await ctx.db
    .query('rateLimitBuckets')
    .withIndex('by_key', (q) => q.eq('key', deletedKey(clerkSubject)))
    .first()
}

/** Notes that the whole Акаунт was just deleted, not only its Сметка data. */
export async function noteAkauntDeleted(
  ctx: MutationCtx,
  clerkSubject: string,
): Promise<void> {
  const note = await noteFor(ctx, clerkSubject)
  if (note) await ctx.db.delete(note._id)
  await ctx.db.insert('rateLimitBuckets', {
    key: deletedKey(clerkSubject),
    windowStart: Date.now(),
    count: 1,
  })
}

/** A tab left open after the deletion: it must not make the Host anew. */
export async function wasAkauntJustDeleted(
  ctx: MutationCtx,
  clerkSubject: string,
): Promise<boolean> {
  const note = await noteFor(ctx, clerkSubject)
  return (
    note !== null && Date.now() - note.windowStart < DELETED_AKAUNT_REFUSED_MS
  )
}
