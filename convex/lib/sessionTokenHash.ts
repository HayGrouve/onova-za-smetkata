/**
 * SHA-256 of a Guest session token, as hex. A Sent pay request keeps it so
 * „<Host> не вижда превода ти“ reaches only the phone that sent the transfer,
 * without the request row holding the token itself.
 */
export async function hashSessionToken(sessionToken: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(sessionToken),
  )
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('')
}
