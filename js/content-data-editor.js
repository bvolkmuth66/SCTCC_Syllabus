/*
 * SCTCC Syllabus Builder — College Content Editor: dates and lists
 *
 * Forms for the college content that is data rather than wording:
 *   - Important dates (content/academic-calendar.json): each term's dates,
 *     drop and withdraw deadlines, no-class days, and whether Academic Affairs
 *     has confirmed them.
 *   - Course AI practices (content/ai-practices.json): the practices faculty can
 *     start their course AI statement from.
 *
 * content-editor.js uses this for step 2 (the form), the checks, the list of
 * changes in step 3, and the updated file the reviewer downloads.
 */
window.SCTCC = window.SCTCC || {};

(function () {
  "use strict";

  const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
  const TERMS = ["Fall", "Spring", "Summer"];
  const TERM_ORDER = { Spring: 1, Summer: 2, Fall: 3 };
  const DATE_FIELDS = [
    ["startDate", "First day of the term"],
    ["endDate", "Last day of the term"],
    ["finalsStart", "Final exam week begins"],
    ["finalsEnd", "Final exam week ends"],
    ["lastDayToDrop", "Last day to drop (full-semester courses)"],
    ["lastDayToWithdraw", "Last day to withdraw (full-semester courses)"]
  ];
  const STATUS = [
    ["published", "Copied from the published academic calendar (not yet confirmed)"],
    ["official", "Confirmed by Academic Affairs"],
    ["sample", "Sample dates only (not real)"]
  ];

  function el(tag, attrs, ...children) {
    const node = document.createElement(tag);
    Object.entries(attrs || {}).forEach(([key, value]) => {
      if (value === null || value === undefined || value === false) return;
      node.setAttribute(key, value === true ? "" : value);
    });
    children.flat().forEach((child) => {
      if (child === null || child === undefined || child === false) return;
      node.append(child instanceof Node ? child : String(child));
    });
    return node;
  }

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function formatDate(iso) {
    if (!ISO_DATE.test(iso || "")) return iso || "(blank)";
    const [y, m, d] = iso.split("-").map(Number);
    return new Date(y, m - 1, d).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  }

  const termName = (term) => `${term.term} ${term.year}`;
  const sortTerms = (terms) => terms.sort((a, b) => (Number(a.year) - Number(b.year)) || (TERM_ORDER[a.term] - TERM_ORDER[b.term]));

  /* ================= Important dates ================= */

  const calendar = {
    title: "Important dates (academic calendar)",
    intro: "These dates fill in every instructor’s syllabus: the term’s first and last days, final exam week, drop and withdraw deadlines, and the days with no classes. Tick “Confirmed” for a term once you have checked its dates against the official academic calendar.",

    render(data, container, changed) {
      const draw = () => {
        container.replaceChildren(
          el("div", { class: "ce-field" },
            el("label", { for: "cd-status" }, "Status of these dates"),
            (() => {
              const select = el("select", { id: "cd-status" }, STATUS.map(([value, text]) => el("option", { value }, text)));
              select.value = STATUS.some(([value]) => value === data.status) ? data.status : "published";
              select.addEventListener("change", () => { data.status = select.value; changed(); });
              return select;
            })()),
          ...sortTerms(data.terms).map((term, index) => termFieldset(term, index)),
          el("fieldset", { class: "cd-add-term" },
            el("legend", null, "Add a term"),
            el("div", { class: "cd-row" },
              el("div", { class: "ce-field" }, el("label", { for: "cd-new-term" }, "Term"),
                el("select", { id: "cd-new-term" }, TERMS.map((name) => el("option", { value: name }, name)))),
              el("div", { class: "ce-field" }, el("label", { for: "cd-new-year" }, "Year"),
                el("input", { type: "text", id: "cd-new-year", inputmode: "numeric", maxlength: "4", value: String(new Date().getFullYear() + 1) })),
              el("button", { type: "button", "data-cd": "add-term" }, "Add this term"))));
      };

      const termFieldset = (term, index) => {
        const id = `cd-${term.term}-${term.year}`;
        const dateInput = (field, label) => {
          const input = el("input", { type: "date", id: `${id}-${field}`, value: term[field] || "" });
          input.addEventListener("change", () => { term[field] = input.value; changed(); });
          return el("div", { class: "ce-field" }, el("label", { for: `${id}-${field}` }, label), input);
        };
        const confirmed = el("input", { type: "checkbox", id: `${id}-verified`, checked: term.verified === true });
        confirmed.addEventListener("change", () => { term.verified = confirmed.checked; changed(); });

        const rows = (term.noClassDates || []).map((item, rowIndex) => {
          const dateBox = el("input", { type: "date", id: `${id}-nc-${rowIndex}-date`, value: item.date || "" });
          const labelBox = el("input", { type: "text", id: `${id}-nc-${rowIndex}-label`, value: item.label || "" });
          dateBox.addEventListener("change", () => { item.date = dateBox.value; changed(); });
          labelBox.addEventListener("input", () => { item.label = labelBox.value; changed(); });
          return el("tr", null,
            el("td", null, el("label", { for: dateBox.id, class: "visually-hidden" }, `No-class date ${rowIndex + 1}`), dateBox),
            el("td", null, el("label", { for: labelBox.id, class: "visually-hidden" }, `What it is (no-class date ${rowIndex + 1})`), labelBox),
            el("td", null, el("button", { type: "button", class: "ce-quiet-small", "data-cd": "remove-day", "data-term": index, "data-row": rowIndex,
              "aria-label": `Remove no-class date ${rowIndex + 1}${item.date ? ` (${formatDate(item.date)})` : ""}` }, "Remove")));
        });

        return el("fieldset", { class: "cd-term", id, "data-term": index },
          el("legend", null, termName(term)),
          el("div", { class: "cd-confirm" }, confirmed,
            el("label", { for: `${id}-verified` }, `Confirmed: I checked these ${termName(term)} dates against the official academic calendar`)),
          el("div", { class: "cd-grid" }, DATE_FIELDS.map(([field, label]) => dateInput(field, label))),
          el("p", { class: "cd-hint" }, "Drop and withdraw deadlines vary for courses shorter than the full semester; leave them blank if the college does not publish one date for everyone."),
          el("table", { class: "cd-days" },
            el("caption", null, `Days with no classes in ${termName(term)}`),
            el("thead", null, el("tr", null, el("th", { scope: "col" }, "Date"), el("th", { scope: "col" }, "What it is"), el("th", { scope: "col" }, el("span", { class: "visually-hidden" }, "Remove")))),
            el("tbody", null, rows.length ? rows : el("tr", null, el("td", { colspan: "3" }, "None yet.")))),
          el("div", { class: "ce-actions" },
            el("button", { type: "button", "data-cd": "add-day", "data-term": index }, `Add a no-class date to ${termName(term)}`),
            el("button", { type: "button", class: "ce-quiet-small", "data-cd": "remove-term", "data-term": index }, `Remove ${termName(term)}`)));
      };

      container.onclick = (event) => {
        const button = event.target.closest("[data-cd]");
        if (!button) return;
        const action = button.getAttribute("data-cd");
        const term = data.terms[Number(button.getAttribute("data-term"))];
        if (action === "add-day") {
          term.noClassDates = term.noClassDates || [];
          term.noClassDates.push({ date: "", label: "" });
          draw();
          changed();
          const rowIndex = term.noClassDates.length - 1;
          const box = document.getElementById(`cd-${term.term}-${term.year}-nc-${rowIndex}-date`);
          if (box) box.focus();
        } else if (action === "remove-day") {
          term.noClassDates.splice(Number(button.getAttribute("data-row")), 1);
          draw();
          changed();
          const add = container.querySelector(`#cd-${term.term}-${term.year} [data-cd="add-day"]`);
          if (add) add.focus();
        } else if (action === "remove-term") {
          if (!window.confirm(`Remove ${termName(term)} and all of its dates?`)) return;
          data.terms.splice(data.terms.indexOf(term), 1);
          draw();
          changed();
          document.getElementById("cd-status").focus();
        } else if (action === "add-term") {
          const name = document.getElementById("cd-new-term").value;
          const year = document.getElementById("cd-new-year").value.trim();
          if (!/^\d{4}$/.test(year)) { window.alert("Type the year as four digits, for example 2027."); return; }
          if (data.terms.some((existing) => existing.term === name && String(existing.year) === year)) {
            window.alert(`${name} ${year} is already in the list.`);
            return;
          }
          data.terms.push({ term: name, year, verified: false, startDate: "", endDate: "", finalsStart: "", finalsEnd: "", lastDayToDrop: "", lastDayToWithdraw: "", noClassDates: [] });
          draw();
          changed();
          const first = document.getElementById(`cd-${name}-${year}-startDate`);
          if (first) first.focus();
        }
      };
      draw();
    },

    check(data) {
      const problems = [];
      const seen = new Set();
      (data.terms || []).forEach((term) => {
        const name = termName(term);
        const at = `cd-${term.term}-${term.year}`;
        if (seen.has(name)) problems.push({ level: "error", message: `${name} is listed twice.`, target: at });
        seen.add(name);
        const d = (field) => term[field] || "";
        if (!d("startDate") || !d("endDate")) problems.push({ level: "error", message: `${name}: the first and last day of the term are needed.`, target: `${at}-${d("startDate") ? "endDate" : "startDate"}` });
        if (d("startDate") && d("endDate") && d("endDate") <= d("startDate")) problems.push({ level: "error", message: `${name}: the last day must be after the first day.`, target: `${at}-endDate` });
        if (d("finalsStart") && d("finalsEnd") && d("finalsEnd") < d("finalsStart")) problems.push({ level: "error", message: `${name}: final exam week ends before it begins.`, target: `${at}-finalsEnd` });
        ["finalsStart", "finalsEnd", "lastDayToDrop", "lastDayToWithdraw"].forEach((field) => {
          if (d(field) && d("startDate") && d("endDate") && (d(field) < d("startDate") || d(field) > d("endDate"))) {
            const label = DATE_FIELDS.find(([key]) => key === field)[1];
            problems.push({ level: "error", message: `${name}: “${label}” (${formatDate(d(field))}) is outside the term.`, target: `${at}-${field}` });
          }
        });
        if (d("lastDayToDrop") && d("lastDayToWithdraw") && d("lastDayToWithdraw") <= d("lastDayToDrop")) {
          problems.push({ level: "error", message: `${name}: the last day to withdraw must be after the last day to drop.`, target: `${at}-lastDayToWithdraw` });
        }
        if (!d("finalsStart") && term.term !== "Summer") problems.push({ level: "warning", message: `${name}: no final exam week. Syllabi will not be checked against it.`, target: `${at}-finalsStart` });
        const days = new Set();
        (term.noClassDates || []).forEach((item, row) => {
          const box = `${at}-nc-${row}`;
          if (!ISO_DATE.test(item.date || "")) problems.push({ level: "error", message: `${name}: no-class date ${row + 1} needs a date (or remove the row).`, target: `${box}-date` });
          else {
            if (d("startDate") && d("endDate") && (item.date < d("startDate") || item.date > d("endDate"))) problems.push({ level: "warning", message: `${name}: ${formatDate(item.date)} is outside the term, so syllabi will not show it.`, target: `${box}-date` });
            if (days.has(item.date)) problems.push({ level: "warning", message: `${name}: ${formatDate(item.date)} is listed twice.`, target: `${box}-date` });
            days.add(item.date);
          }
          if (!String(item.label || "").trim()) problems.push({ level: "error", message: `${name}: say what no-class date ${row + 1} is, for example “Thanksgiving Holiday - No Classes - College Closed”.`, target: `${box}-label` });
        });
      });
      if (data.status === "official" && (data.terms || []).some((term) => !term.verified)) {
        problems.push({ level: "warning", message: "Status says the dates are confirmed, but not every term is ticked as Confirmed.", target: "cd-status" });
      }
      if (data.status === "sample" && (data.terms || []).some((term) => term.verified)) {
        problems.push({ level: "warning", message: "Status says these are sample dates, so syllabi treat every term as unconfirmed, even the ones ticked Confirmed. Change Status if the dates are real.", target: "cd-status" });
      }
      return problems;
    },

    changes(before, after) {
      const list = [];
      if (before.status !== after.status) {
        const text = (value) => (STATUS.find(([key]) => key === value) || [value, value])[1];
        list.push(`Status: “${text(before.status)}” → “${text(after.status)}”`);
      }
      const key = (term) => termName(term);
      const oldTerms = new Map(before.terms.map((term) => [key(term), term]));
      const newTerms = new Map(after.terms.map((term) => [key(term), term]));
      newTerms.forEach((term, name) => {
        const old = oldTerms.get(name);
        if (!old) { list.push(`Added ${name}`); return; }
        DATE_FIELDS.forEach(([field, label]) => {
          if ((old[field] || "") !== (term[field] || "")) list.push(`${name}, ${label}: ${formatDate(old[field])} → ${formatDate(term[field])}`);
        });
        if (Boolean(old.verified) !== Boolean(term.verified)) list.push(`${name}: ${term.verified ? "marked Confirmed" : "no longer marked Confirmed"}`);
        /* Rows compared as date + description, so a date listed twice is still counted. */
        const rows = (t) => (t.noClassDates || []).map((item) => ({ date: item.date || "", label: item.label || "" }));
        const removed = rows(old);
        const added = [];
        rows(term).forEach((item) => {
          const same = removed.findIndex((row) => row.date === item.date && row.label === item.label);
          if (same === -1) added.push(item); else removed.splice(same, 1);
        });
        added.forEach((item) => {
          const relabeled = removed.findIndex((row) => row.date === item.date);
          if (item.date && relabeled !== -1 && added.filter((other) => other.date === item.date).length === 1) {
            list.push(`${name}, ${formatDate(item.date)}: “${removed[relabeled].label}” → “${item.label}”`);
            removed.splice(relabeled, 1);
          } else {
            list.push(`${name}: added no-class date ${formatDate(item.date)} (${item.label || "no description"})`);
          }
        });
        removed.forEach((item) => list.push(`${name}: removed no-class date ${formatDate(item.date)} (${item.label})`));
      });
      oldTerms.forEach((term, name) => { if (!newTerms.has(name)) list.push(`Removed ${name}`); });
      return list;
    },

    toFile(data, options) {
      const out = stamp(data, options);
      sortTerms(out.terms).forEach((term) => {
        term.year = String(term.year);
        term.noClassDates = (term.noClassDates || []).filter((item) => item.date).sort((a, b) => a.date.localeCompare(b.date))
          .map((item) => ({ date: item.date, label: String(item.label || "").trim() }));
      });
      return formatCalendarJson(out);
    }
  };

  /*
   * A copy of the data with the review details set: lastReviewed, lastEditedBy, and (when
   * published) version and effectiveDate, placed together after lastReviewed.
   */
  function stamp(data, options) {
    const source = clone(data);
    source.lastReviewed = options.date;
    if (options.editedBy) source.lastEditedBy = `${options.editedBy}, ${options.date}`;
    if (options.version) source.version = options.version;
    if (options.effectiveDate) source.effectiveDate = options.effectiveDate;
    const placed = ["lastReviewed", "lastEditedBy", "version", "effectiveDate"];
    const out = {};
    Object.keys(source).forEach((key) => {
      if (placed.includes(key) && key !== "lastReviewed") return;
      out[key] = source[key];
      if (key === "lastReviewed") placed.slice(1).forEach((name) => { if (source[name] !== undefined) out[name] = source[name]; });
    });
    return out;
  }

  /* Keep the file's readable layout: one line per no-class date. */
  function formatCalendarJson(data) {
    const text = JSON.stringify(data, null, 2);
    return `${text.replace(/\{\n\s+"date": ("[^"]*"),\n\s+"label": ("(?:[^"\\]|\\.)*")\n\s+\}/g, "{ \"date\": $1, \"label\": $2 }")}\n`;
  }

  /* ================= Course AI practices ================= */

  const aiPractices = {
    title: "Course AI practices",
    intro: "Faculty choose one of these practices as the starting point for their own course AI statement, and may edit it for their course. Edit the wording here; keep each practice’s purpose the same, because faculty choose by its name.",

    render(data, container, changed) {
      container.replaceChildren(...data.practices.map((practice, index) => {
        const id = `ai-${practice.id}`;
        const input = (field, label, multiline, hint) => {
          const box = multiline
            ? el("textarea", { id: `${id}-${field}`, rows: field === "text" ? "6" : "2", "aria-describedby": hint ? `${id}-${field}-hint` : null })
            : el("input", { type: "text", id: `${id}-${field}`, "aria-describedby": hint ? `${id}-${field}-hint` : null });
          box.value = practice[field] || "";
          box.addEventListener("input", () => { practice[field] = box.value; changed(); });
          return el("div", { class: "ce-field" }, el("label", { for: box.id }, label),
            hint ? el("p", { class: "cd-hint", id: `${id}-${field}-hint` }, hint) : null, box);
        };
        return el("fieldset", { class: "cd-term", id, "data-practice": index },
          el("legend", null, practice.name || `Practice ${index + 1}`),
          input("name", "Name faculty choose from", false, "For example: Practice 2: Prescribed"),
          input("summary", "One-line summary shown under the name", false),
          input("text", "Wording copied into the instructor’s course AI statement", true));
      }));
    },

    check(data) {
      const problems = [];
      data.practices.forEach((practice, index) => {
        const id = `ai-${practice.id}`;
        const name = practice.name || `Practice ${index + 1}`;
        if (!String(practice.name || "").trim()) problems.push({ level: "error", message: `Practice ${index + 1} needs a name.`, target: `${id}-name` });
        if (!String(practice.text || "").trim()) problems.push({ level: "error", message: `${name} needs its wording.`, target: `${id}-text` });
        if (/https?:\/\//.test(practice.text || "")) problems.push({ level: "warning", message: `${name}: the wording contains a web address. Check that it belongs there.`, target: `${id}-text` });
        if (!String(practice.summary || "").trim()) problems.push({ level: "warning", message: `${name} has no one-line summary.`, target: `${id}-summary` });
      });
      return problems;
    },

    changes(before, after) {
      const list = [];
      after.practices.forEach((practice) => {
        const old = before.practices.find((item) => item.id === practice.id) || {};
        [["name", "name"], ["summary", "summary"], ["text", "wording"]].forEach(([field, label]) => {
          if ((old[field] || "") !== (practice[field] || "")) list.push(`${old.name || practice.name}: ${label} changed`);
        });
      });
      return list;
    },

    toFile(data, options) {
      const out = stamp(data, options);
      out.practices = out.practices.map((practice) => ({
        id: practice.id, name: practice.name.trim(), summary: String(practice.summary || "").trim(), text: practice.text.trim()
      }));
      return `${JSON.stringify(out, null, 2)}\n`;
    }
  };

  window.SCTCC.contentData = Object.freeze({
    kinds: { calendar, aiPractices },
    clone
  });
})();
