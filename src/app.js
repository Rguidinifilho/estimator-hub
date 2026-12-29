// ESTIMATOR HUB — Windows all phases (1-5).
// Local-first: data lives on this machine only, in SQLite under %APPDATA%
// (Phase 2; legacy localStorage imported once). Export/import JSON backup
// retained. Starts empty. Nothing is emailed or submitted
// automatically. AI drafts; the estimator approves.
// AI rules: default No AI (free). Each user brings their own key, stored in
// Windows Credential Manager via Tauri commands (never in data/backups/logs),
// or Ollama local, or copy-prompt. No embedded keys, ever.
import { checkForUpdates, installUpdate } from "./updater.js";
import { changeOrderTotals, contractValue, sovTotals, jobCostTotals, scheduleSummary, submittalSummary } from "./project-math.js";

const DB_KEY = "estimator-hub-db-v1";
const P4 = window.Phase4 || null;
const P5 = window.Phase5 || null;
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
const now = () => new Date().toISOString();
const cad = (n) => new Intl.NumberFormat("en-CA", { style: "currency", currency: "CAD" }).format(Number(n) || 0);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function emptyDb() {
  return { version: 1, records: [], audit: [], settings: { company: "", logoDataUrl: "", aiMode: "none", aiProvider: "gemini", aiModel: "", ollamaUrl: "http://localhost:11434", ollamaModel: "", customEndpoint: "" } };
}
let db = emptyDb();
let storageInfo = { mode: "browser", schemaVersion: null, dbPath: "" };
let saveTimer = null;
function save() {
  if (storageInfo.mode === "sqlite") {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      tauriInvoke("db_save", { state: { records: db.records, audit: db.audit, settings: db.settings } })
        .catch((e) => console.error("db_save failed", e));
    }, 250);
  } else {
    try { localStorage.setItem(DB_KEY, JSON.stringify(db)); } catch {}
  }
}
async function initDb() {
  if (inTauri()) {
    try {
      const res = await tauriInvoke("db_load");
      storageInfo = { mode: "sqlite", schemaVersion: res.schemaVersion, dbPath: res.dbPath };
      if (res.state && Array.isArray(res.state.records) && !res.empty) {
        db = { version: 2, records: res.state.records, audit: res.state.audit || [],
               settings: { ...emptyDb().settings, ...(res.state.settings || {}) } };
        return;
      }
      // One-time import of Phase 1 localStorage data, if present.
      try {
        const legacy = JSON.parse(localStorage.getItem(DB_KEY));
        if (legacy && Array.isArray(legacy.records) && legacy.records.length) {
          db = { version: 2, records: legacy.records, audit: legacy.audit || [],
                 settings: { ...emptyDb().settings, ...(legacy.settings || {}) } };
          audit("import", `Imported ${legacy.records.length} records from Phase 1 local storage into SQLite`);
          save();
          return;
        }
      } catch {}
      if (res.state && res.state.settings && Object.keys(res.state.settings).length)
        db.settings = { ...db.settings, ...res.state.settings };
      return;
    } catch (e) { console.error("db_load failed, falling back to localStorage", e); }
  }
  try { db = JSON.parse(localStorage.getItem(DB_KEY)) || emptyDb(); } catch { db = emptyDb(); }
  if (!db.records) db = emptyDb();
  db.settings = { ...emptyDb().settings, ...(db.settings || {}) };
}
function audit(action, summary) { db.audit.unshift({ id: uid(), action, summary, at: now() }); db.audit = db.audit.slice(0, 500); }
function addRecord(kind, data, oppId = null, projectId = null) {
  const r = { id: uid(), kind, opp_id: oppId, project_id: projectId, title: data.title || data.name || kind, status: data.status || "", data, created_at: now(), updated_at: now() };
  db.records.push(r); audit("create", `${kind}: ${r.title}`); save(); return r;
}
function updateRecord(r, patch) { Object.assign(r.data, patch); r.title = r.data.title || r.data.name || r.title; r.status = r.data.status || r.status; r.updated_at = now(); audit("update", `${r.kind}: ${r.title}`); save(); }
function deleteRecord(r) { db.records = db.records.filter((x) => x.id !== r.id); audit("delete", `${r.kind}: ${r.title}`); save(); }
const byKind = (k) => db.records.filter((r) => r.kind === k);
const forOpp = (k, oppId) => db.records.filter((r) => r.kind === k && r.opp_id === oppId);
const forProject = (k, projectId) => db.records.filter((r) => r.kind === k && r.project_id === projectId);

// ---------- estimate math (deterministic) ----------
function estimateTotals(lines, mk) {
  let subtotal = 0;
  for (const l of lines) {
    const base = (Number(l.qty) || 0) * (Number(l.unitCost) || 0);
    subtotal += base * (1 + (Number(l.wastePct) || 0) / 100);
  }
  const contingency = subtotal * (mk.contingencyPct || 0) / 100;
  const overhead = (subtotal + contingency) * (mk.overheadPct || 0) / 100;
  const profit = (subtotal + contingency + overhead) * (mk.profitPct || 0) / 100;
  const beforeTax = subtotal + contingency + overhead + profit;
  const tax = beforeTax * (mk.taxPct || 0) / 100;
  return { subtotal, contingency, overhead, profit, beforeTax, tax, total: beforeTax + tax };
}

// ---------- AI (direct from this machine, user's own key) ----------
const inTauri = () => typeof window !== "undefined" && !!window.__TAURI_INTERNALS__;
async function tauriInvoke(cmd, args) {
  if (window.__TAURI__?.core?.invoke) return window.__TAURI__.core.invoke(cmd, args);
  throw new Error("Tauri bridge unavailable (browser preview).");
}
let sessionKey = ""; // browser-preview only; in the app the key lives in Credential Manager
async function aiKeyStatus(provider) {
  if (!inTauri()) return !!sessionKey;
  try { return await tauriInvoke("ai_key_status", { provider }); } catch { return false; }
}
async function callAi(prompt) {
  const s = db.settings;
  if (s.aiMode === "ollama") {
    const res = await fetch(`${s.ollamaUrl.replace(/\/$/, "")}/api/generate`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: s.ollamaModel || "llama3.1", prompt, stream: false }),
    });
    if (!res.ok) throw new Error(`Ollama HTTP ${res.status}`);
    return (await res.json()).response || "";
  }
  if (s.aiMode !== "byo") throw new Error("AI mode is not set to a provider. Choose one in Manage → Settings → AI, or use copy-prompt.");
  // In the desktop app the Rust side makes the call so the key never enters
  // the web layer. In browser preview, sessionKey is used transiently.
  if (inTauri()) return tauriInvoke("ai_call", { provider: s.aiProvider, model: s.aiModel || "", prompt });
  const key = sessionKey;
  if (!key) throw new Error("No API key saved for this session.");
  if (s.aiProvider === "gemini") {
    const model = s.aiModel || "gemini-2.0-flash";
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(key)}`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }),
    });
    if (!res.ok) throw new Error(`Gemini HTTP ${res.status}`);
    const j = await res.json();
    return j.candidates?.[0]?.content?.parts?.map((p) => p.text).join("") || "";
  }
  if (s.aiProvider === "anthropic") {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01", "anthropic-dangerous-direct-browser-access": "true" },
      body: JSON.stringify({ model: s.aiModel || "claude-sonnet-4-5", max_tokens: 2048, messages: [{ role: "user", content: prompt }] }),
    });
    if (!res.ok) throw new Error(`Anthropic HTTP ${res.status}`);
    const j = await res.json();
    return (j.content || []).map((c) => c.text || "").join("");
  }
  const res = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify({ model: s.aiModel || "gpt-4o-mini", messages: [{ role: "user", content: prompt }] }),
  });
  if (!res.ok) throw new Error(`OpenAI HTTP ${res.status}`);
  const j = await res.json();
  return j.choices?.[0]?.message?.content || "";
}
function localExtract(text) {
  const found = [];
  const grab = (label, re) => { const m = text.match(re); if (m) found.push({ label, value: m[0] }); };
  grab("Email", /[\w.+-]+@[\w-]+\.[\w.]+/);
  grab("Date", /\b\d{4}-\d{2}-\d{2}\b|\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]* \d{1,2},? \d{4}\b/i);
  grab("Money", /\$[\d,]+(?:\.\d{2})?/);
  grab("Section", /\b\d{2} \d{2} \d{2}\b/);
  return found;
}

// ---------- Phase 4/5 integration helpers ----------
function downloadFile(name, content, mime = "text/plain") {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mime });
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
function openPrint(html) {
  const w = window.open("", "_blank");
  if (!w) { downloadFile("estimator-hub-report.html", html, "text/html"); return; }
  w.document.write(html); w.document.close(); w.focus();
  setTimeout(() => { try { w.print(); } catch {} }, 400);
}
async function callAiVision(prompt, dataUrl) {
  const s = db.settings;
  if (s.aiMode === "ollama") {
    const base64 = (dataUrl.split(",")[1] || "");
    const res = await fetch(`${s.ollamaUrl.replace(/\/$/, "")}/api/generate`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: s.ollamaModel || "llava", prompt, images: [base64], stream: false }),
    });
    if (!res.ok) throw new Error(`Ollama HTTP ${res.status} (vision model required, e.g. llava)`);
    return (await res.json()).response || "";
  }
  if (s.aiMode !== "byo") throw new Error("Set AI mode to your own key or Ollama vision, or use copy-prompt.");
  if (!inTauri()) throw new Error("Vision calls run in the desktop app so your key stays in Credential Manager. Use copy-prompt in browser preview.");
  const mime = (dataUrl.match(/^data:([^;]+)/) || [])[1] || "image/png";
  return tauriInvoke("ai_call_image", { provider: s.aiProvider, model: s.aiModel || "", prompt, mime, base64: dataUrl.split(",")[1] || "" });
}
function p4ctx(opp) {
  return {
    consentModal, callAi, callAiVision, copyPromptModal, tauriInvoke,
    fileSave: inTauri() ? (name, base64) => tauriInvoke("file_save", { name: `${uid()}-${name}`, base64 }) : null,
    onError: (e) => alert(e.message || String(e)),
    rerender: render,
    getPrefillInput: () => ({ opp, documents: [...forOpp("document", opp.id), ...forOpp("file", opp.id).filter((f) => f.data.text).map((f) => ({ data: { title: f.data.name, text: f.data.text } }))] }),
    getAskInput: () => ({ opp, documents: forOpp("document", opp.id), takeoffLines: forOpp("takeoff_line", opp.id), estimateLines: forOpp("estimate_line", opp.id), quotes: forOpp("quote", opp.id) }),
    getInput: () => ({ opp, documents: forOpp("document", opp.id), takeoffLines: forOpp("takeoff_line", opp.id),
      estimateLines: forOpp("estimate_line", opp.id), quotes: forOpp("quote", opp.id),
      standards: byKind("standard"), findings: forOpp("ai_finding", opp.id) }),
    onFindings: (findings) => { for (const f of findings) addRecord("ai_finding", P4.prefillFindingRecordData(f), opp.id); render(); },
    onAcceptFinding: (f) => {
      const rec = db.records.find((r) => r.kind === "ai_finding" && r.data.label === f.label && r.data.value === f.value && r.data.status === "Pending review");
      if (rec) updateRecord(rec, { status: "Accepted" });
      // Apply known tender fields only, with the human click as approval.
      const label = String(f.label || "").toLowerCase();
      if (label.includes("closing") && /\d{4}-\d{2}-\d{2}/.test(f.value)) updateRecord(opp, { closing: f.value.match(/\d{4}-\d{2}-\d{2}/)[0] });
      else if (label.includes("client")) updateRecord(opp, { client: f.value });
      render();
    },
    onRejectFinding: (f) => {
      const rec = db.records.find((r) => r.kind === "ai_finding" && r.data.label === f.label && r.data.value === f.value && r.data.status === "Pending review");
      if (rec) updateRecord(rec, { status: "Rejected" }); render();
    },
    onAnswer: (data) => { addRecord("ai_finding", data, opp.id); render(); },
    onAcceptLine: (line) => { addRecord("takeoff_line", { ...P4.takeoffLineRecordData(line), approved: true }, opp.id); render(); },
    onRejectLine: () => render(),
  };
}
function p5ctx(section) {
  return { db, addRecord, updateRecord, deleteRecord, audit, render, rerender: render,
    estimateTotals, sovTotals, jobCostTotals, changeOrderTotals,
    download: downloadFile, openPrint, confirm: (m) => confirm(m), _p5Section: section };
}
function mountP5(container, section) {
  if (!P5) { container.innerHTML = `<div class="empty">Phase 5 module failed to load.</div>`; return; }
  const ctx = p5ctx(section);
  container.innerHTML = P5.render.section(ctx, section);
  P5.wire(container, ctx);
}
// Generic register (RFI/compliance/risk/addenda/procurement/field/punch/etc.)
function registerTable(body, kind, scope, cols, addLabel, fields) {
  const lines = scope.oppId ? forOpp(kind, scope.oppId) : scope.projectId ? forProject(kind, scope.projectId) : byKind(kind);
  body.innerHTML = `<div class="row"><div class="spacer"></div><button class="primary" data-reg-add>${addLabel}</button></div>
    ${lines.length ? `<table><tr>${cols.map((c) => `<th class="${c.num ? "num" : ""}">${c.label}</th>`).join("")}<th></th></tr>
      ${lines.map((l) => `<tr>${cols.map((c) => `<td class="${c.num ? "num" : ""}">${esc(c.fmt ? c.fmt(l.data) : l.data[c.id] ?? "")}</td>`).join("")}
      <td class="row"><button class="small" data-reg-edit="${l.id}">Edit</button>
      <button class="small danger" data-reg-del="${l.id}">Delete</button></td></tr>`).join("")}</table>`
      : `<div class="empty">Nothing here yet. Starts empty — your data only.</div>`}<div data-reg-extra></div>`;
  const open = (existing) => formModal(existing ? "Edit" : addLabel,
    fields.map((f) => ({ ...f, value: existing ? existing.data[f.id] : f.value })),
    (v) => { if (existing) updateRecord(existing, v); else addRecord(kind, v, scope.oppId || null, scope.projectId || null); render(); });
  body.querySelector("[data-reg-add]").onclick = () => open(null);
  body.querySelectorAll("[data-reg-edit]").forEach((b) => b.onclick = () => open(db.records.find((r) => r.id === b.dataset.regEdit)));
  body.querySelectorAll("[data-reg-del]").forEach((b) => b.onclick = () => { deleteRecord(db.records.find((r) => r.id === b.dataset.regDel)); render(); });
  return lines;
}
const REGISTERS = {
  rfi: { label: "RFIs", cols: [{ id: "title", label: "Question" }, { id: "number", label: "#" }, { id: "status", label: "Status" }, { id: "due", label: "Due" }, { id: "answer", label: "Answer" }],
    fields: [{ id: "title", label: "Question *" }, { id: "number", label: "RFI #" }, { id: "status", label: "Status", type: "select", options: ["Draft", "Sent by you", "Answered", "Closed"] }, { id: "due", label: "Answer due", type: "date" }, { id: "answer", label: "Answer received", type: "textarea" }] },
  compliance: { label: "Compliance", cols: [{ id: "title", label: "Requirement" }, { id: "status", label: "Status" }, { id: "evidence", label: "Evidence" }],
    fields: [{ id: "title", label: "Requirement *" }, { id: "status", label: "Status", type: "select", options: ["Not checked", "Complies", "Deviation", "N/A"] }, { id: "evidence", label: "Evidence / clause" }] },
  risk: { label: "Risks", cols: [{ id: "title", label: "Risk" }, { id: "likelihood", label: "Likelihood" }, { id: "impact", label: "Impact" }, { id: "mitigation", label: "Mitigation" }, { id: "status", label: "Status" }],
    fields: [{ id: "title", label: "Risk *" }, { id: "likelihood", label: "Likelihood", type: "select", options: ["Low", "Medium", "High"] }, { id: "impact", label: "Impact", type: "select", options: ["Low", "Medium", "High"] }, { id: "mitigation", label: "Mitigation" }, { id: "status", label: "Status", type: "select", options: ["Open", "Mitigated", "Closed"] }] },
  addendum: { label: "Addenda", cols: [{ id: "title", label: "Addendum" }, { id: "date", label: "Date" }, { id: "impact", label: "Impact" }, { id: "acknowledged", label: "Acknowledged" }],
    fields: [{ id: "title", label: "Addendum *" }, { id: "date", label: "Date", type: "date" }, { id: "impact", label: "Impact on scope/price", type: "textarea" }, { id: "acknowledged", label: "Acknowledged in proposal", type: "select", options: ["No", "Yes"] }] },
  procurement: { label: "Procurement / POs", cols: [{ id: "title", label: "Item" }, { id: "supplier", label: "Supplier" }, { id: "po", label: "PO #" }, { id: "amount", label: "Amount", num: true, fmt: (d) => cad(d.amount) }, { id: "eta", label: "ETA" }, { id: "status", label: "Status" }],
    fields: [{ id: "title", label: "Item *" }, { id: "supplier", label: "Supplier" }, { id: "po", label: "PO #" }, { id: "amount", label: "Amount (CAD)", type: "number" }, { id: "eta", label: "ETA", type: "date" }, { id: "status", label: "Status", type: "select", options: ["To order", "Ordered", "Shipped", "Received", "Installed"] }] },
  field_log: { label: "Field logs", cols: [{ id: "title", label: "Log" }, { id: "date", label: "Date" }, { id: "crew", label: "Crew" }, { id: "notes", label: "Work done" }],
    fields: [{ id: "title", label: "Title *" }, { id: "date", label: "Date", type: "date" }, { id: "crew", label: "Crew on site" }, { id: "notes", label: "Work done / issues", type: "textarea" }] },
  timecard: { label: "Timecards", cols: [{ id: "title", label: "Person" }, { id: "date", label: "Date" }, { id: "hours", label: "Hours", num: true }, { id: "task", label: "Task" }],
    fields: [{ id: "title", label: "Person *" }, { id: "date", label: "Date", type: "date" }, { id: "hours", label: "Hours", type: "number" }, { id: "task", label: "Task / cost code" }] },
  punch: { label: "Punch list", cols: [{ id: "title", label: "Item" }, { id: "location", label: "Location" }, { id: "owner", label: "Owner" }, { id: "due", label: "Due" }, { id: "status", label: "Status" }],
    fields: [{ id: "title", label: "Deficiency *" }, { id: "location", label: "Location" }, { id: "owner", label: "Owner" }, { id: "due", label: "Due", type: "date" }, { id: "status", label: "Status", type: "select", options: ["Open", "Ready for review", "Closed"] }] },
  closeout: { label: "Closeout", cols: [{ id: "title", label: "Item" }, { id: "status", label: "Status" }, { id: "date", label: "Date" }, { id: "notes", label: "Notes" }],
    fields: [{ id: "title", label: "Closeout item *" }, { id: "status", label: "Status", type: "select", options: ["Pending", "Submitted", "Accepted", "N/A"] }, { id: "date", label: "Date", type: "date" }, { id: "notes", label: "Notes" }] },
};
function globalSearch(q) {
  q = String(q || "").trim().toLowerCase(); if (!q) return [];
  return db.records.filter((r) => JSON.stringify(r.data).toLowerCase().includes(q) || r.kind.includes(q)).slice(0, 50);
}

// ---------- UI ----------
let view = { area: "today", oppId: null, step: 0, libTab: "suppliers", manageTab: "inbox", projectId: null, projTab: "overview", regTab: "rfi", search: "" };
const app = document.getElementById("app");
const AREAS = [["today", "Today"], ["bids", "Bids"], ["projects", "Projects"], ["library", "Library"], ["manage", "Manage"]];
const STEPS = ["Overview", "Bid Start", "Documents & review", "Takeoff", "Estimate", "Supplier quotes", "Standards check", "Proposal", "Registers"];
const BID_START = ["Read instructions to bidders", "Confirm closing date/time and delivery method", "List addenda received", "Scope split: supplied vs installed vs by others", "Site visit booked / attended", "Questions deadline noted", "Bonding / insurance requirements checked", "Supplier quote list built", "Subcontractor list built", "Schedule / lead-time risks noted", "Bid/no-bid decision recorded", "Estimate review meeting booked", "Proposal template ready"];

function modal(html) {
  const bg = document.createElement("div"); bg.className = "modal-bg";
  bg.innerHTML = `<div class="modal">${html}</div>`;
  bg.addEventListener("click", (e) => { if (e.target === bg) bg.remove(); });
  document.body.appendChild(bg); return bg;
}
function formModal(title, fields, onSubmit) {
  const bg = modal(`<h2 style="margin-top:0">${esc(title)}</h2>` +
    fields.map((f) => `<label>${esc(f.label)}</label>` +
      (f.type === "textarea" ? `<textarea id="f-${f.id}" rows="4">${esc(f.value || "")}</textarea>`
        : f.type === "select" ? `<select id="f-${f.id}">${f.options.map((o) => `<option ${o === f.value ? "selected" : ""}>${esc(o)}</option>`).join("")}</select>`
        : `<input id="f-${f.id}" type="${f.type || "text"}" value="${esc(f.value ?? "")}">`)).join("") +
    `<div class="row" style="margin-top:18px"><button class="primary" id="m-ok">Save</button><button id="m-cancel">Cancel</button></div>`);
  bg.querySelector("#m-cancel").onclick = () => bg.remove();
  bg.querySelector("#m-ok").onclick = () => {
    const vals = {}; for (const f of fields) vals[f.id] = bg.querySelector(`#f-${f.id}`).value;
    bg.remove(); onSubmit(vals);
  };
}
async function consentModal(what) {
  const s = db.settings;
  const dest = s.aiMode === "ollama" ? `your local Ollama (${s.ollamaUrl})` : `${s.aiProvider} (your own account/key)`;
  return new Promise((resolve) => {
    const bg = modal(`<h2 style="margin-top:0">Send to AI?</h2>
      <p class="muted">This will send ${esc(what)} to <b>${esc(dest)}</b>. Nothing is sent without your click.
      Results come back as drafts for your review — never applied automatically.</p>
      <div class="row" style="margin-top:16px"><button class="primary" id="c-yes">Yes, send</button><button id="c-no">Cancel</button></div>`);
    bg.querySelector("#c-yes").onclick = () => { bg.remove(); resolve(true); };
    bg.querySelector("#c-no").onclick = () => { bg.remove(); resolve(false); };
  });
}
function copyPromptModal(prompt, onPaste) {
  const bg = modal(`<h2 style="margin-top:0">Copy-prompt</h2>
    <p class="muted">Copy this prompt into your own ChatGPT / Claude / Gemini, then paste the answer back. It lands as a draft for review.</p>
    <textarea id="cp-prompt" rows="8" readonly>${esc(prompt)}</textarea>
    <div class="row" style="margin:10px 0"><button id="cp-copy">Copy prompt</button></div>
    <label>Paste the AI answer here</label><textarea id="cp-answer" rows="6"></textarea>
    <div class="row" style="margin-top:14px"><button class="primary" id="cp-ok">Save as draft finding</button><button id="cp-cancel">Cancel</button></div>`);
  bg.querySelector("#cp-copy").onclick = () => navigator.clipboard?.writeText(prompt);
  bg.querySelector("#cp-cancel").onclick = () => bg.remove();
  bg.querySelector("#cp-ok").onclick = () => { const v = bg.querySelector("#cp-answer").value; bg.remove(); if (v.trim()) onPaste(v); };
}

function render() {
  const opps = byKind("opportunity");
  app.innerHTML = `<div class="layout">
    <aside class="sidebar">
      <div class="logo">ESTIMATOR <span>HUB</span></div>
      ${AREAS.map(([id, label]) => `<button class="navbtn ${view.area === id ? "active" : ""}" data-area="${id}">${label}</button>`).join("")}
      <div class="sidefoot">AI drafts; the estimator approves.<br>Nothing is emailed or submitted automatically.<br><span id="upd"></span></div>
    </aside>
    <main id="main"></main></div>`;
  app.querySelectorAll("[data-area]").forEach((b) => b.onclick = () => { view.area = b.dataset.area; view.oppId = null; render(); });
  const main = document.getElementById("main");
  ({ today: vToday, bids: vBids, projects: vProjects, library: vLibrary, manage: vManage })[view.area](main, opps);
  checkForUpdates().then((u) => {
    const el = document.getElementById("upd");
    if (el && u.available) el.innerHTML = `<button class="small" id="upd-btn">Update ${esc(u.version)} available</button>`;
    const btn = document.getElementById("upd-btn");
    if (btn) btn.onclick = () => installUpdate();
  }).catch(() => {});
}

function vToday(main, opps) {
  const open = opps.filter((o) => !["Won", "Lost", "No-bid"].includes(o.data.status));
  const findings = byKind("ai_finding").filter((f) => f.data.status === "Pending review");
  main.innerHTML = `<h1>Today</h1><p class="sub">Your bids, deadlines and pending reviews — all on this machine.</p>
    <div class="grid">
      <div class="card"><div class="kpi">${open.length}</div><div class="muted">Open bids</div></div>
      <div class="card"><div class="kpi">${findings.length}</div><div class="muted">Draft findings awaiting your review</div></div>
      <div class="card"><div class="kpi">${byKind("project").length}</div><div class="muted">Projects</div></div>
    </div>
    <h2>Closing soon</h2>
    ${open.length ? `<table><tr><th>Tender</th><th>Client</th><th>Closing</th><th>Status</th></tr>
      ${open.sort((a, b) => String(a.data.closing || "9999").localeCompare(String(b.data.closing || "9999")))
        .map((o) => `<tr><td><a href="#" data-open="${o.id}" style="color:var(--accent2)">${esc(o.data.title)}</a></td><td>${esc(o.data.client || "")}</td><td>${esc(o.data.closing || "—")}</td><td><span class="badge">${esc(o.data.status || "Open")}</span></td></tr>`).join("")}</table>`
      : `<div class="empty">No bids yet. Create your first tender in Bids.</div>`}`;
  main.querySelectorAll("[data-open]").forEach((a) => a.onclick = (e) => { e.preventDefault(); view.area = "bids"; view.oppId = a.dataset.open; view.step = 0; render(); });
  const extra = document.createElement("div"); main.appendChild(extra);
  let alerts = [];
  try { if (P5) alerts = P5.evaluateAutomations(db, new Date().toISOString().slice(0, 10)); } catch {}
  const dueEquip = P5 ? P5.equipment.dueList(byKind("equipment"), new Date().toISOString().slice(0, 10)) : [];
  extra.innerHTML = `<h2>Search everything</h2>
    <div class="row"><input id="gsearch" placeholder="Search tenders, lines, quotes, projects…" value="${esc(view.search)}" style="max-width:420px">
    <button id="gsearch-btn">Search</button></div><div id="gsearch-results"></div>
    ${alerts.length ? `<h2>Automation alerts (local only — nothing sent)</h2>${alerts.map((a) => `<div class="notice">${esc(a.title || a.message || JSON.stringify(a))}</div>`).join("")}` : ""}
    ${dueEquip.length ? `<h2>Equipment due</h2>${dueEquip.map((e) => `<div class="notice">${esc(e.name || e.title || "Equipment")} — ${esc(e.dueStatus || e.status || "due")}</div>`).join("")}` : ""}`;
  const runSearch = () => {
    view.search = extra.querySelector("#gsearch").value;
    const hits = globalSearch(view.search);
    extra.querySelector("#gsearch-results").innerHTML = hits.length
      ? `<table><tr><th>Kind</th><th>Record</th><th>Status</th></tr>${hits.map((r) => `<tr><td>${esc(r.kind)}</td><td>${esc(r.title)}</td><td>${esc(r.status || "")}</td></tr>`).join("")}</table>`
      : `<div class="empty">No matches.</div>`;
  };
  extra.querySelector("#gsearch-btn").onclick = runSearch;
  extra.querySelector("#gsearch").onkeydown = (e) => { if (e.key === "Enter") runSearch(); };
}

function vBids(main, opps) {
  if (!view.oppId) {
    main.innerHTML = `<div class="row"><div><h1>Bids</h1><p class="sub">Tender board. Starts empty — your data only.</p></div>
      <div class="spacer"></div><button class="primary" id="new-tender">+ New tender</button></div>
      ${opps.length ? `<div class="grid">${opps.map((o) => `
        <div class="card"><h3>${esc(o.data.title)}</h3>
          <div class="muted">${esc(o.data.client || "")} ${o.data.closing ? "· closes " + esc(o.data.closing) : ""}</div>
          <p><span class="badge ${o.data.status === "Won" ? "ok" : o.data.status === "Lost" ? "bad" : ""}">${esc(o.data.status || "Open")}</span></p>
          <div class="row"><button data-open="${o.id}">Open</button>
          ${o.data.status === "Won" ? `<button data-award="${o.id}">Convert to project</button>` : ""}
          <button class="danger small" data-del="${o.id}">Delete</button></div></div>`).join("")}</div>`
        : `<div class="empty">No tenders yet.</div>`}`;
    main.querySelector("#new-tender").onclick = () => formModal("New tender", [
      { id: "title", label: "Tender name *" }, { id: "client", label: "Client / GC" },
      { id: "closing", label: "Closing date", type: "date" },
      { id: "status", label: "Status", type: "select", options: ["Open", "Estimating", "Submitted", "Won", "Lost", "No-bid"] },
      { id: "contact", label: "Client contact" }, { id: "source", label: "Source (invitation/portal/referral)" },
      { id: "value", label: "Estimated value (CAD)", type: "number" },
      { id: "winScore", label: "Bid/no-bid score 0-100 (your judgement)", type: "number" },
      { id: "notes", label: "Notes", type: "textarea" },
    ], (v) => { if (!v.title.trim()) return; const o = addRecord("opportunity", { ...v, bidStart: BID_START.map(() => false), markups: { contingencyPct: 0, overheadPct: 0, profitPct: 0, taxPct: 13 } }); view.oppId = o.id; view.step = 0; render(); });
    main.querySelectorAll("[data-open]").forEach((b) => b.onclick = () => { view.oppId = b.dataset.open; view.step = 0; render(); });
    main.querySelectorAll("[data-del]").forEach((b) => b.onclick = () => { const o = opps.find((x) => x.id === b.dataset.del); if (confirm(`Delete tender "${o.data.title}" and its records?`)) { db.records = db.records.filter((r) => r.id !== o.id && r.opp_id !== o.id); audit("delete", `opportunity: ${o.data.title}`); save(); render(); } });
    main.querySelectorAll("[data-award]").forEach((b) => b.onclick = () => {
      const o = opps.find((x) => x.id === b.dataset.award);
      const lines = forOpp("estimate_line", o.id).filter((l) => l.data.approved);
      const t = estimateTotals(lines.map((l) => l.data), o.data.markups || {});
      addRecord("project", { title: o.data.title, client: o.data.client, status: "Active", budget: t.total }, o.id);
      view.area = "projects"; render();
    });
    return;
  }
  const opp = opps.find((o) => o.id === view.oppId);
  if (!opp) { view.oppId = null; return vBids(main, opps); }
  const pending = forOpp("ai_finding", opp.id).filter((f) => f.data.status === "Pending review").length;
  main.innerHTML = `<div class="row"><button id="back">← Bids</button><div>
      <h1 style="font-size:22px">${esc(opp.data.title)}</h1>
      <div class="muted">${esc(opp.data.client || "")} ${opp.data.closing ? "· closes " + esc(opp.data.closing) : ""} · ${esc(opp.data.status || "Open")}
      ${pending ? `· <span class="badge warn">${pending} pending findings</span>` : ""}</div></div></div>
    <div class="stepper">${STEPS.map((s, i) => `<button class="step ${view.step === i ? "active" : ""}" data-step="${i}">${i + 1}. ${s}</button>`).join("")}</div>
    <div id="step-body"></div>`;
  main.querySelector("#back").onclick = () => { view.oppId = null; render(); };
  main.querySelectorAll("[data-step]").forEach((b) => b.onclick = () => { view.step = Number(b.dataset.step); render(); });
  const body = main.querySelector("#step-body");
  [stepOverview, stepBidStart, stepDocuments, stepTakeoff, stepEstimate, stepQuotes, stepStandards, stepProposal, stepRegisters][view.step](body, opp);
}

function stepOverview(body, opp) {
  body.innerHTML = `<div class="card"><h3>Overview</h3>
    <p class="muted">${esc(opp.data.notes || "No notes yet.")}</p>
    <div class="row"><button id="edit">Edit tender</button></div></div>`;
  body.querySelector("#edit").onclick = () => formModal("Edit tender", [
    { id: "title", label: "Tender name", value: opp.data.title }, { id: "client", label: "Client / GC", value: opp.data.client },
    { id: "closing", label: "Closing date", type: "date", value: opp.data.closing },
    { id: "status", label: "Status", type: "select", options: ["Open", "Estimating", "Submitted", "Won", "Lost", "No-bid"], value: opp.data.status },
    { id: "notes", label: "Notes", type: "textarea", value: opp.data.notes },
  ], (v) => { updateRecord(opp, v); render(); });
}
function stepBidStart(body, opp) {
  const checks = opp.data.bidStart || BID_START.map(() => false);
  body.innerHTML = `<div class="card"><h3>Bid Start sequence</h3>
    ${BID_START.map((s, i) => `<div class="check"><input type="checkbox" data-i="${i}" ${checks[i] ? "checked" : ""}><span>${esc(s)}</span></div>`).join("")}</div>`;
  body.querySelectorAll("[data-i]").forEach((c) => c.onchange = () => { checks[Number(c.dataset.i)] = c.checked; updateRecord(opp, { bidStart: checks }); });
}
function findingsHtml(opp) {
  const fs = forOpp("ai_finding", opp.id);
  if (!fs.length) return `<div class="empty">No findings yet.</div>`;
  return fs.map((f) => `<div class="card" style="margin-bottom:10px">
    <div class="row"><b>${esc(f.data.title)}</b><span class="badge ${f.data.status === "Accepted" ? "ok" : f.data.status === "Rejected" ? "bad" : "warn"}">${esc(f.data.status)}</span>
    <span class="muted">${esc(f.data.source || "")}</span><div class="spacer"></div>
    ${f.data.status === "Pending review" ? `<button class="small" data-acc="${f.id}">Accept</button><button class="small danger" data-rej="${f.id}">Reject</button>` : ""}</div>
    <pre>${esc(f.data.body || "")}</pre></div>`).join("");
}
function wireFindings(body, opp) {
  body.querySelectorAll("[data-acc]").forEach((b) => b.onclick = () => { updateRecord(db.records.find((r) => r.id === b.dataset.acc), { status: "Accepted" }); render(); });
  body.querySelectorAll("[data-rej]").forEach((b) => b.onclick = () => { updateRecord(db.records.find((r) => r.id === b.dataset.rej), { status: "Rejected" }); render(); });
}
function stepDocuments(body, opp) {
  const docs = forOpp("document", opp.id);
  body.innerHTML = `<div class="row"><h2 style="margin:0">Documents & review</h2><div class="spacer"></div>
    <button id="add-doc">+ Paste document text</button></div>
    <p class="muted">Paste text from specs/instructions/addenda. Local extraction runs offline (not AI).
    AI analysis uses your own key/Ollama/copy-prompt, with consent, and lands as draft findings.</p>
    ${docs.length ? docs.map((d) => `<div class="card" style="margin-bottom:10px"><b>${esc(d.data.title)}</b>
      <div class="row" style="margin:8px 0"><button class="small" data-local="${d.id}">Local extraction (offline)</button>
      <button class="small" data-ai="${d.id}">AI analysis</button>
      <button class="small" data-copy="${d.id}">Copy-prompt</button>
      <button class="small danger" data-del="${d.id}">Delete</button></div>
      <pre>${esc((d.data.text || "").slice(0, 1200))}</pre></div>`).join("") : `<div class="empty">No documents yet.</div>`}
    <h2>Review queue</h2><div id="findings">${findingsHtml(opp)}</div>`;
  wireFindings(body, opp);
  body.querySelector("#add-doc").onclick = () => formModal("Add document", [
    { id: "title", label: "Document name *" }, { id: "text", label: "Pasted text", type: "textarea" },
  ], (v) => { if (v.title.trim()) { addRecord("document", v, opp.id); render(); } });
  body.querySelectorAll("[data-del]").forEach((b) => b.onclick = () => { deleteRecord(db.records.find((r) => r.id === b.dataset.del)); render(); });
  body.querySelectorAll("[data-local]").forEach((b) => b.onclick = () => {
    const d = db.records.find((r) => r.id === b.dataset.local);
    const found = localExtract(d.data.text || "");
    addRecord("ai_finding", { title: `Local extraction — ${d.data.title}`, status: "Pending review", source: "Local extraction — not AI",
      body: found.length ? found.map((f) => `${f.label}: ${f.value}`).join("\n") : "Nothing matched (dates/emails/money/sections)." }, opp.id);
    render();
  });
  const promptFor = (d) => `You are assisting a casework/millwork estimator. Analyse this tender document. List: scope items, deadlines, exclusions/risks, and questions (draft RFIs). Cite the exact lines as evidence. Do not invent quantities.\n\nDocument: ${d.data.title}\n\n${d.data.text || ""}`;
  body.querySelectorAll("[data-copy]").forEach((b) => b.onclick = () => {
    const d = db.records.find((r) => r.id === b.dataset.copy);
    copyPromptModal(promptFor(d), (answer) => { addRecord("ai_finding", { title: `AI analysis (copy-prompt) — ${d.data.title}`, status: "Pending review", source: "Copy-prompt", body: answer }, opp.id); render(); });
  });
  body.querySelectorAll("[data-ai]").forEach((b) => b.onclick = async () => {
    const d = db.records.find((r) => r.id === b.dataset.ai);
    if (!(await consentModal(`the text of "${d.data.title}"`))) return;
    b.textContent = "Working…"; b.disabled = true;
    try {
      const out = await callAi(promptFor(d));
      addRecord("ai_finding", { title: `AI analysis — ${d.data.title}`, status: "Pending review", source: db.settings.aiMode, body: out }, opp.id);
    } catch (e) { alert("AI call failed: " + e.message + "\nCheck Manage → Settings → AI, or use copy-prompt."); }
    render();
  });
  // Phase 4: uploads + PDF viewer, AI Prefill 7 passes, Ask AI, consistency
  if (P4) {
    const ctx = p4ctx(opp);
    const files = forOpp("file", opp.id);
    const p4div = document.createElement("div");
    const prefillFindings = forOpp("ai_finding", opp.id).filter((f) => f.data.pass).map((f) => ({ ...f.data, status: f.data.status }));
    const consistency = P4.consistencyCheck(ctx.getInput());
    p4div.innerHTML = `<h2>Files & drawings</h2><div data-p4-up>${P4.uploadHtml({})}</div>
      <div data-p4-files style="margin-top:12px">${P4.fileListHtml(files)}</div>
      <h2>AI Prefill</h2><div data-p4-prefill>${P4.prefillHtml(prefillFindings)}</div>
      <h2>Ask AI</h2><div data-p4-ask>${P4.askHtml()}</div>
      <h2>Consistency check</h2><div data-p4-cons>${P4.consistencyHtml(consistency)}</div>`;
    body.appendChild(p4div);
    P4.wireUpload(p4div.querySelector("[data-p4-up]"), { ...ctx, onFile: (data) => {
      addRecord("file", data, opp.id);
      if (data.text) addRecord("document", { title: data.name, text: data.text }, opp.id);
      render();
    } }, {});
    P4.wireFileList(p4div.querySelector("[data-p4-files]"), { ...ctx,
      onViewFile: async (f) => {
        let data = f.data;
        if (!data.dataUrl && data.storedName && inTauri()) {
          try { const res = await tauriInvoke("file_load", { storedName: data.storedName });
            data = { ...data, dataUrl: `data:${data.mime || "application/octet-stream"};base64,${res.base64}` }; }
          catch (e) { alert("Could not load file: " + e.message); return; }
        }
        const slot = p4div.querySelector(`[data-p4-file-slot="${f.id}"]`);
        if (slot) { slot.innerHTML = P4.filePreviewHtml({ ...f, data }); P4.wirePdfViewer(slot, { ...f, data }, ctx); }
      },
      onDeleteFile: async (f) => {
        if (!confirm(`Delete file "${f.data.name}"?`)) return;
        if (f.data.storedName && inTauri()) { try { await tauriInvoke("file_delete", { storedName: f.data.storedName }); } catch {} }
        deleteRecord(f); render();
      },
    }, files);
    P4.wirePrefill(p4div.querySelector("[data-p4-prefill]"), ctx, prefillFindings);
    P4.wireAsk(p4div.querySelector("[data-p4-ask]"), ctx);
    P4.wireConsistency(p4div.querySelector("[data-p4-cons]"), ctx, consistency);
  }
}

function linesTable(body, opp, kind, cols, addLabel, fields) {
  const lines = forOpp(kind, opp.id);
  body.innerHTML = `<div class="row"><div class="spacer"></div><button class="primary" id="add-line">${addLabel}</button></div>
    ${lines.length ? `<table><tr>${cols.map((c) => `<th class="${c.num ? "num" : ""}">${c.label}</th>`).join("")}<th></th></tr>
      ${lines.map((l) => `<tr>${cols.map((c) => `<td class="${c.num ? "num" : ""}">${esc(c.fmt ? c.fmt(l.data) : l.data[c.id] ?? "")}</td>`).join("")}
        <td class="row">${kind === "estimate_line" ? `<button class="small" data-appr="${l.id}">${l.data.approved ? "Approved ✓" : "Approve"}</button>` : ""}
        <button class="small" data-edit="${l.id}">Edit</button>
        <button class="small danger" data-del="${l.id}">Delete</button></td></tr>`).join("")}</table>`
      : `<div class="empty">Nothing here yet.</div>`}<div id="extra"></div>`;
  body.querySelector("#add-line").onclick = () => formModal(addLabel, fields, (v) => { addRecord(kind, v, opp.id); render(); });
  body.querySelectorAll("[data-edit]").forEach((b) => b.onclick = () => {
    const l = db.records.find((r) => r.id === b.dataset.edit);
    formModal("Edit", fields.map((f) => ({ ...f, value: l.data[f.id] })), (v) => { updateRecord(l, v); render(); });
  });
  body.querySelectorAll("[data-del]").forEach((b) => b.onclick = () => { deleteRecord(db.records.find((r) => r.id === b.dataset.del)); render(); });
  body.querySelectorAll("[data-appr]").forEach((b) => b.onclick = () => { const l = db.records.find((r) => r.id === b.dataset.appr); updateRecord(l, { approved: !l.data.approved }); render(); });
  return lines;
}
function stepTakeoff(body, opp) {
  body.innerHTML = `<h2 style="margin-top:0">Takeoff</h2><p class="muted">Quantities you measured. AI draft quantities stay out of totals until you accept each line.</p><div id="t"></div>`;
  linesTable(body.querySelector("#t"), opp, "takeoff_line",
    [{ id: "item", label: "Item" }, { id: "qty", label: "Qty", num: true }, { id: "unit", label: "Unit" }, { id: "source", label: "Source sheet" }, { id: "notes", label: "Notes" }],
    "+ Add takeoff line",
    [{ id: "item", label: "Item *" }, { id: "qty", label: "Quantity", type: "number" }, { id: "unit", label: "Unit (EA/LF/SF)", value: "EA" }, { id: "source", label: "Source sheet" }, { id: "notes", label: "Notes" }]);
  if (P4) {
    const d = document.createElement("div");
    d.innerHTML = `<h2>AI takeoff from drawing/photo</h2><div data-p4-takeoff>${P4.takeoffHtml()}</div>
      <p class="muted">Draft quantities only — accept each line yourself. Nothing enters totals automatically.
      Adjust in plain language: use Ask AI / copy-prompt, or edit lines directly.</p>`;
    body.appendChild(d);
    P4.wireTakeoff(d.querySelector("[data-p4-takeoff]"), p4ctx(opp));
  }
}
function stepEstimate(body, opp) {
  body.innerHTML = `<h2 style="margin-top:0">Estimate</h2><p class="muted">Only <b>approved</b> lines count in totals and the proposal.</p><div id="t"></div>`;
  const lines = linesTable(body.querySelector("#t"), opp, "estimate_line",
    [{ id: "item", label: "Item" }, { id: "qty", label: "Qty", num: true }, { id: "unit", label: "Unit" },
     { id: "unitCost", label: "Unit cost", num: true, fmt: (d) => cad(d.unitCost) },
     { id: "wastePct", label: "Waste %", num: true },
     { id: "ext", label: "Extension", num: true, fmt: (d) => cad((Number(d.qty) || 0) * (Number(d.unitCost) || 0) * (1 + (Number(d.wastePct) || 0) / 100)) }],
    "+ Add estimate line",
    [{ id: "item", label: "Item *" }, { id: "qty", label: "Quantity", type: "number" }, { id: "unit", label: "Unit", value: "EA" },
     { id: "unitCost", label: "Unit cost (CAD)", type: "number" }, { id: "wastePct", label: "Waste %", type: "number", value: 0 }]);
  const mk = opp.data.markups || { contingencyPct: 0, overheadPct: 0, profitPct: 0, taxPct: 13 };
  const approved = lines.filter((l) => l.data.approved).map((l) => l.data);
  const t = estimateTotals(approved, mk);
  body.querySelector("#extra").innerHTML = `<div class="card" style="margin-top:16px"><h3>Markups & total (approved lines only)</h3>
    <div class="row">${[["contingencyPct", "Contingency %"], ["overheadPct", "Overhead %"], ["profitPct", "Profit %"], ["taxPct", "Tax % (HST 13)"]]
      .map(([id, label]) => `<div style="width:150px"><label>${label}</label><input type="number" id="mk-${id}" value="${mk[id] ?? 0}"></div>`).join("")}
      <button id="mk-save" style="align-self:flex-end">Save markups</button></div>
    <table style="margin-top:12px">
      <tr><td>Subtotal (with waste)</td><td class="num">${cad(t.subtotal)}</td></tr>
      <tr><td>Contingency</td><td class="num">${cad(t.contingency)}</td></tr>
      <tr><td>Overhead</td><td class="num">${cad(t.overhead)}</td></tr>
      <tr><td>Profit</td><td class="num">${cad(t.profit)}</td></tr>
      <tr><td><b>Before tax</b></td><td class="num"><b>${cad(t.beforeTax)}</b></td></tr>
      <tr><td>Tax</td><td class="num">${cad(t.tax)}</td></tr>
      <tr><td><b>Total</b></td><td class="num"><b>${cad(t.total)}</b></td></tr></table></div>`;
  body.querySelector("#mk-save").onclick = () => {
    const next = {}; for (const id of ["contingencyPct", "overheadPct", "profitPct", "taxPct"]) next[id] = Number(body.querySelector(`#mk-${id}`).value) || 0;
    updateRecord(opp, { markups: next }); render();
  };
  const ex = document.createElement("div");
  const assemblies = byKind("assembly");
  const scenarios = forOpp("estimate_scenario", opp.id);
  const alternates = forOpp("alternate", opp.id);
  const history = forOpp("estimate_snapshot", opp.id);
  ex.innerHTML = `<h2>Assemblies (Div 06/11/12 — your library)</h2>
    <div class="row"><button id="add-assembly">+ Add assembly to library</button>
    ${assemblies.map((a) => `<button class="small" data-asm="${a.id}">Insert: ${esc(a.data.title)} (${cad(a.data.unitCost)}/${esc(a.data.unit || "EA")})</button>`).join("")}</div>
    <h2>Scenarios & alternates / VE</h2><div data-scen></div><div data-alt style="margin-top:12px"></div>
    <h2>Estimate history</h2>
    <div class="row"><button id="snap">Snapshot current approved total</button>
    <button id="est-csv">Export estimate CSV</button></div>
    ${history.length ? `<table><tr><th>When</th><th>Total</th><th>Note</th></tr>${history.map((h) => `<tr><td>${esc(h.data.date)}</td><td class="num">${cad(h.data.total)}</td><td>${esc(h.data.note || "")}</td></tr>`).join("")}</table>` : `<div class="empty">No snapshots yet.</div>`}`;
  body.appendChild(ex);
  ex.querySelector("#add-assembly").onclick = () => formModal("Add assembly", [
    { id: "title", label: "Assembly name *" }, { id: "division", label: "Division (06/11/12)" },
    { id: "unit", label: "Unit", value: "LF" }, { id: "unitCost", label: "Unit cost (CAD) — your price", type: "number" },
    { id: "notes", label: "Build-up notes", type: "textarea" },
  ], (v) => { addRecord("assembly", v); render(); });
  ex.querySelectorAll("[data-asm]").forEach((b) => b.onclick = () => {
    const a = db.records.find((r) => r.id === b.dataset.asm);
    formModal(`Insert ${a.data.title}`, [{ id: "qty", label: "Quantity", type: "number", value: 1 }],
      (v) => { addRecord("estimate_line", { item: a.data.title, qty: v.qty, unit: a.data.unit, unitCost: a.data.unitCost, wastePct: 0, approved: false }, opp.id); render(); });
  });
  registerTable(ex.querySelector("[data-scen]"), "estimate_scenario", { oppId: opp.id },
    [{ id: "title", label: "Scenario" }, { id: "markupDelta", label: "Markup Δ%", num: true }, { id: "total", label: "Scenario total", num: true, fmt: (d) => cad(estimateTotals(approved, { ...mk, profitPct: (mk.profitPct || 0) + (Number(d.markupDelta) || 0) }).total) }, { id: "notes", label: "Notes" }],
    "+ Add scenario",
    [{ id: "title", label: "Scenario name *" }, { id: "markupDelta", label: "Profit markup delta %", type: "number", value: 0 }, { id: "notes", label: "Notes" }]);
  registerTable(ex.querySelector("[data-alt]"), "alternate", { oppId: opp.id },
    [{ id: "title", label: "Alternate / VE" }, { id: "amount", label: "Add/(deduct)", num: true, fmt: (d) => cad(d.amount) }, { id: "status", label: "Status" }],
    "+ Add alternate",
    [{ id: "title", label: "Alternate *" }, { id: "amount", label: "Amount CAD (negative = deduct)", type: "number" }, { id: "status", label: "Status", type: "select", options: ["Offered", "Accepted", "Rejected"] }]);
  ex.querySelector("#snap").onclick = () => { addRecord("estimate_snapshot", { title: "Snapshot", date: new Date().toISOString().slice(0, 10), total: t.total, note: `${approved.length} approved lines` }, opp.id); render(); };
  ex.querySelector("#est-csv").onclick = () => { if (P5) downloadFile("estimate.csv", P5.csv.estimateLines({ db, opp_id: opp.id }), "text/csv"); };
}
function stepQuotes(body, opp) {
  body.innerHTML = `<h2 style="margin-top:0">Supplier quotes</h2><p class="muted">Quotes you received. Scope-check against takeoff/specs via copy-prompt or your AI — deviations land as draft findings with RFI questions, never sent automatically.</p><div id="t"></div>`;
  linesTable(body.querySelector("#t"), opp, "quote",
    [{ id: "supplier", label: "Supplier" }, { id: "scope", label: "Scope" }, { id: "amount", label: "Amount", num: true, fmt: (d) => cad(d.amount) }, { id: "validUntil", label: "Valid until" }],
    "+ Add quote",
    [{ id: "supplier", label: "Supplier *" }, { id: "scope", label: "Scope" }, { id: "amount", label: "Amount (CAD)", type: "number" }, { id: "validUntil", label: "Valid until", type: "date" }, { id: "text", label: "Quote text (for scope check)", type: "textarea" }]);
  const quotes = forOpp("quote", opp.id);
  if (quotes.length) {
    const extra = body.querySelector("#extra");
    extra.innerHTML = `<div class="row" style="margin-top:14px">${quotes.map((q) => `<button class="small" data-scope="${q.id}">Scope-check: ${esc(q.data.supplier)}</button>`).join("")}</div>`;
    extra.querySelectorAll("[data-scope]").forEach((b) => b.onclick = () => {
      const q = db.records.find((r) => r.id === b.dataset.scope);
      const takeoff = forOpp("takeoff_line", opp.id).map((l) => `${l.data.item}: ${l.data.qty} ${l.data.unit}`).join("\n");
      const prompt = `Compare this supplier quote against the takeoff. List scope deviations, missing items, and draft RFI questions. Evidence: quote exact lines.\n\nTAKEOFF:\n${takeoff || "(empty)"}\n\nQUOTE (${q.data.supplier}):\n${q.data.text || q.data.scope || ""}`;
      copyPromptModal(prompt, (answer) => { addRecord("ai_finding", { title: `Quote scope check — ${q.data.supplier}`, status: "Pending review", source: "Copy-prompt", body: answer }, opp.id); view.step = 2; render(); });
    });
  }
  const lev = document.createElement("div");
  const sorted = [...quotes].sort((a, b) => (Number(a.data.amount) || 0) - (Number(b.data.amount) || 0));
  lev.innerHTML = `<h2>Quote leveling</h2>
    ${sorted.length ? `<table><tr><th>Supplier</th><th>Scope</th><th class="num">Amount</th><th class="num">Δ vs low</th><th>Valid until</th><th>Award</th></tr>
      ${sorted.map((q, i) => `<tr><td>${esc(q.data.supplier)}${i === 0 ? ' <span class="badge ok">low</span>' : ""}</td><td>${esc(q.data.scope || "")}</td>
      <td class="num">${cad(q.data.amount)}</td><td class="num">${i === 0 ? "—" : cad((Number(q.data.amount) || 0) - (Number(sorted[0].data.amount) || 0))}</td>
      <td>${esc(q.data.validUntil || "")}</td>
      <td><button class="small" data-award-quote="${q.id}">${q.data.awarded ? "Awarded ✓" : "Award"}</button></td></tr>`).join("")}</table>
      <p class="muted">Awarding is your decision recorded locally — nothing is sent to suppliers. Awarded quote can be inserted into the estimate from Estimate.</p>`
      : `<div class="empty">Add quotes to level them.</div>`}`;
  body.appendChild(lev);
  lev.querySelectorAll("[data-award-quote]").forEach((b) => b.onclick = () => {
    for (const q of quotes) if (q.data.awarded && q.id !== b.dataset.awardQuote) updateRecord(q, { awarded: false });
    const q = db.records.find((r) => r.id === b.dataset.awardQuote);
    updateRecord(q, { awarded: !q.data.awarded });
    if (q.data.awarded) addRecord("estimate_line", { item: `Supplier quote — ${q.data.supplier}: ${q.data.scope || ""}`, qty: 1, unit: "LS", unitCost: q.data.amount, wastePct: 0, approved: false }, opp.id);
    render();
  });
}
function stepStandards(body, opp) {
  const refs = byKind("standard");
  body.innerHTML = `<h2 style="margin-top:0">Standards check</h2>
    <p class="muted">Reference standards you track (AWI/AWMAC/SEFA etc. — add your own in Library; nothing is pre-filled with invented requirements).
    Record your check result per standard for this tender.</p>
    ${refs.length ? refs.map((s) => `<div class="check"><span style="flex:1"><b>${esc(s.data.title)}</b> <span class="muted">${esc(s.data.notes || "")}</span></span>
      <select data-std="${s.id}" style="width:170px">${["Not checked", "Complies", "Deviation — RFI drafted", "N/A"].map((o) => `<option ${((opp.data.standardsCheck || {})[s.id] === o) ? "selected" : ""}>${o}</option>`).join("")}</select></div>`).join("")
      : `<div class="empty">No standards in Library yet. Add them under Library → Standards references.</div>`}`;
  body.querySelectorAll("[data-std]").forEach((sel) => sel.onchange = () => {
    const checks = { ...(opp.data.standardsCheck || {}), [sel.dataset.std]: sel.value };
    updateRecord(opp, { standardsCheck: checks });
  });
}
function stepProposal(body, opp) {
  const lines = forOpp("estimate_line", opp.id).filter((l) => l.data.approved);
  const t = estimateTotals(lines.map((l) => l.data), opp.data.markups || {});
  const company = db.settings.company || "[Your company — set in Manage → Settings]";
  const text = `${company}\nPROPOSAL — ${opp.data.title}\nClient: ${opp.data.client || ""}\nDate: ${new Date().toLocaleDateString("en-CA")}\n\n` +
    lines.map((l) => `- ${l.data.item}: ${l.data.qty} ${l.data.unit} @ ${cad(l.data.unitCost)}`).join("\n") +
    `\n\nSubtotal: ${cad(t.subtotal)}\nBefore tax: ${cad(t.beforeTax)}\nTax: ${cad(t.tax)}\nTOTAL: ${cad(t.total)}\n\n` +
    `Exclusions/terms: [review before sending]\nThis is a draft generated locally. Nothing has been sent.`;
  body.innerHTML = `<h2 style="margin-top:0">Proposal (draft)</h2>
    <p class="muted">Built only from approved estimate lines. Review exclusions/terms yourself — nothing is emailed or submitted automatically.</p>
    <pre>${esc(text)}</pre>
    <div class="row"><button id="copy-prop">Copy proposal text</button>
    <button id="coverage">Coverage check (copy-prompt)</button>
    <button id="print-prop">Print / PDF proposal</button>
    <button id="save-version">Save proposal version</button></div>
    <div data-prop-extra></div>`;
  body.querySelector("#copy-prop").onclick = () => navigator.clipboard?.writeText(text);
  body.querySelector("#coverage").onclick = () => {
    const docs = forOpp("document", opp.id).map((d) => `## ${d.data.title}\n${(d.data.text || "").slice(0, 4000)}`).join("\n\n");
    const prompt = `Compare this draft proposal against the tender documents. List coverage gaps, missing scope, and risks with evidence lines.\n\nPROPOSAL:\n${text}\n\nDOCUMENTS:\n${docs || "(no documents pasted)"}`;
    copyPromptModal(prompt, (answer) => { addRecord("ai_finding", { title: "Proposal coverage check", status: "Pending review", source: "Copy-prompt", body: answer }, opp.id); view.step = 2; render(); });
  };
  const versions = forOpp("proposal_version", opp.id);
  const templates = byKind("template");
  const px = body.querySelector("[data-prop-extra]");
  px.innerHTML = `<h2>Proposal studio</h2>
    ${db.settings.logoDataUrl ? `<div>${P4 ? P4.logoHtml({ dataUrl: db.settings.logoDataUrl }) : ""}</div>` : `<p class="muted">No logo yet — upload in Manage → Settings.</p>`}
    <div class="row"><label style="margin:0">Apply template
      <select id="prop-template" style="width:auto"><option value="">— choose —</option>
      ${templates.map((tp) => `<option value="${tp.id}">${esc(tp.data.name || tp.data.title)}</option>`).join("")}</select></label>
      <button id="apply-template">Render template</button></div>
    <div id="template-out"></div>
    <h3>Versions</h3>
    ${versions.length ? `<table><tr><th>Version</th><th>Date</th><th class="num">Total</th></tr>
      ${versions.map((v, i) => `<tr><td>v${i + 1}</td><td>${esc(v.data.date)}</td><td class="num">${cad(v.data.total)}</td></tr>`).join("")}</table>`
      : `<div class="empty">No saved versions yet.</div>`}
    <p class="muted">Coverage matrix: run Coverage check above; gaps land in Documents & review as draft findings.
    Appendices: attach bid documents/RFI answers from Registers when you send — nothing is sent automatically.</p>`;
  body.querySelector("#print-prop").onclick = () => {
    if (P5) openPrint(P5.reports.proposal({ db, opp_id: opp.id, estimateTotals }));
    else openPrint(`<pre>${esc(text)}</pre>`);
  };
  body.querySelector("#save-version").onclick = () => {
    addRecord("proposal_version", { title: `Proposal ${versions.length + 1}`, date: new Date().toISOString().slice(0, 10), total: t.total, text }, opp.id); render();
  };
  px.querySelector("#apply-template").onclick = () => {
    const tp = templates.find((x) => x.id === px.querySelector("#prop-template").value);
    if (!tp || !P5) return;
    const vars = P5.templates.varsForOpp ? P5.templates.varsForOpp(db, opp.id) : {};
    const rendered = P5.renderTemplate(tp.data.body || "", { ...vars, company, tender: opp.data.title, client: opp.data.client || "", total: cad(t.total) });
    px.querySelector("#template-out").innerHTML = `<pre>${esc(rendered)}</pre>
      <div class="row"><button id="copy-rendered">Copy rendered</button></div>`;
    px.querySelector("#copy-rendered").onclick = () => navigator.clipboard?.writeText(rendered);
  };
}

function stepRegisters(body, opp) {
  const tabs = Object.keys(REGISTERS);
  body.innerHTML = `<h2 style="margin-top:0">Registers</h2>
    <p class="muted">RFIs are drafts/records only — you send them yourself. Nothing is emailed automatically.</p>
    <div class="tabs">${tabs.slice(0, 4).map((k) => `<button class="tab ${view.regTab === k ? "active" : ""}" data-reg="${k}">${REGISTERS[k].label}</button>`).join("")}</div>
    <div data-reg-body></div>`;
  body.querySelectorAll("[data-reg]").forEach((b) => b.onclick = () => { view.regTab = b.dataset.reg; render(); });
  const def = REGISTERS[view.regTab] || REGISTERS.rfi;
  registerTable(body.querySelector("[data-reg-body]"), view.regTab, { oppId: opp.id }, def.cols, `+ Add ${def.label}`, def.fields);
}

function vProjects(main) {
  const projects = byKind("project");
  if (view.projectId) {
    const proj = projects.find((x) => x.id === view.projectId);
    if (proj) return vProjectDetail(main, proj);
    view.projectId = null;
  }
  main.innerHTML = `<div class="row"><div><h1>Projects</h1><p class="sub">Won work. Convert a won bid from the Bids board, or add manually.</p></div>
    <div class="spacer"></div><button class="primary" id="new-proj">+ New project</button></div>
    ${projects.length ? `<div class="grid">${projects.map((p) => {
      const cos = forProject("change_order", p.id);
      return `<div class="card"><h3>${esc(p.data.title)}</h3>
      <div class="muted">${esc(p.data.client || "")}</div>
      <p><span class="badge ok">${esc(p.data.status || "Active")}</span>
      <span class="muted">Contract ${cad(contractValue(p, cos))}</span></p>
      <div class="row"><button data-open-proj="${p.id}">Open</button>
      <button class="small danger" data-del="${p.id}">Delete</button></div></div>`; }).join("")}</div>`
      : `<div class="empty">No projects yet.</div>`}`;
  main.querySelector("#new-proj").onclick = () => formModal("New project", [
    { id: "title", label: "Project name *" }, { id: "client", label: "Client" },
    { id: "budget", label: "Original contract / budget (CAD)", type: "number" },
    { id: "holdbackPct", label: "Holdback % (e.g. 10)", type: "number", value: 10 },
    { id: "status", label: "Status", type: "select", options: ["Active", "On hold", "Complete"] },
  ], (v) => { if (v.title.trim()) { const pr = addRecord("project", v); view.projectId = pr.id; view.projTab = "overview"; render(); } });
  main.querySelectorAll("[data-open-proj]").forEach((b) => b.onclick = () => { view.projectId = b.dataset.openProj; view.projTab = "overview"; render(); });
  main.querySelectorAll("[data-del]").forEach((b) => b.onclick = () => {
    const pr = projects.find((x) => x.id === b.dataset.del);
    if (confirm(`Delete project "${pr.data.title}" and all its records?`)) {
      db.records = db.records.filter((r) => r.id !== pr.id && r.project_id !== pr.id);
      audit("delete", `project: ${pr.data.title}`); save(); render();
    }
  });
}

const PROJ_TABS = [["overview", "Overview"], ["schedule", "Schedule"], ["submittals", "Submittals"],
  ["cos", "Change Orders"], ["billing", "Billing / SOV"], ["jobcost", "Job Cost"], ["safety", "Safety"],
  ["procurement", "Procurement"], ["field_log", "Field Logs"], ["timecard", "Timecards"],
  ["punch", "Punch List"], ["closeout", "Closeout"], ["reports", "Reports"]];

function vProjectDetail(main, proj) {
  const cos = forProject("change_order", proj.id);
  const coT = changeOrderTotals(cos);
  main.innerHTML = `<div class="row"><button id="back-proj">← Projects</button><div>
      <h1 style="font-size:22px">${esc(proj.data.title)}</h1>
      <div class="muted">${esc(proj.data.client || "")} · ${esc(proj.data.status || "Active")} ·
      Contract ${cad(contractValue(proj, cos))} (original ${cad(proj.data.budget)} + approved COs ${cad(coT.approved)})</div></div></div>
    <div class="tabs">${PROJ_TABS.map(([id, l]) => `<button class="tab ${view.projTab === id ? "active" : ""}" data-ptab="${id}">${l}</button>`).join("")}</div>
    <div id="proj-body"></div>`;
  main.querySelector("#back-proj").onclick = () => { view.projectId = null; render(); };
  main.querySelectorAll("[data-ptab]").forEach((b) => b.onclick = () => { view.projTab = b.dataset.ptab; render(); });
  const body = main.querySelector("#proj-body");
  const projFns = { overview: projOverview, schedule: projSchedule, submittals: projSubmittals, cos: projCOs,
     billing: projBilling, jobcost: projJobCost, safety: projSafety };
  if (projFns[view.projTab]) projFns[view.projTab](body, proj);
  else if (view.projTab === "reports") {
    body.innerHTML = `<h2 style="margin-top:0">Project reports</h2>
      <div class="row"><button id="rep-status">Print project status</button>
      <button id="rep-jc">Job cost CSV</button><button id="rep-sch">Schedule CSV</button></div>
      <p class="muted">WIP: billed ${cad(sovTotals(forProject("sov_line", proj.id), proj.data.holdbackPct ?? 10).earned)}
      of contract ${cad(contractValue(proj, cos))}. Draft figures — review before use.</p>`;
    body.querySelector("#rep-status").onclick = () => { if (P5) openPrint(P5.reports.projectStatus({ db, project_id: proj.id, sovTotals, jobCostTotals, changeOrderTotals })); };
    body.querySelector("#rep-jc").onclick = () => { if (P5) downloadFile("job-cost.csv", P5.csv.jobCost({ db, project_id: proj.id }), "text/csv"); };
    body.querySelector("#rep-sch").onclick = () => { if (P5) downloadFile("schedule.csv", P5.csv.schedule({ db, project_id: proj.id }), "text/csv"); };
  } else {
    const def = REGISTERS[view.projTab];
    body.innerHTML = `<h2 style="margin-top:0">${def.label}</h2><div data-reg-body></div>`;
    registerTable(body.querySelector("[data-reg-body]"), view.projTab, { projectId: proj.id }, def.cols, `+ Add ${def.label}`, def.fields);
  }
}

// Generic project-record table (same pattern as bid lines).
function projTable(body, proj, kind, cols, addLabel, fields, extraHtml = "") {
  const lines = forProject(kind, proj.id);
  body.innerHTML = `<div class="row"><div class="spacer"></div><button class="primary" id="add-pline">${addLabel}</button></div>
    ${lines.length ? `<table><tr>${cols.map((c) => `<th class="${c.num ? "num" : ""}">${c.label}</th>`).join("")}<th></th></tr>
      ${lines.map((l) => `<tr>${cols.map((c) => `<td class="${c.num ? "num" : ""}">${esc(c.fmt ? c.fmt(l.data) : l.data[c.id] ?? "")}</td>`).join("")}
        <td><button class="small" data-edit="${l.id}">Edit</button>
        <button class="small danger" data-del="${l.id}">Delete</button></td></tr>`).join("")}</table>`
      : `<div class="empty">Nothing here yet. Starts empty — your data only.</div>`}
    <div id="proj-extra">${extraHtml}</div>`;
  const openForm = (existing) => formModal(existing ? `Edit — ${addLabel.replace("+ Add ", "")}` : addLabel,
    fields.map((f) => ({ ...f, value: existing ? existing.data[f.id] : f.value })),
    (v) => { if (existing) updateRecord(existing, v); else addRecord(kind, v, null, proj.id); render(); });
  body.querySelector("#add-pline").onclick = () => openForm(null);
  body.querySelectorAll("[data-edit]").forEach((b) => b.onclick = () => openForm(db.records.find((r) => r.id === b.dataset.edit)));
  body.querySelectorAll("[data-del]").forEach((b) => b.onclick = () => { deleteRecord(db.records.find((r) => r.id === b.dataset.del)); render(); });
  return lines;
}

function projOverview(body, proj) {
  const today = new Date().toISOString().slice(0, 10);
  const sch = scheduleSummary(forProject("schedule_task", proj.id), today);
  const subs = submittalSummary(forProject("submittal", proj.id));
  const sov = sovTotals(forProject("sov_line", proj.id), proj.data.holdbackPct ?? 10);
  const jc = jobCostTotals(forProject("job_cost", proj.id));
  body.innerHTML = `<div class="grid">
    <div class="card"><div class="kpi">${cad(contractValue(proj, forProject("change_order", proj.id)))}</div><div class="muted">Contract value (incl. approved COs)</div></div>
    <div class="card"><div class="kpi">${sov.percentComplete.toFixed(1)}%</div><div class="muted">Billed progress (SOV earned)</div></div>
    <div class="card"><div class="kpi">${cad(sov.currentDue)}</div><div class="muted">Current billing due (net of holdback)</div></div>
    <div class="card"><div class="kpi">${sch.done}/${sch.total}</div><div class="muted">Schedule tasks complete${sch.overdue ? ` · <b>${sch.overdue} overdue</b>` : ""}</div></div>
    <div class="card"><div class="kpi">${subs.submitted + subs.revise}</div><div class="muted">Submittals awaiting action</div></div>
    <div class="card"><div class="kpi">${cad(jc.variance)}</div><div class="muted">Job-cost variance (budget − actual)</div></div>
    </div>
    <div class="card" style="margin-top:14px"><h3>Project settings</h3>
    <p class="muted">Holdback ${esc(proj.data.holdbackPct ?? 10)}% · Status ${esc(proj.data.status || "Active")}</p>
    <button id="edit-proj">Edit project</button></div>`;
  body.querySelector("#edit-proj").onclick = () => formModal("Edit project", [
    { id: "title", label: "Project name", value: proj.data.title }, { id: "client", label: "Client", value: proj.data.client },
    { id: "budget", label: "Original contract / budget (CAD)", type: "number", value: proj.data.budget },
    { id: "holdbackPct", label: "Holdback %", type: "number", value: proj.data.holdbackPct ?? 10 },
    { id: "status", label: "Status", type: "select", options: ["Active", "On hold", "Complete"], value: proj.data.status },
  ], (v) => { updateRecord(proj, v); render(); });
}

function projSchedule(body, proj) {
  const today = new Date().toISOString().slice(0, 10);
  const tasks = forProject("schedule_task", proj.id);
  const sch = scheduleSummary(tasks, today);
  body.innerHTML = `<h2 style="margin-top:0">Schedule</h2>
    <p class="muted">${sch.done}/${sch.total} complete · ${sch.inProgress} in progress · ${sch.overdue} overdue.</p><div id="t"></div>`;
  projTable(body.querySelector("#t"), proj, "schedule_task",
    [{ id: "title", label: "Task" }, { id: "owner", label: "Owner" }, { id: "start", label: "Start" },
     { id: "finish", label: "Finish" }, { id: "status", label: "Status" },
     { id: "pct", label: "%", num: true, fmt: (d) => `${Number(d.percentComplete) || 0}%` }],
    "+ Add schedule task",
    [{ id: "title", label: "Task *" }, { id: "owner", label: "Owner / trade" },
     { id: "start", label: "Start", type: "date" }, { id: "finish", label: "Finish", type: "date" },
     { id: "status", label: "Status", type: "select", options: ["Not started", "In progress", "Complete", "Delayed"] },
     { id: "percentComplete", label: "% complete", type: "number", value: 0 },
     { id: "notes", label: "Notes" }]);
}

function projSubmittals(body, proj) {
  const subs = forProject("submittal", proj.id);
  const s = submittalSummary(subs);
  body.innerHTML = `<h2 style="margin-top:0">Submittals</h2>
    <p class="muted">${s.total} total · ${s.submitted} submitted · ${s.approved + s.approvedAsNoted} approved · ${s.revise} revise & resubmit.</p><div id="t"></div>`;
  projTable(body.querySelector("#t"), proj, "submittal",
    [{ id: "title", label: "Submittal" }, { id: "specSection", label: "Spec section" },
     { id: "submitted", label: "Submitted" }, { id: "requiredBy", label: "Required by" }, { id: "status", label: "Status" }],
    "+ Add submittal",
    [{ id: "title", label: "Submittal *" }, { id: "specSection", label: "Spec section" },
     { id: "submitted", label: "Date submitted", type: "date" }, { id: "requiredBy", label: "Required by", type: "date" },
     { id: "status", label: "Status", type: "select", options: ["Draft", "Submitted", "Approved", "Approved as noted", "Revise & resubmit", "Rejected"] },
     { id: "notes", label: "Notes" }]);
}

function projCOs(body, proj) {
  const cos = forProject("change_order", proj.id);
  const t = changeOrderTotals(cos);
  body.innerHTML = `<h2 style="margin-top:0">Change Orders</h2>
    <p class="muted">Only <b>Approved</b> COs change the contract value. Pending exposure: ${cad(t.pending)}.</p><div id="t"></div>`;
  projTable(body.querySelector("#t"), proj, "change_order",
    [{ id: "title", label: "CO" }, { id: "number", label: "#" },
     { id: "amount", label: "Amount", num: true, fmt: (d) => cad(d.amount) },
     { id: "days", label: "Days", num: true }, { id: "status", label: "Status" }, { id: "date", label: "Date" }],
    "+ Add change order",
    [{ id: "title", label: "Description *" }, { id: "number", label: "CO number" },
     { id: "amount", label: "Amount (CAD, negative = credit)", type: "number" },
     { id: "days", label: "Schedule impact (days)", type: "number", value: 0 },
     { id: "status", label: "Status", type: "select", options: ["Draft", "Pending", "Approved", "Rejected"] },
     { id: "date", label: "Date", type: "date" }, { id: "notes", label: "Notes" }],
    `<div class="card" style="margin-top:14px"><h3>Contract value</h3>
     <table><tr><td>Original contract</td><td class="num">${cad(proj.data.budget)}</td></tr>
     <tr><td>Approved COs (${cos.filter((c) => c.data.status === "Approved").length})</td><td class="num">${cad(t.approved)}</td></tr>
     <tr><td><b>Current contract value</b></td><td class="num"><b>${cad(contractValue(proj, cos))}</b></td></tr>
     <tr><td>Pending COs (not in contract)</td><td class="num">${cad(t.pending)}</td></tr></table></div>`);
}

function projBilling(body, proj) {
  const lines = forProject("sov_line", proj.id);
  const holdbackPct = proj.data.holdbackPct ?? 10;
  const t = sovTotals(lines, holdbackPct);
  body.innerHTML = `<h2 style="margin-top:0">Billing — Schedule of Values</h2>
    <p class="muted">Holdback ${esc(holdbackPct)}% withheld from earned value. Update % complete and previously billed per line each billing period.</p><div id="t"></div>`;
  projTable(body.querySelector("#t"), proj, "sov_line",
    [{ id: "title", label: "SOV line" },
     { id: "scheduledValue", label: "Scheduled", num: true, fmt: (d) => cad(d.scheduledValue) },
     { id: "percentComplete", label: "% complete", num: true, fmt: (d) => `${Number(d.percentComplete) || 0}%` },
     { id: "earned", label: "Earned", num: true, fmt: (d) => cad((Number(d.scheduledValue) || 0) * Math.min(100, Math.max(0, Number(d.percentComplete) || 0)) / 100) },
     { id: "previouslyBilled", label: "Prev. billed (net)", num: true, fmt: (d) => cad(d.previouslyBilled) }],
    "+ Add SOV line",
    [{ id: "title", label: "SOV line *" },
     { id: "scheduledValue", label: "Scheduled value (CAD)", type: "number" },
     { id: "percentComplete", label: "% complete (0-100)", type: "number", value: 0 },
     { id: "previouslyBilled", label: "Previously billed, net of holdback (CAD)", type: "number", value: 0 }],
    `<div class="card" style="margin-top:14px"><h3>Billing summary</h3>
     <table><tr><td>Scheduled total</td><td class="num">${cad(t.scheduled)}</td></tr>
     <tr><td>Earned to date (${t.percentComplete.toFixed(1)}%)</td><td class="num">${cad(t.earned)}</td></tr>
     <tr><td>Less holdback ${esc(holdbackPct)}%</td><td class="num">−${cad(t.holdback)}</td></tr>
     <tr><td>Net earned</td><td class="num">${cad(t.netEarned)}</td></tr>
     <tr><td>Less previously billed</td><td class="num">−${cad(t.previouslyBilled)}</td></tr>
     <tr><td><b>Current amount due</b></td><td class="num"><b>${cad(t.currentDue)}</b></td></tr>
     <tr><td>Balance to finish</td><td class="num">${cad(t.balanceToFinish)}</td></tr></table>
     <p class="muted">Draft figures for your review — nothing is invoiced or sent automatically.</p></div>`);
}

function projJobCost(body, proj) {
  const lines = forProject("job_cost", proj.id);
  const t = jobCostTotals(lines);
  body.innerHTML = `<h2 style="margin-top:0">Job Cost</h2>
    <p class="muted">Budget vs committed vs actual, by category. Your figures only — nothing pre-filled.</p><div id="t"></div>`;
  projTable(body.querySelector("#t"), proj, "job_cost",
    [{ id: "title", label: "Cost line" }, { id: "category", label: "Category" },
     { id: "budget", label: "Budget", num: true, fmt: (d) => cad(d.budget) },
     { id: "committed", label: "Committed", num: true, fmt: (d) => cad(d.committed) },
     { id: "actual", label: "Actual", num: true, fmt: (d) => cad(d.actual) },
     { id: "variance", label: "Variance", num: true, fmt: (d) => cad((Number(d.budget) || 0) - (Number(d.actual) || 0)) }],
    "+ Add job cost line",
    [{ id: "title", label: "Cost line *" },
     { id: "category", label: "Category", type: "select", options: ["Material", "Labour", "Subcontract", "Equipment", "Freight", "Other"] },
     { id: "budget", label: "Budget (CAD)", type: "number" },
     { id: "committed", label: "Committed / PO (CAD)", type: "number", value: 0 },
     { id: "actual", label: "Actual to date (CAD)", type: "number", value: 0 }],
    `<div class="card" style="margin-top:14px"><h3>Job cost summary</h3>
     <table><tr><td>Budget</td><td class="num">${cad(t.budget)}</td></tr>
     <tr><td>Committed</td><td class="num">${cad(t.committed)}</td></tr>
     <tr><td>Actual (${t.percentSpent.toFixed(1)}% of budget)</td><td class="num">${cad(t.actual)}</td></tr>
     <tr><td><b>Variance (budget − actual)</b></td><td class="num"><b>${cad(t.variance)}</b></td></tr>
     <tr><td>Remaining (budget − max(committed, actual))</td><td class="num">${cad(t.remaining)}</td></tr></table></div>`);
}

function projSafety(body, proj) {
  const items = forProject("safety_item", proj.id);
  const open = items.filter((i) => i.data.status === "Open").length;
  body.innerHTML = `<h2 style="margin-top:0">Safety</h2>
    <p class="muted">Inspections, toolbox talks, incidents and corrective actions. ${open} open item(s).</p><div id="t"></div>`;
  projTable(body.querySelector("#t"), proj, "safety_item",
    [{ id: "title", label: "Item" }, { id: "type", label: "Type" }, { id: "date", label: "Date" },
     { id: "owner", label: "Owner" }, { id: "status", label: "Status" }],
    "+ Add safety item",
    [{ id: "title", label: "Item *" },
     { id: "type", label: "Type", type: "select", options: ["Inspection", "Toolbox talk", "Incident", "Near miss", "Corrective action", "Training"] },
     { id: "date", label: "Date", type: "date" }, { id: "owner", label: "Owner" },
     { id: "status", label: "Status", type: "select", options: ["Open", "Closed"] },
     { id: "notes", label: "Notes", type: "textarea" }]);
}

const LIB = [["suppliers", "Suppliers", "supplier", [{ id: "name", label: "Name *" }, { id: "contact", label: "Contact" }, { id: "email", label: "Email" }, { id: "notes", label: "Notes" }]],
  ["products", "Products", "product", [{ id: "name", label: "Name *" }, { id: "unit", label: "Unit", value: "EA" }, { id: "notes", label: "Notes" }]],
  ["rates", "Rates", "rate", [{ id: "name", label: "Rate name *" }, { id: "unit", label: "Unit", value: "EA" }, { id: "amount", label: "Amount (CAD) — your rate, never pre-filled", type: "number" }]],
  ["standards", "Standards references", "standard", [{ id: "title", label: "Standard (e.g. AWMAC/NAAWS) *" }, { id: "notes", label: "What to check" }]],
  ["certs", "Certifications", "certification", [{ id: "title", label: "Certification *" }, { id: "expiry", label: "Expiry", type: "date" }]],
  ["templates", "Templates", "template", [{ id: "title", label: "Template name *" }, { id: "notes", label: "Notes", type: "textarea" }]],
  ["equipment", "Equipment", "equipment", []],
  ["intake", "Intake forms", "intake_form", []]];
function vLibrary(main) {
  const [tabId, label, kind, fields] = LIB.find((l) => l[0] === view.libTab) || LIB[0];
  if (tabId === "equipment" || tabId === "intake" || tabId === "templates") {
    main.innerHTML = `<h1>Library</h1><p class="sub">Your own references. Starts empty.</p>
      <div class="tabs">${LIB.map(([id, l]) => `<button class="tab ${tabId === id ? "active" : ""}" data-lib="${id}">${l}</button>`).join("")}</div>
      <div data-p5-lib></div>`;
    main.querySelectorAll("[data-lib]").forEach((b) => b.onclick = () => { view.libTab = b.dataset.lib; render(); });
    mountP5(main.querySelector("[data-p5-lib]"), tabId === "intake" ? "intake" : tabId);
    return;
  }
  const items = byKind(kind);
  main.innerHTML = `<h1>Library</h1><p class="sub">Your own references. Starts empty — no invented suppliers, products or rates.</p>
    <div class="tabs">${LIB.map(([id, l]) => `<button class="tab ${tabId === id ? "active" : ""}" data-lib="${id}">${l}</button>`).join("")}</div>
    <div class="row"><h2 style="margin:0">${label}</h2><div class="spacer"></div><button class="primary" id="add-lib">+ Add</button></div>
    ${items.length ? `<table>${items.map((r) => `<tr><td><b>${esc(r.title)}</b></td>
      <td class="muted">${esc(Object.entries(r.data).filter(([k]) => !["title", "name"].includes(k)).map(([k, v]) => `${k}: ${v}`).join(" · "))}</td>
      <td class="row"><button class="small" data-edit-lib="${r.id}">Edit</button><button class="small danger" data-del="${r.id}">Delete</button></td></tr>`).join("")}</table>`
      : `<div class="empty">Empty. Add your first ${label.toLowerCase()} entry.</div>`}`;
  main.querySelectorAll("[data-lib]").forEach((b) => b.onclick = () => { view.libTab = b.dataset.lib; render(); });
  main.querySelector("#add-lib").onclick = () => formModal(`Add — ${label}`, fields, (v) => { addRecord(kind, v); render(); });
  main.querySelectorAll("[data-del]").forEach((b) => b.onclick = () => { deleteRecord(db.records.find((r) => r.id === b.dataset.del)); render(); });
  main.querySelectorAll("[data-edit-lib]").forEach((b) => b.onclick = () => {
    const r = db.records.find((x) => x.id === b.dataset.editLib);
    formModal(`Edit — ${label}`, fields.map((f) => ({ ...f, value: r.data[f.id] })), (v) => { updateRecord(r, v); render(); });
  });
}

function vManage(main) {
  const tabs = [["inbox", "Inbox & alerts"], ["automations", "Automations"], ["reports", "Reports"], ["intake", "Intake"], ["import", "Bulk import"], ["settings", "Settings & AI"], ["data", "Data & backup"], ["audit", "Audit"]];
  main.innerHTML = `<h1>Manage</h1><p class="sub">Alerts, settings, backup and audit trail.</p>
    <div class="tabs">${tabs.map(([id, l]) => `<button class="tab ${view.manageTab === id ? "active" : ""}" data-m="${id}">${l}</button>`).join("")}</div>
    <div id="m-body"></div>`;
  main.querySelectorAll("[data-m]").forEach((b) => b.onclick = () => { view.manageTab = b.dataset.m; render(); });
  const body = main.querySelector("#m-body");
  if (["automations", "reports", "intake", "import"].includes(view.manageTab)) {
    mountP5(body, view.manageTab);
  } else if (view.manageTab === "inbox") {
    const soon = byKind("opportunity").filter((o) => o.data.closing && !["Won", "Lost", "No-bid"].includes(o.data.status));
    const pending = byKind("ai_finding").filter((f) => f.data.status === "Pending review");
    body.innerHTML = `${pending.length ? `<div class="notice">${pending.length} draft finding(s) awaiting review in Documents & review.</div>` : ""}
      ${soon.length ? `<table><tr><th>Tender</th><th>Closing</th></tr>${soon.map((o) => `<tr><td>${esc(o.data.title)}</td><td>${esc(o.data.closing)}</td></tr>`).join("")}</table>`
        : `<div class="empty">No alerts. Deadlines and pending reviews will show here.</div>`}`;
  } else if (view.manageTab === "audit") {
    body.innerHTML = db.audit.length ? `<table><tr><th>When</th><th>Action</th><th>Summary</th></tr>
      ${db.audit.slice(0, 100).map((a) => `<tr><td class="muted">${esc(a.at.slice(0, 16).replace("T", " "))}</td><td>${esc(a.action)}</td><td>${esc(a.summary)}</td></tr>`).join("")}</table>`
      : `<div class="empty">No activity yet.</div>`;
  } else if (view.manageTab === "data") {
    body.innerHTML = `<div class="card"><h3>Backup / restore</h3>
      <p class="muted">Your data lives only on this machine. Export a JSON backup regularly — updates never touch your data,
      but a backup protects you if the computer dies. AI keys are <b>never</b> included in backups.</p>
      <div class="row"><button class="primary" id="export">Export backup (JSON)</button>
      <label style="margin:0">Import backup <input type="file" id="import" accept=".json" style="width:auto"></label></div>
      <p class="muted">${db.records.length} records · ${db.audit.length} audit entries</p>
      <p class="muted">Storage: ${storageInfo.mode === "sqlite"
        ? `SQLite (schema v${storageInfo.schemaVersion}) — ${esc(storageInfo.dbPath)}`
        : "browser local storage (preview mode)"}. App updates never touch this data;
      a backup copy is made automatically before any database migration.</p></div>
      <div class="card" style="margin-top:14px"><h3>Updates</h3><p class="muted" id="upd-status">Checking…</p>
      <button id="upd-check">Check for updates</button></div>`;
    body.querySelector("#export").onclick = () => {
      const blob = new Blob([JSON.stringify({ exportedAt: now(), records: db.records, audit: db.audit, settings: { ...db.settings } }, null, 2)], { type: "application/json" });
      const a = document.createElement("a"); a.href = URL.createObjectURL(blob);
      a.download = `estimator-hub-backup-${new Date().toISOString().slice(0, 10)}.json`; a.click();
    };
    body.querySelector("#import").onchange = async (e) => {
      const file = e.target.files[0]; if (!file) return;
      try {
        const parsed = JSON.parse(await file.text());
        if (!Array.isArray(parsed.records)) throw new Error("Not an ESTIMATOR HUB backup.");
        if (!confirm(`Replace current data with backup (${parsed.records.length} records)?`)) return;
        db.records = parsed.records; db.audit = parsed.audit || [];
        if (parsed.settings) db.settings = { ...db.settings, ...parsed.settings };
        audit("import", `Backup restored (${parsed.records.length} records)`); save(); render();
      } catch (err) { alert("Import failed: " + err.message); }
    };
    const updStatus = body.querySelector("#upd-status");
    const doCheck = () => checkForUpdates().then((u) => {
      updStatus.textContent = u.available ? `Version ${u.version} available.` : u.error ? `Could not check (${u.error}).` : "You are on the latest version.";
      if (u.available) { const b = document.createElement("button"); b.textContent = "Download & install update"; b.onclick = () => installUpdate(); updStatus.after(b); }
    });
    body.querySelector("#upd-check").onclick = doCheck; doCheck();
  } else {
    const s = db.settings;
    body.innerHTML = `<div class="card"><h3>Company</h3>
      <label>Company name (proposal header)</label><input id="set-company" value="${esc(s.company)}">
      <div data-logo-up style="margin-top:12px"></div>
      ${s.logoDataUrl ? `<div style="margin-top:8px">${P4 ? P4.logoHtml({ dataUrl: s.logoDataUrl }) : ""} <button class="small danger" id="logo-remove">Remove logo</button></div>` : ""}
      <h3 style="margin-top:22px">AI connection — Free License</h3>
      <p class="muted">Default is <b>No AI</b> and everything works manually. If you enable AI, it uses <b>your own key and your own account</b> —
      the cost, if any, is yours. Your key is stored only in the Windows Credential Manager on this machine,
      never in backups, logs or exports. Ollama and copy-prompt are free alternatives.</p>
      <label>Mode</label><select id="set-mode">
        ${[["none", "No AI (free, manual)"], ["byo", "My own API key"], ["ollama", "Ollama local (free, offline)"], ["copy", "Copy-prompt only"]]
          .map(([v, l]) => `<option value="${v}" ${s.aiMode === v ? "selected" : ""}>${l}</option>`).join("")}</select>
      <label>Provider (own key)</label><select id="set-provider">
        ${[["gemini", "Google Gemini (has a free tier)"], ["openai", "OpenAI"], ["anthropic", "Anthropic Claude"], ["openrouter", "OpenRouter (your key)"]]
          .map(([v, l]) => `<option value="${v}" ${s.aiProvider === v ? "selected" : ""}>${l}</option>`).join("")}</select>
      <label>Model (blank = default)</label><input id="set-model" value="${esc(s.aiModel)}">
      <label>API key <span class="muted" id="key-status"></span></label>
      <input id="set-key" type="password" placeholder="Paste your key — saved to Windows Credential Manager" autocomplete="off">
      <div class="row" style="margin-top:8px"><button id="key-save">Save key</button><button id="key-remove" class="danger">Remove key</button>
      <button id="key-test">Test connection</button></div>
      <label>Ollama URL</label><input id="set-ollama-url" value="${esc(s.ollamaUrl)}">
      <label>Ollama model</label><input id="set-ollama-model" value="${esc(s.ollamaModel)}" placeholder="llama3.1">
      <label>Custom OpenAI-compatible endpoint (optional, your server)</label>
      <input id="set-custom-endpoint" value="${esc(s.customEndpoint || "")}" placeholder="https://your-server.example/v1">
      <p class="muted">Custom endpoint uses your saved key for provider "openrouter"/custom in the desktop app. Leave blank unless you run your own gateway.</p>
      <div class="row" style="margin-top:18px"><button class="primary" id="set-save">Save settings</button></div>
      <p class="muted" id="set-msg"></p></div>`;
    const msg = body.querySelector("#set-msg");
    const refreshKeyStatus = async () => {
      const has = await aiKeyStatus(body.querySelector("#set-provider").value);
      body.querySelector("#key-status").textContent = has ? "— a key is saved on this machine ✓" : "— no key saved";
    };
    refreshKeyStatus();
    if (P4) {
      const up = body.querySelector("[data-logo-up]");
      up.innerHTML = P4.uploadHtml({ logo: true, title: "Company logo", hint: "PNG/JPG, stays on this machine, used on proposals." });
      P4.wireUpload(up, { onFile: (data) => { db.settings.logoDataUrl = data.dataUrl || ""; audit("settings", "Logo updated"); save(); render(); },
        onError: (e) => alert(e.message) }, { logo: true });
      const rm = body.querySelector("#logo-remove");
      if (rm) rm.onclick = () => { db.settings.logoDataUrl = ""; save(); render(); };
    }
    body.querySelector("#set-provider").onchange = refreshKeyStatus;
    body.querySelector("#set-save").onclick = () => {
      db.settings = { ...db.settings, company: body.querySelector("#set-company").value,
        aiMode: body.querySelector("#set-mode").value, aiProvider: body.querySelector("#set-provider").value,
        aiModel: body.querySelector("#set-model").value, ollamaUrl: body.querySelector("#set-ollama-url").value,
        ollamaModel: body.querySelector("#set-ollama-model").value,
        customEndpoint: body.querySelector("#set-custom-endpoint").value };
      audit("settings", "Settings updated"); save(); msg.textContent = "Settings saved.";
    };
    body.querySelector("#key-save").onclick = async () => {
      const key = body.querySelector("#set-key").value.trim(); if (!key) return;
      const provider = body.querySelector("#set-provider").value;
      try {
        if (inTauri()) await tauriInvoke("ai_key_set", { provider, key });
        else sessionKey = key;
        body.querySelector("#set-key").value = ""; msg.textContent = "Key saved on this machine only.";
      } catch (e) { msg.textContent = "Could not save key: " + e.message; }
      refreshKeyStatus();
    };
    body.querySelector("#key-remove").onclick = async () => {
      const provider = body.querySelector("#set-provider").value;
      try { if (inTauri()) await tauriInvoke("ai_key_remove", { provider }); else sessionKey = ""; msg.textContent = "Key removed."; }
      catch (e) { msg.textContent = "Could not remove key: " + e.message; }
      refreshKeyStatus();
    };
    body.querySelector("#key-test").onclick = async () => {
      msg.textContent = "Testing…";
      try { const out = await callAi("Reply with exactly: OK"); msg.textContent = "Connection works. Reply: " + String(out).slice(0, 60); }
      catch (e) { msg.textContent = "Test failed: " + e.message; }
    };
  }
}

initDb().then(render);
