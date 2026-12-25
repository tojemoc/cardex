# Cardex — Loyalty Wallet

PWA loyalty card wallet with passkey/magic-link auth and Cloudflare KV sync. Two packages: Vite frontend (root) and Cloudflare Worker API (`worker/`).

## Cursor Cloud specific instructions

### Project structure
- **Frontend** (root): Vanilla TypeScript + Vite 8, PWA via `vite-plugin-pwa`. Dev server: `npm run dev` → `http://localhost:5173`
- **Worker API** (`worker/`): Cloudflare Worker + Wrangler 4. Dev server: `cd worker && npm run dev` → `http://localhost:8787` (local KV emulated by Miniflare). Note: existing `wrangler.toml` and dev/deploy scripts are v4-compatible and require no changes.

### Local environment files (not committed)
- `.env.local` at root — must contain `VITE_API_URL=http://localhost:8787`
- `worker/.dev.vars` — must contain `JWT_SECRET=<any-random-string>` (and optionally `BREVO_API_KEY` for magic-link email flow)

### Running dev servers
Start both servers — order doesn't matter:
```
# Terminal 1 — Worker API
cd worker && npm run dev

# Terminal 2 — Frontend
npm run dev
```
The worker uses `wrangler dev` which emulates KV locally in `.wrangler/` — no Cloudflare account needed for local dev.

### Lint / type-check
- Frontend: `npm run type-check` — note: there is a pre-existing TS error in `vite.config.ts` (`manualChunks` object form vs Rolldown's function expectation). This does not block `npm run dev`.
- Worker: `cd worker && npm run type-check` — clean pass.
- No ESLint or Prettier configured in this repo.

### Build
- `npm run build` (`tsc && vite build`) — currently fails due to the same Vite 8 / Rolldown `manualChunks` issue described above. The dev server is unaffected.

### CORS for local dev
The worker reads `Origin` header and reflects it in CORS responses. `http://localhost:5173` works automatically with `wrangler dev`.

### Dependencies
- `npm install --legacy-peer-deps` is required at root due to `vite-plugin-pwa@1.x` peer-dep not covering `vite@8`.
- `npm install` in `worker/` works without flags.

### Passkey auth on localhost
Chrome allows WebAuthn on `localhost` without HTTPS. The worker's `FRONTEND_RP_ID` in `wrangler.toml` points to production; passkey registration will fail locally with an RP ID mismatch. Card management (add/edit/delete) works fully in offline/localStorage mode without authentication.

### Releasing to production
Production deploys are **manually dispatched** from GitHub Actions, not tag or branch pushes. Pushing to `main` alone does not release.

Use the **Release to Production** workflow → **Run workflow** on `main` and choose the semantic version bump (`patch`, `minor`, or `major`). The workflow:
1. Runs `npm version <bump>`, updating `package.json` and `package-lock.json`
2. Commits that bump, creates the matching `v*` tag, and atomically pushes both the commit and tag
3. Deploys the Worker and frontend (via `wrangler pages deploy`) from that exact release commit
4. Creates the GitHub release only after both production deploys succeed

If any release step fails, use **Re-run failed jobs** on the same workflow run; the retry resumes only the release commit created by that run, even if `main` has advanced, and refuses to overwrite a newer release. A fresh dispatch refuses to bump while an unfinished release is still at the head of `main`; to abandon a broken rollout, merge the fix to `main` and dispatch again so the workflow releases forward under a new version. Do not push release tags manually. The in-app version shown in Settings comes from `package.json` at build time (`__APP_VERSION__` in `vite.config.ts`), so the workflow's version bump is required for the UI to show the new version.

**Ignore `pages-build-deployment` in GitHub Actions** — that is Cloudflare Pages' optional Git-integration build on `main` pushes. Production frontend deploys go through the manually dispatched **Release to Production** workflow, not that job.
