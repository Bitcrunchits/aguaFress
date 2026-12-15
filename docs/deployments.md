# Deployments

Every push to `main` records the SHA and the authorization; the VPS owner records the pull. Append new entries at the bottom.

| Date | SHA | What | Authorized by | VPS status |
|------|-----|------|---------------|------------|
| 2026-10-29 | `3be1f71` | `fix(gateway): accept BullMQ-safe order job ids` — historical entry reconstructed from git history; known to be live on the VPS because the owner confirmed cart checkout worked in production after this fix (pre-dates this log; recorded retroactively). | Historical (reconstructed) | Live on VPS (confirmed by owner) |
| 2026-12-15 | `2be55d7` | 12 commits (`272c04a..2be55d7`): orders confirmation feature (atomic cross-service stock decrement) + saneamiento units (migration history baselines, disposable-DB integration spec, Prisma pin revert, experiment cleanup). | Explicit owner authorization (owner echoed the push command) | DEPLOYED (2026-12-15, via `d4b08f5`) |
| 2026-12-15 | `673c91a` | Estado list filter merged via `OrdersRepositoryV2` contract (`2be55d7..673c91a`, includes the `fix/orders-list-estado-filter` branch). | Explicit owner authorization ("hacemos push") | DEPLOYED (2026-12-15, via `d4b08f5`) |
| 2026-12-15 | `e4ea9c0` | AG-224 backend invitation acceptance for existing clients (`a5ac9e8` endpoint, `314af0c` gateway route, `e4ea9c0` real-DB verification spec; `673c91a..e4ea9c0`). | Explicit owner authorization ("hagamos push a origin main") | DEPLOYED (2026-12-15, via `d4b08f5`) |
| 2026-12-15 | `d4b08f5` | VPS deployment executed per `docs/deployment-runbook.md` (covers `2be55d7`, `673c91a`, `e4ea9c0`): `git pull --ff-only` to `d4b08f5`, additive-only drift verified (IdempotencyStatus type, IDEMPOTENCY_KEY, STOCK_ADJUSTMENT_RECEIPT; zero drops), selective rebuild+recreate of usuario-service, products-service, orders-service and gateway (`compose.vps.yaml --no-deps --no-build`), no seeds touched; post-checks: containers up, startup logs clean, `/api/health` 200, new tables present in production DBs, gateway-to-service TCP reachable. | Explicit owner authorization ("ok hagamos el despliegue en vps") | DEPLOYED (owner authenticated browser retest recommended) |
| <!-- YYYY-MM-DD --> | <!-- SHA --> | <!-- what --> | <!-- authorized by --> | <!-- VPS status --> |
