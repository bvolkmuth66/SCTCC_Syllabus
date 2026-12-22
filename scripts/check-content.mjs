#!/usr/bin/env node
/*
 * SCTCC Syllabus Builder — college content check
 *
 * Runs on every pull request that changes the content/ folder (see
 * .github/workflows/check-content.yml), and can be run locally:
 *
 *   node scripts/check-content.mjs                # structure and wording checks
 *   node scripts/check-content.mjs --check-links  # also test that web links respond
 *
 * Errors fail the check. Warnings are shown but do not fail it.
 * No packages are needed (Node 18 or later).
 */
import { readFile, readdir, access } from "node:fs/promises";
import { join, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CONTENT = join(ROOT, "content");
const CHECK_LINKS = process.argv.includes("--check-links");
const IN_ACTIONS = process.env.GITHUB_ACTIONS === "true";

const ALLOWED_TAGS = new Set(["p", "strong", "b", "em", "i", "u", "ul", "ol", "li", "a", "br", "h4", "h5", "span", "blockquote", "abbr", "code"]);
const FORBIDDEN_TAGS = new Set(["script", "style", "iframe", "frame", "object", "embed", "form", "input", "button", "textarea", "select", "template", "link", "meta", "noscript", "svg", "math", "img", "picture", "video", "audio", "canvas", "base"]);
const VOID_TAGS = new Set(["br"]);
const VAGUE_LINK_TEXT = /^(here|click here|link|this link|more|read more)$/i;
const PLACEHOLDERS = [/\bXXX+\b/, /\bYOUR (COURSE )?NAME\b/, /\bCOURSE NAME\b/, /\bGIVE (WITHDRAWAL )?DATE\b/, /\bGIVE TIME\b/, /\bLIST ASSIGNMENT\b/, /\bDATE & TIME\b/, /\bTBD\b/];
/* Manifest keys that name an FAQs file (builder FAQs, College Content Editor FAQs). */
const FAQ_KEYS = ["faqFile", "contentEditorFaqFile"];
const FIELD_NAME = /^[A-Za-z][A-Za-z0-9]*(\.[A-Za-z][A-Za-z0-9]*)*$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

const findings = [];
const links = new Map(); /* url -> [file, line] */

function report(level, file, line, message) {
  findings.push({ level, file: relative(ROOT, file), line, message });
}

function lineOf(text, index) {
  return text.slice(0, index).split("\n").length;
}

function isRealDate(value) {
  if (typeof value !== "string" || !ISO_DATE.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

async function exists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

/*
 * Scheduled versions: a change published before its effective date is kept in its own file
 * ("scheduled": [{ file, version, effectiveDate }] on a section or a dataVersions entry), and
 * the builder uses it from that date on. Returns the entries that are objects.
 */
function scheduledOf(entry) {
  return entry && Array.isArray(entry.scheduled) ? entry.scheduled.filter((item) => item && typeof item === "object") : [];
}

/* Check the shape of a "scheduled" list; returns the file names that exist. */
async function checkScheduledList(manifestFile, label, entry, extension) {
  const usable = [];
  if (entry.scheduled === undefined) return usable;
  if (!Array.isArray(entry.scheduled)) {
    report("error", manifestFile, 1, `${label}: "scheduled" must be a list.`);
    return usable;
  }
  const dates = new Set();
  for (const item of entry.scheduled) {
    if (!item || typeof item !== "object") { report("error", manifestFile, 1, `${label}: a scheduled version is not an object.`); continue; }
    const pattern = extension === ".json" ? /^[a-z0-9][a-z0-9-]*\.json$/ : /^[a-z0-9][a-z0-9-]*\.html$/;
    if (!pattern.test(item.file || "")) { report("error", manifestFile, 1, `${label}: scheduled file "${item.file || ""}" must be lowercase letters, numbers, and hyphens ending in ${extension}.`); continue; }
    if (!isRealDate(item.effectiveDate)) report("error", manifestFile, 1, `${label}: scheduled version ${item.file} needs an effectiveDate like 2027-01-04.`);
    else if (dates.has(item.effectiveDate)) report("error", manifestFile, 1, `${label}: two scheduled versions take effect ${item.effectiveDate}; keep one.`);
    else dates.add(item.effectiveDate);
    if (!item.version) report("error", manifestFile, 1, `${label}: scheduled version ${item.file} has no "version".`);
    if (isRealDate(item.effectiveDate) && isRealDate(entry.effectiveDate) && item.effectiveDate <= entry.effectiveDate) {
      report("warning", manifestFile, 1, `${label}: scheduled version ${item.file} takes effect ${item.effectiveDate}, not after the current version (${entry.effectiveDate}).`);
    }
    if (!(await exists(join(CONTENT, item.file)))) { report("error", manifestFile, 1, `${label}: scheduled file content/${item.file} does not exist. Upload it together with content-manifest.json.`); continue; }
    usable.push(item.file);
  }
  return usable;
}

/* ---------- One content fragment ---------- */

function checkFragment(file, text, extraTags = new Set()) {
  /* Curator header comment */
  const header = /^\s*<!--([\s\S]*?)-->/.exec(text);
  if (!header) {
    report("warning", file, 1, "The file should start with the comment block that names the OWNER, LAST-REVIEWED date, and VERSION.");
  } else {
    const fields = Object.fromEntries(header[1].split(/\r?\n/)
      .map((line) => /^\s*([A-Z][A-Z-]*)\s*:\s*(.+?)\s*$/.exec(line))
      .filter(Boolean)
      .map((match) => [match[1], match[2]]));
    if (!fields.OWNER) report("warning", file, 1, "The header comment has no OWNER line.");
    if (!fields["LAST-REVIEWED"]) report("warning", file, 1, "The header comment has no LAST-REVIEWED line.");
    else if (!isRealDate(fields["LAST-REVIEWED"])) report("error", file, 1, `LAST-REVIEWED "${fields["LAST-REVIEWED"]}" should be a date like 2026-07-01.`);
    if (!fields.VERSION) report("warning", file, 1, "The header comment has no VERSION line.");
  }

  /* Everything after comments is checked as markup */
  const body = text.replace(/<!--[\s\S]*?-->/g, (comment) => comment.replace(/[^\n]/g, " "));

  const stack = [];
  const tagPattern = /<\s*(\/)?\s*([a-zA-Z][a-zA-Z0-9]*)([^>]*)>/g;
  let match;
  while ((match = tagPattern.exec(body))) {
    const closing = Boolean(match[1]);
    const tag = match[2].toLowerCase();
    const attributes = match[3] || "";
    const line = lineOf(body, match.index);

    if (FORBIDDEN_TAGS.has(tag)) {
      if (!closing) report("error", file, line, `<${tag}> is not allowed in college content. It would be removed, so remove it or ask the builder's maintainer.`);
      continue;
    }
    if (!ALLOWED_TAGS.has(tag) && !extraTags.has(tag)) {
      if (!closing) report("warning", file, line, `<${tag}> is not one of the allowed tags; the builder keeps its text but drops the tag.`);
      continue;
    }
    if (!closing) {
      if (/\son[a-z]+\s*=/i.test(attributes)) report("error", file, line, `<${tag}> has an "on…" event attribute. Scripts are not allowed.`);
      if (/\sstyle\s*=/i.test(attributes)) report("warning", file, line, `<${tag}> has a style attribute; the builder removes it.`);
      if (tag === "a") {
        const href = /\shref\s*=\s*("([^"]*)"|'([^']*)')/i.exec(attributes);
        const url = href ? (href[2] ?? href[3] ?? "").trim() : "";
        if (!url) report("error", file, line, "A link has no href (web address).");
        else if (/^javascript:/i.test(url)) report("error", file, line, "javascript: links are not allowed.");
        else if (/^http:\/\//i.test(url)) report("warning", file, line, `Link uses http:// instead of https:// — ${url}`);
        else if (!/^(https:\/\/|mailto:|tel:|#)/i.test(url)) report("error", file, line, `Link address must start with https://, mailto:, tel:, or # — ${url}`);
        if (/^https?:\/\//i.test(url) && !links.has(url)) links.set(url, [file, line]);
        const close = body.indexOf("</a>", match.index);
        const linkText = close > 0 ? body.slice(match.index + match[0].length, close).replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim() : "";
        if (VAGUE_LINK_TEXT.test(linkText)) report("warning", file, line, `Link text "${linkText}" does not say where the link goes. Use text that says where the link goes.`);
      }
      if (tag === "span") {
        const field = /\sdata-field\s*=\s*"([^"]*)"/i.exec(attributes);
        if (field && !FIELD_NAME.test(field[1])) report("error", file, line, `data-field "${field[1]}" is not a valid field name.`);
      }
      if (!VOID_TAGS.has(tag) && !/\/\s*$/.test(attributes)) stack.push({ tag, line });
    } else {
      const index = stack.map((item) => item.tag).lastIndexOf(tag);
      if (index === -1) report("warning", file, line, `</${tag}> has no matching <${tag}>.`);
      else stack.splice(index);
    }
  }
  stack.forEach((item) => {
    if (item.tag !== "li" && item.tag !== "p") report("warning", file, item.line, `<${item.tag}> is never closed.`);
  });

  /* Text checks */
  const textOnly = body.replace(/<[^>]+>/g, " ");
  PLACEHOLDERS.forEach((pattern) => {
    const hit = pattern.exec(textOnly);
    if (hit) report("error", file, lineOf(textOnly, hit.index), `Template placeholder "${hit[0]}" must be replaced with real information.`);
  });
  if (!textOnly.trim()) report("error", file, 1, "The file has no text.");
}

/* ---------- Academic calendar ---------- */

function checkAcademicCalendar(file, text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch (error) {
    report("error", file, 1, `Not valid JSON: ${error.message}`);
    return;
  }
  if (!["sample", "published", "official"].includes(data.status)) {
    report("warning", file, 1, `"status" should be "sample", "published", or "official".`);
  }
  if (data.lastReviewed && !isRealDate(data.lastReviewed)) report("error", file, 1, `"lastReviewed" should be a date like 2026-11-25.`);
  if (!Array.isArray(data.terms)) {
    report("error", file, 1, `There is no "terms" list.`);
    return;
  }
  const seen = new Set();
  data.terms.forEach((term, index) => {
    const name = term && term.term && term.year ? `${term.term} ${term.year}` : `term #${index + 1}`;
    const line = lineOf(text, Math.max(0, text.indexOf(`"year": "${term && term.year}"`)));
    if (!["Fall", "Spring", "Summer"].includes(term.term)) report("error", file, line, `${name}: "term" must be Fall, Spring, or Summer.`);
    if (!/^\d{4}$/.test(String(term.year || ""))) report("error", file, line, `${name}: "year" must be four digits.`);
    if (seen.has(name)) report("error", file, line, `${name} is listed more than once.`);
    seen.add(name);
    ["startDate", "endDate", "finalsStart", "finalsEnd", "lastDayToDrop", "lastDayToWithdraw"].forEach((field) => {
      const value = term[field];
      if (value && !isRealDate(value)) report("error", file, line, `${name}: "${field}" (${value}) is not a real date like 2027-01-11.`);
    });
    if (!term.startDate || !term.endDate) report("error", file, line, `${name}: needs "startDate" and "endDate".`);
    if (isRealDate(term.startDate) && isRealDate(term.endDate)) {
      if (term.endDate <= term.startDate) report("error", file, line, `${name}: endDate is not after startDate.`);
      if (term.finalsStart && (term.finalsStart < term.startDate || term.finalsEnd > term.endDate)) {
        report("error", file, line, `${name}: final exam week is outside the semester dates.`);
      }
      if (term.lastDayToWithdraw && term.lastDayToDrop && term.lastDayToWithdraw <= term.lastDayToDrop) {
        report("error", file, line, `${name}: lastDayToWithdraw must be after lastDayToDrop.`);
      }
      (term.noClassDates || []).forEach((item) => {
        if (!isRealDate(item.date)) report("error", file, line, `${name}: no-class date "${item.date}" is not a real date.`);
        else if (item.date < term.startDate || item.date > term.endDate) report("warning", file, line, `${name}: no-class date ${item.date} is outside the semester dates.`);
        if (!String(item.label || "").trim()) report("warning", file, line, `${name}: no-class date ${item.date} has no label.`);
      });
    }
    if (data.status === "official" && term.verified !== true) report("warning", file, line, `${name}: status is "official" but this term is not marked "verified": true.`);
  });
}

/* ---------- Manifest ---------- */

/* content/grading-scale.json: the college default grading scale. */
function checkGradingScale(file, text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch (error) {
    report("error", file, 1, `Not valid JSON: ${error.message}`);
    return;
  }
  const rows = data && Array.isArray(data.scale) ? data.scale : null;
  if (!rows || !rows.length) {
    report("error", file, 1, 'No "scale" list of grades.');
    return;
  }
  const labels = new Set();
  rows.forEach((row, index) => {
    const where = `Grade ${index + 1}`;
    const label = row && typeof row.label === "string" ? row.label.trim() : "";
    if (!label) report("error", file, 1, `${where} has no label.`);
    else if (labels.has(label)) report("error", file, 1, `Grade "${label}" is listed twice.`);
    labels.add(label);
    const { minPercent: min, maxPercent: max } = row || {};
    if (!Number.isFinite(min) || !Number.isFinite(max)) report("error", file, 1, `${label || where}: minPercent and maxPercent must be numbers.`);
    else if (min < 0 || max > 100 || min > max) report("error", file, 1, `${label || where}: ${min}–${max} is not a range between 0 and 100.`);
  });
  const sorted = rows.filter((row) => row && Number.isFinite(row.minPercent) && Number.isFinite(row.maxPercent))
    .sort((a, b) => b.minPercent - a.minPercent);
  for (let index = 1; index < sorted.length; index += 1) {
    const higher = sorted[index - 1];
    const lower = sorted[index];
    if (lower.maxPercent >= higher.minPercent) report("error", file, 1, `${lower.label} (${lower.minPercent}–${lower.maxPercent}) overlaps ${higher.label} (${higher.minPercent}–${higher.maxPercent}).`);
    else if (higher.minPercent - lower.maxPercent > 1) report("warning", file, 1, `Gap between ${lower.label} (up to ${lower.maxPercent}) and ${higher.label} (from ${higher.minPercent}).`);
  }
  if (sorted.length && sorted[0].maxPercent !== 100) report("warning", file, 1, `The top grade ends at ${sorted[0].maxPercent}, not 100.`);
  if (sorted.length && sorted[sorted.length - 1].minPercent !== 0) report("warning", file, 1, `The lowest grade starts at ${sorted[sorted.length - 1].minPercent}, not 0.`);
  if (!data.owner) report("warning", file, 1, 'No "owner" is listed.');
  if (!isRealDate(String(data.lastReviewed || ""))) report("warning", file, 1, '"lastReviewed" is not a date (YYYY-MM-DD).');
}

/*
 * content/catalog-index.json and the catalog files it lists (built from the college
 * catalog PDFs by scripts/build-catalog.py). The builder keeps two catalogs.
 */
async function checkCatalogs(file, text) {
  let index;
  try {
    index = JSON.parse(text);
  } catch (error) {
    report("error", file, 1, `Not valid JSON: ${error.message}`);
    return;
  }
  const catalogs = index && Array.isArray(index.catalogs) ? index.catalogs : [];
  if (!catalogs.length) {
    report("error", file, 1, 'No "catalogs" list.');
    return;
  }
  if (catalogs.length > 2) report("warning", file, 1, `${catalogs.length} catalogs are listed; the builder is meant to keep the current catalog and the one before it.`);
  for (const entry of catalogs) {
    const name = entry && entry.id ? entry.id : "A catalog";
    if (!entry || !/^\d{4}-\d{2}$/.test(entry.id || "")) report("error", file, 1, `${name}: "id" must look like 2026-27.`);
    if (!entry || !entry.label) report("error", file, 1, `${name}: no "label".`);
    if (!entry || !/^catalog-\d{4}-\d{2}\.json$/.test(entry.file || "")) {
      report("error", file, 1, `${name}: "file" must look like catalog-2026-27.json.`);
      continue;
    }
    if (!entry.sourceUrl) report("warning", file, 1, `${name}: no "sourceUrl" (the catalog PDF the course data comes from).`);
    const path = join(CONTENT, entry.file);
    if (!(await exists(path))) {
      report("error", file, 1, `${name}: content/${entry.file} does not exist. The "Build catalog files" workflow writes it.`);
      continue;
    }
    let data;
    try {
      data = JSON.parse(await readFile(path, "utf8"));
    } catch (error) {
      report("error", path, 1, `Not valid JSON: ${error.message}`);
      continue;
    }
    const courses = data && data.courses && typeof data.courses === "object" ? Object.values(data.courses) : [];
    if (courses.length < 100) report("error", path, 1, `Only ${courses.length} courses; the catalog may not have been read correctly.`);
    if (data.id !== entry.id) report("error", path, 1, `"id" is ${data.id}, but catalog-index.json lists ${entry.id}.`);
    const empty = courses.filter((course) => !course.description).length;
    if (empty > courses.length / 10) report("warning", path, 1, `${empty} courses have no description; check the catalog build.`);
  }
}

/* content/mntc-goal-areas.json: MnTC goal area names shown beside the goal numbers. */
function checkMntcGoalAreas(file, text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch (error) {
    report("error", file, 1, `Not valid JSON: ${error.message}`);
    return;
  }
  const goals = data && Array.isArray(data.goals) ? data.goals : [];
  if (!goals.length) report("error", file, 1, 'No "goals" list.');
  const ids = new Set();
  goals.forEach((goal, index) => {
    const id = goal && String(goal.id || "");
    if (!/^(10|[1-9][AB]?)$/.test(id)) report("error", file, 1, `Goal ${index + 1}: "id" must be a goal number such as 6 or 7A.`);
    else if (ids.has(id)) report("error", file, 1, `Goal ${id} is listed twice.`);
    else ids.add(id);
    if (!goal || !String(goal.name || "").trim()) report("error", file, 1, `Goal ${id || index + 1}: no "name".`);
  });
}

/* content/sample-wording.json: sample wording shown beside the instructor's own fields. */
async function checkSampleWording(file, text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch (error) {
    report("error", file, 1, `Not valid JSON: ${error.message}`);
    return;
  }
  const samples = data && Array.isArray(data.samples) ? data.samples : [];
  if (!samples.length) report("error", file, 1, 'No "samples" list.');
  const editor = await readFile(join(CONTENT, "..", "js", "syllabus-editor.js"), "utf8");
  const fields = new Set();
  samples.forEach((sample, index) => {
    const field = String((sample && sample.field) || "");
    const name = field || `Sample ${index + 1}`;
    if (!editor.includes(`"${field}"`)) report("error", file, 1, `${name}: "field" is not a field in the builder.`);
    else if (fields.has(field)) report("error", file, 1, `${name} is listed twice.`);
    fields.add(field);
    const wording = String((sample && sample.text) || "");
    if (!wording.trim()) report("error", file, 1, `${name}: no "text".`);
    /* Any other bracketed blank would reach students, because Save as PDF only stops for this form. */
    if (/[[\]]/.test(wording.replace(/\[fill in: [^\[\]]+\]/g, ""))) report("error", file, 1, `${name}: write each blank as [fill in: what goes here].`);
  });
}

/* content/ai-practices.json: course AI practices faculty can start from. */
function checkAiPractices(file, text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch (error) {
    report("error", file, 1, `Not valid JSON: ${error.message}`);
    return;
  }
  const practices = data && Array.isArray(data.practices) ? data.practices : [];
  if (!practices.length) report("error", file, 1, 'No "practices" list.');
  const ids = new Set();
  practices.forEach((practice, index) => {
    const name = (practice && practice.name) || `Practice ${index + 1}`;
    if (!practice || !/^[a-z0-9-]+$/.test(practice.id || "")) report("error", file, 1, `${name}: "id" must use lowercase letters, numbers, and hyphens.`);
    else if (ids.has(practice.id)) report("error", file, 1, `${name}: id "${practice.id}" is used twice.`);
    else ids.add(practice.id);
    if (!practice || !String(practice.name || "").trim()) report("error", file, 1, `Practice ${index + 1}: no "name".`);
    if (!practice || !String(practice.text || "").trim()) report("error", file, 1, `${name}: no "text".`);
    if (practice && /https?:\/\//.test(practice.text || "")) report("warning", file, 1, `${name}: the text contains a web address; check that it belongs there.`);
  });
}

async function checkManifest() {
  const file = join(CONTENT, "content-manifest.json");
  let manifest;
  try {
    manifest = JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    report("error", file, 1, `content-manifest.json is missing or not valid JSON: ${error.message}`);
    return null;
  }
  if (!Array.isArray(manifest.sections)) {
    report("error", file, 1, `The manifest has no "sections" list.`);
    return null;
  }
  const placements = new Set(Object.keys(manifest.placements || {}));
  const ids = new Set();
  const files = new Set();
  for (const section of manifest.sections) {
    const label = section.id || "(no id)";
    if (!section.id) report("error", file, 1, "A section has no id.");
    if (ids.has(section.id)) report("error", file, 1, `Section "${label}" is listed twice.`);
    ids.add(section.id);
    if (!/^[a-z0-9][a-z0-9-]*\.html$/.test(section.file || "")) {
      report("error", file, 1, `Section "${label}": file name must be lowercase letters, numbers, and hyphens ending in .html.`);
      continue;
    }
    files.add(section.file);
    if (!(await exists(join(CONTENT, section.file)))) report("error", file, 1, `Section "${label}": content/${section.file} does not exist.`);
    if (placements.size && !placements.has(section.placement)) report("error", file, 1, `Section "${label}": unknown placement "${section.placement}".`);
    if (!section.title) report("warning", file, 1, `Section "${label}" has no title.`);
    if (!section.required && !section.optionalKey) report("warning", file, 1, `Optional section "${label}" has no optionalKey, so instructors cannot turn it on.`);
    (await checkScheduledList(file, `Section "${label}"`, section, ".html")).forEach((name) => files.add(name));
  }
  for (const [name, entry] of Object.entries(manifest.dataVersions || {})) {
    if (entry && typeof entry === "object") await checkScheduledList(file, `dataVersions ${name}`, entry, ".json");
  }
  for (const section of manifest.sections) {
    if (!section.placeholderFile) continue;
    files.add(section.placeholderFile);
    if (!/^[a-z0-9][a-z0-9-]*\.html$/.test(section.placeholderFile)) report("error", file, 1, `Section "${section.id}": placeholderFile must be lowercase letters, numbers, and hyphens ending in .html.`);
    else if (!(await exists(join(CONTENT, section.placeholderFile)))) report("error", file, 1, `Section "${section.id}": placeholderFile content/${section.placeholderFile} does not exist.`);
    if (section.pending !== true) report("warning", file, 1, `Section "${section.id}" is no longer pending; remove its placeholderFile.`);
  }
  for (const key of FAQ_KEYS) {
    if (!manifest[key]) continue;
    files.add(manifest[key]);
    if (!(await exists(join(CONTENT, manifest[key])))) report("error", file, 1, `${key} content/${manifest[key]} does not exist.`);
  }
  if (manifest.academicCalendarFile && !(await exists(join(CONTENT, manifest.academicCalendarFile)))) {
    report("error", file, 1, `academicCalendarFile content/${manifest.academicCalendarFile} does not exist.`);
  }
  for (const entry of Object.values(manifest.dataVersions || {})) scheduledOf(entry).forEach((item) => files.add(item.file));
  const SCHEDULED_NAME = /-effective-\d{4}-\d{2}-\d{2}(-\d+)?\.(html|json)$/;
  const publishedScheduled = new Set((Array.isArray(manifest.history) ? manifest.history : []).map((entry) => entry && entry.scheduledFile).filter(Boolean));
  const onDisk = (await readdir(CONTENT)).filter((name) => name.endsWith(".html") || SCHEDULED_NAME.test(name));
  onDisk.filter((name) => !files.has(name)).forEach((name) => {
    if (!SCHEDULED_NAME.test(name)) {
      report("warning", join(CONTENT, name), 1, "This file is not listed in content-manifest.json, so the builder never shows it.");
    } else if (publishedScheduled.has(name)) {
      report("warning", join(CONTENT, name), 1, "This scheduled version has been replaced by a later change and is no longer used. It can be deleted.");
    } else {
      /* A scheduled version uploaded without its manifest would never take effect. */
      report("error", join(CONTENT, name), 1, "This scheduled version is not listed in content-manifest.json, so it would never take effect. Upload the content-manifest.json the College Content Editor downloaded together with this file.");
    }
  });
  return manifest;
}

/* ---------- Versions, effective dates, and the change history ---------- */

/*
 * The College Content Editor gives the reviewer two files to upload together: the changed
 * college file and content-manifest.json. Both record the new version, so a pull request
 * that leaves the manifest out (or edits a file by hand without updating its version) fails.
 */
async function checkVersions(manifest) {
  const file = join(CONTENT, "content-manifest.json");
  const recorded = new Map(); /* content file -> { version, effectiveDate } in the manifest */

  for (const section of manifest.sections) {
    if (!section.file || !(await exists(join(CONTENT, section.file)))) continue;
    const path = join(CONTENT, section.file);
    const header = (/^\s*<!--([\s\S]*?)-->/.exec(await readFile(path, "utf8")) || [])[1] || "";
    const fileVersion = (/^\s*VERSION:\s*(\S+)/m.exec(header) || [])[1] || "";
    const fileEffective = (/^\s*EFFECTIVE:\s*(\S+)/m.exec(header) || [])[1] || "";
    if (!section.version) {
      report("warning", file, 1, `Section "${section.id}" has no "version".`);
    } else if (fileVersion !== section.version) {
      report("error", path, 1, `VERSION in this file is ${fileVersion || "missing"}, but content-manifest.json lists ${section.version} for "${section.id}". Upload the content-manifest.json the College Content Editor downloaded together with this file, or update both by hand.`);
    }
    if (section.effectiveDate !== undefined && !isRealDate(section.effectiveDate)) report("error", file, 1, `Section "${section.id}": effectiveDate "${section.effectiveDate}" should be a date like 2027-01-04.`);
    if (fileEffective && fileEffective !== (section.effectiveDate || "")) report("error", path, 1, `EFFECTIVE in this file is ${fileEffective}, but content-manifest.json lists ${section.effectiveDate || "none"} for "${section.id}".`);
    const versions = [section.version || ""];
    for (const item of scheduledOf(section)) {
      const scheduledPath = join(CONTENT, item.file || "");
      if (!item.file || !(await exists(scheduledPath))) continue;
      const scheduledHeader = (/^\s*<!--([\s\S]*?)-->/.exec(await readFile(scheduledPath, "utf8")) || [])[1] || "";
      const scheduledVersion = (/^\s*VERSION:\s*(\S+)/m.exec(scheduledHeader) || [])[1] || "";
      const scheduledEffective = (/^\s*EFFECTIVE:\s*(\S+)/m.exec(scheduledHeader) || [])[1] || "";
      if (scheduledVersion !== (item.version || "")) report("error", scheduledPath, 1, `VERSION in this file is ${scheduledVersion || "missing"}, but content-manifest.json lists ${item.version || "none"} for this scheduled version of "${section.id}".`);
      if (scheduledEffective && scheduledEffective !== (item.effectiveDate || "")) report("error", scheduledPath, 1, `EFFECTIVE in this file is ${scheduledEffective}, but content-manifest.json lists ${item.effectiveDate || "none"} for this scheduled version of "${section.id}".`);
      versions.push(item.version || "");
    }
    recorded.set(section.file, { version: section.version || "", effectiveDate: section.effectiveDate || "", versions });
  }

  const dataFiles = [manifest.academicCalendarFile, manifest.aiPracticesFile].filter(Boolean);
  const dataVersions = manifest.dataVersions || {};
  for (const name of dataFiles) {
    const path = join(CONTENT, name);
    if (!(await exists(path))) continue;
    let data;
    try { data = JSON.parse(await readFile(path, "utf8")); } catch { continue; } /* reported by the file's own check */
    const entry = dataVersions[name];
    if (!entry || !entry.version) {
      report("warning", file, 1, `"dataVersions" has no version for ${name}.`);
      continue;
    }
    if ((data.version || "") !== entry.version) {
      report("error", path, 1, `"version" in this file is ${data.version || "missing"}, but content-manifest.json lists ${entry.version}. Upload the content-manifest.json the College Content Editor downloaded together with this file, or update both by hand.`);
    }
    if (entry.effectiveDate !== undefined && !isRealDate(entry.effectiveDate)) report("error", file, 1, `dataVersions ${name}: effectiveDate "${entry.effectiveDate}" should be a date like 2027-01-04.`);
    if (data.effectiveDate && data.effectiveDate !== (entry.effectiveDate || "")) report("error", path, 1, `"effectiveDate" in this file is ${data.effectiveDate}, but content-manifest.json lists ${entry.effectiveDate || "none"}.`);
    const versions = [entry.version];
    for (const item of scheduledOf(entry)) {
      const scheduledPath = join(CONTENT, item.file || "");
      if (!item.file || !(await exists(scheduledPath))) continue;
      let scheduledData;
      try { scheduledData = JSON.parse(await readFile(scheduledPath, "utf8")); } catch { report("error", scheduledPath, 1, "This scheduled version is not valid JSON."); continue; }
      if ((scheduledData.version || "") !== (item.version || "")) report("error", scheduledPath, 1, `"version" in this file is ${scheduledData.version || "missing"}, but content-manifest.json lists ${item.version || "none"} for this scheduled version.`);
      if (scheduledData.effectiveDate && scheduledData.effectiveDate !== (item.effectiveDate || "")) report("error", scheduledPath, 1, `"effectiveDate" in this file is ${scheduledData.effectiveDate}, but content-manifest.json lists ${item.effectiveDate || "none"}.`);
      versions.push(item.version || "");
    }
    recorded.set(name, { version: entry.version, effectiveDate: entry.effectiveDate || "", versions });
  }

  if (manifest.history === undefined) return;
  if (!Array.isArray(manifest.history)) {
    report("error", file, 1, '"history" must be a list.');
    return;
  }
  const newest = new Map();
  manifest.history.forEach((entry, index) => {
    const where = `history entry ${index + 1}${entry && entry.title ? ` (${entry.title})` : ""}`;
    if (!entry || typeof entry !== "object") { report("error", file, 1, `${where} is not an object.`); return; }
    if (!entry.contentVersion) report("error", file, 1, `${where}: no "contentVersion".`);
    if (!isRealDate(entry.published)) report("error", file, 1, `${where}: "published" should be a date like 2026-12-10.`);
    if (!isRealDate(entry.effectiveDate)) report("error", file, 1, `${where}: "effectiveDate" should be a date like 2027-01-04.`);
    if (!entry.version) report("error", file, 1, `${where}: no "version".`);
    if (!recorded.has(entry.file)) report("error", file, 1, `${where}: "${entry.file}" is not a college content file.`);
    else if (!newest.has(entry.file)) newest.set(entry.file, entry);
  });
  newest.forEach((entry, name) => {
    const current = recorded.get(name);
    /* The newest change is either the version in the file or a scheduled version waiting for its date. */
    if (!current.versions.includes(entry.version)) report("error", file, 1, `The newest history entry for ${name} is version ${entry.version}, but the file's version is ${current.version}${current.versions.length > 1 ? ` and its scheduled versions are ${current.versions.slice(1).join(", ")}` : ""}.`);
  });
  if (manifest.history.length && manifest.history[0].contentVersion !== manifest.contentVersion) {
    report("warning", file, 1, `contentVersion is ${manifest.contentVersion}, but the newest history entry says ${manifest.history[0].contentVersion}.`);
  }
}

/* ---------- FAQs (content/faq.html for instructors, content/content-editor-faq.html for content owners) ---------- */

/*
 * The FAQs use the normal answer tags plus section/h2 (topics) and div/h3 (questions).
 * Each question needs a unique id, because links such as faq.html#save-onedrive use it.
 */
function checkFaq(file, text) {
  checkFragment(file, text, new Set(["section", "div", "h2", "h3"]));
  const body = text.replace(/<!--[\s\S]*?-->/g, (comment) => comment.replace(/[^\n]/g, " "));
  const ids = new Map();
  const blockPattern = /<div\b([^>]*)>([\s\S]*?)<\/div>/g;
  let block;
  let count = 0;
  while ((block = blockPattern.exec(body))) {
    if (!/class\s*=\s*"faq"/.test(block[1])) continue;
    count += 1;
    const line = lineOf(body, block.index);
    const id = (/\sid\s*=\s*"([^"]*)"/.exec(block[1]) || [])[1] || "";
    if (!id) report("error", file, line, "A question has no id. Add id=\"...\" (lowercase letters, numbers, hyphens).");
    else if (!/^[a-z0-9][a-z0-9-]*$/.test(id) || id.startsWith("topic-")) report("error", file, line, `Question id "${id}" must use lowercase letters, numbers, and hyphens, and must not start with "topic-".`);
    else if (ids.has(id)) report("error", file, line, `Question id "${id}" is also used on line ${ids.get(id)}. Each id must be unique.`);
    else ids.set(id, line);
    const questions = block[2].match(/<h3\b[^>]*>[\s\S]*?<\/h3>/g) || [];
    if (questions.length !== 1) report("error", file, line, `Each question needs exactly one <h3> (the question); this one has ${questions.length}.`);
    else if (!block[2].replace(questions[0], "").replace(/<[^>]*>/g, "").trim()) report("error", file, line, "This question has no answer.");
  }
  if (!count) report("error", file, 1, "No questions found. Each question is a <div class=\"faq\" id=\"...\">.");
  const topics = new Set();
  const topicPattern = /<section\b[^>]*data-topic\s*=\s*"([^"]*)"/g;
  let topic;
  while ((topic = topicPattern.exec(body))) topics.add(`topic-${topic[1]}`);
  const anchorPattern = /href\s*=\s*"#([^"]+)"/g;
  let anchor;
  while ((anchor = anchorPattern.exec(body))) {
    if (!ids.has(anchor[1]) && !topics.has(anchor[1])) report("error", file, lineOf(body, anchor.index), `Link to "#${anchor[1]}" does not match any question id.`);
  }
}

/* ---------- Optional link check ---------- */

async function checkLinks() {
  for (const [url, [file, line]] of links) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15000);
      let response = await fetch(url, { method: "HEAD", redirect: "follow", signal: controller.signal });
      if (response.status === 405 || response.status === 403) {
        response = await fetch(url, { method: "GET", redirect: "follow", signal: controller.signal });
      }
      clearTimeout(timer);
      if (response.status >= 400) report("warning", file, line, `Link answered ${response.status}: ${url}`);
    } catch (error) {
      report("warning", file, line, `Link could not be reached (${error.name === "AbortError" ? "timed out" : error.message}): ${url}`);
    }
  }
}

/* ---------- Run ---------- */

const manifest = await checkManifest();
if (manifest) {
  await checkVersions(manifest);
  for (const section of manifest.sections) {
    const path = join(CONTENT, section.file || "");
    /* A pending section's file is a placeholder until the college text is written. */
    if (section.pending === true) {
      report("warning", path, 1, `Section "${section.id}" is marked pending: its college text has not been added yet, so it is not loaded.`);
      continue;
    }
    if (section.file && await exists(path)) checkFragment(path, await readFile(path, "utf8"));
  }
  /* Scheduled versions get the same checks as the files they will replace. */
  for (const section of manifest.sections) {
    for (const item of scheduledOf(section)) {
      const path = join(CONTENT, item.file || "");
      if (/^[a-z0-9][a-z0-9-]*\.html$/.test(item.file || "") && await exists(path)) checkFragment(path, await readFile(path, "utf8"));
    }
  }
  const dataChecks = [[manifest.academicCalendarFile, checkAcademicCalendar], [manifest.aiPracticesFile, checkAiPractices]];
  for (const [name, check] of dataChecks) {
    if (!name) continue;
    for (const item of scheduledOf((manifest.dataVersions || {})[name])) {
      const path = join(CONTENT, item.file || "");
      if (/^[a-z0-9][a-z0-9-]*\.json$/.test(item.file || "") && await exists(path)) check(path, await readFile(path, "utf8"));
    }
  }
  for (const key of FAQ_KEYS) {
    if (!manifest[key]) continue;
    const path = join(CONTENT, manifest[key]);
    if (await exists(path)) checkFaq(path, await readFile(path, "utf8"));
  }
  if (manifest.academicCalendarFile) {
    const path = join(CONTENT, manifest.academicCalendarFile);
    if (await exists(path)) checkAcademicCalendar(path, await readFile(path, "utf8"));
  }
  if (manifest.gradingScaleFile) {
    const path = join(CONTENT, manifest.gradingScaleFile);
    if (await exists(path)) checkGradingScale(path, await readFile(path, "utf8"));
    else report("error", join(CONTENT, "content-manifest.json"), 1, `gradingScaleFile content/${manifest.gradingScaleFile} does not exist.`);
  }
  if (manifest.aiPracticesFile) {
    const path = join(CONTENT, manifest.aiPracticesFile);
    if (await exists(path)) checkAiPractices(path, await readFile(path, "utf8"));
    else report("error", join(CONTENT, "content-manifest.json"), 1, `aiPracticesFile content/${manifest.aiPracticesFile} does not exist.`);
  }
  if (manifest.mntcGoalAreasFile) {
    const path = join(CONTENT, manifest.mntcGoalAreasFile);
    if (await exists(path)) checkMntcGoalAreas(path, await readFile(path, "utf8"));
    else report("error", join(CONTENT, "content-manifest.json"), 1, `mntcGoalAreasFile content/${manifest.mntcGoalAreasFile} does not exist.`);
  }
  if (manifest.sampleWordingFile) {
    const path = join(CONTENT, manifest.sampleWordingFile);
    if (await exists(path)) await checkSampleWording(path, await readFile(path, "utf8"));
    else report("error", join(CONTENT, "content-manifest.json"), 1, `sampleWordingFile content/${manifest.sampleWordingFile} does not exist.`);
  }
  if (manifest.catalogIndexFile) {
    const path = join(CONTENT, manifest.catalogIndexFile);
    if (await exists(path)) await checkCatalogs(path, await readFile(path, "utf8"));
    else report("error", join(CONTENT, "content-manifest.json"), 1, `catalogIndexFile content/${manifest.catalogIndexFile} does not exist.`);
  }
}
if (CHECK_LINKS) await checkLinks();

const errors = findings.filter((item) => item.level === "error");
const warnings = findings.filter((item) => item.level === "warning");

for (const item of findings) {
  if (IN_ACTIONS) {
    console.log(`::${item.level} file=${item.file},line=${item.line}::${item.message.replace(/\r?\n/g, " ")}`);
  } else {
    console.log(`${item.level.toUpperCase().padEnd(7)} ${item.file}:${item.line}  ${item.message}`);
  }
}
const summary = `${errors.length} error(s), ${warnings.length} warning(s)${CHECK_LINKS ? `, ${links.size} link(s) tested` : ""}.`;
console.log(`\nCollege content check: ${summary}`);

if (process.env.GITHUB_STEP_SUMMARY) {
  const { appendFile } = await import("node:fs/promises");
  const rows = findings.map((item) => `| ${item.level} | ${item.file}:${item.line} | ${item.message.replace(/\|/g, "\\|")} |`).join("\n");
  await appendFile(process.env.GITHUB_STEP_SUMMARY,
    `## College content check${CHECK_LINKS ? " (links)" : ""}\n\n${summary}\n\n${findings.length ? `| Level | Where | Message |\n|---|---|---|\n${rows}\n` : "No problems found.\n"}\n`);
}

process.exit(errors.length ? 1 : 0);
