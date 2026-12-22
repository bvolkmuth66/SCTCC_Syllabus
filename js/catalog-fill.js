/*
 * SCTCC Syllabus Builder — fill course information from the college catalog
 *
 * "Fill from the catalog" looks up the course (prefix and number) in the catalog
 * chosen under "Check against" and offers its title, credits, description,
 * outcomes, prerequisites, corequisites, and MnTC goal area in a review list.
 * Nothing changes until the instructor chooses "Fill selected", and every field
 * stays editable afterward: the catalog can contain errors.
 *
 * Two ways in:
 *   open("manual") — the button in the editor. Empty fields start ticked;
 *                    fields that already have text start unticked.
 *   offerAfterImport() — after importing an old syllabus. Opens only when the
 *                    catalog differs from the imported text; differences start ticked,
 *                    because imported text is usually last year's.
 *
 * The window has its own "Catalog" choice (the catalog for the syllabus term, or
 * a named catalog). It is the same setting as "Check against" under Description and
 * outcomes, and it is saved when the instructor chooses Fill selected.
 */
window.SCTCC = window.SCTCC || {};

(function () {
  "use strict";

  const { el, announce } = SCTCC.dom;
  let app = null;
  let pending = null; /* { items, status } while the dialog is open */

  function dialog() {
    return document.getElementById("catalog-dialog");
  }

  /*
   * The MnTC goal areas a catalog description names, as the builder's goal field
   * expects them: "6", "6 and 8", "5, 7A and 8".
   * The catalog words this many ways ("MN Transfer Curriculum Goal Areas 6 and 8",
   * "MN Transfer Goals 5 and 9", "MnTC Goal Area 10", "Goal Area 7B", "Goal Ara 3"),
   * so this reads every sentence that mentions the transfer curriculum and collects
   * the goal numbers after the word "Goal". It skips sentences that say a course
   * does not meet a goal, and "To fulfill the Goal Area One requirement..." notes
   * about other courses. A number in the course text that follows the goal list
   * ("Goal Area 3 - This course ... 2 labs") is not read.
   */
  function mnTransferGoal(description) {
    const goals = [];
    for (const sentence of String(description || "").split(/(?<=\.)\s+/)) {
      if (!/transfer curriculum|\bmn\s*tc\b|\bmn transfer\b|\bminnesota transfer\b/i.test(sentence)) continue;
      if (/\bdoes not\b|^\s*to fulfill\b/i.test(sentence)) continue;
      const start = sentence.search(/\bgoals?\b/i);
      if (start < 0) continue;
      const goalList = sentence.slice(start).split(/\s[-–?]\s*(?=(?:This|The|Intro)\b)/)[0];
      for (const match of goalList.matchAll(/\b(10|[1-9])([AB])?\b/gi)) goals.push(match[1] + (match[2] || "").toUpperCase());
    }
    const unique = [...new Set(goals)];
    if (unique.length < 2) return unique.join("");
    return `${unique.slice(0, -1).join(", ")} and ${unique[unique.length - 1]}`;
  }

  function same(a, b) {
    return SCTCC.catalog.normalize(a) === SCTCC.catalog.normalize(b);
  }

  function lines(items) {
    return (Array.isArray(items) ? items : []).map((item) => String(item || "").trim()).filter(Boolean);
  }

  function creditsText(credits) {
    if (!credits || !(Number(credits.total) > 0)) return "";
    return SCTCC.catalog.describeCredits({ total: credits.total, lecture: credits.lecture, laboratory: credits.laboratory, other: credits.soe }, "SOE");
  }

  /*
   * The items the catalog can fill, each with the catalog value, the current value,
   * and how to apply it. status: "empty" (nothing entered), "differs", or "match".
   */
  function buildItems(course, optional, entry, notes) {
    const items = [];
    const add = (item) => {
      const current = item.current;
      const hasCurrent = Array.isArray(current) ? current.length > 0 : String(current || "").trim() !== "";
      item.status = !hasCurrent ? "empty" : (item.matches() ? "match" : "differs");
      items.push(item);
    };

    add({
      id: "title", label: "Course title", catalog: entry.title, current: course.title || "",
      matches: () => same(course.title, entry.title),
      apply: (data) => { data.course.title = entry.title; }
    });
    if (!entry.credits || entry.credits.total === null || entry.credits.total === undefined) {
      notes.push("Credits: the catalog does not give a credit total for this course (it prints “( C: … )” with no number), so credits are not filled in. Variable-credit courses such as internships are printed this way. Enter the credits from the official SCTCC Course Outline.");
    } else {
      add({
        id: "credits", label: "Credits", catalog: SCTCC.catalog.describeCredits(entry.credits, "SOE"), current: creditsText(course.credits),
        matches: () => SCTCC.catalog.compare(course, entry).credits.status === "match",
        apply: (data) => {
          data.course.credits.total = entry.credits.total;
          if (entry.credits.lecture !== null) data.course.credits.lecture = entry.credits.lecture;
          if (entry.credits.laboratory !== null) data.course.credits.laboratory = entry.credits.laboratory;
          if (entry.credits.other !== null) data.course.credits.soe = entry.credits.other;
        }
      });
    }
    if (!entry.description) {
      notes.push("Course description: the catalog has none for this course. Use the official SCTCC Course Outline.");
    } else {
      add({
        id: "description", label: "Course description", catalog: entry.description, current: course.description || "",
        matches: () => same(course.description, entry.description),
        apply: (data) => { data.course.description = entry.description; }
      });
    }
    if (!entry.outcomes.length) {
      notes.push("Student learning outcomes: the catalog lists none for this course, so they are not filled in. Use the official SCTCC Course Outline.");
    } else {
      add({
        id: "outcomes", label: `Student learning outcomes (${entry.outcomes.length})`, catalog: entry.outcomes, current: lines(course.outcomes),
        matches: () => SCTCC.catalog.compare(course, entry).outcomes.status === "match",
        apply: (data) => { data.course.outcomes = entry.outcomes.slice(); }
      });
    }
    const prereq = entry.prerequisites || "None";
    const currentPrereq = [String((course.prerequisites && course.prerequisites.intro) || "").trim(), ...lines(course.prerequisites && course.prerequisites.items)].filter(Boolean);
    add({
      id: "prerequisites", label: "Prerequisites", catalog: prereq, current: currentPrereq,
      note: entry.prerequisites ? "Filled in as the catalog writes them. You may want to reword them, for example to make “and” or “or” clear." : "The catalog lists no prerequisites for this course.",
      matches: () => same(currentPrereq.join(" "), prereq),
      apply: (data) => { data.course.prerequisites = { intro: "", items: [prereq] }; }
    });
    if (entry.corequisites) {
      add({
        id: "corequisites", label: "Corequisites", catalog: entry.corequisites, current: course.corequisites || "",
        matches: () => same(course.corequisites, entry.corequisites),
        apply: (data) => { data.course.corequisites = entry.corequisites; }
      });
    }
    const goal = mnTransferGoal(entry.description);
    if (goal) {
      add({
        id: "mntc", label: "MnTC goal area", catalog: SCTCC.catalog.describeMntcGoals(goal, app.mntcGoalNames()),
        current: optional.mnTransferGoal && course.mnTransferGoal ? SCTCC.catalog.describeMntcGoals(course.mnTransferGoal, app.mntcGoalNames()) : "",
        matches: () => same(course.mnTransferGoal, goal) && optional.mnTransferGoal,
        apply: (data) => { data.course.mnTransferGoal = goal; data.optionalSections.mnTransferGoal = true; }
      });
    }
    return items;
  }

  function valueView(value) {
    if (Array.isArray(value)) {
      return value.length ? el("ul", null, value.map((item) => el("li", null, item))) : el("p", null, el("em", null, "Nothing entered"));
    }
    return el("p", null, value ? value : el("em", null, "Nothing entered"));
  }

  /* The "Catalog" choice at the top of the window: the term's catalog, then each catalog by name. */
  function catalogChooser(course, catalogId) {
    const index = app.catalogIndex();
    const list = SCTCC.catalog.choices(index);
    const target = SCTCC.catalog.resolve(Object.assign({}, course, { catalogId: "" }), index);
    const autoText = target && course.term && String(course.year || "").trim()
      ? `The catalog for ${course.term} ${course.year} (${target.entry.label})`
      : `The catalog for this syllabus’s term${target ? ` (${target.entry.label})` : ""}`;
    const select = el("select", { id: "catalog-fill-choice", "aria-describedby": "catalog-fill-choice-hint" },
      [["", autoText], ...list.map((entry) => [entry.id, `${entry.label}${entry.firstTerm ? ` (from ${entry.firstTerm})` : ""}`])]
        .map(([value, text]) => el("option", { value }, text)));
    select.value = catalogId || "";
    return el("div", { class: "field catalog-fill-choice" },
      el("label", { for: "catalog-fill-choice" }, "Catalog"),
      select,
      el("p", { id: "catalog-fill-choice-hint", class: "field-hint" },
        "Choose the earlier catalog only if your course still follows it this semester. This is the same setting as Check against under Description and outcomes."));
  }

  /*
   * found: { status, items, notes } for a course in the chosen catalog, or
   *        { status, missing: true, elsewhere } when it is only in another catalog.
   */
  function render(found, mode) {
    const box = dialog();
    const course = app.getData().course;
    const status = found.status;
    const items = found.items || [];
    const offered = items.filter((item) => item.status !== "match");
    const matching = items.filter((item) => item.status === "match");
    const checkedByDefault = (item) => item.status === "empty" || (mode === "import" && item.status === "differs");
    let intro;
    if (found.missing) {
      intro = `${status.code} is not in the ${status.entry.label}. It is in the ${found.elsewhere.map((entry) => entry.label).join(" and ")}: choose that catalog above if your course still follows it.`;
    } else if (!offered.length) {
      intro = `Everything the ${status.entry.label} lists for ${status.code} ${status.catalogCourse.title} already matches your syllabus.`;
    } else if (mode === "import") {
      intro = `Your imported syllabus differs from the ${status.entry.label} for ${status.code} ${status.catalogCourse.title}. Differences are ticked, because imported text is often from an earlier year. Untick anything you want to keep.`;
    } else {
      intro = `From the ${status.entry.label} for ${status.code} ${status.catalogCourse.title}. Empty fields are ticked; fields you have already filled in start unticked.`;
    }

    box.textContent = "";
    box.append(
      el("h2", { id: "catalog-dialog-title", tabindex: "-1" }, mode === "import" ? "Update from the catalog?" : "Fill from the catalog"),
      catalogChooser(course, pending.catalogId),
      el("p", { id: "catalog-fill-intro", "aria-live": "polite" }, intro),
      el("p", { class: "editor-note" }, "Everything stays editable afterward. The catalog can contain errors, so keep your own text where it is correct."),
      el("div", { class: "import-body" },
        offered.map((item) => {
          const id = `catalog-fill-${item.id}`;
          return el("div", { class: "import-item catalog-fill-item" },
            el("div", { class: "field-toggle" },
              el("input", { type: "checkbox", id, "data-fill": item.id, checked: checkedByDefault(item), "aria-describedby": `${id}-detail` }),
              el("label", { for: id }, `${item.label}${item.status === "differs" ? " (differs)" : " (empty now)"}`)),
            el("div", { id: `${id}-detail`, class: "catalog-fill-values" },
              item.note ? el("p", { class: "field-hint" }, item.note) : null,
              el("div", { class: "catalog-fill-value" }, el("p", { class: "catalog-fill-label" }, "Catalog:"), valueView(item.catalog)),
              item.status === "differs"
                ? el("div", { class: "catalog-fill-value" }, el("p", { class: "catalog-fill-label" }, "Yours now:"), valueView(item.current))
                : null));
        }),
        (found.notes || []).length
          ? el("div", { class: "catalog-fill-notes" },
            el("p", { class: "catalog-fill-label" }, "Not in the catalog for this course:"),
            el("ul", null, found.notes.map((text) => el("li", null, text))))
          : null,
        matching.length
          ? el("p", { class: "editor-note" }, `Already matching the catalog: ${matching.map((item) => item.label.replace(/ \(\d+\)$/, "")).join(", ")}.`)
          : null),
      el("div", { class: "button-row dialog-actions" },
        offered.length
          ? el("button", { type: "button", class: "btn btn-primary", "data-fill-action": "apply" }, mode === "import" ? "Update selected" : "Fill selected")
          : null,
        el("button", { type: "button", class: "btn", "data-fill-action": "cancel" },
          offered.length ? (mode === "import" ? "Keep my imported text" : "Cancel") : "Close")));
  }

  /*
   * Find the catalog entry for the current course in the chosen catalog
   * (catalogId "" = the catalog for the syllabus term), loading catalogs if needed.
   */
  async function lookUp(catalogId) {
    const data = app.getData();
    const course = Object.assign({}, data.course, { catalogId });
    const index = app.catalogIndex();
    const target = SCTCC.catalog.resolve(course, index);
    if (!target) return { problem: "The college catalog is not available in the builder right now." };
    if (!SCTCC.catalog.courseCode(course)) return { problem: "Enter the course prefix and number first, for example ITEC and 1230." };
    await SCTCC.catalog.load(target.entry, app.loadCatalogFile);
    const status = SCTCC.catalog.status(course, index);
    if (status.state === "load-error") return { problem: `The ${status.entry.label} could not be loaded. Try again in a moment.` };
    if (status.state === "not-found") {
      /* Look in the other catalogs, so a course dropped from or added to a catalog can still be filled. */
      const elsewhere = [];
      for (const entry of SCTCC.catalog.choices(index).filter((other) => other.id !== status.entry.id)) {
        const other = await SCTCC.catalog.load(entry, app.loadCatalogFile);
        if (other && other.courses && other.courses[status.code]) elsewhere.push(entry);
      }
      if (elsewhere.length) return { status, missing: true, elsewhere };
      return { problem: `${status.code} is not in the ${status.entry.label}. Check the prefix and number, or use the official SCTCC Course Outline. A new course may not be in the catalog yet.` };
    }
    if (status.state !== "ready") return { problem: "The catalog could not be checked right now." };
    const notes = [];
    return { status, notes, items: buildItems(data.course, data.optionalSections, status.catalogCourse, notes) };
  }

  function show(found, mode) {
    render(found, mode);
    pending.items = found.items || [];
    pending.status = found.status;
  }

  async function open(mode) {
    const catalogId = app.getData().course.catalogId || "";
    const found = await lookUp(catalogId);
    if (found.problem) {
      if (mode === "import") return; /* the import's own next steps are enough */
      SCTCC.editor.showMessages("info", "Fill from the catalog", [found.problem]);
      announce(found.problem);
      return;
    }
    const offered = (found.items || []).filter((item) => item.status !== "match");
    if (mode === "import" && !offered.some((item) => item.status === "differs")) {
      /* Nothing to update, only empty fields: the import steps already mention Fill from the catalog. */
      return;
    }
    pending = { mode, catalogId };
    show(found, mode);
    dialog().showModal();
    dialog().querySelector("#catalog-dialog-title").focus();
    if (found.missing) announce(`${found.status.code} is not in the ${found.status.entry.label}. Choose another catalog.`);
    else if (!offered.length) announce(`Everything already matches the ${found.status.entry.label}.`);
    else announce(mode === "import" ? "Update from the catalog? Review the items, then choose Update selected." : "Review the catalog items, then choose Fill selected.");
  }

  /* The instructor picked another catalog in the window: look the course up again. */
  async function changeCatalog(catalogId) {
    if (!pending) return;
    pending.catalogId = catalogId;
    const found = await lookUp(catalogId);
    if (!pending || pending.catalogId !== catalogId) return; /* changed again while loading */
    if (found.problem) {
      const intro = dialog().querySelector("#catalog-fill-intro");
      if (intro) intro.textContent = found.problem;
      dialog().querySelectorAll(".import-body, [data-fill-action=apply]").forEach((node) => node.remove());
      pending.items = [];
      announce(found.problem);
      return;
    }
    show(found, pending.mode);
    const select = dialog().querySelector("#catalog-fill-choice");
    if (select) select.focus();
    const offered = (found.items || []).filter((item) => item.status !== "match").length;
    announce(found.missing
      ? `${found.status.code} is not in this catalog either.`
      : `Showing the ${found.status.entry.label}: ${offered} item${offered === 1 ? "" : "s"} to review.`);
  }

  function apply() {
    if (!pending || !pending.status) return;
    const data = app.getData();
    const chosen = pending.items.filter((item) => {
      const box = dialog().querySelector(`[data-fill="${item.id}"]`);
      return box && box.checked;
    });
    const catalogChanged = (data.course.catalogId || "") !== pending.catalogId;
    data.course.catalogId = pending.catalogId;
    chosen.forEach((item) => item.apply(data));
    const label = pending.status.entry.label;
    dialog().close();
    pending = null;
    if (!chosen.length && !catalogChanged) {
      announce("Nothing was changed.");
      return;
    }
    SCTCC.editor.populate();
    app.dataChanged();
    const names = chosen.map((item) => item.label.replace(/ \(\d+\)$/, "").toLowerCase());
    const message = chosen.length
      ? `Filled ${names.join(", ")} from the ${label}. You can edit any of it.`
      : `Nothing was filled in. Check against is now the ${label}.`;
    SCTCC.editor.showMessages("info", "Filled from the catalog", [message]);
    announce(message);
  }

  function init(appInterface) {
    app = appInterface;
    const box = dialog();
    if (!box) return;
    box.addEventListener("click", (event) => {
      const action = event.target.closest("[data-fill-action]");
      if (!action) return;
      if (action.getAttribute("data-fill-action") === "apply") apply();
      else {
        box.close();
        pending = null;
        announce("Nothing was changed.");
      }
    });
    box.addEventListener("change", (event) => {
      if (event.target.id === "catalog-fill-choice") changeCatalog(event.target.value);
    });
    box.addEventListener("cancel", () => { pending = null; });
  }

  window.SCTCC.catalogFill = Object.freeze({
    init,
    open: () => open("manual"),
    offerAfterImport: () => open("import"),
    mnTransferGoal
  });
})();
