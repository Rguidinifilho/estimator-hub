# ESTIMATOR HUB — Feature Parity Inventory: Web vs Windows

**Web:** ESTIMATOR HUB platform, artifact slug `casework-and-millwork-platform`
(not the Asana-style Estimator Hub, slug `estimator-hub` — features of that
separate app are *not* counted here).
**Windows:** this repo (`Rguidinifilho/estimator-hub`, Tauri 2), state after
Phases 1–3 (v0.2.0, 29/12/2026): `src/app.js` (816 lines), `src/project-math.js`,
`src/ai-settings.js`, `src/updater.js`, `src-tauri/src/{lib,db}.rs`, README.
**Plan:** `~/workspace/your_files/estimator-hub-windows/plano-windows-app.md`.

> **Method / honesty note:** `artifact.list_actions` / `artifact.inspect` are
> not exposed to the subagent that wrote this inventory (only
> `artifact.restore` was loadable), so the web column is reconstructed from
> the 29/12/2026 plan inspection (which enumerated published actions), the
> platform detail records (`~/memory/topics/apps-estimating-platforms.md`,
> `~/memory/topics/estimating.md`), and the Windows README's gap list.
> Action names in `code font` are the ones the plan recorded verbatim; other
> web features are described functionally. **The parent agent should re-run
> `artifact.list_actions` once and diff against §3–§7 before treating this
> as exhaustive at the action level.** Nothing here was invented beyond
> those sources; where a web detail is uncertain it says so.
>
> **Concurrent work:** at inventory time `src-tauri/src/db.rs` already
> contained unwired Phase 4 file commands (`file_save`/`file_load`/
> `file_delete`, base64, 50 MB cap, sanitized names into `%APPDATA%/files/`)
> not yet registered in `lib.rs`'s invoke handler and with no UI in
> `src/app.js`. Counted below as **missing (in flight)**, not done.

## 0. Permanent constraints (apply to every port below)

1. **Zero spend** — no paid services, libraries, signing, or hosting.
   Free/open-source bundled libraries only; verify licence before bundling.
2. **No embedded AI keys, ever.** Default **No AI** (fully functional
   manually). AI only via: user's own key (Windows Credential Manager,
   called direct from the user's machine), local **Ollama**, or
   **copy-prompt**/paste-back. Nobody spends another person's tokens/login.
3. **Starts empty** — no invented suppliers, rates, standards, or records.
   Fictional data only inside an opt-in, labelled, removable sandbox,
   excluded from real totals.
4. **Nothing sent automatically** — no email/submission/RFI/proposal ever
   leaves the machine without an explicit user click; cloud-AI sends need
   the consent modal naming destination + payload.
5. **Deterministic math** — all totals computed locally in code from
   user-entered/approved records; AI never does arithmetic that counts.
6. **Human review** — every AI output lands as an evidence-linked draft in
   a review queue (accept / edit / reject); AI quantities stay out of
   totals until the estimator approves them.

Status key: **done** = parity in Windows today · **partial** = exists but
materially shallower than web · **missing** = not in Windows ·
**n/a** = web had it only as labelled roadmap/limit, or it cannot exist
standalone (see §8).

## 1. Summary by area

| Area | Done | Partial | Missing | Headline gap |
|---|---:|---:|---:|---|
| Shell / navigation / Today | 2 | 3 | 4 | Command dashboard/Copilot, global search, light theme |
| Bids / tender lifecycle | 4 | 5 | 9 | Wizard/template, CRM, bid/no-bid, RFI/compliance/risk registers |
| Bid Start | 1 | 1 | 4 | 19-category/135-item checklist, 25-question gate |
| Documents & AI review | 3 | 4 | 6 | File upload, PDF viewer/extraction, Ask AI, Prefill |
| Takeoff | 1 | 1 | 7 | Plan room measurements, AI takeoff, adjust, consistency |
| Estimate | 2 | 2 | 6 | Assemblies, scenarios, history, alternates/VE |
| Supplier quotes | 1 | 2 | 5 | Structured scope matrix, leveling, award gate |
| Standards check | 1 | 1 | 3 | AI double-check vs guides, certification check |
| Proposal Studio | 1 | 2 | 8 | Versioned studio, coverage matrix, template editor, branding |
| Projects (execution) | 7 | 4 | 8 | Procurement, field logs/timecards/punch, WIP, closeout, equipment |
| Library | 1 | 1 | 3 | Rich registers, search, edit |
| Manage (inbox/automations/reports) | 2 | 2 | 6 | Automations, reports/dashboards, intake forms, custom fields |
| AI Connection Centre | 4 | 2 | 3 | OpenRouter/Azure/custom endpoints, onboarding |
| Data / backup / sandbox | 3 | 2 | 5 | Bulk CSV/JSON import, zip-with-files backup, sandbox |
| Settings / branding | 1 | 1 | 4 | Logo, company profile, colours/layout |
| Platform-only (server) | — | — | — | Sharing/guests/owner-AI: impossible standalone (§8) |

Counts are indicative feature counts (some §3–§7 rows bundle several
features), not lines of code; a "partial" can hide a large gap (Bid Start,
Proposal). The done features cover the daily core (tender → estimate →
proposal draft → project billing), while most missing features are depth,
automation, and the Phase 4/5 AI/document layer.

## 2. What Windows already does well (done — do not rebuild)

- 5 areas (Today/Bids/Projects/Library/Manage) + 8-step tender stepper,
  matching the web reorganization of 23/12/2026.
- Tender CRUD + statuses (Open/Estimating/Submitted/Won/Lost/No-bid),
  delete cascades to child records, Won → convert to project with budget
  from approved estimate total.
- Estimate: approved-lines-only totals, waste %, sequential
  contingency → overhead → profit → tax markups, deterministic.
- Documents by paste-text; offline local extraction (labelled not-AI);
  AI analysis via BYO key/Ollama/copy-prompt behind consent modal;
  findings review queue (accept/reject).
- Quote scope-check and proposal coverage-check as copy-prompt drafts.
- Standards check per library standard (manual result per tender).
- Projects: Overview KPIs, Schedule, Submittals, Change Orders (only
  Approved changes contract value), Billing/SOV + holdback %
  (earned/holdback/net/current due/balance), Job Cost
  (budget/committed/actual/variance), Safety register — deterministic
  math in `project-math.js` with tests.
- Library registers (suppliers/products/rates/standards/certifications/
  templates), all starting empty.
- Manage: inbox alerts (pending findings, closings), audit trail
  (500 kept, 100 shown), JSON backup export/import (replace, confirm;
  keys never included), signed auto-updater UI.
- AI settings: No-AI default, Gemini/OpenAI/Anthropic own key in Windows
  Credential Manager (key never returns to web layer; Rust `ai_call`),
  Ollama URL/model, copy-prompt mode, test connection, remove key.
- SQLite in `%APPDATA%/com.estimatorhub.app/` (schema-versioned,
  transactional save, pre-migration file backup, one-time localStorage
  import); `files/` + `backups/` folders created. Data separate from
  program; updates never touch data.

## 3. Shell, Today, Bids, Bid Start

| Web feature | Windows | Port standalone (local) |
|---|---|---|
| 5 areas + numbered tender stepper | **done** | — |
| Command dashboard / Copilot from real records (KPIs, decisions needed) | partial — Today shows 3 KPIs + closing-soon table | Pure local aggregation over records: pipeline value by status, win rate, overdue RFIs/submittals, pending findings, closings ≤7/14/30 d. "Copilot" = deterministic rule cards + optional Ask-AI (§4). No server needed. |
| CRM / bid board (clients, contacts, pipeline views) | partial — card board only, client is a text field | Add `client`/`contact` record kinds + board/list/calendar views (CSS grid / table / month grid, all local). Link tenders to clients; keep free-text fallback. |
| Bid/no-bid decision support | missing — status `No-bid` only | Local scoring form (user-weighted criteria, deterministic score) stored on tender; optional AI draft rationale via BYO/copy-prompt into review queue. Never auto-decides. |
| Create tender from master template / wizard (step-by-step tasks, dependencies, milestones, checklists) | missing — blank form only | Ship template definitions as local JSON in-app (empty of business data); wizard = multi-step modal cloning task/checklist records. User-editable templates stored as records (see template editor §7). |
| Custom fields on tenders/records | missing | Field-definition records (name/type/options) + values in record `data.custom`; render in forms/tables; include in export. Fully local. |
| Global search (settings/branding/search/audit) | missing | Local full-text scan over records + document text (in-memory index rebuilt on load; SQLite FTS5 optional later). Zero cost. |
| Fluent/Microsoft 365 UI, light + dark, responsive | partial — dark-only custom theme | CSS variables already centralised in `styles.css`; add light palette + toggle persisted in settings; audit narrow widths. Cosmetic, local. |
| Bid Start: 13-step sequence | partial — 13 checkboxes, no order/gates | Add step states (done/skipped w/ reason), skip-ahead gate warning, sync to checklist below. Local state only. |
| 19-category / 135-item checklist synced to steps | missing | Bundle checklist definition (category/item/step mapping) as app data — it is reference content, not user data; tick state per tender. Prefill can propose ticks (§4). |
| 25-question / 20-critical gate blocking proposal ready-to-issue | missing | Question set as app data; answers per tender; deterministic gate check in Proposal step with recorded override (who/why) like web. |
| Bluebeam legend reference in Bid Start | missing | Static reference panel (text/table) bundled in-app. Note: Bluebeam Hero package itself is a separate deliverable, not parity. |
| Tender overview (rich fields/registers summary) | partial — notes + edit form only | Extend tender fields (location, GC/architect, divisions, site visit, bond/insurance, alternates) + summary cards from child records. Local. |
| Addenda tracker | missing | `addendum` records per tender (number, date, summary, ack status, linked document); deadline/ack alerts in inbox. Local. |
| Compliance register | missing | `compliance_item` records (requirement, source/evidence, status); AI Prefill/analysis can draft items into review queue. Local. |
| RFI register / lifecycle (draft → sent → answered; unanswered carried as clarifications) | missing — RFIs exist only as text inside findings | `rfi` records (question, to, dates, status, answer, cost/schedule impact). Drafts copy-only; marking "sent" is a manual user action — app never sends. Feeds proposal appendices (§6). |
| Risk register | missing | `risk` records (description, probability/impact, mitigation, owner); deterministic exposure = P×I. AI can draft. Local. |
| Tasks with step-by-step descriptions ("What to do / Done when") per tender | missing | `task` records generated by wizard/template or manually; due dates feed Today/inbox/automations. Local. |
| Deadlines/milestones beyond closing date (questions deadline, site visit, validity) | partial — closing only | Date fields + milestone records; inbox/Today surfacing; optional Windows toast via Tauri notification plugin (free) — only if user enables; nothing sent externally. |

## 4. Documents, AI review, Prefill, Ask AI

| Web feature / action | Windows | Port standalone |
|---|---|---|
| Paste document text | **done** | — |
| File upload (documents, drawings, photos; blobs server-side) | missing (in flight: unwired `file_save/load/delete` in `db.rs`) | Finish wiring: register commands, file-picker/drag-drop in webview → base64 (or Tauri fs/dialog plugins, free) → `%APPDATA%/files/`; metadata record (name, size, type, hash, tender link). Cap size, sanitize names (done in draft), dedupe by SHA-256 (Rust, local). |
| Logo upload | missing | Same file pipeline; store in settings + `files/`; preview/size/position in Proposal settings (§6). |
| PDF viewer (sheets viewable in-browser) | missing | Bundle PDF.js (Apache-2.0) offline in `src/vendor/`; render pages to canvas in webview; page nav/zoom/thumbnails. WebView2 also has a built-in PDF viewer for simple open, but PDF.js is needed for text + markup overlay. No network/CDN (offline + zero spend). |
| PDF text extraction | missing — paste only | PDF.js `getTextContent` per page → document text record with page markers (evidence citations can cite page). Scanned PDFs: no text layer → list as unchecked (web limit too) + optional OCR below. |
| DOCX / XLSX / CSV / TXT / image ingestion | missing | Local parsers bundled offline: mammoth.js (DOCX→text), SheetJS/xlsx or a small CSV parser, plain text; images stored for vision. Verify each licence; all have free tiers/OSS. |
| OCR for scanned PDFs | n/a on web (labelled limit; sheet images for vision instead) | Optional local upgrade: Tesseract.js (Apache-2.0, WASM, offline, free) — large bundle + slow; or BYO-vision on page images. Do not promise accuracy; output is draft text for review. |
| `analyzedocument` — evidence-linked findings queue | partial — single free-text prompt → one finding blob; accept/reject only, no edit, no structured evidence, no apply-to-record | Structured JSON prompt schema (finding: type, title, evidence quote, source doc/page, suggested target record) for BYO/Ollama; same schema in copy-prompt with paste-back parser. Review queue gains edit + accept-into (task/RFI/compliance/exclusion/risk) with duplicate warning. Consent modal already exists. |
| `runlocalprefill` — offline extraction | partial — first match only of email/date/money/section | Expand deterministic extractors: all matches with context, closing date/time, addenda count, spec sections (MasterFormat), bonding %, validity days, contacts. Still labelled not-AI; results as draft findings. Pure regex/local. |
| AI Prefill — `runprefillpass` + `applyprefill`, 7 passes over documents (tender fields, Bid Start steps/checks, 19-category checklist, 25-question gate, registers) | missing | Orchestrate 7 sequential structured passes (one per target area) over extracted document text, each returning JSON proposals with evidence + confidence; per-pass progress, cancel, and consent (one consent covering listed docs/destination, re-asked if scope changes). BYO key or Ollama; copy-prompt variant emits 7 prompts / accepts 7 pastes. `applyprefill` equivalent = review queue apply, field-by-field, never auto-verified, conflicts flagged (two sources disagree → both shown). Chunk long docs deterministically; show token/size warning before sending (user's cost). |
| `importprefillpaste` — copy-prompt paste-back import | partial — generic copy-prompt saves answer as finding text only | Schema-aware paste parser (tolerant JSON extraction + validation) feeding the same review queue as Prefill/coverage/quote checks. Invalid paste → clear error + keep raw text as finding. |
| `askai` — grounded Q&A over tender documents with citations / not-found | missing | Local retrieval first: keyword/section search over extracted text picks top chunks (deterministic, offline); then BYO/Ollama answer constrained to chunks with citations, or copy-prompt with chunks embedded. No-AI mode: show retrieved chunks only, labelled search-not-AI. "Not found" + suggest RFI instead of guessing. Chat history as records. |
| Analysis history / re-run | missing | `ai_run` records (type, doc set, mode/provider/model, timestamp, result ids) — never the key; re-run creates new findings, old kept. Local. |
| Document duplicate / revision check | missing (web: addendum comparison; duplicate check was Precision Estimate — verify) | Hash + name/size duplicate warning on upload; revision pairs (same title, new hash) with text diff (local diff algorithm) highlighting changed sections. Local. |
| Addendum comparison | missing | Same local text-diff between addendum and base document; optional AI summary of changes into review queue. |
| Consent gate before cloud AI; owner-only platform AI | partial — consent done; platform AI n/a | Keep consent; platform/owner AI is **impossible standalone by design** (§8) — BYO/Ollama/copy-prompt replace it. |
| `testaiconnection` | **done** (Test connection; key in Credential Manager) | Extend when new providers added (§7). |

## 5. Takeoff and Estimate

| Web feature / action | Windows | Port standalone |
|---|---|---|
| Manual takeoff lines | partial — add/delete only, **no edit**, no approval state, no link to estimate | Add edit, status (draft/approved), source sheet/page, division; "send approved to estimate" creates estimate lines (deterministic copy, audited). |
| Plan room: scale calibration, count/length/area/polygon measurements on sheets | missing | Canvas overlay on PDF.js-rendered page or image: calibrate scale from a known dimension (user-entered), click points for count/length/area/polygon; geometry math deterministic and unit-tested like `project-math.js`; measurements saved as records linked to sheet + takeoff line. Web limit (markup on image sheets, not rendered PDFs) can actually be *beaten* locally with PDF.js canvas. |
| Marked-up BoQ lines (measurement ↔ quantity traceability) | missing | Each takeoff line stores measurement ids + sheet/page + markup coordinates; clicking line highlights markup. Local. |
| AI takeoff — `runtakeoffjob` (whole-set first pass, source + confidence drafts, excluded from totals) | missing | Vision call direct from user machine: render sheet pages to images (PDF.js), send with consent to user's BYO vision model (Gemini/OpenAI/Anthropic) or Ollama vision model; structured JSON quantities with sheet/evidence/confidence → draft takeoff lines, excluded from totals until approved. Copy-prompt cannot carry images reliably — offer prompt + "attach these sheet images in your AI" instructions + paste-back parser. Honest limits: no Matrak-level autonomous accuracy claim; every line human-approved. Cost is user's; show page count before sending. |
| `adjusttakeoff` — natural-language adjustment, drafts only | missing | Prompt with current draft lines + instruction → structured diff proposals → review queue; applies only to draft lines, never approved. BYO/Ollama/copy-prompt. |
| Plan-vs-elevation-vs-schedule consistency check | missing | Two layers: (1) deterministic local checks (same item different qty across sheets, schedule items with no takeoff line, units mismatch); (2) optional AI pass over extracted schedules + takeoff table → findings. Human decides. |
| Revision delta costing (takeoff rev A vs B → cost delta) | missing | Snapshot takeoff/estimate versions as records; deterministic diff (added/removed/qty-changed) × current unit costs. Local math. |
| Model/scope visualization (labelled not BIM/clash) | missing | Optional 2D scope diagram from takeoff categories (SVG). Explicitly labelled visualization only. Low priority; DWG/CAD geometry was n/a on web too (§8). |
| Estimate lines + approved-only totals + markups | **done** (core) | Add line edit (currently delete+re-add), duplicate line, reorder. |
| Divisions 06/11/12 assemblies | missing | Assembly records (components × qty factor) in Library; inserting assembly expands to estimate lines deterministically; user-built assemblies only (starts empty; optional blank structure, no invented costs). |
| Scenarios (competitive/balanced/premium etc.) | missing | Named markup/line-inclusion variants per tender; deterministic side-by-side totals; chosen scenario feeds proposal. Local. |
| Estimate history / versions | missing | Snapshot on demand + before proposal issue; diff view. Local records. |
| Alternates / VE options priced separately | missing | Line flag (base/alternate/VE) + separate subtotals; proposal includes/excludes per §6. Deterministic. |
| Risk/contingency beyond flat % | partial — contingency % only | Risk-linked contingency lines from risk register (expected value P×impact, user-entered) shown separately from flat %. Deterministic; AI may draft risks only. |
| Rates/cost database linked into estimate | partial — Rates library exists, unlinked; unit cost typed per line | Pick-from-rates/products/suppliers in line form (fills unit cost, keeps source link); price history per rate from past quotes/estimates (local records only). |
| Quote leveling feeding estimate (awarded quote → line cost) | missing | Award action on quote (§6) writes/updates linked estimate line with audit entry; manual confirm. Local. |
| Bulk line import (CSV/JSON) | missing | See bulk import §7 — same importer, target = takeoff/estimate lines with column mapping + preview + duplicate check. |

## 6. Quotes, Standards, Proposal Studio

| Web feature / action | Windows | Port standalone |
|---|---|---|
| Quote records | partial — add/delete, no edit, no lines, no status/award | Edit, status (received/leveling/awarded/rejected), line items, validity alerts. Local. |
| Quote upload + header/line extraction for confirmation | missing | File pipeline (§4) + extraction: local parse for CSV/XLSX; AI structured extraction (BYO/Ollama/copy-prompt) for PDF/text → confirm screen before saving. Human confirms every field. |
| `runquotescopecheck` — evidence matrix (matched/partial/missing/extra/qty/spec/substitution/commercial/conflict/needs-review) | partial — copy-prompt free-text finding only; no BYO direct, no matrix | Structured JSON matrix via BYO/Ollama/copy-prompt over quote text vs approved takeoff/estimate/specs/addenda/RFIs; rows accept/edit/reject; unchecked sources listed. Deterministic pre-checks first (items in takeoff with no quote line, qty deltas) so No-AI mode still flags gaps. |
| Grouped draft RFIs from deviations (never auto-sent) | missing | Generate `rfi` draft records grouped by supplier/topic from accepted matrix rows; copy/export only. |
| Accept findings into leveling/RFI/task/risk | missing | Review-queue apply targets (§4) shared across checks. |
| Award gate on critical deviations + recorded override | missing | Deterministic gate: award blocked while critical rows unresolved; override requires typed reason, audited. Local. |
| Quote leveling comparison (suppliers side-by-side, normalized scope) | missing | Matrix view: scope rows × supplier columns, amounts + adjustments (user-entered) → normalized totals, deterministic. |
| Procurement (POs, lead times, deliveries) after award | missing | `purchase_order` records linked to project/supplier/quote: status, promised/actual dates, amounts feeding Job Cost committed. Local; nothing emailed. |
| Standards check (manual per standard) | **done** (basic) | — |
| Supporting-documentation double-check vs reference guides (AWI, AWMAC/NAAWS, LEED, SEFA, ASHRAE 110, FSC, TSCA/CARB, Incoterms/freight…) flagging match/conflict/outdated edition | missing | Reference-guide register in Library (user-entered edition/requirements — starts empty, no invented requirements); AI pass compares tender docs vs register entries → evidence findings; deterministic edition/date staleness flag. BYO/Ollama/copy-prompt. App must not fabricate guide content it doesn't have. |
| Certification/registration requirement check (AWI QCP, AWMAC GIS, FSC CoC, insurance/WSIB…) evidence-based, never assumed | partial — Certifications library (title/expiry) only | Requirement records per tender vs company cert register: deterministic match/expiry check + AI draft extraction of requirements from docs into review queue. Missing/expired → inbox alert. |
| Proposal draft from approved lines | partial — plain-text, copy only | Keep as fallback export; studio below is the parity target. |
| Proposal Studio: one-click versioned auto-build (approved estimate + takeoff + awarded quotes + alternates + exclusions + clarifications + schedule + terms; `[to complete]` placeholders, nothing invented) | missing | Local builder assembling section records from existing data; missing fields rendered `[to complete]`; each build = new version snapshot. Deterministic assembly; AI only optionally drafts narrative sections into review queue. |
| Coverage matrix — `runcoveragecheck` (Covered/Partial/Missing/Excluded/Conflict/N/A/Needs-review, evidence, linked line, gap, suggested fix, counts, unchecked warnings) | partial — copy-prompt free-text only | Structured matrix like quote check (§6 above), deterministic pre-checks (spec sections with no proposal/estimate line) + AI rows for review. |
| Add/remove/duplicate/reorder/edit/include-exclude/restore proposal sections & lines; add-from-matrix (into proposal/estimate/RFI/exclusions, unpriced flagged) | missing | Section/line records with order + include flag; restore from version snapshots; add-from-matrix creates target record with source link. All local UI. |
| Ready-to-issue gate (critical gaps block; override with recorded reason) + pre-issue checklist | missing | Deterministic gate combining coverage criticals + 25-question gate + `[to complete]` scan; checklist records; override audited. |
| Proposal-only vs linked-estimate audit (totals reconcile) | missing | Deterministic reconciliation table: proposal total vs estimate total, differences itemized. Local math + tests. |
| Appendices: all bid documentation used + RFIs answered **and** unanswered (clarifications) | missing | Auto-generated appendix sections from document register + RFI register (§3); user include/exclude per item. |
| Branding/settings: logo upload/replace/remove/preview/size/position; company/legal name/tagline/address/phone/email/website/tax number; colours/fonts/header/footer/page/margins/cover/table columns/section order/default terms/validity/signature/numbering | partial — company name only | Settings records + logo file (§4); live preview pane (HTML/CSS) applying settings; defaults blank. Local. |
| Layout templates (Clean corporate / Detailed BoQ / Executive summary) + live preview | missing | Three bundled layout definitions (CSS/section order) + preview; user layouts via template editor (§7). |
| Point-and-click proposal template editor, set default for all bids | missing | Section/block editor (add/remove/reorder/style toggles, merge fields like `{{client}}`) stored as template records; default flag. No code execution — declarative blocks only. |
| Print-ready PDF / export | missing — copy text only | Print stylesheet + webview print-to-PDF (user picks printer/"Save as PDF" — zero cost, local); HTML export file. True generated PDF would need a bundled lib (e.g. pdf-lib, MIT) — optional later; print path reaches parity (web used print-ready HTML too). |
| Proposal revision history | missing | Version snapshots (§6 studio) with diff + restore. Local. |

## 7. Projects, Library, Manage, AI centre, Data

| Web feature | Windows | Port standalone |
|---|---|---|
| Project overview KPIs | **done** (basic) | Add WIP/profit forecast card once job-cost forecast exists (below). |
| Schedule tasks | partial — flat table, % complete, overdue count | Dependencies + CPM-lite (deterministic forward/backward pass, float, critical path highlight) + Gantt (SVG, local). Dates user-entered. |
| Submittals / shop drawings | partial — submittals done; shop drawings not distinct | Submittal type field (product data/shop drawing/sample) + revision cycles + linked files (§4). |
| Change orders (approved-only contract value) | **done** | Add CO pricing build-up (labour/material/markup lines) + proposal-letter export (copy/print). |
| Billing/SOV + holdback | **done** (core math) | Billing periods history (snapshot per period), HST line, holdback release tracking, invoice/progress-claim print layout. Deterministic; nothing sent. |
| Job cost (budget/committed/actual/variance) | **done** (core) | Forecast-to-complete / WIP (earned vs actual, projected final cost/margin) deterministic from entered figures; committed auto-fed by POs (§6). |
| Safety register | **done** (basic) | Link corrective actions to owners/due dates → inbox; photo attachments via file pipeline. |
| Equipment register | missing | `equipment` records (asset, location/project, status, maintenance/inspection due) + alerts. Local. (Job-cost "Equipment" category already exists but is not a register.) |
| Field logs / daily reports | missing | `field_log` records (date, crew, work done, delays, photos). Local; export/print. |
| Timecards / labour hours | missing | `timecard` records (person/trade, hours, rate from Library) → deterministic labour actuals into Job Cost. Starts empty; no payroll claims. |
| Punch list / deficiencies | missing | `punch_item` records (location, trade, status, photo, due). Local. |
| Closeout (O&M, warranties, final docs checklist) | missing | Closeout checklist records per project (template-generated), document links, completion gate. Local. |
| Award → project without re-entry | partial — creates project with budget only | Carry over approved estimate lines → SOV/job-cost budget seeds, awarded quotes → procurement, submittals from compliance/standards, schedule milestones — each as confirm-before-create list. Local copy, audited. |
| Library registers (suppliers/products/standards) | partial — add/delete, few fields, no edit/search | Richer fields (contacts, divisions, lead times, datasheet files), edit, search/filter, link usage (where used). Local. |
| Inbox & alerts | partial — pending findings + closings list | Unified inbox items from automations/deadlines/gates with read/dismiss/action links. Local. |
| Automation rules executing + rule log (e.g. deadline → task/alert, status change → checklist) | missing | Local rules engine: trigger (record created/status changed/date approaching/field condition) → action (create task/inbox item/set field/flag) — **local actions only, never email/send**. Rule definitions as records, enable/disable, execution log, dry-run preview. Runs on app open + on record save (no background service needed; optional Tauri tray later). |
| Reports / dashboards (board/list/calendar reporting, pipeline, win/loss, supplier coverage, job-cost/WIP rollups) | missing | Deterministic local aggregations + print/CSV export. Charts as inline SVG (no paid lib). Empty state shows structure with "no data yet". |
| Intake forms (structured new-tender/request forms feeding records) | missing | Form definitions (fields/validation) stored as records; fill-in view creates tender/task records; shareable only as exported form file (no public web form standalone — §8). |
| Master tender template editor (tasks/checklists/fields) | missing — Library "Templates" is name+notes only | Template records with structured content (steps, tasks, checklists, custom fields, proposal sections) + editor UI; clone-on-create (§3 wizard). |
| AI Connection Centre: No-AI default, BYO key, Ollama, copy-prompt, free-license standard, paid-model warning | partial — done for Gemini/OpenAI/Anthropic/Ollama/copy; warning text present in settings | Add providers below + explicit free-tier guidance per provider + per-run cost/size warning. |
| BYO providers: OpenRouter / Azure / custom OpenAI-compatible endpoint | missing | Rust `ai_call` generalization: OpenAI-compatible chat endpoint + base URL + model + key in Credential Manager; Azure needs deployment/api-version fields. All user-supplied; test connection per provider. |
| Local endpoint beyond Ollama (OpenAI-compatible local server) | partial — Ollama URL/model only | Same custom-endpoint path pointed at localhost; label offline only if URL is local. Note web limit (endpoint must be reachable from server) disappears standalone — local actually works better. |
| AI onboarding + share/deploy guide | missing | In-app help pages (static, bundled): modes explained, how to get free Gemini key/Ollama, privacy/consent, "your key, your cost". No external links required; if linked, user-clicked only. |
| Keys browser-local/masked/deletable/never in DB/exports/logs | **done, stronger** — Credential Manager, never in web layer | Keep; extend masking/status UI to new providers. |
| Bulk import CSV/JSON (records, not just backup) | missing — only full-backup JSON replace | Importer UI: pick file (CSV via bundled parser / JSON), choose target kind (suppliers/products/rates/takeoff/estimate/quotes/tenders), column mapping, preview with validation + duplicate detection, confirm → insert with audit. Never auto-overwrites; merge vs replace explicit. Fully local. |
| CSV/JSON export per register/report | missing — full JSON backup only | Per-table CSV export + JSON; deterministic from records. Local file save. |
| Backup including attachments (web JSON excluded attachments — labelled limit) | partial — JSON records only; no attachments exist yet | Zip backup (bundled JSZip MIT or Rust zip crate): DB export JSON + `files/` + manifest with hashes; restore validates manifest, confirm-before-replace, pre-restore auto-backup. Beats web parity; still zero cost. |
| Fictional sandbox (opt-in, separate, removable, excluded from real totals) | missing | Sandbox flag on records (or separate SQLite file toggled in Manage): seed fictional tender/project clearly labelled, banner while active, one-click remove-all-sandbox, excluded from Today/reports/backup-or-labelled-in-backup. Starts off/empty. |
| Audit trail | partial — create/update/delete/settings/import, 500 cap | Add gate overrides, AI runs, automation executions, award/issue events; filter/search; export. Local. |
| Search | missing | See §3 global search. |
| Settings: company profile/branding | partial — name only | See §6 branding row. |
| App updates | **done** (Windows-only advantage; web n/a) | Keep signed updater; pre-update data backup already via migration backups — add explicit pre-update backup copy. |

## 8. Impossible / not-applicable standalone (do not promise)

| Web capability | Why it cannot port as-is | Standalone substitute |
|---|---|---|
| Platform AI (owner's Muse allowance, owner-only server check `viewer.isOwner`) | No server, no owner account; embedding any key in a public installer is prohibited (extractable, billed to owner) | BYO key / Ollama / copy-prompt / No-AI — already the design |
| Shared/guest viewers, per-user permissions (web: directory-only), multi-user collaboration | Single-machine app, no accounts/server; building sync = paid hosting + auth, breaks zero-spend | Export/import backup or per-tender package file; user shares the file themselves. Permissions = Windows user account + Credential Manager |
| Public intake form URL / external submissions | Needs a public server | Intake form definition exported as file; filled copy imported (§7) |
| Server-side blobs / cloud storage | No cloud by design | `%APPDATA%/files/` + zip backup (§7) |
| Email sending (quotes/RFIs/proposals) | Web never sent automatically either; standalone sending would need user mail credentials — out of scope and against "nothing sent automatically" | Copy/print/export drafts; user sends from their own mail |
| Accounting/GPS/QuickBooks/Sage/native-mobile/multi-company/DWG-CAD geometry | Labelled roadmap-only on web — **not parity gaps** | CSV export for accounting import; DWG: user exports PDF/image sheets for plan room. Revisit only as new features with explicit approval |
| Matrak/BidSync autonomous accuracy, integrations, human-estimator service | Benchmarks, never claimed on web | AI drafts + human approval (§5); honest confidence labels |
| Real-time background automation while app closed | No daemon/service installed (could add Windows scheduled task — intrusive, skip) | Rules run on open/save; deadlines surface in inbox/Today (§7) |

## 9. Suggested port order (dependencies first)

1. **Phase 4a — files & documents:** wire `file_*` commands, upload/drag-drop,
   PDF.js viewer + text extraction, DOCX/XLSX/CSV parsers, logo, zip backup.
   *(Unblocks almost everything below.)*
2. **Phase 4b — structured AI:** JSON schema + review-queue edit/apply,
   Prefill 7 passes + paste import, Ask AI with local retrieval,
   consistency check, quote/coverage matrices + gates.
3. **Phase 4c — takeoff:** plan-room measurements, AI takeoff (vision),
   adjust-takeoff, revision delta.
4. **Phase 5a — proposal studio:** builder, sections, branding, layouts,
   template editor, appendices, print-PDF, gates.
5. **Phase 5b — operating system:** wizard/templates, custom fields,
   intake forms, automations + inbox, reports/dashboards, bulk CSV/JSON,
   sandbox, global search.
6. **Phase 5c — execution depth:** procurement, equipment, field logs,
   timecards, punch, closeout, CPM/Gantt, WIP, billing periods.
7. **Throughout:** Bid Start checklist/gate, RFI/compliance/risk/addenda
   registers (small, high value, feed Prefill + proposal appendices —
   pull into 4b if capacity allows).

Every phase keeps §0: starts empty, deterministic math with tests,
AI drafts only, consent before any cloud send, no embedded keys,
nothing sent automatically, zero spend.

## 10. Final status after Phases 4+5 (v0.3.0, 29/12/2026)

Verified: local tree == repo tree (31 files, no size diffs), Node tests
(project-math, phase4, phase5) pass, test build green — run 52561352349,
artifact `estimator-hub-windows-installer` 3,981,474 bytes (~3.8 MB).
No public release/tag.

| Area | Windows v0.3.0 | Notes |
|---|---|---|
| Shell/Today/global search | done | 5 areas, KPIs, automation alerts, equipment due, global search |
| Bids/tender lifecycle | done | CRUD/status, bid/no-bid score, RFI/compliance/risk/addenda registers |
| Documents & files | done* | Upload/logo to `%APPDATA%/files/`, metadata SQLite, 50 MB cap, native WebView2 PDF viewer; *no offline PDF/DOCX text parser — paste text/copy-prompt |
| AI review/Prefill/Ask/consistency | done | 7-pass Prefill, Ask AI with citations, deterministic + AI consistency; BYO key/Ollama/copy-prompt, consent, review queue |
| Takeoff | done* | Manual + AI vision takeoff (draft, line-by-line approval); *no plan-room scale measurement markup |
| Estimate | done | Approved-only totals, assemblies 06/11/12, scenarios, alternates/VE, history |
| Supplier quotes | done | Scope-check, leveling, award |
| Standards/proposal | done | Standards check, proposal studio (logo/template/versions/print-PDF) |
| Projects execution | done | Schedule, submittals, COs, Billing/SOV+holdback, job cost, safety, procurement/POs, field logs, timecards, punch, closeout, equipment |
| Library | done | Suppliers/products/rates/standards/certifications/templates/equipment, empty-start |
| Manage | done | Local automations (in-app alerts only), reports print/CSV, template editor `{{placeholders}}`, intake forms + submissions, bulk CSV import + JSON validation, audit, backup |
| AI centre | done | No-AI default; Gemini/OpenAI/Anthropic/OpenRouter own key in Credential Manager; Ollama; copy-prompt; no embedded keys |
| Data | done | SQLite schema v3, transactional save, pre-migration backup, JSON export/import (keys excluded) |
| Not portable standalone | n/a | Platform/owner AI, shared viewers/permissions, public intake URL, cloud blobs, automatic email, automation while app closed |
| Roadmap on web too | n/a | Accounting/GPS/QuickBooks/Sage, DWG geometry, Gantt/CPM depth |

Honest limits remain: no offline PDF/DOCX parser, no plan-room
measurement, no Gantt/CPM. Everything else above is in the v0.3.0 build.
