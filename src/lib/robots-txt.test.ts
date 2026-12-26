import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { buildBillJoinPath } from './bill-join-url.ts'

interface Rule {
  allow: boolean
  path: string
}

interface Group {
  agents: string[]
  rules: Rule[]
}

function parseGroups(robotsTxt: string): Group[] {
  const groups: Group[] = []
  let agentsOpen = false
  for (const line of robotsTxt.split('\n')) {
    const field = /^\s*([\w-]+)\s*:\s*(.*?)\s*$/.exec(line.replace(/#.*/, ''))
    if (!field) continue
    const key = field[1].toLowerCase()
    const value = field[2]
    if (key === 'user-agent') {
      if (!agentsOpen) groups.push({ agents: [], rules: [] })
      groups.at(-1)?.agents.push(value.toLowerCase())
      agentsOpen = true
    } else if (key === 'allow' || key === 'disallow') {
      groups.at(-1)?.rules.push({ allow: key === 'allow', path: value })
      agentsOpen = false
    }
  }
  return groups
}

function matches(rulePath: string, path: string): boolean {
  const pattern = rulePath
    .replace(/[.+?^{}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
  return new RegExp(`^${pattern}`).test(path)
}

const GROUPS = parseGroups(
  readFileSync(
    join(import.meta.dirname, '..', '..', 'public/robots.txt'),
    'utf8',
  ),
)

/** RFC 9309: only the crawler's own group counts, there the longest rule wins. */
function canFetch(crawler: string, path: string): boolean {
  const own = GROUPS.filter((group) =>
    group.agents.includes(crawler.toLowerCase()),
  )
  const groups = own.length
    ? own
    : GROUPS.filter((group) => group.agents.includes('*'))
  const rules = groups
    .flatMap((group) => group.rules)
    .filter((rule) => rule.path !== '' && matches(rule.path, path))
    .sort(
      (a, b) =>
        b.path.length - a.path.length || Number(b.allow) - Number(a.allow),
    )
  return rules.length === 0 || rules[0].allow
}

const PREVIEW_CRAWLERS = [
  'facebookexternalhit',
  'Facebot',
  'Twitterbot',
  'LinkedInBot',
  'Slackbot',
  'Discordbot',
  'TelegramBot',
  'WhatsApp',
  'Viber',
]

const JOIN_LINK = buildBillJoinPath('k17abc', 'token')

const PRIVATE_PATHS = [
  '/bills/k17abc',
  '/bills/k17abc/claim?t=token',
  '/bills/k17abc/pay?t=token',
  '/bills/k17abc/summary',
  '/login',
  '/quick-bill',
  '/abonament',
  '/user-profile/security',
]

describe('robots.txt', () => {
  it.each(PREVIEW_CRAWLERS)(
    '%s may fetch the join link and nothing private',
    (crawler) => {
      expect(canFetch(crawler, JOIN_LINK)).toBe(true)
      expect(canFetch(crawler, '/')).toBe(true)
      expect(canFetch(crawler, '/og-image.png')).toBe(true)
      expect(PRIVATE_PATHS.filter((path) => canFetch(crawler, path))).toEqual(
        [],
      )
    },
  )

  it('keeps search crawlers to the public pages', () => {
    expect(canFetch('Googlebot', '/')).toBe(true)
    expect(
      [JOIN_LINK, ...PRIVATE_PATHS].filter((path) =>
        canFetch('Googlebot', path),
      ),
    ).toEqual([])
  })
})
