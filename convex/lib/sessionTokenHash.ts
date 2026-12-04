/**
 * A phone is remembered by a hash of its session token (the seat it made,
 * a seat the Host freed from it), so nothing stored hands out a token.
 */
export async function hashSessionToken(sessionToken: string): Promise<string> {
  const bytes = new TextEncoder().encode(sessionToken)
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
}
