/*
 * SCTCC Syllabus Builder — institutional content loader
 *
 * 1. Reads content/content-manifest.json.
 * 2. Fetches every listed fragment (enabled or not, so toggling needs no refetch).
 * 3. Reads the curator header comment (OWNER, LAST-REVIEWED, VERSION).
 * 4. Sanitizes the HTML with an allowlist. Scripts never run: DOMParser does not
 *    execute them, and the sanitizer drops them before anything reaches the page.
 * 5. Holds college changes until their effective date: a section (or data file) may list
 *    "scheduled" versions, each in its own file; the builder uses the newest one whose
 *    effective date has arrived, and the prior version until then.
 */
window.SCTCC = window.SCTCC || {};

(function () {
  "use strict";

  /* Tags kept as-is. Anything not listed is unwrapped (its text is kept). */
  const ALLOWED_TAGS = new Set([
    "P", "STRONG", "B", "EM", "I", "U", "UL", "OL", "LI", "A", "BR",
    "H4", "H5", "SPAN", "BLOCKQUOTE", "ABBR", "CODE"
  ]);

  /* Tags removed together with everything inside them. */
  const DROPPED_TAGS = new Set([
    "SCRIPT", "STYLE", "IFRAME", "FRAME", "OBJECT", "EMBED", "FORM", "INPUT",
    "BUTTON", "TEXTAREA", "SELECT", "OPTION", "TEMPLATE", "LINK", "META",
    "NOSCRIPT", "SVG", "MATH", "IMG", "PICTURE", "VIDEO", "AUDIO", "CANVAS",
    "BASE", "HEAD", "TITLE"
  ]);

  const ALLOWED_CLASSES = new Set(["mission"]);
  const SAFE_HREF = /^(https?:|mailto:|tel:|#)/i;
  const SAFE_FILE_NAME = /^[a-z0-9][a-z0-9-]*\.html$/;
  const FIELD_NAME = /^[A-Za-z][A-Za-z0-9]*(\.[A-Za-z][A-Za-z0-9]*)*$/;

  class ContentLoadError extends Error {
    constructor(message) {
      super(message);
      this.name = "ContentLoadError";
    }
  }

  function resolveBaseUrl(config) {
    return new URL(config.contentBaseUrl || "./content/", window.location.href);
  }

  async function fetchText(url) {
    let response;
    try {
      response = await fetch(url, { cache: "no-cache" });
    } catch (networkError) {
      if (window.location.protocol === "file:") {
        throw new ContentLoadError(
          "The page was opened directly from a file. Browsers block loading content this way; " +
          "open it through GitHub Pages or a local web server (see the README)."
        );
      }
      throw new ContentLoadError("The file could not be reached. Check your connection and the content address.");
    }
    if (!response.ok) {
      throw new ContentLoadError(`The server answered ${response.status} (${response.statusText || "error"}).`);
    }
    return response.text();
  }

  function validateManifest(manifest) {
    const problems = [];
    if (!manifest || typeof manifest !== "object") {
      return ["The manifest is not a JSON object."];
    }
    if (!Array.isArray(manifest.sections)) {
      return ["The manifest has no \"sections\" list."];
    }
    const seen = new Set();
    manifest.sections.forEach((section, index) => {
      const label = section && section.id ? `"${section.id}"` : `#${index + 1}`;
      if (!section || typeof section.id !== "string" || !section.id) {
        problems.push(`Section ${label} has no id.`);
        return;
      }
      if (seen.has(section.id)) problems.push(`Section ${label} is listed more than once.`);
      seen.add(section.id);
      if (typeof section.file !== "string" || !SAFE_FILE_NAME.test(section.file)) {
        problems.push(`Section ${label} has an invalid file name. Use lowercase letters, numbers, and hyphens ending in .html.`);
      }
      if (typeof section.placement !== "string" || !section.placement) {
        problems.push(`Section ${label} has no placement.`);
      }
    });
    return problems;
  }

  async function loadManifest(config) {
    const url = new URL(config.manifestFile || "content-manifest.json", resolveBaseUrl(config));
    const text = await fetchText(url);
    let manifest;
    try {
      manifest = JSON.parse(text);
    } catch (parseError) {
      throw new ContentLoadError("content-manifest.json is not valid JSON. Check for a missing comma or quotation mark.");
    }
    const problems = validateManifest(manifest);
    if (problems.length && !Array.isArray(manifest.sections)) {
      throw new ContentLoadError(problems.join(" "));
    }
    return { manifest, problems };
  }

  /* Read "KEY: value" lines from the first HTML comment in a fragment. */
  function readCuratorHeader(text) {
    const meta = {};
    const match = /<!--([\s\S]*?)-->/.exec(text);
    if (!match) return meta;
    match[1].split(/\r?\n/).forEach((line) => {
      const pair = /^\s*([A-Z][A-Z-]*)\s*:\s*(.+?)\s*$/.exec(line);
      if (pair && ["SECTION", "OWNER", "LAST-REVIEWED", "VERSION", "SOURCE"].includes(pair[1])) {
        meta[pair[1].toLowerCase()] = pair[2];
      }
    });
    return meta;
  }

  function copySafeAttributes(source, target) {
    const tag = source.tagName;
    if (tag === "A") {
      const href = (source.getAttribute("href") || "").trim();
      /* Every web link is served as https://, whatever the fragment says. */
      if (SAFE_HREF.test(href)) target.setAttribute("href", href.replace(/^http:\/\//i, "https://"));
      const title = source.getAttribute("title");
      if (title) target.setAttribute("title", title);
    }
    if (tag === "ABBR") {
      const title = source.getAttribute("title");
      if (title) target.setAttribute("title", title);
    }
    if (tag === "SPAN") {
      const field = source.getAttribute("data-field");
      if (field && FIELD_NAME.test(field)) {
        target.setAttribute("data-field", field);
        const format = source.getAttribute("data-format");
        if (format === "date" || format === "date-short") target.setAttribute("data-format", format);
        const fallback = source.getAttribute("data-default");
        if (fallback) target.setAttribute("data-default", fallback.slice(0, 200));
      }
    }
    if (tag === "OL") {
      const type = source.getAttribute("type");
      if (type && /^[1aAiI]$/.test(type)) target.setAttribute("type", type);
    }
    const classes = (source.getAttribute("class") || "").split(/\s+/).filter((name) => ALLOWED_CLASSES.has(name));
    if (classes.length) target.setAttribute("class", classes.join(" "));
  }

  function sanitizeInto(sourceParent, targetParent) {
    sourceParent.childNodes.forEach((node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        targetParent.appendChild(document.createTextNode(node.nodeValue));
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return; /* comments and others are dropped */
      const tag = node.tagName.toUpperCase();
      if (DROPPED_TAGS.has(tag)) return;
      if (!ALLOWED_TAGS.has(tag)) {
        sanitizeInto(node, targetParent); /* unwrap unknown tags, keep their text */
        return;
      }
      const clean = document.createElement(tag.toLowerCase());
      copySafeAttributes(node, clean);
      sanitizeInto(node, clean);
      targetParent.appendChild(clean);
    });
  }

  /* Returns a DocumentFragment containing only allowlisted markup. */
  function sanitizeFragmentHtml(htmlText) {
    const parsed = new DOMParser().parseFromString(`<!DOCTYPE html><html><body>${htmlText}</body></html>`, "text/html");
    const output = document.createDocumentFragment();
    sanitizeInto(parsed.body, output);
    return output;
  }

  async function loadSection(definition, baseUrl) {
    const result = { definition, fragment: null, meta: {}, error: null };
    /* "pending": true — the college text is not written yet; nothing to load, and not an error. */
    if (definition.pending === true) {
      result.pending = true;
      /* A pending section may have a labeled placeholder, shown only in the instructor's preview. */
      if (typeof definition.placeholderFile === "string" && SAFE_FILE_NAME.test(definition.placeholderFile)) {
        try {
          result.placeholder = sanitizeFragmentHtml(await fetchText(new URL(definition.placeholderFile, baseUrl)));
        } catch (error) { /* no placeholder: nothing to show, not an error */ }
      }
      return result;
    }
    if (typeof definition.file !== "string" || !SAFE_FILE_NAME.test(definition.file)) {
      result.error = "The manifest lists an invalid file name for this section.";
      return result;
    }
    try {
      const text = await fetchText(new URL(definition.file, baseUrl));
      result.meta = readCuratorHeader(text);
      result.fragment = sanitizeFragmentHtml(text);
      if (!result.fragment.textContent.trim()) {
        result.error = "The file loaded but contains no text.";
      }
    } catch (error) {
      result.error = error instanceof ContentLoadError ? error.message : "The file could not be loaded.";
    }
    return result;
  }

  const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
  const TERM_DATE_FIELDS = ["startDate", "endDate", "finalsStart", "finalsEnd", "lastDayToDrop", "lastDayToWithdraw"];

  /*
   * Check the academic calendar file. Bad entries are skipped and reported;
   * the rest is kept. Returns { calendar, problems[] }.
   */
  function validateAcademicCalendar(raw) {
    const problems = [];
    if (!raw || typeof raw !== "object" || !Array.isArray(raw.terms)) {
      return { calendar: null, problems: ["academic-calendar.json has no \"terms\" list."] };
    }
    const terms = [];
    raw.terms.forEach((term, index) => {
      const name = term && term.term && term.year ? `${term.term} ${term.year}` : `term #${index + 1}`;
      if (!term || typeof term.term !== "string" || !String(term.year || "").trim()) {
        problems.push(`Academic calendar: ${name} needs a "term" and a "year"; it was skipped.`);
        return;
      }
      const clean = { term: term.term.trim(), year: String(term.year).trim(), verified: term.verified === true, noClassDates: [] };
      let valid = true;
      TERM_DATE_FIELDS.forEach((fieldName) => {
        const value = term[fieldName];
        if (value === undefined || value === null || value === "") {
          clean[fieldName] = "";
        } else if (typeof value === "string" && ISO_DATE.test(value)) {
          clean[fieldName] = value;
        } else {
          problems.push(`Academic calendar: ${name} "${fieldName}" should be a date like 2027-01-11.`);
          clean[fieldName] = "";
        }
      });
      if (!clean.startDate || !clean.endDate) {
        problems.push(`Academic calendar: ${name} needs a start and end date; it was skipped.`);
        valid = false;
      }
      (Array.isArray(term.noClassDates) ? term.noClassDates : []).forEach((item) => {
        if (item && typeof item.date === "string" && ISO_DATE.test(item.date)) {
          clean.noClassDates.push({ date: item.date, label: typeof item.label === "string" ? item.label.trim() : "" });
        } else {
          problems.push(`Academic calendar: ${name} has a no-class date that is not a date like 2027-01-18.`);
        }
      });
      if (valid) terms.push(clean);
    });
    return {
      calendar: {
        status: ["official", "published"].includes(raw.status) ? raw.status : "sample",
        lastReviewed: typeof raw.lastReviewed === "string" ? raw.lastReviewed : "",
        owner: typeof raw.owner === "string" ? raw.owner : "",
        terms
      },
      problems
    };
  }

  async function loadAcademicCalendar(fileName, baseUrl) {
    if (typeof fileName !== "string" || !/^[a-z0-9][a-z0-9-]*\.json$/.test(fileName)) {
      return { calendar: null, problems: ["The manifest lists an invalid academic calendar file name."] };
    }
    try {
      const text = await fetchText(new URL(fileName, baseUrl));
      let raw;
      try {
        raw = JSON.parse(text);
      } catch (parseError) {
        return { calendar: null, problems: [`${fileName} is not valid JSON. Check for a missing comma or quotation mark.`] };
      }
      return validateAcademicCalendar(raw);
    } catch (error) {
      return { calendar: null, problems: [`${fileName}: ${error instanceof ContentLoadError ? error.message : "could not be loaded."}`] };
    }
  }

  /* The college default grading scale (content/grading-scale.json). */
  async function loadGradingScale(fileName, baseUrl) {
    if (typeof fileName !== "string" || !/^[a-z0-9][a-z0-9-]*\.json$/.test(fileName)) {
      return { scale: null, problems: ["The manifest lists an invalid grading scale file name."] };
    }
    try {
      const text = await fetchText(new URL(fileName, baseUrl));
      let raw;
      try {
        raw = JSON.parse(text);
      } catch (parseError) {
        return { scale: null, problems: [`${fileName} is not valid JSON. Check for a missing comma or quotation mark.`] };
      }
      const rows = raw && Array.isArray(raw.scale) ? raw.scale : null;
      const scale = rows && rows.every((row) => row && typeof row.label === "string" && Number.isFinite(row.minPercent) && Number.isFinite(row.maxPercent))
        ? rows.map((row) => ({ label: row.label.trim(), minPercent: row.minPercent, maxPercent: row.maxPercent }))
        : null;
      if (!scale || !scale.length) return { scale: null, problems: [`${fileName} has no usable "scale" list.`] };
      const check = window.SCTCC.grading ? window.SCTCC.grading.validateScale(scale) : { errors: [] };
      if (check.errors.length) return { scale: null, problems: check.errors.map((message) => `${fileName}: ${message}`) };
      return { scale, problems: [] };
    } catch (error) {
      return { scale: null, problems: [`${fileName}: ${error instanceof ContentLoadError ? error.message : "could not be loaded."}`] };
    }
  }

  /*
   * The list of college catalogs the builder checks against (content/catalog-index.json).
   * Only the list is loaded here; each catalog file is loaded when it is first needed.
   */
  async function loadCatalogIndex(fileName, baseUrl) {
    if (typeof fileName !== "string" || !/^[a-z0-9][a-z0-9-]*\.json$/.test(fileName)) {
      return { index: null, problems: ["The manifest lists an invalid catalog list file name."] };
    }
    try {
      const raw = JSON.parse(await fetchText(new URL(fileName, baseUrl)));
      const catalogs = (raw && Array.isArray(raw.catalogs) ? raw.catalogs : []).filter((entry) =>
        entry && /^\d{4}-\d{2}$/.test(entry.id) && typeof entry.label === "string"
        && /^catalog-\d{4}-\d{2}\.json$/.test(entry.file || ""));
      if (!catalogs.length) return { index: null, problems: [`${fileName} lists no usable catalogs.`] };
      return {
        index: { catalogs: catalogs.map((entry) => ({ id: entry.id, label: entry.label, file: entry.file, sourceUrl: entry.sourceUrl || "" })) },
        problems: []
      };
    } catch (error) {
      return {
        index: null,
        problems: [`${fileName}: ${error instanceof ContentLoadError ? error.message : "could not be read (check that it is valid JSON)."}`]
      };
    }
  }

  /*
   * The course AI practices faculty can start from (content/ai-practices.json).
   * Entries missing an id, name, or text are skipped and reported.
   */
  async function loadAiPractices(fileName, baseUrl) {
    if (typeof fileName !== "string" || !/^[a-z0-9][a-z0-9-]*\.json$/.test(fileName)) {
      return { practices: [], problems: ["The manifest lists an invalid AI practices file name."] };
    }
    try {
      const raw = JSON.parse(await fetchText(new URL(fileName, baseUrl)));
      const problems = [];
      const practices = (raw && Array.isArray(raw.practices) ? raw.practices : []).filter((entry, index) => {
        const ok = entry && /^[a-z0-9-]+$/.test(entry.id || "") && typeof entry.name === "string" && entry.name.trim()
          && typeof entry.text === "string" && entry.text.trim();
        if (!ok) problems.push(`${fileName}: practice ${index + 1} is missing its id, name, or text and was skipped.`);
        return ok;
      }).map((entry) => ({ id: entry.id, name: entry.name.trim(), summary: String(entry.summary || "").trim(), text: entry.text.trim() }));
      return { practices, problems };
    } catch (error) {
      return {
        practices: [],
        problems: [`${fileName}: ${error instanceof ContentLoadError ? error.message : "could not be read (check that it is valid JSON)."}`]
      };
    }
  }

  /*
   * MnTC goal area names (content/mntc-goal-areas.json), as a map from goal id
   * ("6", "7A") to name. Entries missing an id or name are skipped and reported.
   */
  async function loadMntcGoalAreas(fileName, baseUrl) {
    if (typeof fileName !== "string" || !/^[a-z0-9][a-z0-9-]*\.json$/.test(fileName)) {
      return { goals: null, problems: ["The manifest lists an invalid MnTC goal area file name."] };
    }
    try {
      const raw = JSON.parse(await fetchText(new URL(fileName, baseUrl)));
      const problems = [];
      const goals = {};
      (raw && Array.isArray(raw.goals) ? raw.goals : []).forEach((entry, index) => {
        const id = entry && String(entry.id || "").trim().toUpperCase();
        const name = entry && String(entry.name || "").trim();
        if (!/^(10|[1-9][AB]?)$/.test(id || "") || !name) problems.push(`${fileName}: goal ${index + 1} is missing its id or name and was skipped.`);
        else goals[id] = name;
      });
      if (!Object.keys(goals).length) return { goals: null, problems: [`${fileName} has no usable "goals" list.`] };
      return { goals, problems };
    } catch (error) {
      return {
        goals: null,
        problems: [`${fileName}: ${error instanceof ContentLoadError ? error.message : "could not be read (check that it is valid JSON)."}`]
      };
    }
  }

  /*
   * Sample wording for the instructor's own fields (content/sample-wording.json),
   * as a map from data field ("policies.lateWork") to text. Entries missing a
   * field or text are skipped and reported.
   */
  async function loadSampleWording(fileName, baseUrl) {
    if (typeof fileName !== "string" || !/^[a-z0-9][a-z0-9-]*\.json$/.test(fileName)) {
      return { samples: {}, problems: ["The manifest lists an invalid sample wording file name."] };
    }
    try {
      const raw = JSON.parse(await fetchText(new URL(fileName, baseUrl)));
      const problems = [];
      const samples = {};
      (raw && Array.isArray(raw.samples) ? raw.samples : []).forEach((entry, index) => {
        const path = entry && String(entry.field || "").trim();
        const text = entry && String(entry.text || "").trim();
        if (!/^[a-z]+(\.[a-z]+)+$/i.test(path || "") || !text) problems.push(`${fileName}: sample ${index + 1} is missing its field or text and was skipped.`);
        else samples[path] = text;
      });
      return { samples, problems };
    } catch (error) {
      return {
        samples: {},
        problems: [`${fileName}: ${error instanceof ContentLoadError ? error.message : "could not be read (check that it is valid JSON)."}`]
      };
    }
  }

  /* Load one JSON file from the content folder (used for catalog files). */
  async function loadJsonFile(fileName, config) {
    if (typeof fileName !== "string" || !/^[a-z0-9][a-z0-9-]*\.json$/.test(fileName)) {
      throw new ContentLoadError("Invalid file name.");
    }
    const text = await fetchText(new URL(fileName, resolveBaseUrl(config)));
    try {
      return JSON.parse(text);
    } catch (parseError) {
      throw new ContentLoadError(`${fileName} is not valid JSON.`);
    }
  }

  /* ---------- Changes that wait for their effective date ---------- */

  /* A date as yyyy-mm-dd in the computer's own time zone. */
  function localIsoDate(date) {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  }

  /*
   * The date that decides which college versions are in effect: today, unless the page
   * address has ?contentDate=2027-01-04 (to preview a scheduled change before its date)
   * or the configuration sets contentDate. Students never need either.
   */
  function contentDate(config) {
    let requested = "";
    try {
      requested = new URLSearchParams(window.location.search).get("contentDate") || "";
    } catch (error) { requested = ""; }
    if (!ISO_DATE.test(requested) && config && typeof config.contentDate === "string") requested = config.contentDate;
    return ISO_DATE.test(requested) ? requested : localIsoDate(new Date());
  }

  /*
   * The scheduled versions of a section or data file, oldest effective date first.
   * Entries without a safe file name or a real date are left out (the content check reports them).
   */
  function scheduledVersions(entry, fileNamePattern) {
    const list = entry && Array.isArray(entry.scheduled) ? entry.scheduled : [];
    return list
      .filter((item) => item && typeof item.file === "string" && fileNamePattern.test(item.file)
        && typeof item.effectiveDate === "string" && ISO_DATE.test(item.effectiveDate))
      .slice()
      .sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate));
  }

  /*
   * Which version of a section or data file is in effect on `asOf`.
   * entry: { file, version, effectiveDate, scheduled: [{ file, version, effectiveDate }] }.
   * Returns { file, version, effectiveDate, scheduled (the version used, or null), waiting[] }.
   */
  function versionInEffect(entry, asOf, fileNamePattern) {
    const list = scheduledVersions(entry, fileNamePattern || SAFE_FILE_NAME);
    const arrived = list.filter((item) => item.effectiveDate <= asOf);
    const chosen = arrived.length ? arrived[arrived.length - 1] : null;
    return {
      file: chosen ? chosen.file : entry.file,
      version: chosen ? chosen.version || "" : entry.version || "",
      effectiveDate: chosen ? chosen.effectiveDate : entry.effectiveDate || "",
      scheduled: chosen,
      waiting: list.filter((item) => item.effectiveDate > asOf)
    };
  }

  /*
   * The section as the builder should use it on `asOf`. When a scheduled version has arrived,
   * its file and version replace the prior ones (and a pending section stops being pending).
   * baseFile keeps the name the manifest and history use for the section.
   */
  function sectionInEffect(definition, asOf) {
    const effect = versionInEffect(definition, asOf, SAFE_FILE_NAME);
    const result = { ...definition, baseFile: definition.file, waiting: effect.waiting };
    if (effect.scheduled) {
      result.file = effect.file;
      result.version = effect.version;
      result.effectiveDate = effect.effectiveDate;
      result.pending = false;
      delete result.placeholderFile;
    }
    return result;
  }

  /* The file to load for a data file named in the manifest (academic calendar, AI practices). */
  function dataFileInEffect(manifest, fileName, asOf) {
    const entry = manifest.dataVersions && manifest.dataVersions[fileName];
    if (!entry || typeof entry !== "object") return { file: fileName, waiting: [] };
    const effect = versionInEffect({ ...entry, file: fileName }, asOf, /^[a-z0-9][a-z0-9-]*\.json$/);
    return { file: effect.file, version: effect.version, effectiveDate: effect.effectiveDate, waiting: effect.waiting };
  }

  /*
   * The change history as of `asOf`: changes whose effective date has not arrived are left
   * out, and the rest are ordered by the day each one reached syllabi (the later of its
   * publish and effective dates), newest first. The first entry's contentVersion is the
   * version a saved syllabus records, so a scheduled change that arrives later still makes
   * the builder say "College content has been updated" for syllabi saved before it.
   */
  function historyInEffect(manifest, asOf) {
    const history = Array.isArray(manifest.history) ? manifest.history.filter((entry) => entry && typeof entry === "object") : [];
    const reached = (entry) => {
      const published = ISO_DATE.test(entry.published || "") ? entry.published : "";
      const effective = ISO_DATE.test(entry.effectiveDate || "") ? entry.effectiveDate : "";
      return published > effective ? published : effective;
    };
    return history
      .map((entry, index) => ({ entry, index, reached: reached(entry) }))
      .filter((item) => !item.reached || item.reached <= asOf)
      .sort((a, b) => (b.reached || "").localeCompare(a.reached || "") || a.index - b.index)
      .map((item) => item.entry);
  }

  /*
   * The college content version the builder reports and saves with each syllabus.
   * With no history, or a contentVersion the history doesn't know (a change made by hand),
   * it is the manifest's own contentVersion; otherwise the newest change in effect.
   */
  function contentVersionInEffect(manifest, history) {
    const all = Array.isArray(manifest.history) ? manifest.history : [];
    const own = manifest.contentVersion || "";
    if (!all.length || !all.some((entry) => entry && entry.contentVersion === own)) return own;
    return history.length ? history[0].contentVersion || own : own;
  }

  /*
   * Load the manifest and all fragments.
   * Never throws: problems are returned in `errors` so the page can show them
   * to instructors without exposing raw JavaScript errors to students.
   */
  async function loadContent(config) {
    const outcome = {
      manifest: null, sections: [], errors: [], academicCalendar: null, gradingScale: null, catalogIndex: null, aiPractices: [], mntcGoals: null, sampleWording: {},
      asOf: "", asOfIsNotToday: false, history: [], contentVersion: "", waiting: []
    };
    try {
      const { manifest, problems } = await loadManifest(config);
      outcome.manifest = manifest;
      problems.forEach((problem) => outcome.errors.push(`Manifest: ${problem}`));
    } catch (error) {
      outcome.errors.push(
        `Manifest: ${error instanceof ContentLoadError ? error.message : "The content list could not be loaded."}`
      );
      return outcome;
    }

    const baseUrl = resolveBaseUrl(config);
    const asOf = contentDate(config);
    outcome.asOf = asOf;
    outcome.asOfIsNotToday = asOf !== localIsoDate(new Date());
    outcome.history = historyInEffect(outcome.manifest, asOf);
    outcome.contentVersion = contentVersionInEffect(outcome.manifest, outcome.history);
    const definitions = outcome.manifest.sections
      .filter((section) => section && section.id)
      .map((section) => sectionInEffect(section, asOf));
    /* Changes published but waiting for their effective date, for the instructor's notes. */
    outcome.waiting = definitions.flatMap((definition) => definition.waiting.map((item) => ({
      title: definition.title || definition.id, file: definition.baseFile, version: item.version || "", effectiveDate: item.effectiveDate
    })));
    outcome.sections = await Promise.all(definitions.map((definition) => loadSection(definition, baseUrl)));
    outcome.sections.forEach((section) => {
      if (section.error) outcome.errors.push(`${section.definition.title || section.definition.id} (${section.definition.file}): ${section.error}`);
    });

    /* The academic calendar and AI practices can have scheduled versions too. */
    const dataFile = (fileName, title) => {
      const effect = dataFileInEffect(outcome.manifest, fileName, asOf);
      effect.waiting.forEach((item) => outcome.waiting.push({ title, file: fileName, version: item.version || "", effectiveDate: item.effectiveDate }));
      return effect.file;
    };

    if (outcome.manifest.academicCalendarFile) {
      const academic = await loadAcademicCalendar(dataFile(outcome.manifest.academicCalendarFile, "Important dates (academic calendar)"), baseUrl);
      outcome.academicCalendar = academic.calendar;
      outcome.errors.push(...academic.problems);
    }
    if (outcome.manifest.gradingScaleFile) {
      const grades = await loadGradingScale(outcome.manifest.gradingScaleFile, baseUrl);
      outcome.gradingScale = grades.scale;
      outcome.errors.push(...grades.problems);
    }
    if (outcome.manifest.aiPracticesFile) {
      const ai = await loadAiPractices(dataFile(outcome.manifest.aiPracticesFile, "AI practices"), baseUrl);
      outcome.aiPractices = ai.practices;
      outcome.errors.push(...ai.problems);
    }
    if (outcome.manifest.mntcGoalAreasFile) {
      const mntc = await loadMntcGoalAreas(outcome.manifest.mntcGoalAreasFile, baseUrl);
      outcome.mntcGoals = mntc.goals;
      outcome.errors.push(...mntc.problems);
    }
    if (outcome.manifest.sampleWordingFile) {
      const wording = await loadSampleWording(outcome.manifest.sampleWordingFile, baseUrl);
      outcome.sampleWording = wording.samples;
      outcome.errors.push(...wording.problems);
    }
    if (outcome.manifest.catalogIndexFile) {
      const catalogs = await loadCatalogIndex(outcome.manifest.catalogIndexFile, baseUrl);
      outcome.catalogIndex = catalogs.index;
      outcome.errors.push(...catalogs.problems);
    }
    return outcome;
  }

  /*
   * Fill <span data-field="..."> tokens with instructor data.
   * `resolve(field, format)` returns a string; an empty string means no value.
   * With no value, data-default (if present) is used; otherwise the token is
   * marked as missing. Values are inserted with textContent, never as HTML.
   */
  function applyFieldTokens(root, resolve, describeMissing, makeMarker) {
    root.querySelectorAll("span[data-field]").forEach((span) => {
      const field = span.getAttribute("data-field");
      const value = resolve(field, span.getAttribute("data-format"));
      const fallback = span.getAttribute("data-default");
      if (value) {
        span.textContent = value;
        span.classList.remove("missing-value");
      } else if (fallback) {
        span.textContent = fallback;
        span.classList.remove("missing-value");
      } else if (makeMarker) {
        /* A marker the instructor can click to go to the field. */
        span.replaceChildren(makeMarker(field));
        span.classList.remove("missing-value");
      } else {
        span.textContent = `[${describeMissing(field)} needed]`;
        span.classList.add("missing-value");
      }
    });
  }

  window.SCTCC.contentLoader = Object.freeze({
    loadContent,
    loadJsonFile,
    contentDate,
    versionInEffect,
    sectionInEffect,
    historyInEffect,
    contentVersionInEffect,
    validateAcademicCalendar,
    sanitizeFragmentHtml,
    applyFieldTokens
  });
})();
