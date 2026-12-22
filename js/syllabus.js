/*
 * SCTCC Syllabus Builder — page rendering and app controller
 *
 * Renders the syllabus from the structured data object plus the institutional
 * fragments loaded by content-loader.js. Instructor-entered text is always
 * inserted as text (textContent / text nodes), never as HTML.
 *
 * Also owns the syllabus data for the page: re-rendering after edits,
 * tracking unsaved changes, and printing to PDF. The builder never stores a
 * syllabus; instructors save files to their own computer or OneDrive.
 */
(function () {
  "use strict";

  const SCTCC = window.SCTCC;
  const config = SCTCC.config;
  const util = SCTCC.util;
  const { el, appendChildren, announce } = SCTCC.dom;

  const state = {
    data: null,
    content: { manifest: null, sections: [], errors: [] },
    renderTimer: null,
    printSnapshot: null,
    dirty: false,
    fileName: ""
  };

  /* Friendly names for missing-value markers in college content tokens. */
  const FIELD_LABELS = {
    "course.withdrawalDate": "Withdrawal date",
    "course.dropDate": "Drop date",
    "course.startDate": "Begin date",
    "course.endDate": "End date"
  };

  function describeField(field) {
    return FIELD_LABELS[field] || field.split(".").pop().replace(/([A-Z])/g, " $1").replace(/^./, (c) => c.toUpperCase());
  }

  /* ---------- Small rendering helpers ---------- */

  /*
   * "[Label needed]" marker. When the builder knows which field fills it, the marker
   * is a button that opens the editor at that field (also from Student preview).
   */
  function missing(label, path) {
    const target = path || (SCTCC.validation ? SCTCC.validation.pathForMarker(label) : "");
    if (!target) return el("span", { class: "missing-value" }, `[${label} needed]`);
    return el("button", { type: "button", class: "missing-value missing-link", "data-go-path": target },
      `[${label} needed]`, el("span", { class: "visually-hidden" }, " Go to field"));
  }

  /*
   * "Goal 6 (Humanities and the Fine Arts) and Goal 8 (Global Perspective)", with each
   * goal in bold. Names come from content/mntc-goal-areas.json; a goal without a name,
   * or a field without a goal number, is shown as the instructor typed it.
   */
  function mntcGoalNodes(value) {
    const text = String(value || "").trim();
    const goals = text ? SCTCC.catalog.mntcGoals(text, state.content && state.content.mntcGoals) : [];
    if (!goals.length) return ["Goal ", el("strong", null, valueOr(value, "Goal number"))];
    const nodes = [];
    goals.forEach((goal, index) => {
      if (index) nodes.push(index === goals.length - 1 ? " and " : ", ");
      nodes.push("Goal ", el("strong", null, goal.name ? `${goal.id} (${goal.name})` : goal.id));
    });
    return nodes;
  }

  function valueOr(value, label) {
    const text = value === null || value === undefined ? "" : String(value).trim();
    return text ? text : missing(label);
  }

  /* Web addresses in instructor text become working links (https:// and http:// only). */
  const URL_IN_TEXT = /(https?:\/\/[^\s<>()"]+[^\s<>()".,;:!?'])/g;

  /*
   * A very long web address (a booking link, say) is shown as its site and the start
   * of its path, so it wraps on the page and reads sensibly; the link keeps the full address.
   */
  function linkLabel(url) {
    if (url.length <= 60) return url;
    try {
      const parsed = new URL(url);
      const first = parsed.pathname.split("/").filter(Boolean)[0];
      return `${parsed.hostname.replace(/^www\./, "")}${first ? `/${first}` : ""}/…`;
    } catch (error) {
      return `${url.slice(0, 50)}…`;
    }
  }

  /* Adds a line of instructor text to an element, with its web addresses as links. Returns the element. */
  function appendLinkedText(parent, line) {
    let last = 0;
    line.replace(URL_IN_TEXT, (url, _match, offset) => {
      if (offset > last) parent.appendChild(document.createTextNode(line.slice(last, offset)));
      parent.appendChild(el("a", { href: url, class: url.length > 60 ? "long-url" : null }, linkLabel(url)));
      last = offset + url.length;
      return url;
    });
    if (last < line.length) parent.appendChild(document.createTextNode(line.slice(last)));
    return parent;
  }

  const BULLET_LINE = /^\s*(?:[•●▪◦‣\-*–]\s+)(.+)$/;
  const NUMBER_LINE = /^\s*\d{1,2}[.)]\s+(.+)$/;

  /*
   * Split free text into paragraphs on blank lines; single line breaks become <br>.
   * Lines that start with a bullet (•, -, *) or a number (1. or 1)) become a real list,
   * and "text: • one • two" typed on one line is split into list items too.
   */
  function textBlocks(text, missingLabel) {
    const value = typeof text === "string" ? text.trim() : "";
    if (!value) return missingLabel ? [el("p", null, missing(missingLabel))] : [];
    const blocks = [];
    value.split(/\n\s*\n/).forEach((paragraph) => {
      const lines = [];
      paragraph.split(/\n/).forEach((line) => {
        const parts = line.split(/\s+[•●▪]\s+/);
        if (parts.length > 2 || (parts.length === 2 && /^\s*[•●▪]/.test(line) === false && parts[0].trim().endsWith(":"))) {
          lines.push(parts[0]);
          parts.slice(1).forEach((part) => lines.push(`• ${part}`));
        } else {
          lines.push(line);
        }
      });
      let p = null;
      let list = null;
      let listType = "";
      lines.forEach((line) => {
        const bullet = BULLET_LINE.exec(line);
        const number = bullet ? null : NUMBER_LINE.exec(line);
        if (bullet || number) {
          const type = bullet ? "ul" : "ol";
          if (!list || listType !== type) {
            list = el(type);
            listType = type;
            blocks.push(list);
          }
          const item = el("li");
          appendLinkedText(item, (bullet || number)[1]);
          list.appendChild(item);
          p = null;
          return;
        }
        list = null;
        if (!line.trim()) return;
        if (!p) {
          p = el("p");
          blocks.push(p);
        } else {
          p.appendChild(el("br"));
        }
        appendLinkedText(p, line);
      });
    });
    return blocks;
  }

  function listOf(items, ordered, missingLabel) {
    const values = (items || []).map((item) => String(item || "").trim()).filter(Boolean);
    if (!values.length) return missingLabel ? el("p", null, missing(missingLabel)) : null;
    return el(ordered ? "ol" : "ul", null, values.map((value) => appendLinkedText(el("li"), value)));
  }

  function isWebUrl(value) {
    return typeof value === "string" && /^https?:\/\/[^\s]+$/i.test(value.trim());
  }

  function isImageData(value) {
    return typeof value === "string" && /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(value);
  }

  function slug(text) {
    return String(text).toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  }

  function majorSection(id, title, children) {
    const headingId = `${id}-heading`;
    return el("section", { id, class: "major-section", "aria-labelledby": headingId },
      el("h2", { id: headingId }, title),
      children,
      el("p", { class: "back-to-top screen-only" }, el("a", { href: "#top" }, "Back to top")));
  }

  function subsection(title, children, level, extraClass) {
    const headingLevel = level || 3;
    const id = `${slug(title)}-${headingLevel}`;
    return el("section", { class: `subsection${extraClass ? ` ${extraClass}` : ""}`, "aria-labelledby": id },
      el(`h${headingLevel}`, { id }, title),
      children);
  }

  function instructorNote(text) {
    if (!text) return null;
    return el("aside", { class: "instructor-note instructor-only", "aria-label": "Instructor note" },
      el("p", null, el("strong", null, "Instructor note: "), text));
  }

  /* ---------- Institutional fragments ---------- */

  function isOptionalEnabled(key) {
    return Boolean(state.data.optionalSections && state.data.optionalSections[key]);
  }

  function isSectionEnabled(definition) {
    if (definition.required && !config.allowRequiredSectionOverride) return true;
    if (definition.optionalKey) return isOptionalEnabled(definition.optionalKey);
    return definition.defaultEnabled !== false;
  }

  /*
   * A manifest section with "showWhen": { "field": "course.modality", "equals": "hybrid" }
   * appears only when that syllabus field has that value (for example, a definition
   * that applies to one course modality).
   */
  function conditionMet(definition) {
    const rule = definition.showWhen;
    if (!rule || typeof rule.field !== "string") return true;
    return String(util.getPath(state.data, rule.field) ?? "") === String(rule.equals ?? "");
  }

  function resolveField(field, format) {
    const value = util.getPath(state.data, field);
    if (value === null || value === undefined || String(value).trim() === "") return "";
    if (format === "date") return util.formatDate(String(value), "long");
    if (format === "date-short") return util.formatDate(String(value), "short");
    return String(value).trim();
  }

  /* Instructor-written blocks that a manifest entry can append after its college text. */
  const INSTRUCTOR_BLOCKS = {
    vendors: renderVendors
  };

  function fragmentBlock(entry) {
    const definition = entry.definition;
    const overrideText = definition.overrideField ? resolveField(definition.overrideField) : "";

    if (overrideText) {
      return el("div", { class: "instructor-content", "data-section-id": definition.id },
        el("p", { class: "content-source instructor-only" }, "Your text (replaces the college sample)"),
        textBlocks(overrideText));
    }

    const wrapper = el("div", { class: "institutional-content", "data-section-id": definition.id });
    const reviewed = entry.meta["last-reviewed"] ? ` · reviewed ${entry.meta["last-reviewed"]}` : "";
    wrapper.appendChild(el("p", { class: "content-source instructor-only" },
      `College content · ${entry.meta.owner || definition.owner || "owner not set"}${reviewed}`));
    appendChildren(wrapper, [instructorNote(definition.instructorNote)]);

    if (entry.fragment) {
      const holder = el("div", { class: "fragment-body" });
      holder.appendChild(entry.fragment.cloneNode(true));
      SCTCC.contentLoader.applyFieldTokens(holder, resolveField, describeField, (field) => missing(describeField(field), field));
      wrapper.appendChild(holder);
    } else {
      wrapper.appendChild(el("p", { class: "notice notice-error instructor-only", role: "note" },
        el("strong", null, "Not loaded: "), entry.error || "Unknown problem."));
      wrapper.appendChild(el("p", { class: "student-only" },
        `${definition.title} information is temporarily unavailable. Please check D2L or contact your instructor.`));
    }

    const extra = definition.appendInstructorBlock && INSTRUCTOR_BLOCKS[definition.appendInstructorBlock];
    if (!extra) return wrapper;
    return [wrapper, extra()];
  }

  /* Instructor-written sections that a manifest entry can place right after itself. */
  const FOLLOWING_SECTIONS = {
    programDiversity: () => {
      const text = String(state.data.policies.programDiversity || "").trim();
      if (!isOptionalEnabled("programDiversity") || !text) return null;
      return subsection("Program Diversity Statement",
        el("div", { class: "instructor-content" },
          el("p", { class: "content-source instructor-only" }, "Your program’s statement"),
          textBlocks(text)), 3, "instructor-section");
    }
  };

  /*
   * Sections that combine a college statement with the instructor's own text under one
   * heading (manifest "instructorAddition"). Either part may be empty; with neither, the
   * section is left out so there is no empty heading.
   */
  const INSTRUCTOR_ADDITIONS = {
    aiPolicy: (entry) => {
      const text = String(state.data.policies.aiPolicy || "").trim();
      const college = entry.pending ? null : fragmentBlock(entry);
      /* While the college text is pending, a labeled placeholder may stand in, for the instructor only. */
      const placeholder = entry.pending && entry.placeholder && entry.placeholder.textContent.trim()
        ? el("div", { class: "instructor-only ai-policy-placeholder-text" },
          el("p", { class: "content-source" }, "Placeholder, not college policy: shown only here, never in Student preview or the PDF"),
          entry.placeholder.cloneNode(true))
        : null;
      /*
       * Nothing to show yet: instructors still see the section in the editor's preview, with
       * a marker that opens "Course AI Policy". It is left out of the student view and
       * the PDF, and gets no number, so the PDF's numbers never skip.
       */
      if (!college && !text) {
        return el("section", { class: "subsection instructor-section instructor-only ai-policy-placeholder", "aria-labelledby": "ai-policy-placeholder-3" },
          el("h3", { id: "ai-policy-placeholder-3" }, entry.definition.title),
          placeholder,
          el("p", null, missing("Course AI Policy", "policies.aiPolicy")),
          el("p", { class: "content-source" }, "Not in the PDF yet: this section appears once you write your Course AI Policy, or when the College AI Policy is added. Your Course AI Policy follows the college policy."));
      }
      /* Separate headings make clear which part is college policy and which is the course's. */
      return subsection(entry.definition.title, [
        college ? el("div", { class: "ai-policy-college" }, el("h4", null, "College AI Policy"), college) : placeholder,
        text ? el("div", { class: "instructor-content" },
          el("h4", null, "Course AI Policy"),
          textBlocks(text)) : null
      ], 3, college ? "institutional-section" : "instructor-section");
    }
  };

  function placementBlocks(placement) {
    return state.content.sections
      .filter((entry) => entry.definition.placement === placement && isSectionEnabled(entry.definition) && conditionMet(entry.definition))
      .flatMap((entry) => {
        const addition = INSTRUCTOR_ADDITIONS[entry.definition.instructorAddition];
        if (addition) return [addition(entry)];
        const block = entry.definition.showTitle
          ? subsection(entry.definition.title, fragmentBlock(entry), 3, "institutional-section")
          : fragmentBlock(entry);
        const follow = FOLLOWING_SECTIONS[entry.definition.followWith];
        return follow ? [block, follow()] : [block];
      });
  }

  /* ---------- Header ---------- */

  function courseIdentifier() {
    const course = state.data.course;
    return [course.prefix, course.number].map((part) => String(part || "").trim()).filter(Boolean).join(" ");
  }

  function renderHeader() {
    const course = state.data.course;
    const title = document.getElementById("syllabus-title");
    title.textContent = "";
    appendChildren(title, [
      valueOr(courseIdentifier(), "Course number"), ": ",
      valueOr(course.title, "Course name"), " Syllabus"
    ]);

    const term = document.getElementById("syllabus-term");
    term.textContent = "";
    appendChildren(term, [valueOr(course.term, "Term"), " ", valueOr(course.year, "Year")]);

    const logo = document.getElementById("college-logo");
    logo.src = config.logo.src;
    logo.alt = config.logo.isPlaceholder ? config.logo.alt : config.logo.officialAlt;
    logo.classList.toggle("is-placeholder", Boolean(config.logo.isPlaceholder));
    logo.classList.toggle("is-image-logo", !config.logo.isPlaceholder);

    const slot = document.getElementById("slot-header");
    slot.textContent = "";
    appendChildren(slot, placementBlocks("header"));

    const id = courseIdentifier();
    if (!state.printSnapshot) {
      document.title = `${id ? `${id} ` : ""}${course.title || "Course"} Syllabus | ${config.institutionShortName}`;
    }
  }

  /* ---------- Instructor Information ---------- */

  function photoSource() {
    const instructor = state.data.instructor;
    if (isImageData(instructor.photoData)) return instructor.photoData;
    if (isWebUrl(instructor.photoUrl)) return instructor.photoUrl.trim();
    return "";
  }

  function renderInstructorInformation() {
    const instructor = state.data.instructor;
    const children = [];

    const photo = isOptionalEnabled("instructorPhoto") ? photoSource() : "";
    if (photo) {
      children.push(el("img", {
        class: "instructor-photo",
        src: photo,
        alt: instructor.photoAlt.trim() || `Photo of ${instructor.name.trim() || "the instructor"}`,
        width: "160"
      }));
    } else if (isOptionalEnabled("instructorPhoto")) {
      children.push(el("p", { class: "instructor-only" }, missing("Photo (upload one or turn off “Include my photo”)")));
    }

    const nameLine = el("p", { class: "instructor-name" },
      el("strong", null, valueOr(instructor.name, "Instructor name")),
      instructor.credentials.trim() ? `, ${instructor.credentials.trim()}` : "");

    const emailText = instructor.email.trim();
    const email = emailText
      ? el("a", { href: `mailto:${emailText}` }, emailText)
      : missing("Email address");

    const details = el("dl", { class: "contact-list" },
      el("dt", null, "Email"), el("dd", null, email),
      instructor.phone.trim() ? [el("dt", null, "Telephone"), el("dd", null, instructor.phone.trim())] : null,
      el("dt", null, "Office"), el("dd", null, valueOr(instructor.office, "Office location")),
      el("dt", null, "Office hours"), el("dd", null, officeHoursBlocks(instructor)),
      bookingLink(instructor));

    children.push(el("address", { class: "instructor-contact" }, nameLine, details));

    /* "The best way to contact me is …", then the instructor's own text with its paragraphs and lists. */
    const method = instructor.preferredContactMethod.trim()
      ? `The best way to contact me is by ${instructor.preferredContactMethod.trim().replace(/\.$/, "")}.`
      : "";
    const contactBlocks = textBlocks(instructor.responseTime);
    if (method && contactBlocks.length && contactBlocks[0].tagName === "P") contactBlocks[0].prepend(`${method} `);
    else if (method) contactBlocks.unshift(el("p", null, method));
    children.push(contactBlocks);

    if (isOptionalEnabled("instructorBiography")) {
      children.push(subsection("Instructor Bio", textBlocks(instructor.biography, "Instructor bio")));
    }
    if (isOptionalEnabled("educationalPhilosophy")) {
      children.push(subsection("Educational Philosophy", textBlocks(instructor.philosophy, "Educational philosophy")));
    }
    return majorSection("instructor-information", "Instructor Information", children);
  }

  const WEEK_ORDER = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

  /* ["Wednesday", "Monday"] → "Mondays and Wednesdays" */
  function pluralDays(days) {
    return util.joinWords((days || []).slice()
      .sort((a, b) => WEEK_ORDER.indexOf(a) - WEEK_ORDER.indexOf(b))
      .map((day) => `${day}s`));
  }

  /* Office hours: the day-and-time blocks as a list, then the instructor's other information. */
  function officeHoursBlocks(instructor) {
    const blocks = (instructor.officeHoursBlocks || []).filter((block) => block.days.length || block.startTime || block.endTime);
    const items = blocks.map((block) => {
      const start = util.formatTime(block.startTime);
      const end = util.formatTime(block.endTime);
      const where = String(block.location || "").trim();
      return el("li", null,
        block.days.length ? pluralDays(block.days) : missing("Office hours days", "instructor.officeHoursBlocks"),
        ", ", start || missing("Office hours start time", "instructor.officeHoursBlocks"),
        " – ", end || missing("Office hours end time", "instructor.officeHoursBlocks"),
        where ? ` (${where})` : "");
    });
    const other = textBlocks(instructor.officeHours);
    if (!items.length && !other.length) return [missing("Office hours", "instructor.officeHoursBlocks")];
    return [items.length ? el("ul", { class: "office-hours-list" }, items) : null, other];
  }

  /* The instructor's "Book time with me" scheduling page, when one is given. */
  function bookingLink(instructor) {
    const url = String(instructor.bookingUrl || "").trim();
    if (!url) return null;
    if (!/^https:\/\/\S+$/i.test(url)) {
      return [el("dt", null, "Book a meeting"), el("dd", null, missing("Booking link starting with https://", "instructor.bookingUrl"))];
    }
    return [el("dt", null, "Book a meeting"), el("dd", null, el("a", { href: url }, "Book time with me"))];
  }

  /* ---------- Course Information ---------- */

  function creditsLine() {
    const credits = state.data.course.credits || {};
    const total = Number(credits.total) || 0;
    if (!total) return missing("Credits");
    return `${total} ${total === 1 ? "credit" : "credits"}: Lecture – ${credits.lecture || 0}, Laboratory – ${credits.laboratory || 0}, SOE – ${credits.soe || 0}`;
  }

  /* "Mondays and Wednesdays from 9:00 a.m. to 10:50 a.m." with markers for anything missing. */
  function meetingTimes(pattern, name) {
    const label = (text) => (name ? `${name} ${text.toLowerCase()}` : text);
    const start = util.formatTime(pattern.startTime);
    const end = util.formatTime(pattern.endTime);
    return [
      (pattern.days || []).length ? pluralDays(pattern.days) : missing(label("Meeting days")),
      " from ", start || missing(label("Start time")),
      " to ", end || missing(label("End time"))
    ];
  }

  /* Lecture and lab as a list, when they meet at different times or in different rooms. */
  function lectureAndLab(course, online) {
    if (!SCTCC.calendar.hasSeparateLab(course)) return null;
    const line = (name, pattern, room) => el("li", null, el("strong", null, `${name}:`), " ",
      ...meetingTimes(pattern, name),
      online ? (util.formatTime(pattern.endTime) ? "" : ".") : [" in room ", valueOr(room, `${name} room number`), "."]);
    return el("ul", { class: "meeting-list" },
      line("Lecture", course.meetingPattern, course.location),
      line("Lab", course.labPattern, course.labPattern.location));
  }

  function meetingSentence() {
    const course = state.data.course;
    const pattern = course.meetingPattern || {};
    if (course.modality === "online") {
      const sentence = ["This is an exclusively online course with no face-to-face meetings."];
      if (SCTCC.calendar.hasSeparateLab(course)) {
        sentence.push(" Lecture and lab meet live online at separate times, listed below.");
      } else if (course.onlineFormat === "synchronous") {
        /* Times end in "a.m." or "p.m.", which already ends the sentence. */
        sentence.push(" Class meets live online ", ...meetingTimes(pattern), util.formatTime(pattern.endTime) ? "" : ".");
      } else if (course.onlineFormat === "asynchronous") {
        sentence.push(" The course is asynchronous: there are no scheduled class meetings, and you complete the work on your own schedule by the posted due dates.");
      } else {
        sentence.push(" ", missing("Online class format"));
      }
      if (course.onlineFormat) {
        const time = util.formatTime(course.releaseTime);
        sentence.push(" New course material is released each ",
          course.releaseDay || missing("Release day"),
          " at ", time || missing("Release time"), time ? "" : ".");
      }
      return sentence;
    }
    if (course.modality !== "residential" && course.modality !== "hybrid") {
      return [missing("Course modality")];
    }
    const kind = course.modality === "hybrid" ? "blended/hybrid" : course.modality;
    if (SCTCC.calendar.hasSeparateLab(course)) return [`This is a ${kind} course with separate lecture and lab meetings:`];
    return [
      `This is a ${kind} course which meets `,
      ...meetingTimes(pattern),
      " in room ", valueOr(course.location, "Room number"), "."
    ];
  }

  function dateOrMissing(value, label) {
    return value ? util.formatDate(value) || missing(label) : missing(label);
  }

  function renderCourseInformation() {
    const course = state.data.course;
    const materials = state.data.materials;

    const general = subsection("General Information", [
      el("p", null, el("strong", null, valueOr(courseIdentifier(), "Course prefix & number"), ": ", valueOr(course.title, "Title"))),
      el("p", null, creditsLine()),
      el("p", null, meetingSentence()),
      course.modality ? lectureAndLab(course, course.modality === "online") : null,
      placementBlocks("modality"),
      textBlocks(course.modalityNote),
      el("p", null,
        "Begin date: ", el("strong", null, dateOrMissing(course.startDate, "Begin date")),
        " – End date: ", el("strong", null, dateOrMissing(course.endDate, "End date"))),
      placementBlocks("general-information"),
      el("p", null, "Last day to drop and receive full refund is ",
        el("strong", null, dateOrMissing(course.dropDate, "Drop date")), "."),
      el("p", null, "Last day to withdraw with a grade of “W” is ",
        el("strong", null, dateOrMissing(course.withdrawalDate, "Withdrawal date")), "."),
      prerequisiteBlock()
    ]);

    /* 2.3: the college first-week note, then the instructor's optional online log-in requirement. */
    const firstWeek = subsection("First Week Course Attendance Requirements", [
      placementBlocks("first-week"),
      isOptionalEnabled("courseLogin")
        ? subsection("Course Log-In", textBlocks(course.courseLogin, "Course log-in requirement"), 4)
        : null
    ]);

    const materialsSection = subsection("Materials", [
      subsection("Required", listOf(materials.required, false, "Required materials"), 4),
      isOptionalEnabled("recommendedMaterials") && materials.recommended.length
        ? subsection("Recommended", listOf(materials.recommended, false), 4)
        : null,
      subsection("Required Technology", [
        placementBlocks("required-technology"),
        materials.requiredTechnologyAdditions.length
          ? [el("p", null, "This course also requires:"), listOf(materials.requiredTechnologyAdditions)]
          : null
      ], 4),
      subsection("Suggested Technical Skills", [
        listOf(materials.technicalSkills),
        placementBlocks("technical-skills")
      ], 4)
    ]);

    const outcomes = subsection("Course Description & Outcomes", [
      textBlocks(course.description, "Course description (from the SCTCC Course Outline)"),
      subsection("Student Learning Outcomes", [
        el("p", null, "Upon completion of this course, students will be able to:"),
        listOf(course.outcomes, false, "Course outcomes (from the SCTCC Course Outline)")
      ], 4),
      isOptionalEnabled("mnTransferGoal")
        ? subsection("MN Transfer Curriculum Goal Area", el("p", null,
          "This course fulfills ", ...mntcGoalNodes(course.mnTransferGoal),
          " of the Minnesota General Education Transfer Curriculum."), 4)
        : null
    ]);

    /* 2.1 General Information, 2.2 Description & Outcomes, 2.3 First Week, 2.4 Materials. */
    return majorSection("course-information", "Course Information",
      [general, outcomes, firstWeek, materialsSection]);
  }

  /* Pre/Co-Requisites, shown as part of 2.1 General Information. */
  function prerequisiteBlock() {
    const course = state.data.course;
    const prerequisites = course.prerequisites || { intro: "", items: [] };
    const hasPrereqs = prerequisites.intro.trim() || prerequisites.items.length;
    return subsection("Pre/Co-Requisites", [
      hasPrereqs ? textBlocks(prerequisites.intro) : el("p", null, missing("Prerequisites (from the SCTCC Course Outline)")),
      listOf(prerequisites.items, true),
      course.corequisites.trim() ? textBlocks(`Corequisites: ${course.corequisites.trim()}`) : null
    ], 4);
  }

  /* ---------- Policies ---------- */

  function renderCollegePolicies() {
    return majorSection("college-policies", "College Policies & Procedures", placementBlocks("college-policies"));
  }

  function renderCoursePolicies() {
    const policies = state.data.policies;
    return majorSection("course-policies", "Course Policies & Procedures", [
      subsection("Attendance", [
        placementBlocks("attendance"),
        textBlocks(policies.attendance, "Attendance policy")
      ]),
      subsection("Late Policy", textBlocks(policies.lateWork, "Late-work policy")),
      (policies.additionalSections || [])
        .filter((section) => section.title.trim() || section.text.trim())
        .map((section, index) => el("section", { class: "subsection instructor-section", "aria-labelledby": `extra-section-${index}` },
          el("h3", { id: `extra-section-${index}` }, section.title.trim() || missing("Section title")),
          textBlocks(section.text, "Section text"))),
      placementBlocks("course-policies")
    ]);
  }

  /* Course tools, shown after the college Accessibility & Data Privacy text. */
  function renderVendors() {
    const vendors = (state.data.vendors || []).filter((vendor) => vendor.name.trim());
    if (!vendors.length) return null;

    const linkOr = (url, text, fallback) => (isWebUrl(url) ? el("a", { href: url.trim() }, text) : fallback);
    const withoutPolicy = vendors
      .filter((vendor) => !isWebUrl(vendor.accessibilityUrl) && !isWebUrl(vendor.vpatUrl))
      .map((vendor) => vendor.name.trim());

    return el("div", { class: "instructor-content vendor-list" },
      el("p", { class: "content-source instructor-only" }, "Your course tools"),
      el("p", null, "This course also uses the following tools:"),
      vendors.map((vendor) => {
        const name = vendor.name.trim();
        const account = vendor.accountRequired === "yes" ? "Yes" : (vendor.accountRequired === "no" ? "No" : "");
        return el("section", { class: "vendor", "aria-labelledby": `vendor-${slug(name)}` },
          el("h4", { id: `vendor-${slug(name)}` }, name),
          el("dl", { class: "vendor-details" },
            vendor.purpose.trim() ? [el("dt", null, "Purpose in this course"), el("dd", null, vendor.purpose.trim())] : null,
            el("dt", null, "Accessibility"),
            el("dd", null,
              linkOr(vendor.accessibilityUrl, `${name} accessibility statement`,
                linkOr(vendor.vpatUrl, `${name} VPAT (Voluntary Product Accessibility Template)`,
                  "No accessibility statement or VPAT is available for this tool."))),
            isWebUrl(vendor.accessibilityUrl) && isWebUrl(vendor.vpatUrl)
              ? [el("dt", null, "VPAT"), el("dd", null, el("a", { href: vendor.vpatUrl.trim() }, `${name} VPAT`))]
              : null,
            el("dt", null, "Data privacy"),
            el("dd", null, linkOr(vendor.privacyUrl, `${name} privacy policy`, "No data privacy policy was found for this tool.")),
            account ? [el("dt", null, "Student account required"), el("dd", null, account)] : null,
            vendor.dataCollected.trim() ? [el("dt", null, "Student data collected"), el("dd", null, vendor.dataCollected.trim())] : null,
            vendor.alternativeAccess.trim() ? [el("dt", null, "Alternative access"), el("dd", null, vendor.alternativeAccess.trim())] : null,
            isWebUrl(vendor.supportUrl) ? [el("dt", null, "Technical support"), el("dd", null, el("a", { href: vendor.supportUrl.trim() }, `${name} support`))] : null));
      }),
      withoutPolicy.length
        ? el("p", null, `Sites without Accessibility Policies or Voluntary Product Accessibility Templates (VPATs) used in this course include ${util.joinWords(withoutPolicy)}.`)
        : null);
  }

  /* ---------- Grading ---------- */

  const grading = SCTCC.grading;

  function formatPercent(value) {
    return `${grading.formatNumber(value)}%`;
  }

  function tableWrap(label, table) {
    return el("div", { class: "table-wrap", role: "region", "aria-label": label, tabindex: "0" }, table);
  }

  function categoryHeader(category) {
    return el("th", { scope: "row" }, category.name || missing("Category"),
      category.notes ? appendLinkedText(el("span", { class: "row-note" }), category.notes) : null);
  }

  /* Instructor-only list of grading problems, shown under the tables in the preview. */
  function gradingNotice(errors, warnings) {
    if (!errors.length && !warnings.length) return null;
    return el("div", { class: `notice ${errors.length ? "notice-error" : "notice-warning"} instructor-only` },
      el("p", null, el("strong", null, errors.length ? "Grading problems to fix before saving as PDF:" : "Grading items to check:")),
      el("ul", null, [...errors, ...warnings].map((message) => el("li", null, message))));
  }

  function gradingTable() {
    const data = state.data.grading;
    const categories = data.categories || [];
    if (!categories.length) return el("p", null, missing("Assessment categories"));

    if (data.calculationMethod === "weighted") {
      const showCount = categories.some((category) => Number(category.count) > 0);
      const totalWeight = grading.weightTotal(categories);
      return tableWrap("Assessments table", el("table", { class: "data-table" },
        el("caption", null, "Assessments and percentage of final grade"),
        el("thead", null, el("tr", null,
          el("th", { scope: "col" }, "Assessment"),
          showCount ? el("th", { scope: "col", class: "num" }, "Number") : null,
          el("th", { scope: "col", class: "num" }, "Percent of grade"))),
        el("tbody", null, categories.map((category) => el("tr", null,
          categoryHeader(category),
          showCount ? el("td", { class: "num" }, Number(category.count) > 0 ? String(category.count) : "—") : null,
          el("td", { class: "num" }, formatPercent(Number(category.weight) || 0))))),
        el("tfoot", null, el("tr", null,
          el("th", { scope: "row" }, "Total"),
          showCount ? el("td", { class: "num" }, "") : null,
          el("td", { class: "num" }, formatPercent(totalWeight))))));
    }

    if (data.calculationMethod === "pointsWeighted") {
      const totalPoints = grading.pointsTotal(categories);
      return tableWrap("Assessments table", el("table", { class: "data-table" },
        el("caption", null, "Assessments, points, and weight in the final grade"),
        el("thead", null, el("tr", null,
          el("th", { scope: "col" }, "Assessment"),
          el("th", { scope: "col", class: "num" }, "Number"),
          el("th", { scope: "col", class: "num" }, "Points each"),
          el("th", { scope: "col", class: "num" }, "Total points"),
          el("th", { scope: "col", class: "num" }, "Weight"))),
        el("tbody", null, categories.map((category) => el("tr", null,
          categoryHeader(category),
          el("td", { class: "num" }, grading.formatNumber(Number(category.count) || 0)),
          el("td", { class: "num" }, grading.formatNumber(Number(category.pointsEach) || 0)),
          el("td", { class: "num" }, grading.formatNumber(grading.categoryTotal(category))),
          el("td", { class: "num" }, formatPercent(Number(category.weight) || 0))))),
        el("tfoot", null, el("tr", null,
          el("th", { scope: "row" }, "Total"),
          el("td", { class: "num" }, ""),
          el("td", { class: "num" }, ""),
          el("td", { class: "num" }, grading.formatNumber(totalPoints)),
          el("td", { class: "num" }, formatPercent(grading.weightTotal(categories)))))));
    }

    const courseTotal = grading.pointsTotal(categories);
    return tableWrap("Assessments table", el("table", { class: "data-table" },
      el("caption", null, "Assessments, points, and percentage of final grade"),
      el("thead", null, el("tr", null,
        el("th", { scope: "col" }, "Assessment"),
        el("th", { scope: "col", class: "num" }, "Number"),
        el("th", { scope: "col", class: "num" }, "Points each"),
        el("th", { scope: "col", class: "num" }, "Total points"),
        el("th", { scope: "col", class: "num" }, "Percent of grade"))),
      el("tbody", null, categories.map((category) => {
        const total = grading.categoryTotal(category);
        return el("tr", null,
          categoryHeader(category),
          el("td", { class: "num" }, grading.formatNumber(Number(category.count) || 0)),
          el("td", { class: "num" }, grading.formatNumber(Number(category.pointsEach) || 0)),
          el("td", { class: "num" }, grading.formatNumber(total)),
          el("td", { class: "num" }, courseTotal ? formatPercent((total / courseTotal) * 100) : "—"));
      })),
      el("tfoot", null, el("tr", null,
        el("th", { scope: "row" }, "Total Points & Percentage"),
        el("td", { class: "num" }, ""),
        el("td", { class: "num" }, ""),
        el("td", { class: "num" }, grading.formatNumber(courseTotal)),
        el("td", { class: "num" }, courseTotal ? "100%" : "—")))));
  }

  function gradingScaleTable() {
    const data = state.data.grading;
    const scale = data.scale || [];
    if (!scale.length) return el("p", null, missing("Grading scale"));

    const courseTotal = data.calculationMethod === "points" ? grading.pointsTotal(data.categories) : 0;
    const ranges = grading.pointRanges(scale, courseTotal);
    const showPoints = ranges.size > 0;

    return tableWrap("Grading scale table", el("table", { class: "data-table grading-scale" },
      el("caption", null, "Grading scale"),
      el("thead", null, el("tr", null,
        el("th", { scope: "col" }, "Grade"),
        el("th", { scope: "col", class: "num" }, "Percentage"),
        showPoints ? el("th", { scope: "col", class: "num" }, "Points") : null)),
      el("tbody", null, grading.sortedScale(scale).map(({ row, index }) => {
        const range = ranges.get(index);
        return el("tr", null,
          el("th", { scope: "row" }, String(row.label || "").trim() || missing("Grade label")),
          el("td", { class: "num" }, `${grading.formatNumber(Number(row.minPercent) || 0)}–${grading.formatNumber(Number(row.maxPercent) || 0)}%`),
          showPoints ? el("td", { class: "num" }, range ? `${range.min}–${range.max}` : "—") : null);
      }))));
  }

  function renderGrading() {
    const data = state.data.grading;
    const narrative = data.gradesNarrative || {};
    const check = grading.checkGrading(data);
    return majorSection("grading", "Grading", [
      subsection("Assignments & Points", [textBlocks(data.intro), gradingTable()]),
      subsection("Grading Scale", gradingScaleTable()),
      gradingNotice(check.errors, check.warnings),
      subsection("Grades", [
        textBlocks(narrative.postedWhere, "Where grades are posted"),
        textBlocks(narrative.turnaround, "Grading turnaround"),
        textBlocks(narrative.contact),
        textBlocks(narrative.additional)
      ]),
      isOptionalEnabled("timeCommitment")
        ? subsection("Time Commitment", textBlocks(data.timeCommitment, "Time commitment"))
        : null
    ]);
  }

  /* ---------- Course Calendar ---------- */

  function weekCell(entry) {
    if (!entry.week) return "";
    return entry.isFinals ? `${entry.week} (Finals)` : String(entry.week);
  }

  /* "Mon", with "Lecture" or "Lab" under it when they meet separately. */
  function dayCell(entry) {
    const session = SCTCC.calendar.sessionLabel(state.data, entry);
    return el("td", null, util.weekdayName(entry.date, true), session ? [" ", el("span", { class: "calendar-session" }, session)] : null);
  }

  function topicCell(entry) {
    if (!entry.noClass) return appendLinkedText(el("td"), entry.topic || "");
    return appendLinkedText(el("td", null, el("strong", null, "No Class")), entry.topic ? ` – ${entry.topic}` : "");
  }

  function renderCalendar() {
    const calendar = state.data.calendar;
    const entries = calendar.entries || [];
    const weekly = calendar.mode === "weekly";
    const separateLab = SCTCC.calendar.hasSeparateLab(state.data.course);
    const statement = textBlocks(calendar.locationStatement, entries.length ? null : "Statement of where the course schedule is located");
    if (!entries.length) return majorSection("course-calendar", "Course Calendar", [statement]);

    const header = weekly
      ? ["Week", "Dates", "Topic", "Preparation/Reading", "Assignment Due", "Notes"]
      : ["Week", "Meeting", "Date", separateLab ? "Day/Class" : "Day", "Topic", "Preparation/Reading", "Assignment Due", "Notes"];

    const rows = entries.map((entry) => {
      const date = util.formatDate(entry.date, "short");
      const cells = weekly
        ? [
          el("td", null, weekCell(entry)),
          el("th", { scope: "row" }, date ? `${date}${entry.weekEnd ? `–${util.formatDate(entry.weekEnd, "short")}` : ""}` : "Unscheduled")
        ]
        : [
          el("td", null, weekCell(entry)),
          el("td", null, entry.meeting ? String(entry.meeting) : ""),
          el("th", { scope: "row" }, date || "Unscheduled"),
          dayCell(entry)
        ];
      return el("tr", { class: entry.noClass ? "no-class" : null },
        cells,
        topicCell(entry),
        appendLinkedText(el("td"), entry.preparation || ""),
        appendLinkedText(el("td"), entry.due || ""),
        appendLinkedText(el("td"), entry.notes || ""));
    });

    const table = tableWrap("Course calendar table", el("table", { class: `data-table calendar-table${weekly ? " calendar-weekly" : ""}` },
      el("caption", null, weekly ? "Course calendar by week" : "Course calendar"),
      el("thead", null, el("tr", null, header.map((label) => el("th", { scope: "col" }, label)))),
      el("tbody", null, rows)));

    return majorSection("course-calendar", "Course Calendar", [statement, table]);
  }

  /* ---------- Footer, TOC, status panel ---------- */

  function renderFooter() {
    const slot = document.getElementById("slot-footer");
    slot.textContent = "";
    appendChildren(slot, placementBlocks("footer"));
  }

  /*
   * Numbers the major sections (1, 2, 3 …) and their subsections (1.1, 1.2 …) so
   * instructors and students can refer to a part of the syllabus by number.
   * Numbers follow whatever sections are turned on, so they never skip.
   */
  function numberSections(main) {
    main.querySelectorAll(":scope > section.major-section").forEach((section, index) => {
      const major = index + 1;
      const heading = section.querySelector("h2");
      heading.prepend(el("span", { class: "section-number" }, `${major}. `));
      /* Headings shown only to the instructor (not in the PDF) get no number. */
      Array.from(section.querySelectorAll("h3")).filter((subheading) => !subheading.closest(".instructor-only")).forEach((subheading, subIndex) => {
        subheading.prepend(el("span", { class: "section-number" }, `${major}.${subIndex + 1} `));
      });
    });
  }

  function renderTableOfContents() {
    const list = document.getElementById("toc-list");
    list.textContent = "";
    document.querySelectorAll("#main > section.major-section").forEach((section) => {
      const heading = section.querySelector("h2");
      list.appendChild(el("li", null, el("a", { href: `#${section.id}` }, heading.textContent)));
    });
  }

  function cssString(text) {
    return `"${String(text).replace(/\\/g, "\\\\").replace(/"/g, "\\\"").replace(/[\r\n]+/g, " ")}"`;
  }

  /* Print footer text uses @page margin boxes (Chrome/Edge 131+). */
  function updatePrintFooter() {
    let style = document.getElementById("print-footer-style");
    if (!style) {
      style = document.createElement("style");
      style.id = "print-footer-style";
      document.head.appendChild(style);
    }
    const course = state.data.course;
    const parts = [
      config.institutionName,
      `${courseIdentifier() || "Course"}${course.title.trim() ? `: ${course.title.trim()}` : ""} Syllabus`,
      [course.term, course.year].map((part) => String(part || "").trim()).filter(Boolean).join(" "),
      `Version ${state.data.meta.syllabusVersion.trim() || "1.0"}`,
      state.data.meta.lastRevised ? `Revised ${util.formatDate(state.data.meta.lastRevised, "short")}` : ""
    ].filter(Boolean);
    style.textContent = `@media print { @page { @bottom-left { content: ${cssString(parts.join(" · "))}; } } }`;
  }

  function renderStatusPanel() {
    const panel = document.getElementById("builder-status-body");
    if (!panel) return;
    panel.textContent = "";
    const manifest = state.content.manifest;

    if (config.logo.isPlaceholder) {
      panel.appendChild(el("p", { class: "notice notice-warning" },
        el("strong", null, "Logo placeholder: "),
        "Replace it with the official SCTCC logo from Marketing (see the README)."));
    } else if (config.logo.isInterim) {
      panel.appendChild(el("p", { class: "notice notice-info" },
        el("strong", null, "Interim logo: "),
        "taken from the SCTCC Word syllabus template until Marketing supplies a larger file (see the README)."));
    }

    if (manifest) {
      panel.appendChild(el("p", null,
        "College content version ", el("strong", null, contentVersion() || "unknown"),
        ", last updated ", el("strong", null, manifest.lastUpdated || "unknown"),
        `. ${state.content.sections.filter((entry) => entry.fragment).length} of ${state.content.sections.filter((entry) => !entry.pending).length} sections loaded.`));
      const latest = contentHistory()[0];
      if (latest) {
        panel.appendChild(el("p", null, "Latest change: ", el("strong", null, String(latest.title || latest.file || "")),
          `, version ${latest.version || ""}, effective ${SCTCC.util.formatDate(latest.effectiveDate) || latest.effectiveDate || "date not recorded"}.`));
      }
      /* Published changes still waiting for their effective date; syllabi use the prior version until then. */
      const waiting = (state.content.waiting || []).slice().sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate));
      if (waiting.length) {
        panel.appendChild(el("p", null, el("strong", null, "Coming changes: "),
          "these college changes are published and take effect on their dates. Until then your syllabus uses the current wording; after that, it updates by itself, and you should make a new PDF."));
        panel.appendChild(el("ul", null, waiting.map((item) => el("li", null,
          `${item.title}, version ${item.version || "not recorded"}, effective ${SCTCC.util.formatDate(item.effectiveDate) || item.effectiveDate}`))));
      }
      if (state.content.asOf && state.content.asOfIsNotToday) {
        panel.appendChild(el("p", { class: "notice notice-warning" }, el("strong", null, "Content date: "),
          `showing college content as of ${SCTCC.util.formatDate(state.content.asOf) || state.content.asOf}, not today (contentDate in the page address).`));
      }
    }

    const academic = state.content.academicCalendar;
    if (academic) {
      const terms = academic.terms.map((term) => `${term.term} ${term.year}`).join(", ") || "none";
      const notes = {
        official: ["", academic.lastReviewed ? ` Last reviewed ${academic.lastReviewed}.` : ""],
        published: ["Academic calendar: ", " Copied from the published academic calendar; terms are confirmed one at a time by Academic Affairs."],
        sample: ["Sample academic calendar: ", " These dates are samples until Academic Affairs replaces them with the official calendar."]
      }[academic.status];
      panel.appendChild(el("p", { class: academic.status === "official" ? null : "notice notice-warning" },
        notes[0] ? el("strong", null, notes[0]) : null,
        `College dates are available for: ${terms}.`,
        notes[1]));
    }

    if (state.content.errors.length) {
      panel.appendChild(el("div", { class: "notice notice-error" },
        el("p", null, el("strong", null, "Content problems: "), `${state.content.errors.length} found.`),
        el("ul", null, state.content.errors.map((message) => el("li", null, message)))));
    }

    if (state.content.sections.length) {
      panel.appendChild(tableWrap("College content files", el("table", { class: "data-table compact-table" },
        el("caption", null, "College sections loaded from the repository"),
        el("thead", null, el("tr", null,
          ["Section", "Owner", "Reviewed", "Status"].map((label) => el("th", { scope: "col" }, label)))),
        el("tbody", null, state.content.sections.map((entry) => el("tr", null,
          el("th", { scope: "row" }, entry.definition.title || entry.definition.id),
          el("td", null, entry.meta.owner || entry.definition.owner || ""),
          el("td", null, entry.meta["last-reviewed"] || ""),
          el("td", null, entry.fragment
            ? (!isSectionEnabled(entry.definition) ? "Off" : conditionMet(entry.definition) ? "Shown" : "Not used by this syllabus")
            : entry.pending ? "Pending: college text not written yet" : el("strong", null, "Error"))))))));
    }
  }

  /* ---------- Rendering ---------- */

  /* The college default grading scale; the built-in A–F scale if the file could not be loaded. */
  function collegeGradingScale() {
    const loaded = state.content && state.content.gradingScale;
    return (loaded && loaded.length ? loaded : SCTCC.createDefaultGradingScale()).map((row) => Object.assign({}, row));
  }

  /* With "College grading scale" chosen, the syllabus always shows the current college scale. */
  function syncCollegeScale() {
    const gradingData = state.data && state.data.grading;
    if (!gradingData || gradingData.scaleSource !== "college") return;
    const college = collegeGradingScale();
    if (JSON.stringify(gradingData.scale) !== JSON.stringify(college)) gradingData.scale = college;
  }

  function render() {
    window.clearTimeout(state.renderTimer);
    state.renderTimer = null;
    syncCollegeScale();
    renderHeader();
    const main = document.getElementById("main");
    main.textContent = "";
    appendChildren(main, [
      renderInstructorInformation(),
      renderCourseInformation(),
      renderCollegePolicies(),
      renderCoursePolicies(),
      renderGrading(),
      renderCalendar()
    ]);
    renderFooter();
    if (config.numberSections !== false) numberSections(main);
    renderTableOfContents();
    document.dispatchEvent(new CustomEvent("syllabus:rendered"));
    renderStatusPanel();
    updatePrintFooter();
    document.body.classList.toggle("print-link-urls", Boolean(config.printLinkUrls));
  }

  /* ---------- Unsaved changes ---------- */
  /*
   * The builder never stores a syllabus. It only tracks whether the open syllabus
   * has changes that have not been saved to the instructor's own file.
   */

  function contentVersion() {
    /* The version in effect today: a change waiting for its effective date doesn't count yet. */
    if (state.content.contentVersion) return state.content.contentVersion;
    return (state.content.manifest && state.content.manifest.contentVersion) || "";
  }

  /*
   * Published changes to college content that are in effect, newest first
   * (content-manifest.json "history", without changes waiting for their effective date).
   */
  function contentHistory() {
    if (Array.isArray(state.content.history)) return state.content.history;
    const history = state.content.manifest && state.content.manifest.history;
    return Array.isArray(history) ? history.filter((entry) => entry && typeof entry === "object") : [];
  }

  /* True when nothing has been entered yet. */
  function isBlank(data) {
    const blank = SCTCC.createEmptySyllabusData();
    blank.meta.id = data.meta.id;
    return JSON.stringify(blank) === JSON.stringify(data);
  }

  function hasUnsavedChanges() {
    return state.dirty && !isBlank(state.data);
  }

  function updateFileStatus() {
    SCTCC.editor.setFileStatus(state.fileName, hasUnsavedChanges());
  }

  /* Called by the editor after every change. */
  function dataChanged() {
    window.clearTimeout(state.renderTimer);
    state.renderTimer = window.setTimeout(render, config.previewDelayMs);
    state.dirty = true;
    updateFileStatus();
  }

  /*
   * Replace the whole syllabus (new, open, sample, clear).
   * options.fileName: the file it came from; options.dirty: whether it still needs saving.
   */
  function replaceData(data, options) {
    const opts = options || {};
    state.data = data;
    state.fileName = opts.fileName || "";
    state.dirty = Boolean(opts.dirty);
    render();
    updateFileStatus();
  }

  /* Called after a successful save. */
  function markSaved(fileName) {
    state.fileName = fileName || state.fileName;
    state.dirty = false;
    updateFileStatus();
  }

  /* ---------- Modes and printing ---------- */

  function setMode(mode) {
    const next = mode === "student" ? "student" : "instructor";
    document.body.setAttribute("data-mode", next);
    const button = document.getElementById("toggle-mode");
    button.setAttribute("aria-pressed", next === "student" ? "true" : "false");
    button.textContent = next === "student" ? "Back to editor" : "Student preview";
  }

  function suggestedFileName() {
    const course = state.data.course;
    const parts = [course.prefix, course.number, course.term, course.year, "Syllabus"]
      .map((part) => String(part || "").trim().replace(/\s+/g, "-").replace(/[^A-Za-z0-9-]/g, ""))
      .filter(Boolean);
    return parts.join("-") || "Syllabus";
  }

  /*
   * Title of the PDF, for example "ITEC 0000 Sample Course Syllabus, Spring 2027".
   * Chrome uses it both as the PDF's title (announced by screen readers, shown in
   * PDF viewers) and as the suggested file name, so characters that file names
   * cannot contain are removed.
   */
  function pdfTitle() {
    const course = state.data.course;
    const clean = (text) => String(text || "").replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim();
    const name = [clean(course.prefix), clean(course.number), clean(course.title), "Syllabus"].filter(Boolean).join(" ");
    const term = [clean(course.term), clean(course.year)].filter(Boolean).join(" ");
    return term ? `${name}, ${term}` : name;
  }

  /* Runs for the Save as PDF button and for the browser's own Print command. */
  function enterPrintMode() {
    if (state.printSnapshot) return;
    if (state.renderTimer) render();
    state.printSnapshot = { mode: document.body.getAttribute("data-mode"), title: document.title };
    document.title = pdfTitle();
    setMode("student");
  }

  function exitPrintMode() {
    if (!state.printSnapshot) return;
    const snapshot = state.printSnapshot;
    state.printSnapshot = null;
    document.title = snapshot.title;
    setMode(snapshot.mode);
  }

  /* Run every check before printing (see js/syllabus-validation.js). */
  function runChecks() {
    if (state.renderTimer) render();
    return SCTCC.validation.validate({
      data: state.data,
      content: state.content,
      previewRoot: document.querySelector(".page"),
      config
    });
  }

  /*
   * Save as PDF button: check first, then guide the instructor through saving.
   * Problems that must be fixed stop printing. The browser's own Print command
   * cannot be stopped, but the same problems are shown in the editor.
   */
  function printToPdf() {
    const result = runChecks();
    SCTCC.printCheck.open(result, {
      fileName: pdfTitle(),
      onPrint: () => {
        enterPrintMode();
        window.print();
      }
    });
  }

  /* Beta feedback link: shown only when the config gives a web address. */
  function setUpFeedbackLink() {
    const link = document.getElementById("toolbar-feedback");
    if (!link) return;
    const url = String(config.feedbackFormUrl || "").trim();
    if (!/^https:\/\//.test(url)) return;
    link.href = url;
    link.hidden = false;
  }

  function bindPageEvents() {
    document.getElementById("toggle-mode").addEventListener("click", () => {
      const next = document.body.getAttribute("data-mode") === "student" ? "instructor" : "student";
      setMode(next);
      announce(next === "student" ? "Showing the student view." : "Showing the editor.");
    });
    document.getElementById("print-pdf").addEventListener("click", printToPdf);
    document.getElementById("toolbar-save").addEventListener("click", () => SCTCC.editor.save(false));
    document.getElementById("toolbar-open").addEventListener("click", () => SCTCC.editor.open());
    window.addEventListener("beforeprint", enterPrintMode);
    window.addEventListener("afterprint", exitPrintMode);
    /* Warn before leaving the page with unsaved changes. */
    window.addEventListener("beforeunload", (event) => {
      if (!hasUnsavedChanges()) return;
      event.preventDefault();
      event.returnValue = "";
    });
  }

  /* ---------- Startup ---------- */

  const app = Object.freeze({
    getData: () => state.data,
    contentReady: () => state.contentPromise,
    collegeTexts: () => state.content.sections
      .filter((entry) => entry.fragment)
      .map((entry) => ({ id: entry.definition.id, title: entry.definition.title, text: entry.fragment.textContent })),
    academicCalendar: () => state.content.academicCalendar || null,
    catalogIndex: () => (state.content && state.content.catalogIndex) || null,
    aiPractices: () => (state.content && state.content.aiPractices) || [],
    mntcGoalNames: () => (state.content && state.content.mntcGoals) || null,
    sampleWording: () => (state.content && state.content.sampleWording) || {},
    loadCatalogFile: (fileName) => SCTCC.contentLoader.loadJsonFile(fileName, config),
    collegeGradingScale,
    collegeGradingScaleLoaded: () => Boolean(state.content && state.content.gradingScale && state.content.gradingScale.length),
    dataChanged,
    replaceData,
    markSaved,
    hasUnsavedChanges,
    contentVersion,
    contentHistory,
    isBlank: () => isBlank(state.data),
    fileName: () => state.fileName,
    suggestedFileName,
    pdfTitle,
    runChecks,
    showEditor: () => setMode("instructor")
  });

  async function init() {
    /* Remove any syllabus copies left in this browser by earlier preview builds. */
    const erased = SCTCC.files.eraseBrowserCopies(config.legacyStoragePrefixes || []);

    state.data = SCTCC.createEmptySyllabusData();
    setMode(config.mode);
    bindPageEvents();
    setUpFeedbackLink();
    SCTCC.editor.init(app);
    /* "[… needed]" markers in the syllabus open the editor at their field. */
    const page = document.querySelector(".page");
    if (page) {
      page.addEventListener("click", (event) => {
        const marker = event.target.closest("button.missing-link[data-go-path]");
        if (marker) SCTCC.editor.focusField(marker.getAttribute("data-go-path"));
      });
    }
    SCTCC.calendarBridge.init(app);
    render(); /* show the blank syllabus immediately while college content loads */
    updateFileStatus();
    if (erased) {
      SCTCC.editor.showMessages("info", "Removed syllabus copies that an earlier preview of this builder had kept in this browser.",
        ["The builder no longer stores syllabi. Open your saved file to keep working."]);
    }

    state.contentPromise = SCTCC.contentLoader.loadContent(config);
    SCTCC.startScreen.init(app);
    SCTCC.catalogFill.init(app);
    /* index.html?example opens the sample course directly (a link for demonstrations). */
    const openExample = new URLSearchParams(window.location.search).has("example");
    if (!openExample) SCTCC.startScreen.show();
    state.content = await state.contentPromise;
    if (openExample) SCTCC.editor.loadSample({ fromLink: true });
    render();
    SCTCC.editor.refreshCollegeDates();
    SCTCC.editor.refreshGrading(); /* the college grading scale has loaded */
    SCTCC.editor.refreshCatalog(); /* the catalog list has loaded */
    SCTCC.editor.refreshAiPractices(); /* the course AI practices have loaded */
    SCTCC.editor.refreshSampleWording(); /* the sample wording has loaded */
    document.body.classList.add("content-ready");

    announce(state.content.errors.length
      ? `Builder ready, with ${state.content.errors.length} college content problem(s).`
      : "Builder ready.");
  }

  document.addEventListener("DOMContentLoaded", init);
})();
