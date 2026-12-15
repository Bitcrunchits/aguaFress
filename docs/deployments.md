# Deployments

Every push to `main` records the SHA and the authorization; the VPS owner records the pull. Append new entries at the bottom.

| Date | SHA | What | Authorized by | VPS status |
|------|-----|------|---------------|------------|
| 2026-10-29 | `3be1f71` | `fix(gateway): accept BullMQ-safe order job ids` — historical entry reconstructed from git history; known to be live on the VPS because the owner confirmed cart checkout worked in production after this fix (pre-dates this log; recorded retroactively). | Historical (reconstructed) | Live on VPS (confirmed by owner) |
| 2026-12-15 | `2be55d7` | 12 commits (`272c04a..2be55d7`): orders confirmation feature (atomic cross-service stock decrement) + saneamiento units (migration history baselines, disposable-DB integration spec, Prisma pin revert, experiment cleanup). | Explicit owner authorization (owner echoed the push command) | PENDING owner pull |
| 2026-12-15 | `673c91a` | Estado list filter merged via `OrdersRepositoryV2` contract (`2be55d7..673c91a`, includes the `fix/orders-list-estado-filter` branch). | Explicit owner authorization ("hacemos push") | PENDING owner pull |
| 2026-12-15 | `e4ea9c0` | AG-224 backend invitation acceptance for existing clients (`a5ac9e8` endpoint, `314af0c` gateway route, `e4ea9c0` real-DB verification spec; `673c91a..e4ea9c0`). | Explicit owner authorization ("hagamos push a origin main") | PENDING owner pull |
| <!-- YYYY-MM-DD --> | <!-- SHA --> | <!-- what --> | <!-- authorized by --> | <!-- VPS status --> |
