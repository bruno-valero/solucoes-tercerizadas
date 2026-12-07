# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project status

Stack: TypeScript everywhere (Node 24, pnpm workspace, Zod 4), so one set of Zod schemas types the collector, API, UI and fake portal. Layout: `packages/contratos` (Zod schemas, reconciliation hash), `packages/banco` (SQL migrations, migrator, connection), `apps/portal-falso` (simulator with injectable failures), `apps/coletor`, `apps/api`, `apps/web`. Node runs `.ts` files directly (native type stripping), so imports use `.ts` extensions and only erasable TS syntax is allowed (no enums or namespaces).

```bash
pnpm install
pnpm typecheck              # tsc --noEmit in every package
pnpm verificar-amostras     # validates every amostras-api/*.json against the Zod schemas
make testar                 # typecheck + samples + all node:test suites
node --test "apps/portal-falso/test/**/*.test.ts"   # one package's tests
make ajuda                  # Docker targets (local, dev, falso, zerar...)
```

`packages/contratos/src/portal.ts` holds the schemas for the portal API. Its header comment explains the tolerance policy: unknown fields are stripped rather than rejected, enum-like fields accept unknown values, and existing field formats (dates, numbers) are strict. When a new sample is captured, add its file-name pattern to `scripts/verificar-amostras.ts`.

- `desafio.md`: faithful Markdown transcription of the challenge manual (`RotaCerta _ Portal do Embarcador.pdf`), the source of truth for requirements. Read the Markdown, not the PDF; it is much cheaper.
- `bundle/`: offline copy of the portal's front-end (React SPA, `portal-web/3.4.1`): HTML, JS, CSS, fonts. Serve with `cd bundle && python3 -m http.server 8080`; API calls then hit localhost, never the real portal. Analyze the JS here instead of requesting the portal.
- `amostras-api/`: real API responses (status, headers, body) captured from the portal, with tokens and the submission link redacted as `<REDIGIDO>`.

## Working agreement: decisions, journal and plan

- `docs/jornada.md` is the chronological journal of the work and of the human–AI interaction (what was asked, what the AI did, what it got wrong and how that was noticed). Every relevant decision, by the user or by Claude, and every finding belongs there, so it can be defended in the live demo. [`docs/raciocinio.md`](docs/raciocinio.md) is the one-page synthesis of how the candidate reasoned, learned and steered the AI, linking each point to a journal entry: **read it first** to understand the candidate's decisions; the journal is the full record.
- **Recording rules.** Keep track of decisions and findings and record them in batches at a natural pause, as one consolidated entry (no scattered or repeated notes):
  - the user's own decisions and proposals go into `docs/jornada.md` **without asking**;
  - Claude's decisions and findings: list them and **ask** before recording them in `docs/jornada.md`;
  - consolidating anything into `docs/plano/` always requires **asking**.
- `docs/plano/` holds the consolidated plan, one file per subject (portal knowledge, architecture, sync, data, interface, steps by dependency, never by calendar day). `docs/modelo/` holds the formal model, including `incertezas.md` (the uncertainty register and its decision rule). `docs/plans/` may hold step-specific plans. Find the relevant index or file in the [README documentation map](README.md#documentação).
- Sync vs domain: the collector only checks sync-fidelity invariants (group S in `docs/modelo/invariantes.md`); business judgments (odd values, odd status transitions) belong to a domain layer, not to sync.
- Agents: never use the Fable model unless the user orders it; choose model and effort proportional to the task.
- **Machine resources** (8 cores, 16 GB, shared with other projects' containers): whoever runs tests, builds or long simulations (Claude or an agent) monitors memory and CPU before and during the run (`free -m` available column, `uptime` load average, `docker stats --no-stream`). If available memory drops below ~2 GB or the 1-minute load stays above ~12, pause and reduce: fewer parallel runs (`node --test --test-concurrency=2`, one file at a time), smaller fake-portal volumes, no simultaneous Docker builds. Stop your own idle containers and background processes; never touch containers you did not start. Every agent prompt that involves tests includes this rule, and the agent reports the peaks it saw.

## Documentation practice

Adopted from Anthropic's [skill authoring best practices](https://platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices) and [context engineering](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents) guidance and OpenAI's [harness engineering](https://openai.com/index/harness-engineering/) article: context is finite, and an agent should load only what the task needs. Apply these rules every time a doc is written or edited, not only in audits.

- **Size:** keep each Markdown file well under **500 lines**. When a file approaches that, or mixes subjects that change at different rates, turn it into a folder with the same name: a `README.md` index plus one file per coherent subject.
- **Table of contents:** a file longer than **100 lines** starts with one, so a partial read still shows its full scope.
- **One level deep:** the index links directly to every file in its folder, with a "read when" column. Avoid chains (index → A → B): agents may read nested references only partially.
- **Descriptive names, by subject:** `sincronizacao.md`, not `parte2.md`.
- **One fact, one place:** never copy a fact between files; link to it. When editing a subject, check the other files that touch it for contradictions and stale facts.
- **Provenance:** mark claims about the portal as observed, validated, inferred or hypothesis; every inferred claim or hypothesis has a row in `docs/modelo/incertezas.md`.
- **Concise:** each paragraph must justify its token cost. Root files (`CLAUDE.md`, `README.md`) are maps; detail lives in `docs/`.
- **Exceptions:** `docs/jornada.md` (chronological, append-only) and `desafio.md` (faithful transcription) are not split.
- **Check after doc changes:** line counts (`wc -l`) and that every relative Markdown link resolves.

## What is being built

A **local** application that integrates with the RotaCerta Logística shipper portal (`https://rotacerta.solucoesterceirizadas.com.br`). It has three parts:

1. **Collector**: authenticates to the portal, does a full initial load of the company's deliveries ("entregas"), then keeps them up to date incrementally, without downloading everything again on each cycle.
2. **Database**: the app's own store of deliveries.
3. **Web UI**: a delivery list with a status filter and pagination (search by tracking code, invoice or recipient is a bonus), plus a detail view that includes the full occurrence history. The UI must match the portal and reflect changes in near real time.

The portal has **no public API and no documentation**. Working out how it works (auth, session expiry, where the data comes from, pagination, filters, especially any filter that returns only what changed, and how it reacts to bursts of requests) is part of the challenge. It is done by watching browser devtools network traffic. Write these findings into the README.

## Data to store, per delivery

- Tracking code (e.g. `RC4K9P2M7XBR`): the **unique key used for deduplication**
- Invoice number and customer order number
- Recipient: name, city, UF (state)
- Origin: the RotaCerta unit that dispatched it (city, UF)
- Cargo: weight, volumes, goods value, freight value
- Status: current status, expected delivery date, and the delivered date if delivered
- Portal timestamps: when the delivery was registered and when it was last updated, as the portal reports them
- Occurrence history: every event, with its type, description, location and date/time

## Data invariants (correctness requirements)

- Store **all** of the company's deliveries: ones that existed before the first sync, new ones, and finished ones (delivered, returned, cancelled).
- Each delivery appears **exactly once**, in the **most recent state** the portal reports. Use upserts keyed on the tracking code.
- The occurrence history must be **complete**, from registration to the latest event, with no gaps and no duplicate events.
- Store status values **exactly as the portal sends them**. Translating them into friendlier labels happens only in the UI.
- Store the company's delivery data. The challenge says storing sessions, logs and dashboard indicators (punctuality, map, charts) is *not necessary* (they derive from deliveries); it does not forbid it. The plan persists the portal session on purpose (so restarts don't spend logins) and keeps only the panel's per-status count for auditing; justify both in the README.
- The portal may evolve. **New or unknown fields must not break the app**: parse tolerantly and do not fail on extra fields.

## Portal integration rules

The evaluators watch the app's behavior against the portal during the week, and this is graded.

- The portal may rate-limit, be slow, be unstable or go down. The collector must cope without crashing or losing data: retry with backoff, and resume safely.
- Be a good client. Request only what is needed. If the portal says to wait (e.g. a 429 or a `Retry-After` header), wait.
- Handle session expiry by re-authenticating and keeping the session alive.
- Do not probe or exploit vulnerabilities. The goal is integration, not intrusion.
- Credentials must never be in code. Use environment variables and commit a `.env.example`.

## Delivery requirements

- The app must start **from scratch with few commands**, preferably with Docker Compose, against an empty database.
- The README must cover: architecture and technical decisions with the reasons for them; **how the portal's workings were discovered**; how the solution handles session, rate limits, failures, deduplication and updates; and what was left out and what would come next.
- The collector's logs must be clearly visible (terminal or UI). The live demo shows the initial load, then shows the app staying in sync while the evaluators trigger unannounced failure scenarios on the portal.
- The app does not need to run all week; it only has to work when it is started.

## Context

- The evaluators' own stack is Python/FastAPI, React/TypeScript and PostgreSQL, but any stack is allowed.
- The candidate must defend the solution in their own words, including how AI was used and how its mistakes were caught. When making non-obvious design decisions, state the reasoning so it can be explained later. A well-documented partial solution is valued over an unexplained complete one.
