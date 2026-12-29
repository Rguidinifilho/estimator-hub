// ESTIMATOR HUB — Phase 5 module (classic script, loaded after app.js).
//
// Scope: automations (in-app alerts/tasks only), printable reports + CSV
// export, template editor, intake forms, equipment tracking, bulk CSV/JSON
// import preview. Local-first: starts empty, zero spend, deterministic
// arithmetic, and NOTHING is ever emailed, submitted or sent anywhere
// automatically — every create/import/print/download happens only from an
// explicit user click wired by the coordinator.
//
// Integration contract (coordinator owns app.js / index.html / styles.css):
//   <script src="./phase5.js"></script>            (after app.js)
//   container.innerHTML = Phase5.render.section(ctx, "automations");
//   Phase5.wire(container, ctx);
// ctx = { db, addRecord, updateRecord, deleteRecord, byKind, forOpp,
//         forProject, esc, cad, uid, now, modal, formModal, estimateTotals,
//         audit, render }  — every member is optional except db for render;
//         missing helpers fall back to local equivalents (records are then
//         mutated in db.records directly, so pass the real helpers to get
//         persistence + audit from app.js).
// Optional ctx hooks: today (ISO date string), confirm(msg)->bool,
//   download(filename, content, mime), openPrint(html).
//
// Record kinds added by Phase 5 (same {id,kind,opp_id,project_id,title,
// status,data} model as app.js):
//   automation_rule {name,trigger,days,action,enabled}
//   alert           {title,message,trigger,ruleId,dedupeKey,status:"Unread",dueDate}
//   task            {title,message,trigger,ruleId,dedupeKey,status:"Open",dueDate}
//   template        {name,title,type,body,example?}   (reuses Library kind)
//   intake_form     {name,title,fields:[{id,label,type,required,options,mapsTo}]}
//   intake_submission {title,formId,formName,values,status,convertedOppId}
//   equipment       {name,title,category,serial,status,location,
//                    calibrationDue,maintenanceDue,assignedTo}
(function () {
  "use strict";

  // ---------- small pure utilities ----------
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const cad = (n) => new Intl.NumberFormat("en-CA", { style: "currency", currency: "CAD" }).format(Number(n) || 0);
  const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
  const str = (v) => String(v ?? "").trim();
  // Records wrap payload in .data; plain data objects pass through unchanged.
  const unwrap = (r) => (r && typeof r === "object" && r.data && typeof r.data === "object" ? r.data : r || {});
  const recId = (r) => (r && r.id) || unwrap(r).id || "";
  const recordsOf = (db) => (db && Array.isArray(db.records) ? db.records : []);
  const byKindDb = (db, kind) => recordsOf(db).filter((r) => r.kind === kind);
  const titleOf = (r) => { const d = unwrap(r); return str(d.title || d.name || d.item || (r && r.title) || ""); };

  // Dates are plain YYYY-MM-DD calendar dates, compared as UTC days so the
  // result never depends on the machine timezone.
  function parseDateISO(v) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(str(v));
    if (!m) return null;
    const y = +m[1], mo = +m[2], d = +m[3];
    const t = Date.UTC(y, mo - 1, d);
    const dt = new Date(t);
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
    return t;
  }
  const isValidDateISO = (v) => parseDateISO(v) !== null;
  const isoOf = (t) => new Date(t).toISOString().slice(0, 10);
  function diffDays(fromISO, toISO) {
    const a = parseDateISO(fromISO), b = parseDateISO(toISO);
    return a === null || b === null ? null : Math.round((b - a) / 86400000);
  }
  function addDaysISO(iso, days) {
    const t = parseDateISO(iso);
    return t === null ? "" : isoOf(t + num(days) * 86400000);
  }
  const todayISO = (ctx) => str((ctx && ctx.today) || new Date().toISOString().slice(0, 10)).slice(0, 10);

  // Deterministic estimate math — identical formula to app.js estimateTotals.
  function localEstimateTotals(lines, mk) {
    mk = mk || {};
    let subtotal = 0;
    for (const l of lines || []) {
      const d = unwrap(l);
      subtotal += num(d.qty) * num(d.unitCost) * (1 + num(d.wastePct) / 100);
    }
    const contingency = subtotal * num(mk.contingencyPct) / 100;
    const overhead = (subtotal + contingency) * num(mk.overheadPct) / 100;
    const profit = (subtotal + contingency + overhead) * num(mk.profitPct) / 100;
    const beforeTax = subtotal + contingency + overhead + profit;
    const tax = beforeTax * num(mk.taxPct) / 100;
    return { subtotal, contingency, overhead, profit, beforeTax, tax, total: beforeTax + tax };
  }
  const estimateTotalsOf = (ctx, lines, mk) =>
    ctx && typeof ctx.estimateTotals === "function" ? ctx.estimateTotals(lines.map(unwrap), mk || {}) : localEstimateTotals(lines, mk);

  // Project math mirrors project-math.js (classic script cannot import it);
  // ctx may inject the real functions (sovTotals/jobCostTotals/...) to reuse.
  function localSovTotals(lines, holdbackPct) {
    let scheduled = 0, earned = 0, previouslyBilled = 0;
    for (const l of lines || []) {
      const d = unwrap(l), sv = num(d.scheduledValue);
      const pct = Math.min(100, Math.max(0, num(d.percentComplete)));
      scheduled += sv; earned += (sv * pct) / 100; previouslyBilled += num(d.previouslyBilled);
    }
    const holdback = (earned * num(holdbackPct)) / 100, netEarned = earned - holdback;
    return { scheduled, earned, holdback, netEarned, previouslyBilled,
      currentDue: netEarned - previouslyBilled, balanceToFinish: scheduled - earned,
      percentComplete: scheduled > 0 ? (earned / scheduled) * 100 : 0 };
  }
  function localJobCostTotals(lines) {
    let budget = 0, committed = 0, actual = 0; const byCategory = {};
    for (const l of lines || []) {
      const d = unwrap(l);
      budget += num(d.budget); committed += num(d.committed); actual += num(d.actual);
      const cat = d.category || "Other";
      byCategory[cat] = byCategory[cat] || { budget: 0, committed: 0, actual: 0 };
      byCategory[cat].budget += num(d.budget); byCategory[cat].committed += num(d.committed); byCategory[cat].actual += num(d.actual);
    }
    return { budget, committed, actual, variance: budget - actual,
      remaining: budget - Math.max(committed, actual),
      percentSpent: budget > 0 ? (actual / budget) * 100 : 0, byCategory };
  }
  function localChangeOrderTotals(cos) {
    const sum = (s) => (cos || []).filter((c) => unwrap(c).status === s).reduce((a, c) => a + num(unwrap(c).amount), 0);
    return { approved: sum("Approved"), pending: sum("Pending"), rejected: sum("Rejected"), draft: sum("Draft"), count: (cos || []).length };
  }
  const sovOf = (ctx, lines, pct) => ctx && typeof ctx.sovTotals === "function" ? ctx.sovTotals(lines, pct) : localSovTotals(lines, pct);
  const jobCostOf = (ctx, lines) => ctx && typeof ctx.jobCostTotals === "function" ? ctx.jobCostTotals(lines) : localJobCostTotals(lines);
  const coOf = (ctx, cos) => ctx && typeof ctx.changeOrderTotals === "function" ? ctx.changeOrderTotals(cos) : localChangeOrderTotals(cos);

  // =====================================================================
  // 1. AUTOMATIONS — local rules producing in-app alerts/tasks only.
  //    Nothing external is sent, ever. Evaluation is a pure function of
  //    (db, todayISO): same inputs -> same alerts, same order, same keys.
  // =====================================================================
  const TRIGGERS = ["closing_within_days", "finding_pending", "schedule_overdue", "submittal_pending", "holdback_due"];
  const TRIGGER_LABELS = {
    closing_within_days: "Bid closing within N days (or past due and still open)",
    finding_pending: "Draft finding pending review for at least N days (0 = any)",
    schedule_overdue: "Schedule task overdue by at least N days (0 = any overdue)",
    submittal_pending: "Submittal pending, required within N days (or overdue)",
    holdback_due: "Holdback due date within N days (or overdue)",
  };
  const ACTIONS = ["create_alert", "create_task"];
  const DEFAULT_DAYS = { closing_within_days: 7, finding_pending: 0, schedule_overdue: 0, submittal_pending: 7, holdback_due: 14 };

  function normalizeRule(input) {
    const d = unwrap(input);
    const trigger = TRIGGERS.includes(d.trigger) ? d.trigger : "closing_within_days";
    const days = d.days === "" || d.days === null || d.days === undefined ? DEFAULT_DAYS[trigger] : Math.max(0, Math.floor(num(d.days)));
    return {
      name: str(d.name || d.title) || TRIGGER_LABELS[trigger],
      title: str(d.name || d.title) || TRIGGER_LABELS[trigger],
      trigger, days,
      action: ACTIONS.includes(d.action) ? d.action : "create_alert",
      enabled: d.enabled === undefined ? true : !!d.enabled && d.enabled !== "false",
    };
  }
  function validateRule(input) {
    const d = unwrap(input), errors = [];
    if (!str(d.name || d.title)) errors.push({ field: "name", message: "Rule name is required." });
    if (!TRIGGERS.includes(d.trigger)) errors.push({ field: "trigger", message: "Trigger must be one of: " + TRIGGERS.join(", ") + "." });
    if (d.days !== "" && d.days !== null && d.days !== undefined && (!Number.isFinite(Number(d.days)) || Number(d.days) < 0))
      errors.push({ field: "days", message: "Days must be a number >= 0." });
    if (d.action && !ACTIONS.includes(d.action)) errors.push({ field: "action", message: "Action must be create_alert or create_task." });
    return { ok: errors.length === 0, errors, rule: normalizeRule(d) };
  }

  // evaluateAutomations(db, todayISO) -> alerts[]
  // db may be the whole db object, or {records, rules} with rules supplied
  // separately; rules otherwise come from kind "automation_rule" records.
  // Alert: {key, dedupeKey, ruleId, ruleName, trigger, action, severity,
  //   title, message, entityKind, entityId, opp_id, project_id, dueDate,
  //   daysUntil, amount?}  — key is stable, so re-running never duplicates
  //   an alert/task that was already materialized with that dedupeKey.
  function evaluateAutomations(db, today) {
    const day = str(today || new Date().toISOString().slice(0, 10)).slice(0, 10);
    const records = recordsOf(db);
    const ruleRecs = db && Array.isArray(db.rules) ? db.rules : records.filter((r) => r.kind === "automation_rule");
    const alerts = [], seen = new Set();
    const push = (rule, ruleId, a) => {
      const key = [ruleId || rule.name, rule.trigger, a.entityKind, a.entityId, a.dueDate || ""].join("|");
      if (seen.has(key)) return;
      seen.add(key);
      alerts.push({ key, dedupeKey: key, ruleId: ruleId || "", ruleName: rule.name,
        trigger: rule.trigger, action: rule.action, severity: a.severity || "info",
        title: a.title, message: a.message, entityKind: a.entityKind, entityId: a.entityId,
        opp_id: a.opp_id || null, project_id: a.project_id || null,
        dueDate: a.dueDate || "", daysUntil: a.daysUntil === undefined ? null : a.daysUntil,
        ...(a.amount !== undefined ? { amount: a.amount } : {}) });
    };
    const oppTitle = (id) => { const o = records.find((r) => r.id === id); return o ? titleOf(o) : ""; };
    const projTitle = (id) => { const p = records.find((r) => r.id === id); return p ? titleOf(p) : ""; };

    for (const ruleRec of ruleRecs) {
      const rule = normalizeRule(ruleRec);
      if (!rule.enabled) continue;
      const ruleId = recId(ruleRec);
      if (rule.trigger === "closing_within_days") {
        for (const o of records.filter((r) => r.kind === "opportunity")) {
          const d = unwrap(o);
          if (["Won", "Lost", "No-bid"].includes(d.status) || !isValidDateISO(d.closing)) continue;
          const du = diffDays(day, d.closing);
          if (du > rule.days) continue; // past-due open bids (du < 0) always alert
          push(rule, ruleId, { entityKind: "opportunity", entityId: o.id, opp_id: o.id,
            dueDate: str(d.closing).slice(0, 10), daysUntil: du,
            severity: du < 0 ? "overdue" : du <= 2 ? "urgent" : "info",
            title: `Bid closing ${du < 0 ? "past due" : du === 0 ? "today" : `in ${du} day(s)`}: ${titleOf(o)}`,
            message: `${titleOf(o)}${d.client ? " (" + d.client + ")" : ""} closes ${str(d.closing).slice(0, 10)} — status ${d.status || "Open"}. In-app alert only; nothing was sent.` });
        }
      } else if (rule.trigger === "finding_pending") {
        for (const f of records.filter((r) => r.kind === "ai_finding" && unwrap(r).status === "Pending review")) {
          const created = str(f.created_at || unwrap(f).created_at).slice(0, 10);
          const age = isValidDateISO(created) ? diffDays(created, day) : null;
          if (rule.days > 0 && (age === null || age < rule.days)) continue;
          push(rule, ruleId, { entityKind: "ai_finding", entityId: f.id, opp_id: f.opp_id || null,
            dueDate: created, daysUntil: age === null ? null : -age, severity: "info",
            title: `Finding pending review: ${titleOf(f)}`,
            message: `Draft finding "${titleOf(f)}"${f.opp_id ? " on " + oppTitle(f.opp_id) : ""} is awaiting your review${age !== null ? ` (${age} day(s) old)` : ""}. In-app alert only; nothing was sent.` });
        }
      } else if (rule.trigger === "schedule_overdue") {
        for (const t of records.filter((r) => r.kind === "schedule_task")) {
          const d = unwrap(t);
          if (d.status === "Complete" || !isValidDateISO(d.finish)) continue;
          const overdueBy = diffDays(d.finish, day);
          if (overdueBy <= 0 || overdueBy < rule.days) continue;
          push(rule, ruleId, { entityKind: "schedule_task", entityId: t.id, project_id: t.project_id || null,
            dueDate: str(d.finish).slice(0, 10), daysUntil: -overdueBy, severity: "overdue",
            title: `Schedule task overdue ${overdueBy} day(s): ${titleOf(t)}`,
            message: `"${titleOf(t)}"${t.project_id ? " on " + projTitle(t.project_id) : ""} was due ${str(d.finish).slice(0, 10)} (status ${d.status || "Not started"}). In-app alert only; nothing was sent.` });
        }
      } else if (rule.trigger === "submittal_pending") {
        for (const s of records.filter((r) => r.kind === "submittal")) {
          const d = unwrap(s);
          if (!["Submitted", "Revise & resubmit"].includes(d.status)) continue;
          const du = isValidDateISO(d.requiredBy) ? diffDays(day, d.requiredBy) : null;
          if (du !== null && du > rule.days) continue;
          push(rule, ruleId, { entityKind: "submittal", entityId: s.id, project_id: s.project_id || null,
            dueDate: du === null ? "" : str(d.requiredBy).slice(0, 10), daysUntil: du,
            severity: du !== null && du < 0 ? "overdue" : "info",
            title: `Submittal pending: ${titleOf(s)}`,
            message: `"${titleOf(s)}"${s.project_id ? " on " + projTitle(s.project_id) : ""} is ${d.status}${du === null ? " (no required-by date)" : `, required by ${str(d.requiredBy).slice(0, 10)}`}. In-app alert only; nothing was sent.` });
        }
      } else if (rule.trigger === "holdback_due") {
        for (const p of records.filter((r) => r.kind === "project")) {
          const d = unwrap(p);
          const due = d.holdbackDue || d.holdbackReleaseDate || d.holdbackDueDate || "";
          if (!isValidDateISO(due)) continue; // no due date recorded -> nothing to alert on
          const du = diffDays(day, due);
          if (du > rule.days) continue;
          const sov = localSovTotals(records.filter((r) => r.kind === "sov_line" && r.project_id === p.id), d.holdbackPct ?? 10);
          push(rule, ruleId, { entityKind: "project", entityId: p.id, project_id: p.id,
            dueDate: str(due).slice(0, 10), daysUntil: du, amount: sov.holdback,
            severity: du < 0 ? "overdue" : "info",
            title: `Holdback ${du < 0 ? "past due" : "due"}: ${titleOf(p)}`,
            message: `Holdback on ${titleOf(p)} is due ${str(due).slice(0, 10)}; holdback held to date is ${cad(sov.holdback)} (${num(d.holdbackPct ?? 10)}% of earned). In-app alert only; nothing was sent.` });
        }
      }
    }
    // Deterministic order: earliest due first, then trigger, entity, rule.
    alerts.sort((a, b) =>
      String(a.dueDate || "9999-12-31").localeCompare(String(b.dueDate || "9999-12-31")) ||
      a.trigger.localeCompare(b.trigger) || String(a.entityId).localeCompare(String(b.entityId)) ||
      String(a.ruleId).localeCompare(String(b.ruleId)));
    return alerts;
  }

  // Pure plan for materializing alerts as local records: skips any alert
  // whose dedupeKey already exists on an alert/task record.
  function planAlertRecords(alerts, existingRecords) {
    const existing = new Set((existingRecords || [])
      .filter((r) => r.kind === "alert" || r.kind === "task")
      .map((r) => unwrap(r).dedupeKey).filter(Boolean));
    const toCreate = [], skipped = [];
    for (const a of alerts || []) {
      if (existing.has(a.dedupeKey)) { skipped.push(a.dedupeKey); continue; }
      existing.add(a.dedupeKey);
      toCreate.push({
        kind: a.action === "create_task" ? "task" : "alert",
        opp_id: a.opp_id || null, project_id: a.project_id || null,
        data: { title: a.title, message: a.message, trigger: a.trigger, ruleId: a.ruleId,
          ruleName: a.ruleName, dedupeKey: a.dedupeKey, dueDate: a.dueDate,
          entityKind: a.entityKind, entityId: a.entityId, severity: a.severity,
          status: a.action === "create_task" ? "Open" : "Unread" },
      });
    }
    return { toCreate, skipped };
  }

  // =====================================================================
  // 2. REPORTS — standalone printable HTML (inline CSS, no external
  //    resources, Print button calling window.print) + CSV builders.
  //    Input is an options object {db, oppId|projectId|kind, today,
  //    company, estimateTotals, sovTotals, ...}; (db, id) also works.
  //    Totals are deterministic: ctx.estimateTotals if supplied, else the
  //    local replica of the app.js formula.
  // =====================================================================
  function reportArgs(a, b, idKey) {
    if (a && Array.isArray(a.records)) return { db: a, [idKey]: b };
    return a || {};
  }
  function printableHtml(title, bodyHtml, opts) {
    opts = opts || {};
    return "<!doctype html>\n<html lang=\"en-CA\"><head><meta charset=\"utf-8\">" +
      "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">" +
      `<title>${esc(title)}</title><style>` +
      "body{font-family:'Segoe UI',system-ui,Arial,sans-serif;color:#111;margin:32px;line-height:1.45}" +
      "h1{font-size:22px;margin:0 0 4px}h2{font-size:16px;margin:24px 0 8px;border-bottom:2px solid #111;padding-bottom:4px}" +
      "table{width:100%;border-collapse:collapse;font-size:13px;margin:8px 0}" +
      "th,td{border-bottom:1px solid #ccc;padding:6px 8px;text-align:left;vertical-align:top}" +
      "th{text-transform:uppercase;font-size:11px;letter-spacing:.5px;color:#444}" +
      "td.num,th.num{text-align:right}.muted{color:#555;font-size:12px}.total{font-weight:700}" +
      ".draft{border:1px solid #b58900;background:#fff8e1;padding:10px 12px;border-radius:8px;font-size:13px;margin:14px 0}" +
      "button{padding:8px 16px;border:1px solid #111;background:#111;color:#fff;border-radius:8px;cursor:pointer}" +
      "@media print{button{display:none}body{margin:12mm}}" +
      `</style></head><body><button onclick="window.print()">Print</button>\n${bodyHtml}\n` +
      `<p class="muted">Generated locally by ESTIMATOR HUB${opts.today ? " on " + esc(opts.today) : ""}. Draft for your review — nothing has been sent.</p>` +
      "</body></html>";
  }
  const tableHtml = (headers, rows) =>
    `<table><tr>${headers.map((h) => `<th${h.num ? ' class="num"' : ""}>${esc(h.label)}</th>`).join("")}</tr>` +
    (rows.length ? rows.map((r) => `<tr>${r.map((c, i) => `<td${headers[i] && headers[i].num ? ' class="num"' : ""}>${c}</td>`).join("")}</tr>`).join("")
      : `<tr><td colspan="${headers.length}" class="muted">Nothing recorded yet.</td></tr>`) + "</table>";
  const companyOf = (o) => str(o.company || (o.db && o.db.settings && o.db.settings.company));
  const oppOf = (o) => recordsOf(o.db).find((r) => r.kind === "opportunity" && r.id === (o.oppId || o.opportunityId)) || o.opportunity || null;
  const projOf = (o) => recordsOf(o.db).find((r) => r.kind === "project" && r.id === (o.projectId)) || o.project || null;
  const forOppDb = (db, kind, id) => recordsOf(db).filter((r) => r.kind === kind && r.opp_id === id);
  const forProjDb = (db, kind, id) => recordsOf(db).filter((r) => r.kind === kind && r.project_id === id);
  const lineExt = (d) => num(d.qty) * num(d.unitCost) * (1 + num(d.wastePct) / 100);

  function totalsRows(t, mk) {
    mk = mk || {};
    return [
      ["Subtotal (with waste)", cad(t.subtotal)],
      [`Contingency (${num(mk.contingencyPct)}%)`, cad(t.contingency)],
      [`Overhead (${num(mk.overheadPct)}%)`, cad(t.overhead)],
      [`Profit (${num(mk.profitPct)}%)`, cad(t.profit)],
      ["Before tax", cad(t.beforeTax)],
      [`Tax (${num(mk.taxPct)}%)`, cad(t.tax)],
      ["TOTAL", cad(t.total)],
    ].map(([k, v], i, arr) => [i === arr.length - 1 ? `<span class="total">${esc(k)}</span>` : esc(k),
      i === arr.length - 1 ? `<span class="total">${esc(v)}</span>` : esc(v)]);
  }

  function bidSummaryReport(a, b) {
    const o = reportArgs(a, b, "oppId"), opp = oppOf(o);
    if (!opp) return printableHtml("Bid summary", "<h1>Bid summary</h1><p class=\"muted\">Opportunity not found.</p>", o);
    const d = unwrap(opp), lines = forOppDb(o.db, "estimate_line", opp.id);
    const approved = lines.filter((l) => unwrap(l).approved);
    const t = o.totals || estimateTotalsOf(o, approved, d.markups || {});
    const quotes = forOppDb(o.db, "quote", opp.id);
    const amounts = quotes.map((q) => num(unwrap(q).amount)).filter((n) => n > 0);
    const pending = forOppDb(o.db, "ai_finding", opp.id).filter((f) => unwrap(f).status === "Pending review").length;
    const body = `<h1>Bid summary — ${esc(titleOf(opp))}</h1>
      <p class="muted">${esc(companyOf(o) || "[Company name not set]")} · Client: ${esc(d.client || "—")} ·
      Closing: ${esc(d.closing || "—")} · Status: ${esc(d.status || "Open")}</p>
      <h2>Estimate (approved lines only)</h2>
      ${tableHtml([{ label: "Item" }, { label: "Amount" }], totalsRows(t, d.markups))}
      <p class="muted">${approved.length} of ${lines.length} estimate line(s) approved ·
      ${forOppDb(o.db, "takeoff_line", opp.id).length} takeoff line(s) ·
      ${quotes.length} quote(s)${amounts.length ? `, lowest ${cad(Math.min(...amounts))}` : ""} ·
      ${pending} draft finding(s) pending review.</p>
      ${d.notes ? `<h2>Notes</h2><p>${esc(d.notes).replace(/\n/g, "<br>")}</p>` : ""}`;
    return printableHtml(`Bid summary — ${titleOf(opp)}`, body, o);
  }

  function estimateReport(a, b) {
    const o = reportArgs(a, b, "oppId"), opp = oppOf(o);
    if (!opp) return printableHtml("Estimate", "<h1>Estimate</h1><p class=\"muted\">Opportunity not found.</p>", o);
    const d = unwrap(opp);
    const lines = o.lines || forOppDb(o.db, "estimate_line", opp.id);
    const approved = lines.filter((l) => unwrap(l).approved);
    const t = o.totals || estimateTotalsOf(o, approved, d.markups || {});
    const rows = lines.map((l) => { const x = unwrap(l); return [
      esc(x.item || x.title || ""), esc(x.qty ?? ""), esc(x.unit || ""), esc(cad(x.unitCost)),
      esc(`${num(x.wastePct)}%`), esc(cad(lineExt(x))), x.approved ? "Approved" : "Not approved"]; });
    const body = `<h1>Estimate — ${esc(titleOf(opp))}</h1>
      <p class="muted">${esc(companyOf(o) || "[Company name not set]")} · Client: ${esc(d.client || "—")} · Closing: ${esc(d.closing || "—")}</p>
      <div class="draft">Only <b>approved</b> lines count in the totals below. Unapproved lines are listed for review and excluded.</div>
      ${tableHtml([{ label: "Item" }, { label: "Qty", num: true }, { label: "Unit" }, { label: "Unit cost", num: true },
        { label: "Waste", num: true }, { label: "Extension", num: true }, { label: "Status" }], rows)}
      <h2>Markups &amp; total (approved lines only)</h2>
      ${tableHtml([{ label: "Item" }, { label: "Amount", num: true }], totalsRows(t, d.markups))}`;
    return printableHtml(`Estimate — ${titleOf(opp)}`, body, o);
  }

  function proposalReport(a, b) {
    const o = reportArgs(a, b, "oppId"), opp = oppOf(o);
    if (!opp) return printableHtml("Proposal", "<h1>Proposal</h1><p class=\"muted\">Opportunity not found.</p>", o);
    const d = unwrap(opp);
    const lines = (o.lines || forOppDb(o.db, "estimate_line", opp.id)).filter((l) => unwrap(l).approved);
    const t = o.totals || estimateTotalsOf(o, lines, d.markups || {});
    const rows = lines.map((l) => { const x = unwrap(l); return [
      esc(x.item || x.title || ""), esc(x.qty ?? ""), esc(x.unit || ""), esc(cad(x.unitCost)), esc(cad(lineExt(x)))]; });
    const body = `<h1>${esc(companyOf(o) || "[Company name not set — set it in Manage → Settings]")}</h1>
      <h2>Proposal — ${esc(titleOf(opp))}</h2>
      <p class="muted">Client: ${esc(d.client || "—")}${o.today ? " · Date: " + esc(o.today) : ""}</p>
      <div class="draft">DRAFT — built only from approved estimate lines. Review exclusions and terms before sending. Nothing has been sent.</div>
      ${tableHtml([{ label: "Item" }, { label: "Qty", num: true }, { label: "Unit" },
        { label: "Unit cost", num: true }, { label: "Extension", num: true }], rows)}
      ${tableHtml([{ label: "Item" }, { label: "Amount", num: true }], totalsRows(t, d.markups))}
      <h2>Exclusions / terms</h2><p>${esc(o.terms || "[Review and complete before sending]").replace(/\n/g, "<br>")}</p>`;
    return printableHtml(`Proposal — ${titleOf(opp)}`, body, o);
  }

  function projectStatusReport(a, b) {
    const o = reportArgs(a, b, "projectId"), proj = projOf(o);
    if (!proj) return printableHtml("Project status", "<h1>Project status</h1><p class=\"muted\">Project not found.</p>", o);
    const d = unwrap(proj), day = todayISO(o);
    const tasks = forProjDb(o.db, "schedule_task", proj.id);
    const cos = forProjDb(o.db, "change_order", proj.id), coT = coOf(o, cos);
    const contract = num(d.budget) + coT.approved;
    const sovLines = forProjDb(o.db, "sov_line", proj.id);
    const sov = sovOf(o, sovLines, d.holdbackPct ?? 10);
    const jcLines = forProjDb(o.db, "job_cost", proj.id), jc = jobCostOf(o, jcLines);
    const overdue = tasks.filter((t) => unwrap(t).status !== "Complete" && unwrap(t).finish && unwrap(t).finish < day).length;
    const body = `<h1>Project status — ${esc(titleOf(proj))}</h1>
      <p class="muted">${esc(companyOf(o) || "[Company name not set]")} · Client: ${esc(d.client || "—")} ·
      Status: ${esc(d.status || "Active")} · Contract value ${esc(cad(contract))}
      (original ${esc(cad(d.budget))} + approved COs ${esc(cad(coT.approved))})</p>
      <h2>Schedule (${tasks.filter((t) => unwrap(t).status === "Complete").length}/${tasks.length} complete, ${overdue} overdue)</h2>
      ${tableHtml([{ label: "Task" }, { label: "Owner" }, { label: "Start" }, { label: "Finish" }, { label: "Status" }, { label: "%", num: true }],
        tasks.map((t) => { const x = unwrap(t); return [esc(x.title || ""), esc(x.owner || ""), esc(x.start || ""),
          esc(x.finish || ""), esc(x.status || ""), esc(`${num(x.percentComplete)}%`)]; }))}
      <h2>Change orders</h2>
      ${tableHtml([{ label: "CO" }, { label: "#" }, { label: "Amount", num: true }, { label: "Days", num: true }, { label: "Status" }],
        cos.map((c) => { const x = unwrap(c); return [esc(x.title || ""), esc(x.number || ""), esc(cad(x.amount)), esc(x.days ?? ""), esc(x.status || "")]; }))}
      <p class="muted">Approved ${esc(cad(coT.approved))} · Pending (not in contract) ${esc(cad(coT.pending))}</p>
      <h2>Billing / schedule of values (holdback ${esc(num(d.holdbackPct ?? 10))}%)</h2>
      ${tableHtml([{ label: "SOV line" }, { label: "Scheduled", num: true }, { label: "% complete", num: true }, { label: "Earned", num: true }, { label: "Prev. billed (net)", num: true }],
        sovLines.map((l) => { const x = unwrap(l); const pct = Math.min(100, Math.max(0, num(x.percentComplete)));
          return [esc(x.title || ""), esc(cad(x.scheduledValue)), esc(`${num(x.percentComplete)}%`),
            esc(cad(num(x.scheduledValue) * pct / 100)), esc(cad(x.previouslyBilled))]; }))}
      ${tableHtml([{ label: "Billing summary" }, { label: "Amount", num: true }], [
        ["Scheduled total", cad(sov.scheduled)], [`Earned to date (${sov.percentComplete.toFixed(1)}%)`, cad(sov.earned)],
        ["Less holdback", "−" + cad(sov.holdback)], ["Net earned", cad(sov.netEarned)],
        ["Less previously billed", "−" + cad(sov.previouslyBilled)], ["Current amount due", cad(sov.currentDue)],
        ["Balance to finish", cad(sov.balanceToFinish)],
      ].map(([k, v]) => [esc(k), esc(v)]))}
      <h2>Job cost</h2>
      ${tableHtml([{ label: "Cost line" }, { label: "Category" }, { label: "Budget", num: true }, { label: "Committed", num: true }, { label: "Actual", num: true }, { label: "Variance", num: true }],
        jcLines.map((l) => { const x = unwrap(l); return [esc(x.title || ""), esc(x.category || ""), esc(cad(x.budget)),
          esc(cad(x.committed)), esc(cad(x.actual)), esc(cad(num(x.budget) - num(x.actual)))]; }))}
      <p class="muted">Budget ${esc(cad(jc.budget))} · Committed ${esc(cad(jc.committed))} ·
      Actual ${esc(cad(jc.actual))} (${jc.percentSpent.toFixed(1)}% of budget) · Variance ${esc(cad(jc.variance))}</p>`;
    return printableHtml(`Project status — ${titleOf(proj)}`, body, o);
  }

  const LIBRARY_KINDS = ["supplier", "product", "rate", "standard", "certification", "template", "equipment"];
  function libraryListReport(a, b) {
    const o = reportArgs(a, b, "kind"), kind = o.kind || "supplier";
    const items = o.items || byKindDb(o.db, kind);
    const preferred = ["name", "title", "type", "category", "contact", "email", "unit", "amount", "serial", "status", "location", "expiry", "notes"];
    const keys = [...new Set(items.flatMap((r) => Object.keys(unwrap(r))))]
      .filter((k) => k !== "body")
      .sort((x, y) => (preferred.indexOf(x) === -1 ? 99 : preferred.indexOf(x)) - (preferred.indexOf(y) === -1 ? 99 : preferred.indexOf(y)) || x.localeCompare(y));
    const cols = keys.length ? keys : ["title"];
    const body = `<h1>Library — ${esc(kind)}</h1>
      <p class="muted">${items.length} item(s). Your data only — nothing pre-filled.</p>
      ${tableHtml(cols.map((k) => ({ label: k })), items.map((r) => { const d = unwrap(r);
        return cols.map((k) => esc(k === "amount" && d[k] !== undefined ? cad(d[k]) : (d[k] ?? ""))); }))}`;
    return printableHtml(`Library — ${kind}`, body, o);
  }

  // --- CSV builders (proper quoting; spreadsheet formula-injection guard
  //     prefixes a single quote to string cells starting with = + - @) ---
  function csvCell(v) {
    if (v === null || v === undefined) return "";
    let s = String(v);
    if (typeof v === "string" && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return /[",\n\r]/.test(s) || s !== s.trim() ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  function toCsv(rows, columns) {
    const cols = columns || (rows && rows[0] ? Object.keys(rows[0]) : []);
    const head = cols.map((c) => csvCell(typeof c === "string" ? c : c.label || c.id)).join(",");
    const lines = (rows || []).map((r) => cols.map((c) => {
      const id = typeof c === "string" ? c : c.id;
      const v = typeof c === "object" && typeof c.value === "function" ? c.value(unwrap(r), r) : unwrap(r)[id];
      return csvCell(v);
    }).join(","));
    return [head, ...lines].join("\r\n") + "\r\n";
  }
  const csvOf = (input, kind, idKey, cols) => {
    const o = Array.isArray(input) ? { items: input } : (input || {});
    const items = o.items || o.lines || (o.db ? recordsOf(o.db).filter((r) => r.kind === kind && (!o[idKey] || r[idKey] === o[idKey])) : []);
    return toCsv(items, cols);
  };
  const estimateLinesCsv = (input) => csvOf(input, "estimate_line", "opp_id", [
    { id: "item", label: "Item" }, { id: "qty", label: "Qty" }, { id: "unit", label: "Unit" },
    { id: "unitCost", label: "Unit cost (CAD)" }, { id: "wastePct", label: "Waste %" },
    { id: "extension", label: "Extension (CAD)", value: (d) => lineExt(d).toFixed(2) },
    { id: "approved", label: "Approved", value: (d) => (d.approved ? "yes" : "no") }]);
  const takeoffCsv = (input) => csvOf(input, "takeoff_line", "opp_id", [
    { id: "item", label: "Item" }, { id: "qty", label: "Qty" }, { id: "unit", label: "Unit" },
    { id: "source", label: "Source sheet" }, { id: "notes", label: "Notes" }]);
  const quotesCsv = (input) => csvOf(input, "quote", "opp_id", [
    { id: "supplier", label: "Supplier" }, { id: "scope", label: "Scope" },
    { id: "amount", label: "Amount (CAD)" }, { id: "validUntil", label: "Valid until" }]);
  const jobCostCsv = (input) => csvOf(input, "job_cost", "project_id", [
    { id: "title", label: "Cost line" }, { id: "category", label: "Category" },
    { id: "budget", label: "Budget (CAD)" }, { id: "committed", label: "Committed (CAD)" },
    { id: "actual", label: "Actual (CAD)" },
    { id: "variance", label: "Variance (CAD)", value: (d) => (num(d.budget) - num(d.actual)).toFixed(2) }]);
  const scheduleCsv = (input) => csvOf(input, "schedule_task", "project_id", [
    { id: "title", label: "Task" }, { id: "owner", label: "Owner" }, { id: "start", label: "Start" },
    { id: "finish", label: "Finish" }, { id: "status", label: "Status" }, { id: "percentComplete", label: "% complete" }]);
  const libraryCsv = (input) => {
    const o = Array.isArray(input) ? { items: input } : (input || {});
    const items = o.items || byKindDb(o.db, o.kind || "supplier");
    const keys = [...new Set(items.flatMap((r) => Object.keys(unwrap(r))))].filter((k) => k !== "body").sort();
    return toCsv(items, keys.length ? keys : ["title"]);
  };

  // =====================================================================
  // 3. TEMPLATES — proposal / email / RFI / checklist, {{placeholders}}.
  //    Starts empty. EXAMPLE_TEMPLATES are never auto-inserted; the UI
  //    offers them only behind an explicit, clearly-labelled button and
  //    they stay deletable like any other template. No company data.
  // =====================================================================
  const TEMPLATE_TYPES = ["proposal", "email", "rfi", "checklist", "other"];
  const PLACEHOLDER_HELP = [
    ["company", "Your company name (from Settings)"], ["project", "Tender / project name"],
    ["client", "Client / GC"], ["closing", "Closing date"], ["date", "Today's date"],
    ["total", "Estimate total (approved lines)"], ["beforeTax", "Total before tax"],
    ["tax", "Tax amount"], ["supplier", "Supplier name"], ["question", "RFI question"],
    ["specSection", "Spec section"], ["name", "Recipient name"],
  ];
  const EXAMPLE_TEMPLATES = Object.freeze([
    Object.freeze({ name: "EXAMPLE — RFI (delete or edit)", title: "EXAMPLE — RFI (delete or edit)", type: "rfi", example: true,
      body: "Project: {{project}}\nSpec section: {{specSection}}\n\nQuestion: {{question}}\n\nPlease confirm by {{closing}}." }),
    Object.freeze({ name: "EXAMPLE — Quote request email (delete or edit)", title: "EXAMPLE — Quote request email (delete or edit)", type: "email", example: true,
      body: "Hello {{name}},\n\nPlease provide a quote for {{project}} (closing {{closing}}).\nScope: {{question}}\n\nThank you,\n{{company}}" }),
  ]);
  function normalizeTemplate(input) {
    const d = unwrap(input);
    const name = str(d.name || d.title);
    return { name, title: name, type: TEMPLATE_TYPES.includes(d.type) ? d.type : "other",
      body: String(d.body ?? d.notes ?? ""), ...(d.example ? { example: true } : {}) };
  }
  function validateTemplate(input) {
    const t = normalizeTemplate(input), errors = [];
    if (!t.name) errors.push({ field: "name", message: "Template name is required." });
    if (!str(t.body)) errors.push({ field: "body", message: "Template body is required." });
    return { ok: errors.length === 0, errors, template: t };
  }
  const PLACEHOLDER_RE = /\{\{\s*([A-Za-z0-9_][A-Za-z0-9_.-]*)\s*\}\}/g;
  function extractPlaceholders(body) {
    const seen = [], set = new Set();
    for (const m of String(body ?? "").matchAll(PLACEHOLDER_RE))
      if (!set.has(m[1])) { set.add(m[1]); seen.push(m[1]); }
    return seen;
  }
  function lookupVar(vars, key) {
    if (!vars || typeof vars !== "object") return undefined;
    if (Object.prototype.hasOwnProperty.call(vars, key)) return vars[key];
    let cur = vars;
    for (const part of key.split(".")) {
      if (!cur || typeof cur !== "object" || !(part in cur)) return undefined;
      cur = cur[part];
    }
    return cur;
  }
  // renderTemplate(body, vars, {missing:"keep"|"blank"}) — pure text out.
  // Default keeps {{placeholder}} visible so missing data is never hidden.
  function renderTemplate(body, vars, opts) {
    const missing = (opts && opts.missing) || "keep";
    return String(body ?? "").replace(PLACEHOLDER_RE, (whole, key) => {
      const v = lookupVar(vars, key);
      if (v === undefined || v === null || v === "") return missing === "blank" ? "" : whole;
      return String(v);
    });
  }
  function missingPlaceholders(body, vars) {
    return extractPlaceholders(body).filter((k) => {
      const v = lookupVar(vars, k);
      return v === undefined || v === null || v === "";
    });
  }
  // HTML-safe variant: body and values are escaped, newlines become <br>.
  function renderTemplateHtml(body, vars, opts) {
    const missing = (opts && opts.missing) || "keep";
    return esc(String(body ?? "")).replace(/\{\{\s*([A-Za-z0-9_][A-Za-z0-9_.-]*)\s*\}\}/g, (whole, key) => {
      const v = lookupVar(vars, key);
      if (v === undefined || v === null || v === "") return missing === "blank" ? "" : whole;
      return esc(v);
    }).replace(/\n/g, "<br>");
  }
  // Suggested vars from an opportunity (+ totals), for preview/copy only.
  function templateVarsForOpp(db, oppId, ctx) {
    const opp = recordsOf(db).find((r) => r.id === oppId && r.kind === "opportunity");
    if (!opp) return {};
    const d = unwrap(opp);
    const approved = forOppDb(db, "estimate_line", opp.id).filter((l) => unwrap(l).approved);
    const t = estimateTotalsOf(ctx, approved, d.markups || {});
    return { company: str(db && db.settings && db.settings.company), project: titleOf(opp),
      client: d.client || "", closing: d.closing || "", date: todayISO(ctx),
      total: cad(t.total), beforeTax: cad(t.beforeTax), tax: cad(t.tax) };
  }

  // =====================================================================
  // 4. INTAKE FORMS — local form builder + submissions. A submission can
  //    be mapped to DRAFT opportunity data; creating the opportunity is
  //    always an explicit user click in the UI, never automatic.
  // =====================================================================
  const FIELD_TYPES = ["text", "textarea", "email", "tel", "number", "date", "select", "checkbox"];
  const slugId = (s, fallback) => str(s).toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "") || fallback;
  function normalizeField(f, i) {
    const d = f || {};
    const label = str(d.label || d.name || `Field ${i + 1}`);
    return { id: slugId(d.id || label, `field_${i + 1}`), label,
      type: FIELD_TYPES.includes(d.type) ? d.type : "text",
      required: !!d.required && d.required !== "false",
      options: Array.isArray(d.options) ? d.options.map(str).filter(Boolean)
        : str(d.options) ? str(d.options).split(",").map(str).filter(Boolean) : [],
      ...(d.mapsTo ? { mapsTo: str(d.mapsTo) } : {}) };
  }
  function normalizeIntakeForm(input) {
    const d = unwrap(input);
    const name = str(d.name || d.title);
    const seen = new Set(), fields = (Array.isArray(d.fields) ? d.fields : []).map((f, i) => {
      const nf = normalizeField(f, i);
      let id = nf.id, n = 2;
      while (seen.has(id)) id = `${nf.id}_${n++}`;
      seen.add(id); return { ...nf, id };
    });
    return { name, title: name, fields };
  }
  function validateIntakeForm(input) {
    const form = normalizeIntakeForm(input), errors = [];
    if (!form.name) errors.push({ field: "name", message: "Form name is required." });
    if (!form.fields.length) errors.push({ field: "fields", message: "Add at least one field." });
    for (const f of form.fields)
      if (f.type === "select" && !f.options.length)
        errors.push({ field: f.id, message: `Select field "${f.label}" needs at least one option.` });
    return { ok: errors.length === 0, errors, form };
  }
  // Builder shorthand, one field per line:
  //   Label | type | required | option1, option2 | mapsTo
  // e.g.  Project name | text | required |  | title
  function parseFieldSpec(text) {
    return String(text ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((line, i) => {
      const [label, type, req, options, mapsTo] = line.split("|").map((s) => str(s));
      return normalizeField({ label, type: (type || "text").toLowerCase(),
        required: /^(required|yes|true|\*)$/i.test(req || ""), options: options || "",
        mapsTo: mapsTo || undefined }, i);
    });
  }
  function fieldSpecText(fields) {
    return (fields || []).map((f) => [f.label, f.type, f.required ? "required" : "",
      (f.options || []).join(", "), f.mapsTo || ""].join(" | ").replace(/(\s*\|\s*)+$/, "")).join("\n");
  }
  function validateSubmission(formInput, values) {
    const form = normalizeIntakeForm(formInput);
    const errors = [], clean = {};
    for (const f of form.fields) {
      let v = values ? values[f.id] : undefined;
      if (f.type === "checkbox") v = v === true || v === "true" || v === "on" || v === "yes";
      else v = str(v);
      clean[f.id] = v;
      const empty = f.type === "checkbox" ? v !== true : v === "";
      if (f.required && empty) { errors.push({ fieldId: f.id, label: f.label, message: `${f.label} is required.` }); continue; }
      if (empty) continue;
      if (f.type === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v))
        errors.push({ fieldId: f.id, label: f.label, message: `${f.label} must be a valid email address.` });
      if (f.type === "number" && !Number.isFinite(Number(v)))
        errors.push({ fieldId: f.id, label: f.label, message: `${f.label} must be a number.` });
      if (f.type === "date" && !isValidDateISO(v))
        errors.push({ fieldId: f.id, label: f.label, message: `${f.label} must be a valid date (YYYY-MM-DD).` });
      if (f.type === "select" && f.options.length && !f.options.includes(v))
        errors.push({ fieldId: f.id, label: f.label, message: `${f.label} must be one of: ${f.options.join(", ")}.` });
    }
    return { ok: errors.length === 0, errors, values: clean };
  }
  const MAPS_TO = ["title", "client", "closing", "notes", "status"];
  function inferMapsTo(f) {
    if (f.mapsTo && MAPS_TO.includes(f.mapsTo)) return f.mapsTo;
    const s = `${f.id} ${f.label}`.toLowerCase();
    if (/(project|tender|job|title|name of)/.test(s) && !/(client|contact|your name|company)/.test(s)) return "title";
    if (/(client|company|general contractor|\bgc\b|owner)/.test(s)) return "client";
    if (/(closing|deadline|due date|bid date)/.test(s)) return "closing";
    if (/(notes|description|scope|details|message)/.test(s)) return "notes";
    return "";
  }
  // submission -> draft opportunity data (pure; nothing is created here).
  function submissionToOpportunity(formInput, submission, opts) {
    const form = normalizeIntakeForm(formInput);
    const values = (submission && submission.values) || submission || {};
    const opp = { title: "", client: "", closing: "", status: "Open", notes: "",
      draft: true, needsReview: true, intakeFormName: form.name,
      intakeSubmissionId: (submission && submission.id) || (opts && opts.submissionId) || "" };
    const extra = [];
    for (const f of form.fields) {
      const v = values[f.id];
      if (v === undefined || v === "" || v === false) continue;
      const target = inferMapsTo(f);
      if (target === "notes") opp.notes = opp.notes ? `${opp.notes}\n${v}` : String(v);
      else if (target && !opp[target]) opp[target] = String(v);
      else extra.push(`${f.label}: ${v === true ? "yes" : v}`);
    }
    if (!opp.title) opp.title = `Intake — ${form.name || "submission"} (draft, review)`;
    if (extra.length) opp.notes = [opp.notes, ...extra].filter(Boolean).join("\n");
    if (opp.closing && !isValidDateISO(opp.closing)) { opp.notes = [opp.notes, `Closing (as submitted): ${opp.closing}`].filter(Boolean).join("\n"); opp.closing = ""; }
    return opp;
  }

  // =====================================================================
  // 5. EQUIPMENT — CRUD shape + calibration/maintenance due checks.
  // =====================================================================
  const EQUIPMENT_STATUSES = ["In service", "In storage", "Out for repair", "Retired", "Lost"];
  function normalizeEquipment(input) {
    const d = unwrap(input);
    const name = str(d.name || d.title);
    return { name, title: name, category: str(d.category), serial: str(d.serial),
      status: EQUIPMENT_STATUSES.includes(d.status) ? d.status : "In service",
      location: str(d.location), calibrationDue: str(d.calibrationDue).slice(0, 10),
      maintenanceDue: str(d.maintenanceDue).slice(0, 10), assignedTo: str(d.assignedTo) };
  }
  function validateEquipment(input) {
    const item = normalizeEquipment(input), errors = [];
    if (!item.name) errors.push({ field: "name", message: "Equipment name is required." });
    for (const f of ["calibrationDue", "maintenanceDue"])
      if (item[f] && !isValidDateISO(item[f])) errors.push({ field: f, message: `${f} must be a valid date (YYYY-MM-DD).` });
    return { ok: errors.length === 0, errors, item };
  }
  function duePart(dateStr, day, soonDays) {
    if (!isValidDateISO(dateStr)) return { date: str(dateStr), daysUntil: null, state: "unknown" };
    const du = diffDays(day, dateStr);
    return { date: str(dateStr).slice(0, 10), daysUntil: du,
      state: du < 0 ? "overdue" : du <= soonDays ? "due-soon" : "ok" };
  }
  // equipmentDueStatus(item, todayISO, soonDays=30)
  // -> {state:"overdue"|"due-soon"|"ok"|"unknown"|"retired", calibration,
  //     maintenance, nextDue, daysUntil}
  function equipmentDueStatus(input, today, soonDays) {
    const item = normalizeEquipment(input);
    const day = str(today || new Date().toISOString().slice(0, 10)).slice(0, 10);
    const soon = soonDays === undefined ? 30 : Math.max(0, num(soonDays));
    const calibration = duePart(item.calibrationDue, day, soon);
    const maintenance = duePart(item.maintenanceDue, day, soon);
    if (item.status === "Retired" || item.status === "Lost")
      return { state: "retired", calibration, maintenance, nextDue: "", daysUntil: null };
    const parts = [calibration, maintenance].filter((p) => p.daysUntil !== null)
      .sort((a, b) => a.daysUntil - b.daysUntil);
    if (!parts.length) return { state: "unknown", calibration, maintenance, nextDue: "", daysUntil: null };
    return { state: parts[0].state, calibration, maintenance, nextDue: parts[0].date, daysUntil: parts[0].daysUntil };
  }
  function equipmentDueList(items, today, soonDays) {
    return (items || []).map((r) => ({ record: r, item: normalizeEquipment(r),
        due: equipmentDueStatus(r, today, soonDays) }))
      .filter((x) => x.due.state === "overdue" || x.due.state === "due-soon")
      .sort((a, b) => a.due.daysUntil - b.due.daysUntil || a.item.name.localeCompare(b.item.name));
  }

  // =====================================================================
  // 6. BULK IMPORT — pure CSV parser (quoted fields, CRLF, BOM, embedded
  //    newlines) + row mapping to records with preview errors, and a JSON
  //    backup validation helper. Parsing/preview never writes anything;
  //    importing is an explicit click in the UI.
  // =====================================================================
  function detectDelimiter(text) {
    const firstLine = String(text).split(/\r?\n/, 1)[0] || "";
    let best = ",", bestCount = -1, inQ = false;
    const counts = { ",": 0, ";": 0, "\t": 0 };
    for (const ch of firstLine) {
      if (ch === '"') inQ = !inQ;
      else if (!inQ && ch in counts) counts[ch]++;
    }
    for (const [d, c] of Object.entries(counts)) if (c > bestCount) { best = d; bestCount = c; }
    return best;
  }
  // parseCsv(text, {delimiter}) -> {headers, rows:[{header:value}], errors,
  //   delimiter}  Row numbers in errors are 1-based data rows (header = 0).
  function parseCsv(text, opts) {
    opts = opts || {};
    let src = String(text ?? "");
    if (src.charCodeAt(0) === 0xfeff) src = src.slice(1);
    const delimiter = opts.delimiter || detectDelimiter(src);
    const grid = [], errors = [];
    let row = [], cell = "", inQuotes = false, line = 1, rowStartLine = 1;
    for (let i = 0; i < src.length; i++) {
      const ch = src[i];
      if (inQuotes) {
        if (ch === '"') {
          if (src[i + 1] === '"') { cell += '"'; i++; }
          else inQuotes = false;
        } else { if (ch === "\n") line++; cell += ch; }
      } else if (ch === '"' && cell === "") inQuotes = true;
      else if (ch === delimiter) { row.push(cell); cell = ""; }
      else if (ch === "\r") { /* handled by \n or end */ if (src[i + 1] !== "\n") { row.push(cell); cell = ""; grid.push({ cells: row, line: rowStartLine }); row = []; line++; rowStartLine = line; } }
      else if (ch === "\n") { row.push(cell); cell = ""; grid.push({ cells: row, line: rowStartLine }); row = []; line++; rowStartLine = line; }
      else cell += ch;
    }
    if (inQuotes) errors.push({ row: grid.length, line: rowStartLine, message: "Unterminated quoted field." });
    if (cell !== "" || row.length) { row.push(cell); grid.push({ cells: row, line: rowStartLine }); }
    const nonEmpty = grid.filter((g) => g.cells.some((c) => str(c) !== ""));
    if (!nonEmpty.length) return { headers: [], rows: [], errors: [...errors, { row: 0, message: "CSV is empty." }], delimiter };
    const headers = nonEmpty[0].cells.map((h) => str(h));
    headers.forEach((h, i) => { if (!h) errors.push({ row: 0, message: `Header column ${i + 1} is empty.` }); });
    const rows = [];
    nonEmpty.slice(1).forEach((g, idx) => {
      if (g.cells.length !== headers.length)
        errors.push({ row: idx + 1, line: g.line, message: `Row ${idx + 1} has ${g.cells.length} field(s), expected ${headers.length}.` });
      const obj = {};
      headers.forEach((h, i) => { if (h) obj[h] = g.cells[i] === undefined ? "" : g.cells[i]; });
      rows.push(obj);
    });
    return { headers, rows, errors, delimiter };
  }
  function parseNumber(v) {
    if (typeof v === "number") return Number.isFinite(v) ? v : null;
    const s = str(v).replace(/[$,%\s]/g, "").replace(/^\((.*)\)$/, "-$1");
    if (s === "" || s === "-") return null;
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }
  const parseBool = (v) => /^(yes|y|true|1|approved)$/i.test(str(v));

  const IMPORT_TARGETS = {
    takeoff: { kind: "takeoff_line", scope: "opp", label: "Takeoff lines (into a bid)" },
    estimate: { kind: "estimate_line", scope: "opp", label: "Estimate lines (into a bid)" },
    supplier: { kind: "supplier", scope: "library", label: "Library — Suppliers" },
    product: { kind: "product", scope: "library", label: "Library — Products" },
    rate: { kind: "rate", scope: "library", label: "Library — Rates" },
    standard: { kind: "standard", scope: "library", label: "Library — Standards references" },
    certification: { kind: "certification", scope: "library", label: "Library — Certifications" },
    equipment: { kind: "equipment", scope: "library", label: "Equipment" },
  };
  // Header aliases (matched case/space/underscore-insensitively).
  const FIELD_ALIASES = {
    item: ["item", "name", "title", "description", "scope item"],
    qty: ["qty", "quantity", "quantities", "count"],
    unit: ["unit", "uom", "units"],
    unitCost: ["unitcost", "unit cost", "cost", "price", "unit price", "rate"],
    wastePct: ["wastepct", "waste %", "waste", "waste percent"],
    source: ["source", "source sheet", "sheet", "drawing"],
    notes: ["notes", "note", "comments", "comment"],
    approved: ["approved", "approve"],
    name: ["name", "title", "supplier", "product", "company"],
    contact: ["contact", "contact name", "rep"],
    email: ["email", "e-mail"],
    amount: ["amount", "rate", "price", "cost", "value"],
    expiry: ["expiry", "expiry date", "expires", "valid until"],
    category: ["category", "type"],
    serial: ["serial", "serial number", "serial #"],
    status: ["status"],
    location: ["location", "site"],
    calibrationDue: ["calibrationdue", "calibration due", "calibration"],
    maintenanceDue: ["maintenancedue", "maintenance due", "maintenance", "service due"],
    assignedTo: ["assignedto", "assigned to", "assigned", "owner"],
  };
  const normHeader = (h) => str(h).toLowerCase().replace(/[_\s]+/g, " ").trim();
  function pickField(row, field) {
    const aliases = (FIELD_ALIASES[field] || [field]).map(normHeader);
    for (const key of Object.keys(row || {}))
      if (aliases.includes(normHeader(key)) && str(row[key]) !== "") return str(row[key]);
    return "";
  }
  // mapCsvToRecords(textOrParsed, target, {oppId, projectId, delimiter})
  // -> {target, kind, records:[{kind,opp_id,project_id,title,status,data}],
  //     errors:[{row,field,message}], warnings, validCount, errorCount}
  // Rows with errors are excluded from records and reported by row number.
  function mapCsvToRecords(input, target, opts) {
    opts = opts || {};
    const spec = IMPORT_TARGETS[target];
    if (!spec) return { target, kind: "", records: [], validCount: 0, errorCount: 1,
      errors: [{ row: 0, field: "target", message: "Unknown import target: " + target }], warnings: [] };
    const parsed = typeof input === "string" ? parseCsv(input, opts) : (input || { rows: [], errors: [] });
    const errors = [...(parsed.errors || [])], warnings = [], records = [];
    if (spec.scope === "opp" && !opts.oppId)
      warnings.push("No bid selected — records will have no opp_id until the coordinator assigns one.");
    const reqNum = (row, field, rowNo, label) => {
      const raw = pickField(row, field), n = parseNumber(raw);
      if (raw === "" || n === null) { errors.push({ row: rowNo, field, message: `Row ${rowNo}: ${label} must be a number (got "${raw || "blank"}").` }); return null; }
      return n;
    };
    const optNum = (row, field, rowNo, label) => {
      const raw = pickField(row, field);
      if (raw === "") return 0;
      const n = parseNumber(raw);
      if (n === null) { errors.push({ row: rowNo, field, message: `Row ${rowNo}: ${label} must be a number (got "${raw}").` }); return null; }
      return n;
    };
    (parsed.rows || []).forEach((row, idx) => {
      const rowNo = idx + 1, before = errors.length;
      let data = null;
      if (target === "takeoff" || target === "estimate") {
        const item = pickField(row, "item");
        if (!item) errors.push({ row: rowNo, field: "item", message: `Row ${rowNo}: item is required.` });
        const qty = reqNum(row, "qty", rowNo, "qty");
        if (qty !== null && qty < 0) errors.push({ row: rowNo, field: "qty", message: `Row ${rowNo}: qty cannot be negative.` });
        data = { item, title: item, qty, unit: pickField(row, "unit") || "EA" };
        if (target === "takeoff") { data.source = pickField(row, "source"); data.notes = pickField(row, "notes"); }
        else {
          data.unitCost = reqNum(row, "unitCost", rowNo, "unit cost");
          data.wastePct = optNum(row, "wastePct", rowNo, "waste %");
          data.approved = parseBool(pickField(row, "approved")); // default false: estimator approves
        }
      } else if (target === "equipment") {
        data = normalizeEquipment({ name: pickField(row, "name"), category: pickField(row, "category"),
          serial: pickField(row, "serial"), status: pickField(row, "status"), location: pickField(row, "location"),
          calibrationDue: pickField(row, "calibrationDue"), maintenanceDue: pickField(row, "maintenanceDue"),
          assignedTo: pickField(row, "assignedTo") });
        for (const e of validateEquipment(data).errors) errors.push({ row: rowNo, field: e.field, message: `Row ${rowNo}: ${e.message}` });
      } else {
        const name = pickField(row, "name");
        if (!name) errors.push({ row: rowNo, field: "name", message: `Row ${rowNo}: name is required.` });
        if (target === "supplier") data = { name, title: name, contact: pickField(row, "contact"), email: pickField(row, "email"), notes: pickField(row, "notes") };
        else if (target === "product") data = { name, title: name, unit: pickField(row, "unit") || "EA", notes: pickField(row, "notes") };
        else if (target === "rate") data = { name, title: name, unit: pickField(row, "unit") || "EA", amount: reqNum(row, "amount", rowNo, "amount") };
        else if (target === "standard") data = { title: name, name, notes: pickField(row, "notes") };
        else if (target === "certification") {
          const expiry = pickField(row, "expiry");
          if (expiry && !isValidDateISO(expiry)) errors.push({ row: rowNo, field: "expiry", message: `Row ${rowNo}: expiry must be YYYY-MM-DD.` });
          data = { title: name, name, expiry };
        }
      }
      if (data && errors.length === before)
        records.push({ kind: spec.kind, opp_id: spec.scope === "opp" ? (opts.oppId || null) : null,
          project_id: opts.projectId || null, title: data.title || data.name || data.item || spec.kind,
          status: data.status || "", data });
    });
    return { target, kind: spec.kind, records, errors, warnings,
      validCount: records.length, errorCount: errors.length, headers: parsed.headers || [] };
  }
  const previewCsvImport = mapCsvToRecords;

  const KNOWN_KINDS = ["opportunity", "project", "document", "ai_finding", "takeoff_line",
    "estimate_line", "quote", "schedule_task", "submittal", "change_order", "sov_line",
    "job_cost", "safety_item", "supplier", "product", "rate", "standard", "certification",
    "template", "automation_rule", "alert", "task", "intake_form", "intake_submission", "equipment"];
  // validateJsonImport(textOrObject) — checks an ESTIMATOR HUB backup shape
  // WITHOUT applying it. Unknown kinds warn (forward compatibility).
  function validateJsonImport(input) {
    let parsed = input;
    if (typeof input === "string") {
      try { parsed = JSON.parse(input); }
      catch (e) { return { ok: false, errors: [{ message: "Not valid JSON: " + e.message }], warnings: [], records: [], countsByKind: {} }; }
    }
    const errors = [], warnings = [];
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      return { ok: false, errors: [{ message: "Backup must be a JSON object with a records array." }], warnings, records: [], countsByKind: {} };
    if (!Array.isArray(parsed.records)) errors.push({ message: "Backup has no records array — not an ESTIMATOR HUB backup." });
    const records = Array.isArray(parsed.records) ? parsed.records : [];
    const countsByKind = {}, ids = new Set();
    records.forEach((r, i) => {
      if (!r || typeof r !== "object") { errors.push({ index: i, message: `Record ${i + 1} is not an object.` }); return; }
      if (!str(r.kind)) errors.push({ index: i, message: `Record ${i + 1} has no kind.` });
      else {
        countsByKind[r.kind] = (countsByKind[r.kind] || 0) + 1;
        if (!KNOWN_KINDS.includes(r.kind)) warnings.push({ index: i, message: `Record ${i + 1} has unknown kind "${r.kind}" (kept as-is if imported).` });
      }
      if (!r.data || typeof r.data !== "object" || Array.isArray(r.data))
        errors.push({ index: i, message: `Record ${i + 1} (${r.kind || "?"}) has no data object.` });
      if (r.id) { if (ids.has(r.id)) errors.push({ index: i, message: `Duplicate record id "${r.id}".` }); ids.add(r.id); }
      else warnings.push({ index: i, message: `Record ${i + 1} (${r.kind || "?"}) has no id.` });
    });
    if (parsed.settings && typeof parsed.settings === "object") {
      for (const k of Object.keys(parsed.settings))
        if (/key|token|secret|password/i.test(k))
          warnings.push({ message: `Settings contain "${k}" — AI keys must never be in backups; it will not be imported by Phase 5.` });
    }
    return { ok: errors.length === 0, errors, warnings, records,
      countsByKind, auditCount: Array.isArray(parsed.audit) ? parsed.audit.length : 0,
      exportedAt: parsed.exportedAt || "" };
  }

  // =====================================================================
  // 7. RENDER HELPERS — HTML strings using the existing app classes
  //    (card / table / badge / muted / row / empty / notice). All user
  //    data is escaped. wire(container, ctx) attaches behaviour.
  // =====================================================================
  const ctxDb = (ctx) => (ctx && ctx.db) || ctx || { records: [] };
  const optionsHtml = (values, selected, labels) => values.map((v) =>
    `<option value="${esc(v)}" ${v === selected ? "selected" : ""}>${esc((labels && labels[v]) || v)}</option>`).join("");
  const oppOptions = (db, selected) => byKindDb(db, "opportunity").map((o) =>
    `<option value="${esc(o.id)}" ${o.id === selected ? "selected" : ""}>${esc(titleOf(o))}</option>`).join("");
  const projOptions = (db, selected) => byKindDb(db, "project").map((p) =>
    `<option value="${esc(p.id)}" ${p.id === selected ? "selected" : ""}>${esc(titleOf(p))}</option>`).join("");

  function renderAlerts(alerts) {
    if (!alerts || !alerts.length)
      return `<div class="empty">No alerts right now. Rules are evaluated locally — nothing is sent anywhere.</div>`;
    return `<table><tr><th>Alert (in-app only)</th><th>Rule</th><th>Due</th><th>Action</th></tr>
      ${alerts.map((a) => `<tr><td><span class="badge ${a.severity === "overdue" ? "bad" : a.severity === "urgent" ? "warn" : ""}">${esc(a.severity)}</span>
        <b>${esc(a.title)}</b><div class="muted">${esc(a.message)}</div></td>
        <td>${esc(a.ruleName)}</td><td>${esc(a.dueDate || "—")}</td>
        <td>${esc(a.action === "create_task" ? "Create task" : "Create alert")}</td></tr>`).join("")}</table>`;
  }

  function renderAutomations(ctx) {
    const db = ctxDb(ctx), rules = byKindDb(db, "automation_rule");
    const alerts = evaluateAutomations(db, todayISO(ctx));
    return `<h2 style="margin-top:0">Automations</h2>
      <div class="notice">Local rules only: they create <b>in-app alerts or tasks</b> on this machine.
      <b>Nothing is emailed or sent anywhere automatically.</b></div>
      <div class="card"><h3>${ctx && ctx._p5EditRule ? "Edit rule" : "New rule"}</h3>
      <form data-p5-form="rule">
        <input type="hidden" name="id" value="${esc((ctx && ctx._p5EditRule) || "")}">
        <label>Rule name *</label><input name="name" required value="${esc((ctx && ctx._p5RuleDraft && ctx._p5RuleDraft.name) || "")}">
        <label>Trigger</label><select name="trigger">${optionsHtml(TRIGGERS, ctx && ctx._p5RuleDraft && ctx._p5RuleDraft.trigger, TRIGGER_LABELS)}</select>
        <label>Days</label><input name="days" type="number" min="0" value="${esc((ctx && ctx._p5RuleDraft && ctx._p5RuleDraft.days) ?? 7)}">
        <label>Action (in-app only)</label><select name="action">
          <option value="create_alert">Create in-app alert</option><option value="create_task">Create in-app task</option></select>
        <label><input type="checkbox" name="enabled" checked style="width:auto"> Enabled</label>
        <div class="row" style="margin-top:12px"><button class="primary" type="submit">Save rule</button></div>
      </form></div>
      <h3>Rules (${rules.length})</h3>
      ${rules.length ? `<table><tr><th>Name</th><th>Trigger</th><th>Days</th><th>Action</th><th>Enabled</th><th></th></tr>
        ${rules.map((r) => { const d = normalizeRule(r); return `<tr><td><b>${esc(d.name)}</b></td>
          <td>${esc(TRIGGER_LABELS[d.trigger])}</td><td>${esc(d.days)}</td>
          <td>${esc(d.action === "create_task" ? "In-app task" : "In-app alert")}</td>
          <td>${d.enabled ? "Yes" : "No"}</td>
          <td class="row"><button class="small" data-p5="edit-rule" data-id="${esc(r.id)}">Edit</button>
          <button class="small" data-p5="toggle-rule" data-id="${esc(r.id)}">${d.enabled ? "Disable" : "Enable"}</button>
          <button class="small danger" data-p5="delete-rule" data-id="${esc(r.id)}">Delete</button></td></tr>`; }).join("")}</table>`
        : `<div class="empty">No automation rules yet. Starts empty — add your first rule above.</div>`}
      <div class="row" style="margin-top:16px"><h3 style="margin:0">Current alerts (${alerts.length})</h3>
        <div class="spacer"></div>
        <button data-p5="materialize-alerts" ${alerts.length ? "" : "disabled"}>Create in-app alerts/tasks (${alerts.length})</button></div>
      <p class="muted">Creating alerts/tasks only adds local records; duplicates are skipped by dedupe key. Nothing external is sent.</p>
      <div data-p5-alerts>${renderAlerts(alerts)}</div>`;
  }

  function renderTemplates(ctx) {
    const db = ctxDb(ctx), items = byKindDb(db, "template");
    const draft = (ctx && ctx._p5TemplateDraft) || {};
    return `<h2 style="margin-top:0">Templates</h2>
      <p class="muted">Proposal / email / RFI / checklist templates with <code>{{placeholders}}</code>.
      Starts empty — no company data is pre-filled. Rendering only previews/copies text; nothing is sent.</p>
      <div class="card"><h3>${ctx && ctx._p5EditTemplate ? "Edit template" : "New template"}</h3>
      <form data-p5-form="template">
        <input type="hidden" name="id" value="${esc((ctx && ctx._p5EditTemplate) || "")}">
        <label>Template name *</label><input name="name" required value="${esc(draft.name || "")}">
        <label>Type</label><select name="type">${optionsHtml(TEMPLATE_TYPES, draft.type)}</select>
        <label>Body (use {{placeholders}})</label><textarea name="body" rows="8">${esc(draft.body || "")}</textarea>
        <div class="row" style="margin-top:12px"><button class="primary" type="submit">Save template</button>
        <button type="button" data-p5="add-example-templates">Add 2 EXAMPLE templates (deletable)</button></div>
      </form>
      <p class="muted">Placeholders: ${PLACEHOLDER_HELP.map(([k, v]) => `<code>{{${esc(k)}}}</code> ${esc(v)}`).join(" · ")}</p></div>
      <h3>Your templates (${items.length})</h3>
      ${items.length ? items.map((r) => { const t = normalizeTemplate(r); return `<div class="card" style="margin-bottom:10px">
        <div class="row"><b>${esc(t.name)}</b><span class="badge">${esc(t.type)}</span>
        ${t.example ? `<span class="badge warn">EXAMPLE</span>` : ""}
        <span class="muted">${extractPlaceholders(t.body).map((p) => `{{${esc(p)}}}`).join(" ") || "no placeholders"}</span>
        <div class="spacer"></div>
        <button class="small" data-p5="preview-template" data-id="${esc(r.id)}">Preview</button>
        <button class="small" data-p5="copy-template" data-id="${esc(r.id)}">Copy rendered</button>
        <button class="small" data-p5="edit-template" data-id="${esc(r.id)}">Edit</button>
        <button class="small danger" data-p5="delete-template" data-id="${esc(r.id)}">Delete</button></div>
        <pre>${esc(t.body)}</pre><div data-p5-preview="${esc(r.id)}"></div></div>`; }).join("")
        : `<div class="empty">No templates yet.</div>`}`;
  }

  function renderIntake(ctx) {
    const db = ctxDb(ctx), forms = byKindDb(db, "intake_form"), subs = byKindDb(db, "intake_submission");
    const draft = (ctx && ctx._p5IntakeDraft) || {};
    return `<h2 style="margin-top:0">Intake forms</h2>
      <p class="muted">Local only. Submissions stay on this machine; converting one creates a
      <b>draft</b> opportunity for your review — never automatically.</p>
      <div class="card"><h3>${ctx && ctx._p5EditIntake ? "Edit form" : "New intake form"}</h3>
      <form data-p5-form="intake-form">
        <input type="hidden" name="id" value="${esc((ctx && ctx._p5EditIntake) || "")}">
        <label>Form name *</label><input name="name" required value="${esc(draft.name || "")}">
        <label>Fields — one per line: Label | type | required | options | mapsTo</label>
        <textarea name="fields" rows="6" placeholder="Project name | text | required |  | title&#10;Client / GC | text |  |  | client&#10;Closing date | date |  |  | closing&#10;Scope notes | textarea |  |  | notes">${esc(draft.fieldsText || "")}</textarea>
        <p class="muted">Types: ${FIELD_TYPES.join(", ")}. mapsTo: ${MAPS_TO.join(", ")} (optional — inferred from the label when blank).</p>
        <div class="row" style="margin-top:12px"><button class="primary" type="submit">Save form</button></div>
      </form></div>
      <h3>Forms (${forms.length})</h3>
      ${forms.length ? forms.map((r) => { const f = normalizeIntakeForm(r); return `<div class="card" style="margin-bottom:10px">
        <div class="row"><b>${esc(f.name)}</b><span class="muted">${f.fields.length} field(s)</span><div class="spacer"></div>
        <button class="small" data-p5="edit-intake" data-id="${esc(r.id)}">Edit</button>
        <button class="small danger" data-p5="delete-intake" data-id="${esc(r.id)}">Delete</button></div>
        <form data-p5-form="intake-submit" data-form-id="${esc(r.id)}">
          ${f.fields.map((fld) => `<label>${esc(fld.label)}${fld.required ? " *" : ""}</label>` +
            (fld.type === "textarea" ? `<textarea name="${esc(fld.id)}" rows="3"></textarea>`
              : fld.type === "select" ? `<select name="${esc(fld.id)}"><option value=""></option>${optionsHtml(fld.options)}</select>`
              : fld.type === "checkbox" ? `<input type="checkbox" name="${esc(fld.id)}" style="width:auto">`
              : `<input name="${esc(fld.id)}" type="${esc(fld.type)}">`)).join("")}
          <div class="row" style="margin-top:12px"><button class="primary" type="submit">Save submission (local)</button></div>
          <p class="muted" data-p5-errors></p>
        </form></div>`; }).join("")
        : `<div class="empty">No intake forms yet.</div>`}
      <h3>Submissions (${subs.length})</h3>
      ${renderSubmissions(ctx)}`;
  }

  function renderSubmissions(ctx) {
    const db = ctxDb(ctx), subs = byKindDb(db, "intake_submission");
    if (!subs.length) return `<div class="empty">No submissions yet.</div>`;
    return `<table><tr><th>Submission</th><th>Form</th><th>Status</th><th>Values</th><th></th></tr>
      ${subs.map((r) => { const d = unwrap(r); return `<tr><td><b>${esc(titleOf(r))}</b></td>
        <td>${esc(d.formName || "")}</td><td><span class="badge ${d.status === "Converted" ? "ok" : "warn"}">${esc(d.status || "New")}</span></td>
        <td class="muted">${esc(Object.entries(d.values || {}).filter(([, v]) => v !== "" && v !== false)
          .map(([k, v]) => `${k}: ${v === true ? "yes" : v}`).join(" · "))}</td>
        <td class="row">${d.status === "Converted" ? "" : `<button class="small" data-p5="convert-submission" data-id="${esc(r.id)}">Create draft bid</button>`}
        <button class="small danger" data-p5="delete-submission" data-id="${esc(r.id)}">Delete</button></td></tr>`; }).join("")}</table>`;
  }

  function renderEquipment(ctx) {
    const db = ctxDb(ctx), items = byKindDb(db, "equipment"), day = todayISO(ctx);
    const draft = (ctx && ctx._p5EquipmentDraft) || {};
    const due = equipmentDueList(items, day);
    return `<h2 style="margin-top:0">Equipment</h2>
      <p class="muted">Tools and instruments with calibration / maintenance due dates. Starts empty.</p>
      ${due.length ? `<div class="notice">${due.length} item(s) overdue or due within 30 days: ${due.map((x) =>
        `${esc(x.item.name)} (${esc(x.due.state)}, ${esc(x.due.nextDue)})`).join("; ")}</div>` : ""}
      <div class="card"><h3>${ctx && ctx._p5EditEquipment ? "Edit equipment" : "Add equipment"}</h3>
      <form data-p5-form="equipment">
        <input type="hidden" name="id" value="${esc((ctx && ctx._p5EditEquipment) || "")}">
        <label>Name *</label><input name="name" required value="${esc(draft.name || "")}">
        <label>Category</label><input name="category" value="${esc(draft.category || "")}">
        <label>Serial</label><input name="serial" value="${esc(draft.serial || "")}">
        <label>Status</label><select name="status">${optionsHtml(EQUIPMENT_STATUSES, draft.status)}</select>
        <label>Location</label><input name="location" value="${esc(draft.location || "")}">
        <label>Assigned to</label><input name="assignedTo" value="${esc(draft.assignedTo || "")}">
        <label>Calibration due</label><input name="calibrationDue" type="date" value="${esc(draft.calibrationDue || "")}">
        <label>Maintenance due</label><input name="maintenanceDue" type="date" value="${esc(draft.maintenanceDue || "")}">
        <div class="row" style="margin-top:12px"><button class="primary" type="submit">Save equipment</button></div>
      </form></div>
      <h3>Equipment (${items.length})</h3>
      ${renderEquipmentTable(items, day)}`;
  }
  function renderEquipmentTable(items, today) {
    const day = str(today || new Date().toISOString().slice(0, 10)).slice(0, 10);
    if (!items || !items.length) return `<div class="empty">No equipment yet.</div>`;
    return `<table><tr><th>Name</th><th>Category</th><th>Serial</th><th>Status</th><th>Location</th>
      <th>Assigned</th><th>Calibration due</th><th>Maintenance due</th><th>Due</th><th></th></tr>
      ${items.map((r) => { const d = normalizeEquipment(r), due = equipmentDueStatus(r, day);
        return `<tr><td><b>${esc(d.name)}</b></td><td>${esc(d.category)}</td><td>${esc(d.serial)}</td>
        <td>${esc(d.status)}</td><td>${esc(d.location)}</td><td>${esc(d.assignedTo)}</td>
        <td>${esc(d.calibrationDue || "—")}</td><td>${esc(d.maintenanceDue || "—")}</td>
        <td><span class="badge ${due.state === "overdue" ? "bad" : due.state === "due-soon" ? "warn" : due.state === "ok" ? "ok" : ""}">${esc(due.state)}${due.nextDue ? " " + esc(due.nextDue) : ""}</span></td>
        <td class="row"><button class="small" data-p5="edit-equipment" data-id="${esc(recId(r))}">Edit</button>
        <button class="small danger" data-p5="delete-equipment" data-id="${esc(recId(r))}">Delete</button></td></tr>`; }).join("")}</table>`;
  }

  function renderReports(ctx) {
    const db = ctxDb(ctx);
    return `<h2 style="margin-top:0">Reports &amp; exports</h2>
      <p class="muted">Printable reports open in a new window with a Print button (inline CSS, works offline).
      CSV files download locally. Nothing is emailed or submitted.</p>
      <div class="card"><h3>Bid reports</h3>
        <label>Bid</label><select data-p5-report-opp>${oppOptions(db) || `<option value="">(no bids yet)</option>`}</select>
        <div class="row" style="margin-top:12px">
          <button data-p5="report" data-report="bidSummary">Bid summary (print)</button>
          <button data-p5="report" data-report="estimate">Estimate (print)</button>
          <button data-p5="report" data-report="proposal">Proposal draft (print)</button>
          <button data-p5="csv" data-csv="estimate">Estimate CSV</button>
          <button data-p5="csv" data-csv="takeoff">Takeoff CSV</button>
          <button data-p5="csv" data-csv="quotes">Quotes CSV</button>
        </div></div>
      <div class="card" style="margin-top:14px"><h3>Project reports</h3>
        <label>Project</label><select data-p5-report-project>${projOptions(db) || `<option value="">(no projects yet)</option>`}</select>
        <div class="row" style="margin-top:12px">
          <button data-p5="report" data-report="projectStatus">Project status (print)</button>
          <button data-p5="csv" data-csv="jobCost">Job cost CSV</button>
          <button data-p5="csv" data-csv="schedule">Schedule CSV</button>
        </div></div>
      <div class="card" style="margin-top:14px"><h3>Library lists</h3>
        <label>Library</label><select data-p5-report-library>${optionsHtml(LIBRARY_KINDS, "supplier")}</select>
        <div class="row" style="margin-top:12px">
          <button data-p5="report" data-report="library">Library list (print)</button>
          <button data-p5="csv" data-csv="library">Library CSV</button>
        </div></div>`;
  }

  function renderImport(ctx) {
    const db = ctxDb(ctx);
    return `<h2 style="margin-top:0">Bulk import</h2>
      <p class="muted">Paste CSV (quoted fields supported) or load a local file, preview validation
      errors first, then import the valid rows. Everything stays on this machine; imported estimate
      lines start <b>unapproved</b> unless the CSV says approved.</p>
      <div class="card">
        <label>Import into</label><select data-p5-import-target>
          ${Object.entries(IMPORT_TARGETS).map(([k, v]) => `<option value="${esc(k)}">${esc(v.label)}</option>`).join("")}</select>
        <label>Bid (for takeoff / estimate lines)</label>
        <select data-p5-import-opp>${oppOptions(db) || `<option value="">(no bids yet)</option>`}</select>
        <label>CSV file (local)</label><input type="file" data-p5-import-file accept=".csv,text/csv,text/plain" style="width:auto">
        <label>…or paste CSV</label><textarea data-p5-import-text rows="8"
          placeholder="item,qty,unit,unitCost,wastePct&#10;&quot;Cabinet, base&quot;,4,EA,850,5"></textarea>
        <div class="row" style="margin-top:12px"><button class="primary" data-p5="preview-import">Preview import</button></div>
        <div data-p5-import-preview></div>
      </div>
      <div class="card" style="margin-top:14px"><h3>Validate a JSON backup</h3>
        <p class="muted">Checks the backup shape only — Phase 5 never replaces your data.
        Use Manage → Data &amp; backup to restore.</p>
        <textarea data-p5-json-text rows="5" placeholder='{"records":[...]}'></textarea>
        <div class="row" style="margin-top:12px"><button data-p5="validate-json">Validate JSON</button></div>
        <div data-p5-json-result></div>
      </div>`;
  }

  const SECTIONS = { automations: renderAutomations, reports: renderReports, templates: renderTemplates,
    intake: renderIntake, equipment: renderEquipment, import: renderImport };
  function renderSection(ctx, section) {
    return (SECTIONS[section] || renderAutomations)(ctx || {});
  }

  // =====================================================================
  // 8. WIRE — attach behaviour inside a container the coordinator rendered
  //    with render.section(ctx, name). Uses ctx helpers when provided
  //    (addRecord/updateRecord/deleteRecord/audit/render from app.js);
  //    falls back to mutating ctx.db.records directly.
  // =====================================================================
  function wire(container, ctx) {
    if (!container || typeof container.querySelectorAll !== "function") return;
    ctx = ctx || {};
    const db = ctxDb(ctx);
    const rerender = () => {
      if (typeof ctx.render === "function") ctx.render();
      else if (typeof ctx.rerender === "function") ctx.rerender();
      else if (ctx._p5Section) { container.innerHTML = renderSection(ctx, ctx._p5Section); wire(container, ctx); }
    };
    const find = (id) => recordsOf(db).find((r) => r.id === id);
    const add = (kind, data, oppId, projectId) => {
      if (typeof ctx.addRecord === "function") return ctx.addRecord(kind, data, oppId || null, projectId || null);
      const r = { id: (ctx.uid ? ctx.uid() : Math.random().toString(36).slice(2, 10) + Date.now().toString(36)),
        kind, opp_id: oppId || null, project_id: projectId || null,
        title: data.title || data.name || kind, status: data.status || "", data,
        created_at: new Date().toISOString(), updated_at: new Date().toISOString() };
      db.records.push(r);
      if (typeof ctx.audit === "function") ctx.audit("create", `${kind}: ${r.title}`);
      return r;
    };
    const update = (rec, patch) => {
      if (!rec) return;
      if (typeof ctx.updateRecord === "function") ctx.updateRecord(rec, patch);
      else { Object.assign(rec.data, patch); rec.title = rec.data.title || rec.data.name || rec.title;
        rec.status = rec.data.status || rec.status; rec.updated_at = new Date().toISOString();
        if (typeof ctx.audit === "function") ctx.audit("update", `${rec.kind}: ${rec.title}`); }
    };
    const remove = (rec) => {
      if (!rec) return;
      if (typeof ctx.deleteRecord === "function") ctx.deleteRecord(rec);
      else { db.records = db.records.filter((x) => x.id !== rec.id);
        if (typeof ctx.audit === "function") ctx.audit("delete", `${rec.kind}: ${rec.title}`); }
    };
    const confirmDo = (msg) => typeof ctx.confirm === "function" ? ctx.confirm(msg)
      : typeof confirm === "function" ? confirm(msg) : true;
    const download = (filename, content, mime) => {
      if (typeof ctx.download === "function") return ctx.download(filename, content, mime);
      const blob = new Blob([content], { type: mime || "text/plain" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob); a.download = filename; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    };
    const openPrint = (html, filename) => {
      if (typeof ctx.openPrint === "function") return ctx.openPrint(html);
      const w = typeof window !== "undefined" && window.open ? window.open("", "_blank") : null;
      if (w && w.document) { w.document.open(); w.document.write(html); w.document.close(); w.focus(); }
      else download(filename || "report.html", html, "text/html");
    };
    const formValues = (form) => {
      const vals = {};
      form.querySelectorAll("input,select,textarea").forEach((el) => {
        if (!el.name) return;
        vals[el.name] = el.type === "checkbox" ? !!el.checked : el.value;
      });
      return vals;
    };

    container.querySelectorAll("form[data-p5-form]").forEach((form) => {
      form.addEventListener("submit", (e) => {
        e.preventDefault();
        const kind = form.getAttribute("data-p5-form"), v = formValues(form);
        if (kind === "rule") {
          const { ok, errors, rule } = validateRule(v);
          if (!ok) { alert(errors.map((x) => x.message).join("\n")); return; }
          if (v.id && find(v.id)) update(find(v.id), rule); else add("automation_rule", rule);
          ctx._p5EditRule = ""; ctx._p5RuleDraft = null;
        } else if (kind === "template") {
          const { ok, errors, template } = validateTemplate(v);
          if (!ok) { alert(errors.map((x) => x.message).join("\n")); return; }
          if (v.id && find(v.id)) update(find(v.id), template); else add("template", template);
          ctx._p5EditTemplate = ""; ctx._p5TemplateDraft = null;
        } else if (kind === "intake-form") {
          const fields = parseFieldSpec(v.fields);
          const { ok, errors, form: f } = validateIntakeForm({ name: v.name, fields });
          if (!ok) { alert(errors.map((x) => x.message).join("\n")); return; }
          if (v.id && find(v.id)) update(find(v.id), f); else add("intake_form", f);
          ctx._p5EditIntake = ""; ctx._p5IntakeDraft = null;
        } else if (kind === "intake-submit") {
          const formRec = find(form.getAttribute("data-form-id"));
          if (!formRec) return;
          const f = normalizeIntakeForm(formRec);
          const { ok, errors, values } = validateSubmission(f, v);
          const errEl = form.querySelector("[data-p5-errors]");
          if (!ok) { if (errEl) errEl.textContent = errors.map((x) => x.message).join(" "); return; }
          add("intake_submission", { title: `Submission — ${f.name}`, formId: formRec.id,
            formName: f.name, values, status: "New" });
        } else if (kind === "equipment") {
          const { ok, errors, item } = validateEquipment(v);
          if (!ok) { alert(errors.map((x) => x.message).join("\n")); return; }
          if (v.id && find(v.id)) update(find(v.id), item); else add("equipment", item);
          ctx._p5EditEquipment = ""; ctx._p5EquipmentDraft = null;
        }
        rerender();
      });
    });

    let lastPreview = null;
    const fileInput = container.querySelector("[data-p5-import-file]");
    if (fileInput) fileInput.addEventListener("change", () => {
      const file = fileInput.files && fileInput.files[0];
      if (!file) return;
      file.text().then((text) => {
        const ta = container.querySelector("[data-p5-import-text]");
        if (ta) ta.value = text;
      }).catch(() => alert("Could not read that file."));
    });

    container.querySelectorAll("[data-p5]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const action = btn.getAttribute("data-p5"), id = btn.getAttribute("data-id"), rec = id ? find(id) : null;
        if (action === "delete-rule" || action === "delete-template" || action === "delete-intake" ||
            action === "delete-submission" || action === "delete-equipment") {
          if (rec && confirmDo(`Delete "${titleOf(rec)}"?`)) { remove(rec); rerender(); }
        } else if (action === "toggle-rule" && rec) {
          update(rec, { enabled: !normalizeRule(rec).enabled }); rerender();
        } else if (action === "edit-rule" && rec) {
          ctx._p5EditRule = rec.id; ctx._p5RuleDraft = normalizeRule(rec); rerender();
        } else if (action === "materialize-alerts") {
          const alerts = evaluateAutomations(db, todayISO(ctx));
          const plan = planAlertRecords(alerts, recordsOf(db));
          for (const p of plan.toCreate) add(p.kind, p.data, p.opp_id, p.project_id);
          alert(plan.toCreate.length
            ? `Created ${plan.toCreate.length} in-app alert(s)/task(s). ${plan.skipped.length} duplicate(s) skipped. Nothing was sent anywhere.`
            : "No new alerts — all current alerts already exist in-app. Nothing was sent anywhere.");
          rerender();
        } else if (action === "add-example-templates") {
          for (const t of EXAMPLE_TEMPLATES) add("template", { ...t });
          rerender();
        } else if (action === "edit-template" && rec) {
          ctx._p5EditTemplate = rec.id; ctx._p5TemplateDraft = normalizeTemplate(rec); rerender();
        } else if ((action === "preview-template" || action === "copy-template") && rec) {
          const t = normalizeTemplate(rec);
          const firstOpp = byKindDb(db, "opportunity")[0];
          const vars = firstOpp ? templateVarsForOpp(db, firstOpp.id, ctx) : { date: todayISO(ctx) };
          const rendered = renderTemplate(t.body, vars);
          const missing = missingPlaceholders(t.body, vars);
          if (action === "copy-template") {
            if (typeof navigator !== "undefined" && navigator.clipboard) navigator.clipboard.writeText(rendered);
            btn.textContent = "Copied ✓";
          } else {
            const el = container.querySelector(`[data-p5-preview="${rec.id}"]`);
            if (el) el.innerHTML = `<p class="muted">Preview${firstOpp ? " using bid " + esc(titleOf(firstOpp)) : ""}` +
              `${missing.length ? ` · missing: ${missing.map((m) => `{{${esc(m)}}}`).join(" ")}` : ""} — preview only, nothing sent.</p><pre>${esc(rendered)}</pre>`;
          }
        } else if (action === "edit-intake" && rec) {
          const f = normalizeIntakeForm(rec);
          ctx._p5EditIntake = rec.id;
          ctx._p5IntakeDraft = { name: f.name, fieldsText: fieldSpecText(f.fields) };
          rerender();
        } else if (action === "convert-submission" && rec) {
          const d = unwrap(rec);
          const formRec = find(d.formId);
          const oppData = submissionToOpportunity(formRec || { name: d.formName, fields: [] },
            { id: rec.id, values: d.values || {} });
          if (!confirmDo(`Create a DRAFT bid "${oppData.title}" from this submission? You review and edit it in Bids.`)) return;
          // bidStart omitted on purpose: app.js supplies its default checklist.
          const opp = add("opportunity", { ...oppData, markups: { contingencyPct: 0, overheadPct: 0, profitPct: 0, taxPct: 13 } });
          update(rec, { status: "Converted", convertedOppId: opp.id });
          rerender();
        } else if (action === "edit-equipment" && rec) {
          ctx._p5EditEquipment = rec.id; ctx._p5EquipmentDraft = normalizeEquipment(rec); rerender();
        } else if (action === "report") {
          const which = btn.getAttribute("data-report");
          const oppSel = container.querySelector("[data-p5-report-opp]");
          const projSel = container.querySelector("[data-p5-report-project]");
          const libSel = container.querySelector("[data-p5-report-library]");
          const base = { db, today: todayISO(ctx), estimateTotals: ctx.estimateTotals,
            sovTotals: ctx.sovTotals, jobCostTotals: ctx.jobCostTotals, changeOrderTotals: ctx.changeOrderTotals };
          const html = which === "bidSummary" ? bidSummaryReport({ ...base, oppId: oppSel && oppSel.value })
            : which === "estimate" ? estimateReport({ ...base, oppId: oppSel && oppSel.value })
            : which === "proposal" ? proposalReport({ ...base, oppId: oppSel && oppSel.value })
            : which === "projectStatus" ? projectStatusReport({ ...base, projectId: projSel && projSel.value })
            : libraryListReport({ ...base, kind: (libSel && libSel.value) || "supplier" });
          openPrint(html, `${which}-report.html`);
        } else if (action === "csv") {
          const which = btn.getAttribute("data-csv");
          const oppSel = container.querySelector("[data-p5-report-opp]");
          const projSel = container.querySelector("[data-p5-report-project]");
          const libSel = container.querySelector("[data-p5-report-library]");
          const oppId = oppSel && oppSel.value, projectId = projSel && projSel.value;
          const csv = which === "estimate" ? estimateLinesCsv({ db, opp_id: oppId })
            : which === "takeoff" ? takeoffCsv({ db, opp_id: oppId })
            : which === "quotes" ? quotesCsv({ db, opp_id: oppId })
            : which === "jobCost" ? jobCostCsv({ db, project_id: projectId })
            : which === "schedule" ? scheduleCsv({ db, project_id: projectId })
            : libraryCsv({ db, kind: (libSel && libSel.value) || "supplier" });
          download(`estimator-hub-${which}.csv`, csv, "text/csv");
        } else if (action === "preview-import") {
          const target = container.querySelector("[data-p5-import-target]").value;
          const oppSel = container.querySelector("[data-p5-import-opp]");
          const text = container.querySelector("[data-p5-import-text]").value;
          lastPreview = mapCsvToRecords(text, target, { oppId: (oppSel && oppSel.value) || null });
          const el = container.querySelector("[data-p5-import-preview]");
          el.innerHTML = `<div class="notice">${lastPreview.validCount} valid row(s), ${lastPreview.errorCount} error(s).` +
            `${lastPreview.warnings.map((w) => " " + esc(w)).join("")} Nothing imported yet.</div>` +
            (lastPreview.errors.length ? `<pre>${esc(lastPreview.errors.map((e) => e.message).join("\n"))}</pre>` : "") +
            (lastPreview.records.length ? `<table><tr><th>Preview (first 20)</th><th>Data</th></tr>
              ${lastPreview.records.slice(0, 20).map((r) => `<tr><td><b>${esc(r.title)}</b></td>
              <td class="muted">${esc(Object.entries(r.data).map(([k, v]) => `${k}: ${v}`).join(" · "))}</td></tr>`).join("")}</table>
              <div class="row" style="margin-top:12px"><button class="primary" data-p5-do-import>
              Import ${lastPreview.validCount} valid row(s) locally</button></div>` : "");
          const doBtn = el.querySelector("[data-p5-do-import]");
          if (doBtn) doBtn.addEventListener("click", () => {
            if (!lastPreview || !confirmDo(`Import ${lastPreview.validCount} row(s) into this machine's data?`)) return;
            for (const r of lastPreview.records) add(r.kind, r.data, r.opp_id, r.project_id);
            lastPreview = null;
            alert("Import complete (local only). Nothing was sent anywhere.");
            rerender();
          });
        } else if (action === "validate-json") {
          const text = container.querySelector("[data-p5-json-text]").value;
          const res = validateJsonImport(text);
          const el = container.querySelector("[data-p5-json-result]");
          el.innerHTML = `<div class="notice">${res.ok ? "Valid backup shape." : "Problems found — do not restore this file."}
            ${Object.entries(res.countsByKind).map(([k, n]) => `${esc(k)}: ${n}`).join(" · ") || "No records."}
            ${res.auditCount ? ` · ${res.auditCount} audit entries` : ""}</div>` +
            (res.errors.length ? `<pre>${esc(res.errors.map((e) => e.message).join("\n"))}</pre>` : "") +
            (res.warnings.length ? `<pre>${esc(res.warnings.map((w) => "Warning: " + w.message).join("\n"))}</pre>` : "") +
            `<p class="muted">Validation only — your data was not changed.</p>`;
        }
      });
    });
  }

  // ---------- public API ----------
  const api = {
    version: "5.0.0",
    KINDS: ["automation_rule", "alert", "task", "template", "intake_form", "intake_submission", "equipment"],
    TRIGGERS, TRIGGER_LABELS, ACTIONS, TEMPLATE_TYPES, FIELD_TYPES, EQUIPMENT_STATUSES,
    IMPORT_TARGETS, LIBRARY_KINDS, PLACEHOLDER_HELP, EXAMPLE_TEMPLATES,
    utils: { esc, cad, num, unwrap, parseDateISO, isValidDateISO, diffDays, addDaysISO,
      localEstimateTotals, localSovTotals, localJobCostTotals, localChangeOrderTotals },
    automations: { normalizeRule, validateRule, evaluateAutomations, planAlertRecords },
    evaluateAutomations, planAlertRecords,
    reports: { printableHtml, bidSummary: bidSummaryReport, estimate: estimateReport,
      proposal: proposalReport, projectStatus: projectStatusReport, libraryList: libraryListReport },
    csv: { toCsv, csvCell, estimateLines: estimateLinesCsv, takeoff: takeoffCsv, quotes: quotesCsv,
      jobCost: jobCostCsv, schedule: scheduleCsv, library: libraryCsv },
    templates: { normalize: normalizeTemplate, validate: validateTemplate, extractPlaceholders,
      missingPlaceholders, render: renderTemplate, renderHtml: renderTemplateHtml, varsForOpp: templateVarsForOpp },
    renderTemplate, extractPlaceholders,
    intake: { normalizeForm: normalizeIntakeForm, validateForm: validateIntakeForm,
      parseFieldSpec, fieldSpecText, validateSubmission, submissionToOpportunity },
    validateSubmission, submissionToOpportunity,
    equipment: { normalize: normalizeEquipment, validate: validateEquipment,
      dueStatus: equipmentDueStatus, dueList: equipmentDueList },
    equipmentDueStatus,
    import: { parseCsv, parseNumber, mapCsvToRecords, previewCsvImport, validateJsonImport },
    parseCsv, mapCsvToRecords, validateJsonImport,
    render: { section: renderSection, automations: renderAutomations, alerts: renderAlerts,
      reports: renderReports, templates: renderTemplates, intake: renderIntake,
      submissions: renderSubmissions, equipment: renderEquipment,
      equipmentTable: renderEquipmentTable, importPanel: renderImport },
    wire, wirePhase5: wire,
  };
  const root = typeof window !== "undefined" ? window : globalThis;
  root.Phase5 = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})();
