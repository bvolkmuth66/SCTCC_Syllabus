/*
 * SCTCC Syllabus Builder — instructor editor panel
 *
 * Builds labelled form controls, each tied to a path in the syllabus data
 * (data-path="course.title"). Typing updates the data object; the app then
 * re-renders the preview and autosaves. Controls are filled from the data only
 * when a syllabus is opened, imported, or reset, so typing is never interrupted.
 */
window.SCTCC = window.SCTCC || {};

(function () {
  "use strict";

  const SCTCC = window.SCTCC;
  const { el, announce } = SCTCC.dom;
  const util = SCTCC.util;

  const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
  const TERMS = [["", "Choose a term"], ["Fall", "Fall"], ["Spring", "Spring"], ["Summer", "Summer"]];
  const MODALITIES = [
    ["", "Choose a modality"],
    ["residential", "Residential (face-to-face)"],
    ["hybrid", "Blended/Hybrid"],
    ["online", "Exclusively online"]
  ];
  const ONLINE_FORMATS = [
    ["", "Choose one"],
    ["asynchronous", "Asynchronous (no scheduled class meetings)"],
    ["synchronous", "Synchronous (live online class meetings)"]
  ];
  const RELEASE_DAYS = [["", "Choose a day"], ...["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"].map((day) => [day, day])];
  const MINUTES = ["00", "05", "10", "15", "20", "25", "30", "35", "40", "45", "50", "55"];

  let app = null;
  let root = null;
  let importInput = null;

  /* ---------- Control builders ---------- */

  function fieldId(path) {
    return `f-${path.replace(/[^A-Za-z0-9]+/g, "-")}`;
  }

  function hintFor(id, hint) {
    return hint ? el("p", { id: `${id}-hint`, class: "field-hint" }, hint) : null;
  }

  /*
   * kind: "text" | "email" | "tel" | "url" | "date" | "time" | "number" | "textarea" | "lines" | "select"
   * "lines" edits a list: one item per line.
   * sample: true leaves room for the field's sample wording and its button (refreshSampleWording).
   */
  function field(kind, path, label, options) {
    const opts = options || {};
    const id = fieldId(path);
    const describedBy = opts.hint ? `${id}-hint` : null;
    let control;

    if (kind === "textarea" || kind === "lines") {
      control = el("textarea", {
        id,
        rows: opts.rows || (kind === "lines" ? 4 : 3),
        "data-path": path,
        "data-kind": kind === "lines" ? "lines" : "text",
        "aria-describedby": describedBy,
        spellcheck: "true"
      });
    } else if (kind === "select") {
      control = el("select", { id, "data-path": path, "data-kind": "text", "aria-describedby": describedBy },
        opts.choices.map(([value, text]) => el("option", { value }, text)));
    } else {
      control = el("input", {
        id,
        type: kind,
        "data-path": path,
        "data-kind": kind === "number" ? "number" : "text",
        "aria-describedby": describedBy,
        autocomplete: opts.autocomplete || "off",
        inputmode: opts.inputmode || null,
        min: kind === "number" ? "0" : null,
        step: kind === "number" ? (opts.step || "any") : null,
        spellcheck: kind === "text" ? "true" : null
      });
    }

    return el("div", { class: `field field-${kind}${opts.narrow ? " field-narrow" : ""}${opts.className ? ` ${opts.className}` : ""}` },
      el("label", { for: id }, label, opts.optionalLabel ? el("span", { class: "field-optional" }, " (optional)") : null),
      hintFor(id, opts.hint),
      opts.sample ? el("div", { class: "sample-wording", "data-sample-for": path, "data-sample-label": label }) : null,
      control);
  }

  /* A checkbox that turns an optional syllabus section on or off. */
  function toggle(key, label, hint) {
    const path = `optionalSections.${key}`;
    const id = fieldId(path);
    return el("div", { class: "field field-toggle" },
      el("input", {
        type: "checkbox",
        id,
        "data-path": path,
        "data-kind": "boolean",
        "aria-describedby": hint ? `${id}-hint` : null
      }),
      el("label", { for: id }, label),
      hintFor(id, hint));
  }

  /* A checkbox bound to any true/false field. */
  function checkbox(path, label, hint) {
    const id = fieldId(path);
    return el("div", { class: "field field-toggle" },
      el("input", { type: "checkbox", id, "data-path": path, "data-kind": "boolean", "aria-describedby": hint ? `${id}-hint` : null }),
      el("label", { for: id }, label),
      hintFor(id, hint));
  }

  function checkboxGroup(path, legend, values, hint) {
    const groupId = fieldId(path);
    return el("fieldset", { class: "field-group", "aria-describedby": hint ? `${groupId}-hint` : null },
      el("legend", null, legend),
      hintFor(groupId, hint),
      el("div", { class: "checkbox-grid" }, values.map((value) => {
        const id = `${groupId}-${value.toLowerCase()}`;
        return el("div", { class: "checkbox-row" },
          el("input", { type: "checkbox", id, value, "data-group": path, "data-kind": "checkbox-group" }),
          el("label", { for: id }, value));
      })));
  }

  /*
   * A simple time chooser: hour, minutes, and a.m./p.m. lists, stored as "HH:MM" (24-hour)
   * at `path`. Easier to use than the browser's time box, which differs from browser to browser.
   */
  function timePicker(path, legend, hint, afterPath) {
    const id = fieldId(path);
    const part = (name, label, choices) => {
      const partId = name === "hour" ? id : `${id}-${name}`;
      return el("div", { class: "time-part" },
        el("label", { for: partId }, label),
        el("select", { id: partId, "data-kind": "time-part", "data-time-path": path, "data-part": name },
          choices.map(([value, text]) => el("option", { value }, text))));
    };
    const hours = [["", "--"]];
    for (let hour = 1; hour <= 12; hour += 1) hours.push([String(hour), String(hour)]);
    return el("fieldset", { class: "field-group time-picker", "data-time-picker": path, "data-after": afterPath || null, "aria-describedby": hint ? `${id}-hint` : null },
      el("legend", null, legend),
      hintFor(id, hint),
      el("div", { class: "time-parts" },
        part("hour", "Hour", hours),
        part("minute", "Minutes", [["", "--"], ...MINUTES.map((minute) => [minute, minute])]),
        part("period", "a.m./p.m.", [["", "--"], ["am", "a.m."], ["pm", "p.m."]])));
  }

  /* Show a stored "HH:MM" value in a time picker. */
  function showTime(picker, value) {
    const hour = picker.querySelector("[data-part='hour']");
    const minute = picker.querySelector("[data-part='minute']");
    const period = picker.querySelector("[data-part='period']");
    const match = /^(\d{1,2}):(\d{2})/.exec(String(value || ""));
    if (!match) {
      hour.value = "";
      minute.value = "";
      period.value = "";
      return;
    }
    const hours24 = Number(match[1]);
    /* A time that is not on a 5-minute mark (from an older file) gets its own choice. */
    if (!Array.from(minute.options).some((option) => option.value === match[2])) {
      minute.appendChild(el("option", { value: match[2] }, match[2]));
    }
    hour.value = String(hours24 % 12 || 12);
    minute.value = match[2];
    period.value = hours24 >= 12 ? "pm" : "am";
  }

  /*
   * Read a time picker. Choosing an hour fills in :00 and a likely a.m./p.m. (7–11 a.m.,
   * 12–6 p.m.; an end time is put after its start time) so one choice is often enough;
   * both can still be changed. Returns "HH:MM", or "" while the hour is blank.
   */
  function readTime(picker) {
    const hour = picker.querySelector("[data-part='hour']");
    const minute = picker.querySelector("[data-part='minute']");
    const period = picker.querySelector("[data-part='period']");
    if (!hour.value) return "";
    const hours12 = Number(hour.value);
    if (!minute.value) minute.value = "00";
    if (!period.value) {
      period.value = hours12 >= 7 && hours12 <= 11 ? "am" : "pm";
      const after = picker.getAttribute("data-after");
      const start = after ? String(util.getPath(app.getData(), after) || "") : "";
      /* The same hour stays a.m., because the minutes are often chosen next (9:00 to 9:50). */
      if (start && period.value === "am" && hours12 < Number(start.slice(0, 2))) period.value = "pm";
    }
    const hours24 = (hours12 % 12) + (period.value === "pm" ? 12 : 0);
    return `${String(hours24).padStart(2, "0")}:${minute.value}`;
  }

  function fieldset(legend, children, extraClass) {
    return el("fieldset", { class: `field-group${extraClass ? ` ${extraClass}` : ""}` }, el("legend", null, legend), children);
  }

  function group(id, title, children, open) {
    const summary = el("summary", null, el("span", { class: "group-number" }), el("span", { class: "group-title" }, title));
    /* At the end of each section: close it and go back to its heading, so the editor stays short. */
    const collapse = el("button", { type: "button", class: "btn btn-small btn-primary group-collapse" },
      "Collapse this section", el("span", { class: "visually-hidden" }, `: ${title}`));
    const details = el("details", { class: "editor-group", id, open: Boolean(open) },
      summary,
      el("div", { class: "group-body" }, children, el("div", { class: "group-footer" }, collapse)));
    collapse.addEventListener("click", () => {
      details.open = false;
      summary.focus();
      const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      summary.scrollIntoView({ block: "nearest", behavior: reduce ? "auto" : "smooth" });
    });
    return details;
  }

  /*
   * Which syllabus sections each editor group fills in. "#id" is a major section;
   * other entries are subsection heading ids. Numbers are read from the preview
   * after each render, so they always match the preview and the PDF.
   */
  const GROUP_SECTIONS = {
    "editor-course": [], /* the title block at the top of the syllabus */
    "editor-instructor": ["#instructor-information"],
    "editor-schedule": ["general-information-3"],
    "editor-description": ["course-description-and-outcomes-3"],
    "editor-first-week": ["first-week-course-attendance-requirements-3"],
    "editor-materials": ["materials-3"],
    "editor-college-policies": ["#college-policies"],
    "editor-policies": ["#course-policies"],
    "editor-vendors": ["accessibility-and-data-privacy-policies-3"],
    "editor-grading": ["#grading"],
    "editor-calendar": ["#course-calendar"]
  };

  function sectionNumber(target) {
    const heading = target.startsWith("#")
      ? document.querySelector(`${target} > h2`)
      : document.getElementById(target);
    const number = heading && heading.querySelector(".section-number");
    return number ? number.textContent.replace(/\.?\s*$/, "") : "";
  }

  /* "2.3, 2.4, 2.5" becomes "2.3–2.5". */
  function formatNumbers(numbers) {
    if (numbers.length <= 2) return numbers.join(", ");
    const parts = numbers.map((number) => number.split(".").map(Number));
    const sameMajor = parts.every((part) => part.length === 2 && part[0] === parts[0][0]);
    const consecutive = sameMajor && parts.every((part, index) => index === 0 || part[1] === parts[index - 1][1] + 1);
    return consecutive ? `${numbers[0]}–${numbers[numbers.length - 1]}` : numbers.join(", ");
  }

  function updateSectionNumbers() {
    if (!root) return;
    Object.entries(GROUP_SECTIONS).forEach(([groupId, targets]) => {
      const slot = root.querySelector(`#${groupId} > summary .group-number`);
      if (!slot) return;
      const numbers = [...new Set(targets.map(sectionNumber).filter(Boolean))];
      slot.textContent = numbers.length ? `${formatNumbers(numbers)} ` : "";
      slot.title = numbers.length ? `Syllabus section ${formatNumbers(numbers)}` : "";
    });
  }

  document.addEventListener("syllabus:rendered", updateSectionNumbers);

  function note(text) {
    return el("p", { class: "editor-note" }, text);
  }

  function actionButton(action, text, extraClass, attrs) {
    return el("button", Object.assign({ type: "button", class: `btn${extraClass ? ` ${extraClass}` : ""}`, "data-action": action }, attrs || {}), text);
  }

  /* ---------- Groups ---------- */

  function dataGroup() {
    importInput = el("input", {
      type: "file",
      id: "import-file",
      accept: ".json,application/json",
      class: "visually-hidden",
      tabindex: "-1",
      "aria-hidden": "true"
    });
    return group("editor-data", "Save and open your syllabus", [
      el("p", { id: "file-status", class: "save-status", role: "status" }, "New syllabus — not saved yet."),
      el("div", { id: "data-messages", class: "data-messages", "aria-live": "polite" }),
      el("div", { class: "button-row" },
        actionButton("save", "Save syllabus", "btn-primary", { "aria-keyshortcuts": "Control+S Meta+S" }),
        actionButton("save-as", "Save as…"),
        actionButton("open", "Open a saved syllabus")),
      el("div", { class: "button-row" },
        actionButton("next-term", "Start next term from this syllabus…"),
        actionButton("import-docx", "Import a previous syllabus…"),
        actionButton("start-over", "Start over…"),
        actionButton("reset", "Clear this syllabus", "btn-danger")),
      importInput,
      el("div", { class: "ip-notice" },
        el("p", null, el("strong", null, "Your syllabus is your intellectual property. "),
          "This builder never stores it — not in this browser, not on GitHub, and not on any server. ",
          "Save it as a file to your own computer or your OneDrive folder."),
        el("p", { id: "save-method-note" }))
    ], true);
  }

  function checkGroup() {
    return group("editor-check", "Check before saving as PDF", [
      note("Save as PDF runs these checks automatically. You can also check at any time."),
      el("div", { class: "button-row" }, actionButton("run-check", "Check my syllabus", "btn-primary", { id: "run-check" })),
      el("div", { id: "check-results", "aria-live": "polite" })
    ], true);
  }

  function courseGroup() {
    return group("editor-course", "Course", [
      note("Use the information from the official SCTCC Course Outline."),
      el("div", { class: "field-row" },
        field("text", "course.prefix", "Course prefix", { hint: "For example: CPTR, or type CPTR 1118", narrow: true }),
        field("text", "course.number", "Course number", { hint: "For example: 1118", narrow: true, inputmode: "numeric" })),
      el("div", { class: "button-row" }, actionButton("fill-from-catalog", "Fill from the catalog…", "btn-small", { "aria-describedby": "fill-from-catalog-hint" })),
      el("p", { id: "fill-from-catalog-hint", class: "field-hint" }, "Looks up the course and offers its title, credits, description, outcomes, requisites, and MnTC goal area for you to review. Everything stays editable."),
      field("text", "course.title", "Course title"),
      el("div", { class: "field-row" },
        field("select", "course.term", "Term", { choices: TERMS, narrow: true }),
        field("select", "course.year", "Year", { choices: yearChoices(""), narrow: true })),
      el("div", { class: "field-row" },
        field("text", "meta.syllabusVersion", "Syllabus version", { hint: "Shown in the PDF footer", narrow: true }),
        lastRevisedField())
    ], true);
  }

  /*
   * Year choices: this year and the next two, worked out from the computer's date each
   * time the form is filled or the list is opened, so they move forward on January 1.
   * A year already in the syllabus (for example last year's) stays as a choice.
   */
  function yearChoices(savedYear) {
    const thisYear = new Date().getFullYear();
    const years = [thisYear, thisYear + 1, thisYear + 2].map(String);
    const saved = String(savedYear || "").trim();
    if (saved && !years.includes(saved)) years.push(saved);
    years.sort();
    return [["", "Choose a year"], ...years.map((year) => [year, year])];
  }

  function refreshYearChoices() {
    const select = root.querySelector("#f-course-year");
    if (!select) return;
    const saved = util.getPath(app.getData(), "course.year");
    const choices = yearChoices(saved);
    const current = Array.from(select.options).map((option) => option.value).join(",");
    if (current === choices.map(([value]) => value).join(",")) return;
    select.replaceChildren(...choices.map(([value, text]) => el("option", { value }, text)));
    select.value = saved === null || saved === undefined ? "" : String(saved);
  }

  /* Last revised date, with a button that fills in today's date. */
  function lastRevisedField() {
    const wrapper = field("date", "meta.lastRevised", "Last revised", { narrow: true, optionalLabel: true, className: "field-with-button" });
    wrapper.append(actionButton("revised-today", "Use today’s date", "btn-small", { id: "revised-today" }));
    return wrapper;
  }

  function todayIso() {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  }

  function instructorGroup() {
    return group("editor-instructor", "Instructor", [
      field("text", "instructor.name", "Name", { autocomplete: "name" }),
      field("text", "instructor.credentials", "Credentials", { hint: "For example: MSIA, CCNA", optionalLabel: true }),
      field("email", "instructor.email", "Email", { autocomplete: "email" }),
      field("tel", "instructor.phone", "Telephone", { autocomplete: "tel", optionalLabel: true }),
      field("text", "instructor.office", "Office location", { hint: "Room number, or residential/virtual" }),
      fieldset("Office hours", [
        note("Check the days and choose the times for each block of office hours. Add another block for different times on other days."),
        el("div", { id: "office-hours-rows" }),
        actionButton("add-office-hours", "Add office hours", "btn-primary", { id: "add-office-hours" }),
        field("textarea", "instructor.officeHours", "Other office hours information", {
          optionalLabel: true,
          sample: true
        }),
        field("url", "instructor.bookingUrl", "“Book time with me” link", {
          optionalLabel: true,
          hint: "Paste your Outlook “Book time with me” page address (or another scheduling link) so students can book a meeting with you. It starts with https://"
        })
      ], "office-hours-group"),
      field("text", "instructor.preferredContactMethod", "Best way to contact me", { hint: "Completes the sentence “The best way to contact me is by …” For example: email" }),
      field("textarea", "instructor.responseTime", "Response time", { sample: true }),
      fieldset("Photo", [
        toggle("instructorPhoto", "Include my photo"),
        el("div", { class: "field" },
          el("label", { for: "photo-upload" }, "Upload a photo"),
          hintFor("photo-upload", "PNG, JPEG, or WebP, up to 300 KB. It is saved with this syllabus."),
          el("input", { type: "file", id: "photo-upload", accept: "image/png,image/jpeg,image/webp", "aria-describedby": "photo-upload-hint" })),
        el("p", { id: "photo-status", class: "editor-note", "aria-live": "polite" }),
        actionButton("remove-photo", "Remove uploaded photo"),
        field("url", "instructor.photoUrl", "Or photo web address", { hint: "Used only when no photo is uploaded", optionalLabel: true }),
        field("text", "instructor.photoAlt", "Photo description for screen readers", { hint: "Leave blank to use “Photo of [your name]”", optionalLabel: true })
      ]),
      fieldset("Instructor bio", [
        toggle("instructorBiography", "Include an instructor bio"),
        field("textarea", "instructor.biography", "Bio", { rows: 4 })
      ]),
      fieldset("Educational philosophy", [
        toggle("educationalPhilosophy", "Include my educational philosophy"),
        field("textarea", "instructor.philosophy", "Educational philosophy", { rows: 4 })
      ])
    ]);
  }

  function scheduleGroup() {
    return group("editor-schedule", "Credits, modality, dates, and requisites", [
      fieldset("Credits", el("div", { class: "field-row field-row-4" },
        field("number", "course.credits.total", "Total", { narrow: true }),
        field("number", "course.credits.lecture", "Lecture", { narrow: true }),
        field("number", "course.credits.laboratory", "Laboratory", { narrow: true }),
        field("number", "course.credits.soe", "SOE", { narrow: true }))),
      field("select", "course.modality", "Modality", { choices: MODALITIES }),
      el("p", { id: "modality-definition", class: "editor-note", "aria-live": "polite" }),
      el("div", { id: "online-format-fields", hidden: true },
        field("select", "course.onlineFormat", "Online class format", { choices: ONLINE_FORMATS }),
        el("div", { id: "release-fields" },
          note("When does new course material become available each week?"),
          field("select", "course.releaseDay", "New material released on", { choices: RELEASE_DAYS, narrow: true }),
          timePicker("course.releaseTime", "Release time"))),
      el("div", { id: "meeting-fields" },
        checkbox("course.separateLab", "Lecture and lab meet at different times or in different rooms",
          "Check this to enter the lab’s own days, times, and room."),
        checkboxGroup("course.meetingPattern.days", "Meeting days", DAYS, "Check each day the class meets. The course calendar uses these days."),
        el("div", { class: "field-row" },
          timePicker("course.meetingPattern.startTime", "Class start time"),
          timePicker("course.meetingPattern.endTime", "Class end time", null, "course.meetingPattern.startTime")),
        el("div", { id: "room-field" },
          field("text", "course.location", "Room number", { hint: "For example: 1-405", narrow: true })),
        el("div", { id: "lab-fields", hidden: true },
          checkboxGroup("course.labPattern.days", "Lab meeting days", DAYS, "Check each day the lab meets."),
          el("div", { class: "field-row" },
            timePicker("course.labPattern.startTime", "Lab start time"),
            timePicker("course.labPattern.endTime", "Lab end time", null, "course.labPattern.startTime")),
          el("div", { id: "lab-room-field" },
            field("text", "course.labPattern.location", "Lab room number", { hint: "For example: 1-410", narrow: true }))),
        el("p", { id: "meeting-summary", class: "editor-note", "aria-live": "polite" })),
      field("textarea", "course.modalityNote", "Additional modality information", {
        optionalLabel: true,
        hint: "Anything else students should know about how the course meets. The sample is for a blended/hybrid course.",
        sample: true
      }),
      note("Use the college’s official dates. The course must not begin before the official semester start date and must include final exam week."),
      el("div", { id: "college-dates", class: "college-dates" }),
      el("div", { class: "field-row" },
        field("date", "course.startDate", "Begin date", { narrow: true }),
        field("date", "course.endDate", "End date", { narrow: true })),
      el("div", { class: "field-row" },
        field("date", "course.dropDate", "Last day to drop (full refund)", { narrow: true }),
        field("date", "course.withdrawalDate", "Last day to withdraw (“W”)", { narrow: true })),
      fieldset("Pre/Co-Requisites", [
        note("From the official SCTCC Course Outline. Shown as part of General Information."),
        field("text", "course.prerequisites.intro", "Prerequisite introduction", {
          optionalLabel: true,
          hint: "For example: This course requires any of these 2 prerequisite categories:"
        }),
        field("lines", "course.prerequisites.items", "Prerequisites", { hint: "One per line (Accuplacer scores, courses, etc.). Numbered automatically." }),
        field("textarea", "course.corequisites", "Corequisites", { optionalLabel: true, rows: 2 })
      ])
    ]);
  }

  function firstWeekGroup() {
    return group("editor-first-week", "First week attendance", [
      note("The college’s first-week attendance note is always included and can’t be edited here."),
      fieldset("Course log-in (online courses)", [
        toggle("courseLogin", "Include course log-in requirements"),
        field("textarea", "course.courseLogin", "Log-in requirement", {
          rows: 4,
          hint: "Appears after the college’s first-week note.",
          sample: true
        })
      ])
    ]);
  }

  function descriptionGroup() {
    return group("editor-description", "Description and outcomes", [
      note("Copy these from the official SCTCC Course Outline and eServices. The builder compares them with the college catalog, but you can always edit them: the catalog can contain errors too."),
      field("select", "course.catalogId", "Check against", {
        choices: [["", "The catalog for this syllabus’s term"]],
        hint: "Choose the earlier catalog only if your course still follows it this semester.",
        narrow: true
      }),
      el("div", { id: "catalog-check", class: "catalog-check" }),
      field("textarea", "course.description", "Course description", { rows: 5 }),
      field("lines", "course.outcomes", "Student learning outcomes", { rows: 6, hint: "One outcome per line. They are shown as a bulleted list under the heading Student Learning Outcomes." }),
      fieldset("Minnesota Transfer Curriculum", [
        toggle("mnTransferGoal", "This course fulfills a MnTC goal area"),
        field("text", "course.mnTransferGoal", "Goal area number", { narrow: true, hint: "For example: 6, or 6 and 8, or 5 and 7A. The syllabus adds each goal’s name, such as Goal 6 (Humanities and the Fine Arts)." })
      ])
    ]);
  }

  function materialsGroup() {
    return group("editor-materials", "Materials and technology", [
      field("lines", "materials.required", "Required materials", { hint: "One per line: textbooks, software beyond the standard list, other materials." }),
      fieldset("Recommended materials", [
        toggle("recommendedMaterials", "Include recommended materials"),
        field("lines", "materials.recommended", "Recommended materials", { hint: "One per line." })
      ]),
      field("lines", "materials.requiredTechnologyAdditions", "Additional required technology", {
        optionalLabel: true,
        hint: "Listed after the college’s standard list (SCTCC email, internet access, Microsoft Office). One per line."
      }),
      field("lines", "materials.technicalSkills", "Suggested technical skills", {
        hint: "One per line. For example: keyboarding speed, word processing, website navigation, computer fundamentals."
      })
    ]);
  }

  /* Section 3: the instructor's choices and additions within College Policies & Procedures. */
  function collegePoliciesGroup() {
    return group("editor-college-policies", "College policies", [
      note("The college statements in this section are always included. Here you add your Course AI Policy, a program diversity statement, and the optional college statements."),
      fieldset("College Academic Integrity Policy", [
        note("The College Academic Integrity Policy (3.1) is always included and comes from the college. The examples below are optional."),
        toggle("academicIntegrityExamples", "Include examples of academic dishonesty",
          "The list ends with a course penalty: a zero for a first instance and an F for the course for a second. Include it only if that is your policy.")
      ]),
      fieldset("Program Diversity Statement", [
        note("The SCTCC Diversity Statement is always included. Add your program’s own statement here if it has one; it appears right after the college statement."),
        toggle("programDiversity", "Include a Program Diversity Statement"),
        field("textarea", "policies.programDiversity", "Program Diversity Statement", { rows: 5 })
      ]),
      fieldset("Artificial Intelligence (AI) Policy", [
        note("Section 3.5 has two parts, each with its own heading: the College AI Policy, then your Course AI Policy immediately after it. The college policy is being written and will appear automatically when it is added; until then the section shows only your Course AI Policy, and it is left out if you write none. Start from one of the college’s course AI practices, then edit the wording for your course."),
        el("div", { id: "ai-practices", class: "ai-practices" }),
        field("textarea", "policies.aiPolicy", "Course AI Policy", {
          rows: 5,
          optionalLabel: true,
          hint: "For example: which AI tools students may use, for which assignments, and how to cite or disclose AI use."
        })
      ]),
      fieldset("Turnitin", [
        toggle("turnitin", "Include the Turnitin statement")
      ])
    ]);
  }

  function policiesGroup() {
    return group("editor-policies", "Course policies", [
      field("textarea", "policies.attendance", "Attendance", {
        rows: 5,
        hint: "Appears after the college’s first-week and administrative-withdrawal text.",
        sample: true
      }),
      el("p", { class: "editor-note" },
        "The withdrawal date in the college’s administrative-withdrawal text (4.1) comes from ",
        el("strong", null, "Last day to withdraw"), " under Credits, modality, dates, and requisites. ",
        el("button", { type: "button", class: "btn btn-small", "data-go-path": "course.withdrawalDate" }, "Go to the withdrawal date")),
      field("textarea", "policies.lateWork", "Late policy", { sample: true }),
      field("text", "policies.acceptedFileFormats", "Accepted file formats for D2L Assignments", {
        optionalLabel: true,
        hint: "Leave blank to use the college default: Microsoft Word or PDF."
      }),
      fieldset("Class Environment", [
        toggle("classEnvironment", "Include a Class Environment section"),
        field("textarea", "policies.classEnvironment", "Your Class Environment text", {
          rows: 5,
          optionalLabel: true,
          hint: "Leave blank to use the college sample text. Anything you write here replaces it."
        })
      ]),
      fieldset("Additional course sections", [
        note("Your own sections, such as Exams, Lab Safety, or Student Responsibilities. Each appears under Course Policies & Procedures after the Late Policy."),
        el("div", { id: "extra-rows" }),
        actionButton("add-extra", "Add a section", "btn-primary", { id: "add-extra" })
      ])
    ]);
  }

  /* ---------- Additional course sections ---------- */

  function extraLegend(index, title) {
    return `Section ${index + 1}${title ? `: ${title}` : ""}`;
  }

  function buildExtraRows() {
    const container = root.querySelector("#extra-rows");
    container.textContent = "";
    const sections = app.getData().policies.additionalSections;
    if (!sections.length) {
      container.appendChild(note("None added."));
      return;
    }
    sections.forEach((section, index) => {
      const base = `policies.additionalSections.${index}`;
      const name = section.title.trim() || `section ${index + 1}`;
      container.appendChild(el("fieldset", { class: "field-group extra-row" },
        el("legend", { id: `extra-legend-${index}` }, extraLegend(index, section.title.trim())),
        field("text", `${base}.title`, "Section title"),
        field("textarea", `${base}.text`, "Section text", { rows: 5, hint: "Blank lines start new paragraphs. Web addresses become links." }),
        el("div", { class: "button-row" },
          actionButton("move-extra", "Move up", null, { "data-index": String(index), "data-direction": "-1", "aria-label": `Move up: ${name}`, disabled: index === 0 }),
          actionButton("move-extra", "Move down", null, { "data-index": String(index), "data-direction": "1", "aria-label": `Move down: ${name}`, disabled: index === sections.length - 1 }),
          actionButton("remove-extra", "Remove", "btn-danger", { "data-index": String(index), "aria-label": `Remove ${name}` }))));
    });
    populate(container);
  }

  /* ---------- Office hours ---------- */

  function buildOfficeHoursRows() {
    const container = root.querySelector("#office-hours-rows");
    container.textContent = "";
    const blocks = app.getData().instructor.officeHoursBlocks;
    if (!blocks.length) {
      container.appendChild(note("No office hours added yet."));
      return;
    }
    blocks.forEach((block, index) => {
      const base = `instructor.officeHoursBlocks.${index}`;
      const name = `office hours ${index + 1}`;
      container.appendChild(el("fieldset", { class: "field-group office-hours-row" },
        el("legend", null, `Office hours ${index + 1}`),
        checkboxGroup(`${base}.days`, "Days", DAYS),
        el("div", { class: "field-row" },
          timePicker(`${base}.startTime`, "From"),
          timePicker(`${base}.endTime`, "To", null, `${base}.startTime`)),
        field("text", `${base}.location`, "Where", { optionalLabel: true, hint: "For example: Room 1-405, Zoom, or Teams. Leave blank if it is your office." }),
        el("div", { class: "button-row" },
          actionButton("remove-office-hours", "Remove", "btn-danger", { "data-index": String(index), "aria-label": `Remove ${name}` }))));
    });
    populate(container);
  }

  function vendorsGroup() {
    return group("editor-vendors", "Tools and vendors (Accessibility & Data Privacy)", [
      note("List technology this course uses that is not already under the Resources tab in D2L: publisher platforms, plagiarism tools, web conferencing, polling, recording tools, social media, mobile apps, and similar."),
      note("Every tool needs its accessibility statement. If the vendor has none, check “This tool has no accessibility statement” and link its VPAT; if neither exists, the syllabus says so. Link the data privacy policy of any tool that may collect student data."),
      el("div", { id: "vendor-rows" }),
      actionButton("add-vendor", "Add a tool", "btn-primary", { id: "add-vendor" })
    ]);
  }

  function gradingGroup() {
    return group("editor-grading", "Grading", [
      field("select", "grading.calculationMethod", "How the final grade is calculated", {
        choices: [
          ["points", "Points: assignments add up to a course point total"],
          ["pointsWeighted", "Points with set weights: each category has points and a weight you set"],
          ["weighted", "Percentage weights only: categories add up to 100%"]
        ],
        hint: "With set weights, a category's weight does not have to follow from its points (for example, Labs 200 points = 40%). Weights must total 100%."
      }),
      field("textarea", "grading.intro", "Assignments & points introduction", {
        rows: 4,
        optionalLabel: true,
        sample: true
      }),

      el("h3", { class: "editor-subheading" }, "Assessment categories"),
      note("Each category is one row of the grading table, for example Labs, Quizzes, or Final Exam."),
      el("div", { id: "category-rows" }),
      el("div", { class: "button-row" }, actionButton("add-category", "Add a category", "btn-primary", { id: "add-category" })),
      el("div", { id: "category-summary", class: "grading-summary", "aria-live": "polite" }),
      el("div", { id: "weight-override-wrap", class: "field field-toggle weighted-only" },
        el("input", {
          type: "checkbox",
          id: "f-grading-weightOverride",
          "data-path": "grading.weightOverride",
          "data-kind": "boolean",
          "aria-describedby": "f-grading-weightOverride-hint"
        }),
        el("label", { for: "f-grading-weightOverride" }, "Publish with weights that do not total 100%"),
        el("p", { id: "f-grading-weightOverride-hint", class: "field-hint" },
          "Only if this is intentional (for example, extra credit). Explain it under “Additional grading information.” The builder never changes your percentages.")),

      el("h3", { class: "editor-subheading" }, "Grading scale"),
      field("select", "grading.scaleSource", "Grading scale", {
        choices: [
          ["college", "Use the college grading scale"],
          ["custom", "Enter my own grading scale"]
        ]
      }),
      el("div", { id: "college-scale-view", class: "college-scale-only" }),
      el("div", { class: "custom-scale-only" },
        note("Each range includes both ends, for example A = 90–100% and B = 80–89%. Point ranges are calculated from the course total."),
        el("div", { id: "scale-rows" }),
        el("div", { class: "button-row" },
          actionButton("add-grade", "Add a grade", "btn-primary", { id: "add-grade" }),
          actionButton("scale-default", "Start from the college scale"),
          actionButton("scale-plusminus", "Use plus/minus sample")),
        el("div", { id: "scale-summary", class: "grading-summary", "aria-live": "polite" })),

      fieldset("Grades", [
        field("textarea", "grading.gradesNarrative.postedWhere", "Where grades are posted", {
          sample: true
        }),
        field("textarea", "grading.gradesNarrative.turnaround", "Grading turnaround", {
          hint: "A 3- to 5-day turnaround is encouraged.",
          sample: true
        }),
        field("textarea", "grading.gradesNarrative.contact", "Questions about grades", { optionalLabel: true }),
        field("textarea", "grading.gradesNarrative.additional", "Additional grading information", { optionalLabel: true, sample: true })
      ]),
      fieldset("Time commitment", [
        toggle("timeCommitment", "Include a Time Commitment section"),
        field("textarea", "grading.timeCommitment", "Time commitment", {
          rows: 4,
          sample: true
        })
      ])
    ]);
  }

  function calendarGroup() {
    return group("editor-calendar", "Course calendar", [
      el("div", { class: "calendar-tool-choice" },
        el("p", { class: "calendar-tool-title" }, "Choose a calendar tool"),
        el("p", { class: "editor-note" },
          "The calendar workspace gives you a month view, a list view, and Reuse last term’s schedule, with room to work. It opens in its own window, so you can put it on a second screen. Or use the settings below. Both change the same calendar."),
        el("div", { class: "button-row" },
          actionButton("calendar-workspace", "Open the calendar workspace", "btn-primary", { id: "calendar-open-window" }),
          actionButton("calendar-workspace-here", "Open it full screen here", null, { id: "calendar-open-here" }),
          actionButton("calendar-shift-dates", "Shift dates for a new term…", null, { id: "calendar-shift-dates" })),
        el("p", { class: "editor-note" },
          "Shift dates moves every calendar date by the same number of days, like D2L does when a course is copied: for example, the first day of class last year to the first day of class this year.")),
      field("textarea", "calendar.locationStatement", "Statement about the course schedule", {
        optionalLabel: true,
        hint: "Shown above the calendar, or by itself if you do not build a calendar.",
        sample: true
      }),

      el("h3", { class: "editor-subheading" }, "Calendar settings"),
      field("select", "calendar.mode", "Calendar layout", {
        choices: [
          ["meetings", "One row per class meeting"],
          ["weekly", "One row per week (online courses)"]
        ]
      }),
      el("p", { id: "calendar-dates-note", class: "field-hint", "aria-live": "polite" }),
      el("div", { class: "meetings-only" },
        checkbox("calendar.useFirstWeekSchedule", "The first week has a different schedule"),
        el("div", { id: "first-week-days" },
          checkboxGroup("calendar.firstWeekDays", "First-week meeting days", DAYS)),
        note("Class times come from Credits, modality, dates, and requisites.")),
      checkbox("calendar.includeFinalsWeek", "Include final exam week", "The last week of the course is marked as finals week."),
      checkbox("calendar.showExcludedAsRows", "Show no-class dates in the calendar", "Holidays and closures appear as “No Class” rows instead of being left out."),

      fieldset("No-class dates (holidays and closures)", [
        el("div", { class: "button-row" },
          actionButton("add-college-closures", "Add the college’s no-class dates", "btn-primary", { id: "add-college-closures" })),
        el("div", { id: "excluded-rows" }),
        actionButton("add-excluded", "Add a no-class date", null, { id: "add-excluded" })
      ]),

      el("div", { id: "calendar-settings-summary", class: "grading-summary", "aria-live": "polite" }),
      el("div", { class: "button-row" },
        actionButton("calendar-generate", "Generate calendar", "btn-primary", { id: "calendar-generate" }),
        actionButton("calendar-add-row", "Add an unscheduled row", null, { id: "calendar-add-row" })),
      el("div", { class: "button-row" },
        actionButton("calendar-export", "Export calendar (.csv)"),
        actionButton("calendar-clear", "Remove all calendar rows", "btn-danger")),

      el("h3", { id: "calendar-rows-heading", class: "editor-subheading", tabindex: "-1" }, "Calendar rows"),
      note("Topics, readings, due items, and notes stay with their dates when you generate the calendar again."),
      el("div", { id: "calendar-rows" })
    ]);
  }

  /* ---------- Calendar rows ---------- */

  function calendarRowLabel(row) {
    const parts = [];
    if (row.week) parts.push(`Week ${row.week}${row.isFinals ? " (finals)" : ""}`);
    if (row.manual) parts.push("Unscheduled");
    if (row.date) {
      parts.push(row.weekEnd
        ? `${util.formatDate(row.date, "short")}–${util.formatDate(row.weekEnd, "short")}`
        : `${util.weekdayName(row.date, true)} ${util.formatDate(row.date, "short")}`);
      const session = SCTCC.calendar.sessionLabel(app.getData(), row);
      if (session) parts.push(session);
    }
    if (row.noClass) parts.push("No class");
    const topic = String(row.topic || "").trim();
    parts.push(topic || "(no topic)");
    return parts.join(" · ");
  }

  function buildExcludedRows() {
    const container = root.querySelector("#excluded-rows");
    container.textContent = "";
    const items = app.getData().calendar.excludedDates;
    if (!items.length) {
      container.appendChild(note("None added."));
      return;
    }
    items.forEach((item, index) => {
      const base = `calendar.excludedDates.${index}`;
      container.appendChild(el("div", { class: "excluded-row" },
        el("div", { class: "field-row" },
          field("date", `${base}.date`, "Date", { narrow: true }),
          field("text", `${base}.label`, "Reason", { hint: "For example: Spring break" })),
        actionButton("remove-excluded", "Remove", "btn-danger", {
          "data-index": String(index),
          "aria-label": `Remove no-class date ${index + 1}${item.label ? ` (${item.label})` : ""}`
        })));
    });
    populate(container);
  }

  function buildCalendarRows(openIndexes) {
    const container = root.querySelector("#calendar-rows");
    const keepOpen = openIndexes || new Set(
      Array.from(container.querySelectorAll("details.calendar-row[open]")).map((row) => Number(row.getAttribute("data-index"))));
    container.textContent = "";
    const rows = app.getData().calendar.entries;
    root.querySelector("#calendar-rows-heading").textContent = `Calendar rows (${rows.length})`;
    if (!rows.length) {
      container.appendChild(note("No rows yet. Choose the settings above and click Generate calendar."));
      return;
    }
    rows.forEach((row, index) => {
      const base = `calendar.entries.${index}`;
      container.appendChild(el("details", { class: `calendar-row${row.noClass ? " is-no-class" : ""}`, "data-index": String(index), open: keepOpen.has(index) },
        el("summary", { id: `calendar-summary-${index}` }, calendarRowLabel(row)),
        el("div", { class: "group-body" },
          row.manual
            ? field("date", `${base}.date`, "Date", { narrow: true, optionalLabel: true, hint: "Unscheduled rows can have any date, or none." })
            : null,
          field("text", `${base}.topic`, "Topic"),
          field("text", `${base}.preparation`, "Preparation/Reading", { optionalLabel: true }),
          field("text", `${base}.due`, "Assignment due", { optionalLabel: true }),
          field("text", `${base}.notes`, "Notes", { optionalLabel: true }),
          checkbox(`${base}.noClass`, "No class (holiday or closure)"),
          el("div", { class: "button-row" },
            actionButton("calendar-move", "Move topic earlier", null, { "data-index": String(index), "data-direction": "-1", disabled: index === 0 }),
            actionButton("calendar-move", "Move topic later", null, { "data-index": String(index), "data-direction": "1", disabled: index === rows.length - 1 })),
          el("div", { class: "button-row" },
            actionButton("calendar-shift", "Shift topics later from here", null, { "data-index": String(index) }),
            actionButton("calendar-remove", "Remove row", "btn-danger", { "data-index": String(index) })))));
    });
    populate(container);
  }

  /* ---------- Modality ---------- */

  const MODALITY_HINTS = {
    residential: "Residential: all class meetings are in person.",
    hybrid: "Blended/Hybrid: the syllabus tells students that a portion of instruction is online (asynchronously or synchronously) with regularly scheduled in-person meetings.",
    online: "Exclusively online: no face-to-face meetings. Choose whether the class is asynchronous or meets live online."
  };

  /* Show only the fields that apply to the chosen modality, and summarize the meeting pattern. */
  function refreshModalityFields() {
    if (!root) return;
    const course = app.getData().course;
    const online = course.modality === "online";
    const synchronous = online && course.onlineFormat === "synchronous";
    root.querySelector("#modality-definition").textContent = MODALITY_HINTS[course.modality] || "";
    root.querySelector("#online-format-fields").hidden = !online;
    root.querySelector("#release-fields").hidden = !online || !course.onlineFormat;
    root.querySelector("#meeting-fields").hidden = online && !synchronous;
    root.querySelector("#room-field").hidden = online;
    root.querySelector("#lab-room-field").hidden = online;

    const separate = SCTCC.calendar.hasSeparateLab(course);
    root.querySelector("#lab-fields").hidden = !separate;
    const legendOf = (selector) => root.querySelector(selector).closest("fieldset").querySelector("legend");
    const daysName = synchronous ? "live online meeting days" : "meeting days";
    legendOf("[data-group='course.meetingPattern.days']").textContent = separate ? `Lecture ${daysName}` : `${daysName[0].toUpperCase()}${daysName.slice(1)}`;
    legendOf("[data-group='course.labPattern.days']").textContent = `Lab ${daysName}`;
    legendOf("[data-time-picker='course.meetingPattern.startTime']").textContent = separate ? "Lecture start time" : "Class start time";
    legendOf("[data-time-picker='course.meetingPattern.endTime']").textContent = separate ? "Lecture end time" : "Class end time";
    root.querySelector(`label[for='${fieldId("course.location")}']`).textContent = separate ? "Lecture room number" : "Room number";

    const summary = root.querySelector("#meeting-summary");
    const describe = (pattern, opening) => {
      const days = (pattern.days || []).slice().sort((a, b) => DAYS.indexOf(a) - DAYS.indexOf(b));
      const start = util.formatTime(pattern.startTime);
      const end = util.formatTime(pattern.endTime);
      return days.length ? `${opening} ${util.joinWords(days.map((day) => `${day}s`))}${start && end ? `, ${start} to ${end}` : "."}` : "";
    };
    const lines = separate
      ? [describe(course.meetingPattern, "Lecture meets"), describe(course.labPattern, "Lab meets")].filter(Boolean)
      : [describe(course.meetingPattern, "Meets")].filter(Boolean);
    const problems = SCTCC.calendar.meetingProblems(course).map((problem) => problem.message);
    summary.textContent = (problems.length ? problems : (lines.length ? [...lines, "The course calendar uses these days."] : [])).join(" ");
  }

  /*
   * Asynchronous online courses use one calendar row per week; courses with class meetings
   * use one row per meeting. Changed only while the calendar is empty, so rows are never lost.
   */
  function matchCalendarLayout(data) {
    if (data.calendar.entries.length) return;
    const weekly = data.course.modality === "online" && data.course.onlineFormat === "asynchronous";
    const mode = weekly ? "weekly" : "meetings";
    if (data.calendar.mode === mode) return;
    data.calendar.mode = mode;
    populate(root.querySelector("#editor-calendar"));
    refreshCalendarSettings();
    announce(weekly ? "The course calendar will show one row per week." : "The course calendar will show one row per class meeting.");
  }

  function refreshCalendarSettings() {
    const data = app.getData();
    const groupElement = root.querySelector("#editor-calendar");
    groupElement.setAttribute("data-mode", data.calendar.mode === "weekly" ? "weekly" : "meetings");
    root.querySelector("#first-week-days").hidden = !data.calendar.useFirstWeekSchedule;
    const settings = SCTCC.calendar.resolveSettings(data);
    const check = SCTCC.calendar.checkSettings(settings);
    summaryBlock(root.querySelector("#calendar-settings-summary"), "", check.errors, check.warnings, "Fix before generating the calendar:");
  }

  function refreshCalendarLabels() {
    app.getData().calendar.entries.forEach((row, index) => {
      const summary = root.querySelector(`#calendar-summary-${index}`);
      if (summary) {
        summary.textContent = calendarRowLabel(row);
        summary.parentElement.classList.toggle("is-no-class", Boolean(row.noClass));
      }
    });
  }

  /* ---------- College academic calendar ---------- */

  function currentTerm() {
    const data = app.getData();
    return SCTCC.calendar.findTerm(app.academicCalendar(), data.course.term, data.course.year);
  }

  /*
   * Date pickers for the end, drop and withdraw dates open on the month the date
   * most likely falls in, counted from the begin date. Fall and spring courses end
   * in the fifth month (start month + 4: August to December, January to May);
   * summer courses end three months later (May to August). The drop date falls in
   * the start month and the withdraw date two months after it.
   */
  const PICKER_MONTH_OFFSETS = {
    "course.endDate": (term) => (term === "Summer" ? 3 : 4),
    "course.dropDate": () => 0,
    "course.withdrawalDate": () => 2
  };

  /* The term chosen in the form, or a guess from the begin month when none is chosen. */
  function termForDates(course, startMonth) {
    if (course.term) return course.term;
    if (startMonth >= 8) return "Fall";
    return startMonth >= 5 ? "Summer" : "Spring";
  }

  /* The first day of the month a date picker should open on, or "" when there is no begin date yet. */
  function suggestedPickerDate(path) {
    const offset = PICKER_MONTH_OFFSETS[path];
    const course = app.getData().course;
    const match = /^(\d{4})-(\d{2})-\d{2}$/.exec(String(course.startDate || ""));
    if (!offset || !match) return "";
    const startMonth = Number(match[2]);
    const monthIndex = Number(match[1]) * 12 + (startMonth - 1) + offset(termForDates(course, startMonth));
    return `${Math.floor(monthIndex / 12)}-${String((monthIndex % 12) + 1).padStart(2, "0")}-01`;
  }

  /*
   * A native date picker opens on the month of the field's value, or on today when the
   * field is empty. Just before an empty picker opens, put the suggested month in the
   * field; if the instructor leaves without choosing a date, the field is emptied again.
   * Nothing is saved until the instructor picks or types a date.
   */
  function primeDatePicker(control) {
    if (!control || control.type !== "date" || control.value) return;
    const suggestion = suggestedPickerDate(control.getAttribute("data-path"));
    if (!suggestion) return;
    control.value = suggestion;
    control.dataset.pickerHint = suggestion;
  }

  function clearDatePickerHint(control) {
    if (!control || !control.dataset || !control.dataset.pickerHint) return;
    if (control.value === control.dataset.pickerHint) control.value = "";
    delete control.dataset.pickerHint;
  }

  /* The calendar uses the course dates and meeting days; show them beside the calendar settings. */
  function refreshCalendarDates() {
    const note = root && root.querySelector("#calendar-dates-note");
    if (!note) return;
    const course = app.getData().course;
    const fmt = (iso) => (iso ? SCTCC.util.formatDate(iso, "long") : "");
    const days = SCTCC.calendar.courseDays(course);
    const dates = course.startDate && course.endDate
      ? `The calendar runs from the course begin date (${fmt(course.startDate)}) to the course end date (${fmt(course.endDate)})`
      : "The calendar uses the course begin and end dates (not entered yet)";
    const meets = days.length ? `meets on the course meeting days (${util.joinWords(days)})` : "meets on the course meeting days (none chosen yet)";
    note.textContent = `${dates} and ${meets}. Change these under Credits, modality, dates, and requisites.`;
  }

  function refreshCollegeDates() {
    const box = root && root.querySelector("#college-dates");
    if (!box) return;
    box.textContent = "";
    const academic = app.academicCalendar();
    const course = app.getData().course;
    if (!academic) {
      box.appendChild(note("College dates are not available right now. Enter your dates from the SCTCC Academic Calendar."));
      return;
    }
    if (!course.term || !String(course.year).trim()) {
      box.appendChild(note("Choose the term and year under Course to fill in the college’s official dates."));
      return;
    }
    const term = currentTerm();
    if (!term) {
      box.appendChild(note(`The college calendar has no dates for ${course.term} ${course.year} yet. Enter your dates from the SCTCC Academic Calendar.`));
      return;
    }

    const span = (from, to) => (from && to ? `${util.formatDate(from)} – ${util.formatDate(to)}` : util.formatDate(from || to));
    const flag = academic.status === "sample"
      ? ["Sample dates: ", "not the college calendar. Check them against the official academic calendar."]
      : (!term.verified
        ? ["From the published academic calendar: ", "not yet confirmed by Academic Affairs."]
        : null);
    box.appendChild(el("div", { class: "notice notice-info" },
      el("p", null, el("strong", null, `College dates for ${term.term} ${term.year}`)),
      flag ? el("p", { class: "sample-flag" }, el("strong", null, flag[0]), flag[1]) : null,
      el("dl", { class: "vendor-details" },
        el("dt", null, "Semester"), el("dd", null, span(term.startDate, term.endDate)),
        term.finalsStart ? [el("dt", null, "Final exam week"), el("dd", null, span(term.finalsStart, term.finalsEnd))] : null,
        term.lastDayToDrop ? [el("dt", null, "Last day to drop"), el("dd", null, util.formatDate(term.lastDayToDrop))] : null,
        term.lastDayToWithdraw ? [el("dt", null, "Last day to withdraw"), el("dd", null, util.formatDate(term.lastDayToWithdraw))] : null,
        !term.lastDayToDrop && !term.lastDayToWithdraw
          ? [el("dt", null, "Drop and withdraw"), el("dd", null, "Deadlines vary by course; use the dates for your course in eServices.")]
          : null,
        el("dt", null, "No-class dates"), el("dd", null, String(term.noClassDates.length))),
      term.lastDayToDrop || term.lastDayToWithdraw
        ? el("p", { class: "editor-note" }, "Drop and withdrawal dates are for full-semester courses. If your course runs on different dates, use the dates shown in eServices.")
        : null,
      el("div", { class: "button-row" }, actionButton("fill-college-dates", "Fill in these dates", "btn-primary", { id: "fill-college-dates" }))));

    const warnings = SCTCC.calendar.termWarnings(term, course);
    if (warnings.length) {
      box.appendChild(el("div", { class: "notice notice-warning" },
        el("p", null, el("strong", null, "Please check:")),
        el("ul", null, warnings.map((message) => el("li", null, message)))));
    }
  }

  /* ---------- Course AI practices ---------- */

  /*
   * The college's course AI practices (content/ai-practices.json): the instructor
   * picks one as a starting point for the "Course AI Policy" and can edit it.
   */
  function refreshAiPractices() {
    const box = root && root.querySelector("#ai-practices");
    if (!box) return;
    const practices = app.aiPractices();
    const chosen = box.querySelector("input[name='ai-practice']:checked");
    const keep = chosen ? chosen.value : "";
    box.textContent = "";
    if (!practices.length) return;
    box.appendChild(el("fieldset", { class: "field-group ai-practice-choices" },
      el("legend", null, "Start from a college practice"),
      el("p", { class: "field-hint", id: "ai-practice-hint" }, "Choose the practice that fits your course, then use its wording. You can edit it afterward to name the assignments or tools it applies to."),
      practices.map((practice) => {
        const id = `ai-practice-${practice.id}`;
        return el("div", { class: "ai-practice" },
          el("div", { class: "field-toggle" },
            el("input", { type: "radio", name: "ai-practice", id, value: practice.id, checked: practice.id === keep, "aria-describedby": `${id}-summary` }),
            el("label", { for: id }, practice.name)),
          el("p", { id: `${id}-summary`, class: "field-hint" }, practice.summary || null),
          el("details", { class: "catalog-text" },
            el("summary", null, `Read ${practice.name}`),
            el("p", null, practice.text)));
      }),
      el("div", { class: "button-row" }, actionButton("use-ai-practice", "Use this practice’s wording", "btn-small", { "aria-describedby": "ai-practice-hint" }))));
  }

  /* ---------- Sample wording ---------- */

  /* A spot in the sample wording that the instructor must complete; Save as PDF stops while one is left. */
  const SAMPLE_BLANK = /\[fill in: [^\]]*\]/i;

  /*
   * Show each field's sample wording (content/sample-wording.json) with a Use this
   * wording button. A field with no sample in the file shows neither.
   */
  function refreshSampleWording() {
    if (!root) return;
    const samples = app.sampleWording();
    root.querySelectorAll("[data-sample-for]").forEach((box) => {
      const path = box.getAttribute("data-sample-for");
      const id = fieldId(path);
      const control = document.getElementById(id);
      const sample = samples[path];
      box.textContent = "";
      const described = [document.getElementById(`${id}-hint`) ? `${id}-hint` : "", sample ? `${id}-sample` : ""].filter(Boolean).join(" ");
      if (described) control.setAttribute("aria-describedby", described);
      else control.removeAttribute("aria-describedby");
      if (!sample) return;
      box.appendChild(el("p", { id: `${id}-sample`, class: "field-hint" }, el("strong", null, "Sample: "), sample));
      const button = actionButton("use-sample", "Use this wording", "btn-small", { "data-sample-path": path });
      button.appendChild(el("span", { class: "visually-hidden" }, `: ${box.getAttribute("data-sample-label")}`));
      box.appendChild(button);
    });
  }

  function applySampleWording(path) {
    const sample = app.sampleWording()[path];
    const control = document.getElementById(fieldId(path));
    if (!sample || !control) return;
    const label = root.querySelector(`[data-sample-for="${path}"]`).getAttribute("data-sample-label");
    const current = control.value.trim();
    if (current && current !== sample
      && !window.confirm(`Replace what you typed in ${label} with the sample wording? You can still edit it afterward.`)) return;
    control.value = sample;
    control.dispatchEvent(new Event("input", { bubbles: true })); /* saved the same way as typing */
    /* Wording in a section that is turned off would not appear, so turn the section on. */
    const key = path.split(".").pop();
    const section = document.getElementById(fieldId(`optionalSections.${key}`));
    const turnedOn = section && !section.checked;
    if (turnedOn) section.click();
    focusField(path);
    const blank = SAMPLE_BLANK.exec(sample);
    if (blank) control.setSelectionRange(blank.index, blank.index + blank[0].length);
    announce([
      `Used the sample wording in ${label}.`,
      turnedOn ? "Its section is now included in your syllabus." : "",
      blank ? "Replace each [fill in: …] with your own information." : "You can edit it."
    ].filter(Boolean).join(" "));
  }

  /* ---------- College catalog comparison ---------- */

  /* The "Check against" list: the catalog for the term, then each catalog by name. */
  function refreshCatalogChoices() {
    const select = root && root.querySelector("#f-course-catalogId");
    if (!select) return;
    const course = app.getData().course;
    const index = app.catalogIndex();
    const list = SCTCC.catalog.choices(index);
    const target = SCTCC.catalog.resolve(Object.assign({}, course, { catalogId: "" }), index);
    const autoText = target && course.term && String(course.year).trim()
      ? `The catalog for ${course.term} ${course.year} (${target.entry.label})`
      : "The catalog for this syllabus’s term";
    const options = [["", autoText], ...list.map((entry) => [entry.id, entry.label])];
    const saved = course.catalogId || "";
    if (saved && !list.some((entry) => entry.id === saved)) options.push([saved, `${saved} Catalog (no longer in the builder)`]);
    const signature = options.map((option) => option.join("=")).join("|");
    if (select.getAttribute("data-signature") !== signature) {
      select.replaceChildren(...options.map(([value, text]) => el("option", { value }, text)));
      select.setAttribute("data-signature", signature);
    }
    select.value = saved;
    select.disabled = !list.length;
  }

  function catalogButton(action, text, label) {
    return actionButton(action, text, "btn-small", { "aria-label": label || null });
  }

  function refreshCatalog() {
    const box = root && root.querySelector("#catalog-check");
    if (!box) return;
    refreshCatalogChoices();
    const course = app.getData().course;
    const index = app.catalogIndex();
    const status = SCTCC.catalog.status(course, index);
    /* The panel is rebuilt as the instructor types; keep open sections open. */
    const openSections = new Set([...box.querySelectorAll("details[open] > summary")].map((summary) => summary.textContent));
    const focusedAction = box.contains(document.activeElement) ? document.activeElement.getAttribute("data-action") || document.activeElement.textContent : null;
    box.textContent = "";

    if (status.state === "unavailable") {
      box.appendChild(note("The college catalog is not available in the builder right now, so the description and outcomes can’t be compared."));
      return;
    }
    const label = status.entry.label;
    const termNote = status.expectedId && !status.expectedAvailable && !status.chosen
      ? el("p", { class: "editor-note" }, `The ${status.expectedId.replace("-", "–")} catalog isn’t in the builder yet, so this compares with the ${label}.`)
      : null;
    if (status.state === "no-course") {
      box.appendChild(note(`Enter the course prefix and number under Course to compare with the ${label}.`));
      return;
    }
    if (status.state === "loading") {
      box.appendChild(note(`Loading the ${label}…`));
      SCTCC.catalog.load(status.entry, app.loadCatalogFile).then(() => refreshCatalog());
      return;
    }
    if (status.state === "load-error") {
      box.appendChild(el("div", { class: "notice notice-warning" }, el("p", null, `The ${label} could not be loaded, so the description and outcomes can’t be compared right now.`)));
      return;
    }
    if (status.state === "not-found") {
      box.appendChild(el("div", { class: "notice notice-info" },
        el("p", null, `${status.code} is not in the ${label}.`),
        el("p", { class: "editor-note" }, "Check the course prefix and number, or use the official SCTCC Course Outline. A new course may not be in the catalog yet."),
        termNote));
      return;
    }

    const entry = status.catalogCourse;
    const result = status.result;
    const rows = [];
    const statusText = {
      match: "Matches the catalog.",
      differs: "Differs from the catalog. Please review.",
      empty: "Not entered yet.",
      none: "The catalog lists none for this course."
    };

    /* Description */
    rows.push(el("dt", null, "Course description"), el("dd", null,
      el("span", { class: `catalog-status catalog-${result.description}` }, statusText[result.description]),
      result.description === "differs" || result.description === "empty"
        ? el("details", { class: "catalog-text" },
          el("summary", null, "Show the catalog description"),
          el("p", null, entry.description),
          el("div", { class: "button-row" }, catalogButton("catalog-use-description", "Use the catalog description")))
        : null));

    /* Outcomes */
    const outcomes = result.outcomes;
    let outcomeDetail = null;
    if (outcomes.status === "differs") {
      outcomeDetail = [
        outcomes.missing.length
          ? [el("p", null, el("strong", null, `In the catalog but not in your list (${outcomes.missing.length}):`)),
            el("ul", null, outcomes.missing.map((item) => el("li", null, item)))]
          : null,
        outcomes.extra.length
          ? [el("p", null, el("strong", null, `In your list but not in the catalog (${outcomes.extra.length}):`)),
            el("ul", null, outcomes.extra.map((item) => el("li", null, item)))]
          : null
      ];
    }
    rows.push(el("dt", null, "Student learning outcomes"), el("dd", null,
      el("span", { class: `catalog-status catalog-${outcomes.status}` }, statusText[outcomes.status]),
      outcomes.status === "differs" || outcomes.status === "empty"
        ? el("details", { class: "catalog-text" },
          el("summary", null, outcomes.status === "differs" ? "Show the differences and the catalog outcomes" : "Show the catalog outcomes"),
          outcomeDetail,
          el("p", null, el("strong", null, `Catalog outcomes (${entry.outcomes.length}):`)),
          el("ul", null, entry.outcomes.map((item) => el("li", null, item))),
          el("div", { class: "button-row" }, catalogButton("catalog-use-outcomes", "Use the catalog outcomes")))
        : null));

    /* Credits and prerequisites, for reference */
    if (result.credits.status !== "none") {
      rows.push(el("dt", null, "Credits"), el("dd", null,
        el("span", { class: `catalog-status catalog-${result.credits.status}` },
          result.credits.status === "differs" ? "Differ from the catalog. Please review." : statusText[result.credits.status]),
        " ", `Catalog: ${SCTCC.catalog.describeCredits(entry.credits, "Other")}. Enter credits under Credits, modality, dates, and requisites.`));
    }
    if (entry.prerequisites || entry.corequisites) {
      rows.push(el("dt", null, "Requisites in the catalog"), el("dd", null,
        entry.prerequisites ? el("p", null, `Prerequisites: ${entry.prerequisites}`) : null,
        entry.corequisites ? el("p", null, `Corequisites: ${entry.corequisites}`) : null));
    }

    box.appendChild(el("div", { class: "notice notice-info" },
      el("p", null, el("strong", null, `${status.code} ${entry.title}: compared with the ${label}`)),
      termNote,
      el("dl", { class: "vendor-details catalog-results" }, rows),
      el("p", { class: "editor-note" }, "The catalog can contain errors. If your text is correct, keep it; differences are listed for review in Check before saving as PDF but do not stop you from saving."),
      el("div", { class: "button-row" }, actionButton("fill-from-catalog", "Fill from the catalog…", "btn-small"))));
    box.querySelectorAll("details > summary").forEach((summary) => {
      if (openSections.has(summary.textContent)) summary.parentElement.open = true;
    });
    if (focusedAction) {
      const again = [...box.querySelectorAll("summary, button")].find((item) =>
        (item.getAttribute("data-action") || item.textContent) === focusedAction);
      if (again) again.focus({ preventScroll: true });
    }
  }

  function buildCalendar() {
    buildExcludedRows();
    buildCalendarRows(new Set());
    refreshCalendarSettings();
  }

  function statusGroup() {
    return group("editor-status", "College content status", [
      el("div", { id: "builder-status-body" }, el("p", null, "Loading college content…"))
    ]);
  }

  /* ---------- Vendor rows ---------- */

  function vendorLegend(index, name) {
    return `Tool ${index + 1}${name ? `: ${name}` : ""}`;
  }

  function buildVendorRows() {
    const container = root.querySelector("#vendor-rows");
    container.textContent = "";
    const vendors = app.getData().vendors;
    if (!vendors.length) {
      container.appendChild(note("No tools added."));
      return;
    }
    vendors.forEach((vendor, index) => {
      const base = `vendors.${index}`;
      container.appendChild(el("fieldset", { class: "field-group vendor-row" },
        el("legend", { id: `vendor-legend-${index}` }, vendorLegend(index, vendor.name)),
        field("text", `${base}.name`, "Tool or vendor name"),
        field("textarea", `${base}.purpose`, "Purpose in this course", { rows: 2 }),
        field("url", `${base}.accessibilityUrl`, "Accessibility statement web address", {
          hint: "Required. Check the box below only if the vendor has no accessibility statement."
        }),
        checkbox(`${base}.noAccessibilityStatement`, "This tool has no accessibility statement"),
        field("url", `${base}.vpatUrl`, "VPAT web address", { optionalLabel: true, hint: "Use when there is no accessibility statement." }),
        field("url", `${base}.privacyUrl`, "Data privacy policy web address", { optionalLabel: true }),
        field("select", `${base}.accountRequired`, "Student account required?", {
          choices: [["", "Choose"], ["yes", "Yes"], ["no", "No"]],
          narrow: true
        }),
        field("textarea", `${base}.dataCollected`, "Student data collected", { rows: 2, optionalLabel: true }),
        field("textarea", `${base}.alternativeAccess`, "Alternative access method", { rows: 2, optionalLabel: true }),
        field("url", `${base}.supportUrl`, "Technical support web address", { optionalLabel: true }),
        actionButton("remove-vendor", `Remove tool ${index + 1}`, "btn-danger", { "data-index": String(index) })));
    });
    populate(container);
  }

  /* ---------- Grading rows ---------- */

  function categoryLegend(index, name) {
    return `Category ${index + 1}${name ? `: ${name}` : ""}`;
  }

  function gradeLegend(index, label) {
    return `Grade ${index + 1}${label ? `: ${label}` : ""}`;
  }

  function rowName(prefix, index, name) {
    return String(name || "").trim() || `${prefix} ${index + 1}`;
  }

  function buildCategoryRows() {
    const container = root.querySelector("#category-rows");
    container.textContent = "";
    const categories = app.getData().grading.categories;
    if (!categories.length) {
      container.appendChild(note("No categories yet."));
      return;
    }
    categories.forEach((category, index) => {
      const base = `grading.categories.${index}`;
      const name = rowName("category", index, category.name);
      container.appendChild(el("fieldset", { class: "field-group category-row" },
        el("legend", { id: `category-legend-${index}` }, categoryLegend(index, category.name)),
        field("text", `${base}.name`, "Category name", { hint: "For example: Labs" }),
        el("div", { class: "field-row" },
          field("number", `${base}.count`, "Number of assignments", { narrow: true, step: "1" }),
          field("number", `${base}.pointsEach`, "Points each", { narrow: true, className: "points-only" }),
          field("number", `${base}.weight`, "Weight (%)", { narrow: true, className: "weighted-only" })),
        el("p", { class: "row-total points-only" },
          "Category total: ", el("output", { id: `category-total-${index}`, for: `${fieldId(`${base}.count`)} ${fieldId(`${base}.pointsEach`)}` }, "0"), " points"),
        field("text", `${base}.notes`, "Note shown under the category", { optionalLabel: true, hint: "For example: Taken during final exam week" }),
        el("div", { class: "button-row" },
          actionButton("move-category", "Move up", null, { "data-index": String(index), "data-direction": "-1", "aria-label": `Move up: ${name}`, disabled: index === 0 }),
          actionButton("move-category", "Move down", null, { "data-index": String(index), "data-direction": "1", "aria-label": `Move down: ${name}`, disabled: index === categories.length - 1 }),
          actionButton("remove-category", "Remove", "btn-danger", { "data-index": String(index), "aria-label": `Remove ${name}` }))));
    });
    populate(container);
  }

  function buildScaleRows() {
    const container = root.querySelector("#scale-rows");
    container.textContent = "";
    const scale = app.getData().grading.scale;
    if (!scale.length) {
      container.appendChild(note("No grades yet."));
      return;
    }
    scale.forEach((row, index) => {
      const base = `grading.scale.${index}`;
      const name = rowName("grade", index, row.label);
      container.appendChild(el("fieldset", { class: "field-group scale-row" },
        el("legend", { id: `grade-legend-${index}` }, gradeLegend(index, row.label)),
        el("div", { class: "field-row field-row-3" },
          field("text", `${base}.label`, "Grade", { narrow: true }),
          field("number", `${base}.minPercent`, "From (%)", { narrow: true }),
          field("number", `${base}.maxPercent`, "To (%)", { narrow: true })),
        el("p", { class: "row-total scale-points-only" },
          "Points: ", el("output", { id: `grade-points-${index}` }, "—")),
        el("div", { class: "button-row" },
          actionButton("remove-grade", "Remove", "btn-danger", { "data-index": String(index), "aria-label": `Remove grade ${name}` }))));
    });
    populate(container);
  }

  function summaryBlock(container, label, errors, warnings, errorTitle) {
    container.textContent = "";
    if (label) container.appendChild(el("p", { class: "grading-total" }, label));
    if (errors.length) {
      container.appendChild(el("div", { class: "notice notice-error" },
        el("p", null, el("strong", null, errorTitle || (errors.length === 1 ? "Fix before saving as PDF:" : `Fix these ${errors.length} problems before saving as PDF:`))),
        el("ul", null, errors.map((message) => el("li", null, message)))));
    }
    if (warnings.length) {
      container.appendChild(el("div", { class: "notice notice-warning" },
        el("p", null, el("strong", null, "Please check:")),
        el("ul", null, warnings.map((message) => el("li", null, message)))));
    }
  }

  /* Update totals, point ranges, and messages without rebuilding the inputs. */
  function refreshGrading() {
    const grading = app.getData().grading;
    const method = SCTCC.grading.normalizeMethod(grading.calculationMethod);
    const groupElement = root.querySelector("#editor-grading");
    groupElement.setAttribute("data-method", method);
    groupElement.setAttribute("data-points", SCTCC.grading.usesPoints(method) ? "yes" : "no");
    groupElement.setAttribute("data-weights", SCTCC.grading.usesWeights(method) ? "yes" : "no");
    groupElement.setAttribute("data-scale", grading.scaleSource === "custom" ? "custom" : "college");
    renderCollegeScaleView(method);

    grading.categories.forEach((category, index) => {
      const output = root.querySelector(`#category-total-${index}`);
      if (output) output.textContent = SCTCC.grading.formatNumber(SCTCC.grading.categoryTotal(category));
    });

    const summary = SCTCC.grading.summarizeCategories(grading);
    summaryBlock(root.querySelector("#category-summary"), summary.label, summary.errors, summary.warnings);

    const overrideWrap = root.querySelector("#weight-override-wrap");
    const weightsOff = SCTCC.grading.usesWeights(method) && summary.total !== 100;
    overrideWrap.hidden = !(weightsOff || grading.weightOverride);

    const ranges = SCTCC.grading.pointRanges(grading.scale, method === "points" ? summary.total : 0);
    grading.scale.forEach((row, index) => {
      const output = root.querySelector(`#grade-points-${index}`);
      if (!output) return;
      const range = ranges.get(index);
      output.textContent = range ? `${range.min}–${range.max}` : "—";
    });

    const scaleCheck = SCTCC.grading.validateScale(grading.scale);
    summaryBlock(root.querySelector("#scale-summary"), "", scaleCheck.errors, scaleCheck.warnings);
  }

  /* Read-only view of the college scale, shown when "Use the college grading scale" is chosen. */
  function renderCollegeScaleView(method) {
    const view = root.querySelector("#college-scale-view");
    if (!view) return;
    const scale = app.collegeGradingScale();
    const total = method === "points" ? SCTCC.grading.pointsTotal(app.getData().grading.categories) : 0;
    const ranges = SCTCC.grading.pointRanges(scale, total);
    view.textContent = "";
    view.appendChild(el("p", { class: "editor-note" },
      "The college scale is kept centrally, so your syllabus always shows the current version. To change any range, choose “Enter my own grading scale.”"));
    view.appendChild(el("ul", { class: "college-scale-list" }, SCTCC.grading.sortedScale(scale).map(({ row, index }) => {
      const range = ranges.get(index);
      return el("li", null, el("strong", null, row.label), ` ${SCTCC.grading.formatNumber(row.minPercent)}–${SCTCC.grading.formatNumber(row.maxPercent)}%`,
        range ? ` (${range.min}–${range.max} points)` : "");
    })));
    if (!app.collegeGradingScaleLoaded()) {
      view.appendChild(el("p", { class: "notice notice-warning" },
        "The college grading scale file could not be loaded, so the standard A–F scale is shown. Reload the page; if it continues, tell the builder's maintainer."));
    }
  }

  function buildGrading() {
    buildCategoryRows();
    buildScaleRows();
    refreshGrading();
  }

  /* ---------- Filling controls from data ---------- */

  function populate(scope) {
    const data = app.getData();
    const area = scope || root;
    refreshYearChoices();
    area.querySelectorAll("[data-path]").forEach((control) => {
      const value = util.getPath(data, control.getAttribute("data-path"));
      const kind = control.getAttribute("data-kind");
      if (kind === "boolean") control.checked = Boolean(value);
      else if (kind === "lines") control.value = Array.isArray(value) ? value.join("\n") : "";
      else if (kind === "number") control.value = value || value === 0 ? String(value) : "";
      else control.value = value === null || value === undefined ? "" : String(value);
    });
    area.querySelectorAll("[data-kind='checkbox-group']").forEach((box) => {
      const values = util.getPath(data, box.getAttribute("data-group"));
      box.checked = Array.isArray(values) && values.includes(box.value);
    });
    area.querySelectorAll("[data-time-picker]").forEach((picker) => {
      showTime(picker, util.getPath(data, picker.getAttribute("data-time-picker")));
    });
    if (!scope) {
      buildOfficeHoursRows();
      refreshModalityFields();
      buildVendorRows();
      buildExtraRows();
      buildGrading();
      buildCalendar();
      refreshCollegeDates();
      refreshCalendarDates();
      refreshCatalog();
      refreshAiPractices();
      refreshSampleWording();
      updatePhotoStatus();
    }
  }

  function updatePhotoStatus() {
    const data = app.getData();
    const status = root.querySelector("#photo-status");
    const removeButton = root.querySelector("[data-action='remove-photo']");
    const hasUpload = Boolean(data.instructor.photoData);
    status.textContent = hasUpload ? "An uploaded photo is saved with this syllabus." : "";
    removeButton.hidden = !hasUpload;
  }

  /* ---------- Messages ---------- */

  function showMessages(kind, title, lines) {
    const box = root.querySelector("#data-messages");
    box.textContent = "";
    if (!title) return;
    box.appendChild(el("div", { class: `notice notice-${kind}` },
      el("p", null, el("strong", null, title)),
      lines && lines.length ? el("ul", null, lines.map((line) => el("li", null, line))) : null));
  }

  /* Open the editor at the field for a data path (used by "Go to field"). */
  const FOCUS_FALLBACK = {
    "instructor.officeHoursBlocks": "add-office-hours",
    "grading.categories": "add-category",
    "grading.scale": "add-grade"
  };

  function focusField(path) {
    app.showEditor();
    const groupId = SCTCC.validation.groupForPath(path);
    if (groupId) root.querySelector(`#${groupId}`).open = true;
    const row = /^calendar\.entries\.(\d+)\./.exec(path);
    if (row) {
      const details = root.querySelector(`details.calendar-row[data-index="${row[1]}"]`);
      if (details) details.open = true;
    }
    let target = document.getElementById(fieldId(path))
      || root.querySelector(`[data-group="${path}"]`)
      || (FOCUS_FALLBACK[path] ? document.getElementById(FOCUS_FALLBACK[path]) : null);
    if (!target && groupId) target = root.querySelector(`#${groupId} > summary`);
    if (!target) return;
    target.scrollIntoView({ block: "center" });
    target.focus({ preventScroll: true });
  }

  function setFileStatus(fileName, unsaved) {
    const status = root && root.querySelector("#file-status");
    if (!status) return;
    if (!fileName) {
      status.textContent = unsaved ? "Unsaved changes — not saved to a file yet." : "New syllabus — not saved yet.";
    } else {
      status.textContent = unsaved ? `${fileName} — unsaved changes` : `${fileName} — all changes saved`;
    }
    status.classList.toggle("is-unsaved", Boolean(unsaved));
  }

  function describeSaveMethod() {
    const note = root.querySelector("#save-method-note");
    note.textContent = SCTCC.files.supportsFilePicker()
      ? "Save asks where to put the file the first time; after that, Save (or Ctrl+S) updates the same file. To use OneDrive, choose your OneDrive folder in the Save dialog."
      : "This browser saves by downloading the file to your Downloads folder. Move it to your own folder or OneDrive afterward. Chrome or Edge can save straight to a folder you choose.";
  }

  /* ---------- Events ---------- */

  function readControl(control) {
    const kind = control.getAttribute("data-kind");
    if (kind === "boolean") return control.checked;
    if (kind === "lines") return control.value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    if (kind === "number") {
      if (control.value.trim() === "") return 0;
      const number = Number(control.value);
      return Number.isFinite(number) ? number : undefined;
    }
    return control.value;
  }

  function handleInput(event) {
    const control = event.target;
    const data = app.getData();

    if (control.getAttribute("data-kind") === "time-part") {
      const path = control.getAttribute("data-time-path");
      util.setPath(data, path, readTime(control.closest("[data-time-picker]")));
      if (/^course\.(meetingPattern|labPattern)\./.test(path)) refreshModalityFields();
      app.dataChanged();
      return;
    }

    if (control.getAttribute("data-kind") === "checkbox-group") {
      const path = control.getAttribute("data-group");
      const chosen = Array.from(root.querySelectorAll(`[data-group='${path}']`))
        .filter((box) => box.checked)
        .map((box) => box.value);
      util.setPath(data, path, chosen);
      if (path === "course.meetingPattern.days" || path === "course.labPattern.days") {
        data.course.meetingPattern.meetingsPerWeek = data.course.meetingPattern.days.length;
        refreshCalendarLabels();
        refreshCalendarDates();
        refreshCalendarSettings();
        refreshModalityFields();
      }
      if (path.startsWith("calendar.")) refreshCalendarSettings();
      app.dataChanged();
      return;
    }

    const path = control.getAttribute("data-path");
    if (!path) return;
    let value = readControl(control);
    if (value === undefined) return;
    /* "ITEC 1230" typed in the prefix box: put the number in its own box. */
    if (path === "course.prefix") {
      const both = String(value).trim().match(/^([A-Za-z]{3,4})\s*-?\s*(\d{4}[A-Za-z]?)$/);
      if (both) {
        value = both[1].toUpperCase();
        control.value = value;
        data.course.number = both[2].toUpperCase();
        const numberBox = root.querySelector("#f-course-number");
        if (numberBox) numberBox.value = data.course.number;
        announce(`Course prefix ${value}, number ${data.course.number}.`);
      }
    }
    util.setPath(data, path, value);

    const vendorName = /^vendors\.(\d+)\.name$/.exec(path);
    if (vendorName) {
      const legend = root.querySelector(`#vendor-legend-${vendorName[1]}`);
      if (legend) legend.textContent = vendorLegend(Number(vendorName[1]), value);
    }
    const extraTitle = /^policies\.additionalSections\.(\d+)\.title$/.exec(path);
    if (extraTitle) {
      const legend = root.querySelector(`#extra-legend-${extraTitle[1]}`);
      if (legend) legend.textContent = extraLegend(Number(extraTitle[1]), value.trim());
    }
    const categoryName = /^grading\.categories\.(\d+)\.name$/.exec(path);
    if (categoryName) {
      const legend = root.querySelector(`#category-legend-${categoryName[1]}`);
      if (legend) legend.textContent = categoryLegend(Number(categoryName[1]), value);
    }
    const gradeLabel = /^grading\.scale\.(\d+)\.label$/.exec(path);
    if (gradeLabel) {
      const legend = root.querySelector(`#grade-legend-${gradeLabel[1]}`);
      if (legend) legend.textContent = gradeLegend(Number(gradeLabel[1]), value);
    }
    if (path === "grading.scaleSource") {
      /* Keep the instructor's own scale while the college scale is shown, so switching back restores it. */
      if (value === "college") {
        data.grading.customScale = data.grading.scale.map((row) => Object.assign({}, row));
        data.grading.scale = app.collegeGradingScale();
      } else if (data.grading.customScale && data.grading.customScale.length) {
        data.grading.scale = data.grading.customScale.map((row) => Object.assign({}, row));
      } else {
        data.grading.scale = app.collegeGradingScale();
      }
      buildScaleRows();
      announce(value === "college" ? "Using the college grading scale." : "You can now edit your own grading scale.");
    }
    if (path === "course.modality" || path === "course.onlineFormat") {
      matchCalendarLayout(data);
      refreshModalityFields();
    }
    if (/^course\.(modality|onlineFormat|separateLab)$/.test(path)) {
      refreshModalityFields();
      refreshCalendarDates();
      refreshCalendarSettings();
      refreshCalendarLabels();
    }
    if (path.startsWith("grading.")) refreshGrading();
    if (/^course\.(term|year|startDate|endDate)$/.test(path)) refreshCollegeDates();
    if (/^course\.(prefix|number|term|year|catalogId|description|outcomes|credits\.)/.test(path)) refreshCatalog();
    if (/^course\.(startDate|endDate)$/.test(path)) refreshCalendarDates();
    if (path === "calendar.meetingsPerWeek") util.setPath(data, path, Number(value) || 0);
    if (path.startsWith("calendar.entries.")) {
      if (/\.(noClass|date)$/.test(path)) {
        SCTCC.calendar.renumber(data.calendar.entries, SCTCC.calendar.resolveSettings(data));
      }
      refreshCalendarLabels();
    } else if (path.startsWith("calendar.")) {
      refreshCalendarSettings();
    }
    app.dataChanged();
  }

  function handlePhotoUpload(input) {
    const file = input.files && input.files[0];
    if (!file) return;
    const maxBytes = SCTCC.config.maxPhotoBytes;
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)) {
      showMessages("error", "That photo is not a PNG, JPEG, or WebP image.");
      input.value = "";
      return;
    }
    if (file.size > maxBytes) {
      showMessages("error", `That photo is ${Math.round(file.size / 1024)} KB. Please use an image of ${Math.round(maxBytes / 1024)} KB or smaller.`,
        ["Tip: resize it to about 400 pixels wide before uploading."]);
      input.value = "";
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const data = app.getData();
      data.instructor.photoData = String(reader.result);
      data.optionalSections.instructorPhoto = true;
      populate(root.querySelector("#editor-instructor"));
      updatePhotoStatus();
      showMessages("info", "Photo added and “Include my photo” turned on.");
      app.dataChanged();
      input.value = "";
    };
    reader.onerror = () => showMessages("error", "The photo could not be read.");
    reader.readAsDataURL(file);
  }

  function openData(data, title, warnings, options) {
    app.replaceData(data, options);
    populate();
    showMessages(warnings && warnings.length ? "warning" : "info", title, warnings);
    announce(title);
  }

  /* Ask before throwing away unsaved work. */
  function okToDiscard(actionText) {
    if (!app.hasUnsavedChanges()) return true;
    return window.confirm(`You have unsaved changes. ${actionText} anyway?\n\nChoose Cancel, then Save, to keep your changes.`);
  }

  function finishOpen(read) {
    if (read.cancelled) return;
    if (!read.ok) {
      showMessages("error", "The file could not be opened.", [read.error]);
      announce("The file could not be opened.");
      return;
    }
    const result = SCTCC.validateSyllabusData(read.value, { currentContentVersion: app.contentVersion(), contentHistory: app.contentHistory() });
    if (!result.ok) {
      showMessages("error", "The file could not be opened.", result.errors);
      announce("The file could not be opened.");
      return;
    }
    SCTCC.files.setCurrentFile(read.handle);
    rememberFileTerm(result.data, read.fileName);
    const warnings = result.warnings.slice();
    const oldCalendar = calendarFromEarlierTerm(result.data);
    if (oldCalendar) warnings.push(oldCalendar);
    openData(result.data, `Opened ${read.fileName}.`, warnings, { fileName: read.fileName });
  }

  /*
   * The term held by the file that Save would update. If the syllabus is moved to another
   * term, Save asks for a new file instead of replacing the earlier term's syllabus.
   */
  let fileTerm = null;

  function rememberFileTerm(data, fileName) {
    const { term, year, startDate } = data.course;
    fileTerm = { term, year, startDate, fileName };
  }

  function movedToAnotherTerm(data) {
    if (!fileTerm || !SCTCC.files.hasCurrentFile()) return false;
    const { term, year, startDate } = data.course;
    const changed = (before, now) => Boolean(before && now && before !== now);
    if (changed(fileTerm.term, term) || changed(fileTerm.year, year)) return true;
    const before = util.parseISODate(fileTerm.startDate);
    const now = util.parseISODate(startDate);
    return Boolean(before && now && Math.abs(now - before) > 30 * 24 * 60 * 60 * 1000);
  }

  /*
   * Start next term from the open syllabus: a new, unsaved syllabus with the same content
   * and without the old term and dates. The file it came from is not touched. The calendar
   * rows keep their dates, because Shift dates and Reuse work from them.
   */
  function startNextTerm() {
    if (app.isBlank()) {
      showMessages("info", "Open last term’s syllabus first.", ["Choose Open a saved syllabus, then choose Start next term from this syllabus."]);
      announce("Open last term’s syllabus first.");
      return;
    }
    const source = app.fileName();
    const unsaved = app.hasUnsavedChanges();
    const question = ["Start next term from this syllabus?",
      "You get a copy with everything except the term, year, and course dates."];
    if (source) question.push(`${source} stays as you last saved it.`);
    if (unsaved) {
      question.push(source
        ? `You have changes that are not saved in ${source}. They will be in the new copy only. To keep them in ${source} too, choose Cancel, then Save.`
        : "This syllabus has not been saved to a file. To keep a copy with its current dates, choose Cancel, then Save.");
    }
    if (!window.confirm(question.join("\n\n"))) return;

    const data = JSON.parse(JSON.stringify(app.getData()));
    data.meta.id = SCTCC.createEmptySyllabusData().meta.id;
    data.meta.lastRevised = "";
    ["term", "year", "startDate", "endDate", "dropDate", "withdrawalDate", "catalogId"].forEach((key) => { data.course[key] = ""; });
    const lines = [
      "Course: choose the new term and year.",
      "Credits, modality, dates, and requisites: click Fill in these dates, and check the meeting days, times, and room."
    ];
    if (data.calendar.entries.length) {
      lines.push("Course calendar: it still has the old dates. Choose Shift dates… (moves every date by the same number of days), or open the calendar workspace and use Reuse last term’s schedule… (lays the topics onto the new term’s class days).");
    }
    lines.push("Look for old dates in text you typed, such as your course log-in requirement and policies.");
    lines.push("Save syllabus asks for a new file.");
    openImported(data, source ? `This is now a new syllabus, copied from ${source}. Next steps:` : "This is now a new syllabus for next term. Next steps:", lines);
  }

  /* A saved syllabus whose calendar dates are all in the past: point to Start next term. */
  function calendarFromEarlierTerm(data) {
    const dates = data.calendar.entries.map((entry) => entry.date).filter((date) => util.parseISODate(date)).sort();
    if (!dates.length) return "";
    const today = new Date();
    const todayISO = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
    if (dates[dates.length - 1] >= todayISO) return "";
    const term = [data.course.term, data.course.year].filter(Boolean).join(" ");
    return `The course calendar is from an earlier term${term ? ` (${term})` : ""}: its last date is ${util.formatDate(dates[dates.length - 1], "long")}. ` +
      "To use it for a new term, choose Start next term from this syllabus. This file stays as it is, and the next steps are listed for you.";
  }

  async function handleOpen() {
    if (!okToDiscard("Open another file")) return;
    if (SCTCC.files.supportsFilePicker()) {
      finishOpen(await SCTCC.files.openWithPicker());
    } else {
      importInput.click();
    }
  }

  async function handleSave(saveAs) {
    if (app.hasUnsavedChanges() === false && !saveAs && SCTCC.files.hasCurrentFile()) {
      showMessages("info", "All changes are already saved.");
      announce("All changes are already saved.");
      return;
    }
    const data = app.getData();
    const earlierFile = movedToAnotherTerm(data) ? fileTerm.fileName : "";
    const askWhere = saveAs || Boolean(earlierFile);
    if (earlierFile && !saveAs) {
      const lines = [`Choose a name for the new term’s file, so ${earlierFile} is kept. If you were only correcting the dates, choose ${earlierFile} to replace it.`];
      showMessages("info", `This syllabus has moved to another term since it was saved as ${earlierFile}.`, lines);
    }
    const result = askWhere
      ? await SCTCC.files.saveAs(data, app.contentVersion(), app.suggestedFileName())
      : await SCTCC.files.save(data, app.contentVersion(), app.suggestedFileName());
    if (result.cancelled) return;
    if (!result.ok) {
      showMessages("error", "Not saved.", [result.message]);
      announce("Not saved.");
      return;
    }
    app.markSaved(result.fileName);
    rememberFileTerm(data, result.fileName);
    if (result.method === "download") {
      showMessages("info", `Downloaded ${result.fileName}.`,
        ["Move it from your Downloads folder to your own folder or OneDrive. To keep editing later, use Open a saved syllabus and choose that file."]);
      announce(`Downloaded ${result.fileName}.`);
    } else {
      const kept = earlierFile && earlierFile !== result.fileName ? [`${earlierFile} was not changed.`] : [];
      showMessages("info", `Saved ${result.fileName}.`, kept);
      announce(`Saved ${result.fileName}.`);
    }
  }

  function handleAction(action, button) {
    const data = app.getData();
    switch (action) {
      case "save":
        handleSave(false);
        break;

      case "revised-today": {
        const input = root.querySelector("#f-meta-lastRevised");
        input.value = todayIso();
        input.dispatchEvent(new Event("input", { bubbles: true }));
        announce("Last revised set to today.");
        break;
      }

      case "save-as":
        handleSave(true);
        break;

      case "open":
        handleOpen();
        break;

      case "next-term":
        startNextTerm();
        break;

      case "import-docx":
        if (!okToDiscard("Import a previous syllabus")) return;
        SCTCC.startScreen.chooseWordFile();
        break;

      case "start-over":
        if (!okToDiscard("Start over")) return;
        SCTCC.startScreen.show();
        break;

      case "add-office-hours": {
        data.instructor.officeHoursBlocks.push({ days: [], startTime: "", endTime: "", location: "" });
        buildOfficeHoursRows();
        app.dataChanged();
        const index = data.instructor.officeHoursBlocks.length - 1;
        const first = root.querySelector(`[data-group="instructor.officeHoursBlocks.${index}.days"]`);
        if (first) first.focus();
        announce(`Added office hours ${index + 1}.`);
        break;
      }

      case "remove-office-hours": {
        const index = Number(button.getAttribute("data-index"));
        data.instructor.officeHoursBlocks.splice(index, 1);
        buildOfficeHoursRows();
        app.dataChanged();
        root.querySelector("#add-office-hours").focus();
        announce("Office hours removed.");
        break;
      }

      case "add-extra": {
        data.policies.additionalSections.push({ title: "", text: "" });
        buildExtraRows();
        app.dataChanged();
        const index = data.policies.additionalSections.length - 1;
        root.querySelector(`#${fieldId(`policies.additionalSections.${index}.title`)}`).focus();
        announce(`Added section ${index + 1}.`);
        break;
      }

      case "remove-extra": {
        const index = Number(button.getAttribute("data-index"));
        const section = data.policies.additionalSections[index];
        if (section && (section.title.trim() || section.text.trim()) && !window.confirm(`Remove the section “${section.title.trim() || `section ${index + 1}`}”?`)) return;
        data.policies.additionalSections.splice(index, 1);
        buildExtraRows();
        app.dataChanged();
        root.querySelector("#add-extra").focus();
        announce("Section removed.");
        break;
      }

      case "move-extra": {
        const index = Number(button.getAttribute("data-index"));
        const direction = Number(button.getAttribute("data-direction"));
        const list = data.policies.additionalSections;
        const target = index + direction;
        if (target < 0 || target >= list.length) return;
        [list[index], list[target]] = [list[target], list[index]];
        buildExtraRows();
        app.dataChanged();
        const same = root.querySelector(`[data-action='move-extra'][data-index='${target}'][data-direction='${direction}']`);
        const other = root.querySelector(`[data-action='move-extra'][data-index='${target}'][data-direction='${-direction}']`);
        (same && !same.disabled ? same : other).focus();
        announce(`Moved to position ${target + 1} of ${list.length}.`);
        break;
      }

      case "new":
        if (!okToDiscard("Start a new syllabus")) return;
        SCTCC.files.setCurrentFile(null);
        openData(SCTCC.createEmptySyllabusData(), "Started a new, blank syllabus.");
        break;

      case "sample": {
        if (!okToDiscard("Load the sample course")) return;
        const result = SCTCC.validateSyllabusData(window.SCTCC_SAMPLE_DATA || {}, { newId: true });
        if (!result.ok) {
          showMessages("error", "The sample course could not be loaded.", result.errors);
          return;
        }
        SCTCC.files.setCurrentFile(null);
        openData(result.data, "Loaded the sample course. It is not saved unless you save it.", [], { dirty: true });
        break;
      }

      case "reset": {
        if (!window.confirm("Clear every field in this syllabus?\n\nYour saved file is not changed unless you save afterward.")) return;
        const blank = SCTCC.createEmptySyllabusData();
        blank.meta.id = data.meta.id;
        app.replaceData(blank, { fileName: "", dirty: false });
        SCTCC.files.setCurrentFile(null);
        populate();
        showMessages("info", "Cleared this syllabus. Your saved file was not changed.");
        announce("Cleared this syllabus.");
        break;
      }

      case "add-vendor": {
        data.vendors.push(SCTCC.createEmptyVendor());
        buildVendorRows();
        app.dataChanged();
        const index = data.vendors.length - 1;
        const first = root.querySelector(`#${fieldId(`vendors.${index}.name`)}`);
        if (first) first.focus();
        announce(`Added tool ${index + 1}.`);
        break;
      }

      case "remove-vendor": {
        const index = Number(button.getAttribute("data-index"));
        const name = data.vendors[index] && data.vendors[index].name;
        if (name && !window.confirm(`Remove “${name}” from the tools list?`)) return;
        data.vendors.splice(index, 1);
        buildVendorRows();
        app.dataChanged();
        root.querySelector("#add-vendor").focus();
        announce(`Removed tool ${index + 1}.`);
        break;
      }

      case "add-category": {
        data.grading.categories.push({ name: "", count: 1, pointsEach: 0, weight: 0, notes: "" });
        buildCategoryRows();
        refreshGrading();
        app.dataChanged();
        const index = data.grading.categories.length - 1;
        root.querySelector(`#${fieldId(`grading.categories.${index}.name`)}`).focus();
        announce(`Added category ${index + 1}.`);
        break;
      }

      case "remove-category": {
        const index = Number(button.getAttribute("data-index"));
        const name = rowName("category", index, data.grading.categories[index] && data.grading.categories[index].name);
        if (data.grading.categories[index] && data.grading.categories[index].name.trim()
          && !window.confirm(`Remove the “${name}” category?`)) return;
        data.grading.categories.splice(index, 1);
        buildCategoryRows();
        refreshGrading();
        app.dataChanged();
        root.querySelector("#add-category").focus();
        announce(`Removed ${name}.`);
        break;
      }

      case "move-category": {
        const index = Number(button.getAttribute("data-index"));
        const direction = Number(button.getAttribute("data-direction"));
        const target = index + direction;
        const list = data.grading.categories;
        if (target < 0 || target >= list.length) return;
        [list[index], list[target]] = [list[target], list[index]];
        buildCategoryRows();
        refreshGrading();
        app.dataChanged();
        const name = rowName("category", target, list[target].name);
        const same = root.querySelector(`[data-action='move-category'][data-index='${target}'][data-direction='${direction}']`);
        const other = root.querySelector(`[data-action='move-category'][data-index='${target}'][data-direction='${-direction}']`);
        (same && !same.disabled ? same : other).focus();
        announce(`Moved ${name} to position ${target + 1} of ${list.length}.`);
        break;
      }

      case "add-grade": {
        data.grading.scale.push({ label: "", minPercent: 0, maxPercent: 0 });
        buildScaleRows();
        refreshGrading();
        app.dataChanged();
        const index = data.grading.scale.length - 1;
        root.querySelector(`#${fieldId(`grading.scale.${index}.label`)}`).focus();
        announce(`Added grade ${index + 1}.`);
        break;
      }

      case "remove-grade": {
        const index = Number(button.getAttribute("data-index"));
        const name = rowName("grade", index, data.grading.scale[index] && data.grading.scale[index].label);
        data.grading.scale.splice(index, 1);
        buildScaleRows();
        refreshGrading();
        app.dataChanged();
        root.querySelector("#add-grade").focus();
        announce(`Removed grade ${name}.`);
        break;
      }

      case "scale-default":
      case "scale-plusminus": {
        const plusMinus = action === "scale-plusminus";
        if (!window.confirm(`Replace your grading scale with ${plusMinus ? "the plus/minus sample" : "the college grading scale"}?`)) return;
        data.grading.scale = plusMinus ? SCTCC.grading.plusMinusSampleScale() : app.collegeGradingScale();
        buildScaleRows();
        refreshGrading();
        app.dataChanged();
        button.focus();
        const message = plusMinus
          ? "Plus/minus sample scale added. These cutoffs are only a starting point; confirm them for your program."
          : "Started from the college grading scale. Change any range you need.";
        root.querySelector("#scale-summary").prepend(el("p", { class: "notice notice-info" }, message));
        announce(message);
        break;
      }

      case "calendar-workspace": {
        const how = SCTCC.calendarBridge.openWindow();
        if (how === "embedded") announce("Your browser blocked a new window, so the calendar workspace opened full screen here.");
        else announce(how === "focused" ? "Switched to the calendar workspace window." : "The calendar workspace opened in a new window.");
        break;
      }

      case "calendar-workspace-here": {
        SCTCC.calendarBridge.openEmbedded();
        break;
      }

      case "calendar-shift-dates": {
        const how = SCTCC.calendarBridge.openWindow("shift");
        announce(how === "embedded"
          ? "The calendar workspace opened full screen here with Shift dates."
          : "Shift dates opened in the calendar workspace window.");
        break;
      }

      case "run-check": {
        const result = app.runChecks();
        SCTCC.printCheck.renderFindings(root.querySelector("#check-results"), result, 3);
        announce(result.errors.length
          ? `${result.errors.length} problem${result.errors.length === 1 ? "" : "s"} to fix, ${result.warnings.length} to review.`
          : `Ready to print. ${result.warnings.length} item${result.warnings.length === 1 ? "" : "s"} to review.`);
        break;
      }

      case "use-ai-practice": {
        const picked = root.querySelector("input[name='ai-practice']:checked");
        const practice = picked && app.aiPractices().find((item) => item.id === picked.value);
        if (!practice) {
          announce("Choose a practice first.");
          const first = root.querySelector("input[name='ai-practice']");
          if (first) first.focus();
          return;
        }
        if (String(data.policies.aiPolicy || "").trim()
          && !window.confirm(`Replace your Course AI Policy with the ${practice.name} wording? You can still edit it afterward.`)) return;
        data.policies.aiPolicy = practice.text;
        const box = root.querySelector("#f-policies-aiPolicy");
        if (box) box.value = practice.text;
        app.dataChanged();
        focusField("policies.aiPolicy");
        announce(`Used the ${practice.name} wording in your Course AI Policy. You can edit it.`);
        break;
      }

      case "use-sample":
        applySampleWording(button.getAttribute("data-sample-path"));
        break;

      case "fill-from-catalog":
        SCTCC.catalogFill.open();
        break;

      case "catalog-use-description":
      case "catalog-use-outcomes": {
        const status = SCTCC.catalog.status(data.course, app.catalogIndex());
        if (status.state !== "ready") return;
        const isDescription = action === "catalog-use-description";
        const path = isDescription ? "course.description" : "course.outcomes";
        const current = isDescription ? String(data.course.description || "").trim() : (data.course.outcomes || []).filter((item) => String(item).trim()).length;
        if (current && !window.confirm(isDescription
          ? `Replace your course description with the ${status.entry.label} wording? You can still edit it afterward.`
          : `Replace your student learning outcomes with the ${status.entry.label} outcomes? You can still edit them afterward.`)) return;
        if (isDescription) data.course.description = status.catalogCourse.description;
        else data.course.outcomes = status.catalogCourse.outcomes.slice();
        populate(root.querySelector("#editor-description"));
        refreshCatalog();
        app.dataChanged();
        focusField(path);
        announce(isDescription ? `Used the ${status.entry.label} course description. You can edit it.` : `Used the ${status.entry.label} outcomes. You can edit them.`);
        break;
      }

      case "fill-college-dates": {
        const term = currentTerm();
        if (!term) return;
        const course = data.course;
        const updates = {
          startDate: term.startDate,
          endDate: term.endDate,
          dropDate: term.lastDayToDrop,
          withdrawalDate: term.lastDayToWithdraw
        };
        const changes = Object.entries(updates).filter(([key, value]) => value && course[key] && course[key] !== value);
        if (changes.length && !window.confirm("Replace the dates you entered with the college dates for this term?")) return;
        Object.entries(updates).forEach(([key, value]) => { if (value) course[key] = value; });
        populate(root.querySelector("#editor-schedule"));
        refreshCollegeDates();
        refreshCalendarDates();
        refreshCalendarSettings();
        app.dataChanged();
        const fill = root.querySelector("#fill-college-dates");
        if (fill) fill.focus();
        announce(`Filled in the college dates for ${term.term} ${term.year}.`);
        break;
      }

      case "add-college-closures": {
        const term = currentTerm();
        const summary = root.querySelector("#calendar-settings-summary");
        if (!term) {
          const course = data.course;
          const message = course.term && course.year
            ? `The college calendar has no dates for ${course.term} ${course.year} yet.`
            : "Choose the term and year under Course first.";
          summary.prepend(el("p", { class: "notice notice-warning" }, message));
          announce(message);
          return;
        }
        const added = SCTCC.calendar.addTermClosures(data.calendar, term);
        buildExcludedRows();
        refreshCalendarSettings();
        app.dataChanged();
        const message = added
          ? `Added ${added} college no-class date${added === 1 ? "" : "s"} for ${term.term} ${term.year}.${data.calendar.entries.length ? " Generate the calendar again to update the rows." : ""}`
          : `The college no-class dates for ${term.term} ${term.year} are already listed.`;
        root.querySelector("#calendar-settings-summary").prepend(el("p", { class: "notice notice-info" }, message));
        root.querySelector("#add-college-closures").focus();
        announce(message);
        break;
      }

      case "add-excluded": {
        data.calendar.excludedDates.push({ date: "", label: "" });
        buildExcludedRows();
        app.dataChanged();
        const index = data.calendar.excludedDates.length - 1;
        root.querySelector(`#${fieldId(`calendar.excludedDates.${index}.date`)}`).focus();
        announce(`Added no-class date ${index + 1}.`);
        break;
      }

      case "remove-excluded": {
        const index = Number(button.getAttribute("data-index"));
        data.calendar.excludedDates.splice(index, 1);
        buildExcludedRows();
        refreshCalendarSettings();
        app.dataChanged();
        root.querySelector("#add-excluded").focus();
        announce("Removed the no-class date. Generate the calendar again to update the rows.");
        break;
      }

      case "calendar-generate": {
        const settingsCheck = SCTCC.calendar.checkSettings(SCTCC.calendar.resolveSettings(data));
        if (settingsCheck.errors.length) {
          refreshCalendarSettings();
          const box = root.querySelector("#calendar-settings-summary .notice");
          if (box) {
            box.setAttribute("tabindex", "-1");
            box.focus();
          }
          announce("The calendar was not generated. Fix the settings first.");
          return;
        }
        if (data.calendar.entries.length && !window.confirm("Generate the calendar again?\n\nTopics, readings, due items, and notes stay with their dates. Rows whose dates are no longer class days are kept as unscheduled rows if they have content.")) return;
        const result = SCTCC.calendar.generate(data);
        data.calendar.entries = result.entries;
        buildCalendarRows(new Set());
        refreshCalendarSettings();
        app.dataChanged();
        summaryBlock(root.querySelector("#calendar-settings-summary"), result.summary, [], result.warnings);
        root.querySelector("#calendar-rows-heading").focus();
        announce(result.summary);
        break;
      }

      case "calendar-add-row": {
        data.calendar.entries.push(SCTCC.calendar.blankRow({ manual: true }));
        SCTCC.calendar.renumber(data.calendar.entries, SCTCC.calendar.resolveSettings(data));
        const index = data.calendar.entries.length - 1;
        buildCalendarRows(new Set([index]));
        app.dataChanged();
        root.querySelector(`#${fieldId(`calendar.entries.${index}.date`)}`).focus();
        announce("Added an unscheduled row at the end of the calendar.");
        break;
      }

      case "calendar-move": {
        const index = Number(button.getAttribute("data-index"));
        const direction = Number(button.getAttribute("data-direction"));
        const target = index + direction;
        if (!SCTCC.calendar.swapContent(data.calendar.entries, index, target)) return;
        buildCalendarRows(new Set([target]));
        app.dataChanged();
        const same = root.querySelector(`[data-action='calendar-move'][data-index='${target}'][data-direction='${direction}']`);
        const other = root.querySelector(`[data-action='calendar-move'][data-index='${target}'][data-direction='${-direction}']`);
        (same && !same.disabled ? same : other).focus();
        announce(`Moved the topic to ${calendarRowLabel(data.calendar.entries[target])}.`);
        break;
      }

      case "calendar-shift": {
        const index = Number(button.getAttribute("data-index"));
        const result = SCTCC.calendar.shiftContentLater(data, index);
        SCTCC.calendar.renumber(data.calendar.entries, SCTCC.calendar.resolveSettings(data));
        buildCalendarRows(new Set([index]));
        app.dataChanged();
        const again = root.querySelector(`[data-action='calendar-shift'][data-index='${index}']`);
        if (again) again.focus();
        const moved = result.session === "lab" ? "Lab topics shifted one lab later." : (result.session === "lecture" ? "Lecture topics shifted one lecture later." : "Topics shifted one class later.");
        announce(result.overflow
          ? `${moved} The last topic moved to a new unscheduled row at the end.`
          : `${moved} This row is now empty.`);
        break;
      }

      case "calendar-remove": {
        const index = Number(button.getAttribute("data-index"));
        const row = data.calendar.entries[index];
        if (SCTCC.calendar.hasContent(row) && !window.confirm(`Remove the row “${calendarRowLabel(row)}”?`)) return;
        data.calendar.entries.splice(index, 1);
        SCTCC.calendar.renumber(data.calendar.entries, SCTCC.calendar.resolveSettings(data));
        buildCalendarRows();
        app.dataChanged();
        const next = root.querySelector(`#calendar-summary-${Math.min(index, data.calendar.entries.length - 1)}`);
        (next || root.querySelector("#calendar-generate")).focus();
        announce("Removed the calendar row.");
        break;
      }

      case "calendar-clear": {
        if (!data.calendar.entries.length) return;
        if (!window.confirm("Remove every calendar row, including topics and notes?")) return;
        data.calendar.entries = [];
        buildCalendarRows(new Set());
        app.dataChanged();
        root.querySelector("#calendar-generate").focus();
        announce("Removed all calendar rows.");
        break;
      }

      case "calendar-export": {
        if (!data.calendar.entries.length) {
          announce("There are no calendar rows to export.");
          return;
        }
        SCTCC.files.exportText(SCTCC.calendar.toCsv(data), `${app.suggestedFileName().replace(/-Syllabus$/, "")}-Calendar.csv`,
          "Spreadsheet (CSV)", "text/csv", ".csv").then((result) => {
          if (result.ok) {
            showMessages("info", `Exported ${result.fileName}.`, ["It opens in Excel or Google Sheets."]);
            announce(`Exported ${result.fileName}.`);
          } else if (!result.cancelled) {
            showMessages("error", "The calendar was not exported.", [result.message]);
          }
        });
        break;
      }

      case "remove-photo":
        data.instructor.photoData = "";
        updatePhotoStatus();
        app.dataChanged();
        root.querySelector("#photo-upload").focus();
        announce("Uploaded photo removed.");
        break;

      default:
        break;
    }
  }

  /* ---------- Setup ---------- */

  function init(appInterface) {
    app = appInterface;
    root = document.getElementById("editor-body");
    root.textContent = "";
    root.appendChild(el("form", { id: "syllabus-editor", class: "editor-form", novalidate: true },
      dataGroup(),
      checkGroup(),
      courseGroup(),
      instructorGroup(),
      scheduleGroup(),
      descriptionGroup(),
      firstWeekGroup(),
      materialsGroup(),
      collegePoliciesGroup(),
      policiesGroup(),
      vendorsGroup(),
      gradingGroup(),
      calendarGroup(),
      statusGroup()));

    updateSectionNumbers(); /* the preview may already be numbered */

    const form = root.querySelector("#syllabus-editor");
    form.addEventListener("submit", (event) => event.preventDefault());
    /* Opening the year list after midnight on January 1 shows the new years. */
    form.addEventListener("focusin", (event) => { if (event.target.id === "f-course-year") refreshYearChoices(); });
    /* Open the end, drop and withdraw date pickers on a month near the begin date. */
    form.addEventListener("pointerdown", (event) => primeDatePicker(event.target));
    form.addEventListener("keydown", (event) => {
      if (event.altKey && event.key === "ArrowDown") primeDatePicker(event.target);
    });
    form.addEventListener("focusout", (event) => clearDatePickerHint(event.target));
    form.addEventListener("input", (event) => {
      if (event.target.dataset && event.target.dataset.pickerHint) delete event.target.dataset.pickerHint;
      if (event.target.type === "file" || event.target.id === "saved-list") return;
      handleInput(event);
    });
    form.addEventListener("change", (event) => {
      const target = event.target;
      if (target.id === "photo-upload") handlePhotoUpload(target);
      else if (target.id === "import-file") {
        SCTCC.files.readChosenFile(target.files && target.files[0]).then((read) => {
          importInput.value = "";
          finishOpen(read);
        });
      }
    });
    form.addEventListener("click", (event) => {
      const go = event.target.closest("[data-go-path]");
      if (go) {
        focusField(go.getAttribute("data-go-path"));
        return;
      }
      const button = event.target.closest("[data-action]");
      if (button) handleAction(button.getAttribute("data-action"), button);
    });

    /* Ctrl+S / Cmd+S saves to the instructor's file instead of saving the web page. */
    document.addEventListener("keydown", (event) => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "s") {
        if (document.body.getAttribute("data-mode") !== "instructor") return;
        event.preventDefault();
        handleSave(event.shiftKey);
      }
    });

    populate();
    describeSaveMethod();
    SCTCC.printCheck.setGoTo(focusField);
  }

  /* Used by the start screen and the toolbar. */
  function startBlank() {
    SCTCC.files.setCurrentFile(null);
    openData(SCTCC.createEmptySyllabusData(), "Started a new, blank syllabus.");
  }

  function loadSample(options) {
    const fromLink = Boolean(options && options.fromLink);
    const result = SCTCC.validateSyllabusData(window.SCTCC_SAMPLE_DATA || {}, { newId: true });
    if (!result.ok) {
      showMessages("error", "The sample course could not be loaded.", result.errors);
      return;
    }
    SCTCC.files.setCurrentFile(null);
    /* Opened from a ?example link, it counts as unchanged, so leaving the page asks nothing. */
    openData(result.data, "Loaded the sample course. It is not saved unless you save it.", [], { dirty: !fromLink });
    if (fromLink) {
      showMessages("info", "This is the sample course.", ["To start your own syllabus, choose Start over… under Save and open your syllabus."]);
    }
  }

  function openImported(data, title, lines) {
    SCTCC.files.setCurrentFile(null);
    app.replaceData(data, { fileName: "", dirty: true });
    populate();
    showMessages("info", title, lines);
    const notice = root.querySelector("#data-messages .notice");
    root.querySelector("#editor-data").open = true;
    if (notice) {
      notice.setAttribute("tabindex", "-1");
      notice.scrollIntoView({ block: "start" });
      notice.focus({ preventScroll: true });
    }
    announce(title);
  }

  window.SCTCC.editor = Object.freeze({
    init,
    populate: () => populate(),
    setFileStatus,
    showMessages,
    focusField,
    refreshCollegeDates,
    refreshCatalog: () => refreshCatalog(),
    refreshAiPractices: () => refreshAiPractices(),
    refreshSampleWording: () => refreshSampleWording(),
    refreshGrading,
    /* After the calendar workspace changes the calendar. */
    refreshCalendar() {
      const calendarGroupElement = root && root.querySelector("#editor-calendar");
      if (!calendarGroupElement) return;
      populate(calendarGroupElement);
      buildExcludedRows();
      buildCalendarRows();
      refreshCalendarSettings();
    },
    save: (saveAs) => handleSave(Boolean(saveAs)),
    open: () => handleOpen(),
    okToDiscard,
    startBlank,
    loadSample,
    openImported
  });
})();
