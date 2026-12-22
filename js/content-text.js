/*
 * SCTCC Syllabus Builder — plain text <-> college content HTML
 *
 * The College Content Editor shows a college section as plain text, so content owners never
 * see HTML. These rules turn a fragment's HTML into that text and back again:
 *
 *   Each line is its own paragraph (blank lines are ignored).
 *   - Bullet item              (a line starting with "- ")
 *       - Sub-bullet           (four spaces, then "- ")
 *   1. Numbered item           (a line starting with a number and ". ")
 *   **bold**   *italic*   ***bold italic***
 *   [link text](https://www.sctcc.edu/page)
 *   {Withdrawal date}          an instructor fill-in, kept exactly as it was
 *   \*  \{  \}  \[  \]  \\         a backslash shows the next character as itself
 *
 * Only the tags college content uses are produced: p, ul, ol, li, strong, em, a, and the
 * fill-in span. Everything is escaped, so typed < and & stay text.
 */
(function () {
  "use strict";

  /* Friendly names for the instructor fill-ins (data-field). Unknown fields use their key. */
  const FIELD_LABELS = {
    "course.withdrawalDate": "Withdrawal date",
    "policies.acceptedFileFormats": "Accepted file formats",
    "course.dropDate": "Drop date",
    "course.startDate": "Course start date",
    "course.endDate": "Course end date"
  };

  const INDENT = "    ";
  /* Characters that mean something in the plain text; a backslash before one shows it as itself. */
  const ESCAPABLE = /[\\*{}[\]]/g;
  /* Private-use characters stand in for escaped characters while a line is converted. */
  const ESCAPE_BASE = 0xE000;
  const LIST_MARKER = /^( *)(- |\* |• |(\d{1,2})[.)] )(.*)$/;

  /* Plain text from a text node: special characters get a backslash. */
  function escapeMarkers(text) {
    return text.replace(ESCAPABLE, (character) => `\\${character}`);
  }

  /*
   * A link in the plain text: [words](address). Words may hold [brackets]; the address may
   * hold spaces (changed to %20) and one level of (parentheses), as many web addresses do.
   */
  /*
   * Every web link is made secure: http:// becomes https://, and an address typed without
   * one (www.sctcc.edu/page or sctcc.edu/page) gets https:// in front. mailto:, tel:, and
   * page anchors are left alone. Content owners don't need to check this themselves.
   */
  function secureAddress(address) {
    const value = String(address || "").trim();
    if (/^http:\/\//i.test(value)) return `https://${value.slice(7)}`;
    if (/^(https:|mailto:|tel:|#)/i.test(value)) return value;
    if (/^(www\.)?[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}(\/\S*)?$/i.test(value) && !value.includes("@")) return `https://${value}`;
    return value;
  }

  const LINK_SOURCE = "\\[((?:[^\\[\\]]|\\[[^\\[\\]]*\\])+)\\]\\(((?:[^()\\n]|\\([^()\\n]*\\))*)\\)";

  function escapeHtml(text) {
    return String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }

  function escapeAttr(text) {
    return escapeHtml(text).replace(/"/g, "&quot;");
  }

  /* ---------------- HTML -> plain text ---------------- */

  /*
   * Reads a fragment (the whole file text) and returns:
   *   header  — the leading comment block, kept as it is
   *   text    — the plain text to edit
   *   fields  — each fill-in: { label, html } so it can be put back exactly
   *   classes — paragraph classes by position (only the mission statement has one)
   */
  function fromHtml(fileText) {
    const headerMatch = /^\s*<!--[\s\S]*?-->\s*/.exec(fileText);
    const header = headerMatch ? headerMatch[0].trim() : "";
    const bodyHtml = headerMatch ? fileText.slice(headerMatch[0].length) : fileText;
    const doc = new DOMParser().parseFromString(`<!DOCTYPE html><html><body>${bodyHtml}</body></html>`, "text/html");
    const fields = [];
    const classes = [];
    const lines = [];
    let paragraphIndex = 0;

    function fieldToken(span) {
      const key = span.getAttribute("data-field") || "";
      const label = FIELD_LABELS[key] || key;
      if (!fields.some((field) => field.label === label)) fields.push({ label, key, html: span.outerHTML });
      return `{${label}}`;
    }

    /* Inline content to text with **, *, [](), {} markers. */
    function inline(node) {
      let out = "";
      node.childNodes.forEach((child) => {
        if (child.nodeType === Node.TEXT_NODE) {
          out += escapeMarkers(child.nodeValue.replace(/\s+/g, " "));
          return;
        }
        if (child.nodeType !== Node.ELEMENT_NODE) return;
        const tag = child.tagName.toLowerCase();
        if (tag === "span" && child.hasAttribute("data-field")) out += fieldToken(child);
        else if (tag === "strong" || tag === "b") {
          const only = child.children.length === 1 && child.firstElementChild.tagName.toLowerCase() === "em" && child.textContent.trim() === child.firstElementChild.textContent.trim();
          out += only ? `***${inline(child.firstElementChild).trim()}***` : `**${inline(child).trim()}**`;
        } else if (tag === "em" || tag === "i") out += `*${inline(child).trim()}*`;
        else if (tag === "a") out += `[${inline(child).trim()}](${child.getAttribute("href") || ""})`;
        else if (tag === "br") out += " ";
        else out += inline(child);
      });
      return out;
    }

    function list(element, depth) {
      const ordered = element.tagName.toLowerCase() === "ol";
      let number = 1;
      Array.from(element.children).forEach((item) => {
        if (item.tagName.toLowerCase() !== "li") return;
        const clone = item.cloneNode(true);
        const sublists = Array.from(clone.children).filter((child) => /^(ul|ol)$/i.test(child.tagName));
        sublists.forEach((sub) => sub.remove());
        const marker = ordered ? `${number}. ` : "- ";
        number += 1;
        lines.push(`${INDENT.repeat(depth)}${marker}${inline(clone).trim()}`);
        Array.from(item.children).filter((child) => /^(ul|ol)$/i.test(child.tagName)).forEach((sub) => list(sub, depth + 1));
      });
    }

    Array.from(doc.body.childNodes).forEach((node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        if (node.nodeValue.trim()) { lines.push(""); lines.push(node.nodeValue.trim()); }
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      const tag = node.tagName.toLowerCase();
      if (lines.length) lines.push("");
      if (tag === "ul" || tag === "ol") list(node, 0);
      else {
        classes[paragraphIndex] = node.getAttribute("class") || "";
        paragraphIndex += 1;
        const line = inline(node).trim();
        /* A paragraph that starts like a list item ("1. ", "- ") keeps a backslash so it stays a paragraph. */
        lines.push(LIST_MARKER.test(line) ? `\\${line}` : line);
      }
    });

    return { header, text: lines.join("\n").replace(/\n{3,}/g, "\n\n").trim(), fields, classes };
  }

  /* ---------------- plain text -> HTML ---------------- */

  /* Escaped characters (\*, \{ …) become private-use stand-ins, so no pattern below matches them. */
  function hideEscapes(text) {
    return text.replace(/\\([\\*{}[\]])/g, (match, character) => String.fromCharCode(ESCAPE_BASE + character.charCodeAt(0)));
  }

  function showEscapes(text) {
    return text.replace(/[-]/g, (character) => String.fromCharCode(character.charCodeAt(0) - ESCAPE_BASE));
  }

  /*
   * Inline markers to HTML. Bold and italic may hold each other (**bold *italic* bold**);
   * a * with a space after it (5 * 3) or no partner stays a plain asterisk and gets a warning.
   */
  const INLINE_PATTERN = new RegExp([
    "(\\{([^{}]+)\\})",
    `(${LINK_SOURCE})`,
    "(\\*\\*\\*(?![\\s*])([^*]*?[^\\s*])\\*\\*\\*)",
    "(\\*\\*(?![\\s*])((?:[^*]|\\*[^*\\s][^*]*\\*)*?(?:[^\\s*]|\\*[^*\\s][^*]*\\*))\\*\\*)",
    "(\\*(?![\\s*])((?:[^*]|\\*\\*[^*\\s][^*]*\\*\\*)*?(?:[^\\s*]|\\*\\*[^*\\s][^*]*\\*\\*))\\*)"
  ].join("|"));

  function inlineToHtml(text, fields, problems, lineNumber) {
    let out = "";
    let rest = text;
    const plain = (value) => {
      if (value.includes("*") && !problems.some((problem) => problem.line === lineNumber && problem.kind === "asterisk")) {
        problems.push({ level: "warning", kind: "asterisk", line: lineNumber, message: "An asterisk (*) here has no partner, so it shows as a plain *. If you meant bold or italic, put a matching * right after the words (no space). To show * on purpose, type \\*." });
      }
      return escapeHtml(showEscapes(value));
    };
    while (rest.length) {
      const match = INLINE_PATTERN.exec(rest);
      if (!match) { out += plain(rest); break; }
      out += plain(rest.slice(0, match.index));
      if (match[1]) {
        const label = showEscapes(match[2]).trim().toLowerCase();
        const field = fields.find((candidate) => candidate.label.toLowerCase() === label);
        if (field) out += field.html;
        else {
          problems.push({ level: "error", line: lineNumber, message: `“{${showEscapes(match[2])}}” is not one of this section’s fill-ins. Fill-ins can’t be added here; remove the curly brackets, or ask the reviewer.` });
          out += escapeHtml(showEscapes(match[0]));
        }
      } else if (match[3]) {
        let address = secureAddress(showEscapes(match[5]));
        if (/\s/.test(address)) {
          problems.push({ level: "warning", line: lineNumber, message: `The web address for “${showEscapes(match[4]).trim()}” has spaces; they were changed to %20. Check that the link opens the right page.` });
          address = address.replace(/\s+/g, "%20");
        }
        out += `<a href="${escapeAttr(address)}">${inlineToHtml(match[4].trim(), fields, problems, lineNumber)}</a>`;
      } else if (match[6]) {
        out += `<strong><em>${inlineToHtml(match[7], fields, problems, lineNumber)}</em></strong>`;
      } else if (match[8]) {
        out += `<strong>${inlineToHtml(match[9], fields, problems, lineNumber)}</strong>`;
      } else if (match[10]) {
        out += `<em>${inlineToHtml(match[11], fields, problems, lineNumber)}</em>`;
      }
      rest = rest.slice(match.index + match[0].length);
    }
    return out;
  }

  /*
   * Plain text -> the body HTML of a fragment, formatted like the existing files.
   * `source` is what fromHtml returned for the current version (for fill-ins and classes).
   */
  function toHtml(text, source) {
    const fields = (source && source.fields) || [];
    const classes = (source && source.classes) || [];
    const problems = [];
    const blocks = [];
    let paragraphIndex = 0;
    let listStack = [];

    function closeLists(toDepth) {
      while (listStack.length > toDepth) {
        const done = listStack.pop();
        const html = renderList(done);
        if (listStack.length) {
          const parent = listStack[listStack.length - 1];
          parent.items[parent.items.length - 1].children.push(html);
        } else blocks.push(html);
      }
    }

    function renderList(entry) {
      const pad = "  ".repeat(entry.depth * 2);
      const items = entry.items.map((item) => item.children.length
        ? `${pad}  <li>${item.html}\n${item.children.map((child) => child.replace(/^/gm, "    ")).join("\n")}\n${pad}  </li>`
        : `${pad}  <li>${item.html}</li>`);
      return `${pad}<${entry.tag}>\n${items.join("\n")}\n${pad}</${entry.tag}>`;
    }

    String(text).replace(/\r\n?/g, "\n").split("\n").forEach((rawLine, index) => {
      const lineNumber = index + 1;
      /* Tabs count as four spaces; Word's "o" and "▪" sub-bullets become "- ". */
      const line = rawLine.replace(/\t/g, INDENT).replace(/\s+$/, "").replace(/^( {2,})[o▪◦§] /, "$1- ");
      if (!line.trim()) { closeLists(0); return; }
      /* A backslash before a list marker ("\\1. ") keeps the line a paragraph. */
      const escapedMarker = /^\s*\\(- |\* |• |\d{1,2}[.)] )/.test(line);
      const itemMatch = escapedMarker ? null : LIST_MARKER.exec(hideEscapes(line));
      if (itemMatch) {
        /* Two or more leading spaces make a sub-item, one level under the item above it. */
        const indent = itemMatch[1].length;
        const depth = Math.min(indent >= 2 ? Math.max(1, Math.round(indent / INDENT.length)) : 0, listStack.length);
        const tag = itemMatch[3] ? "ol" : "ul";
        closeLists(depth + 1);
        if (listStack.length === depth + 1 && listStack[depth].tag !== tag) closeLists(depth);
        if (listStack.length < depth + 1) listStack.push({ tag, depth, items: [] });
        listStack[depth].items.push({ html: inlineToHtml(itemMatch[4].trim(), fields, problems, lineNumber), children: [] });
        return;
      }
      closeLists(0);
      const cls = classes[paragraphIndex];
      paragraphIndex += 1;
      const words = hideEscapes(escapedMarker ? line.trim().replace(/^\\(?=[-•\d])/, "") : line.trim());
      blocks.push(`<p${cls ? ` class="${escapeAttr(cls)}"` : ""}>${inlineToHtml(words, fields, problems, lineNumber)}</p>`);
    });
    closeLists(0);
    return { html: blocks.join("\n"), problems };
  }

  /* The whole file: the header comment (reviewed date updated) and the new body. */
  function toFile(text, source, options) {
    const converted = toHtml(text, source);
    let header = (source && source.header) || "";
    const today = (options && options.date) || "";
    if (header && today) {
      header = /LAST-REVIEWED:\s*[^\n]*/.test(header)
        ? header.replace(/LAST-REVIEWED:\s*[^\n]*/, `LAST-REVIEWED: ${today}`)
        : header.replace(/-->$/, `  LAST-REVIEWED: ${today}\n-->`);
    }
    if (header && options && options.version) {
      header = /VERSION:\s*[^\n]*/.test(header)
        ? header.replace(/VERSION:\s*[^\n]*/, `VERSION: ${options.version}`)
        : header.replace(/(\n\s*LAST-REVIEWED:[^\n]*)/, `$1\n  VERSION: ${options.version}`);
    }
    if (header && options && options.effectiveDate) {
      header = /EFFECTIVE:\s*[^\n]*/.test(header)
        ? header.replace(/EFFECTIVE:\s*[^\n]*/, `EFFECTIVE: ${options.effectiveDate}`)
        : header.replace(/(\n\s*VERSION:[^\n]*)/, `$1\n  EFFECTIVE: ${options.effectiveDate}`);
    }
    if (header && options && options.editedBy) {
      const note = `EDITED: ${today} by ${options.editedBy} with the College Content Editor`;
      header = /\n\s*EDITED:[^\n]*/.test(header)
        ? header.replace(/(\n\s*)EDITED:[^\n]*/, `$1${note}`)
        : header.replace(/(\n\s*LAST-REVIEWED:[^\n]*)/, `$1\n  ${note}`);
    }
    if (header && options && options.reviewedBy) {
      const note = `REVIEWED: ${today} by ${options.reviewedBy}, no wording change`;
      header = /\n\s*REVIEWED:[^\n]*/.test(header)
        ? header.replace(/(\n\s*)REVIEWED:[^\n]*/, `$1${note}`)
        : header.replace(/(\n\s*LAST-REVIEWED:[^\n]*)/, `$1\n  ${note}`);
    }
    return { file: `${header ? `${header}\n` : ""}${converted.html}\n`, problems: converted.problems };
  }

  /* ---------------- checks a content owner sees while typing ---------------- */

  const PLACEHOLDERS = /\b(XXX+|TBD|TBA|YOUR NAME|GIVE (WITHDRAWAL )?DATE|COURSE NAME|DATE HERE|INSERT [A-Z ]+)\b/;

  function check(text, source) {
    const problems = toHtml(text, source).problems.map(({ kind, ...problem }) => problem);
    const fields = (source && source.fields) || [];
    if (!String(text).trim()) problems.push({ level: "error", message: "The section is empty. Type the text, or choose Start over to bring back the current version." });

    String(text).split("\n").forEach((rawLine, index) => {
      const lineNumber = index + 1;
      const line = hideEscapes(rawLine);
      const linkPattern = new RegExp(LINK_SOURCE, "g");
      Array.from(line.matchAll(linkPattern)).forEach((link) => {
        const words = showEscapes(link[1]).trim();
        const address = secureAddress(showEscapes(link[2]));
        if (!words) problems.push({ level: "error", line: lineNumber, message: "A link has no words to click. Put the words between [ and ]." });
        if (!/^(https:\/\/|mailto:|tel:)/i.test(address)) problems.push({ level: "error", line: lineNumber, message: `The link “${words}” needs a web address, such as https://www.sctcc.edu/page (or mailto: for an email address).` });
        if (/^(here|click here|this link|link|more|read more|this)$/i.test(words)) problems.push({ level: "warning", line: lineNumber, message: `Link words “${words}” don’t say where the link goes. Screen-reader users hear links on their own, so use words like “Complaint and grievance policy”.` });
      });
      const withoutLinks = line.replace(linkPattern, "$1");
      if (/\[[^\]]*\]\s+\(/.test(withoutLinks)) problems.push({ level: "error", line: lineNumber, message: "A link has a space between ] and (. Remove it so the link works." });
      else if (/\]\(/.test(withoutLinks) || /\[[^\]]*$/.test(withoutLinks)) problems.push({ level: "error", line: lineNumber, message: "A link is not finished. Links are written [words](https://address)." });
      /* Look outside links only: a link whose words are its address is already a link. */
      const bare = line.replace(linkPattern, " ").match(/\b(https?:\/\/[^\s)]+|www\.[^\s)]+)/);
      if (bare) problems.push({ level: "warning", line: lineNumber, message: `The web address ${bare[1]} is shown as plain text. Make it a link with words, using the Link button.` });
      const placeholder = PLACEHOLDERS.exec(withoutLinks);
      if (placeholder) problems.push({ level: "warning", line: lineNumber, message: `“${placeholder[1]}” looks like a placeholder left from a template.` });
    });

    fields.forEach((field) => {
      if (!String(text).toLowerCase().includes(`{${field.label.toLowerCase()}}`)) {
        problems.push({ level: "error", message: `The fill-in {${field.label}} is missing. Instructors’ ${field.label.toLowerCase()} goes there; put {${field.label}} back where it belongs, or choose Start over.` });
      }
    });
    return problems;
  }

  window.SCTCC = window.SCTCC || {};
  window.SCTCC.contentText = { fromHtml, toHtml, toFile, check, secureAddress, FIELD_LABELS, LIST_MARKER };
})();
