# Split

Private web app for splitting UPI bills in rupees, for up to 100 invited people. React 19 + TypeScript + Vite, one Vercel function (Node.js), PostgreSQL on Neon. Free plans only. The GitHub repository is public: never commit keys, emails, real receipts or product documents.

## Commands
- `npm run dev`: app and server with a local PostgreSQL on :5173. Test sign-in works; owner is owner@example.com.
- `npm run google`: connect this computer to a Firebase project, for real sign-in.
- `npm run testdb`: keep a test PostgreSQL running, so test runs start fast (optional).
- `npm run types`, `npm run test:unit`, `npm run test:server`, `npm run build`, `npm run test:e2e` (needs a build). `npm run check` runs all.
- One file: `npm run test:server -- tests/server/bills.test.ts`

## Where things are
- `shared/api.ts`: every route and type. Read this first. Phone and server both import it.
- `shared/money/`: all money rules. Whole paise only. Never do sums on amounts anywhere else.
- `server/change.ts`: `change()` is the only way to change shared data: one transaction, one changeId, locks, balances, live updates, Activity.
- `server/balances.ts`: the only place the server works out balances. `server/routes/*.ts`: one file per area.
- `server/node.ts` is what Vercel runs. `npm run build` makes `.vercel/output` (see `scripts/output.ts` for headers, region and the nightly job).
- `db/migrations/`: add a new numbered file; never edit one that is on `main`. Only add things.
- `src/ui/kit.tsx` components, `src/design/` styles, `src/data/` server data on the phone, `src/device/` phone features, `src/screens/`.

## Rules
- The caller comes from `ctx.me`, never from the request body. A record you may not see answers 404, not 403.
- Lock before you read what you will change, then read again inside the lock. Groups lock by group; direct bills and payments lock every person involved, before and after.
- Wording on screen: "Groups", never "Rooms". "Record a payment made elsewhere". Never call a payment successful from a screenshot. No blame about debts.
- 48 px touch targets, text at least 12 px, status always has colour, icon and words, every swipe has a tap alternative, movement off with reduced motion.
- Show the true amount at once; no counting numbers. One filled main button per view. No shadows.
- A failed save keeps what was typed and can be retried with the same changeId.
- Never log or count names, emails, amounts, UPI IDs or receipt text.
- Comments and messages use plain, simple English.
