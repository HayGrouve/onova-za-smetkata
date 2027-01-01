# Engineering Guidelines

Project-specific conventions for agents working in this repo. Read this after `GLOSSARY.md` when exploring or implementing a change.

## Product

**Онова за сметката** — mobile web PWA for splitting restaurant bills in Bulgarian. Hosts create bills, assign receipt items to participants, track guest payments, and share totals. Guests join via share link without an account.

## Host identity and SaaS billing

These are separate products. Do not collapse them into “Clerk Billing”.

| Concern                                                                | Owner                                                                                                       |
| ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Host sign-in (Google + email code)                                     | **Clerk**, the shared Акаунт on onovaza.com/vhod — [ADR 0005](../adr/0005-sign-in-and-akaunt-on-the-hub.md) |
| Host Pro subscription (€2.99/mo or €29/yr, Checkout + Customer Portal) | **Stripe Managed Payments** — [ADR 0004](../adr/0004-stripe-managed-payments.md), behind `BILLING_ENABLED`  |
| Free/Pro quota enforcement                                             | **Convex** (`convex/lib/hostTier.ts`)                                                                       |
| Guest join                                                             | Share token + `guestSessions` (no Clerk account)                                                            |
| Guest restaurant payment                                               | Host Revolut / IBAN (not Stripe)                                                                            |

Do **not** enable Clerk Billing in the Clerk Dashboard. Host Pro plan state on `users` is written by the Stripe sync (`convex/billing.ts`, `convex/billingStripe.ts`, webhook in `convex/http.ts`), not Clerk. While the billing switch (`BILLING_ENABLED`) is off, `getEntitledTier` gives every Host Pro limits.

## Architecture map

```
shared/          Pure TS: schemas, calculations, validation, shared message strings
convex/          Backend: persistence, auth, guest sessions, OCR, rate limits
convex/lib/      Server helpers reused across Convex modules
src/routes/      TanStack Router file routes
src/components/  UI (bills/, layout/, ui/ shadcn)
src/lib/         Browser-only helpers (storage, PWA, clipboard, share text)
e2e/             Playwright critical-path specs (3 journeys)
```

**Where logic belongs**

| Kind of logic                                      | Put it in                        |
| -------------------------------------------------- | -------------------------------- |
| Money math, Zod schemas, validation rules          | `shared/`                        |
| Auth checks, DB access, guest privacy, rate limits | `convex/` or `convex/lib/`       |
| Browser storage, PWA, clipboard, Revolut launch    | `src/lib/`                       |
| Layout and interaction                             | `src/components/`, `src/routes/` |

Before duplicating logic, check whether `shared/` or `convex/lib/` already owns it. Import `shared/` modules directly from `src/` and `convex/` — do not add re-export shims in `src/lib/` or `convex/lib/`.

## Host vs guest

Domain terms and auth boundaries: **`.cursor/rules/context-core.mdc`**. Implementation detail:

- **Host** — authenticated bill owner. Routes like `/bills/$billId`, `/bills/$billId/summary`. Guarded by `requireAuth` / `requireBillOwner` on the server and `useRequireHostAuth` on the client.
- **Guest** — unauthenticated participant. Joins via `?t={shareToken}` → `/join` → `/claim`. Mutations require a live guest session (`convex/lib/guestSession.ts`: `requireGuest`, or `requireSeatActor` where the Host may act too). A live session implies the current share link, so session-holding calls take no share token.
- **Clerk is not mounted on the Guest pages** (join, claim, pay without `?mode=host`; see `isGuestPage` in `shared/app-header-route-context.ts`), so their phones never download Clerk. Components in the app shell read sign-in state through `useHostAuth()` (`src/hooks/use-host-auth.ts`), which is signed out there; call Clerk hooks only from Host pages. Сметката renders no Clerk component: `/login` bounces to Clerk's sign-in URL and the avatar is our own menu (`host-avatar-menu.tsx`), see ADR 0005.

Guest-facing queries must not leak other participants' payment details. Respect existing privacy boundaries in `getForGuest` and related helpers.

## Imports and generated files

- **Aliases**: `#/*` and `@/*` map to `src/*`. Use `#/…` with `.ts`/`.tsx` extensions (`verbatimModuleSyntax: true`).
- **`shared/`**: import with relative paths from `src/` or `convex/` (no alias). Convex tsconfig includes `../shared/**/*`.
- **Do not edit**: `convex/_generated/*`, `src/routeTree.gen.ts`.
- **Route tree**: `pnpm run dev` / `pnpm run build` regenerate `src/routeTree.gen.ts` after adding or moving route files.

## Convex

See `.cursor/rules/convex.mdc` for backend conventions; schema validators and system fields: https://docs.convex.dev/database/types

- New tables and indices go in `convex/schema.ts`.
- Put reusable server logic in `convex/lib/`, not duplicated across top-level modules.
- A photo id (`v.id('_storage')`) sent by the phone goes through `assertFreshUpload` (`convex/lib/receiptStorage.ts`) before anything keeps it: a fresh upload that no bill or quick scan holds yet, since whatever keeps a photo may later delete it. A table that keeps a photo id must also be checked in `isPhotoHeld`, or the hourly sweep deletes its photos.
- Guest session liveness lives in `guestSessionPresence`, written by the heartbeat; the session row changes only when seats do. Queries never decide liveness (no clock, no presence reads) — mutations check the TTL through `requireGuest`, and the minute sweep (`guestSessions.endQuiet`) signs quiet phones off, which is what frees their seats on screen.
- Secrets and server flags (`DEV_MODE`, OAuth keys, `GEMINI_API_KEY`) live in the **Convex Dashboard**, not Vercel.
- **`DEV_MODE=true`** is allowed only on dev deployments in the allowlist (`convex/lib/devMode.ts`). Never on production.

## UI and copy

- **Bulgarian only** — no i18n framework. User-facing strings are hardcoded in Bulgarian.
- Prefer centralized message modules when logic is shared across client and server:
  - `shared/guest-flow-messages.ts`
  - `shared/combined-payment-messages.ts`
  - `src/lib/destructive-action-copy.ts` (confirm dialogs)
- Use domain vocabulary from `GLOSSARY.md` in UI labels, issue titles, and test names.

**Android's Back closes what is open first.** The roots in `src/components/ui/{sheet,dialog,alert-dialog,dropdown-menu}.tsx` call `useBackCloses` (`src/hooks/use-back-closes.ts`): one browser `CloseWatcher` per open layer, so Back does what the layer's X does and the page stays. Older browsers and the iPhone's swipe leave the page, whatever is open; a layer mounted above the pages (a question, the menu) then closes with it. Call sites do nothing for it. Keep that call when re-adding one of these from shadcn, and add it to the root of any new kind of layer that covers the page. A layer that may refuse to close (a save under way) refuses in its `onOpenChange`, by leaving `open` true: Back asks there, as X does, and the next Back without a tap gets through. An automatic redirect from a page, and leaving a bill that is being deleted, navigate with `replace: true`, or Back lands where it is only sent forward again. The bill's steps are counted in the history state (`billStops`): once a bill is closed, its one page takes the place of the first step, and the next Back leaves the bill (`src/hooks/use-final-bill-steps.ts`), so navigate between steps with `state: nextBillStop`.

Install new shadcn components with:

```bash
pnpm dlx shadcn@latest add <component>
```

## Testing

| Layer          | Command                 | Convention                                                                     |
| -------------- | ----------------------- | ------------------------------------------------------------------------------ |
| Unit           | `pnpm run test`         | `*.test.ts` / `*.test.tsx` colocated with source                               |
| Convex (fakes) | `pnpm run test`         | `convex/<module>.test.ts` on `convex-test`; fixtures in `convex/test.setup.ts` |
| E2E            | `pnpm run test:e2e`     | `e2e/*.spec.ts` — needs `npx convex dev` + `DEV_MODE` on dev deployment        |
| Full gate      | `pnpm run ci:preflight` | Prettier + ESLint + typecheck + Knip + Vitest + PWA icons + build              |

**Where a test belongs**

1. **`shared/`** — pure business rules: money, Unit allocation, claim plans, readiness, schemas. Money rules carry `fast-check` properties (Shares add up to the cent, the Host is never Outstanding) on top of a few worked examples.
2. **`convex/*.test.ts`** — what the server actually enforces, driven through the real mutations: who may act for a seat, share links and ownership, the final-bill lock, which rows a payment writes. Seed with `seedBill` / `joinAsGuest`; assert on stored rows and thrown messages. Prefer this over unit-testing a single `convex/lib` guard.
3. **`src/lib/`** — client adapters and browser helpers (storage, clipboard, URL building).
4. **`e2e/`** — only whole browser journeys that the layers above cannot see (live updates between phones, Clerk, Revolut hand-off); see `e2e/README.md`.

Do not test copy: asserting a Bulgarian string equals itself breaks on wording edits and never catches a bug. Assert behaviour and reuse the message constant (e.g. `GUEST_FLOW_MESSAGES.nameTaken`) when a test needs the text.

Vitest excludes `e2e/**`, `.worktrees/**`, and `.claude/worktrees/**`. Local git worktrees there are ignored by git and tooling — do not commit them.

**Knip** (`pnpm run knip`, part of the full gate) fails on unused files, exports, and dependencies. A second `--production` pass also fails on exports that only tests import, so a test cannot keep dead code alive. Delete dead code rather than ignoring it; `knip.json` only ignores shadcn `src/components/ui/**` and `public/sw.js`.

When implementing from a spec or ticket, prefer `/tdd` at agreed seams (usually `shared/` or a `convex/*.test.ts` scenario).

## Local development

Two terminals:

```bash
npx convex dev    # terminal 1
pnpm run dev      # terminal 2 — http://localhost:3000
```

Copy `.env.example` → `.env.local` and set `VITE_CONVEX_URL` and `VITE_CLERK_PUBLISHABLE_KEY`. Set `CLERK_JWT_ISSUER_DOMAIN` on the **Convex dev deployment** (Dashboard).

## Before finishing

1. Run `pnpm run ci:preflight` (the pre-commit hook runs this automatically).
2. If you touched guest/host browser flows, run E2E locally per `e2e/README.md`.
3. If you changed routes, run `pnpm run build` (or `dev`) and commit `src/routeTree.gen.ts` if it changed.
4. If you changed schema shape for existing data, note whether a manual `npx convex run backfill:*` is needed (see `docs/DEPLOY.md`).
5. Use `/code-review` on substantial changes before opening a PR.

## Common pitfalls

- Editing generated files instead of their sources.
- Putting business logic only in React components instead of `shared/` or `convex/lib/`.
- Confusing **client** dev mode (`import.meta.env.DEV`) with **server** `DEV_MODE` — both are needed for local auto-auth.
- Treating **Clerk Billing** as the Host Pro stack — Host Pro is Stripe ([ADR 0003](../adr/0003-stripe-billing-beside-clerk.md)).
- Using English in user-facing copy.
- Animating with `motion/react` on a route whose `component` is not wrapped in `withReducedMotion` (`src/components/motion-root.tsx`): Motion then ignores prefers-reduced-motion. The config sits on the animating routes, not the root, to keep motion out of the entry bundle.
- Drifting from `GLOSSARY.md` terms (e.g. calling a Guest a "member" or the host's seat a "guest").
- Assuming E2E runs in CI — it is optional unless `E2E_VITE_CONVEX_URL` is configured.

## Related docs

- `GLOSSARY.md` — domain glossary (required reading)
- `docs/adr/0002-clerk-auth-billing.md` — Clerk for Host auth
- `docs/adr/0005-sign-in-and-akaunt-on-the-hub.md` — sign-in, the Акаунт and the legal texts live on the hub
- `docs/adr/0003-stripe-billing-beside-clerk.md` — Stripe Billing for Host Pro
- `docs/adr/0004-stripe-managed-payments.md` — Stripe Managed Payments, billing switch
- `README.md` — setup and scripts
- `docs/DEPLOY.md` — env matrix, deploy path, security notes, backfills
- `e2e/README.md` — Playwright prerequisites and failure modes
- `.cursor/rules/` — Cursor rules (`project`, `context-core`, `convex`, `frontend`, `shared`, `e2e`, `tanstack-start`)
