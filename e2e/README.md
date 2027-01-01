# E2E tests

Playwright covers the critical browser journeys: a bill from first line to finalized, guest claiming by count (no accidental splits), explicit sharing, Covered seats, combined-pay banner timing, Host account, and host onboarding. Server rules (seat locks, share links, payments, the final-bill lock) are tested faster in `convex/*.test.ts`; keep E2E for what only a browser shows. Tests need **Clerk Testing Tokens** and a dev Convex deployment.

Run these locally before merge when you touch guest/host browser flows. In CI, the `e2e` job runs only when the repo secret `E2E_VITE_CONVEX_URL` is set; otherwise it is skipped. It also needs `E2E_VITE_CLERK_PUBLISHABLE_KEY`, `E2E_CLERK_SECRET_KEY` and `E2E_CLERK_USER_EMAIL`: the "онова за" Clerk app's **development** instance and its `smetkata+clerk_test@example.com` user. `E2E_VITE_CONVEX_URL` is the dev deployment `striped-shepherd-984`. Full matrix: `docs/DEPLOY.md` → "Environment variables".

## Prerequisites

1. **Chromium** (once):

   ```bash
   pnpm run test:e2e:install
   ```

2. **Convex dev backend** (terminal 1):

   ```bash
   npx convex dev
   ```

3. **Frontend env** in `.env.local` (see `.env.example`). Host sign-in runs on the development instance of the shared Clerk app "онова за"; `clerk env pull --app app_3Lk5Y1X31WAloPBVBUnYrtoTplv --instance dev --print` prints its keys:

   ```
   CONVEX_DEPLOYMENT=dev:striped-shepherd-984
   VITE_CONVEX_URL=https://striped-shepherd-984.convex.cloud
   VITE_CLERK_PUBLISHABLE_KEY=pk_test_...
   CLERK_SECRET_KEY=sk_test_...
   E2E_CLERK_USER_EMAIL=smetkata+clerk_test@example.com
   ```

   `CLERK_SECRET_KEY` powers Clerk Testing Tokens (`e2e/global-setup.ts`). `E2E_CLERK_USER_EMAIL` is the `+clerk_test` user in that dev instance used by `openHostContext`; Testing Tokens and `clerk.signIn` work on any dev instance, so the helpers need no change when the instance does. Leave `VITE_APP_ORIGIN` and the sign-in URLs unset. The sign-in specs expect `/login` to bounce to the dev Account Portal (`*.accounts.dev/sign-in`), which is where Clerk sends signed-out visitors when the sign-in URLs are unset.

4. **Convex env** on the dev deployment (already set on `striped-shepherd-984`):

   ```
   CLERK_JWT_ISSUER_DOMAIN=https://fancy-bobcat-6703.clerk.accounts.dev
   DEV_MODE=true
   ```

   The tests run against **whatever functions sit on dev Convex**: when your branch changes `convex/`, push it with `npx convex dev --once` (or keep `npx convex dev` running) before trusting a local or CI run. CI and PR previews share that one dev deployment.
   `DEV_MODE=true` also raises its limit on new bills from 60 to 1000 an hour, so several runs can follow each other.

5. **Run tests** (terminal 2):

   ```bash
   pnpm run test:e2e
   ```

   Playwright starts `pnpm run dev` unless port 3000 is already in use.

## Specs

| File                                  | Journey                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `bill-lifecycle.spec.ts`              | Host builds a bill, a guest pays by Revolut, Host confirms and paints on „Маса“, marks the rest „Получих“ on „Плащане“, closes                                                                                                                                                                                                                                                                                                                                                                         |
| `close-from-table.spec.ts`            | With a transfer on its way a tip asks first and „Назад“ keeps the old one; then, without leaving „Маса“: „Потвърди“, „Те са мои“, „Отмени“, again, „Приключи“                                                                                                                                                                                                                                                                                                                                          |
| `guest-claim-by-count.spec.ts`        | Two phones tap the same receipt line at once — nobody ends up splitting                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `guest-share-unit.spec.ts`            | Sharing a Unit from the line's „⋯“ puts half on a friend right away                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `guest-covered-seat.spec.ts`          | One phone claims and pays for two seats (another phone tapping the covered seat is told whose it is); Host confirms both                                                                                                                                                                                                                                                                                                                                                                               |
| `guest-pay-for-other-release.spec.ts` | A pay-for-others pick frees the covered Guest when the payer's phone leaves                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `guest-adds-self.spec.ts`             | No names typed: Guests add themselves and pay; duplicate name → „Ти ли си…“ / a letter (one hint, „Влез“ waits for the letter); adding switched off shows as a hint; two phones typing at once and adding switched off keep the name; an offered seat taken live; a taken seat says whose it is, and its name typed again points back at it; the Host frees a seat stuck on another phone, a new phone takes it, and the old phone keeps the news above the names; one kind of seat shows no link mark |
| `cash-promise.spec.ts`                | A Guest says „Ще дам в брой“, takes it back, says it again; Home shows „Чака потвърждение“ instead of „Напомни“ and leads to the confirm                                                                                                                                                                                                                                                                                                                                                               |
| `host-waiting-payments.spec.ts`       | On phones that once folded the dock: the Guest's total and „Откъсни и плати“ show; a payment that lands while the Host is on „Бележка“, on Home or on another bill is seen live, confirmed or rejected in one tap, with one „Потвърди“ per transfer                                                                                                                                                                                                                                                    |
| `guest-transfer-not-lost.spec.ts`     | Revolut opened with no connection: the slip says the Host does not know yet; the transfer arrives after a reload and after the seat lapsed; one taken back never does. One that arrived unheard, taken back and marked again as cash waits as cash. For a seat another phone has taken: a notice on the join, claim and pay pages until closed. When someone else pays for the seat first: refused with „кажи на …“, then who paid, on both pages                                                      |
| `discount-and-service.spec.ts`        | A discount in percent and a service charge reach the receipt foot, the Slip and the Pay step, and leave them when removed                                                                                                                                                                                                                                                                                                                                                                              |
| `combined-guest-payment.spec.ts`      | Host payment banner appears only after Revolut opens                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `host-account-route.spec.ts`          | Avatar menu (only „Акаунт“, „Изход“), Изход, `/abonament`, `/user-profile` 308                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `sign-in-bounce.spec.ts`              | Signed-out Започни, deep links, old `/login` links bounce to Clerk sign-in                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `not-found.spec.ts`                   | 404 page; `/privacy`, `/terms`, `/user-profile/*` answer 308                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `host-onboarding.spec.ts`             | One guidance line on a new bill, stopped from the menu; welcome dismiss                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `bill-receipts.spec.ts`               | Several receipt photos on one bill: multi-pick, remove (lines stay), 10-photo cap                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `phone-back.spec.ts`                  | A browser close request (what Android's Back sends) closes one layer at a time, and so does Escape; Back gets past a closed bill and a deleted one. Android's own button is for a real phone                                                                                                                                                                                                                                                                                                           |
| `delete-my-data.spec.ts`              | Изтрий данните: Данни from the kebab, typed ИЗТРИЙ, bills gone, still signed in                                                                                                                                                                                                                                                                                                                                                                                                                        |

## Common failures

| Symptom                                                        | Cause                                                                                              | Fix                                                                                                                       |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `E2E host auth is not available`                               | Clerk sign-in failed                                                                               | Set `CLERK_SECRET_KEY`; set `E2E_CLERK_USER_EMAIL` to a dev user                                                          |
| Missing Clerk config screen                                    | `VITE_CLERK_PUBLISHABLE_KEY` unset                                                                 | Add Clerk keys to `.env.local`                                                                                            |
| Stuck on „Зареждане…“ then timeout                             | Convex URL mismatch, Clerk JWT not set, or keys from another Clerk instance                        | Fix `VITE_CONVEX_URL`; keys and `CLERK_JWT_ISSUER_DOMAIN` must both be the "онова за" dev instance                        |
| „Снимай бележката“ or „Въведи на ръка“ opens „Надгради до Pro“ | `BILLING_ENABLED=true` on the dev deployment and the test user hit the Free limit of 5 bills/month | Unset `BILLING_ENABLED`, or give the E2E user Host Pro (`plan: 'pro'`, `subscriptionStatus: 'active'` on its `users` row) |
| `Executable doesn't exist`                                     | Browsers not installed                                                                             | `pnpm run test:e2e:install`                                                                                               |
