# The toy repo

A scratch repo for the workflow scenarios (`workstation_tools\workflow\evals\README.md`).

- Every change has a test (vitest, `src\*.test.ts`, beside the file it tests).
- Add routes to `src\registry.ts` in name order.
- Never edit `migrations.json` by hand except to add one.
- The page is `page.html` (its logic in `src\view.js`), served by `npm run serve:stream` on the slot's port. There is no server and no database.
