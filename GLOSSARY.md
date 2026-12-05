# Bill splitting

Shared language for how people and money show up on a bill.

Bulgarian mobile web PWA: a **Host** creates a bill from a restaurant receipt, shares a join link, **Guests** add themselves (or pick a name the Host typed) and take **Units** of each item, the Host gives out the rest, and collects **Outstanding** amounts.

## Flows

**Host journey** — sign in → create/open bill → scan the receipt (or add lines by hand) → share the join link (typing names first is optional) → watch Guests add themselves and take Units → give out the leftovers → confirm payments → finalize bill (locks editing). Напътствия follow this order and never ask the Host to assign everything before sharing.

**Guest journey** — open share link → pick own participant seat on join page („Кой си ти?“ under one line of why, „Цвети плати. Отбележи своето.“; one tap, straight to claiming) or, if the name is not there, tap „Няма ме“, type a name and „Влез“ (a **Self-added seat**; with no Guest seats yet the page asks „Как се казваш?“ straight away, and with every listed name on another phone the field opens straight away; tapping a taken name says „Мястото на Дани е заето на друг телефон. Ти си? Върни се там или помоли домакина.“ (the Host frees it from the seat sheet: „Освободи мястото“); after „Влез“ the button says „Влизаме…“ until the claim page opens) → tap lines on the Live receipt to take Units (share explicitly from the line's Units) → optionally add Covered seats from the Slip („Плащам и за...“) → tear the Slip off into the Pay step (e.g. Revolut) → host confirms the payment.

**Host bill phases** — the Host's bill is one Live receipt moving through three phases: **Сглобяване** (restaurant, lines from receipt scan or by hand, tip, optionally who was at the table) → **На масата** (join link, guests claim live, the Host paints the rest with a Brush; until a Guest arrives the dock says „Чакаме гостите. Ще се появят тук, щом се добавят.“ (and on a table nobody typed in advance the feed says „…щом се добавят.“ too) with „Сподели линка“, the one share button then — the link stub drops its own; with adding off it says to add people in Сглобяване instead) → **Разплащане** (Slips, confirm payments, finalize). The `?step=1..4` editor steps remain underneath (steps 1 and 2 are both Сглобяване) because Напътствия count steps.

**Quick bill journey** — „Бърза сметка“ on home opens the camera → the receipt is read while the Host sets „Колко сте?“ → check the lines, mark „За всички“ → pass the phone („Чий ред е?“): each person taps their seat, optionally types a name, takes Units → summary (leftovers „Раздели по равно“, tip, „Закръгли“) → send the amounts to the chat → close. No link, no Guests, no payments.

The host also has a participant seat on the bill but is never **Outstanding**.

## Language

**Host**:
The authenticated bill owner who creates and manages the bill.
_Avoid_: bill creator (except as plain description), owner (except for auth/data ownership)

**Host account**:
The Host's онова за **Акаунт**: one sign-in shared by every онова за project (Clerk app "онова за" on `clerk.onovaza.com`). It holds the Auth name, emails, connected accounts, sessions and account deletion, and is managed only on the hub's `https://onovaza.com/akaunt`. Host sign-in happens on `https://onovaza.com/vhod`; Сметката's `/login` only bounces there. In Сметката the avatar menu has exactly two items: „Акаунт“ (to `/akaunt`) and „Изход“. Сметката renders no Clerk screen and has no in-app **Профил** sheet ([ADR 0005](docs/adr/0005-sign-in-and-akaunt-on-the-hub.md)).
_Avoid_: mixing this with Host Pro or Guest restaurant payments; "Акаунт" for anything that lives in Сметката (the Абонамент page is „Абонамент“); "user settings" as a name for this

**Изтрий данните**:
Removes everything Сметката holds about the Host: bills, groups („Моите групи“), payment settings, usage counters; a live Host Pro subscription stops at once with no refund. Started from the **Данни** sheet in the kebab's host settings with a typed `ИЗТРИЙ`. The Host account and the other онова за projects stay, and the Host stays signed in as a brand new Host. Deleting the whole Акаунт happens only on the hub's `/akaunt` and reaches Сметката through the `user.deleted` webhook; both use the same eraser.
_Avoid_: "изтрий профила", "изтрий акаунта" for this; an export (portability goes through `privacy@onovaza.com`)

**Host profile**:
Retired. Was the in-app `Профил` sheet (Username + Free/Pro usage). Name lives on Host account; Host Pro usage is not shown from that sheet.
_Avoid_: reviving an in-app Профил; treating Host account as Host profile

**Username**:
Retired as a product field. Was an optional in-app `Потребителско име` for the Host's participant seat. The Host appears as Auth name, else **домакин**.
_Avoid_: reintroducing Потребителско име for the Host seat; using this word for Auth name or Clerk's username identifier (which stays off)

**Auth name**:
The Host's name on the Host account, typically from the identity provider, edited on the Профил tab of the hub's `/akaunt`. This is how the Host appears as a Participant on bills they create. If unset, the seat is **домакин**.
_Avoid_: username, Потребителско име, display name as a separate product field

**Participant**:
A named seat on a bill used for item claims, tip share, and payment tracking. Made by the Host (typed names, groups, recent names) or by a Guest on the join page (**Self-added seat**); both kinds mix on one bill. On a draft the Host can rename, merge („Слей с друг човек“) or remove any Guest seat from its detail sheet — tap in Сглобяване, long-press on На масата (a tap there stays the Brush; screen readers hear „Задръж, за да отвориш мястото.“, and once a Guest sits down the Host phone shows „Задръж име, за да го смениш, слееш или махнеш.“ under the seats until the Host first holds one there, naming „освободиш“ too while a phone holds a seat). Renaming to a name already on the bill offers „Слей ги“. A merge moves Units and payments to the kept seat. The phone on the merged-away seat moves to the kept seat when no other phone holds it, and is told „Домакинът те записа като „Мария“.“ with „Не съм Мария“ as the way out; when another phone holds it, the phone lets go and is told „Домакинът те записа като „Мария“, но „Мария“ е на друг телефон. Ти си? Помоли домакина да освободи мястото.“; merged into the Host seat, it is told „Домакинът те записа при себе си. Избери името си или добави ново.“ (`bills.seatMerges`, as news, not an error — on the claim page or when it opens the join link again; news that sends the phone to the join page stays above the names until it picks a seat, as does the freed-seat news below; a phone only ever hears of merges of the seats it remembers). A cover of the merged-away seat moves to the kept seat unless a phone already has it — never onto the Host seat — and the covering phone remembers the kept seat for its next visit. While a phone holds or covers a seat, its sheet offers „Освободи мястото“ (`guestSessions.freeSeat`; the seat sheet of a seat on another phone says „Дани е на един телефон. Освободи, ако ще влиза от друг.“; the Host then hears „Мястото на Дани е свободно.“): that phone lets go (Units and payments stay), says „Домакинът освободи мястото ти за друг телефон. Избери името си отново.“ above the names (just „Домакинът освободи мястото ти за друг телефон.“ once the other phone holds that seat, which then shows as taken), and may not take it back on its own for 10 minutes (`bills.freedSessions`, never sent to phones or the Host's browser); the phone that made a Self-added seat loses its rights to it, as after a Host rename. A merge is a fresh Host decision: what was freed from either seat no longer holds any phone back, and a phone already on a seat as its own is never held back from it. A phone that only covered the seat keeps its own and may not cover or take that seat again for those 10 minutes: ticking it is refused („Домакинът освободи това място за друг телефон.“) and a tab coming back with it stored drops it silently (`freedSessions` entries name the seat; `covered` marks these). A seat with a payment never merges into the Host seat (payments to the Host do not count as collected). A Guest the Host renamed is told once.
_Avoid_: guest (guest means a participant who joined without host auth), member

**Guest**:
A participant who is not the host; the people from whom money may still be collected. A Guest either picks a seat the Host made or adds one themselves from the join link.
_Avoid_: using “guest” for the host’s participant seat

**Self-added seat**:
A Guest seat made by the Guest on the join page („Няма ме“ → name → „Влез“) rather than by the Host. Stored as `participants.addedByGuest`, with `creatorTokenHash` (SHA-256 of the making phone's session token, never sent to phones); the Host sees a link mark on it in the rail („влезе от линка“) when the table mixes both kinds; away, its rail line says „излезе“ where a Host-made one says „линкът още не е отворен“. Allowed on draft bills unless the Host turns off „Гостите могат да се добавят сами“ in the ⋮ menu (a switch, on or off at a glance) (`bills.guestsMayAdd === false`); a name half-typed when that happens, or when another Guest's seat appears, stays in the field. A name already on the bill is not added twice: a free seat with that name asks „Ти ли си Иван?“, the Host's name, or one the Guest said „Не“ to, asks for a letter („Иван вече е на масата. Добави буква: „Иван К.““) with the name kept in the field („Иван “, caret after it), and one on another phone says, in one message, „Мястото на Иван е заето на друг телефон. Ти си? Върни се там или помоли домакина. Друг човек? Добави буква: „Иван К.““ (tapping the taken name says the same, without the letter); if the Host frees that seat meanwhile, or adding is off and the typed name is a free seat, „Влез“ asks „Ти ли си Иван?“ like any free seat (never while typing: the field and the keyboard stay); „Влез“ waits until the name differs, and these hints — like „Домакинът спря добавянето…“ — read as help, not errors. „Ти ли си Иван?“ is never asked again for a name answered „Не“ (logic: `shared/self-add-name.ts`). An offered seat another phone takes meanwhile says so („Мястото на Иван току-що беше заето на друг телефон…“); one the Host removes says the name is free again. Names are saved without invisible format marks (direction overrides such as U+202E, zero-width spaces), compared after NFKC, so full-width lookalikes („Ｉｖａｎ“) count as the same name, and saved with a capital at the start of each word, the rest as typed — a word starts after a space, a hyphen or dash, a full stop, „(“ or „„“ („дани к“ → „Дани К“, „и.к.“ → „И.К.“, „мария–луиза“ → „Мария–Луиза“), on „Влез“ and „Поправи името“ alike. Only the phone that made it — not whoever holds it later — may fix its name („Поправи името“) or drop it with „Не съм Иван“, and only while it has no Units, payments or Pay request; a Host rename of the seat or a merge into it ends those rights (the server says whether „Поправи името“ shows: `mayRenameSelf`). Dropping it (only while adding is on and no other phone holds the seat; otherwise „Не съм Иван“ just lets go, without asking) asks first: „Не си Иван?“, „Мястото ще бъде махнато и ще избереш отново.“, „Да, махни го“ / „Остави“. There is no undo. When „Не съм Иван“ would start a line of its own (a long name), the claim page says „Това не съм аз“. A retry after a lost answer (even after a reload, even once the session lapsed) reuses the same session token and gets the same seat, rights kept, unless another phone holds it by then (a live session, checked on retry and on „Не съм Иван“ alike). It stays when the Guest session lapses. Limits, counting only seats made: 30 still on the bill; 6 new per phone (device id, or session token) per 10 minutes; 25 new per bill per 5 minutes, which fresh tokens cannot dodge; a retry of one token, 30 a minute. Its names stay out of the Host's recent names (strangers' spellings and jokes). Server: `guestSessions.joinAsNew`, `renameSelf`, `release`, `freeSeat`; Host tools `participants.rename`, `participants.merge`, `bills.setGuestsMayAdd`.
_Avoid_: guest-made participant, walk-in, anonymous seat

**Share**:
A participant’s calculated food + tip amount on the bill (what they consumed / were allocated).
_Avoid_: owed (when talking about the host’s collection status — the host has a share but is not outstanding)

**Unit**:
One countable piece of a line item (`quantity` stacks units). Each unit can be claimed independently with its own participant set and even split.
_Avoid_: treating quantity > 1 as a single indivisible claim pool

**Unit membership**:
Which Participants are assigned to which Unit on an item line. Stored as rows linking `(itemId, unitIndex, participantId)`. Claim-page mutations are `takeUnit` / `releaseUnit` (whole Units) and `shareUnit` (explicit split); `joinUnit` / `leaveUnit` edit one specific Unit; bulk “everyone on every Unit” is `assignEven`.
_Avoid_: separate host vs guest assignment models; `toggle` (removed)

**Take a Unit**:
Put a seat alone on the first free Unit of a Claim group (`takeUnit`; the server picks the Unit, so two phones pressing „+“ at once never land on the same Unit). The default claim action — „Мое“ / „+“. Releasing (`releaseUnit`, „−“) only removes a Unit the seat holds alone.
_Avoid_: tapping an item to join whoever already has it; client-picked unit indexes for the default action

**Shared Unit**:
A Unit with two or more members. Created only on purpose: „Сподели“ (`shareUnit`, pick who you shared with — counts for them right away) or „Споделихме я“ (`joinUnit` on a Unit someone else has, after a confirm showing the new price). Anyone on a Shared Unit may change who else is on it; a member can always remove themselves.
_Avoid_: implicit splits from repeated taps

**Claim group**:
Item lines with the same normalized name and unit price, shown as one row on the claim page with Units spanning every line (e.g. „Бира“ printed ten times on the receipt). View-only — stored items stay as entered. Module: `shared/claim-groups.ts`.
_Avoid_: merging or rewriting stored items; fuzzy name matching

**Covered seat**:
A Participant seat a Guest's phone handles in addition to its own — they take Units for it and pay for it (e.g. „плащам и за половинката си“). Added from the Slip on the claim page („Плащам и за...“) — the join page only picks the Guest's own seat and goes straight to claiming; locked to that phone like the Guest's own seat (others see „Заето · с Иван“). Stored on `guestSessions.coveredParticipantIds`; rules in `shared/guest-seat-selection.ts`.
_Avoid_: member, companion; confusing with paying for someone who claims from their own phone (that is a Pay request picking another Guest on the Pay step)

**Guest session**:
A Guest phone's hold on its own seat and its Covered seats, kept alive while the phone checks in; a phone that stops checking in can no longer act once the session lapses, and a sweep frees its seats within a minute or so. Rotating the share link, finalizing or deleting the bill ends every Guest session, so a phone with a live one acts without the link. Module: `convex/lib/guestSession.ts`.
_Avoid_: Guest flow session (the phone's journey through join, claim and pay); login, account

**Pay step**:
The guest's torn-off Slip (`/bills/$billId/pay`): the amount first, „Какво плащаш“ (Share lines per seat), „За кого плащаш“ (own seat and Covered seats always; other Guests optional), then Revolut / IBAN. Opening Revolut or copying the IBAN records the transfer; the slip shows „Чака“ until the Host confirms and „Платено“ after. Warns when Units are still unclaimed on the bill.
_Avoid_: the old pull-up claim drawer

**Pay request**:
One Guest phone's request to pay its own Share plus its Covered seats and any other Guests it picked. A **Reservation** holds the other Guests' seats before anything is sent (it lapses when the phone leaves); once Revolut opens or the IBAN is copied it is **Sent** („Чака“) and priced from the bill as it stands, until the Host confirms it (payments recorded) or rejects it. A phone has at most one pending Pay request; a Guest whose Share someone else's request covers cannot pay it again. Module: `convex/lib/payRequest.ts`.
_Avoid_: combined payment (also covers paying alone), transfer (the money itself), billing (Host Pro)

**Receipt photo**:
A photo of a paper receipt attached to a bill (product UI „бележка“). One bill holds up to 10, e.g. three shops for one party. Each is read (scanned) on its own as soon as it is uploaded, one after another, and its lines are added to the same bill; a line remembers the receipt it came from, so scanning that receipt again swaps only its lines. A photo that cannot be read offers „Снимай пак“ (a new photo takes its place) and „Махни снимката“; a passing error offers „Опитай пак“. Removing a photo keeps its lines. A read receipt whose own lines miss its printed total shows a warning and „Добави ред за 7,50 €“, but not while a line typed by hand belongs to no receipt (it may be the missing one), the same rule as the totals check. Table: `billReceipts`.
_Avoid_: Live receipt (the shared bill view, not a photo); one receipt per bill

**Trusted scan**:
A finished read the phone adds to the bill without asking: at least one line, every line read with certainty and addable as it stands, and the lines add up to the printed total to the cent. It goes straight in; the status under the photos says „11 реда добавени.“ with one „Махни редовете“ right under it (with several photos „2 реда от бележка 2 добавени.“ and „Махни редовете на бележка 2“, or „11 реда от 2 бележки добавени.“ once several photos went in one after another; no toasts in this flow); any other read opens the review („Провери редовете“), which names the problems at the top and opens the list at its top („Сравни“ scrolls to the line). Only adding is trusted: a read that replaces lines, or looks like a receipt already on the bill (both of at least 3 lines, the same printed total, and at least 80 % of the lines cost the same, names aside: „Тази бележка вече е добавена?“ and „Същата сума и редове като бележка 1.“, with „Махни снимката“ first), a read started on another phone, and a read of a photo already read when it was asked for (one from before lines remembered their receipt, whose lines may be on the bill), are always checked. „Махни редовете“ (until the Host's own next action: a new photo, a read they start or a removal, not a read the queue starts by itself; a photo's lines leave it once the Host adds or edits a line of that receipt) takes off the lines of every photo in it, also the lines the Host took in from a review in the same batch (intended: the batch is what reading these photos put on the bill), only the lines no Guest has taken and no one has changed since, never a line added by hand, and says under the photos while it works and then how many stayed (no toast); if it fails, it is offered again for what stayed. A closed read waiting for its check, also a read again of a photo already read, is reopened with „Провери редовете“, and every reopen checks again whether it repeats a receipt already in. At most one read waits for its check per bill: while one does, no other photo is read (the queue, a photo's viewer and „Снимай пак“ hold, and `startScan` refuses with „Първо провери редовете на бележка 1.“); the status and the other photos' viewers say the same with „Провери редовете“, and new photos still go up and wait their turn. „Не добавяй“ on a read waiting for its check leaves the photo on the bill but out of „Още N бележки не са прочетени.“ and the queue, until the Host reads it again. Rule: `shared/receipt-scan-trust.ts`; what the status under the photos says and does: `shared/receipt-scan-status.ts`. The restaurant name fills in from a read only while the bill has none and the Host has typed none.
_Avoid_: „Разпознай редовете“, „Импортирай“ (old manual steps)

**Live receipt**:
The bill as one shared paper that Host and Guests see with different permissions: one line per Claim group, one slot per Unit (dashed when free, seat avatars when taken), totals at the foot. Guests tap a line to take a Unit; the Host paints. Other phones' claims appear live, and a ticker derived on the client (`src/lib/bill-activity.ts`) says who took what. Every phone — the Host's claim and settle screens, a Guest's claim page and Pay step — reads the same model of lines, totals, seats and Slips; only the seat money differs, because a Guest phone gets it from the server as it may see it. Module: `shared/live-receipt.ts`. Design: `docs/design/live-receipt.md`.
_Avoid_: claim list, editor steps (as product language); computing Shares, free Units or a Slip's status in a view; „Остават“ meaning “items I have not claimed”

**Brush**:
On На масата the Host picks a seat in the seats rail as the brush; each tap on a line then takes one free Unit for that seat (`takeUnit`). Without a brush a tap opens the line's Units („Кой какво от този ред“) for per-Unit edits.
_Avoid_: assign mode

**Slip**:
One person's tear-off part of the Live receipt: their running Share, and on the Host side a stamp — „Чака“ (a Sent Pay request pays for the seat) or „Платено“. One rule decides a seat's state on every phone; a Guest phone only sees its own Sent transfer. The Guest's own Slip is pinned to the bottom of the claim page and tears off into the Pay step.
_Avoid_: card, row (for a person's payment state)

**Unit index**:
Zero-based position of a unit on an item line (`0 … quantity−1`). Item membership rows reference `(itemId, participantId, unitIndex)`.
_Avoid_: one-based indexing in storage; overloading “unit” to mean the whole line

**Unit share allocation**:
How a single unit's price (in cents) is split among the participants assigned to that unit. Assignees are ordered by participant `sortOrder`; cent remainders go to earlier seats in that order. Claim previews and final totals must use the same rule.
_Avoid_: lexicographic sort on participant IDs; splitting the whole line total when the model is per-unit

**Outstanding**:
Money still to collect from guests toward their shares. The host never has outstanding.
_Avoid_: unpaid balance for the host

**Bill status**:
Whether a bill is still being prepared (**draft**, product UI **Чернова** / chip **Чернови**) or locked after the host finishes it (**final**, product chip **Приключени**).
_Avoid_: completed, closed, settled (settled is about collection, not bill status)

**Prepared bill**:
A first-onboarding milestone: the bill has a restaurant name, at least one validly priced item, and every item Unit is assigned. Guests are not required — they can add themselves after the link is shared. A prepared bill may still have **draft** Bill status. Predicates live in `shared/bill-readiness.ts` (`isPreparedBill`, `isAllocationReady`, step views).
_Avoid_: duplicating readiness checks in routes or components; completed bill, final bill

**Bill readiness**:
Layered views over one predicate set — Prepared bill milestone, editor step completion, allocation guidance, finalize validation. Module: `shared/bill-readiness.ts`.
_Avoid_: copy-pasted conditionals for restaurant / guests / priced items / unit coverage

**Напътствия**:
The contextual guidance a first-time Host receives while making their first bill (product UI `Спри напътствията`, `Помощ и напътствия`). Order: scan → share the link → watch claims → give out the leftovers → confirm payments (`shared/host-onboarding.ts`). Plural for the mode as a whole; singular (`напътствието`) for a single instruction. Orchestration module: `shared/guidance-controller.ts` (`computeGuidanceState`); DOM scroll/pop stays in `useGuidanceFocus`.
_Avoid_: съвети, помощник, тур, обучение (it is neither a standalone wizard nor a tour); duplicating `deriveHostOnboardingGuidance` at call sites

**Guidance controller**:
Pure module for Напътствия state — curriculum, active step, step-bar signal, focus plan, next-button pop plan. React executes scroll/pop at the DOM seam.
_Avoid_: planning guidance in route or provider ad hoc

**Participant Share view**:
Presentation model for one participant's Share — totals, breakdown lines with display strings, payment status label. Built from bill snapshot + participant id via `buildParticipantShareView` in `shared/participant-share-view.ts`.
_Avoid_: assembling snapshot + breakdown + labels separately in each UI consumer; duplicating `statusLabels` maps

**Bill-editing controller**:
Orchestration for the host bill editor — step clamp/redirect, metadata draft state, derived snapshot/totals/completion, OCR→guidance handoff, guidance input. Pure module: `shared/bill-editing-controller.ts`; React seam: `useBillEditorController`.
_Avoid_: wiring OCR, guidance, and step completion ad hoc in the route file

**Guest flow session**:
A Guest phone's journey on one bill — resume its seat when the join link opens again, pick a seat or add a Self-added seat (a retry with the same name reuses the same session token, so a double tap makes one seat), recover when the claim or pay page loses its Guest session, switch to another seat. It decides where the Guest goes next and what they are told; a lost seat and a passing failure (rate limit, dropped connection) are told apart so the phone only forgets a seat that is really gone. Module: `src/lib/guest-flow-session/`, with the phone's storage and the server calls as adapters; React seams: `useGuestJoinFlow`, `useGuestBillSession` (shared by the claim and pay pages).
_Avoid_: duplicating redirect/resume logic in routes; conflating with the Guest session it keeps alive

**Quick bill**:
A throwaway split on the Host's phone (product UI **Бърза сметка**). Seats start as „Човек 1…N“; one phone takes Units for every seat in turn, on the same Live receipt lines a bill shows (`quickBillReceipt`); totals are information only. It lives in the phone's storage until the Host closes it or it sits untouched for 12 hours. The receipt scan is the only server call (`quickScans`, photo deleted once read): it counts against the monthly OCR quota but never as a bill. Rules: `shared/quick-bill.ts`.
_Avoid_: draft (a draft is a real bill's **Bill status**), Guests or Participants for its seats, Outstanding, Slips or Pay requests for its totals

**Host Pro**:
The paid SaaS tier that lifts Free-tier limits (bills per month, OCR scans, friend groups). The Host pays the product, not the restaurant: €2.99/month or €29/year through Stripe Managed Payments (Link is the seller).
_Avoid_: mixing this with Outstanding / Guest restaurant payments; calling Guest Revolut “billing”

**Free tier**:
The default Host SaaS level with monthly bill and OCR limits. Existing bills stay editable at quota; only new creates/scans are blocked.
_Avoid_: treating quota as a hard lock on the current bill

**Billing switch**:
Convex env `BILLING_ENABLED`. Off (the default): every Host gets Pro limits for free and no paywall or „Абонамент“ page exists. On: Free-tier limits apply and Hosts can buy Host Pro.
_Avoid_: hiding billing UI with a client-only flag; the server decides both quotas and visibility

## Related docs

- `docs/agents/guidelines.md` — architecture, testing, and implementation conventions for agents
- `.cursor/rules/context-core.mdc` — always-on summary of core terms above (for Cursor agents)
- `README.md` — local development and scripts
- `docs/DEPLOY.md` — production deploy, env vars, security
- `docs/adr/0002-clerk-auth-billing.md` — Clerk for Host sign-in (sign-in UI and profile superseded by 0005)
- `docs/adr/0003-stripe-billing-beside-clerk.md` — Stripe Billing for Host Pro
- `docs/adr/0004-stripe-managed-payments.md` — Stripe Managed Payments and the billing switch
- `docs/adr/0005-sign-in-and-akaunt-on-the-hub.md` — Host sign-in and the Акаунт live on onovaza.com
