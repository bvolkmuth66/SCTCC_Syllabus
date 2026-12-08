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

  /* "Meets MN Transfer Curriculum Goal Area 6 and Goal Area 8." → "6 and 8" */
  function mnTransferGoal(description) {
    if (!/transfer curriculum/i.test(description || "")) return "";
    const goals = [...String(description).matchAll(/Goal Areas?\s*(\d{1,2})/gi)].map((match) => match[1]);
    const unique = [...new Set(goals)];
    return unique.length ? unique.join(" and ") : "";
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
  function buildItems(course, optional, entry) {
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
    if (entry.credits && entry.credits.total !== null && entry.credits.total !== undefined) {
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
    if (entry.description) {
      add({
        id: "description", label: "Course description", catalog: entry.description, current: course.description || "",
        matches: () => same(course.description, entry.description),
        apply: (data) => { data.course.description = entry.description; }
      });
    }
    if (entry.outcomes.length) {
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
        id: "mntc", label: "MnTC goal area", catalog: `Goal ${goal}`, current: optional.mnTransferGoal && course.mnTransferGoal ? `Goal ${course.mnTransferGoal}` : "",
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

  function render(items, status, mode) {
    const box = dialog();
    const offered = items.filter((item) => item.status !== "match");
    const matching = items.filter((item) => item.status === "match");
    const checkedByDefault = (item) => item.status === "empty" || (mode === "import" && item.status === "differs");
    const intro = mode === "import"
      ? `Your imported syllabus differs from the ${status.entry.label} for ${status.code} ${status.catalogCourse.title}. Differences are ticked, because imported text is often from an earlier year. Untick anything you want to keep.`
      : `From the ${status.entry.label} for ${status.code} ${status.catalogCourse.title}. Empty fields are ticked; fields you have already filled in start unticked.`;

    box.textContent = "";
    box.append(
      el("h2", { id: "catalog-dialog-title", tabindex: "-1" }, mode === "import" ? "Update from the catalog?" : "Fill from the catalog"),
      el("p", null, intro),
      el("p", { class: "editor-note" }, "Everything stays editable afterward. The catalog can contain errors, so keep your own text where it is correct. To use a different catalog, change Check against under Description and outcomes."),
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
        matching.length
          ? el("p", { class: "editor-note" }, `Already matching the catalog: ${matching.map((item) => item.label.replace(/ \(\d+\)$/, "")).join(", ")}.`)
          : null),
      el("div", { class: "button-row dialog-actions" },
        el("button", { type: "button", class: "btn btn-primary", "data-fill-action": "apply" }, mode === "import" ? "Update selected" : "Fill selected"),
        el("button", { type: "button", class: "btn", "data-fill-action": "cancel" }, mode === "import" ? "Keep my imported text" : "Cancel")));
  }

  /* Find the catalog entry for the current course, loading the catalog if needed. */
  async function lookUp() {
    const data = app.getData();
    const index = app.catalogIndex();
    const target = SCTCC.catalog.resolve(data.course, index);
    if (!target) return { problem: "The college catalog is not available in the builder right now." };
    if (!SCTCC.catalog.courseCode(data.course)) return { problem: "Enter the course prefix and number first, for example ITEC and 1230." };
    await SCTCC.catalog.load(target.entry, app.loadCatalogFile);
    const status = SCTCC.catalog.status(data.course, index);
    if (status.state === "load-error") return { problem: `The ${status.entry.label} could not be loaded. Try again in a moment.` };
    if (status.state === "not-found") return { problem: `${status.code} is not in the ${status.entry.label}. Check the prefix and number, or use the official SCTCC Course Outline. A new course may not be in the catalog yet.` };
    if (status.state !== "ready") return { problem: "The catalog could not be checked right now." };
    return { status, items: buildItems(data.course, data.optionalSections, status.catalogCourse) };
  }

  async function open(mode) {
    const found = await lookUp();
    if (found.problem) {
      if (mode === "import") return; /* the import's own next steps are enough */
      SCTCC.editor.showMessages("info", "Fill from the catalog", [found.problem]);
      announce(found.problem);
      return;
    }
    const offered = found.items.filter((item) => item.status !== "match");
    if (!offered.length) {
      if (mode !== "import") {
        const message = `Everything already matches the ${found.status.entry.label}.`;
        SCTCC.editor.showMessages("info", "Fill from the catalog", [message]);
        announce(message);
      }
      return;
    }
    if (mode === "import" && !offered.some((item) => item.status === "differs")) {
      /* Nothing to update, only empty fields: the import steps already mention Fill from the catalog. */
      return;
    }
    pending = { items: found.items, status: found.status, mode };
    render(found.items, found.status, mode);
    dialog().showModal();
    dialog().querySelector("#catalog-dialog-title").focus();
    announce(mode === "import" ? "Update from the catalog? Review the items, then choose Update selected." : "Review the catalog items, then choose Fill selected.");
  }

  function apply() {
    if (!pending) return;
    const data = app.getData();
    const chosen = pending.items.filter((item) => {
      const box = dialog().querySelector(`[data-fill="${item.id}"]`);
      return box && box.checked;
    });
    chosen.forEach((item) => item.apply(data));
    const label = pending.status.entry.label;
    dialog().close();
    pending = null;
    if (!chosen.length) {
      announce("Nothing was changed.");
      return;
    }
    SCTCC.editor.populate();
    app.dataChanged();
    const names = chosen.map((item) => item.label.replace(/ \(\d+\)$/, "").toLowerCase());
    const message = `Filled ${names.join(", ")} from the ${label}. You can edit any of it.`;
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
    box.addEventListener("cancel", () => { pending = null; });
  }

  window.SCTCC.catalogFill = Object.freeze({
    init,
    open: () => open("manual"),
    offerAfterImport: () => open("import"),
    mnTransferGoal
  });
})();
