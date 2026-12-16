# Workstream: versionado y CI/CD (release engineering)

Resume point for the release-engineering workstream driven by the owner-provided plan
`AGUAFRESS_VERSIONADO_CICD.md`. Stages are tracked by the workstream stage table below;
the plan's own checkpoint list is quoted verbatim in `## Specs`.

## Mañana — prioridades

Owner: "deja en claro que seguimos con este tema y con el front" — tomorrow continues with (1) this release-engineering workstream (next: Stage 4 Release Please, then 5 GHCR), and (2) FRONTEND work (AG-225: the "agregar proveedor" button whose backend is live on the VPS; frontend lives on branch `frontPlanB`, disposable worktree at `/tmp/aguaFress-front`).

Open owner decisions that gate tomorrow's flow:
- Branch protection on `main` requiring the **Backend CI** check (owner has not configured it yet).
- `AGENTS.md` durability: the file is gitignored by repo convention — version the versioning policy or keep it local?

## Status

| Stage | Scope | Status | Evidence |
|---|---|---|---|
| 1 | Audit (read-only) | DELIVERED | Matrix component / existing mechanism / gap / proposal / risk presented to the owner. |
| 2 | Versioning baseline | DONE, PUBLISHED | Annotated tag `v1.0.0` at `c0344dc` (deployed baseline; evidence per tag message: `docs/deployments.md`), pushed to `origin`. Versioning policy section appended to `AGENTS.md` (see open decision on durability). Commitlint `21.3.0` + `@commitlint/config-conventional` installed, `commitlint.config.js` added, `pnpm install --frozen-lockfile` verified exit 0. Commit `516920e`. |
| 3 | CI workflow | DONE, GREEN | `.github/workflows/ci.yml` ("Backend CI"): commitlint job (push commit range + PR title) and backend job (`pnpm install --frozen-lockfile`, contracts build, matrix of 6 services: `prisma generate` → `nest build` → `jest`). First run `49685991511` caught two real regressions: stale notifications event fixtures vs contracts, and fresh checkout could not build without `prisma generate`; fixes `5c8bec9` (fixtures) + `915b0d9` (workflow) + `bb34f4a` (`prisma generate` step). Second run `49686531493` ALL GREEN: commitlint + 6/6 services success. |
| 4 | Release Please (plan doc) | PENDING | Next stage. |
| 5 | GHCR images + release digests manifest | PENDING | Not started. |
| 6 | Staging + web + móvil | PENDING | Not started. |

Authorization pattern today: every push was explicitly authorized by the owner (`"si"` each time); the `gh` token scope refresh (`workflow`) was completed by the owner via device flow.

## Specs

Verbatim from the owner-provided plan `AGUAFRESS_VERSIONADO_CICD.md`:

> "Primero realizá una auditoría de solo lectura; presentá hallazgos, archivos afectados, riesgos y plan por etapas. No ejecutes despliegues reales, migraciones destructivas, pushes, publicaciones ni cambios de configuración remota sin autorización explícita. No asumas que las versiones o herramientas mencionadas aquí ya existen."

> "Objetivo inicial: versión global coordinada del backend; versiones independientes para web y móvil. No introducir versionado independiente por microservicio en esta fase."

> "La versión de la API (`/api/v1`) es independiente de la versión del backend. Mantener compatibilidad con clientes móviles antiguos; introducir `/api/v2` o una transición equivalente cuando sea necesario."

> "El impacto real prevalece sobre el prefijo. El mayor incremento de los cambios acumulados determina la siguiente versión. No publicar una versión por cada commit."

> "Herramienta preferida: [Release Please](https://github.com/googleapis/release-please) y su [GitHub Action](https://github.com/googleapis/release-please-action)."

> "Configurar Commitlint y, opcionalmente, Husky con el gestor de paquetes existente. Validar también en CI los commits o el título del PR cuando se use squash merge; el hook local no es una garantía. Proteger `main`, exigir checks y revisión conforme a las capacidades del repositorio. No desactivar protecciones para facilitar un release."

> "No inventar scripts: utilizar los scripts reales del repositorio. Documentar controles inexistentes y proponerlos por separado."

> "Publicar en GHCR (o registro existente) con versión global y SHA; registrar los digests de cada servicio en un manifiesto de release. [...] No desplegar exclusivamente desde `latest`; preferir digests inmutables. No reconstruir imágenes distintas para staging y producción."

> "No incrementar versiones, editar changelog generado, crear tags o releases manualmente salvo procedimiento excepcional autorizado."

> "No hacer push/merge/deploy/migraciones productivas sin autorización correspondiente."

> "Este documento es una propuesta, no evidencia de que las herramientas estén instaladas ni autorización de despliegue."

Owner decisions recorded in chat (verbatim):

> "guarda estado y seguimos mañana. hoy fue bueno"

> "si" — explicit authorization for each push performed today.

## Log

### L0 — 2026-12-16 — Mañana — prioridades

See the prominent `## Mañana — prioridades` block at the top of this document (before `## Status`): owner instruction verbatim, the two resume tracks (this workstream → Stage 4 Release Please then 5 GHCR; FRONTEND AG-225 on `frontPlanB`) and the two open owner decisions (branch protection on `main`; `AGENTS.md` durability).

### L1 — 2026-12-15 — session summary (owner pause)

Owner closed the day: "guarda estado y seguimos mañana. hoy fue bueno". No code changes in this unit; this document is the resume point. Feature/workstream docs are not closed.

Release-engineering workstream (this document):
- Stage 1 audit delivered (component/mechanism/gap/proposal/risk matrix).
- Stage 2 versioning DONE and published: annotated tag `v1.0.0` at `c0344dc` (deployed baseline, evidence in `docs/deployments.md` tag message) pushed to `origin`; versioning policy section appended to `AGENTS.md` (NOTE: `AGENTS.md` is gitignored by repo convention — durability question open with the owner); commitlint `21.3.0` + `@commitlint/config-conventional` installed with `commitlint.config.js`; frozen-lockfile install verified exit 0. Commit `516920e`.
- Stage 3 CI DONE and GREEN on GitHub: `.github/workflows/ci.yml` (Backend CI: commitlint job [push range + PR title] + backend job [pnpm frozen install, contracts build, 6-service matrix `prisma generate` → `nest build` → `jest`]). First run `49685991511` caught two real regressions (notifications event fixtures stale vs contracts; fresh checkout could not build without `prisma generate`); fixed in `5c8bec9` + `915b0d9` + `bb34f4a`. Second run `49686531493` ALL GREEN: commitlint + 6/6 services success. The `gh` token was refreshed with the `workflow` scope (owner authorized and completed via device flow).
- Owner authorization pattern: every push today was explicit ("si" each time); token scope refresh owner-completed.

Same-day session context outside this workstream:
- Repo saneamiento: Tanda 0 topology (default branch `main`, `develop` archived/deleted, tag `archive/develop`); Tanda 1 Dockerfiles moved to `prisma migrate deploy` + usuario/entregas baselines + recursive `.dockerignore` fix.
- Deployed to the VPS twice via the SSH alias `aguafress-vps` with owner authorization.
- AG-224 backend feature built, verified against a real DB per issue #126, and closed with evidence.
- Issues/Jira updated; deployment registry `docs/deployments.md` and runbook `docs/deployment-runbook.md` created.

### L2 — open items for tomorrow (resume list)

Release-engineering stages:
- Stage 4 Release Please (per plan doc) — next stage to execute (needs owner authorization before any real tag/release).
- Stage 5 GHCR + image digests manifest — pending.
- Stage 6 staging / web / móvil — pending.

Open owner decisions:
- `AGENTS.md` durability: it is gitignored by repo convention — keep the versioning policy local, or version it (un-ignore / move the policy to a tracked file)?
- Branch protection on `main` requiring the Backend CI check — owner has not configured it yet.
- ESLint does not exist in the repo; CI currently runs build + tests only. Document/propose separately (plan: "No inventar scripts").

Still open from before:
- Tanda 2 code debts: enums `'activo'`, `GoogleLogin` dead code, `AdminGenerateResetTokenRequest.userId`, audit `actorUserId`, redis volume.
- Tanda 3 git hygiene: stashes `6b9a386e` + old branch list + orphan frontend branch decision.
- AG-225 frontend (button "agregar proveedor"; backend live on VPS).
- AG-230 needs approval; AG-207 scope question.
- Owner VPS retest in browser still pending for today's deploys.
- `/tmp/aguaFress-front` worktree (`frontPlanB`) is disposable but still registered.
