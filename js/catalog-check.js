/*
 * SCTCC Syllabus Builder — compare the course description and outcomes with the college catalog
 *
 * The catalog files (content/catalog-YYYY-YY.json) are built from the college's
 * catalog PDFs by scripts/build-catalog.py; content/catalog-index.json lists them.
 * The builder keeps two catalogs: the current one and the one before it, because a
 * course can stay on the earlier catalog for a semester.
 *
 * Nothing here changes the instructor's text. The catalog can contain errors too,
 * so differences are reported for review and the instructor decides.
 */
window.SCTCC = window.SCTCC || {};

(function () {
  "use strict";

  /* Loaded catalog files, by id, so each one is downloaded at most once. */
  const loaded = new Map();
  const loading = new Map();

  /*
   * The catalog year that applies to a term: Fall 2026, Spring 2027, and Summer 2027
   * all use the 2026–27 catalog.
   */
  function catalogIdForTerm(term, year) {
    const y = Number(String(year || "").trim());
    if (!term || !Number.isInteger(y) || y < 2000) return "";
    const start = term === "Fall" ? y : y - 1;
    return `${start}-${String((start + 1) % 100).padStart(2, "0")}`;
  }

  /* The catalogs the instructor can choose from, newest first. */
  function choices(index) {
    return index && Array.isArray(index.catalogs) ? index.catalogs.slice().sort((a, b) => b.id.localeCompare(a.id)) : [];
  }

  /*
   * Which catalog to check against.
   * Returns { entry, chosen, expectedId, expectedAvailable } or null when there are no catalogs.
   *   chosen            — true when the instructor picked this catalog
   *   expectedId        — the catalog year that matches the syllabus term ("" without a term)
   *   expectedAvailable — whether that catalog is loaded in the builder yet
   */
  function resolve(course, index) {
    const list = choices(index);
    if (!list.length) return null;
    const expectedId = catalogIdForTerm(course.term, course.year);
    const picked = list.find((entry) => entry.id === course.catalogId);
    const expected = list.find((entry) => entry.id === expectedId);
    let entry = picked || expected || list[0];
    /* A term older than every catalog uses the oldest one, not the newest. */
    if (!picked && !expected && expectedId && expectedId < list[list.length - 1].id) entry = list[list.length - 1];
    return { entry, chosen: Boolean(picked), expectedId, expectedAvailable: Boolean(expected) };
  }

  function courseCode(course) {
    const prefix = String(course.prefix || "").trim().toUpperCase();
    const number = String(course.number || "").trim().toUpperCase();
    return prefix && number ? `${prefix} ${number}` : "";
  }

  /* Wording is compared ignoring capitals, spacing, punctuation, and quote styles. */
  function normalize(text) {
    return String(text || "")
      .normalize("NFKD")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "");
  }

  function cleanList(items) {
    return (Array.isArray(items) ? items : []).map((item) => String(item || "").trim()).filter(Boolean);
  }

  /*
   * Compare the syllabus with one catalog entry.
   * Returns null when there is nothing to compare; otherwise
   *   { description: "match" | "differs" | "empty" | "none",
   *     outcomes: { status, missing[], extra[] },
   *     credits: { status, catalog, syllabus } }
   * "empty" = the instructor has not entered it; "none" = the catalog lists none.
   */
  function compare(course, catalogCourse) {
    if (!catalogCourse) return null;

    const syllabusDescription = String(course.description || "").trim();
    let description = "match";
    if (!catalogCourse.description) description = "none";
    else if (!syllabusDescription) description = "empty";
    else if (normalize(syllabusDescription) !== normalize(catalogCourse.description)) description = "differs";

    const mine = cleanList(course.outcomes);
    const theirs = cleanList(catalogCourse.outcomes);
    const mineKeys = new Set(mine.map(normalize));
    const theirKeys = new Set(theirs.map(normalize));
    const missing = theirs.filter((item) => !mineKeys.has(normalize(item)));
    const extra = mine.filter((item) => !theirKeys.has(normalize(item)));
    let outcomeStatus = "match";
    if (!theirs.length) outcomeStatus = "none";
    else if (!mine.length) outcomeStatus = "empty";
    else if (missing.length || extra.length) outcomeStatus = "differs";

    const catalogCredits = catalogCourse.credits || null;
    const syllabusCredits = course.credits || {};
    let creditStatus = "none";
    if (catalogCredits && catalogCredits.total !== null && catalogCredits.total !== undefined) {
      const pairs = [
        [catalogCredits.total, syllabusCredits.total],
        [catalogCredits.lecture, syllabusCredits.lecture],
        [catalogCredits.laboratory, syllabusCredits.laboratory],
        [catalogCredits.other, syllabusCredits.soe]
      ].filter(([theirsValue]) => theirsValue !== null && theirsValue !== undefined);
      const entered = Number(syllabusCredits.total) > 0;
      creditStatus = !entered ? "empty" : (pairs.every(([a, b]) => Number(a) === Number(b || 0)) ? "match" : "differs");
    }

    return {
      description,
      outcomes: { status: outcomeStatus, missing, extra },
      credits: { status: creditStatus, catalog: catalogCredits, syllabus: syllabusCredits }
    };
  }

  /* "3 credits: Lecture 2, Laboratory 1, SOE 0" */
  function describeCredits(credits, otherLabel) {
    if (!credits) return "";
    const part = (label, value) => (value === null || value === undefined ? null : `${label} ${value}`);
    const parts = [part("Lecture", credits.lecture), part("Laboratory", credits.laboratory), part(otherLabel || "SOE", credits.other ?? credits.soe)]
      .filter(Boolean);
    const total = credits.total === null || credits.total === undefined ? "Variable credits" : `${credits.total} credit${Number(credits.total) === 1 ? "" : "s"}`;
    return parts.length ? `${total}: ${parts.join(", ")}` : total;
  }

  /*
   * Load a catalog file (once). `loadFile(fileName)` is the content loader's fetch.
   * Resolves to the catalog, or to { error } when it could not be loaded.
   */
  function load(entry, loadFile) {
    if (!entry) return Promise.resolve(null);
    if (loaded.has(entry.id)) return Promise.resolve(loaded.get(entry.id));
    if (loading.has(entry.id)) return loading.get(entry.id);
    const promise = loadFile(entry.file).then((catalog) => {
      const usable = catalog && catalog.courses && typeof catalog.courses === "object"
        ? catalog
        : { error: `${entry.file} has no course list.` };
      loaded.set(entry.id, usable);
      loading.delete(entry.id);
      return usable;
    }, (error) => {
      loading.delete(entry.id);
      return { error: error && error.message ? error.message : `${entry.file} could not be loaded.` };
    });
    loading.set(entry.id, promise);
    return promise;
  }

  /* An already-loaded catalog, or null. */
  function cached(entry) {
    return entry && loaded.has(entry.id) ? loaded.get(entry.id) : null;
  }

  /*
   * Everything the editor and the checks need, using only catalogs already loaded.
   * Returns { state, ... } where state is one of:
   *   "unavailable" (no catalogs), "no-course" (no prefix/number), "loading",
   *   "load-error", "not-found", "ready"
   */
  function status(course, index) {
    const target = resolve(course, index);
    if (!target) return { state: "unavailable" };
    const code = courseCode(course);
    const base = Object.assign({ code }, target);
    if (!code) return Object.assign(base, { state: "no-course" });
    const catalog = cached(target.entry);
    if (!catalog) return Object.assign(base, { state: "loading" });
    if (catalog.error) return Object.assign(base, { state: "load-error", error: catalog.error });
    const entry = catalog.courses[code];
    if (!entry) return Object.assign(base, { state: "not-found" });
    return Object.assign(base, { state: "ready", catalogCourse: entry, result: compare(course, entry) });
  }

  /*
   * The goal areas in the instructor's MnTC field ("6 and 8", "5, 7A and 8"), each
   * with its name from content/mntc-goal-areas.json when there is one:
   * [{ id: "6", name: "Humanities and the Fine Arts" }, { id: "8", name: "Global Perspective" }].
   * Returns [] when the field has no goal number (for example "VI"), so the
   * caller can show the instructor's text as typed.
   */
  function mntcGoals(text, names) {
    const ids = [...new Set([...String(text || "").matchAll(/\b(10|[1-9])([AB])?\b/gi)].map((m) => m[1] + (m[2] || "").toUpperCase()))];
    return ids.map((id) => ({ id, name: (names && names[id]) || "" }));
  }

  /* "Goal 6 (Humanities and the Fine Arts) and Goal 8 (Global Perspective)" */
  function describeMntcGoals(text, names) {
    const goals = mntcGoals(text, names);
    if (!goals.length) return String(text || "").trim() ? `Goal ${String(text).trim()}` : "";
    const parts = goals.map((goal) => `Goal ${goal.id}${goal.name ? ` (${goal.name})` : ""}`);
    return parts.length < 2 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
  }

  window.SCTCC.catalog = Object.freeze({
    mntcGoals,
    describeMntcGoals,
    catalogIdForTerm,
    choices,
    resolve,
    courseCode,
    normalize,
    compare,
    describeCredits,
    load,
    status
  });
})();
