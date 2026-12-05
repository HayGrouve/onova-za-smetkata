# Bill splitting

Shared language for how people and money show up on a bill.

Bulgarian mobile web PWA: a **Host** creates a bill from a restaurant receipt, adds **Participants**, assigns **Units** of each item, and collects **Outstanding** amounts from **Guests** who join via share link.

## Flows

**Host journey** — sign in → create/open bill → add participants and items (manual or receipt OCR) → assign units → share join link → track guest payments → finalize bill (locks editing).

**Guest journey** — open share link → pick own participant seat on join page („Кой си ти?“, one tap, straight to claiming) → tap lines on the Live receipt to take Units (share explicitly from the line's Units) → optionally add Covered seats from the Slip („Плащам и за...“) → tear the Slip off into the Pay step (e.g. Revolut) → host confirms the payment.

**Host bill phases** — the Host's bill is one Live receipt moving through three phases: **Сглобяване** (restaurant, lines from receipt scan or by hand, tip, who was at the table) → **На масата** (join link, guests claim live, the Host paints the rest with a Brush) → **Разплащане** (Slips, confirm payments, finalize). The `?step=1..4` editor steps remain underneath (steps 1 and 2 are both Сглобяване) because Напътствия count steps.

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
A named seat on a bill used for item claims, tip share, and payment tracking. Every Host bill keeps its Host seat: it cannot be removed, so a tip with no priced food and free Units nobody else can take always have someone to go to.
_Avoid_: guest (guest means a participant who joined without host auth), member

**Guest**:
A participant who is not the host; the people from whom money may still be collected.
_Avoid_: using “guest” for the host’s participant seat

**Share**:
A participant’s calculated food + tip amount on the bill (what they consumed / were allocated). The tip part is their **Tip share**.
_Avoid_: owed (when talking about the host’s collection status — the host has a share but is not outstanding)

**Unit**:
One countable piece of a line item (`quantity` stacks units). Each unit can be claimed independently with its own participant set and even split. A Unit nobody has taken is free; product copy calls it „ничия“ („1 ничия бройка“, „3 ничии бройки“), with singular forms for one („Ничията бройка остава за теб?“ / „Вземи я“).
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
The guest's torn-off Slip (`/bills/$billId/pay`): its header names the seats it pays for, this phone's own and those that still owe or hold its money, so it reads „за теб“ once nothing is left on the others; the amount first, „Какво плащаш“ (Share lines per seat), „За кого плащаш“ (own seat and Covered seats always; other Guests optional), then Revolut / IBAN. Opening Revolut or copying the IBAN records the transfer; the slip shows „Чака“ until the Host confirms and „Платено“ after. Warns when Units are still unclaimed on the bill.
_Avoid_: the old pull-up claim drawer

**Pay request**:
One Guest phone's request to pay its own Share plus its Covered seats and any other Guests it picked. A **Reservation** holds the other Guests' seats before anything is sent (it lapses when the phone leaves); once Revolut opens or the IBAN is copied it is **Sent** („Чака“) and priced from the bill as it stands, until the Host confirms it (the sent amounts are recorded, even if a Share shrank — see **Overpaid**) or rejects it. A **rejected** Pay request („Не виждам превода“) records nothing; the phone that sent it shows „<Host> не вижда превода ти от 3,30 €. Провери банката си. Минал е? Покажи го на <Host>. Не е? Плати пак.“ on its claim and pay pages (`combinedPayments.getRejectedForGuest`). Only that phone sees it: a Sent request keeps a hash of the sending session token (`senderTokenHash`), and the notice shows only to a session with the same token — never to another phone that takes the seat, and not at all once the phone's session is gone. It goes away when that phone sends a new transfer, when it is closed, or once every seat the request paid for owes nothing or got a payment after the rejection (cash, a cover); settled is permanent (the reject itself and every later bill write stamp it cleared), so the notice never comes back when a seat owes again later. A Sent request carries to the seat's new claim only on the same session token (Revolut return), never to another phone. The Host's confirm says „На телефона си <name> ще види, че преводът не е дошъл. Пак ще дължи 3,30 €.“ („Отхвърли превода“ / „Назад“). A phone has at most one pending Pay request; a Guest whose Share someone else's request covers cannot pay it again. Module: `convex/lib/payRequest.ts`.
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
One person's tear-off part of the Live receipt: their running Share, and on the Host side a stamp — „Чака“ (a Sent Pay request pays for the seat) or „Платено“ (with „платени X €“, net of refunds, and „дял Y €“ beside it while money goes back; each label stays with its figure), or „не дължи“ for a Guest seat whose Share is 0 that only got money (never on the Host's own seat). A Covered seat whose money all came from one other person reads „платено от Боби 3,30 €“. When the person is **Overpaid** anywhere on the bill their own Slip has one line with one „Върнах ги“ for the sum, and after a **Refund** „Върнати X € на <name>.“ with „Отмени връщането на 3,30 €“ (the amount of the newest refund, which is all it takes back); a seat someone else's money sits on only notes it in grey, with no amount and no buttons. „даде общо 5,50 €“ sits on a line of its own when the person also paid for others, net of what was given back to them, so it goes once a refund takes back what they paid for others, and it stays hidden while the red overpay line explains the gap; „дял“ shows only while money is still to give back. A waiting transfer is confirmed only from the banner in the dock („Боби отбеляза превод 2,20 €“ with „Потвърди“ / „Не виждам превода“; never „плати“, the money has not arrived), never from the Slip: one „Потвърди“ per transfer. Undoing a payment lives in the seat sheet („Отмени последно плащане“), not on the Slip. One rule decides a seat's state on every phone; a Guest phone only sees its own Sent transfer. The Guest's own Slip is pinned to the bottom of the claim page and tears off into the Pay step.
_Avoid_: card, row (for a person's payment state)

**Unit index**:
Zero-based position of a unit on an item line (`0 … quantity−1`). Item membership rows reference `(itemId, participantId, unitIndex)`.
_Avoid_: one-based indexing in storage; overloading “unit” to mean the whole line

**Unit share allocation**:
How a single unit's price (in cents) is split among the participants assigned to that unit. Assignees are ordered by participant `sortOrder`; cent remainders go to earlier seats in that order. Claim previews and final totals must use the same rule.
_Avoid_: lexicographic sort on participant IDs; splitting the whole line total when the model is per-unit

**Tip share**:
A seat's part of the bill's tip (product UI „според консумацията“). A Guest seat's tip is round(its food × tip ÷ bill food), where bill food is every line, claimed or not, so it depends only on that seat's food and the bill: it never moves when someone else joins, claims or pays, equal food means equal tip, and a seat with no food owes none. Unclaimed food carries its own rounded tip the same way (it is part of Outstanding and of the amount „Раздели поравно“ shares out). The Host seat takes what is left, so a fully claimed bill adds up to the tip exactly. That leftover may go below 0, down to minus the Host seat's food; the Host seat's Share never goes below 0. So the Shares add up to the bill exactly whenever the Host seat's food covers the Guests' rounding; only when the Host ate less than that can the Guests' rounded tips come to more than the tip, by at most half a cent per Guest (two Guests at 1,00 € with a 0,01 € tip pay 1,01 € each: one cent over). A Host tip below 0 shows on the Host's Share lines as „Закръгляне на бакшиша“, so the lines add up. The Quick bill has no Host seat: each seat gets its floor and the spare cents go to the largest remainders, so its seats add up to the tip exactly (two equal eaters can differ by a cent there). A tip on a bill with no priced food is still in the total and goes to the Host seat; until the bill has a priced line the tip field shows only „Бакшишът идва след първия ред с цена.“ The amount field ends in „€“. The tip is stored as cents: editing lines never changes it, and a percent chip lights (outlined, with a ✓) only after the Host tapped it in this edit (while the tip still equals it); it applies the percent only when tapped. A tip of 0 lights 0 % until something is tapped. When lines move a tapped percent away, one line under the field says so: „Бакшишът е 2,10 €, вече е 7%. Натисни 10% за 3,00 €.“ One function for every bill, pay request, home summary and the Quick bill: `tipBySeat` in `shared/bill-calculations.ts`.
_Avoid_: tip split equally per head; „1/N“ labels for the tip

**Outstanding**:
Money still to collect toward the bill: the Guests' balances plus the free Units with the tip they carry (`freeWithTipCents` in `shared/live-receipt.ts`), so the Разплащане footer never reads „Остават 0,00 €“ while the bill cannot close. The host never has outstanding. The footer switches to „Да върнеш …“ only when Outstanding is 0 and money is still to give back.
_Avoid_: unpaid balance for the host

**Overpaid**:
A seat paid more than its Share (product UI „Ани даде 8,80 € повече.“), e.g. a Sent transfer the Host confirmed after the Share shrank — confirm always records what the Guest sent, so a transfer never gets stuck. An Overpaid seat counts as paid. The overpay is the money above the Share by sender, newest payment first, minus refunds (`payments.paidByParticipantId` marks money a Guest's Pay request sent for another seat): if X paid 5 € in cash, then Б covered X for 15 € and X's Units moved away, Б gets 15 € back and X gets 5 €. It is summed per person across the whole bill and shown on that person's own Slip with the one **„Върнах ги“**: „Ани даде 8,80 € повече.“ for their own seat, „Боби даде 3,30 € повече за Мария.“ for seats they paid for („за себе си и Мария“ when both); afterwards „Върнати 3,30 € на Боби за Мария.“ with „Отмени връщането“. Мария's Slip only notes her part in grey, without the amount („Боби даде повече за Мария. Връщаш ги на Боби.“, then „Върнати на Боби.“ with no undo of its own), so the same money never shows twice. The „Чака“ stamp means only a Sent transfer; „Върнах ги“ shows even while the person has one. Money to give back never blocks closing: once nothing is left to collect (Outstanding includes free Units) the Разплащане footer reads „Да върнеш 12,10 €“ with „8,80 € на Ани, 3,30 € на Боби“ under it (never next to „Остават“), and Приключи (footer or header) asks once, „Има пари за връщане“: „Да върнеш: 8,80 € на Ани, 3,30 € на Боби.“ with **„Покажи“** (scrolls to the first „Върнах ги“ and outlines it for a moment) or **„Приключи все пак“** (the Guest left it with the Host, or keeps the change: nothing is recorded, the bill closes). Free Units, someone who owes and a waiting transfer still block, from the footer and the header alike (a waiting transfer is named before any give-back ask, with „Потвърди превода долу.“ / „Потвърди преводите долу.“): Приключи stays faded but tappable, and a tap opens „Още не можеш да приключиш“ with one reason per line, free Units first and counted as the receipt counts them („4 бройки са ничии. Раздели ги в „На масата“.“ / „1 бройка е ничия. Дай я на някого в „На масата“.“), e.g. „Мария дължи 3,30 €.“; its one button reads „Покажи“ while free Units exist (to На масата, outlining „Раздели поравно“ for a moment), else „Разбрах“. **Rounding:** a person whose overpay adds up to less than 0,10 € across the whole bill (`ROUNDING_OVERPAY_CENTS` in `shared/overpay.ts`, applied in `overpayBySeat`) is rounding: not money to give back, no buttons, and no phone asks for it; the seat just reads paid. The sum counts before the limit, so a sender 5 cents over on each of ten seats (0,50 €) gets it back. **One rule per sender, both ways** (`settleBySender` in `shared/overpay.ts`, used by `calculateBillTotals`, `overpayBySeat`, the home summaries and the server's `refund`): each seat's overpay goes to its senders newest payment first, its shortfall to the newest sender whose money is on it (a seat that paid nothing simply owes). Per sender, net = overpay − shortfall across every seat they paid on. Within 0,10 € either way it is rounding: nothing to give back, and the shortfall counts as paid (the Host absorbs it; e.g. each seat 0,01 € short after a 0,12 € refund and a removed line). Above it, the net is the overpay to give back and the shortfall is paid out of it (Боби 0,47 € over on his seat and 0,09 € short on Мария's: „Върнах ги“ asks for 0,38 €). Below it there is no netting: nothing is forgiven, every short seat owes its whole shortfall and the whole overpay stays open to give back, so paying the amount a seat shows never raises what it or anyone else is owed (Боби sent 30 € for himself and Мария; then his Share fell to 14 € and hers rose to 18 €: Мария shows 8,00 € and Боби gets 6,00 € back; after Мария pays 2,00 € she shows 6,00 € and Боби still gets 6,00 €). A phone 0,09 € short on each of twelve seats owes 1,08 €, not nothing. An overpay under 0,10 € is rounding on its own, whatever the shortfall. A shortfall belongs to the newest money still on the seat after refunds, so a refunded sender never owns it. A Guest phone sees only the overpay that goes back to it, merged per sender into one line („Даде 3,33 € повече за теб и Мария.“, never a separate few-cent ask), and what its own seats paid (never another seat's payments), on its Slip and Pay step, worded by who sent it: „Даде 8,80 € повече. Кажи на <Host> да ти ги върне.“ and „Даде 3,30 € повече за Мария. …“ for this phone's own money, „Мария даде 2,00 € повече. Кажи на <Host> да ги върне на Мария.“ for a Covered seat's own cash. Cash the Host records by hand stays capped at what the seat owes. A seat with money still counted — its own payments net of refunds, or money it sent for other seats net of what came back — cannot be removed until that payment is undone or the money returned. Once it all cancels out, the seat's rows go with it. Modules: `shared/overpay.ts`, `buildSeatLedger` in `shared/live-receipt.ts`.
_Avoid_: negative balance or Outstanding for this

**Refund** („Върнах ги“):
The Host gave one person all their overpay back, across every seat it sits on, with one tap on their own Slip. Recorded on each of those seats as a payment with a negative `amountCents` and `refundToParticipantId` naming who got the money, all with one `paidAt`, so every sum of payments — balances, finalize, home summaries, the cash cap, „Раздели поравно“'s „already paid“ — nets it out. The Host's tap sends the amount it showed, and the server refuses with „Сумата се промени. Погледни пак.“ if the open amount moved meanwhile (someone joined a Unit), or „Няма надплатени пари за връщане.“ if it is only rounding. Afterwards the Host's Slip shows „Върнати X € на <name>.“, that person's phone „<Host> ти върна X €.“, and its Pay step shows the Share as the big number with „Ти прати 12,10 €, <Host> ти върна 8,80 €. Сметката ти е чиста.“ beneath („Ти прати“ counts only what this phone sent: its own seat's payments and the ones its Pay requests made for others, never a Covered seat's own cash); once the phone has sent money the big number is what it gave net of refunds, labelled „Ти даде“ (e.g. 4,40 €), and „Платено за теб и Мария“ only when more than one of its seats owes something and that net is exactly their Shares (a seat whose money all went back is not paid for); before anything is sent it is the Share, labelled „Твоят дял“ (`settledBigNumber` in `src/lib/guest-money-back.ts`). The „Платено“ stamp never covers the number or its label: the label sits under the number and the stamp beside them in the same row, wrapping under when there is no room. „Отмени връщането“ on the person's Slip (`payments.undoRefund`, via `newestRefund`) takes only the newest „Върнах ги“ to them back on every seat at once, and names its amount; the seat sheet's „Отмени последно плащане“ does the same when a refund is that seat's newest row. Mutations: `payments.refund`, `payments.undoRefund`.
_Avoid_: a refund for money that was never overpaid; „Върни ги“ for the button (it is „Върнах ги“: the Host already did it)

**Even split**:
„Раздели поравно“ on На масата: the free Units go to every seat that has not paid anything towards its own Share (payments net of refunds, counted only up to the Share, so money sitting on a seat as someone else's overpay does not keep it out, before or after the refund) and has no Sent transfer, so the split never adds debt to someone who already paid. The Host seat is always in (the Host never pays the Host), so when every Guest paid (or sent a transfer) the free Units stay with the Host: „Ничиите бройки остават за теб?“ („Вземи ги“), or for one „Ничията бройка остава за теб?“ „Всички гости платиха. Салата, 2,00 € (2,18 € с бакшиша).“ („Вземи я“; one Unit is named by its line, not counted, and „за теб?“ is held together with no-break spaces); a Sent transfer is not called paid: „Всички гости платиха или пратиха превод.“ / „Всички гости пратиха превод.“ The confirm speaks to the Host („теб“) in two or three short left-aligned lines: in bold what each gets, tip included („По около 7,15 € на човек“, or „3,30 € за Вики“ when one seat gets it all), then among whom („3 ничии бройки между теб и Вики.“) and who is out („Ани, Боби и Мария вече платиха.“, „… прати превод“), and „Боби вече даде 3,30 € за Мария. Мария доплаща около 4,40 €.“ (or „Мария не доплаща нищо.“) when someone's overpay already sits on a seat in the split. The server refuses if its own set differs. Only free Units are ever split; there is no „split every line again“. An older client that does not send the set is told to reload. Module: `shared/even-split.ts`, mutation `assignments.assignAll`.
_Avoid_: splitting among everyone at the table regardless of payments

**Bill status**:
Whether a bill is still being prepared (**draft**, product UI **Чернова** / chip **Чернови**) or locked after the host finishes it (**final**, product chip **Приключени**).
_Avoid_: completed, closed, settled (settled is about collection, not bill status)

**Prepared bill**:
A first-onboarding milestone: the bill has a restaurant name, at least one Guest, at least one validly priced item, and every item Unit is assigned. A prepared bill may still have **draft** Bill status. Predicates live in `shared/bill-readiness.ts` (`isPreparedBill`, `isAllocationReady`, step views).
_Avoid_: duplicating readiness checks in routes or components; completed bill, final bill

**Bill readiness**:
Layered views over one predicate set — Prepared bill milestone, editor step completion, allocation guidance, finalize validation. Module: `shared/bill-readiness.ts`.
_Avoid_: copy-pasted conditionals for restaurant / guests / priced items / unit coverage

**Напътствия**:
The contextual guidance a first-time Host receives while making their first bill (product UI `Спри напътствията`, `Помощ и напътствия`). Plural for the mode as a whole; singular (`напътствието`) for a single instruction. Orchestration module: `shared/guidance-controller.ts` (`computeGuidanceState`); DOM scroll/pop stays in `useGuidanceFocus`.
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
A Guest phone's journey on one bill — resume its seat when the join link opens again, pick a seat, recover when the claim or pay page loses its Guest session, switch to another seat. It decides where the Guest goes next and what they are told; a lost seat and a passing failure (rate limit, dropped connection) are told apart so the phone only forgets a seat that is really gone. Module: `src/lib/guest-flow-session/`, with the phone's storage and the server calls as adapters; React seams: `useGuestJoinFlow`, `useGuestBillSession` (shared by the claim and pay pages).
_Avoid_: duplicating redirect/resume logic in routes; conflating with the Guest session it keeps alive

**Quick bill**:
A throwaway split on the Host's phone (product UI **Бърза сметка**). Seats start as „Човек 1…N“; one phone takes Units for every seat in turn, on the same Live receipt lines a bill shows (`quickBillReceipt`); totals are information only. The share text names up to three free lines and counts the rest, with their sum („Ничии: Хляб, Бира, Салата и още 2, общо 12,00 €.“). It lives in the phone's storage until the Host closes it or it sits untouched for 12 hours. The receipt scan is the only server call (`quickScans`, photo deleted once read): it counts against the monthly OCR quota but never as a bill. Rules: `shared/quick-bill.ts`.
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
