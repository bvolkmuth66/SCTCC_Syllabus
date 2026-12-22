/*
 * SCTCC Syllabus Builder — College Content Editor (content-editor.html)
 *
 * Lets the office that owns a college section edit its wording as plain text, see it as it
 * will look in the syllabus, check it, and send the change by email to the reviewer.
 * Dates and lists (the academic calendar and the course AI practices) are edited in a
 * form instead; content-data-editor.js has those forms.
 * Nothing is saved or published from this page: the reviewer opens the emailed change
 * (bottom of the page), downloads the updated file, and publishes it through GitHub.
 */
(function () {
  "use strict";

  const config = window.SCTCC.config;
  const contentText = window.SCTCC.contentText;
  const contentData = window.SCTCC.contentData;
  const sanitize = window.SCTCC.contentLoader.sanitizeFragmentHtml;
  const reviewer = config.contentReviewer || { name: "", email: "" };
  const START = "SCTCC college content change";
  const TEXT_START = "----- NEW WORDING (plain text) -----";
  const TEXT_END = "----- END OF CHANGE -----";
  const DATA_START = "----- NEW DATES OR LIST (do not edit below this line) -----";
  /*
   * Format 2 puts a blank line between the lines of the wording, so a line that an email
   * program wraps can be joined again when the reviewer opens the change. Changes sent
   * before the format line existed are read as they are.
   */
  const FORMAT = "Format: 2 (a blank line separates each paragraph and list item)";
  const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

  const state = {
    manifest: null,
    sections: [],          /* manifest sections that have a file to edit */
    section: null,         /* the chosen manifest entry */
    source: null,          /* fromHtml() of the current file */
    original: "",          /* the current wording as plain text */
    fileText: "",          /* the current file, as it is in the repository */
    loadedFile: "",        /* the file in effect today: the section's own file, or a scheduled version that has arrived */
    pendingNow: false,     /* the section is still waiting for its first college statement */
    sentText: null,        /* the wording last sent, to tell unsent edits apart */
    reviewerFile: null,    /* the updated file a reviewer can download */
    data: null,            /* dates and lists: the data being edited */
    dataOriginal: null,    /* dates and lists: the data as it is in the repository */
    starting: "",          /* what the box starts with: the wording, or a pending section's placeholder */
    placeholder: ""        /* a pending section's placeholder text, which can't be sent as it is */
  };

  /* Dates and lists sections; the file names come from content-manifest.json. */
  const DATA_SECTIONS = [
    { id: "academic-calendar", kind: "calendar", manifestKey: "academicCalendarFile", step2: "Edit the dates" },
    { id: "ai-practices", kind: "aiPractices", manifestKey: "aiPracticesFile", step2: "Edit the practices" }
  ];
  const isData = () => Boolean(state.section && state.section.kind);
  const kindOf = () => contentData.kinds[state.section.kind];
  /* What is being edited, as text: the wording, or the data as JSON. */
  const currentValue = () => (isData() ? JSON.stringify(state.data) : $("ce-text").value);
  const originalValue = () => (isData() ? JSON.stringify(state.dataOriginal) : state.starting);
  /* "The wording is still correct": the owner records only the date they reviewed it. */
  const isReviewOnly = () => Boolean(state.section && !isData() && $("ce-mode-review").checked);

  const $ = (id) => document.getElementById(id);

  function el(tag, attrs, ...children) {
    const node = document.createElement(tag);
    Object.entries(attrs || {}).forEach(([key, value]) => {
      if (value === null || value === undefined || value === false) return;
      node.setAttribute(key, value === true ? "" : value);
    });
    children.flat().forEach((child) => {
      if (child === null || child === undefined) return;
      node.append(child instanceof Node ? child : String(child));
    });
    return node;
  }

  function today() {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  }

  function contentUrl(name) {
    return new URL(name, new URL(config.contentBaseUrl || "./content/", window.location.href));
  }

  async function fetchText(name) {
    const response = await fetch(contentUrl(name), { cache: "no-cache" });
    if (!response.ok) throw new Error(`${name}: HTTP ${response.status}`);
    return response.text();
  }

  function headerValue(header, key) {
    const match = new RegExp(`${key}:\\s*([^\\n]*)`).exec(header || "");
    return match ? match[1].trim() : "";
  }

  function formatDate(iso) {
    if (!ISO_DATE.test(iso || "")) return iso || "";
    const [year, month, day] = iso.split("-").map(Number);
    return new Date(year, month - 1, day).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
  }

  function isRealDate(iso) {
    if (!ISO_DATE.test(iso || "")) return false;
    const [year, month, day] = iso.split("-").map(Number);
    const date = new Date(year, month - 1, day);
    return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
  }

  /* ---------------- Versions ---------------- */

  /*
   * Each college file has a version (the effective date as YYYY.MM.DD), recorded in the file
   * and in content-manifest.json, and every published change is added to the manifest's
   * "history" list (newest first). The content check fails a pull request whose file and
   * manifest versions differ, so the manifest can't be left out.
   */
  function versionInfo(section) {
    const effect = effectFor(section);
    if (effect.scheduled) return { version: effect.version, effectiveDate: effect.effectiveDate };
    const manifest = state.manifest || {};
    if (section.kind) {
      const entry = (manifest.dataVersions || {})[section.file] || {};
      const data = state.dataOriginal || {};
      return { version: entry.version || data.version || "", effectiveDate: entry.effectiveDate || data.effectiveDate || "" };
    }
    const header = state.source ? state.source.header : "";
    return { version: section.version || headerValue(header, "VERSION"), effectiveDate: section.effectiveDate || headerValue(header, "EFFECTIVE") };
  }

  /*
   * Changes wait for their effective date. A change published before its date is saved as a
   * scheduled version in its own file (content-manifest.json "scheduled"), and the builder
   * keeps using the prior version until the date arrives. This page works the same way:
   * it starts from the version in effect today.
   */
  const DATA_FILE = /^[a-z0-9][a-z0-9-]*\.json$/;
  function manifestEntryFor(section) {
    if (!section.kind) return section;
    const entry = ((state.manifest && state.manifest.dataVersions) || {})[section.file] || {};
    return { ...entry, file: section.file };
  }

  function effectFor(section) {
    return window.SCTCC.contentLoader.versionInEffect(manifestEntryFor(section), today(), section.kind ? DATA_FILE : undefined);
  }

  /* The file a scheduled version is saved in: the section's file name with its effective version. */
  function scheduledFileName(file, version) {
    const dot = file.lastIndexOf(".");
    return `${file.slice(0, dot)}-effective-${version.replace(/\./g, "-")}${file.slice(dot)}`;
  }

  function historyFor(file) {
    return ((state.manifest && state.manifest.history) || []).filter((entry) => entry.file === file);
  }

  /* A version not used before: the effective date as YYYY.MM.DD, with -2, -3 … if needed. */
  function nextVersion(effectiveDate, used) {
    const base = effectiveDate.replace(/-/g, ".");
    let version = base;
    for (let n = 2; used.includes(version); n += 1) version = `${base}-${n}`;
    return version;
  }

  function versionRows(section) {
    const info = versionInfo(section);
    const rows = [["Version", info.version
      ? `${info.version}${info.effectiveDate ? `, effective ${formatDate(info.effectiveDate)}` : ""}`
      : "Not recorded"]];
    const waiting = effectFor(section).waiting;
    if (waiting.length) {
      rows.push(["Coming changes", el("ul", { class: "ce-history" }, waiting.map((item) => el("li", null,
        `Version ${item.version || "not recorded"}, takes effect ${formatDate(item.effectiveDate)}. Until then syllabi use the version above, which is what you are editing; a change you send now doesn’t include it.`)))]);
    }
    const recent = historyFor(section.file).slice(0, 3);
    if (recent.length) {
      rows.push(["Recent changes", el("ul", { class: "ce-history" }, recent.map((entry) => el("li", null,
        `Version ${entry.version}, effective ${formatDate(entry.effectiveDate)}`,
        entry.editedBy ? `, from ${entry.editedBy}` : "",
        entry.summary ? `: ${entry.summary}` : "")))]);
    }
    return rows;
  }

  /* ---------------- Step 1: choose a section ---------------- */

  async function loadManifest() {
    try {
      state.manifest = JSON.parse(await fetchText(config.manifestFile || "content-manifest.json"));
    } catch (error) {
      const box = $("ce-load-error");
      box.hidden = false;
      box.textContent = "The list of college sections could not be loaded. Check that you are online and that this page was opened from its web address, then reload the page.";
      $("ce-section").replaceChildren(el("option", { value: "" }, "Not available"));
      return;
    }
    state.sections = (state.manifest.sections || []).filter((section) => /^[a-z0-9-]+\.html$/.test(section.file || ""));
    DATA_SECTIONS.forEach((entry) => {
      const file = state.manifest[entry.manifestKey];
      if (!/^[a-z0-9-]+\.json$/.test(file || "")) return;
      state.sections.push({ ...entry, file, title: contentData.kinds[entry.kind].title });
    });
    const sorted = state.sections.slice().sort((a, b) => a.title.localeCompare(b.title));
    $("ce-section").replaceChildren(
      el("option", { value: "" }, "Choose a section"),
      ...sorted.map((section) => el("option", { value: section.id }, section.title)));
  }

  async function chooseSection(id, options) {
    if (state.section && hasUnsentEdits() && !(options && options.force)) {
      if (!window.confirm("Switch sections? Your unsent changes to this section will be lost.")) {
        $("ce-section").value = state.section.id;
        return false;
      }
    }
    const section = state.sections.find((candidate) => candidate.id === id) || null;
    state.section = section;
    state.sentText = null;
    $("ce-send-result").hidden = true;
    if (!section) {
      $("ce-section-info").replaceChildren();
      $("ce-step2").hidden = true;
      $("ce-step3").hidden = true;
      return false;
    }
    const effect = effectFor(section);
    state.loadedFile = effect.file;
    state.pendingNow = Boolean(section.pending && !effect.scheduled);
    try {
      state.fileText = await fetchText(effect.file);
      if (section.kind) state.dataOriginal = JSON.parse(state.fileText);
    } catch (error) {
      $("ce-section-info").replaceChildren(el("p", { class: "ce-notice ce-error", role: "alert" }, `The current ${section.kind ? "version" : "wording"} of ${section.title} could not be loaded. Reload the page and try again.`));
      return false;
    }
    $("ce-data-area").hidden = !section.kind;
    $("ce-text-area").hidden = Boolean(section.kind);
    $("ce-mode").hidden = Boolean(section.kind);
    $("ce-step2-text").textContent = section.step2 || "Edit the wording";
    if (section.kind) {
      state.source = null;
      state.original = "";
      state.data = contentData.clone(state.dataOriginal);
      showDataInfo(section);
      $("ce-data-intro").textContent = kindOf().intro;
      kindOf().render(state.data, $("ce-data"), updateData);
      $("ce-step2").hidden = false;
      $("ce-step3").hidden = false;
      updateData();
      return true;
    }
    state.data = null;
    state.dataOriginal = null;
    state.source = contentText.fromHtml(state.fileText);
    state.original = state.source.text;
    state.placeholder = "";
    /*
     * A pending section with a placeholder (the AI policy) starts with the placeholder text,
     * so the owner sees what instructors see now and replaces it with the approved wording.
     */
    if (state.pendingNow && section.placeholderFile) {
      try {
        state.placeholder = contentText.fromHtml(await fetchText(section.placeholderFile)).text;
      } catch (error) { state.placeholder = ""; }
    }
    state.starting = state.placeholder || state.original;
    showSectionInfo(section);
    $("ce-text-title").textContent = section.title;
    setText(state.starting);
    setMode(false, section);
    $("ce-step2").hidden = false;
    $("ce-step3").hidden = false;
    update();
    return true;
  }

  function showSectionInfo(section) {
    const header = state.source.header;
    const placements = (state.manifest && state.manifest.placements) || {};
    const rows = [
      ["Owner", section.owner || headerValue(header, "OWNER") || "To be confirmed"],
      ["Last reviewed", headerValue(header, "LAST-REVIEWED") || "Not recorded"],
      ["Where it appears", placements[section.placement] || section.placement || ""],
      ["In every syllabus?", section.required ? "Yes, required" : "Only when an instructor turns it on"],
      ...versionRows(section)
    ];
    const info = el("dl", { class: "ce-facts" }, rows.flatMap(([term, value]) => [el("dt", null, term), el("dd", null, value)]));
    const notes = [];
    if (state.pendingNow && state.placeholder) notes.push(el("p", { class: "ce-notice" }, "This section is waiting for its first college statement. The box below starts with the placeholder that instructors see in their editing preview now (written by an AI, never shown to students). Replace it with the approved wording and send it; the reviewer adds it to the syllabus, and the placeholder goes away."));
    else if (state.pendingNow) notes.push(el("p", { class: "ce-notice" }, "This section is waiting for its first college statement. Type the approved wording below and send it; the reviewer will add it to the syllabus."));
    if (state.source.fields.length) notes.push(el("p", { class: "ce-notice" }, `This section has ${state.source.fields.length === 1 ? "a fill-in" : "fill-ins"} that each instructor’s syllabus supplies: ${state.source.fields.map((field) => `{${field.label}}`).join(", ")}. Keep ${state.source.fields.length === 1 ? "it" : "them"} where ${state.source.fields.length === 1 ? "it is" : "they are"}.`));
    $("ce-section-info").replaceChildren(info, ...notes);
  }

  function showDataInfo(section) {
    const data = state.dataOriginal;
    const rows = [
      ["Owner", data.owner || "Academic Affairs (to be confirmed)"],
      ["Last reviewed", data.lastReviewed || "Not recorded"],
      ["Last edited by", data.lastEditedBy || "Not recorded"],
      ["Where it appears", section.kind === "calendar"
        ? "Every syllabus: the course dates, the drop and withdraw dates, and the no-class days in the course calendar"
        : "The course AI statement (section 3.5), when an instructor starts from one of these practices"],
      ...versionRows(section)
    ];
    $("ce-section-info").replaceChildren(el("dl", { class: "ce-facts" }, rows.flatMap(([term, value]) => [el("dt", null, term), el("dd", null, value)])));
  }

  /* Dates and lists: checks and the list of changes, after every edit. */
  let dataTimer = 0;
  function updateData() {
    window.clearTimeout(dataTimer);
    dataTimer = window.setTimeout(() => {
      if (!isData()) return;
      const problems = kindOf().check(state.data);
      const box = $("ce-data-checks");
      if (!problems.length) box.replaceChildren(el("p", { class: "ce-ok" }, "✓ No problems found."));
      else {
        const list = (items, label) => items.length ? [
          el("p", { class: label === "Fix before sending" ? "ce-label-error" : "ce-label-warning" }, `${label} (${items.length})`),
          el("ul", null, items.map((problem) => el("li", null, problem.target
            ? el("button", { type: "button", class: "ce-link-button", "data-target": problem.target }, problem.message)
            : problem.message)))
        ] : [];
        box.replaceChildren(...list(problems.filter((p) => p.level === "error"), "Fix before sending"),
          ...list(problems.filter((p) => p.level !== "error"), "Please check"));
      }
      const changes = kindOf().changes(state.dataOriginal, state.data);
      $("ce-diff-summary").textContent = changes.length
        ? `${changes.length} change${changes.length === 1 ? "" : "s"}:`
        : "No changes yet: these are the current values.";
      $("ce-diff").replaceChildren(...(changes.length ? [el("ul", { class: "cd-change-list" }, changes.map((change) => el("li", null, change)))] : []));
    }, 150);
  }

  /* ---------------- Step 2: edit, preview, check ---------------- */

  function update() {
    if (!state.section) return;
    const text = $("ce-text").value;
    const converted = contentText.toHtml(text, state.source);
    const preview = $("ce-preview");
    const title = el("h4", { class: "ce-preview-heading" }, state.section.title);
    const body = el("div", { class: "ce-preview-body" });
    body.append(sanitize(converted.html));
    /* Fill-ins show as labeled tags in the preview. */
    body.querySelectorAll("span[data-field]").forEach((span) => {
      const field = state.source.fields.find((candidate) => candidate.key === span.getAttribute("data-field"));
      span.replaceChildren(`[${field ? field.label : "Fill-in"}]`);
      span.className = "ce-fill-in";
    });
    preview.replaceChildren(state.section.showTitle === false ? "" : title, body);
    showChecks(wordingProblems(text));
    showDiff();
  }

  /* The usual checks, plus: a placeholder can't be sent as the college's wording. */
  function wordingProblems(text) {
    const problems = contentText.check(text, state.source);
    if (state.placeholder && text.includes(state.placeholder.split("\n")[0].slice(0, 60))) {
      problems.unshift({ level: "error", message: "This is still the placeholder written by an AI. Replace it with the approved college wording." });
    }
    return problems;
  }

  /* Step 2's choice: change the wording, or record that the current wording was reviewed. */
  function setMode(reviewOnly, section) {
    const current = section || state.section;
    const canReview = Boolean(current && !current.kind && !current.pending);
    $("ce-mode-review").disabled = !canReview;
    $("ce-mode-review-label").hidden = !canReview;
    $("ce-mode-edit").checked = !(reviewOnly && canReview);
    $("ce-mode-review").checked = Boolean(reviewOnly && canReview);
    const review = isReviewOnly();
    $("ce-review-area").hidden = !review;
    $("ce-text-area").classList.toggle("ce-review-only", review);
    document.querySelectorAll(".ce-edit-column, #ce-changes, #ce-effective-field").forEach((node) => { node.hidden = review; });
    $("ce-preview-title").textContent = review ? "The current wording, as it looks in the syllabus" : "Preview: how it looks in the syllabus";
    if (current && !current.kind) $("ce-step2-text").textContent = review ? "Check the wording" : "Edit the wording";
    $("ce-step3-title-text").textContent = review ? "Send your review" : "Review and send";
    $("ce-send").textContent = review ? "Send my review to the reviewer" : "Send to the reviewer";
    $("ce-reason-label-text").textContent = review ? "Notes for the reviewer" : "What changed, and why";
    $("ce-download-copy").textContent = review ? "Save a copy of my review (.txt)" : "Save a copy of my change (.txt)";
    if (review) {
      if (!isRealDate($("ce-reviewed").value)) $("ce-reviewed").value = today();
      setText(state.original);
      update();
    }
  }

  let checksTimer = 0;
  function showChecks(problems) {
    window.clearTimeout(checksTimer);
    checksTimer = window.setTimeout(() => {
      const box = $("ce-checks");
      if (!problems.length) {
        box.replaceChildren(el("p", { class: "ce-ok" }, "✓ No problems found."));
        return;
      }
      const errors = problems.filter((problem) => problem.level === "error");
      const warnings = problems.filter((problem) => problem.level !== "error");
      const list = (items, label) => items.length ? [
        el("p", { class: label === "Fix before sending" ? "ce-label-error" : "ce-label-warning" }, `${label} (${items.length})`),
        el("ul", null, items.map((problem) => el("li", null,
          problem.line ? el("button", { type: "button", class: "ce-link-button", "data-line": problem.line }, `Line ${problem.line}`) : null,
          problem.line ? ": " : "", problem.message)))
      ] : [];
      box.replaceChildren(...list(errors, "Fix before sending"), ...list(warnings, "Please check"));
    }, 400);
  }

  function goToLine(lineNumber) {
    if (!usingCodes()) {
      /* The Nth paragraph or list item of the box is the Nth non-empty line of the text. */
      const index = $("ce-text").value.split("\n").slice(0, lineNumber - 1).filter((line) => line.trim()).length;
      const block = $("ce-rich").querySelectorAll("p, li, h4")[index];
      $("ce-rich").focus();
      if (block) {
        const range = document.createRange();
        range.selectNodeContents(block);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        block.scrollIntoView({ block: "nearest" });
      }
      return;
    }
    const textarea = $("ce-text");
    const lines = textarea.value.split("\n");
    const start = lines.slice(0, lineNumber - 1).reduce((sum, line) => sum + line.length + 1, 0);
    const end = start + (lines[lineNumber - 1] || "").length;
    textarea.focus();
    textarea.setSelectionRange(start, end);
  }

  /* ---------------- The Word-like editing box ---------------- */

  /*
   * The wording is kept as plain text with formatting codes in the (hidden) #ce-text box, so
   * checks, sending, the reviewer's downloads, and the AASC document all work as before. The
   * Word-like box (#ce-rich) shows that text formatted; each edit in it is turned back into
   * the plain text. "Show the formatting codes instead" shows the plain text itself.
   */
  const usingCodes = () => $("ce-codes").checked;
  const editorBox = () => (usingCodes() ? $("ce-text") : $("ce-rich"));

  function setText(value) {
    $("ce-text").value = value;
    renderRich();
  }

  function decorateFields(root) {
    root.querySelectorAll("span[data-field]").forEach((span) => {
      const field = ((state.source && state.source.fields) || []).find((candidate) => candidate.key === span.getAttribute("data-field"));
      span.textContent = `[${field ? field.label : "Fill-in"}]`;
      span.className = "ce-fill-in";
      span.setAttribute("contenteditable", "false");
    });
  }

  function renderRich() {
    const rich = $("ce-rich");
    rich.replaceChildren(sanitize(contentText.toHtml($("ce-text").value, state.source).html));
    decorateFields(rich);
    if (!rich.firstElementChild) rich.append(el("p", null, el("br")));
  }

  /*
   * Browsers put a list made with Sub-bullet (indent) straight inside the outer list; it
   * belongs inside the item above it. Text left outside any paragraph is wrapped in one.
   */
  function normalizeBlocks(root) {
    root.querySelectorAll("ul > ul, ul > ol, ol > ul, ol > ol").forEach((list) => {
      const previous = list.previousElementSibling;
      if (previous && previous.tagName === "LI") previous.append(list);
      else {
        const item = document.createElement("li");
        list.replaceWith(item);
        item.append(list);
      }
    });
    root.querySelectorAll("div").forEach((div) => {
      const p = document.createElement("p");
      p.append(...div.childNodes);
      div.replaceWith(p);
    });
    let loose = null;
    Array.from(root.childNodes).forEach((node) => {
      const inline = node.nodeType === Node.TEXT_NODE || (node.nodeType === Node.ELEMENT_NODE && !/^(P|UL|OL|H4|BR)$/.test(node.tagName));
      if (!inline) { loose = null; return; }
      if (node.nodeType === Node.TEXT_NODE && !node.nodeValue.trim() && !loose) return;
      if (!loose) { loose = document.createElement("p"); node.before(loose); }
      loose.append(node);
    });
    return root;
  }

  /* Wording from HTML (the box, or pasted HTML) as the plain text with codes. */
  function textFromHtml(html) {
    const holder = document.createElement("div");
    holder.append(sanitize(html));
    normalizeBlocks(holder);
    return contentText.fromHtml(holder.innerHTML).text;
  }

  function readRich() {
    $("ce-text").value = textFromHtml($("ce-rich").innerHTML);
    update();
  }

  /*
   * Pasted Word lists arrive as paragraphs that start with a bullet character (· or •, and
   * "o" for a second level) or a number; make them real list items.
   */
  function pastedText(html, plain) {
    let text = html ? textFromHtml(html) : String(plain || "");
    let inList = false;
    text = text.split("\n").map((line) => {
      let out = line;
      if (/^\\?[·•▪●§]\s+/.test(out)) { out = out.replace(/^\\?[·•▪●§]\s+/, "- "); inList = true; }
      else if (inList && /^\\?o\s+/.test(out)) out = out.replace(/^\\?o\s+/, "    - ");
      else if (/^\\\d{1,2}[.)]\s/.test(out)) { out = out.slice(1); inList = true; }
      else if (out.trim()) inList = /^(\s*)(- |\d{1,2}[.)] )/.test(out);
      return out;
    }).filter((line) => line.trim()).join("\n");
    /* Each line is its own paragraph, so blank lines are not needed; they would split a list. */
    return text;
  }

  function pasteIntoRich(event) {
    const data = event.clipboardData;
    if (!data) return;
    event.preventDefault();
    const text = pastedText(data.getData("text/html"), data.getData("text/plain"));
    if (!text.trim()) return;
    const holder = document.createElement("div");
    holder.append(sanitize(contentText.toHtml(text, state.source).html));
    decorateFields(holder);
    /* One pasted paragraph goes into the current one; several are inserted as paragraphs. */
    const only = holder.children.length === 1 && holder.firstElementChild.tagName === "P";
    if (only) {
      document.execCommand("insertHTML", false, holder.firstElementChild.innerHTML);
      readRich();
      return;
    }
    /*
     * Several paragraphs or a list: browsers flatten nested lists when inserting HTML, so the
     * blocks go in after the paragraph or list holding the cursor (or replace it if empty).
     */
    const rich = $("ce-rich");
    const selection = window.getSelection();
    let block = selection.rangeCount ? selection.getRangeAt(0).startContainer : null;
    while (block && block.parentNode !== rich) block = block.parentNode;
    const blocks = Array.from(holder.childNodes);
    if (block && block.nodeType === Node.ELEMENT_NODE && !block.textContent.trim() && !block.querySelector("[data-field]")) block.replaceWith(...blocks);
    else if (block) block.after(...blocks);
    else rich.append(...blocks);
    const last = blocks[blocks.length - 1];
    if (last) {
      const range = document.createRange();
      range.selectNodeContents(last);
      range.collapse(false);
      selection.removeAllRanges();
      selection.addRange(range);
    }
    readRich();
  }

  /* Formatting buttons in the Word-like box. */
  function applyRichFormat(kind) {
    const rich = $("ce-rich");
    const selection = window.getSelection();
    const saved = selection.rangeCount && rich.contains(selection.anchorNode) ? selection.getRangeAt(0).cloneRange() : null;
    rich.focus();
    if (saved) { selection.removeAllRanges(); selection.addRange(saved); }
    if (kind === "bold") document.execCommand("bold");
    else if (kind === "italic") document.execCommand("italic");
    else if (kind === "bullet") document.execCommand("insertUnorderedList");
    else if (kind === "numbered") document.execCommand("insertOrderedList");
    else if (kind === "subbullet") {
      const item = saved && (saved.startContainer.nodeType === Node.ELEMENT_NODE ? saved.startContainer : saved.startContainer.parentElement).closest("li");
      if (item && rich.contains(item)) document.execCommand("indent");
      else document.execCommand("insertUnorderedList");
    } else if (kind === "link") {
      const anchorNode = saved && (saved.startContainer.nodeType === Node.ELEMENT_NODE ? saved.startContainer : saved.startContainer.parentElement);
      const existing = anchorNode && anchorNode.closest("a");
      const answer = window.prompt("Web address for the link (for example https://www.sctcc.edu/page). Leave it empty to remove a link:", existing ? existing.getAttribute("href") : "https://");
      rich.focus();
      if (saved) { selection.removeAllRanges(); selection.addRange(saved); }
      if (answer === null) return;
      const address = contentText.secureAddress(answer);
      if (!address || address === "https://") {
        if (existing) { selection.selectAllChildren(existing); document.execCommand("unlink"); }
      } else if (existing) {
        existing.setAttribute("href", address);
      } else if (saved && !saved.collapsed) {
        document.execCommand("createLink", false, address);
      } else {
        const words = window.prompt("Words people click (say where the link goes, not “click here”):", "") || "";
        rich.focus();
        if (saved) { selection.removeAllRanges(); selection.addRange(saved); }
        const link = el("a", { href: address }, words.trim() || address);
        document.execCommand("insertHTML", false, link.outerHTML);
      }
    }
    readRich();
  }

  function setCodesView(useCodes) {
    $("ce-codes-box").hidden = !useCodes;
    $("ce-rich").hidden = useCodes;
    $("ce-rich-label").hidden = useCodes;
    $("ce-format-help-box").hidden = useCodes;
    if (!useCodes) renderRich();
    document.querySelector(".ce-toolbar").setAttribute("aria-controls", useCodes ? "ce-text" : "ce-rich");
  }

  function applyFormat(kind) {
    if (!usingCodes()) { applyRichFormat(kind); return; }
    applyCodeFormat(kind);
  }

  /* With the codes shown: formatting buttons insert the plain-text markers at the selection. */
  function applyCodeFormat(kind) {
    const textarea = $("ce-text");
    const { selectionStart: start, selectionEnd: end, value } = textarea;
    const selected = value.slice(start, end);
    let insert;
    let selectFrom;
    let selectTo;

    if (kind === "bold" || kind === "italic") {
      const mark = kind === "bold" ? "**" : "*";
      const words = selected || (kind === "bold" ? "bold words" : "italic words");
      insert = `${mark}${words}${mark}`;
      selectFrom = start + mark.length;
      selectTo = selectFrom + words.length;
    } else if (kind === "link") {
      const address = window.prompt("Web address for the link (starting with https://):", "https://");
      if (address === null) { textarea.focus(); return; }
      const words = selected || window.prompt("Words people click (say where the link goes, not “click here”):", "") || "";
      insert = `[${words || "link words"}](${address.trim()})`;
      selectFrom = start + 1;
      selectTo = selectFrom + (words || "link words").length;
    } else {
      const prefix = kind === "bullet" ? "- " : kind === "subbullet" ? "    - " : "1. ";
      const lineStart = value.lastIndexOf("\n", start - 1) + 1;
      const lineEnd = value.indexOf("\n", end) === -1 ? value.length : value.indexOf("\n", end);
      const block = value.slice(lineStart, lineEnd);
      const changed = block.split("\n").map((line, index) => {
        const bare = line.replace(/^\s*(- |\* |• |\d+[.)] )/, "");
        const marker = kind === "numbered" ? `${index + 1}. ` : prefix;
        return line.trim() ? `${marker}${bare}` : line;
      }).join("\n");
      textarea.setRangeText(changed || prefix, lineStart, lineEnd, "end");
      textarea.focus();
      update();
      return;
    }
    textarea.setRangeText(insert, start, end, "end");
    textarea.focus();
    textarea.setSelectionRange(selectFrom, selectTo);
    update();
  }

  /* ---------------- Step 3: changes, send ---------------- */

  function hasUnsentEdits() {
    if (!state.section) return false;
    if (isReviewOnly()) return state.sentText === null;
    const value = currentValue();
    return value !== originalValue() && value !== state.sentText;
  }

  /* Word-by-word comparison (longest common subsequence), for the "Your changes" view. */
  function diffWords(before, after) {
    const split = (text) => text.match(/\s+|[^\s]+/g) || [];
    const a = split(before);
    const b = split(after);
    const rows = a.length + 1;
    const cols = b.length + 1;
    if (rows * cols > 4000000) return [{ type: "del", text: before }, { type: "ins", text: after }];
    const table = new Uint32Array(rows * cols);
    for (let i = a.length - 1; i >= 0; i -= 1) {
      for (let j = b.length - 1; j >= 0; j -= 1) {
        table[i * cols + j] = a[i] === b[j] ? table[(i + 1) * cols + j + 1] + 1 : Math.max(table[(i + 1) * cols + j], table[i * cols + j + 1]);
      }
    }
    const parts = [];
    const push = (type, text) => {
      const last = parts[parts.length - 1];
      if (last && last.type === type) last.text += text; else parts.push({ type, text });
    };
    let i = 0;
    let j = 0;
    while (i < a.length && j < b.length) {
      if (a[i] === b[j]) { push("same", a[i]); i += 1; j += 1; }
      else if (table[(i + 1) * cols + j] >= table[i * cols + j + 1]) { push("del", a[i]); i += 1; }
      else { push("ins", b[j]); j += 1; }
    }
    while (i < a.length) { push("del", a[i]); i += 1; }
    while (j < b.length) { push("ins", b[j]); j += 1; }
    return parts;
  }

  let diffTimer = 0;
  function showDiff() {
    window.clearTimeout(diffTimer);
    diffTimer = window.setTimeout(() => {
      const after = $("ce-text").value;
      const parts = diffWords(state.original, after);
      const count = (type) => parts.filter((part) => part.type === type).reduce((sum, part) => sum + (part.text.match(/[^\s]+/g) || []).length, 0);
      const added = count("ins");
      const removed = count("del");
      $("ce-diff-summary").textContent = !added && !removed
        ? "No changes yet: this is the current wording."
        : `${added} word${added === 1 ? "" : "s"} added and ${removed} word${removed === 1 ? "" : "s"} removed. Added words are underlined; removed words are struck through.`;
      $("ce-diff").replaceChildren(...parts.map((part) => {
        if (part.type === "same") return document.createTextNode(part.text);
        const tag = part.type === "ins" ? "ins" : "del";
        return el(tag, null, el("span", { class: "visually-hidden" }, part.type === "ins" ? "[added: " : "[removed: "), part.text, el("span", { class: "visually-hidden" }, "]"));
      }));
    }, 300);
  }

  function lastReviewed() {
    return isData() ? (state.dataOriginal.lastReviewed || "not recorded") : (headerValue(state.source.header, "LAST-REVIEWED") || "not recorded");
  }

  /* The lines of the wording that make paragraphs or list items. */
  function wordingLines(text) {
    return String(text).replace(/\r\n?/g, "\n").split("\n").map((line) => line.replace(/\s+$/, "")).filter((line) => line.trim());
  }

  function wordCount(text) {
    return (String(text).match(/[^\s]+/g) || []).length;
  }

  function submissionText() {
    const name = $("ce-name").value.trim();
    const title = $("ce-title").value.trim();
    const reason = $("ce-reason").value.trim().replace(/\s*\n\s*/g, " ");
    const info = versionInfo(state.section);
    if (isReviewOnly()) {
      return [
        START,
        FORMAT,
        `Section: ${state.section.title} (content/${state.section.file})`,
        `Based on version: ${info.version || "not recorded"}`,
        `Based on the version last reviewed: ${lastReviewed()}`,
        `From: ${name}, ${title}`,
        `Date: ${today()}`,
        "Review only: yes (the wording is still correct; no change)",
        `Date reviewed: ${$("ce-reviewed").value}`,
        `Notes: ${reason || "(not given)"}`,
        "",
        TEXT_START,
        "(no change)",
        TEXT_END
      ].join("\n");
    }
    const head = [
      START,
      FORMAT,
      `Section: ${state.section.title} (content/${state.section.file})`,
      `Based on version: ${info.version || "not recorded"}`,
      `Based on the version last reviewed: ${lastReviewed()}`,
      `From: ${name}, ${title}`,
      `Date: ${today()}`,
      `Effective date: ${$("ce-effective").value || "(not given)"}`,
      `What changed and why: ${reason || "(not given)"}`
    ];
    if (isData()) {
      const changes = kindOf().changes(state.dataOriginal, state.data);
      return [
        ...head,
        "",
        "Changes:",
        ...changes.map((change) => `- ${change}`),
        "",
        DATA_START,
        JSON.stringify(state.data, null, 1),
        TEXT_END
      ].join("\n");
    }
    const lines = wordingLines($("ce-text").value);
    return [
      ...head,
      `Paragraphs and list items: ${lines.length}`,
      `Words: ${wordCount(lines.join(" "))}`,
      "",
      TEXT_START,
      lines.join("\n\n"),
      TEXT_END
    ].join("\n");
  }

  function readyToSend() {
    if (isReviewOnly()) {
      const reviewed = $("ce-reviewed").value;
      if (!isRealDate(reviewed)) return { ok: false, focus: $("ce-reviewed"), message: "Choose the date you reviewed the wording." };
      if (reviewed > today()) return { ok: false, focus: $("ce-reviewed"), message: "The date reviewed can’t be in the future." };
      if (!$("ce-name").value.trim()) return { ok: false, focus: $("ce-name"), message: "Type your name, so the reviewer knows who reviewed the wording." };
      if (!$("ce-title").value.trim()) return { ok: false, focus: $("ce-title"), message: "Type your title or office." };
      return { ok: true };
    }
    if (isData()) {
      const errors = kindOf().check(state.data).filter((problem) => problem.level === "error");
      if (currentValue() === originalValue()) return { ok: false, focus: $("ce-data"), message: "There are no changes to send yet. Make your changes in step 2 first." };
      if (errors.length) return { ok: false, focus: $("ce-data-checks-title"), message: `Fix ${errors.length === 1 ? "the problem" : `the ${errors.length} problems`} under Checks in step 2 first.` };
    } else {
    const errors = wordingProblems($("ce-text").value).filter((problem) => problem.level === "error");
    if ($("ce-text").value === state.original) {
      return { ok: false, focus: editorBox(), message: "There are no changes to send yet. Edit the wording in step 2 first." };
    }
    if (errors.length) {
      return { ok: false, focus: $("ce-checks-title"), message: `Fix ${errors.length === 1 ? "the problem" : `the ${errors.length} problems`} under Checks in step 2 first.` };
    }
    }
    if (!$("ce-name").value.trim()) return { ok: false, focus: $("ce-name"), message: "Type your name, so the reviewer knows who sent the change." };
    if (!$("ce-title").value.trim()) return { ok: false, focus: $("ce-title"), message: "Type your title or office." };
    if (!isRealDate($("ce-effective").value)) return { ok: false, focus: $("ce-effective"), message: "Choose the effective date: the first day this change should appear in syllabi." };
    return { ok: true };
  }

  function showResult(box, message, isError) {
    box.hidden = false;
    box.classList.toggle("ce-error", Boolean(isError));
    box.replaceChildren(...(Array.isArray(message) ? message : [message]));
  }

  let lastMailto = "";

  async function send() {
    const result = $("ce-send-result");
    const ready = readyToSend();
    if (!ready.ok) {
      showResult(result, ready.message, true);
      if (ready.focus) {
        if (ready.focus.tagName === "H3" || ready.focus.tagName === "DIV") ready.focus.setAttribute("tabindex", "-1");
        ready.focus.focus();
      }
      return;
    }
    const text = submissionText();
    let copied = false;
    try {
      await navigator.clipboard.writeText(text);
      copied = true;
    } catch (error) { /* the message below says how to get the text another way */ }

    const subject = isReviewOnly() ? `College content reviewed, no change: ${state.section.title}` : `College content change: ${state.section.title}`;
    const what = isReviewOnly() ? "my review of the college wording (no change)" : isData() ? `the college ${state.section.kind === "calendar" ? "dates" : "course AI practices"}` : "the college wording";
    const fullBody = `${reviewer.name ? `Hello ${reviewer.name.split(" ")[0]},` : "Hello,"}\n\nHere is ${isReviewOnly() ? what : `a change to ${what} for review`}.\n\n${text}\n`;
    /* Long email addresses (mailto links) are cut off by some mail programs, so long changes are pasted instead. */
    const fits = encodeURIComponent(fullBody).length < 1800;
    const body = fits ? fullBody
      : `${reviewer.name ? `Hello ${reviewer.name.split(" ")[0]},` : "Hello,"}\n\nHere is ${isReviewOnly() ? what : `a change to ${what} for review`}.\n\n[Press Ctrl+V (Command+V on a Mac) here to paste the change.]\n`;
    const href = `mailto:${encodeURIComponent(reviewer.email || "")}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
    state.sentText = currentValue();
    lastMailto = href;
    window.location.href = href;

    const steps = [
      el("p", null, el("strong", null, "Your email program should open with a new message to the reviewer.")),
      el("ol", null,
        fits ? el("li", null, isReviewOnly() ? "Check that your review is in the message." : "Check that your change is in the message.")
          : el("li", null, copied
            ? `Your ${isReviewOnly() ? "review" : "change"} is copied. Click in the message where it says to paste, and press Ctrl+V (Command+V on a Mac).`
            : "Your change could not be copied automatically. Choose “Save a copy of my change” below and attach that file to the email."),
        el("li", null, "Send the email."),
        el("li", null, isReviewOnly() ? "The reviewer records the date you reviewed it. Nothing in instructors’ syllabi changes." : "The reviewer checks your change and lets you know when it is published.")),
      el("p", null, "No email opened? Write to ", reviewer.email ? el("a", { href: `mailto:${reviewer.email}` }, reviewer.email) : "the reviewer",
        copied ? " and paste your change (Ctrl+V) into the message." : " and attach the copy you save with the button below.")
    ];
    showResult(result, steps, false);
    result.setAttribute("tabindex", "-1");
    result.focus();
  }

  function downloadText(fileName, text, type) {
    const blob = new Blob([text], { type: type || "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = el("a", { href: url, download: fileName });
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  function downloadCopy() {
    if (!state.section) return;
    downloadText(`${state.section.id}-${isReviewOnly() ? "review" : "change"}-${today()}.txt`, submissionText());
  }

  /* ---------------- For the reviewer ---------------- */

  /*
   * Format 2: lines are separated by blank lines. A line an email program wrapped shows up
   * as two or more lines with no blank line between them; join them again. A line that
   * starts with a list marker always starts a new item.
   */
  function joinWrappedLines(wording) {
    const marker = window.SCTCC.contentText.LIST_MARKER;
    const out = [];
    wording.split(/\n[ \t]*\n+/).forEach((chunk) => {
      chunk.split("\n").forEach((line, index) => {
        if (!line.trim()) return;
        if (index === 0 || marker.test(line) || /^\s*\\/.test(line)) out.push(line.replace(/\s+$/, ""));
        else out[out.length - 1] += ` ${line.trim()}`;
      });
    });
    return out.join("\n");
  }

  /* An email program that wraps long lines puts line breaks inside the JSON text; they were spaces. */
  function joinWrappedJson(text) {
    let out = "";
    let inString = false;
    for (let index = 0; index < text.length; index += 1) {
      const character = text[index];
      if (inString && character === "\\") { out += character + (text[index + 1] || ""); index += 1; continue; }
      if (character === "\"") inString = !inString;
      if (inString && character === "\n") { out += out.endsWith(" ") ? "" : " "; continue; }
      out += character;
    }
    return out;
  }

  function parseSubmission(text) {
    const value = String(text || "").replace(/\r\n?/g, "\n").replace(/\u00a0/g, " ");
    const startMarker = value.includes(DATA_START) ? DATA_START : TEXT_START;
    if (!value.includes(START) || !value.includes(startMarker) || !value.includes(TEXT_END)) return null;
    /* The lines above the wording: "Key: value", where a wrapped value continues on the next line. */
    const fields = {};
    let lastKey = "";
    value.slice(value.indexOf(START) + START.length, value.indexOf(startMarker)).split("\n").forEach((line) => {
      const match = /^([A-Z][A-Za-z ]{1,40}):\s*(.*)$/.exec(line.trim());
      if (match) { lastKey = match[1]; fields[lastKey] = match[2].trim(); }
      else if (line.trim() && lastKey && !/^- /.test(line.trim()) && lastKey !== "Changes") fields[lastKey] = `${fields[lastKey]} ${line.trim()}`;
    });
    const formatTwo = /^2\b/.test(fields.Format || "");
    const file = (/\(content\/([a-z0-9-]+\.(?:html|json))\)/.exec(fields.Section || "") || [])[1];
    let wording = value.slice(value.indexOf(startMarker) + startMarker.length, value.indexOf(TEXT_END)).replace(/^\n+|\n+$/g, "");
    const isDataChange = startMarker === DATA_START;
    if (formatTwo && !isDataChange) wording = joinWrappedLines(wording);
    if (formatTwo && isDataChange) wording = joinWrappedJson(wording);
    const effective = (fields["Effective date"] || "").trim();
    const reviewed = (fields["Date reviewed"] || "").trim();
    const reason = fields["What changed and why"] || fields.Notes || "";
    return {
      file,
      from: fields.From || "",
      based: fields["Based on the version last reviewed"] || "",
      basedVersion: fields["Based on version"] || "",
      effectiveDate: ISO_DATE.test(effective) ? effective : "",
      reason: reason === "(not given)" ? "" : reason,
      expectedLines: Number(fields["Paragraphs and list items"]) || 0,
      expectedWords: Number(fields.Words) || 0,
      wording,
      isData: isDataChange,
      reviewOnly: /^yes\b/i.test(fields["Review only"] || ""),
      reviewedDate: ISO_DATE.test(reviewed) ? reviewed : ""
    };
  }

  /* The fields at the bottom of the page follow the change the reviewer opened. */
  function fillSenderFields(parsed) {
    const [name, ...title] = parsed.from.split(",");
    $("ce-name").value = (name || "").trim();
    $("ce-title").value = title.join(",").trim();
    $("ce-effective").value = parsed.effectiveDate;
    $("ce-reason").value = parsed.reason;
  }

  /* Notes shared by wording and data changes: the version it was based on, the effective date. */
  function reviewerNotes(section, parsed) {
    const notes = [];
    const current = versionInfo(section).version;
    if (parsed.basedVersion && current && parsed.basedVersion !== current) {
      notes.push(el("p", { class: "ce-label-warning" }, `Note: the change was based on version ${parsed.basedVersion}, but the current version is ${current}. Check that it doesn’t undo a newer change.`));
    } else if (!parsed.basedVersion && parsed.based && parsed.based !== lastReviewed()) {
      notes.push(el("p", { class: "ce-label-warning" }, `Note: the change was based on the version reviewed ${parsed.based}, but the current file was reviewed ${lastReviewed()}. Check that it doesn’t undo a newer change.`));
    }
    if (!parsed.effectiveDate) {
      notes.push(el("p", { class: "ce-label-warning" }, "The change has no effective date. Ask the sender, then enter it under Effective date in step 3."));
    } else if (parsed.effectiveDate > today()) {
      notes.push(el("p", null, `Effective ${formatDate(parsed.effectiveDate)}: the change waits for that date by itself. The section file downloads as a scheduled version, and syllabi keep the current wording until ${formatDate(parsed.effectiveDate)}, so you can merge the pull request as soon as it is approved.`));
    }
    return notes;
  }

  function showDownloads(show) {
    $("ce-download-file").hidden = !show;
    $("ce-download-manifest").hidden = !show;
    $("ce-aasc").hidden = !show;
    if (!show) $("ce-aasc-result").hidden = true;
  }

  const DOWNLOAD_STEPS = "If this section needs AASC review, choose Prepare for AASC review (Word) first, and publish after AASC approves. To publish, choose Download the updated section file and Download the updated content-manifest.json. On GitHub, open the content folder, choose Add file → Upload files, upload both files together, and create a pull request. The content check fails if the manifest is left out. Any edits you make above, including the effective date, are included in the downloads. A change with a future effective date downloads as a scheduled version (its file name ends in -effective- and the date); syllabi keep the current wording until that date, so merge it whenever it is approved.";

  async function openSubmission() {
    const result = $("ce-reviewer-result");
    const parsed = parseSubmission($("ce-submission").value);
    showDownloads(false);
    state.reviewerFile = null;
    if (!parsed || !parsed.file) {
      showResult(result, "This doesn’t look like a whole change. Paste everything from “SCTCC college content change” to “END OF CHANGE”.", true);
      return;
    }
    const section = state.sections.find((candidate) => candidate.file === parsed.file);
    if (!section) {
      showResult(result, `The section file content/${parsed.file} is not in the list of college sections.`, true);
      return;
    }
    $("ce-section").value = section.id;
    const loaded = await chooseSection(section.id, { force: true });
    if (!loaded) return;
    fillSenderFields(parsed);
    if (section.kind) { openDataSubmission(section, parsed, result); return; }
    if (parsed.reviewOnly) { openReviewSubmission(section, parsed, result); return; }
    setText(parsed.wording);
    state.sentText = parsed.wording;
    update();

    const problems = contentText.check(parsed.wording, state.source);
    const errors = problems.filter((problem) => problem.level === "error");
    const messages = [el("p", null, `Opened the change to ${section.title} from ${parsed.from || "an unnamed sender"}. Its changes are shown in step 3.`), ...reviewerNotes(section, parsed)];
    const lines = wordingLines(parsed.wording).length;
    const words = wordCount(parsed.wording);
    const damaged = (parsed.expectedLines && parsed.expectedLines !== lines) || (parsed.expectedWords && parsed.expectedWords !== words);
    if (damaged) {
      messages.push(el("p", { class: "ce-label-error" }, `The email changed this text: the sender’s change had ${parsed.expectedLines} paragraphs and list items and ${parsed.expectedWords} words, but this has ${lines} and ${words}. Open the .txt copy attached to the email instead, or ask the sender to attach one.`));
    }
    if (damaged) {
      showDownloads(false);
    } else if (errors.length) {
      messages.push(el("p", { class: "ce-label-error" }, `It has ${errors.length} problem${errors.length === 1 ? "" : "s"} to fix first (see Checks in step 2). Fix them, or ask the sender.`));
    } else {
      state.reviewerFile = { name: section.file };
      showDownloads(true);
      messages.push(el("p", null, DOWNLOAD_STEPS));
      if (state.pendingNow) messages.push(el("p", null, "This section was waiting for its first college statement. The updated content-manifest.json no longer marks it pending, so the new wording appears once the pull request is merged and its effective date has arrived."));
    }
    showResult(result, messages, errors.length > 0 || damaged);
    $("ce-step3-title").scrollIntoView({ block: "start" });
  }

  /* A review with no wording change: only the section file's LAST-REVIEWED date changes. */
  function openReviewSubmission(section, parsed, result) {
    setMode(true, section);
    $("ce-reviewed").value = parsed.reviewedDate;
    state.sentText = state.original;
    const messages = [el("p", null, `Opened the review of ${section.title} from ${parsed.from || "an unnamed sender"}: the wording is still correct, with no change.`)];
    const current = versionInfo(section).version;
    if (parsed.basedVersion && current && parsed.basedVersion !== current) {
      messages.push(el("p", { class: "ce-label-warning" }, `Note: they reviewed version ${parsed.basedVersion}, but the current version is ${current}. Ask them to review the current wording.`));
    }
    if (!parsed.reviewedDate) {
      messages.push(el("p", { class: "ce-label-error" }, "The review has no date reviewed. Ask the sender, then enter it under Date reviewed in step 2."));
    }
    state.reviewerFile = { name: section.file, reviewOnly: true };
    $("ce-download-file").hidden = false;
    $("ce-download-manifest").hidden = true;
    $("ce-aasc").hidden = true;
    messages.push(el("p", null, "Choose Download the updated section file: only its LAST-REVIEWED date and a REVIEWED line change, so the version, content-manifest.json, and instructors’ syllabi stay as they are. On GitHub, open the content folder, choose Add file → Upload files, upload the file, and create a pull request."));
    showResult(result, messages, !parsed.reviewedDate);
    $("ce-step3-title").scrollIntoView({ block: "start" });
  }

  function openDataSubmission(section, parsed, result) {
    let data;
    try {
      data = JSON.parse(parsed.wording);
    } catch (error) {
      showResult(result, "The dates or list in this change are damaged (an email program may have changed them). Open the .txt copy attached to the email instead, or ask the sender to choose “Save a copy of my change” and attach it.", true);
      return;
    }
    const shapeOk = section.kind === "calendar" ? Array.isArray(data.terms) : Array.isArray(data.practices);
    if (!shapeOk) {
      showResult(result, `This change does not contain ${section.title}.`, true);
      return;
    }
    state.data = data;
    kindOf().render(state.data, $("ce-data"), updateData);
    state.sentText = currentValue();
    updateData();
    const errors = kindOf().check(state.data).filter((problem) => problem.level === "error");
    const messages = [el("p", null, `Opened the change to ${section.title} from ${parsed.from || "an unnamed sender"}. Its changes are listed in step 3.`), ...reviewerNotes(section, parsed)];
    if (errors.length) {
      messages.push(el("p", { class: "ce-label-error" }, `It has ${errors.length} problem${errors.length === 1 ? "" : "s"} to fix first (see Checks in step 2). Fix them, or ask the sender.`));
    } else {
      state.reviewerFile = { name: section.file };
      showDownloads(true);
      messages.push(el("p", null, DOWNLOAD_STEPS));
    }
    showResult(result, messages, errors.length > 0);
    $("ce-step3-title").scrollIntoView({ block: "start" });
  }

  /* What the reviewer publishes: the new version, the effective date, who sent it. */
  function publication() {
    const effectiveDate = $("ce-effective").value;
    if (!isRealDate(effectiveDate)) return null;
    const info = versionInfo(state.section);
    const entry = manifestEntryFor(state.section);
    const used = [info.version, entry.version, ...(Array.isArray(entry.scheduled) ? entry.scheduled.map((item) => item && item.version) : []),
      ...historyFor(state.section.file).map((item) => item.version)].filter(Boolean);
    const name = $("ce-name").value.trim();
    const title = $("ce-title").value.trim();
    const version = nextVersion(effectiveDate, used);
    const scheduled = effectiveDate > today();
    return {
      date: today(),
      effectiveDate,
      version,
      /* A future effective date: a scheduled version in its own file; the current file is left as it is. */
      scheduled,
      file: scheduled ? scheduledFileName(state.section.file, version) : state.section.file,
      editedBy: [name, title].filter(Boolean).join(", "),
      summary: $("ce-reason").value.trim().replace(/\s+/g, " ")
    };
  }

  /* Checks before either download; returns the publication details or null. */
  function readyToDownload() {
    const box = $("ce-reviewer-result");
    if (!state.section || !state.reviewerFile) return null;
    const errors = isData()
      ? kindOf().check(state.data).filter((problem) => problem.level === "error")
      : wordingProblems($("ce-text").value).filter((problem) => problem.level === "error");
    if (errors.length) {
      showResult(box, "Fix the problems under Checks in step 2 before downloading the files.", true);
      return null;
    }
    const details = publication();
    if (!details) {
      showResult(box, "Enter the effective date in step 3 before downloading the files.", true);
      $("ce-effective").focus();
      return null;
    }
    return details;
  }

  function downloadUpdatedFile() {
    if (state.reviewerFile && state.reviewerFile.reviewOnly) {
      const reviewed = $("ce-reviewed").value;
      if (!isRealDate(reviewed)) {
        showResult($("ce-reviewer-result"), "Enter the date reviewed in step 2 before downloading the file.", true);
        $("ce-reviewed").focus();
        return;
      }
      const by = [$("ce-name").value.trim(), $("ce-title").value.trim()].filter(Boolean).join(", ");
      const built = contentText.toFile(state.original, state.source, { date: reviewed, reviewedBy: by || "not recorded" });
      downloadText(state.loadedFile || state.section.file, built.file, "text/html;charset=utf-8");
      return;
    }
    const details = readyToDownload();
    if (!details) return;
    if (isData()) {
      downloadText(details.file, kindOf().toFile(state.data, details), "application/json;charset=utf-8");
      return;
    }
    const built = contentText.toFile($("ce-text").value, state.source, details);
    downloadText(details.file, built.file, "text/html;charset=utf-8");
  }

  /*
   * Record a published version in a manifest entry (a section, or a dataVersions entry).
   * Effective today or earlier: the entry's own file, version, and effective date change, and
   * scheduled versions that have already arrived are dropped (the change was made to the
   * wording in effect, so it replaces them). Effective later: a scheduled version is added
   * (replacing one with the same date) and the entry is otherwise left as it is.
   */
  function recordVersion(entry, details) {
    const scheduled = (Array.isArray(entry.scheduled) ? entry.scheduled : []).filter((item) => item && typeof item === "object");
    if (details.scheduled) {
      entry.scheduled = [...scheduled.filter((item) => item.effectiveDate !== details.effectiveDate),
        { file: details.file, version: details.version, effectiveDate: details.effectiveDate }]
        .sort((a, b) => String(a.effectiveDate).localeCompare(String(b.effectiveDate)));
      return;
    }
    entry.version = details.version;
    entry.effectiveDate = details.effectiveDate;
    delete entry.pending;
    delete entry.placeholderFile;
    const later = scheduled.filter((item) => String(item.effectiveDate) > details.date);
    if (later.length) entry.scheduled = later;
    else delete entry.scheduled;
  }

  /* content-manifest.json with the new version, the effective date, and a history entry. */
  async function downloadUpdatedManifest() {
    const details = readyToDownload();
    if (!details) return;
    let manifest;
    try {
      manifest = JSON.parse(await fetchText(config.manifestFile || "content-manifest.json"));
    } catch (error) {
      showResult($("ce-reviewer-result"), "content-manifest.json could not be loaded. Reload the page and try again.", true);
      return;
    }
    const versionDate = details.date.replace(/-/g, ".");
    const usedContentVersions = [manifest.contentVersion, ...(manifest.history || []).map((entry) => entry.contentVersion)];
    let contentVersion = versionDate;
    for (let n = 2; usedContentVersions.includes(contentVersion); n += 1) contentVersion = `${versionDate}-${n}`;
    manifest.contentVersion = contentVersion;
    manifest.lastUpdated = details.date;
    let entry;
    if (state.section.kind) {
      manifest.dataVersions = manifest.dataVersions || {};
      entry = manifest.dataVersions[state.section.file] = manifest.dataVersions[state.section.file] || {};
    } else {
      entry = (manifest.sections || []).find((section) => section.file === state.section.file);
    }
    if (entry) recordVersion(entry, details);
    const record = {
      contentVersion,
      published: details.date,
      file: state.section.file,
      title: state.section.title,
      version: details.version,
      effectiveDate: details.effectiveDate
    };
    if (details.editedBy) record.editedBy = details.editedBy;
    if (details.summary) record.summary = details.summary;
    if (details.scheduled) record.scheduledFile = details.file;
    manifest.history = [record, ...(manifest.history || [])];
    downloadText("content-manifest.json", `${JSON.stringify(manifest, null, 2)}\n`, "application/json;charset=utf-8");
  }

  /* ---------------- AASC review (Word document for the AASC agenda) ---------------- */

  /*
   * One line of the plain text, as Word runs: list marker and level, then bold, italic,
   * links (words followed by the address), and fill-ins ({Withdrawal date}), using the same
   * conversion as the syllabus so the document matches what students will see.
   */
  function lineToRuns(line) {
    const marker = contentText.LIST_MARKER.exec(line.replace(/\t/g, "    "));
    const escaped = /^\s*\\(- |\* |• |\d{1,2}[.)] )/.test(line);
    const list = marker && !escaped
      ? { level: marker[1].length >= 2 ? Math.max(1, Math.round(marker[1].length / 4)) : 0, numbered: Boolean(marker[3]) }
      : null;
    const bare = list ? marker[4] : line.trim().replace(/^\\(?=[-•\d])/, "");
    const html = contentText.toHtml(bare.replace(/^(\d{1,2}[.)] |- |\* |• )/, "\\$1"), state.source).html;
    const holder = document.createElement("div");
    holder.append(sanitize(html));
    const parts = [];
    (function walk(node, style) {
      node.childNodes.forEach((child) => {
        if (child.nodeType === Node.TEXT_NODE) { parts.push({ text: child.nodeValue, ...style }); return; }
        if (child.nodeType !== Node.ELEMENT_NODE) return;
        const tag = child.tagName.toLowerCase();
        if (child.hasAttribute("data-field")) {
          const field = (state.source.fields || []).find((candidate) => candidate.key === child.getAttribute("data-field"));
          parts.push({ text: `{${field ? field.label : child.getAttribute("data-field")}}`, ...style, italic: true });
        } else if (tag === "a") {
          walk(child, style);
          parts.push({ text: ` (${child.getAttribute("href") || ""})`, ...style });
        } else {
          walk(child, { ...style, bold: style.bold || tag === "strong" || tag === "b", italic: style.italic || tag === "em" || tag === "i" });
        }
      });
    })(holder.querySelector("p") || holder, {});
    const text = parts.map((part) => part.text).join("").replace(/\s+/g, " ").trim();
    return { list, parts, text };
  }

  /* Paragraphs of the current and proposed wording, matched line by line (longest common subsequence). */
  function lineOperations(before, after) {
    const a = wordingLines(before);
    const b = wordingLines(after);
    const table = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
    for (let i = a.length - 1; i >= 0; i -= 1) {
      for (let j = b.length - 1; j >= 0; j -= 1) {
        table[i][j] = a[i].trim() === b[j].trim() ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
      }
    }
    const ops = [];
    let i = 0;
    let j = 0;
    while (i < a.length || j < b.length) {
      if (i < a.length && j < b.length && a[i].trim() === b[j].trim()) { ops.push({ type: "same", line: b[j] }); i += 1; j += 1; }
      else if (j < b.length && (i >= a.length || table[i][j + 1] >= table[i + 1][j])) { ops.push({ type: "ins", line: b[j] }); j += 1; }
      else { ops.push({ type: "del", line: a[i] }); i += 1; }
    }
    /* A run of deleted lines next to a run of inserted lines: pair them as edited paragraphs. */
    const out = [];
    for (let k = 0; k < ops.length;) {
      if (ops[k].type === "same") { out.push(ops[k]); k += 1; continue; }
      const dels = [];
      const ins = [];
      while (k < ops.length && ops[k].type !== "same") { (ops[k].type === "del" ? dels : ins).push(ops[k].line); k += 1; }
      const pairs = Math.min(dels.length, ins.length);
      for (let n = 0; n < pairs; n += 1) out.push({ type: "edit", before: dels[n], line: ins[n] });
      dels.slice(pairs).forEach((line) => out.push({ type: "del", line }));
      ins.slice(pairs).forEach((line) => out.push({ type: "ins", line }));
    }
    return out;
  }

  function addLine(doc, info, parts, mark, listState) {
    if (info.list) {
      const newList = info.list.numbered && info.list.level === 0 && !listState.inNumbered;
      listState.inNumbered = info.list.numbered && info.list.level === 0 ? true : listState.inNumbered;
      doc.listItem(parts, { level: info.list.level, numbered: info.list.numbered, newList, mark });
    } else {
      listState.inNumbered = false;
      doc.paragraph(parts, { mark });
    }
  }

  function aascDocument() {
    const section = state.section;
    const info = versionInfo(section);
    const placements = (state.manifest && state.manifest.placements) || {};
    const effective = $("ce-effective").value;
    const from = [$("ce-name").value.trim(), $("ce-title").value.trim()].filter(Boolean).join(", ");
    const reason = $("ce-reason").value.trim();
    const owner = section.kind ? (state.dataOriginal.owner || "Academic Affairs (to be confirmed)") : (section.owner || headerValue(state.source.header, "OWNER") || "To be confirmed");
    const where = section.kind
      ? (section.kind === "calendar" ? "Every syllabus: course dates, drop and withdraw dates, and no-class days" : "The course AI statement (section 3.5), when an instructor starts from a practice")
      : (placements[section.placement] || section.placement || "");
    const doc = SCTCC.docx.create({
      title: `AASC review: ${section.title}`,
      author: reviewer.name || "SCTCC Syllabus Builder",
      footer: `SCTCC college syllabus content · ${section.title} · prepared ${formatDate(today())}`
    });
    doc.title("AASC Review: College Syllabus Content");
    doc.subtitle(section.title);
    doc.table([
      ["College section", section.title],
      ["Where it appears", where],
      ["In every syllabus?", section.kind ? "Yes" : (section.required ? "Yes, required" : "Only when an instructor turns it on")],
      ["Curator / owner", owner],
      ["Current version", info.version ? `${info.version}${info.effectiveDate ? `, effective ${formatDate(info.effectiveDate)}` : ""}` : "Not recorded"],
      ["Proposed effective date", effective ? formatDate(effective) : "Not given"],
      ["Proposed by", from || "Not given"],
      ["Reason for the change", reason || "Not given"],
      ["Curator approval", "Name: ______________________   Date: ____________"],
      ["Prepared for AASC by", `${reviewer.name || "The syllabus builder reviewer"}, ${formatDate(today())}`]
    ]);

    if (isData()) {
      doc.heading("Proposed changes", 1);
      const changes = kindOf().changes(state.dataOriginal, state.data);
      if (changes.length) changes.forEach((change) => doc.listItem([{ text: change }], { level: 0 }));
      else doc.paragraph([{ text: "No changes." }]);
    } else {
      doc.heading("Proposed changes", 1);
      doc.note("Shown as Word tracked changes: inserted words are underlined and deleted words are struck through. In Word, Review → Accept or Reject applies a change.");
      const listState = { inNumbered: false };
      lineOperations(state.original, $("ce-text").value).forEach((op) => {
        const now = lineToRuns(op.line);
        if (op.type === "same") { addLine(doc, now, now.parts, null, listState); return; }
        if (op.type === "ins") { addLine(doc, now, now.parts.map((part) => ({ ...part, ins: true })), "ins", listState); return; }
        if (op.type === "del") { addLine(doc, now, now.parts.map((part) => ({ ...part, del: true })), "del", listState); return; }
        const was = lineToRuns(op.before);
        const parts = diffWords(was.text, now.text).map((part) => ({ text: part.text, ins: part.type === "ins", del: part.type === "del" }));
        addLine(doc, now, parts, null, listState);
      });

      doc.heading("Proposed wording, as it will appear in syllabi", 1);
      const cleanState = { inNumbered: false };
      wordingLines($("ce-text").value).forEach((line) => {
        const now = lineToRuns(line);
        addLine(doc, now, now.parts, null, cleanState);
      });
      if ((state.source.fields || []).length) {
        doc.note(`Words in curly brackets, such as {${state.source.fields[0].label}}, are filled in from each instructor’s syllabus.`);
      }
    }

    doc.heading("AASC decision", 1);
    ["☐ Approved as written", "☐ Approved with changes (describe below)", "☐ Not approved", "☐ Tabled to a later meeting"].forEach((text) => doc.paragraph([{ text }]));
    doc.paragraph([{ text: "Meeting date: ____________________" }]);
    doc.paragraph([{ text: "Notes:" }]);
    return doc;
  }

  function aascFileName() {
    const effective = $("ce-effective").value || today();
    return `AASC review - ${state.section.title.replace(/[\\/:*?"<>|]/g, "")} - effective ${effective}.docx`;
  }

  let lastAascMailto = "";

  function prepareAascReview() {
    const box = $("ce-aasc-result");
    if (!state.section) return;
    const errors = isData()
      ? kindOf().check(state.data).filter((problem) => problem.level === "error")
      : contentText.check($("ce-text").value, state.source).filter((problem) => problem.level === "error");
    if (errors.length) { showResult(box, "Fix the problems under Checks in step 2 first.", true); return; }
    if (currentValue() === originalValue()) { showResult(box, "There are no changes to send to AASC.", true); return; }
    if (!isRealDate($("ce-effective").value)) {
      showResult(box, "Enter the proposed effective date in step 3 first.", true);
      $("ce-effective").focus();
      return;
    }
    const fileName = aascFileName();
    const url = URL.createObjectURL(aascDocument().toBlob());
    const link = el("a", { href: url, download: fileName });
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 2000);

    const coordinator = config.aascCoordinator || { name: "", email: "" };
    const first = (coordinator.name || "").split(" ")[0];
    const effective = formatDate($("ce-effective").value);
    const from = [$("ce-name").value.trim(), $("ce-title").value.trim()].filter(Boolean).join(", ");
    const subject = `AASC review: ${state.section.title} (effective ${effective})`;
    const body = `${first ? `Hello ${first},` : "Hello,"}\n\nPlease add this proposed change to the college syllabus section "${state.section.title}" to the next AASC agenda and the AASC Teams page.\n\nProposed by: ${from || "not given"}\nProposed effective date: ${effective}\n\nThe Word document is attached: ${fileName}\n[Drag the downloaded file into this message before sending.]\n\nThank you,\n${reviewer.name || ""}\n`;
    lastAascMailto = `mailto:${encodeURIComponent(coordinator.email || "")}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
    window.location.href = lastAascMailto;
    showResult(box, [
      el("p", null, el("strong", null, `Saved “${fileName}” to your Downloads folder.`)),
      el("ol", null,
        el("li", null, `Your email program should open a message to ${coordinator.name || "the AASC coordinator"}.`),
        el("li", null, "Drag the Word document from your Downloads folder into the message, then send it."),
        el("li", null, "After AASC approves, come back here, open the same change, and download the files to publish it.")),
      coordinator.email ? el("p", null, "No email opened? Write to ", el("a", { href: `mailto:${coordinator.email}` }, coordinator.email), " and attach the document.") : null
    ], false);
  }

  /* ---------------- start-up ---------------- */

  function bind() {
    $("ce-section").addEventListener("change", (event) => chooseSection(event.target.value));
    let typing = 0;
    $("ce-text").addEventListener("input", () => {
      window.clearTimeout(typing);
      typing = window.setTimeout(update, 150);
    });
    $("ce-text").addEventListener("keydown", (event) => {
      if (!(event.ctrlKey || event.metaKey)) return;
      const key = event.key.toLowerCase();
      if (key === "b" || key === "i" || key === "k") {
        event.preventDefault();
        applyFormat(key === "b" ? "bold" : key === "i" ? "italic" : "link");
      }
    });
    document.querySelectorAll("[data-format]").forEach((button) => {
      /* Keep the selection in the editing box when a button is pressed with the mouse. */
      button.addEventListener("mousedown", (event) => event.preventDefault());
      button.addEventListener("click", () => applyFormat(button.getAttribute("data-format")));
    });
    $("ce-start-over").addEventListener("click", () => {
      if ($("ce-text").value !== state.starting && !window.confirm("Start over? This brings back the current wording and removes your changes.")) return;
      setText(state.starting);
      update();
      editorBox().focus();
    });
    let richTyping = 0;
    $("ce-rich").addEventListener("input", () => {
      window.clearTimeout(richTyping);
      richTyping = window.setTimeout(readRich, 150);
    });
    $("ce-rich").addEventListener("paste", pasteIntoRich);
    $("ce-rich").addEventListener("keydown", (event) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "k") return;
      event.preventDefault();
      applyRichFormat("link");
    });
    /* Ctrl+B and Ctrl+I are the browser's own in the box; read the result afterward. */
    $("ce-rich").addEventListener("keyup", (event) => {
      if ((event.ctrlKey || event.metaKey) && /^[bi]$/i.test(event.key)) readRich();
    });
    $("ce-codes").addEventListener("change", () => setCodesView($("ce-codes").checked));
    try { document.execCommand("defaultParagraphSeparator", false, "p"); } catch (error) { /* older browsers use div, which is handled */ }
    $("ce-checks").addEventListener("click", (event) => {
      const button = event.target.closest("[data-line]");
      if (button) goToLine(Number(button.getAttribute("data-line")));
    });
    $("ce-data-start-over").addEventListener("click", () => {
      if (!isData()) return;
      if (currentValue() !== originalValue() && !window.confirm("Start over? This brings back the current values and removes your changes.")) return;
      state.data = contentData.clone(state.dataOriginal);
      kindOf().render(state.data, $("ce-data"), updateData);
      updateData();
      $("ce-data").querySelector("input, select, textarea").focus();
    });
    $("ce-data-checks").addEventListener("click", (event) => {
      const button = event.target.closest("[data-target]");
      if (!button) return;
      const target = document.getElementById(button.getAttribute("data-target"));
      if (!target) return;
      const field = target.matches("input, select, textarea") ? target : target.querySelector("input, select, textarea");
      (field || target).focus();
      (field || target).scrollIntoView({ block: "center" });
    });
    $("ce-send").addEventListener("click", send);
    $("ce-download-copy").addEventListener("click", downloadCopy);
    $("ce-open-submission").addEventListener("click", openSubmission);
    $("ce-download-file").addEventListener("click", downloadUpdatedFile);
    $("ce-download-manifest").addEventListener("click", downloadUpdatedManifest);
    $("ce-aasc").addEventListener("click", prepareAascReview);
    $("ce-submission-file").addEventListener("change", async (event) => {
      const file = event.target.files && event.target.files[0];
      if (!file) return;
      $("ce-submission").value = await file.text();
      event.target.value = "";
      openSubmission();
    });
    window.addEventListener("beforeunload", (event) => {
      if (hasUnsentEdits()) { event.preventDefault(); event.returnValue = ""; }
    });
    $("ce-reviewer-name").textContent = reviewer.name || "the syllabus builder reviewer";
    ["ce-mode-edit", "ce-mode-review"].forEach((id) => $(id).addEventListener("change", () => setMode($("ce-mode-review").checked)));
    setUpTooltips();
    setUpReportProblem();
  }

  /* Esc hides a formatting button's directions; they come back on the next hover or focus. */
  function setUpTooltips() {
    const wraps = Array.from(document.querySelectorAll(".ce-tip-wrap"));
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") wraps.forEach((wrap) => wrap.classList.add("ce-tip-dismissed"));
    });
    wraps.forEach((wrap) => {
      const show = () => wrap.classList.remove("ce-tip-dismissed");
      wrap.addEventListener("mouseenter", show);
      wrap.addEventListener("focusin", show);
    });
  }

  /*
   * "Report a problem": the content editor's own form if the config names one, otherwise
   * the builder's feedback form, otherwise an email to the reviewer.
   */
  function setUpReportProblem() {
    const link = $("ce-report-problem");
    const form = [config.contentEditorProblemUrl, config.feedbackFormUrl]
      .map((url) => String(url || "").trim())
      .find((url) => /^https:\/\//.test(url));
    if (form) {
      link.href = form;
    } else if (reviewer.email) {
      link.href = `mailto:${reviewer.email}?subject=${encodeURIComponent("Problem with the College Content Editor")}`;
      link.removeAttribute("target");
      link.querySelector(".visually-hidden").remove();
    } else {
      return;
    }
    link.hidden = false;
  }

  bind();
  loadManifest();

  window.SCTCC.contentEditor = { parseSubmission, diffWords, lastMailto: () => lastMailto, lastAascMailto: () => lastAascMailto, submissionText: () => (state.section ? submissionText() : "") };
})();
