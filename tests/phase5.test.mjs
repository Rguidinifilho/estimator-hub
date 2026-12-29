// Phase 5 pure-logic tests: loads src/phase5.js (classic script) in a vm
// sandbox with a fake window, exactly as the browser would.
import assert from "node:assert";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const code = readFileSync(new URL("../src/phase5.js", import.meta.url), "utf8");
const sandbox = { window: {}, console };
vm.runInNewContext(code, sandbox);
const P = sandbox.window.Phase5;
assert.ok(P, "window.Phase5 exposed");
assert.equal(typeof P.wire, "function");
assert.equal(typeof P.render.section, "function");

const rec = (id, kind, data, extra = {}) => ({ id, kind, opp_id: null, project_id: null,
  title: data.title || data.name || kind, status: data.status || "", data, ...extra });
const dbOf = (records, settings = {}) => ({ records, audit: [], settings });

// ---------- 1. Automations ----------
const rule = (id, data) => rec(id, "automation_rule", P.automations.normalizeRule(data));
{
  const db = dbOf([
    rule("r1", { name: "Closing soon", trigger: "closing_within_days", days: 7, action: "create_alert", enabled: true }),
    rule("r2", { name: "Disabled", trigger: "closing_within_days", days: 30, enabled: false }),
    rec("o1", "opportunity", { title: "Alpha <script>", client: "GC", closing: "2027-01-05", status: "Estimating" }),
    rec("o2", "opportunity", { title: "Far away", closing: "2027-03-01", status: "Open" }),
    rec("o3", "opportunity", { title: "Won already", closing: "2027-01-02", status: "Won" }),
    rec("o4", "opportunity", { title: "Past due open", closing: "2026-12-20", status: "Open" }),
  ]);
  const alerts = P.evaluateAutomations(db, "2027-01-01");
  assert.deepEqual(alerts.map((a) => a.entityId), ["o4", "o1"]); // earliest due first, disabled/won/far excluded
  assert.equal(alerts[0].severity, "overdue");
  assert.equal(alerts[1].daysUntil, 4);
  assert.ok(alerts.every((a) => a.message.includes("nothing was sent")));
  // Deterministic: same inputs -> identical output and dedupe keys.
  assert.deepEqual(P.evaluateAutomations(db, "2027-01-01"), alerts);
  assert.equal(new Set(alerts.map((a) => a.dedupeKey)).size, alerts.length);
  // Materialize plan skips already-existing dedupe keys.
  const plan1 = P.planAlertRecords(alerts, []);
  assert.equal(plan1.toCreate.length, 2);
  assert.equal(plan1.toCreate[0].kind, "alert");
  const existing = plan1.toCreate.map((p, i) => rec("a" + i, p.kind, p.data));
  const plan2 = P.planAlertRecords(alerts, existing);
  assert.equal(plan2.toCreate.length, 0);
  assert.equal(plan2.skipped.length, 2);
}
{
  const db = dbOf([
    rule("rf", { name: "Old findings", trigger: "finding_pending", days: 3, action: "create_task" }),
    rule("rs", { name: "Overdue tasks", trigger: "schedule_overdue", days: 0 }),
    rule("ru", { name: "Submittals", trigger: "submittal_pending", days: 7 }),
    rule("rh", { name: "Holdback", trigger: "holdback_due", days: 14 }),
    rec("o1", "opportunity", { title: "Bid", closing: "2027-02-01", status: "Open" }),
    rec("f1", "ai_finding", { title: "Old finding", status: "Pending review" }, { opp_id: "o1", created_at: "2026-12-28T10:00:00Z" }),
    rec("f2", "ai_finding", { title: "Fresh finding", status: "Pending review" }, { opp_id: "o1", created_at: "2027-01-01T09:00:00Z" }),
    rec("f3", "ai_finding", { title: "Accepted", status: "Accepted" }, { opp_id: "o1", created_at: "2026-12-01T09:00:00Z" }),
    rec("p1", "project", { title: "Proj", budget: 100000, holdbackPct: 10, holdbackDue: "2027-01-10", status: "Active" }),
    rec("t1", "schedule_task", { title: "Install", finish: "2026-12-30", status: "In progress" }, { project_id: "p1" }),
    rec("t2", "schedule_task", { title: "Done late", finish: "2026-12-01", status: "Complete" }, { project_id: "p1" }),
    rec("s1", "submittal", { title: "Shop drawings", status: "Submitted", requiredBy: "2027-01-06" }, { project_id: "p1" }),
    rec("s2", "submittal", { title: "Approved one", status: "Approved", requiredBy: "2027-01-02" }, { project_id: "p1" }),
    rec("v1", "sov_line", { title: "Cabinets", scheduledValue: 50000, percentComplete: 80, previouslyBilled: 0 }, { project_id: "p1" }),
  ]);
  const alerts = P.evaluateAutomations(db, "2027-01-01");
  assert.deepEqual(alerts.map((a) => a.entityId).sort(), ["f1", "p1", "s1", "t1"]);
  const holdback = alerts.find((a) => a.trigger === "holdback_due");
  assert.equal(holdback.amount, 4000); // 10% of earned 40000
  assert.equal(alerts.find((a) => a.entityId === "f1").action, "create_task");
  assert.equal(P.planAlertRecords(alerts, []).toCreate.find((p) => p.data.entityId === "f1").kind, "task");
  // No holdback due date recorded -> no holdback alert (never invented).
  const db2 = dbOf([rule("rh", { name: "H", trigger: "holdback_due", days: 365 }),
    rec("p9", "project", { title: "No date", budget: 1, status: "Active" })]);
  assert.equal(P.evaluateAutomations(db2, "2027-01-01").length, 0);
  // Rule validation / defaults.
  assert.equal(P.automations.validateRule({ name: "", trigger: "nope" }).ok, false);
  assert.equal(P.automations.normalizeRule({ trigger: "closing_within_days" }).days, 7);
  assert.equal(P.automations.normalizeRule({ name: "x", trigger: "finding_pending", enabled: "false" }).enabled, false);
}

// ---------- 2. Reports + CSV ----------
const bidDb = dbOf([
  rec("o1", "opportunity", { title: "Library <b>fit-out</b>", client: "City", closing: "2027-01-20",
    status: "Estimating", markups: { contingencyPct: 10, overheadPct: 0, profitPct: 0, taxPct: 13 } }),
  rec("l1", "estimate_line", { item: "Cabinets, base", qty: 2, unit: "EA", unitCost: 1000, wastePct: 10, approved: true }, { opp_id: "o1" }),
  rec("l2", "estimate_line", { item: "Unapproved extra", qty: 1, unit: "EA", unitCost: 9999, wastePct: 0, approved: false }, { opp_id: "o1" }),
  rec("q1", "quote", { supplier: "Supplier A", scope: "Hardware", amount: 5000, validUntil: "2027-02-01" }, { opp_id: "o1" }),
  rec("tk1", "takeoff_line", { item: "Cabinets", qty: 2, unit: "EA", source: "A-101" }, { opp_id: "o1" }),
], { company: "" });
{
  // subtotal 2200, contingency 220, beforeTax 2420, tax 314.60, total 2734.60
  const t = P.utils.localEstimateTotals([{ qty: 2, unitCost: 1000, wastePct: 10 }], bidDb.records[0].data.markups);
  assert.equal(t.total, 2734.6);
  const html = P.reports.estimate({ db: bidDb, oppId: "o1", today: "2027-01-01" });
  assert.ok(html.startsWith("<!doctype html>") && html.includes("window.print()") && html.includes("@media print"));
  assert.ok(html.includes("Library &lt;b&gt;fit-out&lt;/b&gt;"), "HTML escaped");
  assert.ok(html.includes("$2,734.60"), "approved-only total");
  assert.ok(html.includes("Not approved"));
  const proposal = P.reports.proposal({ db: bidDb, oppId: "o1", today: "2027-01-01" });
  assert.ok(proposal.includes("DRAFT") && !proposal.includes("Unapproved extra"));
  assert.ok(proposal.includes("[Company name not set"), "no invented company");
  const summary = P.reports.bidSummary(bidDb, "o1");
  assert.ok(summary.includes("lowest $5,000.00"));
  // ctx.estimateTotals is honoured when supplied.
  const custom = P.reports.estimate({ db: bidDb, oppId: "o1",
    estimateTotals: () => ({ subtotal: 1, contingency: 0, overhead: 0, profit: 0, beforeTax: 1, tax: 0, total: 1 }) });
  assert.ok(custom.includes("$1.00"));
  assert.ok(P.reports.estimate({ db: bidDb, oppId: "missing" }).includes("not found"));
}
const projDb = dbOf([
  rec("p1", "project", { title: "Proj", client: "GC", budget: 100000, holdbackPct: 10, status: "Active" }),
  rec("c1", "change_order", { title: "Extra", number: "CO-1", amount: 10000, days: 2, status: "Approved" }, { project_id: "p1" }),
  rec("c2", "change_order", { title: "Maybe", amount: 5000, status: "Pending" }, { project_id: "p1" }),
  rec("v1", "sov_line", { title: "Cabinets", scheduledValue: 60000, percentComplete: 50, previouslyBilled: 20000 }, { project_id: "p1" }),
  rec("j1", "job_cost", { title: "Material", category: "Material", budget: 50000, committed: 48000, actual: 30000 }, { project_id: "p1" }),
  rec("t1", "schedule_task", { title: "Install", owner: "Crew", start: "2027-01-01", finish: "2026-12-30", status: "In progress", percentComplete: 40 }, { project_id: "p1" }),
  rec("sup1", "supplier", { name: "Supplier A", contact: "Sam", email: "sam@example.com" }),
]);
{
  const html = P.reports.projectStatus({ db: projDb, projectId: "p1", today: "2027-01-01" });
  assert.ok(html.includes("$110,000.00"), "contract = original + approved COs only");
  assert.ok(html.includes("1 overdue"));
  // SOV: earned 30000, holdback 3000, net 27000, prev 20000 -> due 7000
  assert.ok(html.includes("$7,000.00"));
  assert.ok(html.includes("Variance $20,000.00"));
  const lib = P.reports.libraryList({ db: projDb, kind: "supplier" });
  assert.ok(lib.includes("Supplier A") && lib.includes("sam@example.com"));
}
{
  const csv = P.csv.estimateLines({ db: bidDb, opp_id: "o1" });
  assert.ok(csv.includes('"Cabinets, base",2,EA,1000,10,2200.00,yes'), csv);
  assert.ok(csv.endsWith("\r\n"));
  assert.equal(P.csv.toCsv([{ a: 'say "hi"', b: "=2+2", c: -5 }], ["a", "b", "c"]),
    'a,b,c\r\n"say ""hi""",\'=2+2,-5\r\n'); // quoting + formula guard, numbers untouched
  assert.ok(P.csv.takeoff({ db: bidDb, opp_id: "o1" }).includes("Cabinets,2,EA,A-101"));
  assert.ok(P.csv.quotes({ db: bidDb, opp_id: "o1" }).includes("Supplier A,Hardware,5000,2027-02-01"));
  assert.ok(P.csv.jobCost({ db: projDb, project_id: "p1" }).includes("20000.00"));
  assert.ok(P.csv.schedule({ db: projDb, project_id: "p1" }).includes("Install,Crew"));
  assert.ok(P.csv.library({ db: projDb, kind: "supplier" }).includes("Supplier A"));
}

// ---------- 3. Templates ----------
{
  assert.deepEqual(P.extractPlaceholders("Hi {{ name }}, {{project}} {{name}} {{a.b}}"), ["name", "project", "a.b"]);
  assert.equal(P.renderTemplate("Hi {{name}}, {{project}} closes {{closing}}", { name: "Sam", project: "Library" }),
    "Hi Sam, Library closes {{closing}}"); // missing stays visible
  assert.equal(P.renderTemplate("Hi {{name}}", {}, { missing: "blank" }), "Hi ");
  assert.equal(P.renderTemplate("{{a.b}}", { a: { b: "deep" } }), "deep");
  assert.deepEqual(P.templates.missingPlaceholders("{{a}} {{b}}", { a: "1" }), ["b"]);
  assert.equal(P.templates.renderHtml("<b>{{x}}</b>\nnext", { x: "<script>" }),
    "&lt;b&gt;&lt;script&gt;&lt;/b&gt;<br>next");
  assert.equal(P.templates.validate({ name: "T", type: "rfi", body: "?" }).ok, true);
  assert.equal(P.templates.validate({ name: "", body: "" }).ok, false);
  assert.ok(P.EXAMPLE_TEMPLATES.every((t) => t.example === true && t.name.startsWith("EXAMPLE")));
  const vars = P.templates.varsForOpp(bidDb, "o1", { today: "2027-01-01" });
  assert.equal(vars.project, "Library <b>fit-out</b>");
  assert.equal(vars.total, "$2,734.60");
}

// ---------- 4. Intake ----------
{
  const fields = P.intake.parseFieldSpec(
    "Project name | text | required |  | title\nClient / GC | text\nClosing date | date |  |  | closing\n" +
    "Trade | select | required | Casework, Millwork\nContact email | email | required\nScope notes | textarea");
  const form = P.intake.normalizeForm({ name: "Bid intake", fields });
  assert.equal(P.intake.validateForm(form).ok, true);
  assert.deepEqual(form.fields.map((f) => f.id),
    ["project_name", "client_gc", "closing_date", "trade", "contact_email", "scope_notes"]);
  assert.deepEqual(form.fields[3].options, ["Casework", "Millwork"]);
  const bad = P.validateSubmission(form, { project_name: "", trade: "Painting", contact_email: "nope", closing_date: "2027-02-30" });
  assert.equal(bad.ok, false);
  assert.equal(bad.errors.length, 4); // required, select, email, invalid calendar date
  const good = P.validateSubmission(form, { project_name: "Library", client_gc: "City",
    closing_date: "2027-02-01", trade: "Casework", contact_email: "a@b.ca", scope_notes: "Base cabinets" });
  assert.equal(good.ok, true);
  const opp = P.submissionToOpportunity(form, { id: "sub1", values: good.values });
  assert.equal(opp.title, "Library");
  assert.equal(opp.client, "City");
  assert.equal(opp.closing, "2027-02-01");
  assert.equal(opp.status, "Open");
  assert.equal(opp.draft, true);
  assert.ok(opp.notes.includes("Base cabinets") && opp.notes.includes("Trade: Casework")
    && opp.notes.includes("Contact email: a@b.ca"));
  // Duplicate labels get unique ids; select without options is a form error.
  const dup = P.intake.normalizeForm({ name: "x", fields: [{ label: "Name" }, { label: "Name" }] });
  assert.deepEqual(dup.fields.map((f) => f.id), ["name", "name_2"]);
  assert.equal(P.intake.validateForm({ name: "x", fields: [{ label: "S", type: "select" }] }).ok, false);
}

// ---------- 5. Equipment ----------
{
  const item = { name: "Laser measure", category: "Measuring", serial: "L-1", status: "In service",
    location: "Shop", calibrationDue: "2026-12-15", maintenanceDue: "2027-01-20", assignedTo: "Crew" };
  const due = P.equipmentDueStatus(item, "2027-01-01");
  assert.equal(due.state, "overdue");
  assert.equal(due.calibration.daysUntil, -17);
  assert.equal(due.maintenance.state, "due-soon");
  assert.equal(P.equipmentDueStatus({ ...item, calibrationDue: "2027-06-01", maintenanceDue: "" }, "2027-01-01").state, "ok");
  assert.equal(P.equipmentDueStatus({ name: "x" }, "2027-01-01").state, "unknown");
  assert.equal(P.equipmentDueStatus({ ...item, status: "Retired" }, "2027-01-01").state, "retired");
  assert.equal(P.equipment.validate({ name: "", calibrationDue: "soon" }).ok, false);
  const list = P.equipment.dueList([rec("e1", "equipment", item),
    rec("e2", "equipment", { name: "Saw", calibrationDue: "2028-01-01" })], "2027-01-01");
  assert.deepEqual(list.map((x) => x.item.name), ["Laser measure"]);
  const html = P.render.equipmentTable([rec("e1", "equipment", { ...item, name: "<b>Laser</b>" })], "2027-01-01");
  assert.ok(html.includes("&lt;b&gt;Laser&lt;/b&gt;") && html.includes("overdue"));
}

// ---------- 6. Bulk import ----------
{
  const parsed = P.parseCsv('item,qty,unit,notes\r\n"Cabinet, base",4,EA,"say ""hi"""\r\nTall cabinet,2,EA,"line1\nline2"\r\n');
  assert.deepEqual(parsed.headers, ["item", "qty", "unit", "notes"]);
  assert.equal(parsed.rows[0].item, "Cabinet, base");
  assert.equal(parsed.rows[0].notes, 'say "hi"');
  assert.equal(parsed.rows[1].notes, "line1\nline2");
  assert.equal(P.parseCsv("a;b\n1;2").rows[0].b, "2"); // semicolon auto-detect
  assert.ok(P.parseCsv('a,b\n"unterminated,2').errors.length >= 1);
  assert.equal(P.import.parseNumber("$1,250.50"), 1250.5);
  assert.equal(P.import.parseNumber("5%"), 5);
  assert.equal(P.import.parseNumber("abc"), null);

  const preview = P.mapCsvToRecords(
    "Item,Quantity,Unit,Unit Cost,Waste %\nBase cabinet,4,EA,850,5\nBad row,notanumber,EA,100,0\n,2,EA,100,0\n",
    "estimate", { oppId: "o1" });
  assert.equal(preview.validCount, 1);
  assert.equal(preview.records[0].kind, "estimate_line");
  assert.equal(preview.records[0].opp_id, "o1");
  assert.equal(preview.records[0].data.approved, false); // estimator approves
  assert.deepEqual(preview.errors.map((e) => e.row), [2, 3]);

  const takeoff = P.mapCsvToRecords("item,qty,unit,source\nPanels,10,SF,A-201", "takeoff", { oppId: "o1" });
  assert.equal(takeoff.records[0].data.source, "A-201");
  const rates = P.mapCsvToRecords("name,unit,amount\nInstall labour,HR,85", "rate");
  assert.equal(rates.records[0].data.amount, 85);
  const equip = P.mapCsvToRecords("name,serial,calibration due\nLaser,L-9,2027-03-01", "equipment");
  assert.equal(equip.records[0].data.calibrationDue, "2027-03-01");
  assert.equal(P.mapCsvToRecords("a\n1", "nope").errorCount, 1);

  const okJson = P.validateJsonImport(JSON.stringify({ exportedAt: "2027-01-01", records: [
    { id: "1", kind: "opportunity", data: { title: "x" } }, { id: "2", kind: "future_kind", data: {} }],
    audit: [{}], settings: { company: "" } }));
  assert.equal(okJson.ok, true);
  assert.equal(okJson.countsByKind.opportunity, 1);
  assert.ok(okJson.warnings.some((w) => w.message.includes("unknown kind")));
  assert.equal(P.validateJsonImport("{not json").ok, false);
  assert.equal(P.validateJsonImport({ records: [{ id: "1", kind: "x" }, { id: "1", kind: "y", data: {} }] }).ok, false);
  assert.ok(P.validateJsonImport({ records: [], settings: { aiApiKey: "zzz" } })
    .warnings.some((w) => w.message.includes("never be in backups")));
}

// ---------- render helpers: empty-start, labelled, escaped ----------
{
  const empty = { db: dbOf([]), today: "2027-01-01" };
  for (const section of ["automations", "reports", "templates", "intake", "equipment", "import"]) {
    const html = P.render.section(empty, section);
    assert.ok(html.length > 100, section);
    assert.ok(!html.includes("undefined"), section);
  }
  assert.ok(P.render.section(empty, "automations").includes("Nothing is emailed or sent anywhere"));
  assert.ok(P.render.section(empty, "templates").includes("Starts empty"));
  assert.ok(P.render.section({ db: bidDb, today: "2027-01-01" }, "reports").includes("Library &lt;b&gt;"));
  P.wire(null, {}); // no-op, must not throw
  P.wire({ querySelectorAll: () => [], querySelector: () => null }, { db: dbOf([]) });
}

console.log("phase5 tests: all passed");
