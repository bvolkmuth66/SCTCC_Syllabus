#!/usr/bin/env node
/*
 * Unit tests for js/catalog-check.js (comparing a syllabus with the college catalog).
 * Run: node tests/catalog-check.test.mjs   (Node 18+, nothing to install)
 */
import { readFileSync } from "node:fs";

const read = (relative) => readFileSync(new URL(`../${relative}`, import.meta.url), "utf8");
globalThis.window = {};
new Function(read("js/catalog-check.js"))();
const C = window.SCTCC.catalog;
const index = JSON.parse(read("content/catalog-index.json"));
const files = Object.fromEntries(index.catalogs.map((entry) => [entry.file, JSON.parse(read(`content/${entry.file}`))]));

let failed = 0;
let passed = 0;
function check(condition, name) {
  if (condition) passed += 1;
  else { failed += 1; console.error(`FAIL  ${name}`); }
}

/* Term to catalog year */
check(C.catalogIdForTerm("Fall", "2026") === "2026-27", "Fall 2026 uses the 2026-27 catalog");
check(C.catalogIdForTerm("Spring", "2027") === "2026-27", "Spring 2027 uses the 2026-27 catalog");
check(C.catalogIdForTerm("Summer", "2027") === "2026-27", "Summer 2027 uses the 2026-27 catalog");
check(C.catalogIdForTerm("Fall", "2027") === "2027-28", "Fall 2027 uses the 2027-28 catalog");
check(C.catalogIdForTerm("", "2027") === "", "no term, no catalog year");

/* Which catalog is used */
const newest = C.choices(index)[0].id;
let target = C.resolve({ term: "Fall", year: "2099", catalogId: "" }, index);
check(target.entry.id === newest && !target.expectedAvailable, "a term with no catalog yet uses the newest and says so");
const oldest = C.choices(index).slice(-1)[0].id;
target = C.resolve({ term: "Spring", year: "2027", catalogId: oldest }, index);
check(target.entry.id === oldest && target.chosen, "the instructor can choose the earlier catalog");
target = C.resolve({ term: "Spring", year: "2001", catalogId: "" }, index);
check(target.entry.id === oldest, "a term older than every catalog uses the oldest");

/* Comparison with a real entry */
const catalogFile = files[index.catalogs.find((entry) => entry.id === newest).file];
await Promise.all(index.catalogs.map((entry) => C.load(entry, async (file) => files[file])));
const entry = catalogFile.courses["ITEC 2130"];
check(Boolean(entry && entry.description && entry.outcomes.length > 3 && entry.credits.total === 3), "ITEC 2130 is in the catalog with description, outcomes, and credits");
check(/Wide-Area/.test(entry.description), "line-end hyphens that belong to a word are kept (Wide-Area)");

const course = {
  prefix: "itec", number: "2130", term: "Spring", year: "2027", catalogId: "",
  description: entry.description.replace(/\s+/g, "  ").toUpperCase(),
  outcomes: entry.outcomes.map((outcome) => outcome.replace(/\.$/, "")),
  credits: { total: 3, lecture: entry.credits.lecture, laboratory: entry.credits.laboratory, soe: entry.credits.other || 0 }
};
let status = C.status(course, index);
check(status.state === "ready" && status.result.description === "match", "description matches regardless of spacing and capitals");
check(status.result.outcomes.status === "match", "outcomes match regardless of trailing periods");
check(status.result.credits.status === "match", "credits match");

course.description += " Extra sentence.";
course.outcomes = course.outcomes.slice(1).concat(["Troubleshoot OSPF adjacencies."]);
course.credits.lecture += 1;
status = C.status(course, index);
check(status.result.description === "differs", "a changed description differs");
check(status.result.outcomes.missing.length === 1 && status.result.outcomes.extra.length === 1, "one missing and one extra outcome are reported");
check(status.result.credits.status === "differs", "a changed credit breakdown differs");
check(C.status({ ...course, number: "9999" }, index).state === "not-found", "an unknown course is not found");
check(C.status({ ...course, prefix: "" }, index).state === "no-course", "no prefix means nothing to compare");

/* Catalog data quality */
for (const file of Object.values(files)) {
  const text = JSON.stringify(file.courses);
  check(!/PLEASE NOTE|Community College Page|ions & Outcomes/.test(text), `${file.id}: no page header or footer text inside entries`);
  check(file.courseCount > 700, `${file.id}: more than 700 courses`);
}

console.log(`catalog-check: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
