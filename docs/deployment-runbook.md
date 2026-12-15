# AguaFress Backend — VPS Deployment Runbook

This runbook governs deploys of `main` to the VPS; the append-only deployment registry (dates, SHAs, content, authorization, VPS status) lives in [`docs/deployments.md`](./deployments.md).

> **⚠️ SEED LAW applies to every deploy: seeds must NEVER be executed on the VPS / production. See section 3 before running any compose command.**

## 1. Targets and access

| Item | Value |
|------|-------|
| VPS SSH | `ssh -i ~/.ssh/id_ed25519 ladry@179.199.156.210` |
| Checkout dir | `/srv/aplicaciones/adrian/aguafress` (branch `main`) |
| Base compose file | `docker-compose.yml` (in repo) |
| VPS-local overlay | `compose.vps.yaml` — **exists ONLY on the VPS, NOT in the repo** |

`compose.vps.yaml` is a VPS-local overlay that resets published ports: only the gateway is exposed, on `127.0.0.1:3000`; all service TCP ports (usuario, orders, deliveries, products, postgres, redis) are unexposed. Never assume this overlay exists in a local clone or CI.

## 2. SEED LAW (non-negotiable)

**Seeds must NEVER run on the VPS or in production.** They touch persistent data on every container recreation.

- `usuario-service` seed is **not** part of its startup `CMD` (`prisma generate && prisma db push && node dist/main.js`). `prisma/seed.cjs` is manual-only, for local testing inside a local container.
- `postgres-init` and `products-seed` compose services are **LOCAL DEVELOPMENT ONLY** (they run `docker/init-db/*` seed SQL).
- This runbook's deploy protocol never starts them: rebuilds are selective and recreations use `--no-deps --no-build`, so only the named changed service is touched.
- **If any compose command would ever (re)create `postgres-init` or `products-seed` on the VPS, STOP and review before proceeding.**

## 3. Protocol (six stages)

1. **Explicit owner order.** No deploy without explicit authorization from the owner; record it in `docs/deployments.md`.
2. **Fast-forward merge to `main` + push.** Merge the feature work into `main` as a fast-forward and push to origin (production remote).
3. **VPS pull.** On the VPS: confirm a clean working tree (`git status --short` empty), then `git pull --ff-only` in `/srv/aplicaciones/adrian/aguafress`.
4. **Read-only preflight.** Confirm all containers are up; `curl -fsS http://127.0.0.1:3000/api/health` and `/api/docs` return 200; run Prisma `migrate diff` for the affected service(s) and confirm **no drift** (empty diff).
5. **Selective build and recreate of ONLY the changed services.** Build the changed service(s) with the repo compose file, then recreate using the VPS overlay with `--no-deps --no-build` so nothing else (and no seed/init service) is touched:
   ```bash
   docker compose -f docker-compose.yml build <service>
   docker compose -f docker-compose.yml -f compose.vps.yaml up -d --no-deps --no-build <service>
   ```
6. **Post-checks.** Verify running image IDs match the freshly built ones; review `docker compose logs` for a clean start (usuario/orders startup `prisma db push` must report "database already in sync"); confirm TCP listeners are up inside the container network; then the **owner** performs the authenticated browser retest.

## 4. Known cautions

- **`orders-service` startup runs `prisma db push --accept-data-loss`.** It is a no-op while the schema matches, but this is tracked technical debt. The preflight `migrate diff` must report **empty** before recreating orders-service.
- **Gateway OpenAPI/docs are compiled into the gateway image.** Any change to docs/OpenAPI code requires a gateway rebuild — a restart alone will not pick it up.
- **Automated checks do not replace the owner's authenticated browser retest.** Health/docs 200s and clean logs are necessary, not sufficient; the owner validates the real flow after every deploy.
- **Always run the Prisma preflight `migrate diff` before recreation**, per affected service, against the live DB.

## 5. Registry

Record every deploy (date, SHA, content, authorization, VPS status) in the append-only registry: [`docs/deployments.md`](./deployments.md).
