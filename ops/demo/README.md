# Demo server (demo.mamarbz.com)

For Google Play's reviewers: the same app with made-up shops, so they never see real stores, sales or people.

- Own Linux user `marbdemo`, clone `/srv/marbingo-demo`, database and role `marbingo_demo`, port 5004 (nginx only).
- `/etc/marbingo-demo.env` (root, 600): `DATABASE_URL`, `JWT_SECRET`, `JWT_REFRESH_SECRET`, `SEED_PASSWORD`,
  `SEED_EMAIL_DOMAIN=demo.mamarbz.com`, `SEED_SHOP_NAME`.
- `marbingo-demo.service` runs it with `DEMO_MODE=1`: accounts and passwords cannot be changed (`server/src/lib/demoMode.js`).
- `marbingo-demo-reset.timer` wipes and reseeds it at 03:30 Manila time.
- Logins: `maria@` (Manager), `jose@` (Inventory), `ana@` (Cashier), `ramon@` (Agent), all `demo.mamarbz.com` with `SEED_PASSWORD`.
- People use the normal sign-in page on mamarbz.com: a `@demo.mamarbz.com` email is signed in on the demo server.
- Update it after a release: `git pull`, `npm ci`, `npx prisma migrate deploy`, build the client, restart, then run the reset.
