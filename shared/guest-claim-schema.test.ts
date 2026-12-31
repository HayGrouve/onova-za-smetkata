import { describe, expect, it } from 'vitest'
import { buildClaimActorKey, parseGuestClaimInput } from './guest-claim-schema'
import { DEVICE_ID_MAX } from './validation/constants'

describe('guest-claim-schema', () => {
  it('validates deviceId without truncating overlong ids and builds device/token actor keys', () => {
    expect(parseGuestClaimInput({ deviceId: '   ' })).toEqual({
      ok: true,
      deviceId: undefined,
    })
    expect(parseGuestClaimInput({ deviceId: ' dev-1 ' })).toEqual({
      ok: true,
      deviceId: 'dev-1',
    })
    expect(
      parseGuestClaimInput({ deviceId: 'x'.repeat(DEVICE_ID_MAX + 1) }).ok,
    ).toBe(false)

    expect(buildClaimActorKey('tok', 'dev-1')).toBe('device:dev-1')
    expect(buildClaimActorKey('tok')).toBe('token:tok')
  })
})
