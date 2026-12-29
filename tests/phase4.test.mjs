// Phase 4 pure-logic tests. phase4.js is a classic browser script (UMD-ish
// guard), so load it with vm: once with a fake `module` (exports path) and
// once browser-style (window.Phase4, no module) to prove both work.
import assert from "node:assert";
import fs from "node:fs";
import vm from "node:vm";
import path from "node:path";
import { fileURLToPath } from "node:url";

const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../src/phase4.js"), "utf8");

const modSandbox = { console, module: { exports: {} } };
vm.runInNewContext(src, modSandbox);
const P = modSandbox.module.exports;
assert.equal(typeof P.consistencyCheck, "function", "UMD exports path");

const browserSandbox = { console, window: {} };
vm.runInNewContext(src, browserSandbox);
assert.equal(typeof browserSandbox.window.Phase4.parseTakeoffOutput, "function", "window.Phase4 path");
assert.equal(browserSandbox.window.Phase4.PREFILL_PASSES.length, 7);

// --- escaping / formatting ---
assert.equal(P.esc('<a href="x">&\''), "&lt;a href=&quot;x&quot;&gt;&amp;&#39;");
assert.equal(P.formatBytes(500), "500 B");
assert.equal(P.formatBytes(2048), "2.0 KB");
assert.equal(P.formatBytes(11 * 1024 * 1024), "11.00 MB");

// --- 1. file classification / validation / record shape ---
assert.equal(P.classifyFile({ name: "A-501.PDF", type: "" }).kind, "pdf");
assert.equal(P.classifyFile({ name: "logo.png", type: "image/png" }).isImage, true);
assert.equal(P.classifyFile({ name: "spec.txt", type: "" }).kind, "text");
assert.equal(P.classifyFile({ name: "model.dwg", type: "" }).kind, "other");
assert.equal(P.sanitizeStoredName("../../etc/pass wd.pdf", "abc123"), "abc123-pass-wd.pdf");
assert.equal(P.sanitizeStoredName("..\\evil.exe"), "evil.exe");

const big = P.validateUpload({ name: "drawings.pdf", type: "application/pdf", size: 11 * 1024 * 1024 });
assert.equal(big.ok, true, "large file warns, does not hard-fail");
assert.match(big.warnings.join(" "), /Large file/);
assert.equal(P.validateUpload({ name: "x.pdf", size: 0 }).ok, false);
assert.equal(P.validateLogo({ name: "logo.pdf", type: "application/pdf", size: 100 }).ok, false);
assert.match(P.validateLogo({ name: "logo.jpg", type: "image/jpeg", size: 100 }).warnings.join(" "), /PNG or SVG/);

const rec = P.fileRecordData(
  { name: "spec.pdf", type: "application/pdf", size: 1234 },
  { id: "id1", dataUrl: "data:application/pdf;base64,AAAA", category: "document" });
assert.equal(rec.title, "spec.pdf");
assert.equal(rec.storedName, "id1-spec.pdf");
assert.equal(rec.storage, "dataUrl");
assert.equal(rec.kind, "pdf");
assert.equal(P.base64FromDataUrl(rec.dataUrl), "AAAA");
assert.equal(P.safeDataUrl("data:text/html;base64,PHNjcmlwdD4=", "image"), "", "never embed html data URLs");
assert.equal(P.safeDataUrl("data:image/png;base64,AAAA", "image"), "data:image/png;base64,AAAA");

// readFile: dataUrl fallback + text extraction, and fileSave path (fake File)
class FakeFileReader {
  readAsDataURL(file) { this.result = file._dataUrl; queueMicrotask(() => this.onload()); }
  readAsText(file) { this.result = file._text || ""; queueMicrotask(() => this.onload()); }
}
const fileSandbox = { console, module: { exports: {} }, FileReader: FakeFileReader };
vm.runInNewContext(src, fileSandbox);
const PF = fileSandbox.module.exports;
const txtFile = { name: "notes.txt", type: "text/plain", size: 12,
  _dataUrl: "data:text/plain;base64,aGVsbG8=", _text: "hello tender",
  text: async () => "hello tender" };
const stored = await PF.readFile(txtFile, {}, {});
assert.equal(stored.storage, "dataUrl");
assert.equal(stored.text, "hello tender");
const savedViaTauri = await PF.readFile(txtFile,
  { fileSave: async (name, b64) => { assert.equal(b64, "aGVsbG8="); return { storedName: "srv-" + name }; } }, {});
assert.equal(savedViaTauri.storage, "tauri-file");
assert.equal(savedViaTauri.storedName, "srv-notes.txt");
assert.equal(savedViaTauri.dataUrl, undefined, "non-image bytes not duplicated once file_save exists");
const pdfExtract = await PF.extractText({ name: "a.pdf", type: "application/pdf" });
assert.equal(pdfExtract.extracted, false);
assert.match(pdfExtract.note, /not available offline/);

// --- 2. PDF viewer html ---
const pdfHtml = P.pdfViewerHtml(rec);
assert.match(pdfHtml, /<iframe/);
assert.match(pdfHtml, /WebView2/);
assert.match(P.pdfViewerHtml({ name: "x.pdf", storedName: "x.pdf" }), /file_read/);
assert.match(P.filePreviewHtml({ name: "l.png", mime: "image/png", size: 10, dataUrl: "data:image/png;base64,AAAA" }), /<img/);
assert.doesNotMatch(P.filePreviewHtml({ name: "<script>.png", mime: "image/png", size: 10, dataUrl: "data:text/html,evil" }), /<script>/);

// --- 3. Prefill 7 passes ---
assert.deepEqual(P.PREFILL_PASSES.map((p) => p.id), [1, 2, 3, 4, 5, 6, 7]);
const prompt3 = P.buildPrefillPrompt(3, {
  opp: { title: "Library", client: "GC", closing: "2027-01-15" },
  documents: [{ title: "Spec", text: "12 base cabinets in Room 101." }],
});
assert.match(prompt3, /pass 3 of 7/);
assert.match(prompt3, /LABEL \| VALUE \| EVIDENCE/);
assert.match(prompt3, /12 base cabinets/);
assert.match(prompt3, /never invent/);
assert.equal(P.buildAllPrefillPrompts({ documents: [] }).length, 7);
assert.throws(() => P.buildPrefillPrompt(99, {}), /Unknown prefill pass/);

const findings = P.parsePrefillOutput([
  "```",
  "LABEL | VALUE | EVIDENCE",
  "- Closing date/time | 2027-01-15 14:00 | Spec p.2: closes Jan 15",
  "Site visit | NOT FOUND | (searched documents)",
  "Client / GC: Acme Builders",
  "random prose without structure",
  "```",
].join("\n"), 1, "Copy-prompt");
assert.equal(findings.length, 3);
assert.equal(findings[0].label, "Closing date/time");
assert.equal(findings[0].status, "Pending review");
assert.equal(findings[0].pass, 1);
assert.equal(findings[1].notFound, true);
assert.equal(findings[2].value, "Acme Builders");
const findingRec = P.prefillFindingRecordData(findings[0]);
assert.equal(findingRec.status, "Pending review");
assert.match(findingRec.body, /Evidence:/);
// Human gate: unaccepted / NOT FOUND findings cannot be applied.
assert.throws(() => P.applyPrefillFinding(findings[0], { onAcceptFinding: () => {} }), /accepted by a human/);
assert.throws(() => P.applyPrefillFinding({ ...findings[1], status: "Accepted" }, { onAcceptFinding: () => {} }), /NOT FOUND/);
let applied = null;
P.applyPrefillFinding({ ...findings[0], status: "Accepted" }, { applyField: (l, v) => { applied = [l, v]; } });
assert.deepEqual(applied, ["Closing date/time", "2027-01-15 14:00"]);

// --- 4. Consistency check (deterministic) ---
const bad = P.consistencyCheck({
  today: "2027-01-10",
  opp: { title: "Library", client: "", closing: "2027-01-05", status: "Estimating",
         bidStart: [true, false], markups: { contingencyPct: 0, overheadPct: 0, profitPct: 0, taxPct: 0 },
         standardsCheck: { s1: "Not checked" } },
  documents: [{ title: "Spec", text: "" }],
  takeoffLines: [{ item: "Base cabinets", qty: 0, unit: "" }],
  estimateLines: [{ item: "Cabinets", qty: 10, unitCost: 100, approved: false }],
  quotes: [{ supplier: "WoodCo", scope: "", amount: 0, validUntil: "2027-01-01" }],
  standards: [{ id: "s1", data: { title: "AWMAC" } }],
  findings: [{ status: "Pending review" }],
  proposalTotal: 9999,
});
const titles = bad.map((f) => f.title).join(" | ");
assert.match(titles, /Closing date has passed/);
assert.match(titles, /No approved estimate lines/);
assert.match(titles, /Quote without scope: WoodCo/);
assert.match(titles, /Quote expires before closing/);
assert.match(titles, /Standard not checked: AWMAC/);
assert.match(titles, /Proposal total does not match/);
assert.match(titles, /Document has no text/);
assert.equal(bad[0].severity, "error", "errors sorted first");
assert.equal(P.consistencySummary(bad).ok, false);

const goodInput = {
  today: "2027-01-10",
  opp: { title: "Library", client: "GC", closing: "2027-02-01", status: "Estimating",
         bidStart: [true, true], markups: { taxPct: 13 }, standardsCheck: { s1: "Complies" } },
  documents: [{ title: "Spec", text: "Scope..." }],
  takeoffLines: [{ item: "Base cabinets", qty: 12, unit: "EA" }],
  estimateLines: [{ item: "Cabinets", qty: 10, unitCost: 100, wastePct: 0, approved: true }],
  quotes: [{ supplier: "WoodCo", scope: "Cabinets", amount: 900, validUntil: "2027-03-01" }],
  standards: [{ id: "s1", data: { title: "AWMAC" } }],
  findings: [],
  proposalTotal: 1130, // 1000 + 13% tax, matches approved-lines total
};
assert.deepEqual(P.consistencyCheck(goodInput), []);
assert.equal(P.consistencySummary([]).ok, true);
assert.equal(P.estimateTotals(goodInput.estimateLines, { taxPct: 13 }).total, 1130);
assert.match(P.buildConsistencyPrompt(goodInput, []), /Deterministic checks already found/);
assert.match(P.consistencyHtml(bad), /error\(s\)/);

// --- 5. Ask AI ---
const askPrompt = P.buildAskPrompt("What finish is specified?", goodInput);
assert.match(askPrompt, /QUESTION: What finish is specified\?/);
assert.match(askPrompt, /\[Document title\]/);
assert.match(askPrompt, /Not in the documents provided/);
assert.throws(() => P.buildAskPrompt("  ", {}), /needs a question/);
const answerRec = P.askAnswerRecordData("What finish?", "PLAM [Spec] \"plastic laminate\"", "Ask AI");
assert.equal(answerRec.status, "Pending review");
assert.equal(answerRec.question, "What finish?");

// runAi: consent gate + copy-prompt fallback
let sent = false;
const cancelled = await P.runAi(
  { consentModal: async () => false, callAi: async () => { sent = true; return "x"; } },
  { prompt: "p", onAnswer: () => {} });
assert.equal(cancelled, "cancelled");
assert.equal(sent, false, "nothing sent without consent");
let copied = null;
const viaCopy = await P.runAi(
  { copyPromptModal: (prompt, onPaste) => { copied = prompt; onPaste("pasted answer"); } },
  { prompt: "the prompt", onAnswer: (t, s) => assert.equal(s, "Copy-prompt") });
assert.equal(viaCopy, "copy");
assert.equal(copied, "the prompt");

// --- 6. AI takeoff from drawings ---
const visionPrompt = P.buildTakeoffVisionPrompt({ sheetName: "A-501" });
assert.match(visionPrompt, /ITEM \| QTY \| UNIT \| CONFIDENCE \| EVIDENCE/);
assert.match(visionPrompt, /never invent dimensions/);
assert.match(P.TAKEOFF_COPY_INSTRUCTIONS, /Attach the drawing image/);

const detailed = P.parseTakeoffOutputDetailed([
  "ITEM | QTY | UNIT | CONFIDENCE | EVIDENCE",
  "Base cabinets | 12 | EA | High | Room 101 elevation",
  "Countertop | 1,250 | LF | 85 | dimension string D3",
  "Tall storage | ? | EA | Low | tag unreadable",
  "this line is prose, not a takeoff line",
].join("\n"));
assert.equal(detailed.lines.length, 3);
assert.equal(detailed.skipped.length, 1);
assert.equal(detailed.lines[0].status, "Pending review");
assert.equal(detailed.lines[0].approved, false, "drafts never auto-approved");
assert.equal(detailed.lines[1].qty, 1250);
assert.equal(detailed.lines[1].confidence, "Medium");
assert.equal(detailed.lines[2].qty, null);
assert.equal(detailed.lines[2].confidence, "Low");
const lineRec = P.takeoffLineRecordData(detailed.lines[0], "A-501");
assert.equal(lineRec.status, "Pending review");
assert.equal(lineRec.source, "A-501");
assert.match(P.takeoffDraftHtml(detailed.lines), /Base cabinets/);
assert.match(P.takeoffHtml(), /data-p4-drawing/);
assert.match(P.prefillHtml(findings), /Pass 7/);
assert.match(P.askHtml(), /Ask AI/);
assert.match(P.uploadHtml({ logo: true }), /Company logo/);

console.log("phase4.test.mjs: all assertions passed");
