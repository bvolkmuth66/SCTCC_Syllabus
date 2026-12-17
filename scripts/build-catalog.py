#!/usr/bin/env python3
"""
Builds the catalog files the syllabus builder checks against.

For each catalog listed in content/catalog-index.json, this script downloads the
college's catalog PDF (sourceUrl), extracts its text with pdftotext (poppler-utils),
reads the "Course Descriptions & Outcomes" section, and writes content/<file> with
one entry per course: title, description, student learning outcomes,
prerequisites, corequisites, and credits.

Run by the "Build catalog files" GitHub workflow when catalog-index.json changes.
To run it yourself:
    python3 scripts/build-catalog.py                    # every catalog in the index
    python3 scripts/build-catalog.py --pdf 2026-27=catalog.pdf   # use a local PDF
    python3 scripts/build-catalog.py --text 2026-27=catalog.txt  # use pdftotext output

Only the standard library and pdftotext are needed.
"""
import argparse
import datetime
import json
import os
import re
import subprocess
import sys
import tempfile
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CONTENT = os.path.join(ROOT, "content")
INDEX_FILE = os.path.join(CONTENT, "catalog-index.json")

ENTRY_HEADING = re.compile(r"^([A-Z]{3,4}) ?(\d{4}[A-Z]?) ?[-\u2013] ?(\S.*)$")
# Credit line, for example "(3 C: 2 lect/pres, 1 lab, 0 other)". The PDF sometimes
# drops the total or a space, adds a period, or runs the line into the next heading.
CREDIT_PATTERN = (
    r"\(\s*(\d+(?:\.\d+)?)?\s*C:\s*(\d+(?:\.\d+)?)\s*lect/pres,\s*(\d+(?:\.\d+)?)\s*lab,"
    r"\s*(-?\d+(?:\.\d+)?)\s*other\s*\)\.?"
)
CREDIT_LINE = re.compile(rf"^{CREDIT_PATTERN}$")
CREDIT_ANYWHERE = re.compile(CREDIT_PATTERN)
SPACES = re.compile(r"[\u00a0\u2000-\u200b\u202f\u205f\u3000\ufeff]")
OUTCOMES_LABEL = re.compile(r"^Student Learning Outcomes?:\s*(.*)$")
PREREQ_LABEL = re.compile(r"^Prerequisite\(s\):\s*(.*)$")
COREQ_LABEL = re.compile(r"^Corequisite\(s\):\s*(.*)$")
# Page footer lines that pdftotext places between, or in the middle of, entries.
FOOTER_LINES = [
    re.compile(r"^\d{4}-\d{4}$"),
    re.compile(r"^St\. Cloud Technical & Community College$"),
    re.compile(r"^Page \d+$"),
]
SECTION_START = "Course Descriptions & Outcomes"
# Page layout of the catalog PDF (US Letter, points). Measured on the 2025-26 and
# 2026-27 catalogs; if a new catalog changes its layout, the build notes will show
# footer text inside entries.
FOOTER_HEIGHT = 57              # footer begins at y = 740 on a 792-point page
FIRST_PAGE_HEADING_HEIGHT = 85  # "Course Descriptions & Outcomes (alphabetical ...)"
SECTION_END = "Administration, Faculty, & Staff Directory"


class CatalogError(Exception):
    pass


def clean_lines(text):
    """Split pdftotext output into lines without page breaks, footers, or blank lines."""
    lines = []
    for raw in text.replace("\f", "\n").split("\n"):
        line = SPACES.sub(" ", raw).strip()
        if not line or any(pattern.match(line) for pattern in FOOTER_LINES):
            continue
        # Put a credit line on its own line when the PDF ran it into other text.
        match = CREDIT_ANYWHERE.search(line)
        if match and (match.start() > 0 or match.end() < len(line)):
            for part in (line[:match.start()], match.group(0), line[match.end():]):
                if part.strip():
                    lines.append(part.strip())
            continue
        lines.append(line)
    return lines


def course_section(lines):
    """Return the lines of the course section (after its heading, before the directory)."""
    starts = [i for i, line in enumerate(lines) if line == SECTION_START]
    if not starts:
        raise CatalogError(f'No "{SECTION_START}" heading was found.')
    # The first match is usually the table of contents line; the real section heading
    # is the last match that is followed by course entries.
    start = None
    for index in starts:
        if any(ENTRY_HEADING.match(line) for line in lines[index + 1:index + 6]):
            start = index + 1
    if start is None:
        raise CatalogError("The course section heading is not followed by course entries.")
    end = len(lines)
    for i in range(start, len(lines)):
        if lines[i] == SECTION_END:
            end = i
            break
    return lines[start:end]


# Words that appear inside lines anywhere in the catalog (not split at a line end).
# Used to decide whether a hyphen at the end of a line belongs to the word.
VOCABULARY = set()
# Single words (the pieces of hyphenated words too), for telling syllable breaks apart.
WORDS = set()
WORD = re.compile(r"[A-Za-z][A-Za-z-]*[A-Za-z]")


def learn_vocabulary(lines):
    VOCABULARY.clear()
    WORDS.clear()
    for line in lines:
        words = WORD.findall(line)
        if line.rstrip().endswith("-") and words:
            words = words[:-1]
        if words and re.match(r"[a-z]", line):
            words = words[1:]  # may be the second half of a word split on the line before
        VOCABULARY.update(word.lower() for word in words)
        WORDS.update(piece.lower() for word in words for piece in word.split("-") if len(piece) > 1)


def join_hyphenated(first, second):
    """Join "Wide-" + "Area..." or "profes-" + "sional...", using the catalog's own words."""
    head = re.search(r"([A-Za-z-]*[A-Za-z])-$", first).group(1)
    tail = re.match(r"([A-Za-z][A-Za-z-]*)", second)
    tail = tail.group(1) if tail else ""
    hyphenated = f"{head}-{tail}".lower()
    joined = f"{head}{tail}".lower()
    keep_hyphen = second[:1].isupper()           # Wide-Area, MN-DOT
    if "-" in head:
        # "point-to-" + "point" (both pieces are words) keeps its hyphen;
        # "Latin-Amer-" + "ican" (a syllable break) does not.
        last_piece = head.rsplit("-", 1)[1].lower()
        keep_hyphen = last_piece in WORDS and tail.lower() in WORDS
    if hyphenated in VOCABULARY and joined not in VOCABULARY:
        keep_hyphen = True                       # point-to-point
    elif joined in VOCABULARY and hyphenated not in VOCABULARY:
        keep_hyphen = False                      # PowerPoint, QuickBooks
    return first + second if keep_hyphen else first[:-1] + second


def join_wrapped(parts):
    """Join PDF-wrapped lines into one string, rejoining words hyphenated at a line end."""
    text = ""
    for part in (p.strip() for p in parts):
        if not part:
            continue
        if re.search(r"[A-Za-z]-$", text) and re.match(r"[A-Za-z]", part):
            text = join_hyphenated(text, part)
        else:
            text = f"{text} {part}" if text else part
    return re.sub(r"\s+", " ", text).strip()


def number(value):
    if value is None or value == "":
        return None
    as_float = float(value)
    return int(as_float) if as_float.is_integer() else as_float


def parse_entry(code, title, body):
    """Parse one entry's lines (after its heading, up to and including the credit line)."""
    description, outcomes, prereq, coreq = [], [], [], []
    credits = None
    mode = "description"
    for line in body:
        credit = CREDIT_LINE.match(line)
        if credit:
            total, lecture, lab, other = (number(v) for v in credit.groups())
            if other is not None and other < 0:
                other = None  # printed as a negative number when the total is missing
            credits = {"total": total, "lecture": lecture, "laboratory": lab, "other": other}
            break
        label = OUTCOMES_LABEL.match(line)
        if label:
            mode = "outcomes"
            if label.group(1).startswith("*"):
                outcomes.append([label.group(1)[1:]])
            continue
        label = PREREQ_LABEL.match(line)
        if label:
            mode = "prereq"
            prereq.append(label.group(1))
            continue
        label = COREQ_LABEL.match(line)
        if label:
            mode = "coreq"
            coreq.append(label.group(1))
            continue
        if mode == "description":
            description.append(line)
        elif mode == "outcomes":
            if line.startswith("*"):
                outcomes.append([line[1:]])
            elif outcomes:
                outcomes[-1].append(line)
            else:
                outcomes.append([line])
        elif mode == "prereq":
            prereq.append(line)
        else:
            coreq.append(line)
    return {
        "code": code,
        "title": title.strip(),
        "description": join_wrapped(description),
        "outcomes": [join_wrapped(parts) for parts in outcomes if join_wrapped(parts)],
        "prerequisites": join_wrapped(prereq),
        "corequisites": join_wrapped(coreq),
        "credits": credits,
    }


def parse_catalog(text):
    lines = course_section(clean_lines(text))
    learn_vocabulary(lines)
    courses = {}
    problems = []
    current = None
    def finish(entry_lines):
        entry = parse_entry(entry_lines["code"], entry_lines["title"], entry_lines["body"])
        if entry["code"] in courses:
            problems.append(f'{entry["code"]} appears more than once; the first entry was kept.')
        else:
            courses[entry["code"]] = entry
        if entry["credits"] is None:
            problems.append(f'{entry["code"]} has no credit line.')

    for line in lines:
        heading = ENTRY_HEADING.match(line)
        if heading:
            prefix, num, title = heading.groups()
            code = f"{prefix} {num}"
            # Entries are alphabetical, so a later course code on its own line starts a
            # new entry even when the previous one is missing its credit line.
            if current is not None and not current["done"] and code > current["code"]:
                finish(current)
                current["done"] = True
            if current is None or current["done"]:
                current = {"code": code, "title": title, "body": [], "done": False}
                continue
        if current is None or current["done"]:
            continue  # text between entries (for example a stray heading)
        current["body"].append(line)
        if CREDIT_LINE.match(line):
            current["done"] = True
            finish(current)
    if current is not None and not current["done"]:
        finish(current)
    for entry in courses.values():
        text = " ".join([entry["description"], *entry["outcomes"], entry["prerequisites"]])
        if re.search(r"PLEASE NOTE|Community College Page|Course Descriptions? &|ions & Outcomes", text):
            problems.append(f'{entry["code"]} contains page header or footer text; check the page layout settings.')
        if not entry["description"]:
            problems.append(f'{entry["code"]} has no description.')
        if not entry["outcomes"]:
            problems.append(f'{entry["code"]} has no student learning outcomes.')
    if len(courses) < 100:
        raise CatalogError(f"Only {len(courses)} courses were found; the catalog layout may have changed.")
    return courses, problems


def run(command):
    try:
        return subprocess.run(command, check=True, capture_output=True).stdout.decode("utf-8", errors="replace")
    except FileNotFoundError:
        raise CatalogError(f"{command[0]} is not installed (install poppler-utils).")
    except subprocess.CalledProcessError as error:
        raise CatalogError(f"{command[0]} could not read the PDF: {error.stderr.decode(errors='replace')[:200]}")


def pdf_to_text(pdf_path):
    """
    Extract the text column by column. The course pages have two columns, and
    reading a whole page at once sometimes mixes lines from both. "-raw" keeps the
    hyphen at the end of a line, so join_wrapped() can tell "Wide-Area" (keep)
    from "profes-sional" (join).
    """
    info = run(["pdfinfo", pdf_path])
    pages = int(re.search(r"^Pages:\s+(\d+)", info, re.M).group(1))
    size = re.search(r"^Page size:\s+([\d.]+) x ([\d.]+)", info, re.M)
    width, height = float(size.group(1)), float(size.group(2))
    half = int(width / 2)

    def page_text(page):
        return run(["pdftotext", "-f", str(page), "-l", str(page), pdf_path, "-"])

    # The section heading spans both columns, so find its page from the whole-page text.
    first = next((page for page in range(1, pages + 1)
                  if re.search(r"^Course Descriptions & Outcomes\s*\n\(alphabetical", page_text(page), re.M)), None)
    if first is None:
        raise CatalogError(f'No "{SECTION_START}" section was found.')
    last = next((page for page in range(first + 1, pages + 1)
                 if re.search(rf"^{re.escape(SECTION_END)}\s*$", page_text(page), re.M)), pages)
    # Leave out the page footer ("PLEASE NOTE: All program plans are preliminary...",
    # college name, page number), which starts about 52 points from the bottom, and the
    # section heading at the top of the first course page. Both span the two columns,
    # so cropping each column would otherwise cut them into pieces inside entries.
    body_bottom = int(height - FOOTER_HEIGHT)
    chunks = [SECTION_START]
    for page in range(first, last + 1):
        top = FIRST_PAGE_HEADING_HEIGHT if page == first else 0
        for x in (0, half):
            chunks.append(run([
                "pdftotext", "-raw", "-f", str(page), "-l", str(page), "-r", "72",
                "-x", str(x), "-y", str(top), "-W", str(int(width) - half if x else half), "-H", str(body_bottom - top),
                pdf_path, "-"
            ]))
    return "\n".join(chunks)


def download(url, destination):
    request = urllib.request.Request(url, headers={"User-Agent": "SCTCC-Syllabus-Builder catalog build"})
    with urllib.request.urlopen(request, timeout=120) as response, open(destination, "wb") as out:
        out.write(response.read())


def build(entry, text, allow_drop=False):
    courses, problems = parse_catalog(text)
    # A big drop in courses usually means the PDF was read differently (a new
    # pdftotext version or a changed layout), not that courses were removed.
    previous_path = os.path.join(CONTENT, entry["file"])
    if os.path.exists(previous_path) and not allow_drop:
        with open(previous_path, encoding="utf-8") as handle:
            previous = json.load(handle).get("courseCount", 0)
        if previous and len(courses) < previous * 0.95:
            raise CatalogError(
                f"Only {len(courses)} courses were read, down from {previous}. The file was not changed. "
                "Check the pdftotext version and the catalog layout, or rerun with --allow-drop if courses were really removed.")
    data = {
        "id": entry["id"],
        "label": entry["label"],
        "sourceUrl": entry.get("sourceUrl", ""),
        "builtOn": datetime.date.today().isoformat(),
        "courseCount": len(courses),
        "courses": dict(sorted(courses.items())),
    }
    path = os.path.join(CONTENT, entry["file"])
    with open(path, "w", encoding="utf-8") as out:
        json.dump(data, out, ensure_ascii=False, indent=1)
        out.write("\n")
    return path, len(courses), problems


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--pdf", action="append", default=[], help="ID=path to a local catalog PDF")
    parser.add_argument("--text", action="append", default=[], help="ID=path to pdftotext output")
    parser.add_argument("--allow-drop", action="store_true", help="write the file even if far fewer courses are read")
    args = parser.parse_args()
    local_pdf = dict(item.split("=", 1) for item in args.pdf)
    local_text = dict(item.split("=", 1) for item in args.text)

    with open(INDEX_FILE, encoding="utf-8") as handle:
        index = json.load(handle)
    failed = False
    for entry in index.get("catalogs", []):
        try:
            if not re.match(r"^catalog-\d{4}-\d{2}\.json$", entry.get("file", "")):
                raise CatalogError('"file" must look like catalog-2026-27.json.')
            if entry["id"] in local_text:
                with open(local_text[entry["id"]], encoding="utf-8", errors="replace") as handle:
                    text = handle.read()
            elif entry["id"] in local_pdf:
                text = pdf_to_text(local_pdf[entry["id"]])
            else:
                if not entry.get("sourceUrl"):
                    raise CatalogError('"sourceUrl" is missing.')
                with tempfile.TemporaryDirectory() as folder:
                    pdf_path = os.path.join(folder, "catalog.pdf")
                    download(entry["sourceUrl"], pdf_path)
                    text = pdf_to_text(pdf_path)
            path, count, problems = build(entry, text, args.allow_drop)
            print(f'{entry["label"]}: {count} courses written to {os.path.relpath(path, ROOT)}')
            for problem in problems:
                print(f"  note: {problem}")
        except (CatalogError, OSError, KeyError) as error:
            failed = True
            print(f'{entry.get("label", entry.get("id", "?"))}: ERROR {error}', file=sys.stderr)
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
