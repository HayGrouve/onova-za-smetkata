import { afterEach, describe, expect, it, vi } from 'vitest'
import { isDevModeEnabled } from './devMode'

describe('isDevModeEnabled', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('never enables DEV_MODE on production or unknown deployments, even if allowlisted', () => {
    vi.stubEnv('DEV_MODE', '')
    vi.stubEnv('CONVEX_DEPLOYMENT', 'striped-shepherd-984')
    expect(isDevModeEnabled()).toBe(false)

    vi.stubEnv('DEV_MODE', 'true')
    vi.stubEnv('CONVEX_DEPLOYMENT', 'random-unknown-slug')
    expect(isDevModeEnabled()).toBe(false)

    vi.stubEnv('CONVEX_DEPLOYMENT', 'coordinated-warbler-782')
    expect(isDevModeEnabled()).toBe(false)

    vi.stubEnv('CONVEX_DEPLOYMENT', 'prod:coordinated-warbler-782')
    vi.stubEnv('CONVEX_DEV_DEPLOYMENTS', 'prod:coordinated-warbler-782')
    expect(isDevModeEnabled()).toBe(false)
  })

  it('enables DEV_MODE on allowlisted dev deployments via CONVEX_DEPLOYMENT, extension, or cloud URL', () => {
    vi.stubEnv('DEV_MODE', 'true')
    vi.stubEnv('CONVEX_DEPLOYMENT', 'striped-shepherd-984')
    expect(isDevModeEnabled()).toBe(true)

    vi.stubEnv('CONVEX_DEPLOYMENT', 'my-custom-dev')
    vi.stubEnv('CONVEX_DEV_DEPLOYMENTS', 'my-custom-dev')
    expect(isDevModeEnabled()).toBe(true)

    vi.stubEnv('CONVEX_DEPLOYMENT', '')
    vi.stubEnv('CONVEX_DEV_DEPLOYMENTS', '')
    vi.stubEnv('CONVEX_CLOUD_URL', 'https://striped-shepherd-984.convex.cloud')
    expect(isDevModeEnabled()).toBe(true)
  })
})
