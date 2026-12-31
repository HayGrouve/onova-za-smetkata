import { Webhook } from 'standardwebhooks'
import { describe, expect, it } from 'vitest'
import { parseClerkEvent, verifyClerkWebhook } from './clerkWebhook'

const secret = 'whsec_' + btoa('clerk-endpoint-secret-for-tests')
const payload = JSON.stringify({
  type: 'user.deleted',
  object: 'event',
  data: { id: 'user_abc', object: 'user', deleted: true },
})
const signedAt = 1_790_000_000
const nowMs = signedAt * 1000

function svixHeaders(
  body: string,
  options: { secret?: string; id?: string } = {},
) {
  const id = options.id ?? 'msg_1'
  return {
    id,
    timestamp: String(signedAt),
    signature: new Webhook(options.secret ?? secret).sign(
      id,
      new Date(nowMs),
      body,
    ),
  }
}

describe('clerkWebhook', () => {
  it('verifies Standard Webhook signatures (incl. rotation) and rejects tampering, wrong secret/id, missing headers, and replays', async () => {
    const headers = svixHeaders(payload)
    expect(await verifyClerkWebhook({ payload, headers, secret, nowMs })).toBe(
      true,
    )

    const other = svixHeaders(payload, {
      secret: 'whsec_' + btoa('the-previous-secret'),
    })
    expect(
      await verifyClerkWebhook({
        payload,
        headers: {
          ...headers,
          signature: `${other.signature} ${headers.signature}`,
        },
        secret,
        nowMs,
      }),
    ).toBe(true)

    expect(
      await verifyClerkWebhook({
        payload: payload.replace('user_abc', 'user_xyz'),
        headers,
        secret,
        nowMs,
      }),
    ).toBe(false)
    expect(
      await verifyClerkWebhook({
        payload,
        headers: svixHeaders(payload, { secret: 'whsec_' + btoa('other') }),
        secret,
        nowMs,
      }),
    ).toBe(false)
    expect(
      await verifyClerkWebhook({
        payload,
        headers: { ...headers, id: 'msg_2' },
        secret,
        nowMs,
      }),
    ).toBe(false)
    expect(
      await verifyClerkWebhook({
        payload,
        headers: { id: null, timestamp: null, signature: null },
        secret,
        nowMs,
      }),
    ).toBe(false)
    expect(
      await verifyClerkWebhook({
        payload,
        headers,
        secret,
        nowMs: nowMs + 301_000,
      }),
    ).toBe(false)
  })

  it('parses Clerk events and rejects invalid payloads', () => {
    expect(parseClerkEvent(payload)).toEqual({
      type: 'user.deleted',
      userId: 'user_abc',
    })
    expect(parseClerkEvent('not json')).toBeNull()
    expect(parseClerkEvent(JSON.stringify({ data: {} }))).toBeNull()
  })
})
