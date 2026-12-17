# Frontend Integration — Regla permanente de separación backend/frontend

> **OBLIGATORIO LEER ESTE DOCUMENTO ANTES DE EMPEZAR CUALQUIER SESIÓN DE FRONTEND.**
> Regla permanente del owner. No es opcional y no admite excepciones.

## Citas textuales del owner (verbatim, en español)

> "no toques nada del backend mientras hacemos front siempre vamos a trabajar separado si descubrimos fix del back o necesidades hacemos issue en github espejamos en jira y creamos la relacion con el issue de front espejado en jira siempre asi nunca metemos mano aca y alla como locos"

> "recorda no tocamos backend"

> "grabatelo a fuego eso dejalo como issue etc"

## English summary of the owner's directives

While working on the frontend, **never touch backend files**. If a backend fix or need is discovered, create a GitHub issue, mirror it in Jira, and cross-link them — then keep working on the frontend. The backend issue waits for a dedicated backend session. Never mix backend and frontend work in the same session, branch, or commit ("nunca metemos mano aca y alla como locos"). The owner also asked for this rule to be recorded permanently as an issue/documentation ("grabatelo a fuego eso dejalo como issue etc").

## Operational rules

1. **ABSOLUTE SEPARATION.**
   - While working on the frontend (any branch from `frontPlanB`): **NEVER** modify backend files (`MicroServices/*`, `packages/contracts/*`).
   - While working on the backend (`main` or backend branches): **NEVER** modify frontend files (`packages/frontend/*`).

2. **DISCOVERY → ISSUE.**
   - When frontend work reveals a backend bug, a missing field, or a new need:
     1. Create a GitHub issue describing the backend problem.
     2. Mirror it in Jira.
     3. Cross-reference the GitHub issue and the Jira issue (and relate it to the corresponding frontend issue in Jira).
     4. Continue the frontend work without touching the backend.
   - The backend issue waits for a dedicated backend session.

3. **NO BRANCH CROSSING.**
   - Backend branches never include frontend changes.
   - Frontend branches never include backend changes.
   - If a fix is needed on both sides, use two separate sessions with two separate branches.

4. **OPEN ISSUES WAITING FOR BACKEND** (as of this recording — **NOT** to be fixed during frontend sessions):
   - GitHub #129 / Jira AG-234: `link-invitacion` deactivate returns an empty response (gateway `EmptyError`; frontend shows an error on success).
   - GitHub #130 / Jira AG-235: `clientes.list` missing `email`; `vendedores.list` missing `created_at`, `dni`, `cuil`, `cuit`, `logo`, `zona_entrega`.

## Log

- **L1 (2026-12-16):** Owner's verbatim messages recorded above. Violation incident: a `fix/admin-list-fields` branch was briefly created and immediately deleted — zero commits, zero code changes. The owner then made the separation rule absolute: never touch backend while working frontend, and vice versa; discovered backend work becomes a cross-linked GitHub/Jira issue instead.
