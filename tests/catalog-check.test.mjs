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
check(Boolean(files["catalog-2026-27.json"].courses["ECHO 1600"]), "headings printed without spaces around the dash (ECHO 1600-Anatomy...) are read");

/* MnTC goal areas read from catalog descriptions (js/catalog-fill.js) */
window.SCTCC.dom = { el() {}, announce() {} };
globalThis.SCTCC = window.SCTCC;
new Function(read("js/catalog-fill.js"))();
const goal = window.SCTCC.catalogFill.mnTransferGoal;
const goalCases = [
  ["Meets MN Transfer Curriculum Goal Area 6 and Goal Area 8.", "6 and 8"],
  ["Meets MN Transfer Curriculum Goal Areas 6 and 8 - Humanities and Global Perspective.", "6 and 8"],
  ["Meets MN Transfer Goals 5 and 9 - History and Ethical and Civic Responsibility.", "5 and 9"],
  ["Meets MNTC Goal Area 10 - People and the Environment.", "10"],
  ["Meets MN Transfer Curriculum Goal Areas 6 & 7a -The Humanities and Fine Arts & Human Diversity.", "6 and 7A"],
  ["Meets the requirements for MN transfer curriculum Goal Area 7B. Students will learn.", "7B"],
  ["Meets MN Transfer Curriculum Goal Ara 3 - Natural Sciences.", "3"],
  ["MN Transfer Curriculum Goal 6.", "6"],
  ["Meets Mn Transfer Curriculum Goal Area 3 - This is the second course in a 2-semester sequence.", "3"],
  ["The 3 credit option for this class meets Mn Transfer Curriculum Goal Area 9 Ethical and Civic Responsibility.", "9"],
  ["Meets MN Transfer Curriculum Goal Area 1 - Written Communication. To fulfill the Goal Area One requirement, students must also complete ENGL 1309.", "1"],
  ["This is a college readiness course and does not fulfill a college goal area requirement.", ""],
  ["The goal of this course is to weld 3 joints.", ""]
];
for (const [text, expected] of goalCases) check(goal(text) === expected, `MnTC goal "${text.slice(0, 50)}..." is "${expected}" (got "${goal(text)}")`);
const goalCount = Object.values(catalogFile.courses).filter((entry) => goal(entry.description)).length;
check(goalCount >= 120, `MnTC goal found for at least 120 courses in the ${newest} catalog (found ${goalCount})`);

/* MnTC goal names beside the numbers (content/mntc-goal-areas.json) */
const goalNames = Object.fromEntries(JSON.parse(read("content/mntc-goal-areas.json")).goals.map((g) => [g.id, g.name]));
check(C.describeMntcGoals("6 and 8", goalNames) === "Goal 6 (Humanities and the Fine Arts) and Goal 8 (Global Perspective)", "two goals are named");
check(C.describeMntcGoals("5, 7A and 7B", goalNames) === "Goal 5 (History and the Social and Behavioral Sciences), Goal 7A (Human Diversity) and Goal 7B (Race, Power, and Justice)", "7A and 7B use the SCTCC catalog names");
check(C.describeMntcGoals("VI", goalNames) === "Goal VI", "a field without a goal number is shown as typed");
check(C.describeMntcGoals("6", null) === "Goal 6", "without the names file the number alone is shown");

/* Catalog data quality */
for (const file of Object.values(files)) {
  const text = JSON.stringify(file.courses);
  check(!/PLEASE NOTE|Community College Page|ions & Outcomes/.test(text), `${file.id}: no page header or footer text inside entries`);
  check(file.courseCount > 700, `${file.id}: more than 700 courses`);
  check(Object.keys(file.courses).length === file.courseCount, `${file.id}: courseCount matches the course list`);
}

console.log(`catalog-check: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
