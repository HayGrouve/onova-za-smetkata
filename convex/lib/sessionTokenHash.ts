/**
 * SHA-256 of a Guest session token, as hex. Stored wherever a phone must be
 * recognised later without the row holding the token itself: the seat it
 * made, a seat the Host freed from it, and a Sent pay request (so „<Host> не
 * вижда превода ти“ reaches only the phone that sent the transfer).
 */
export async function hashSessionToken(sessionToken: string): Promise<string> {
  return await sha256Hex(sessionToken)
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(text),
  )
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('')
}
