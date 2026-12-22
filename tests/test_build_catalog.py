#!/usr/bin/env python3
"""
Unit tests for scripts/build-catalog.py (reading the college catalog into course entries).
Uses made-up catalog text, so no PDF or network is needed.

Run: python3 tests/test_build_catalog.py
"""
import importlib.util
import os
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
spec = importlib.util.spec_from_file_location("build_catalog", os.path.join(ROOT, "scripts", "build-catalog.py"))
build = importlib.util.module_from_spec(spec)
spec.loader.exec_module(build)


def entry_lines(code, title, description, outcomes, prereq="", credits="(3 C: 2 lect/pres, 1 lab, 0 other)"):
    lines = [f"{code} - {title}", *description]
    if outcomes:
        lines.append("Student Learning Outcomes:")
        # An outcome starting with "~" is the wrapped second line of the one before it.
        lines += [outcome[1:] if outcome.startswith("~") else f"*{outcome}" for outcome in outcomes]
    if prereq:
        lines.append(f"Prerequisite(s): {prereq}")
    if credits:
        lines.append(credits)
    return lines


def catalog_text(extra_entries):
    """A catalog with the extra entries plus enough filler courses to pass the size check."""
    lines = ["Table of Contents", "Course Descriptions & Outcomes", "Some program page",
             "Course Descriptions & Outcomes", "(alphabetical by course number)"]
    for entry in extra_entries:
        lines += entry
    for number in range(1000, 1120):
        lines += entry_lines(f"ZZZZ {number}", "Filler Course", ["A filler description."], ["Do a thing."])
    lines += ["Administration, Faculty, & Staff Directory", "Someone Important"]
    return "\n".join(lines)


class CatalogParsing(unittest.TestCase):
    def test_entry_fields(self):
        text = catalog_text([entry_lines(
            "ITEC 2130", "Advanced Networking",
            ["This course covers Wide-", "Area Network (WAN) technologies and profes-", "sional practice.", "Links run from point to point."],
            ["Configure single-area OSPFv2 in point-to-", "~point networks.", "Explain NAT."],
            prereq="ITEC1230, MSNA1255")])
        courses, problems = build.parse_catalog(text)
        course = courses["ITEC 2130"]
        self.assertEqual(course["title"], "Advanced Networking")
        self.assertIn("Wide-Area Network", course["description"])
        self.assertIn("professional practice", course["description"])
        # "point-to-" + "point" keeps its hyphen because "to" and "point" are words in the catalog.
        self.assertEqual(course["outcomes"], ["Configure single-area OSPFv2 in point-to-point networks.", "Explain NAT."])
        self.assertEqual(course["prerequisites"], "ITEC1230, MSNA1255")
        self.assertEqual(course["credits"], {"total": 3, "lecture": 2, "laboratory": 1, "other": 0})
        self.assertFalse([p for p in problems if "ITEC 2130" in p])

    def test_page_footer_is_removed(self):
        text = catalog_text([entry_lines("ACCT 1217", "Cost Accounting",
                                         ["Covers the", "2026-2027", "St. Cloud Technical & Community College", "Page 115",
                                          "manufacturing process."], ["Describe costs."])])
        courses, _ = build.parse_catalog(text)
        self.assertEqual(courses["ACCT 1217"]["description"], "Covers the manufacturing process.")

    def test_footer_text_inside_an_entry_is_reported(self):
        text = catalog_text([entry_lines("ABCT 1525", "Welding", ["Uses data sheets. PLEASE NOTE: All program plans"], ["Weld."])])
        _, problems = build.parse_catalog(text)
        self.assertTrue(any("ABCT 1525" in p and "header or footer" in p for p in problems))

    def test_credit_line_variants(self):
        text = catalog_text([
            entry_lines("INTN 2900", "Internship", ["Work."], ["Work well."], credits="( C: 0 lect/pres, 0 lab, -1 other)"),
            entry_lines("MUSC 1310", "Music", ["Sing."], ["Sing well."], credits="(3 C:3 lect/pres, 0 lab, 0 other)."),
        ])
        courses, _ = build.parse_catalog(text)
        self.assertEqual(courses["INTN 2900"]["credits"], {"total": None, "lecture": 0, "laboratory": 0, "other": None})
        self.assertEqual(courses["MUSC 1310"]["credits"]["total"], 3)

    def test_credit_line_run_into_next_heading(self):
        lines = entry_lines("MUSC 1310", "Music", ["Sing."], ["Sing well."], credits=None)
        lines.append("(3 C: 3 lect/pres, 0 lab, 0 other)MUSC 1320 - Music Two")
        lines += ["Sing more.", "Student Learning Outcomes:", "*Sing better.", "(3 C: 3 lect/pres, 0 lab, 0 other)"]
        courses, _ = build.parse_catalog(catalog_text([lines]))
        self.assertIn("MUSC 1320", courses)
        self.assertEqual(courses["MUSC 1320"]["title"], "Music Two")

    def test_entry_missing_credit_line_does_not_swallow_the_next(self):
        text = catalog_text([
            entry_lines("MATH 0951", "Algebra Prep", ["Topics will parallel..."], [], credits=None),
            entry_lines("MATH 0960", "Intermediate Algebra", ["Solve things."], ["Solve."]),
        ])
        courses, problems = build.parse_catalog(text)
        self.assertIn("MATH 0951", courses)
        self.assertEqual(courses["MATH 0960"]["description"], "Solve things.")
        self.assertTrue(any("MATH 0951" in p and "no credit line" in p for p in problems))

    def test_heading_without_spaces_around_the_dash(self):
        # The 2026-27 catalog prints "ECHO 1600-Anatomy...", "DVRS 2302- Race..." and an en dash.
        lines = entry_lines("DVRS 1320", "Diversity in Sports", ["Sports."], ["Explain."])
        for heading in ["DVRS 2302- Race and Ethnic Relations", "ECHO 1600-Anatomy of the Heart",
                        "ECHO 1605 \u2013 Pathology"]:
            lines += [heading, "About it.", "Student Learning Outcomes:", "*Do it.", "(3 C: 3 lect/pres, 0 lab, 0 other)"]
        courses, _ = build.parse_catalog(catalog_text([lines]))
        self.assertEqual(courses["DVRS 2302"]["title"], "Race and Ethnic Relations")
        self.assertEqual(courses["ECHO 1600"]["title"], "Anatomy of the Heart")
        self.assertEqual(courses["ECHO 1605"]["title"], "Pathology")
        self.assertEqual(courses["DVRS 1320"]["description"], "Sports.")

    def test_too_few_courses_is_an_error(self):
        with self.assertRaises(build.CatalogError):
            build.parse_catalog("Course Descriptions & Outcomes\n" + "\n".join(
                entry_lines("ABCD 1000", "One", ["x"], ["y"])))


class Hyphens(unittest.TestCase):
    def setUp(self):
        build.learn_vocabulary(["Use PowerPoint and QuickBooks daily.", "Point-to-point links.", "A Latin American and a point to point."])

    def test_word_split_at_line_end_is_joined(self):
        self.assertEqual(build.join_wrapped(["profes-", "sional"]), "professional")

    def test_capitalized_compound_keeps_hyphen(self):
        self.assertEqual(build.join_wrapped(["Wide-", "Area Network"]), "Wide-Area Network")

    def test_catalog_vocabulary_decides(self):
        self.assertEqual(build.join_wrapped(["Power-", "Point slides"]), "PowerPoint slides")
        self.assertEqual(build.join_wrapped(["point-to-", "point links"]), "point-to-point links")

    def test_syllable_break_inside_a_compound_is_joined(self):
        self.assertEqual(build.join_wrapped(["Latin-Amer-", "ican art"]), "Latin-American art")


if __name__ == "__main__":
    unittest.main(verbosity=1)
