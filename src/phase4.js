// ESTIMATOR HUB — Phase 4 module (classic script, no bundler, no CDN).
//
// Load AFTER app.js, e.g. <script src="./phase4.js"></script> in index.html
// (coordinator wires this; app.js is a module, so its helpers are NOT on
// window — everything Phase 4 needs from the app arrives via a `ctx` object).
// This file only defines window.Phase4; it runs nothing on load, renders
// nothing by itself, and cannot break app.js (IIFE, no globals leaked).
//
// Rules honoured everywhere below (same as the rest of the app):
//   - Zero spend, no embedded keys, starts empty, deterministic math.
//   - AI output is ALWAYS a draft {status:"Pending review"}; nothing is
//     applied until a human accepts it through a ctx callback.
//   - Consent before sending: wire* helpers call ctx.consentModal(what)
//     before ctx.callAi(prompt) when provided; copy-prompt is the fallback.
//   - All user/AI text is HTML-escaped before it reaches innerHTML.
//
// ctx contract (all optional unless a wire* function needs it):
//   ctx.consentModal(what)      -> Promise<boolean>   (app.js consentModal)
//   ctx.callAi(prompt)          -> Promise<string>    (app.js callAi, text only)
//   ctx.callAiVision(prompt, dataUrl) -> Promise<string>  (future; optional)
//   ctx.copyPromptModal(prompt, onPaste)              (app.js copyPromptModal)
//   ctx.tauriInvoke(cmd, args)  -> Promise<any>       (app.js tauriInvoke)
//   ctx.fileSave(name, base64)  -> Promise<{storedName}>  (future Rust cmd)
//   ctx.onFile(recordData, meta), ctx.onError(err), ctx.onFindings(findings),
//   ctx.onAcceptFinding(f), ctx.onRejectFinding(f), ctx.onAnswer(data, raw),
//   ctx.onAcceptLine(line), ctx.onRejectLine(line), ctx.onDeleteFile(file),
//   ctx.getInput() -> consistency input, ctx.rerender()
//
// Tauri today (src-tauri/src/lib.rs + db.rs) exposes only:
//   ai_key_set, ai_key_status, ai_key_remove, ai_call, db_load, db_save,
//   db_info. There is NO file_save yet, and db.rs already creates a files/
//   folder under %APPDATA%. Proposed Rust contract when the coordinator adds
//   it:  file_save {name, base64} -> {storedName}
//        file_read {storedName}   -> {base64, mime}
//        file_delete {storedName} -> {}
// Until then readFile() falls back to storing a dataUrl in the record's
// data (works in SQLite JSON + backups, but bloats both — hence the >10 MB
// warning). PDF.js is NOT bundled (not in node_modules / npm cache, and no
// CDN is allowed), so PDFs render in WebView2's native viewer via
// iframe/object-URL; PDF text extraction is honestly unavailable offline.
(function (root, factory) {
  var api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.Phase4 = api;
})(typeof window !== "undefined" ? window : typeof globalThis !== "undefined" ? globalThis : null, function () {
  "use strict";

  // ---------- small pure helpers ----------
  var esc = function (s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  };
  var num = function (v) { var n = Number(String(v == null ? "" : v).replace(/[$,]/g, "")); return isFinite(n) ? n : 0; };
  var cad = function (n) {
    return new Intl.NumberFormat("en-CA", { style: "currency", currency: "CAD" }).format(Number(n) || 0);
  };
  var dataOf = function (r) { return (r && r.data && typeof r.data === "object") ? r.data : (r || {}); };
  var arr = function (v) { return Array.isArray(v) ? v : []; };
  var trim = function (s, max) {
    s = String(s == null ? "" : s);
    return s.length > max ? s.slice(0, max) + "\n[…truncated for the prompt — " + (s.length - max) + " more characters not sent]" : s;
  };
  function formatBytes(bytes) {
    var n = Number(bytes) || 0;
    if (n < 1024) return n + " B";
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
    return (n / (1024 * 1024)).toFixed(2) + " MB";
  }

  // Mirror of app.js estimateTotals (approved lines only is the caller's job).
  function estimateTotals(lines, mk) {
    mk = mk || {};
    var subtotal = 0;
    arr(lines).forEach(function (l) {
      var d = dataOf(l);
      subtotal += (num(d.qty) * num(d.unitCost)) * (1 + num(d.wastePct) / 100);
    });
    var contingency = subtotal * num(mk.contingencyPct) / 100;
    var overhead = (subtotal + contingency) * num(mk.overheadPct) / 100;
    var profit = (subtotal + contingency + overhead) * num(mk.profitPct) / 100;
    var beforeTax = subtotal + contingency + overhead + profit;
    var tax = beforeTax * num(mk.taxPct) / 100;
    return { subtotal: subtotal, contingency: contingency, overhead: overhead, profit: profit,
             beforeTax: beforeTax, tax: tax, total: beforeTax + tax };
  }

  // ---------- 1. File / logo uploads ----------
  var LARGE_FILE_BYTES = 10 * 1024 * 1024; // warn above this (dataUrl bloat)
  var IMAGE_EXT = ["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif"];
  var TEXT_EXT = ["txt", "md", "csv", "json", "log"];

  function fileExt(name) {
    var m = String(name || "").toLowerCase().match(/\.([a-z0-9]+)$/);
    return m ? m[1] : "";
  }
  // meta: {name, mime|type, size}. Pure; safe to unit-test.
  function classifyFile(meta) {
    meta = meta || {};
    var name = String(meta.name || "");
    var mime = String(meta.mime || meta.type || "").toLowerCase();
    var ext = fileExt(name);
    var isPdf = mime === "application/pdf" || ext === "pdf";
    var isImage = mime.indexOf("image/") === 0 || IMAGE_EXT.indexOf(ext) !== -1;
    var isText = mime.indexOf("text/") === 0 || mime === "application/json" || TEXT_EXT.indexOf(ext) !== -1;
    var kind = isPdf ? "pdf" : isImage ? "image" : isText ? "text" : "other";
    return { name: name, mime: mime, size: Number(meta.size) || 0, ext: ext,
             kind: kind, isPdf: isPdf, isImage: isImage, isText: isText };
  }
  // Deterministic, path-safe stored name; `id` makes collisions impossible.
  function sanitizeStoredName(name, id) {
    var base = String(name || "file").split(/[\\/]/).pop()
      .replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").replace(/^\.+/, "") || "file";
    if (base.length > 80) {
      var ext = fileExt(base);
      base = base.slice(0, 80 - (ext ? ext.length + 1 : 0)) + (ext ? "." + ext : "");
    }
    return (id ? String(id).replace(/[^A-Za-z0-9_-]/g, "") + "-" : "") + base;
  }
  function validateUpload(meta, opts) {
    opts = opts || {};
    var c = classifyFile(meta);
    var errors = [], warnings = [];
    var warnBytes = opts.warnBytes || LARGE_FILE_BYTES;
    if (!c.name) errors.push("File has no name.");
    if (!c.size) errors.push("File is empty (0 bytes).");
    if (c.size > warnBytes) warnings.push(
      "Large file (" + formatBytes(c.size) + " > " + formatBytes(warnBytes) + "). " +
      "Until the Tauri file_save command exists it is stored as a data URL inside the database/backup, " +
      "which inflates both. Consider a smaller/compressed copy.");
    if (opts.imagesOnly && !c.isImage) errors.push("Only image files are accepted here (got " + (c.mime || c.ext || "unknown") + ").");
    if (opts.acceptKinds && opts.acceptKinds.indexOf(c.kind) === -1)
      errors.push("File type \"" + c.kind + "\" is not accepted here (" + opts.acceptKinds.join(", ") + ").");
    return { ok: errors.length === 0, errors: errors, warnings: warnings, classification: c };
  }
  function validateLogo(meta) {
    var v = validateUpload(meta, { imagesOnly: true, warnBytes: 2 * 1024 * 1024 });
    if (v.classification.isImage && v.classification.ext !== "png" && v.classification.ext !== "svg")
      v.warnings.push("PNG or SVG logos print sharpest on proposals; this file is " + (v.classification.ext || v.classification.mime) + ".");
    return v;
  }
  // Shape stored via addRecord("file", data, oppId) — or, for a logo,
  // addRecord("logo", data) / db.settings.logo = data (coordinator's call).
  function fileRecordData(meta, opts) {
    opts = opts || {};
    var c = classifyFile(meta);
    var data = {
      title: opts.title || c.name,
      name: c.name,
      mime: c.mime,
      size: c.size,
      kind: c.kind,
      category: opts.category || "document", // document | logo | drawing | photo
      storedName: opts.storedName || sanitizeStoredName(c.name, opts.id),
      storage: opts.storage || (opts.dataUrl ? "dataUrl" : "metadata-only"),
      status: "Stored",
      warnings: arr(opts.warnings),
      uploadedAt: opts.uploadedAt || new Date().toISOString(),
    };
    if (opts.dataUrl) data.dataUrl = opts.dataUrl;
    if (typeof opts.text === "string" && opts.text) data.text = opts.text;
    if (opts.note) data.note = opts.note;
    return data;
  }
  function base64FromDataUrl(dataUrl) {
    var m = String(dataUrl || "").match(/^data:[^;,]*;base64,(.*)$/s);
    return m ? m[1] : "";
  }
  // Only ever embed image/PDF data URLs — never data:text/html etc.
  function safeDataUrl(dataUrl, kind) {
    var s = String(dataUrl || "");
    if (kind === "image") return /^data:image\//i.test(s) ? s : "";
    if (kind === "pdf") return /^data:application\/pdf[;,]/i.test(s) ? s : "";
    return /^data:(image\/|application\/pdf[;,])/i.test(s) ? s : "";
  }

  function readAsDataUrl(file) {
    return new Promise(function (resolve, reject) {
      if (typeof FileReader === "undefined") return reject(new Error("FileReader unavailable in this environment."));
      var r = new FileReader();
      r.onload = function () { resolve(String(r.result || "")); };
      r.onerror = function () { reject(r.error || new Error("Could not read file.")); };
      r.readAsDataURL(file);
    });
  }
  // Text extraction: real for .txt/.md/.csv/.json, honest placeholder for PDF.
  var PDF_TEXT_NOTE = "PDF text extraction is not available offline (no PDF parser is bundled and no CDN is used). " +
    "Open the PDF in the viewer, copy the text you need, and paste it as a document — or use copy-prompt with the PDF attached in your own AI chat.";
  function extractText(file, meta) {
    var c = classifyFile(meta || file || {});
    if (c.isPdf) return Promise.resolve({ text: "", note: PDF_TEXT_NOTE, extracted: false });
    if (!c.isText) return Promise.resolve({ text: "", note: "No text extractor for " + (c.mime || c.ext || "this file type") + ".", extracted: false });
    var read = file && typeof file.text === "function" ? file.text()
      : new Promise(function (resolve, reject) {
          var r = new FileReader();
          r.onload = function () { resolve(String(r.result || "")); };
          r.onerror = function () { reject(r.error || new Error("Could not read file.")); };
          r.readAsText(file);
        });
    return read.then(function (text) { return { text: String(text || ""), note: "", extracted: true }; });
  }

  // Read one File -> record data. Tries ctx.fileSave / Tauri file_save first
  // (only when a bridge is actually provided), else dataUrl fallback.
  function readFile(file, ctx, opts) {
    ctx = ctx || {}; opts = opts || {};
    var meta = { name: file && file.name, mime: file && file.type, size: file && file.size };
    var v = opts.logo ? validateLogo(meta) : validateUpload(meta, opts);
    if (!v.ok) return Promise.reject(new Error(v.errors.join(" ")));
    return Promise.all([readAsDataUrl(file), extractText(file, meta).catch(function () { return { text: "", note: "", extracted: false }; })])
      .then(function (parts) {
        var dataUrl = parts[0], extracted = parts[1];
        var base = { category: opts.category || (opts.logo ? "logo" : "document"),
                     id: opts.id, title: opts.title, warnings: v.warnings.slice(),
                     text: extracted.text || undefined,
                     note: extracted.note || undefined };
        var save = ctx.fileSave ? function () { return ctx.fileSave(meta.name, base64FromDataUrl(dataUrl)); }
          : (ctx.tauriInvoke && opts.tryTauriFileSave)
            ? function () { return ctx.tauriInvoke("file_save", { name: meta.name, base64: base64FromDataUrl(dataUrl) }); }
            : null;
        if (!save) return fileRecordData(meta, Object.assign({}, base, { dataUrl: dataUrl, storage: "dataUrl" }));
        return Promise.resolve().then(save).then(function (res) {
          var storedName = (res && (res.storedName || res.stored_name)) || sanitizeStoredName(meta.name, opts.id);
          // Keep the dataUrl only for small images (instant preview/logo);
          // big files live on disk once file_save exists.
          var keepPreview = v.classification.isImage && meta.size <= 2 * 1024 * 1024;
          return fileRecordData(meta, Object.assign({}, base, {
            storage: "tauri-file", storedName: storedName,
            dataUrl: keepPreview ? dataUrl : undefined }));
        }).catch(function (e) {
          var warnings = v.warnings.concat(["file_save unavailable (" + (e && e.message || e) + ") — stored as data URL instead."]);
          return fileRecordData(meta, Object.assign({}, base, { dataUrl: dataUrl, storage: "dataUrl", warnings: warnings }));
        });
      });
  }

  function uploadHtml(opts) {
    opts = opts || {};
    var accept = opts.accept || (opts.logo ? "image/*" : ".pdf,image/*,.txt,.md,.csv,.json");
    return '<div class="card" data-p4-upload>' +
      "<h3>" + esc(opts.title || (opts.logo ? "Company logo" : "Upload files")) + "</h3>" +
      '<p class="muted">' + esc(opts.hint || "Files stay on this machine. Nothing is uploaded anywhere.") + "</p>" +
      '<div class="row"><label style="margin:0">Choose file(s) ' +
      '<input type="file" data-p4-file-input accept="' + esc(accept) + '"' + (opts.multiple === false ? "" : " multiple") + ' style="width:auto"></label>' +
      '<span class="muted" data-p4-upload-status></span></div>' +
      '<div data-p4-upload-warnings></div></div>';
  }
  function wireUpload(container, ctx, opts) {
    ctx = ctx || {}; opts = opts || {};
    if (!container || !container.querySelector) return;
    var input = container.querySelector("[data-p4-file-input]");
    var status = container.querySelector("[data-p4-upload-status]");
    var warnBox = container.querySelector("[data-p4-upload-warnings]");
    if (!input) return;
    function handle(files) {
      var list = Array.prototype.slice.call(files || []);
      if (!list.length) return;
      if (status) status.textContent = "Reading " + list.length + " file(s)…";
      var chain = Promise.resolve(), done = 0;
      list.forEach(function (file) {
        chain = chain.then(function () {
          return readFile(file, ctx, opts).then(function (data) {
            done++;
            if (warnBox && data.warnings.length)
              warnBox.innerHTML += data.warnings.map(function (w) { return '<div class="notice">' + esc(w) + "</div>"; }).join("");
            if (ctx.onFile) ctx.onFile(data, classifyFile(data));
          }).catch(function (e) {
            if (warnBox) warnBox.innerHTML += '<div class="notice">' + esc(file.name) + ": " + esc(e.message) + "</div>";
            if (ctx.onError) ctx.onError(e, file);
          });
        });
      });
      chain.then(function () { if (status) status.textContent = done + " file(s) stored on this machine."; input.value = ""; });
    }
    input.addEventListener("change", function () { handle(input.files); });
    var zone = container.querySelector("[data-p4-upload]") || container;
    zone.addEventListener("dragover", function (e) { e.preventDefault(); });
    zone.addEventListener("drop", function (e) { e.preventDefault(); handle(e.dataTransfer && e.dataTransfer.files); });
  }

  function filePreviewHtml(fileData, opts) {
    opts = opts || {};
    var d = dataOf(fileData);
    var c = classifyFile(d);
    var head = '<div class="row"><b>' + esc(d.name || d.title || "File") + "</b>" +
      '<span class="badge">' + esc(c.kind) + "</span>" +
      '<span class="muted">' + esc(formatBytes(d.size)) + (d.storage ? " · " + esc(d.storage) : "") + "</span></div>";
    var warnings = arr(d.warnings).map(function (w) { return '<div class="notice">' + esc(w) + "</div>"; }).join("");
    var body = "";
    if (c.isImage) {
      var src = safeDataUrl(d.dataUrl, "image") || opts.objectUrl || "";
      body = src ? '<img alt="' + esc(d.name || "image") + '" src="' + esc(src) + '" style="max-width:100%;border-radius:10px;border:1px solid var(--line)">'
                 : '<div class="empty">Image stored as ' + esc(d.storedName || "") + " — preview needs the file_read command.</div>";
    } else if (c.isPdf) {
      body = pdfViewerHtml(d, opts);
    } else if (d.text) {
      body = "<pre>" + esc(trim(d.text, opts.maxText || 4000)) + "</pre>";
    } else {
      body = '<p class="muted">No inline preview for this file type. ' + esc(d.note || "") + "</p>";
    }
    return '<div class="card" style="margin-bottom:10px">' + head + warnings + body + "</div>";
  }
  function fileListHtml(files, opts) {
    opts = opts || {};
    if (!arr(files).length) return '<div class="empty">No files yet. Upload drawings, specs or a logo — they stay on this machine.</div>';
    return arr(files).map(function (f) {
      var d = dataOf(f), id = f.id || d.storedName || d.name || "";
      return '<div class="card" style="margin-bottom:10px"><div class="row"><b>' + esc(d.name || d.title || "File") + "</b>" +
        '<span class="badge">' + esc(classifyFile(d).kind) + "</span>" +
        '<span class="muted">' + esc(formatBytes(d.size)) + "</span><div class=\"spacer\"></div>" +
        '<button class="small" data-p4-file-view="' + esc(id) + '">View</button>' +
        '<button class="small" data-p4-file-download="' + esc(id) + '">Download</button>' +
        '<button class="small danger" data-p4-file-delete="' + esc(id) + '">Delete</button></div>' +
        '<div data-p4-file-slot="' + esc(id) + '"></div></div>';
    }).join("");
  }
  function downloadFile(fileData) {
    var d = dataOf(fileData);
    if (!d.dataUrl || typeof document === "undefined") return false;
    var a = document.createElement("a");
    a.href = d.dataUrl; a.download = d.name || d.storedName || "file"; a.click();
    return true;
  }
  function wireFileList(container, ctx, files) {
    ctx = ctx || {};
    if (!container || !container.querySelectorAll) return;
    var byId = {};
    arr(files).forEach(function (f) { var d = dataOf(f); byId[f.id || d.storedName || d.name] = f; });
    container.querySelectorAll("[data-p4-file-view]").forEach(function (b) {
      b.onclick = function () {
        var f = byId[b.dataset.p4FileView]; if (!f) return;
        if (ctx.onViewFile) return ctx.onViewFile(f);
        var slot = container.querySelector('[data-p4-file-slot="' + b.dataset.p4FileView + '"]');
        if (slot) { slot.innerHTML = filePreviewHtml(f); wirePdfViewer(slot, f, ctx); }
      };
    });
    container.querySelectorAll("[data-p4-file-download]").forEach(function (b) {
      b.onclick = function () {
        var f = byId[b.dataset.p4FileDownload]; if (!f) return;
        if (!downloadFile(f) && ctx.onError) ctx.onError(new Error("Download needs the stored file (file_read command not available yet)."), f);
      };
    });
    container.querySelectorAll("[data-p4-file-delete]").forEach(function (b) {
      b.onclick = function () { var f = byId[b.dataset.p4FileDelete]; if (f && ctx.onDeleteFile) ctx.onDeleteFile(f); };
    });
  }
  function logoHtml(logoData, opts) {
    opts = opts || {};
    var d = dataOf(logoData);
    var src = safeDataUrl(d.dataUrl, "image");
    if (!src) return '<span class="muted">' + esc(opts.fallback || "[No logo uploaded]") + "</span>";
    return '<img alt="Company logo" src="' + esc(src) + '" style="max-height:' + (Number(opts.maxHeight) || 64) + 'px;max-width:260px">';
  }

  // ---------- 2. PDF viewer (WebView2 native; no PDF.js, no CDN) ----------
  function pdfViewerHtml(fileData, opts) {
    opts = opts || {};
    var d = dataOf(fileData);
    var src = opts.objectUrl || safeDataUrl(d.dataUrl, "pdf");
    var height = Number(opts.height) || 640;
    var viewer = src
      ? '<iframe title="' + esc(d.name || "PDF") + '" src="' + esc(src) + '" style="width:100%;height:' + height + 'px;border:1px solid var(--line);border-radius:10px;background:#fff"></iframe>'
      : '<div class="empty">PDF stored as ' + esc(d.storedName || d.name || "") +
        " — inline viewing needs its bytes (dataUrl or the future file_read command).</div>";
    return '<div data-p4-pdf>' + viewer +
      '<p class="muted">Rendered by the built-in WebView2 PDF viewer (page navigation/zoom in its toolbar). ' +
      esc(PDF_TEXT_NOTE) + "</p>" +
      '<div class="row"><button class="small" data-p4-pdf-open>Open in new window</button>' +
      '<button class="small" data-p4-pdf-download>Download copy</button></div></div>';
  }
  function dataUrlToObjectUrl(dataUrl) {
    try {
      var parts = String(dataUrl).split(",");
      var mime = (parts[0].match(/data:([^;]+)/) || [])[1] || "application/octet-stream";
      var bin = atob(parts[1] || "");
      var bytes = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return URL.createObjectURL(new Blob([bytes], { type: mime }));
    } catch (e) { return ""; }
  }
  // Returns a cleanup function that revokes any object URL it created.
  function wirePdfViewer(container, fileData, ctx) {
    ctx = ctx || {};
    if (!container || !container.querySelector) return function () {};
    var d = dataOf(fileData);
    var objectUrl = "";
    var frame = container.querySelector("[data-p4-pdf] iframe");
    // Prefer a blob/object URL over a giant data: URL in the iframe src.
    if (frame && d.dataUrl && typeof URL !== "undefined" && URL.createObjectURL) {
      objectUrl = dataUrlToObjectUrl(d.dataUrl);
      if (objectUrl) frame.src = objectUrl;
    }
    var openBtn = container.querySelector("[data-p4-pdf-open]");
    if (openBtn) openBtn.onclick = function () {
      var url = objectUrl || safeDataUrl(d.dataUrl, "pdf");
      if (url && typeof window !== "undefined") window.open(url, "_blank");
      else if (ctx.onError) ctx.onError(new Error("No PDF bytes available to open yet."), fileData);
    };
    var dlBtn = container.querySelector("[data-p4-pdf-download]");
    if (dlBtn) dlBtn.onclick = function () {
      if (!downloadFile(d) && ctx.onError) ctx.onError(new Error("Download needs the stored file bytes."), fileData);
    };
    return function () { if (objectUrl && URL.revokeObjectURL) URL.revokeObjectURL(objectUrl); };
  }

  // ---------- shared AI plumbing (consent -> callAi, else copy-prompt) ----------
  // onAnswer(text, source) receives the raw AI/copy-paste answer. Resolves
  // "ai" | "copy" | "cancelled" | "unavailable". Never sends without consent
  // when ctx.consentModal is provided; with no callAi it offers copy-prompt.
  function runAi(ctx, opts) {
    ctx = ctx || {}; opts = opts || {};
    var onAnswer = opts.onAnswer || function () {};
    function viaCopy() {
      if (ctx.copyPromptModal) { ctx.copyPromptModal(opts.prompt, function (v) { onAnswer(v, "Copy-prompt"); }); return Promise.resolve("copy"); }
      if (opts.onError) opts.onError(new Error("No AI connection and no copy-prompt handler available."));
      return Promise.resolve("unavailable");
    }
    if (!ctx.callAi) return viaCopy();
    var consent = ctx.consentModal ? Promise.resolve(ctx.consentModal(opts.what || "this prompt")) : Promise.resolve(true);
    return consent.then(function (ok) {
      if (!ok) return "cancelled";
      return Promise.resolve(ctx.callAi(opts.prompt)).then(function (out) {
        onAnswer(String(out || ""), opts.source || "AI");
        return "ai";
      });
    }).catch(function (e) {
      if (opts.onError) opts.onError(e);
      return "unavailable";
    });
  }
  function documentsText(documents, maxPerDoc, maxTotal) {
    maxPerDoc = maxPerDoc || 6000; maxTotal = maxTotal || 24000;
    var used = 0, parts = [];
    arr(documents).forEach(function (doc) {
      var d = dataOf(doc);
      var text = String(d.text || "");
      if (!text) { parts.push("## " + (d.title || d.name || "Document") + "\n(no text pasted/extracted)"); return; }
      var slice = trim(text, Math.min(maxPerDoc, Math.max(0, maxTotal - used)));
      used += slice.length;
      parts.push("## " + (d.title || d.name || "Document") + "\n" + slice);
    });
    return parts.length ? parts.join("\n\n") : "(no documents yet — say what is missing instead of guessing)";
  }
  function oppSummary(opp) {
    var d = dataOf(opp);
    if (!d.title && !d.client) return "(tender not described yet)";
    return "Tender: " + (d.title || "?") + "\nClient/GC: " + (d.client || "?") +
      "\nClosing: " + (d.closing || "not recorded") + "\nStatus: " + (d.status || "Open") +
      (d.notes ? "\nNotes: " + d.notes : "");
  }

  // ---------- 3. AI Prefill — 7 passes ----------
  var PREFILL_PASSES = [
    { id: 1, key: "identity", title: "Identity & dates",
      goal: "Who, where and when: project, client/GC, location, closing, site visit, questions deadline, addenda.",
      fields: ["Project name", "Client / GC", "Location", "Closing date/time", "Delivery method", "Site visit", "Questions deadline", "Addenda listed"] },
    { id: 2, key: "scope", title: "Scope",
      goal: "Casework/millwork scope split: supplied, installed, by others, alternates/allowances.",
      fields: ["Supplied by us", "Installed by us", "By others", "Alternates", "Allowances", "Spec sections"] },
    { id: 3, key: "quantities", title: "Quantities / takeoff hints",
      goal: "Stated quantities and where takeoff is still required. Hints only — never invented measurements.",
      fields: ["Stated quantities", "Rooms / areas listed", "Takeoff still required", "Units used"] },
    { id: 4, key: "specs", title: "Specs & standards",
      goal: "Materials, finishes, hardware, and standards referenced (AWI/AWMAC/SEFA etc. as written).",
      fields: ["Materials", "Finishes", "Hardware", "Standards referenced", "Submittals required", "Warranty"] },
    { id: 5, key: "risks", title: "Exclusions & risks",
      goal: "Exclusions, qualifications, schedule/lead-time risks, bonding/insurance, penalties.",
      fields: ["Exclusions stated", "Qualifications allowed", "Schedule risks", "Bonding / insurance", "Liquidated damages"] },
    { id: 6, key: "suppliers", title: "Supplier / sub needs",
      goal: "What must be quoted by suppliers/subs, long-lead items, and quote deadlines.",
      fields: ["Supplier quotes needed", "Subcontractors needed", "Long-lead items", "Quote deadlines"] },
    { id: 7, key: "rfis", title: "Questions / RFIs",
      goal: "Ambiguities and missing information, drafted as RFI questions for human review (never sent automatically).",
      fields: ["Ambiguities", "Missing information", "Draft RFI questions"] },
  ];
  function prefillPass(passId) {
    return PREFILL_PASSES.filter(function (p) { return p.id === Number(passId) || p.key === passId; })[0] || null;
  }
  function buildPrefillPrompt(passId, input) {
    input = input || {};
    var pass = prefillPass(passId);
    if (!pass) throw new Error("Unknown prefill pass: " + passId);
    return "You are assisting a casework/millwork estimator. This is prefill pass " + pass.id + " of 7: " + pass.title + ".\n" +
      "Goal: " + pass.goal + "\n\n" +
      oppSummary(input.opp) + "\n\n" +
      "Answer with ONE line per finding, exactly in this format:\n" +
      "LABEL | VALUE | EVIDENCE (exact quote or document + section)\n" +
      "Cover these labels where the documents support them: " + pass.fields.join("; ") + ".\n" +
      "Rules: use only the documents below; never invent dates, quantities, prices or requirements; " +
      "if something is not stated, write LABEL | NOT FOUND | (searched documents). " +
      "No preamble, no markdown table, no extra commentary.\n\n" +
      "DOCUMENTS:\n" + documentsText(input.documents, input.maxPerDoc, input.maxTotal);
  }
  function buildAllPrefillPrompts(input) {
    return PREFILL_PASSES.map(function (p) { return { pass: p.id, key: p.key, title: p.title, prompt: buildPrefillPrompt(p.id, input) }; });
  }
  // Parse "LABEL | VALUE | EVIDENCE" lines (tolerates bullets, code fences,
  // and "Label: value" fallback). Every finding is a draft pending review.
  function parsePrefillOutput(text, passId, source) {
    var pass = prefillPass(passId) || { id: Number(passId) || 0, key: String(passId || ""), title: "Prefill" };
    var findings = [];
    String(text || "").split(/\r?\n/).forEach(function (rawLine) {
      var line = rawLine.trim().replace(/^[-*•]\s*/, "").replace(/^\d+[.)]\s*/, "");
      if (!line || /^```/.test(line) || /^label\s*\|/i.test(line) || /^\|?[\s:|-]+\|?$/.test(line)) return;
      var label = "", value = "", evidence = "";
      if (line.indexOf("|") !== -1) {
        var parts = line.split("|").map(function (s) { return s.trim(); }).filter(function (s, i) { return !(i === 0 && s === ""); });
        label = parts[0] || ""; value = parts[1] || ""; evidence = parts.slice(2).join(" | ");
      } else {
        var m = line.match(/^([^:]{2,60}):\s*(.+)$/);
        if (!m) return;
        label = m[1].trim(); value = m[2].trim();
      }
      if (!label || !value) return;
      var notFound = /^not found\b/i.test(value);
      findings.push({ pass: pass.id, passKey: pass.key, passTitle: pass.title,
        label: label, value: value, evidence: evidence, notFound: notFound,
        status: "Pending review", source: source || "AI prefill" });
    });
    return findings;
  }
  // Record data for addRecord("ai_finding", data, oppId) — fits the existing
  // Documents & review queue (title/status/source/body) plus structured fields.
  function prefillFindingRecordData(finding) {
    var f = finding || {};
    return { title: "Prefill " + f.pass + " · " + (f.label || "Finding"),
      status: "Pending review",
      source: (f.source || "AI prefill") + " — pass " + f.pass + " (" + (f.passTitle || f.passKey || "") + ")",
      body: (f.value || "") + (f.evidence ? "\nEvidence: " + f.evidence : ""),
      pass: f.pass, passKey: f.passKey, label: f.label, value: f.value,
      evidence: f.evidence || "", notFound: !!f.notFound };
  }
  // Applying is a human decision: refuses unless the finding was accepted or
  // the caller explicitly confirms. Delegates the actual write to ctx.
  function applyPrefillFinding(finding, ctx) {
    ctx = ctx || {};
    if (!finding) throw new Error("No finding to apply.");
    if (finding.status !== "Accepted" && !ctx.confirmed)
      throw new Error("Draft finding must be accepted by a human before it is applied.");
    if (finding.notFound) throw new Error("A NOT FOUND finding has no value to apply.");
    if (ctx.onAcceptFinding) return ctx.onAcceptFinding(finding);
    if (ctx.applyField) return ctx.applyField(finding.label, finding.value, finding);
    throw new Error("No apply callback provided (ctx.onAcceptFinding / ctx.applyField).");
  }
  function prefillHtml(findings) {
    var buttons = PREFILL_PASSES.map(function (p) {
      return '<div class="check"><span style="flex:1"><b>Pass ' + p.id + " — " + esc(p.title) + "</b> " +
        '<span class="muted">' + esc(p.goal) + '</span></span>' +
        '<button class="small" data-p4-prefill-run="' + p.id + '">Run</button>' +
        '<button class="small" data-p4-prefill-copy="' + p.id + '">Copy-prompt</button></div>';
    }).join("");
    var list = arr(findings).length ? arr(findings).map(function (f, i) {
      return '<div class="card" style="margin-bottom:10px"><div class="row"><b>' + esc(f.label) + "</b>" +
        '<span class="badge warn">' + esc(f.status || "Pending review") + "</span>" +
        '<span class="muted">Pass ' + esc(f.pass) + " · " + esc(f.passTitle || "") + '</span><div class="spacer"></div>' +
        '<button class="small" data-p4-finding-accept="' + i + '">Accept</button>' +
        '<button class="small danger" data-p4-finding-reject="' + i + '">Reject</button></div>' +
        "<p>" + esc(f.value) + "</p>" +
        (f.evidence ? '<p class="muted">Evidence: ' + esc(f.evidence) + "</p>" : "") + "</div>";
    }).join("") : '<div class="empty">No prefill drafts yet. Run a pass — results land here for your review, never applied automatically.</div>';
    return '<div class="card"><h3>AI Prefill — 7 passes</h3>' +
      '<p class="muted">Each pass reads your pasted/extracted documents only. Drafts need your Accept before anything is applied.</p>' +
      buttons + '</div><div data-p4-prefill-findings style="margin-top:12px">' + list + "</div>";
  }
  // ctx.getPrefillInput() -> {opp, documents}; ctx.onFindings(findings, pass)
  function wirePrefill(container, ctx, findings) {
    ctx = ctx || {};
    if (!container || !container.querySelectorAll) return;
    function input() { return ctx.getPrefillInput ? ctx.getPrefillInput() : (ctx.prefillInput || {}); }
    function deliver(passId, text, source) {
      var parsed = parsePrefillOutput(text, passId, source);
      if (ctx.onFindings) ctx.onFindings(parsed, prefillPass(passId));
      else if (ctx.onError) ctx.onError(new Error("No ctx.onFindings handler — parsed " + parsed.length + " draft(s) were not saved."));
    }
    container.querySelectorAll("[data-p4-prefill-run]").forEach(function (b) {
      b.onclick = function () {
        var passId = Number(b.dataset.p4PrefillRun);
        b.disabled = true; b.textContent = "Working…";
        runAi(ctx, { what: "the document text for prefill pass " + passId,
          prompt: buildPrefillPrompt(passId, input()), source: "AI prefill",
          onAnswer: function (text, source) { deliver(passId, text, source); },
          onError: ctx.onError }).then(function () { b.disabled = false; b.textContent = "Run"; });
      };
    });
    container.querySelectorAll("[data-p4-prefill-copy]").forEach(function (b) {
      b.onclick = function () {
        var passId = Number(b.dataset.p4PrefillCopy);
        if (ctx.copyPromptModal) ctx.copyPromptModal(buildPrefillPrompt(passId, input()),
          function (text) { deliver(passId, text, "Copy-prompt"); });
        else if (ctx.onError) ctx.onError(new Error("Copy-prompt handler not provided."));
      };
    });
    container.querySelectorAll("[data-p4-finding-accept]").forEach(function (b) {
      b.onclick = function () {
        var f = arr(findings)[Number(b.dataset.p4FindingAccept)];
        if (f) applyPrefillFinding(Object.assign({}, f, { status: "Accepted" }), ctx);
      };
    });
    container.querySelectorAll("[data-p4-finding-reject]").forEach(function (b) {
      b.onclick = function () {
        var f = arr(findings)[Number(b.dataset.p4FindingReject)];
        if (f && ctx.onRejectFinding) ctx.onRejectFinding(f);
      };
    });
  }

  // ---------- 4. Consistency check (deterministic first, AI second) ----------
  // input: {opp, documents, takeoffLines, estimateLines, quotes, standards,
  //         findings, proposalTotal?, estimateTotal?, today?}
  // Records ({data}) or plain data objects both accepted.
  function consistencyCheck(input) {
    input = input || {};
    var opp = dataOf(input.opp);
    var docs = arr(input.documents).map(dataOf);
    var takeoff = arr(input.takeoffLines).map(dataOf);
    var estimate = arr(input.estimateLines).map(dataOf);
    var quotes = arr(input.quotes).map(dataOf);
    var standards = arr(input.standards);
    var findingsIn = arr(input.findings).map(dataOf);
    var today = input.today || new Date().toISOString().slice(0, 10);
    var out = [];
    function add(severity, area, title, detail) {
      out.push({ id: area + "-" + (out.length + 1), severity: severity, area: area, title: title, detail: detail || "" });
    }
    if (!opp.title) add("error", "tender", "Tender has no name");
    if (!opp.client) add("warn", "tender", "Client / GC not recorded");
    if (!opp.closing) add("error", "tender", "Closing date missing", "Bid Start and quote-validity checks need it.");
    else if (String(opp.closing) < today && !["Won", "Lost", "No-bid", "Submitted"].includes(opp.status))
      add("error", "tender", "Closing date has passed", "Closing " + opp.closing + " is before today (" + today + ") but status is " + (opp.status || "Open") + ".");
    if (Array.isArray(opp.bidStart)) {
      var done = opp.bidStart.filter(Boolean).length;
      if (done < opp.bidStart.length) add("info", "bid-start", "Bid Start incomplete", done + "/" + opp.bidStart.length + " steps checked.");
    }
    if (!docs.length) add("warn", "documents", "No documents added", "Prefill/Ask AI have nothing to read.");
    docs.forEach(function (d) {
      if (!String(d.text || "").trim()) add("warn", "documents", "Document has no text: " + (d.title || d.name || "untitled"),
        "Paste/extract its text or AI passes will skip it.");
    });
    if (!takeoff.length) add("warn", "takeoff", "No takeoff lines");
    takeoff.forEach(function (l) {
      if (!(num(l.qty) > 0)) add("warn", "takeoff", "Takeoff qty missing/zero: " + (l.item || "line"));
      if (!l.unit) add("info", "takeoff", "Takeoff unit missing: " + (l.item || "line"));
      if (l.status === "Pending review") add("warn", "takeoff", "Unreviewed AI takeoff draft: " + (l.item || "line"),
        "Accept or reject it before relying on quantities.");
    });
    var approved = estimate.filter(function (l) { return l.approved; });
    if (!estimate.length) add("error", "estimate", "No estimate lines");
    else if (!approved.length) add("error", "estimate", "No approved estimate lines", "Totals and the proposal count approved lines only — currently $0.");
    if (estimate.length > approved.length)
      add("info", "estimate", (estimate.length - approved.length) + " unapproved estimate line(s) excluded from totals");
    approved.forEach(function (l) {
      if (!(num(l.qty) > 0)) add("error", "estimate", "Approved line qty missing/zero: " + (l.item || "line"));
      if (!(num(l.unitCost) > 0)) add("warn", "estimate", "Approved line unit cost is $0: " + (l.item || "line"));
    });
    var totals = estimateTotals(approved, opp.markups || {});
    [["estimateTotal", "Estimate total"], ["proposalTotal", "Proposal total"]].forEach(function (pair) {
      if (input[pair[0]] != null && Math.abs(num(input[pair[0]]) - totals.total) > 0.01)
        add("error", "totals", pair[1] + " does not match approved-lines total",
          pair[1] + " " + cad(input[pair[0]]) + " vs computed " + cad(totals.total) +
          " (difference " + cad(num(input[pair[0]]) - totals.total) + ").");
    });
    var mk = opp.markups || {};
    if (approved.length && !num(mk.taxPct)) add("warn", "totals", "Tax % is 0", "HST is 13% in Ontario — confirm this is intentional.");
    if (!quotes.length) add("info", "quotes", "No supplier quotes recorded");
    quotes.forEach(function (q) {
      var who = q.supplier || "quote";
      if (!q.supplier) add("warn", "quotes", "Quote without supplier name");
      if (!String(q.scope || "").trim() && !String(q.text || "").trim())
        add("warn", "quotes", "Quote without scope: " + who, "Scope-check cannot run on an amount alone.");
      if (!(num(q.amount) > 0)) add("warn", "quotes", "Quote amount missing/zero: " + who);
      if (!q.validUntil) add("info", "quotes", "Quote validity date missing: " + who);
      else if (opp.closing && String(q.validUntil) < String(opp.closing))
        add("error", "quotes", "Quote expires before closing: " + who,
          "Valid until " + q.validUntil + ", closing " + opp.closing + ".");
    });
    var checks = opp.standardsCheck || {};
    if (standards.length) {
      standards.forEach(function (s) {
        var d = dataOf(s), key = s.id || d.title;
        var state = checks[key];
        if (!state || state === "Not checked") add("warn", "standards", "Standard not checked: " + (d.title || key));
        else if (/deviation/i.test(state)) add("info", "standards", "Deviation recorded: " + (d.title || key), state);
      });
    } else if (Object.keys(checks).some(function (k) { return checks[k] === "Not checked"; })) {
      add("warn", "standards", "Standards left as Not checked");
    }
    var pending = findingsIn.filter(function (f) { return f.status === "Pending review"; }).length;
    if (pending) add("info", "review", pending + " draft finding(s) pending review");
    var rank = { error: 0, warn: 1, info: 2 };
    out.sort(function (a, b) { return rank[a.severity] - rank[b.severity]; });
    return out;
  }
  function consistencySummary(findings) {
    var s = { error: 0, warn: 0, info: 0, total: arr(findings).length };
    arr(findings).forEach(function (f) { if (s[f.severity] != null) s[f.severity]++; });
    s.ok = s.error === 0;
    return s;
  }
  function buildConsistencyPrompt(input, findings) {
    input = input || {};
    var lines = function (list, fmt) { return arr(list).length ? arr(list).map(function (r) { return "- " + fmt(dataOf(r)); }).join("\n") : "(none)"; };
    return "You are assisting a casework/millwork estimator with a pre-submission consistency check.\n" +
      "Deterministic checks already found:\n" +
      (arr(findings).length ? findings.map(function (f) { return "- [" + f.severity + "] " + f.title + (f.detail ? " — " + f.detail : ""); }).join("\n") : "- (nothing)") +
      "\n\nLook for what rules cannot catch: scope in the documents with no takeoff/estimate line, " +
      "quote scope that does not cover the takeoff, exclusions that contradict the proposal, date conflicts. " +
      "One finding per line: SEVERITY | FINDING | EVIDENCE (exact quote). Do not invent quantities or prices.\n\n" +
      oppSummary(input.opp) + "\n\nTAKEOFF:\n" + lines(input.takeoffLines, function (d) { return d.item + ": " + d.qty + " " + (d.unit || ""); }) +
      "\n\nESTIMATE (approved marked):\n" + lines(input.estimateLines, function (d) { return (d.approved ? "[approved] " : "") + d.item + ": " + d.qty + " " + (d.unit || "") + " @ " + cad(d.unitCost); }) +
      "\n\nQUOTES:\n" + lines(input.quotes, function (d) { return (d.supplier || "?") + ": " + cad(d.amount) + " — " + (d.scope || "(no scope)"); }) +
      "\n\nDOCUMENTS:\n" + documentsText(input.documents, input.maxPerDoc, input.maxTotal);
  }
  function consistencyHtml(findings) {
    var s = consistencySummary(findings);
    var badge = function (sev) { return sev === "error" ? "bad" : sev === "warn" ? "warn" : ""; };
    var list = arr(findings).length ? "<table><tr><th>Severity</th><th>Area</th><th>Finding</th></tr>" +
      findings.map(function (f) {
        return '<tr><td><span class="badge ' + badge(f.severity) + '">' + esc(f.severity) + "</span></td><td>" +
          esc(f.area) + "</td><td><b>" + esc(f.title) + "</b>" + (f.detail ? '<div class="muted">' + esc(f.detail) + "</div>" : "") + "</td></tr>";
      }).join("") + "</table>"
      : '<div class="empty">No inconsistencies found by the deterministic checks. That is not a guarantee — review scope yourself.</div>';
    return '<div class="card"><h3>Consistency check</h3>' +
      '<p class="muted">' + s.error + " error(s) · " + s.warn + " warning(s) · " + s.info +
      " note(s). Deterministic, offline, your data only.</p>" + list +
      '<div class="row" style="margin-top:12px"><button data-p4-consistency-ai>AI deep check</button>' +
      '<button data-p4-consistency-copy>Copy-prompt</button></div></div>';
  }
  // ctx.getInput() -> consistency input; ctx.onFindings(findings) for AI answer
  function wireConsistency(container, ctx, findings) {
    ctx = ctx || {};
    if (!container || !container.querySelectorAll) return;
    function prompt() { return buildConsistencyPrompt(ctx.getInput ? ctx.getInput() : {}, findings); }
    function deliver(text, source) {
      var parsed = parsePrefillOutput(text, 5, source).map(function (f) {
        return Object.assign({}, f, { passTitle: "Consistency check" });
      });
      if (ctx.onFindings) ctx.onFindings(parsed);
      else if (ctx.onAnswer) ctx.onAnswer(text, source);
    }
    container.querySelectorAll("[data-p4-consistency-ai]").forEach(function (b) {
      b.onclick = function () {
        b.disabled = true; b.textContent = "Working…";
        runAi(ctx, { what: "tender documents, takeoff, estimate and quotes for a consistency check",
          prompt: prompt(), source: "AI consistency check",
          onAnswer: deliver, onError: ctx.onError })
          .then(function () { b.disabled = false; b.textContent = "AI deep check"; });
      };
    });
    container.querySelectorAll("[data-p4-consistency-copy]").forEach(function (b) {
      b.onclick = function () {
        if (ctx.copyPromptModal) ctx.copyPromptModal(prompt(), function (t) { deliver(t, "Copy-prompt"); });
        else if (ctx.onError) ctx.onError(new Error("Copy-prompt handler not provided."));
      };
    });
  }

  // ---------- 5. Ask AI (tender context + citations) ----------
  function buildAskPrompt(question, input) {
    input = input || {};
    var q = String(question || "").trim();
    if (!q) throw new Error("Ask AI needs a question.");
    var lines = function (list, fmt) { return arr(list).length ? arr(list).map(function (r) { return "- " + fmt(dataOf(r)); }).join("\n") : "(none)"; };
    return "You are assisting a casework/millwork estimator. Answer the question using ONLY the tender context below.\n" +
      "Citation rules: every factual claim must cite its source as [Document title] followed by the exact quoted words. " +
      "If the context does not answer the question, say \"Not in the documents provided\" and name what document would answer it. " +
      "Never invent dates, quantities, prices, standards or requirements.\n\n" +
      oppSummary(input.opp) + "\n\n" +
      "TAKEOFF:\n" + lines(input.takeoffLines, function (d) { return d.item + ": " + d.qty + " " + (d.unit || ""); }) + "\n\n" +
      "ESTIMATE:\n" + lines(input.estimateLines, function (d) { return (d.approved ? "[approved] " : "") + d.item + ": " + d.qty + " " + (d.unit || "") + " @ " + cad(d.unitCost); }) + "\n\n" +
      "QUOTES:\n" + lines(input.quotes, function (d) { return (d.supplier || "?") + ": " + cad(d.amount) + " — " + (d.scope || "(no scope)"); }) + "\n\n" +
      "DOCUMENTS:\n" + documentsText(input.documents, input.maxPerDoc, input.maxTotal) + "\n\n" +
      "QUESTION: " + q;
  }
  // Store as kind "ai_finding" so it joins the existing review queue, or as
  // kind "ai_answer" if the coordinator adds a dedicated list. Either way the
  // data shape below is the same and status starts Pending review.
  function askAnswerRecordData(question, answer, source) {
    var q = String(question || "").trim();
    return { title: "Ask AI: " + (q.length > 80 ? q.slice(0, 80) + "…" : q),
      status: "Pending review", source: source || "Ask AI",
      question: q, body: String(answer || ""), askedAt: new Date().toISOString() };
  }
  function askHtml() {
    return '<div class="card"><h3>Ask AI</h3>' +
      '<p class="muted">Answers come from your tender documents with citations, as drafts for review. ' +
      "Nothing is sent without your consent click; copy-prompt works with no key at all.</p>" +
      '<label>Question</label><textarea data-p4-ask-question rows="3" placeholder="e.g. What finish is specified for the reception desk, and where?"></textarea>' +
      '<div class="row" style="margin-top:10px"><button class="primary" data-p4-ask-run>Ask</button>' +
      '<button data-p4-ask-copy>Copy-prompt</button><span class="muted" data-p4-ask-status></span></div>' +
      '<div data-p4-ask-answer style="margin-top:12px"></div></div>';
  }
  // ctx.getAskInput() -> {opp, documents, takeoffLines, estimateLines, quotes}
  // ctx.onAnswer(recordData, rawAnswer)
  function wireAsk(container, ctx) {
    ctx = ctx || {};
    if (!container || !container.querySelector) return;
    var qBox = container.querySelector("[data-p4-ask-question]");
    var status = container.querySelector("[data-p4-ask-status]");
    var answerBox = container.querySelector("[data-p4-ask-answer]");
    function question() { return qBox ? qBox.value.trim() : ""; }
    function prompt() { return buildAskPrompt(question(), ctx.getAskInput ? ctx.getAskInput() : {}); }
    function deliver(text, source) {
      var data = askAnswerRecordData(question(), text, source);
      if (answerBox) answerBox.innerHTML = "<pre>" + esc(text) + '</pre><p class="muted">Saved as a draft finding — pending your review.</p>';
      if (ctx.onAnswer) ctx.onAnswer(data, text);
    }
    var runBtn = container.querySelector("[data-p4-ask-run]");
    if (runBtn) runBtn.onclick = function () {
      if (!question()) { if (status) status.textContent = "Type a question first."; return; }
      runBtn.disabled = true; if (status) status.textContent = "Working…";
      runAi(ctx, { what: "your question plus the tender documents/takeoff/estimate/quotes",
        prompt: prompt(), source: "Ask AI", onAnswer: deliver,
        onError: function (e) { if (status) status.textContent = "Failed: " + e.message; if (ctx.onError) ctx.onError(e); } })
        .then(function () { runBtn.disabled = false; if (status) status.textContent = ""; });
    };
    var copyBtn = container.querySelector("[data-p4-ask-copy]");
    if (copyBtn) copyBtn.onclick = function () {
      if (!question()) { if (status) status.textContent = "Type a question first."; return; }
      if (ctx.copyPromptModal) ctx.copyPromptModal(prompt(), function (t) { deliver(t, "Copy-prompt"); });
      else if (ctx.onError) ctx.onError(new Error("Copy-prompt handler not provided."));
    };
  }

  // ---------- 6. AI takeoff from drawings (vision, draft-only) ----------
  function buildTakeoffVisionPrompt(input) {
    input = input || {};
    return "You are assisting a casework/millwork estimator with a DRAFT takeoff from the attached drawing" +
      (input.sheetName ? " (sheet: " + input.sheetName + ")" : "") + ".\n" +
      (input.opp ? oppSummary(input.opp) + "\n" : "") +
      (input.notes ? "Estimator notes: " + input.notes + "\n" : "") +
      "List every casework/millwork item you can actually see or read on the drawing. " +
      "One line per item, exactly in this format:\n" +
      "ITEM | QTY | UNIT | CONFIDENCE | EVIDENCE\n" +
      "UNIT is EA, LF, SF or similar as drawn. CONFIDENCE is High, Medium or Low. " +
      "EVIDENCE is where you saw it (room, elevation, tag, dimension string).\n" +
      "Rules: never invent dimensions or counts you cannot see; if a quantity is unreadable write QTY as ? and CONFIDENCE Low; " +
      "do not price anything; no preamble, no markdown table. A human estimator will verify every line before use.";
  }
  var TAKEOFF_COPY_INSTRUCTIONS = "Copy-prompt takeoff: 1) Copy the prompt. 2) Open your own ChatGPT / Claude / Gemini. " +
    "3) Attach the drawing image (photo/screenshot/PDF page) to that chat — the text prompt alone cannot see the drawing. " +
    "4) Paste the answer back here. Lines land as drafts pending review; nothing enters totals until you accept each line.";
  function parseTakeoffOutputDetailed(text, source) {
    var lines = [], skipped = [];
    String(text || "").split(/\r?\n/).forEach(function (rawLine) {
      var line = rawLine.trim().replace(/^[-*•]\s*/, "").replace(/^\d+[.)]\s*/, "");
      if (!line || /^```/.test(line)) return;
      if (/^item\s*\|/i.test(line) || /^\|?[\s:|-]+\|?$/.test(line)) return; // header / separator
      var parts = line.split("|").map(function (s) { return s.trim(); });
      if (parts.length < 3 || !parts[0]) { skipped.push(rawLine); return; }
      var qtyRaw = parts[1].replace(/,/g, "");
      var qty = qtyRaw === "?" || qtyRaw === "" ? null : Number(qtyRaw);
      if (qty != null && !isFinite(qty)) { skipped.push(rawLine); return; }
      var confRaw = (parts[3] || "").toLowerCase();
      var confidence = /high|^9\d|^100/.test(confRaw) ? "High"
        : /low|^[0-4]\d/.test(confRaw) ? "Low"
        : /med|^[5-8]\d/.test(confRaw) ? "Medium" : (parts[3] || "Medium");
      lines.push({ item: parts[0], qty: qty, unit: (parts[2] || "EA").toUpperCase(),
        confidence: confidence, evidence: parts.slice(4).join(" | "),
        status: "Pending review", approved: false, aiDraft: true,
        source: source || "AI takeoff (draft)" });
    });
    return { lines: lines, skipped: skipped };
  }
  function parseTakeoffOutput(text, source) { return parseTakeoffOutputDetailed(text, source).lines; }
  // Record data for addRecord("takeoff_line", data, oppId) AFTER human accept.
  // NOTE for integration: the current takeoff table lists every takeoff_line,
  // so either store drafts as ai_finding records until accepted, or filter
  // status==="Pending review" out of the table/totals. Never auto-apply.
  function takeoffLineRecordData(line, sheetName) {
    var l = line || {};
    return { item: l.item || "", qty: l.qty == null ? "" : l.qty, unit: l.unit || "EA",
      source: sheetName || l.evidence || "AI takeoff (reviewed)",
      notes: "AI draft — confidence " + (l.confidence || "?") + (l.evidence ? "; evidence: " + l.evidence : ""),
      status: "Pending review", approved: false, aiDraft: true, confidence: l.confidence || "" };
  }
  function takeoffDraftHtml(lines) {
    if (!arr(lines).length)
      return '<div class="empty">No draft takeoff lines yet. Upload a drawing image, run the vision prompt (or copy-prompt with the image attached in your AI chat), and paste the answer.</div>';
    return "<table><tr><th>Item</th><th class=\"num\">Qty</th><th>Unit</th><th>Confidence</th><th>Evidence</th><th></th></tr>" +
      lines.map(function (l, i) {
        return "<tr><td>" + esc(l.item) + '</td><td class="num">' + esc(l.qty == null ? "?" : l.qty) + "</td><td>" +
          esc(l.unit) + '</td><td><span class="badge ' + (l.confidence === "High" ? "ok" : l.confidence === "Low" ? "bad" : "warn") + '">' +
          esc(l.confidence) + "</span></td><td class=\"muted\">" + esc(l.evidence || "") + "</td>" +
          '<td class="row"><button class="small" data-p4-takeoff-accept="' + i + '">Accept</button>' +
          '<button class="small danger" data-p4-takeoff-reject="' + i + '">Reject</button></td></tr>';
      }).join("") + "</table>" +
      '<p class="muted">Drafts only — verify every quantity against the drawing. Accepted lines are handed to the app; rejected lines are discarded.</p>';
  }
  function takeoffHtml() {
    return '<div class="card"><h3>AI takeoff from drawings (draft)</h3>' +
      '<p class="muted">' + esc(TAKEOFF_COPY_INSTRUCTIONS) + "</p>" +
      '<div class="row"><label style="margin:0">Drawing image <input type="file" data-p4-drawing accept="image/*,.pdf" style="width:auto"></label>' +
      '<input data-p4-sheet placeholder="Sheet (e.g. A-501)" style="width:160px"></div>' +
      '<div data-p4-drawing-preview style="margin:10px 0"></div>' +
      '<div class="row"><button data-p4-takeoff-run>Run vision AI</button>' +
      '<button data-p4-takeoff-copy>Copy-prompt</button><span class="muted" data-p4-takeoff-status></span></div>' +
      '<label>Paste the AI answer here (ITEM | QTY | UNIT | CONFIDENCE | EVIDENCE)</label>' +
      '<textarea data-p4-takeoff-answer rows="6"></textarea>' +
      '<div class="row" style="margin-top:10px"><button class="primary" data-p4-takeoff-parse>Parse into draft lines</button></div>' +
      '<div data-p4-takeoff-drafts style="margin-top:12px">' + takeoffDraftHtml([]) + "</div></div>";
  }
  // ctx.onDraftLines(lines), ctx.onAcceptLine(line), ctx.onRejectLine(line),
  // ctx.getTakeoffInput() -> {opp, notes}; ctx.callAiVision(prompt, dataUrl)
  // is optional — app.js callAi is text-only and cannot see the drawing, so
  // without callAiVision this honestly falls back to copy-prompt.
  function wireTakeoff(container, ctx) {
    ctx = ctx || {};
    if (!container || !container.querySelector) return;
    var fileInput = container.querySelector("[data-p4-drawing]");
    var sheetBox = container.querySelector("[data-p4-sheet]");
    var preview = container.querySelector("[data-p4-drawing-preview]");
    var status = container.querySelector("[data-p4-takeoff-status]");
    var answerBox = container.querySelector("[data-p4-takeoff-answer]");
    var draftsBox = container.querySelector("[data-p4-takeoff-drafts]");
    var drawing = null; // fileRecordData of the chosen drawing
    function sheet() { return sheetBox ? sheetBox.value.trim() : ""; }
    function prompt() {
      var base = ctx.getTakeoffInput ? ctx.getTakeoffInput() : {};
      return buildTakeoffVisionPrompt(Object.assign({}, base, { sheetName: sheet() || (drawing && drawing.name) || base.sheetName }));
    }
    function showDrafts(lines) {
      if (draftsBox) { draftsBox.innerHTML = takeoffDraftHtml(lines); wireDraftButtons(lines); }
      if (ctx.onDraftLines) ctx.onDraftLines(lines);
    }
    function wireDraftButtons(lines) {
      if (!draftsBox) return;
      draftsBox.querySelectorAll("[data-p4-takeoff-accept]").forEach(function (b) {
        b.onclick = function () {
          var l = lines[Number(b.dataset.p4TakeoffAccept)];
          if (l && ctx.onAcceptLine) ctx.onAcceptLine(Object.assign({}, l, { status: "Accepted" }), sheet());
        };
      });
      draftsBox.querySelectorAll("[data-p4-takeoff-reject]").forEach(function (b) {
        b.onclick = function () {
          var l = lines[Number(b.dataset.p4TakeoffReject)];
          if (l && ctx.onRejectLine) ctx.onRejectLine(l);
        };
      });
    }
    if (fileInput) fileInput.addEventListener("change", function () {
      var file = fileInput.files && fileInput.files[0];
      if (!file) return;
      readFile(file, ctx, { category: "drawing", acceptKinds: ["image", "pdf"] }).then(function (data) {
        drawing = data;
        if (preview) preview.innerHTML = filePreviewHtml(data);
        if (ctx.onFile) ctx.onFile(data, classifyFile(data));
      }).catch(function (e) { if (status) status.textContent = e.message; if (ctx.onError) ctx.onError(e, file); });
    });
    var parseBtn = container.querySelector("[data-p4-takeoff-parse]");
    if (parseBtn) parseBtn.onclick = function () {
      var detailed = parseTakeoffOutputDetailed(answerBox ? answerBox.value : "", "AI takeoff (draft)");
      if (status) status.textContent = detailed.lines.length + " draft line(s)" +
        (detailed.skipped.length ? ", " + detailed.skipped.length + " line(s) skipped (not in ITEM | QTY | UNIT format)" : "") + ".";
      showDrafts(detailed.lines);
    };
    var copyBtn = container.querySelector("[data-p4-takeoff-copy]");
    if (copyBtn) copyBtn.onclick = function () {
      if (ctx.copyPromptModal) ctx.copyPromptModal(prompt() + "\n\n" + TAKEOFF_COPY_INSTRUCTIONS, function (text) {
        if (answerBox) answerBox.value = text;
        showDrafts(parseTakeoffOutput(text, "Copy-prompt takeoff"));
      });
      else if (ctx.onError) ctx.onError(new Error("Copy-prompt handler not provided."));
    };
    var runBtn = container.querySelector("[data-p4-takeoff-run]");
    if (runBtn) runBtn.onclick = function () {
      if (!drawing || !drawing.dataUrl) { if (status) status.textContent = "Choose a drawing image first."; return; }
      if (!ctx.callAiVision) {
        if (status) status.textContent = "Direct vision AI is not wired (app AI call is text-only) — use Copy-prompt and attach the drawing in your AI chat.";
        return;
      }
      var consent = ctx.consentModal ? Promise.resolve(ctx.consentModal("the drawing image \"" + drawing.name + "\"")) : Promise.resolve(true);
      consent.then(function (ok) {
        if (!ok) return null;
        runBtn.disabled = true; if (status) status.textContent = "Working…";
        return Promise.resolve(ctx.callAiVision(prompt(), drawing.dataUrl)).then(function (text) {
          if (answerBox) answerBox.value = String(text || "");
          showDrafts(parseTakeoffOutput(text, "Vision AI takeoff"));
        });
      }).catch(function (e) {
        if (status) status.textContent = "Failed: " + e.message;
        if (ctx.onError) ctx.onError(e);
      }).then(function () { runBtn.disabled = false; });
    };
  }

  return {
    // helpers
    esc: esc, cad: cad, formatBytes: formatBytes, estimateTotals: estimateTotals,
    LARGE_FILE_BYTES: LARGE_FILE_BYTES, PDF_TEXT_NOTE: PDF_TEXT_NOTE,
    // 1 files / logo
    classifyFile: classifyFile, fileExt: fileExt, sanitizeStoredName: sanitizeStoredName,
    validateUpload: validateUpload, validateLogo: validateLogo, fileRecordData: fileRecordData,
    base64FromDataUrl: base64FromDataUrl, safeDataUrl: safeDataUrl,
    readAsDataUrl: readAsDataUrl, extractText: extractText, readFile: readFile,
    uploadHtml: uploadHtml, wireUpload: wireUpload,
    filePreviewHtml: filePreviewHtml, fileListHtml: fileListHtml, wireFileList: wireFileList,
    downloadFile: downloadFile, logoHtml: logoHtml,
    // 2 PDF viewer
    pdfViewerHtml: pdfViewerHtml, wirePdfViewer: wirePdfViewer, dataUrlToObjectUrl: dataUrlToObjectUrl,
    // shared AI plumbing
    runAi: runAi, documentsText: documentsText, oppSummary: oppSummary,
    // 3 prefill
    PREFILL_PASSES: PREFILL_PASSES, prefillPass: prefillPass,
    buildPrefillPrompt: buildPrefillPrompt, buildAllPrefillPrompts: buildAllPrefillPrompts,
    parsePrefillOutput: parsePrefillOutput, prefillFindingRecordData: prefillFindingRecordData,
    applyPrefillFinding: applyPrefillFinding, prefillHtml: prefillHtml, wirePrefill: wirePrefill,
    // 4 consistency
    consistencyCheck: consistencyCheck, consistencySummary: consistencySummary,
    buildConsistencyPrompt: buildConsistencyPrompt, consistencyHtml: consistencyHtml,
    wireConsistency: wireConsistency,
    // 5 ask AI
    buildAskPrompt: buildAskPrompt, askAnswerRecordData: askAnswerRecordData,
    askHtml: askHtml, wireAsk: wireAsk,
    // 6 takeoff
    buildTakeoffVisionPrompt: buildTakeoffVisionPrompt,
    TAKEOFF_COPY_INSTRUCTIONS: TAKEOFF_COPY_INSTRUCTIONS,
    parseTakeoffOutput: parseTakeoffOutput, parseTakeoffOutputDetailed: parseTakeoffOutputDetailed,
    takeoffLineRecordData: takeoffLineRecordData, takeoffDraftHtml: takeoffDraftHtml,
    takeoffHtml: takeoffHtml, wireTakeoff: wireTakeoff,
  };
});
