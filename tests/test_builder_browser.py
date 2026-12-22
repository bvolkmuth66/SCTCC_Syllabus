#!/usr/bin/env python3
"""
Browser tests for the SCTCC Syllabus Builder (Playwright + Chromium).

Each test opens the builder in a fresh page served from this repository and checks
one feature the way an instructor would use it. Console errors fail the test.

Run:
    python3 -m pip install playwright && python3 -m playwright install chromium
    python3 tests/test_builder_browser.py            # all tests
    python3 tests/test_builder_browser.py ai mission # only tests whose names contain these words
Optional: CHROME_PATH=/path/to/chrome to use an installed Chrome instead.
"""
import functools
import http.server
import io
import json
import os
import re
import shutil
import socketserver
import subprocess
import sys
import tempfile
import textwrap
import threading
import traceback
import zipfile

from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TESTS = []


def test(function):
    TESTS.append(function)
    return function


# ---------- helpers ----------

class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def serve(directory=ROOT):
    handler = functools.partial(QuietHandler, directory=directory)
    server = socketserver.ThreadingTCPServer(("127.0.0.1", 0), handler)
    server.daemon_threads = True
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, f"http://127.0.0.1:{server.server_address[1]}"


class Page:
    """A builder page with console-error tracking and small helpers."""

    def __init__(self, browser, base, query=""):
        self.page = browser.new_page(viewport={"width": 1300, "height": 950})
        self.errors = []
        self.page.on("pageerror", lambda error: self.errors.append(str(error)))
        self.page.on("console", lambda message: message.type == "error" and self.errors.append(message.text))
        self.page.goto(f"{base}/index.html{query}")
        self.page.wait_for_function("document.body.classList.contains('content-ready')", timeout=20000)

    def start_blank(self):
        self.page.get_by_role("button", name="Start from scratch").first.click()
        self.page.wait_for_timeout(300)

    def open_group(self, group_id):
        self.page.evaluate(f"document.querySelector('#{group_id}').open = true")

    def text(self, selector):
        return self.page.inner_text(selector)

    def checks(self, dialog="#catalog-dialog"):
        return self.page.eval_on_selector_all(f"{dialog} input[type=checkbox]", "boxes => Object.fromEntries(boxes.map(b => [b.dataset.fill, b.checked]))")

    def close(self):
        assert not self.errors, f"console errors: {self.errors}"
        self.page.close()


# ---------- tests ----------

@test
def sample_loads_without_errors(browser, base):
    p = Page(browser, base, "?example")
    assert "Syllabus" in p.text("#syllabus-title")
    p.open_group("editor-schedule")
    assert p.page.input_value("#f-course-meetingPattern-endTime") == "10"
    assert p.page.input_value("#f-course-meetingPattern-endTime-minute") == "50"
    assert p.page.input_value("#f-course-meetingPattern-endTime-period") == "am"
    assert "Mondays and Wednesdays, 11:00 a.m. – 12:00 p.m." in p.text("#instructor-information")
    p.close()


@test
def mission_line_is_centered_on_screen_and_in_print(browser, base):
    p = Page(browser, base, "?example")
    assert p.page.eval_on_selector(".mission", "e => getComputedStyle(e).textAlign") == "center"
    p.page.emulate_media(media="print")
    assert p.page.eval_on_selector(".mission", "e => getComputedStyle(e).textAlign") == "center"
    p.close()


@test
def typing_prefix_and_number_together_splits_them(browser, base):
    p = Page(browser, base)
    p.start_blank()
    p.open_group("editor-course")
    p.page.fill("#f-course-prefix", "itec 1230")
    assert p.page.input_value("#f-course-prefix") == "ITEC"
    assert p.page.input_value("#f-course-number") == "1230"
    p.close()


@test
def fill_from_catalog_fills_a_blank_syllabus(browser, base):
    p = Page(browser, base)
    p.start_blank()
    p.open_group("editor-course")
    p.page.fill("#f-course-prefix", "ART 1350")
    p.page.select_option("#f-course-term", "Spring")
    p.page.select_option("#f-course-year", "2027")
    p.page.click("#editor-course button[data-action='fill-from-catalog']")
    p.page.wait_for_selector("#catalog-dialog[open]")
    boxes = p.checks()
    assert all(boxes.values()) and {"title", "credits", "description", "outcomes", "prerequisites", "mntc"} <= set(boxes), boxes
    p.page.click("#catalog-dialog [data-fill-action=apply]")
    p.page.wait_for_timeout(300)
    assert p.page.input_value("#f-course-title").startswith("Foundation Art History")
    assert p.page.input_value("#f-course-credits-total") == "3"
    assert p.page.input_value("#f-course-mnTransferGoal") == "6 and 8"
    assert "ENGL1308" in p.page.input_value("#f-course-prerequisites-items")
    p.open_group("editor-description")
    panel = p.text("#catalog-check")
    assert panel.count("Matches the catalog.") >= 3, panel
    p.close()


@test
def fill_from_catalog_leaves_edited_fields_unticked(browser, base):
    p = Page(browser, base)
    p.start_blank()
    p.open_group("editor-course")
    p.page.fill("#f-course-prefix", "ITEC 2130")
    p.page.click("#editor-course button[data-action='fill-from-catalog']")
    p.page.wait_for_selector("#catalog-dialog[open]")
    p.page.click("#catalog-dialog [data-fill-action=apply]")
    p.page.wait_for_timeout(300)
    p.page.fill("#f-course-title", "My Own Title")
    p.page.click("#editor-course button[data-action='fill-from-catalog']")
    p.page.wait_for_selector("#catalog-dialog[open]")
    assert p.checks() == {"title": False}, p.checks()
    p.page.click("#catalog-dialog [data-fill-action=cancel]")
    assert p.page.input_value("#f-course-title") == "My Own Title"
    p.close()


@test
def unknown_course_gets_a_clear_message(browser, base):
    p = Page(browser, base)
    p.start_blank()
    p.open_group("editor-course")
    p.page.fill("#f-course-prefix", "ITEC 9999")
    p.page.click("#editor-course button[data-action='fill-from-catalog']")
    p.page.wait_for_timeout(500)
    assert "ITEC 9999 is not in the" in p.text("#data-messages")
    p.close()


@test
def import_offers_update_from_catalog(browser, base):
    p = Page(browser, base)
    p.page.evaluate("""() => {
        const data = SCTCC.createEmptySyllabusData();
        Object.assign(data.course, { prefix: "ITEC", number: "2130", title: "Advanced Networking",
          description: "Old description from 2019.", outcomes: ["Configure VLANs"] });
        SCTCC.editor.openImported(data, "Imported 4 items", ["Course: choose the new term and year."]);
        SCTCC.catalogFill.offerAfterImport();
    }""")
    p.page.wait_for_selector("#catalog-dialog[open]")
    assert "Update from the catalog?" in p.text("#catalog-dialog h2")
    boxes = p.checks()
    assert boxes.get("description") and boxes.get("outcomes"), boxes
    assert "title" not in boxes, "a matching title is not offered"
    p.page.click("#catalog-dialog [data-fill-action=apply]")
    p.page.wait_for_timeout(300)
    assert p.page.input_value("#f-course-description").startswith("This course describes")
    p.close()


@test
def fill_window_has_its_own_catalog_choice(browser, base):
    p = Page(browser, base)
    p.start_blank()
    p.open_group("editor-course")
    p.page.fill("#f-course-prefix", "MKAD 1240")  # in the 2025-26 catalog only
    p.page.select_option("#f-course-term", "Spring")
    p.page.select_option("#f-course-year", "2027")
    p.page.click("#editor-course button[data-action='fill-from-catalog']")
    p.page.wait_for_selector("#catalog-dialog[open]")
    assert "is not in the 2026–27 Catalog. It is in the 2025–26 Catalog" in p.text("#catalog-dialog"), p.text("#catalog-dialog")
    assert p.checks() == {}
    p.page.select_option("#catalog-fill-choice", "2025-26")
    p.page.wait_for_selector("#catalog-dialog [data-fill-action=apply]")
    assert p.checks().get("title") is True, p.checks()
    p.page.click("#catalog-dialog [data-fill-action=apply]")
    p.page.wait_for_timeout(300)
    assert p.page.input_value("#f-course-title") != ""
    assert p.page.input_value("#f-course-catalogId") == "2025-26", "the window's choice is the same setting as Check against"
    p.close()


@test
def fill_window_lists_what_the_catalog_leaves_out(browser, base):
    p = Page(browser, base)
    p.start_blank()
    p.open_group("editor-course")
    p.page.fill("#f-course-prefix", "SPEC 2850")  # variable credit, no outcomes in the catalog
    p.page.click("#editor-course button[data-action='fill-from-catalog']")
    p.page.wait_for_selector("#catalog-dialog[open]")
    notes = p.text("#catalog-dialog .catalog-fill-notes")
    assert "Credits" in notes and "Student learning outcomes" in notes, notes
    assert "credits" not in p.checks() and "outcomes" not in p.checks()
    p.page.click("#catalog-dialog [data-fill-action=cancel]")
    p.close()


@test
def fill_reads_every_mntc_goal_area(browser, base):
    p = Page(browser, base)
    p.start_blank()
    p.open_group("editor-course")
    p.page.fill("#f-course-prefix", "ENGL 2315")  # "Goal Areas 6 and 7B"
    p.page.select_option("#f-course-term", "Spring")
    p.page.select_option("#f-course-year", "2027")
    p.page.click("#editor-course button[data-action='fill-from-catalog']")
    p.page.wait_for_selector("#catalog-dialog[open]")
    p.page.click("#catalog-dialog [data-fill-action=apply]")
    p.page.wait_for_timeout(300)
    assert p.page.input_value("#f-course-mnTransferGoal") == "6 and 7B"
    p.page.wait_for_timeout(300)
    sentence = p.page.inner_text("main")
    assert "This course fulfills Goal 6 (Humanities and the Fine Arts) and Goal 7B (Race, Power, and Justice) of the Minnesota" in sentence, sentence
    p.close()


@test
def catalog_choice_and_unpublished_year_notice(browser, base):
    p = Page(browser, base)
    p.start_blank()
    p.open_group("editor-course")
    p.open_group("editor-description")
    p.page.fill("#f-course-prefix", "CSEC 2205")
    p.page.select_option("#f-course-term", "Fall")
    p.page.select_option("#f-course-year", "2027")
    p.page.wait_for_timeout(1200)
    assert "catalog isn’t in the builder yet" in p.text("#catalog-check")
    options = p.page.eval_on_selector_all("#f-course-catalogId option", "o => o.map(x => x.value)")
    earlier = [value for value in options if value][-1]
    p.page.select_option("#f-course-catalogId", earlier)
    p.page.wait_for_timeout(800)
    assert f"compared with the {earlier.replace('-', '–')} Catalog" in p.text("#catalog-check")
    p.close()


@test
def catalog_differences_are_review_items_not_errors(browser, base):
    p = Page(browser, base, "?example")
    p.open_group("editor-course")
    p.open_group("editor-description")
    p.page.fill("#f-course-prefix", "ITEC 2130")
    p.page.fill("#f-course-description", "A description that is not the catalog's.")
    p.page.wait_for_timeout(1500)
    p.page.get_by_role("button", name="Check my syllabus").first.click()
    p.page.wait_for_timeout(500)
    body = p.page.inner_text("body")
    assert "Course description differs from the" in body, "description difference is listed"
    assert "Please review" in body
    p.close()


@test
def ai_practice_wording_fills_and_is_editable(browser, base):
    p = Page(browser, base)
    p.start_blank()
    group = p.page.evaluate("document.querySelector('#ai-practices').closest('details').id")
    p.open_group(group)
    labels = p.page.eval_on_selector_all("#ai-practices label", "ls => ls.map(l => l.textContent)")
    assert labels == ["Practice 1: Prohibited", "Practice 2: Prescribed", "Practice 3: Open"], labels
    p.page.check("#ai-practice-prescribed")
    p.page.click("#ai-practices button[data-action='use-ai-practice']")
    text = p.page.input_value("#f-policies-aiPolicy")
    assert text.startswith("There are situations") and "http" not in text
    p.page.fill("#f-policies-aiPolicy", text + " Allowed on Labs 3 and 4.")
    p.page.on("dialog", lambda d: d.dismiss())
    p.page.check("#ai-practice-open")
    p.page.click("#ai-practices button[data-action='use-ai-practice']")
    assert p.page.input_value("#f-policies-aiPolicy").endswith("Labs 3 and 4."), "cancelling the replace keeps the edit"
    p.close()


@test
def sample_wording_fills_every_field_and_can_be_undone_by_editing(browser, base):
    p = Page(browser, base)
    p.start_blank()
    p.page.evaluate("document.querySelectorAll('.editor-group').forEach(g => g.open = true)")
    with open(os.path.join(ROOT, "content", "sample-wording.json"), encoding="utf-8") as handle:
        samples = {item["field"]: item["text"] for item in json.load(handle)["samples"]}
    boxes = p.page.eval_on_selector_all("[data-sample-for]", "all => all.map(b => b.dataset.sampleFor)")
    assert sorted(boxes) == sorted(samples), "every sample has a place in the editor, and every place has a sample"
    for path, text in samples.items():
        box = "#f-" + path.replace(".", "-")
        assert box[1:] + "-sample" in p.page.get_attribute(box, "aria-describedby"), "a screen reader reads the sample with the field"
        p.page.eval_on_selector(f"[data-sample-path='{path}']", "b => b.click()")
        assert p.page.input_value(box) == text, path
        assert p.page.evaluate("document.activeElement.id") == box[1:], path
    p.page.wait_for_timeout(500)
    assert "Late work is not accepted." in p.text("#course-policies"), "the preview shows it"
    p.close()


@test
def sample_wording_asks_before_replacing_and_turns_its_section_on(browser, base):
    p = Page(browser, base)
    p.start_blank()
    p.open_group("editor-policies")
    messages = []
    answer = {"accept": False}

    def respond(dialog):
        messages.append(dialog.message)
        if answer["accept"]:
            dialog.accept()
        else:
            dialog.dismiss()

    p.page.on("dialog", respond)
    late = p.page.get_by_role("button", name=re.compile(r"^Use this wording\s*: Late policy$"))
    p.page.fill("#f-policies-lateWork", "Labs may be one day late.")
    late.click()
    assert p.page.input_value("#f-policies-lateWork") == "Labs may be one day late.", "Cancel keeps the instructor's text"
    answer["accept"] = True
    late.click()
    assert p.page.input_value("#f-policies-lateWork") == "Late work is not accepted."
    late.click()
    assert len(messages) == 2, "nothing to ask when the box already has the sample"

    p.open_group("editor-first-week")
    assert not p.page.is_checked("#f-optionalSections-courseLogin")
    p.page.eval_on_selector("[data-sample-path='course.courseLogin']", "b => b.click()")
    assert p.page.is_checked("#f-optionalSections-courseLogin"), "the section is turned on so the wording appears"
    selected = p.page.evaluate("(() => { const b = document.activeElement; return b.value.slice(b.selectionStart, b.selectionEnd); })()")
    assert selected == "[fill in: date and time]", selected
    p.page.click("#run-check")
    assert "[fill in: date and time]" in p.text("#check-results"), "a blank left in the text is reported"
    p.page.focus("#f-course-courseLogin")
    p.page.fill("#f-course-courseLogin", "Log in by January 13 at 5 p.m.")
    p.page.click("#run-check")
    assert "[fill in:" not in p.text("#check-results")
    p.close()


@test
def missing_marker_opens_the_editor_at_its_field(browser, base):
    p = Page(browser, base)
    p.start_blank()
    marker = p.page.locator("button.missing-link[data-go-path='course.withdrawalDate']").first
    marker.click()
    p.page.wait_for_timeout(300)
    assert p.page.evaluate("document.activeElement.id") == "f-course-withdrawalDate"
    p.close()


@test
def missing_marker_works_from_student_preview(browser, base):
    p = Page(browser, base)
    p.start_blank()
    p.page.get_by_role("button", name="Student preview").first.click()
    p.page.wait_for_timeout(300)
    p.page.locator("button.missing-link[data-go-path='instructor.email']").first.click()
    p.page.wait_for_timeout(300)
    assert p.page.evaluate("document.activeElement.id") == "f-instructor-email"
    p.close()


@test
def attendance_points_to_the_withdrawal_date(browser, base):
    p = Page(browser, base)
    p.start_blank()
    p.open_group("editor-policies")
    p.page.click("#editor-policies button[data-go-path='course.withdrawalDate']")
    p.page.wait_for_timeout(300)
    assert p.page.evaluate("document.activeElement.id") == "f-course-withdrawalDate"
    p.close()


# ---------- College Content Editor: dates and lists ----------

class EditorPage(Page):
    """The College Content Editor page (content-editor.html)."""

    def __init__(self, browser, base):
        self.page = browser.new_page(viewport={"width": 1300, "height": 950}, accept_downloads=True)
        self.errors = []
        self.page.on("pageerror", lambda error: self.errors.append(str(error)))
        self.page.on("console", lambda message: message.type == "error" and self.errors.append(message.text))
        self.page.on("dialog", lambda dialog: dialog.accept())
        self.page.goto(f"{base}/content-editor.html")
        self.page.wait_for_function("document.querySelectorAll('#ce-section option').length > 2", timeout=20000)

    def choose(self, section_id):
        self.page.select_option("#ce-section", section_id)
        self.page.wait_for_selector("#ce-data fieldset", timeout=10000)

    def checks_text(self):
        self.page.wait_for_timeout(400)
        return self.text("#ce-data-checks")


@test
def dates_editor_checks_sends_and_reviewer_downloads(browser, base):
    p = EditorPage(browser, base)
    p.choose("academic-calendar")
    assert p.page.is_hidden("#ce-text-area"), "dates use the form, not the text box"
    p.page.wait_for_timeout(400)
    assert "No changes yet" in p.text("#ce-diff-summary")

    p.page.fill("#cd-Fall-2026-lastDayToDrop", "2026-09-04")
    p.page.fill("#cd-Fall-2026-lastDayToWithdraw", "2026-09-01")
    assert "withdraw must be after the last day to drop" in p.checks_text()
    p.page.fill("#cd-Fall-2026-lastDayToWithdraw", "2026-11-06")

    p.page.click("#cd-Fall-2026 [data-cd='add-day']")
    assert p.page.evaluate("document.activeElement.id").startswith("cd-Fall-2026-nc-"), "focus moves to the new row"
    assert "needs a date" in p.checks_text()
    new_row = p.page.evaluate("document.activeElement.id").replace("-date", "")
    p.page.fill(f"#{new_row}-date", "2026-10-16")
    checks = p.checks_text()
    assert "say what no-class date" in checks and "Oct 16, 2026 is listed twice" in checks, checks
    p.page.fill(f"#{new_row}-date", "2026-10-02")
    p.page.fill(f"#{new_row}-label", "Faculty Development Day - No Classes")
    checks = p.checks_text()
    assert "Fix before sending" not in checks, checks
    p.page.click("#cd-Fall-2026-verified")
    p.page.wait_for_timeout(300)

    changes = p.text("#ce-diff")
    assert "Fall 2026, Last day to drop (full-semester courses): (blank) → Sep 4, 2026" in changes, changes
    assert "added no-class date Oct 2, 2026 (Faculty Development Day - No Classes)" in changes, changes
    assert "Fall 2026: marked Confirmed" in changes, changes

    p.page.fill("#ce-name", "Pat Example")
    p.page.fill("#ce-title", "Academic Affairs")
    p.page.fill("#ce-effective", "2099-01-04")
    submission = p.page.evaluate("window.SCTCC.contentEditor.submissionText()")
    assert "(content/academic-calendar.json)" in submission
    assert "- Fall 2026: marked Confirmed" in submission
    p.close()

    reviewer = EditorPage(browser, base)
    reviewer.page.evaluate("document.querySelector('.ce-reviewer').open = true")
    reviewer.page.fill("#ce-submission", submission)
    reviewer.page.click("#ce-open-submission")
    reviewer.page.wait_for_selector("#ce-download-file:not([hidden])", timeout=10000)
    reviewer.page.wait_for_timeout(400)
    assert "Fall 2026: marked Confirmed" in reviewer.text("#ce-diff")
    with reviewer.page.expect_download() as info:
        reviewer.page.click("#ce-download-file")
    download = info.value
    assert download.suggested_filename == "academic-calendar-effective-2099-01-04.json", "a future change is a scheduled version"
    data = json.loads(open(download.path(), encoding="utf-8").read())
    fall = next(term for term in data["terms"] if term["term"] == "Fall" and term["year"] == "2026")
    assert fall["lastDayToDrop"] == "2026-09-04" and fall["lastDayToWithdraw"] == "2026-11-06"
    assert fall["verified"] is True
    assert {"date": "2026-10-02", "label": "Faculty Development Day - No Classes"} in fall["noClassDates"]
    assert [d["date"] for d in fall["noClassDates"]] == sorted(d["date"] for d in fall["noClassDates"]), "no-class dates are sorted"
    assert data["lastEditedBy"].startswith("Pat Example, Academic Affairs")
    assert data["version"] == "2099.01.04" and data["effectiveDate"] == "2099-01-04", "the dates file records its version"
    with reviewer.page.expect_download() as info:
        reviewer.page.click("#ce-download-manifest")
    manifest = json.loads(open(info.value.path(), encoding="utf-8").read())
    assert manifest["dataVersions"]["academic-calendar.json"] == {
        "version": "2026.11.25",
        "scheduled": [{"file": "academic-calendar-effective-2099-01-04.json", "version": "2099.01.04", "effectiveDate": "2099-01-04"}]
    }, manifest["dataVersions"]
    assert manifest["history"][0]["title"] == "Important dates (academic calendar)"
    assert data["owner"].startswith("Academic Affairs")
    reviewer.close()


@test
def dates_editor_adds_a_term_and_catches_dates_outside_it(browser, base):
    p = EditorPage(browser, base)
    p.choose("academic-calendar")
    p.page.select_option("#cd-new-term", "Fall")
    p.page.fill("#cd-new-year", "2027")
    p.page.click("[data-cd='add-term']")
    assert p.page.evaluate("document.activeElement.id") == "cd-Fall-2027-startDate"
    assert "Fall 2027: the first and last day of the term are needed." in p.checks_text()
    p.page.fill("#cd-Fall-2027-startDate", "2027-08-23")
    p.page.fill("#cd-Fall-2027-endDate", "2027-12-17")
    p.page.fill("#cd-Fall-2027-finalsStart", "2027-12-20")
    checks = p.checks_text()
    assert "is outside the term" in checks, checks
    p.page.click("#ce-data-checks button[data-target='cd-Fall-2027-finalsStart']")
    assert p.page.evaluate("document.activeElement.id") == "cd-Fall-2027-finalsStart", "a check jumps to its field"
    assert "Added Fall 2027" in p.text("#ce-diff")
    p.close()


@test
def ai_practices_editor_lists_changes(browser, base):
    p = EditorPage(browser, base)
    p.choose("ai-practices")
    p.page.fill("#ai-open-text", "")
    assert "Practice 3: Open needs its wording." in p.checks_text()
    p.page.fill("#ai-open-text", "AI tools may be used for any assignment unless the instructions say otherwise. Cite them.")
    p.page.wait_for_timeout(300)
    assert "Practice 3: Open: wording changed" in p.text("#ce-diff")
    p.close()


# ---------- College Content Editor: wording, versions, publishing ----------

def site_copy():
    """A copy of the builder to publish changed content into; returns (folder, server, base)."""
    folder = tempfile.mkdtemp(prefix="sctcc-site-")
    shutil.copytree(ROOT, folder, dirs_exist_ok=True, ignore=shutil.ignore_patterns(".git", "__pycache__", "tests"))
    server, base = serve(folder)
    return folder, server, base


def content_check(folder):
    run = subprocess.run(["node", os.path.join(folder, "scripts", "check-content.mjs")], capture_output=True, text=True)
    return run.returncode, run.stdout


def wording_page(browser, base, section_id, codes=True):
    """Opens a wording section; codes=True shows the formatting-codes box, so tests can type codes."""
    p = EditorPage(browser, base)
    p.page.select_option("#ce-section", section_id)
    p.page.wait_for_function("document.querySelector('#ce-text').value.length > 0", timeout=10000)
    p.page.wait_for_timeout(500)
    if codes:
        p.page.check("#ce-codes")
    return p


def select_in_rich(page, words):
    """Selects the first place the words appear in the Word-like box."""
    page.evaluate("""(words) => {
        const walker = document.createTreeWalker(document.getElementById('ce-rich'), NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
            const at = walker.currentNode.nodeValue.indexOf(words);
            if (at === -1) continue;
            const range = document.createRange();
            range.setStart(walker.currentNode, at);
            range.setEnd(walker.currentNode, at + words.length);
            document.getElementById('ce-rich').focus();
            const selection = getSelection();
            selection.removeAllRanges();
            selection.addRange(range);
            return;
        }
        throw new Error('not found: ' + words);
    }""", words)


def paste_into_rich(page, html, plain=""):
    page.evaluate("""([html, plain]) => {
        const rich = document.getElementById('ce-rich');
        const data = new DataTransfer();
        if (html) data.setData('text/html', html);
        data.setData('text/plain', plain || 'x');
        rich.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    }""", [html, plain])


@test
def every_wording_section_round_trips_unchanged(browser, base):
    p = EditorPage(browser, base)
    results = p.page.evaluate("""async () => {
        const T = window.SCTCC.contentText;
        const manifest = await (await fetch('content/content-manifest.json')).json();
        const norm = (html) => new DOMParser().parseFromString(`<body>${html.replace(/<!--[\\s\\S]*?-->/g, '')}</body>`, 'text/html')
          .body.innerHTML.replace(/\\s+/g, ' ').replace(/> </g, '><').trim();
        const out = [];
        for (const section of manifest.sections) {
          if (section.pending) continue;
          const file = await (await fetch('content/' + section.file)).text();
          const source = T.fromHtml(file);
          out.push([section.file, norm(file) === norm(T.toFile(source.text, source, {}).file),
            T.check(source.text, source).filter((problem) => problem.level === 'error').length]);
        }
        return out;
    }""")
    assert len(results) >= 20, results
    changed = [name for name, same, _ in results if not same]
    assert not changed, f"changed by a round trip: {changed}"
    blocked = [name for name, _, errors in results if errors]
    assert not blocked, f"current wording has errors: {blocked}"
    p.close()


@test
def plain_text_rules_for_links_lists_bold_and_asterisks(browser, base):
    p = EditorPage(browser, base)
    convert = lambda text: p.page.evaluate("(t) => { const r = window.SCTCC.contentText; const s = { fields: [], classes: [] }; return [r.toHtml(t, s).html.replace(/\\s+/g, ' '), r.check(t, s).map((x) => x.level)]; }", text)
    html, levels = convert("See the [grievance policy](https://www.sctcc.edu/S3.24 Complaint Grievance.pdf).")
    assert 'href="https://www.sctcc.edu/S3.24%20Complaint%20Grievance.pdf"' in html and levels == ["warning"], (html, levels)
    html, _ = convert("See [Title IX](https://en.wikipedia.org/wiki/Title_IX_(law)).")
    assert 'href="https://en.wikipedia.org/wiki/Title_IX_(law)"' in html, html
    html, levels = convert("See [D2L training](http://www.sctcc.edu/d2l) and [Accessibility](www.sctcc.edu/accessibility).")
    assert 'href="https://www.sctcc.edu/d2l"' in html and 'href="https://www.sctcc.edu/accessibility"' in html and not levels, (html, levels)
    html, levels = convert("Email [Accessibility Services](mailto:acc@sctcc.edu).")
    assert 'href="mailto:acc@sctcc.edu"' in html and not levels, (html, levels)
    _, levels = convert("See [the policy](policy page).")
    assert "error" in levels, levels
    html, _ = convert("2026. A year at the start of a line.")
    assert html == "<p>2026. A year at the start of a line.</p>", html
    html, _ = convert("\\1. Not a list.")
    assert html == "<p>1. Not a list.</p>", html
    html, levels = convert("Use **bold *and italic* inside**.")
    assert html == "<p>Use <strong>bold <em>and italic</em> inside</strong>.</p>" and not levels, (html, levels)
    html, levels = convert("*Note: grades are 5 * 3.")
    assert html == "<p>*Note: grades are 5 * 3.</p>" and levels == ["warning"], (html, levels)
    html, levels = convert("\\*Note on purpose.")
    assert html == "<p>*Note on purpose.</p>" and not levels, (html, levels)
    html, _ = convert("• Word bullet\n\to Word sub-bullet")
    assert "<ul> <li>Word bullet <ul> <li>Word sub-bullet</li>" in html, html
    back = p.page.evaluate("() => { const r = window.SCTCC.contentText; const s = r.fromHtml('<p><strong>bold <em>italic</em> bold</strong> and a * star</p><p>1. Not a list</p>'); return [s.text, r.toHtml(s.text, s).html]; }")
    assert back[1] == "<p><strong>bold <em>italic</em> bold</strong> and a * star</p>\n<p>1. Not a list</p>", back
    p.close()


@test
def wording_change_survives_email_and_publishes_with_version(browser, base):
    folder, server, site = site_copy()
    try:
        p = wording_page(browser, site, "academic-integrity")
        info = p.text("#ce-section-info")
        assert "Version" in info and "2026.07" in info, info
        text = p.page.input_value("#ce-text")
        p.page.fill("#ce-text", text.replace("[here](", "[Complaint and grievance policy and procedure](").replace("procedure 3.24.1 ", ""))
        p.page.fill("#ce-name", "Pat Example")
        p.page.fill("#ce-title", "Campus Life")
        p.page.fill("#ce-reason", "Descriptive link words.")
        p.page.click("#ce-send")
        assert "effective date" in p.text("#ce-send-result"), "the effective date is required"
        assert p.page.evaluate("document.activeElement.id") == "ce-effective"
        p.page.fill("#ce-effective", "2099-01-04")
        submission = p.page.evaluate("window.SCTCC.contentEditor.submissionText()")
        assert "Effective date: 2099-01-04" in submission and "Based on version: 2026.07" in submission
        p.close()

        # A plain-text email wraps long lines at 76 characters; the reviewer still gets the paragraphs.
        wrap = lambda line: textwrap.fill(line, 76, break_long_words=False, break_on_hyphens=False)
        wrapped = "\n".join(wrap(line) if len(line) > 76 else line for line in submission.split("\n"))
        email = "Hello Brian,\r\n\r\n" + wrapped.replace("\n", "\r\n") + "\r\n\r\nThanks,\r\nPat"
        r = EditorPage(browser, site)
        r.page.evaluate("document.querySelector('.ce-reviewer').open = true")
        r.page.fill("#ce-submission", email)
        r.page.click("#ce-open-submission")
        r.page.wait_for_selector("#ce-reviewer-result:not([hidden])", timeout=10000)
        r.page.wait_for_timeout(500)
        result = r.text("#ce-reviewer-result")
        assert r.page.is_visible("#ce-download-manifest"), result
        assert "Effective January 4, 2099" in result and "email changed this text" not in result, result
        assert r.page.eval_on_selector_all("#ce-preview p", "ps => ps.length") == 2, "wrapped lines are joined again"
        assert r.page.input_value("#ce-effective") == "2099-01-04" and r.page.input_value("#ce-name") == "Pat Example"
        assert "syllabi keep the current wording until January 4, 2099" in result, result
        with r.page.expect_download() as info:
            r.page.click("#ce-download-file")
        assert info.value.suggested_filename == "academic-integrity-effective-2099-01-04.html", info.value.suggested_filename
        section_file = open(info.value.path(), encoding="utf-8").read()
        assert "VERSION: 2099.01.04" in section_file and "EFFECTIVE: 2099-01-04" in section_file, section_file[:600]
        assert "Complaint and grievance policy and procedure</a>" in section_file
        with r.page.expect_download() as info:
            r.page.click("#ce-download-manifest")
        assert info.value.suggested_filename == "content-manifest.json"
        manifest = json.loads(open(info.value.path(), encoding="utf-8").read())
        r.close()

        # The section keeps its current version; the change waits as a scheduled version.
        entry = next(section for section in manifest["sections"] if section["id"] == "academic-integrity")
        assert entry["version"] == "2026.07" and "effectiveDate" not in entry, entry
        assert entry["scheduled"] == [{"file": "academic-integrity-effective-2099-01-04.html", "version": "2099.01.04", "effectiveDate": "2099-01-04"}], entry
        latest = manifest["history"][0]
        assert latest["file"] == "academic-integrity.html" and latest["contentVersion"] == manifest["contentVersion"], latest
        assert latest["scheduledFile"] == "academic-integrity-effective-2099-01-04.html", latest
        assert latest["editedBy"] == "Pat Example, Campus Life" and latest["summary"] == "Descriptive link words.", latest

        # The newest change before this one, whatever the college has published by now.
        previous = max(manifest["history"][1:], key=lambda item: max(item["published"], item["effectiveDate"]))

        # Uploading the section without the manifest fails the content check; both together pass.
        open(os.path.join(folder, "content", "academic-integrity-effective-2099-01-04.html"), "w", encoding="utf-8").write(section_file)
        code, output = content_check(folder)
        assert code == 1 and "Upload the content-manifest.json" in output, output
        open(os.path.join(folder, "content", "content-manifest.json"), "w", encoding="utf-8").write(json.dumps(manifest, indent=2) + "\n")
        code, output = content_check(folder)
        assert code == 0, output

        # Before January 4, 2099 the builder keeps the current wording and lists the coming change.
        before = Page(browser, site, "?contentDate=2099-01-03")
        before.page.click("[data-start='sample']")
        before.page.wait_for_timeout(800)
        assert before.page.get_by_role("link", name="Complaint and grievance policy and procedure").count() == 0
        status = before.page.text_content("#builder-status-body")
        assert "Coming changes" in status and "College Academic Integrity Policy, version 2099.01.04, effective January 4, 2099" in status, status
        assert "as of January 3, 2099" in status, status
        assert f"Latest change: {previous['title']}, version {previous['version']}" in status, status
        before_version = before.page.evaluate("""async () => {
            const content = await SCTCC.contentLoader.loadContent(SCTCC.config);
            return content.contentVersion;
        }""")
        assert before_version == previous["contentVersion"], before_version
        before.close()

        # From January 4, 2099 the builder shows the new wording, and a syllabus saved before says what changed.
        b = Page(browser, site, "?contentDate=2099-01-04")
        b.page.click("[data-start='sample']")
        b.page.wait_for_timeout(800)
        assert b.page.get_by_role("link", name="Complaint and grievance policy and procedure").count() == 1
        warning = b.page.evaluate("""async (savedVersion) => {
            const content = await SCTCC.contentLoader.loadContent(SCTCC.config);
            const old = SCTCC.createExportEnvelope(SCTCC.createEmptySyllabusData(), savedVersion);
            return content.contentVersion + ' | ' + SCTCC.validateSyllabusData(old, { currentContentVersion: content.contentVersion, contentHistory: content.history }).warnings.join(' ');
        }""", previous["contentVersion"])
        status = b.page.text_content("#builder-status-body")
        assert "Latest change: College Academic Integrity Policy, version 2099.01.04, effective January 4, 2099" in status, status
        assert "Coming changes" not in status, status
        assert warning.startswith(manifest["contentVersion"] + " | "), warning
        assert "Changed: College Academic Integrity Policy (effective January 4, 2099)" in warning, warning
        b.close()

        # Opened again before the date, the editor edits the current version and shows the coming change.
        again = wording_page(browser, site, "academic-integrity")
        info = again.text("#ce-section-info")
        assert "2026.07" in info, info
        assert "Coming changes" in info and "2099.01.04, takes effect January 4, 2099" in info and "Descriptive link words." in info, info
        assert "Complaint and grievance policy and procedure" not in again.page.input_value("#ce-text")
        again.close()
    finally:
        server.shutdown()
        shutil.rmtree(folder, ignore_errors=True)


@test
def scheduled_versions_wait_for_their_effective_date(browser, base):
    import datetime
    today = datetime.date.today().isoformat()
    folder, server, site = site_copy()
    content = os.path.join(folder, "content")
    try:
        def write(name, text):
            open(os.path.join(content, name), "w", encoding="utf-8").write(text)

        def scheduled_copy(name, version, effective, words):
            text = open(os.path.join(content, name), encoding="utf-8").read()
            text = re.sub(r"VERSION: \S+", f"VERSION: {version}\n  EFFECTIVE: {effective}", text, count=1)
            return text.rstrip() + f"\n<p>{words}</p>\n"

        # Pulse App: one scheduled version that has arrived, one far in the future.
        write("pulse-app-effective-2026-12-01.html", scheduled_copy("pulse-app.html", "2026.12.01", "2026-12-01", "Arrived pulse words."))
        write("pulse-app-effective-2099-01-04.html", scheduled_copy("pulse-app.html", "2099.01.04", "2099-01-04", "Far future pulse words."))
        # The pending AI policy gets its first college statement, effective in the future.
        write("ai-policy-effective-2099-01-04.html", "<!--\n  SECTION: AI Policy\n  VERSION: 2099.01.04\n  EFFECTIVE: 2099-01-04\n-->\n<p>College AI rule for testing.</p>\n")
        # The academic calendar: a scheduled version with a different owner line.
        calendar = json.load(open(os.path.join(content, "academic-calendar.json"), encoding="utf-8"))
        calendar.update(owner="Scheduled owner", version="2099.01.04", effectiveDate="2099-01-04")
        write("academic-calendar-effective-2099-01-04.json", json.dumps(calendar, indent=2) + "\n")

        manifest = json.load(open(os.path.join(content, "content-manifest.json"), encoding="utf-8"))
        sections = {section["id"]: section for section in manifest["sections"]}
        sections["pulse-app"]["scheduled"] = [
            {"file": "pulse-app-effective-2099-01-04.html", "version": "2099.01.04", "effectiveDate": "2099-01-04"},
            {"file": "pulse-app-effective-2026-12-01.html", "version": "2026.12.01", "effectiveDate": "2026-12-01"}]
        sections["ai-policy"]["scheduled"] = [{"file": "ai-policy-effective-2099-01-04.html", "version": "2099.01.04", "effectiveDate": "2099-01-04"}]
        manifest["dataVersions"]["academic-calendar.json"]["scheduled"] = [
            {"file": "academic-calendar-effective-2099-01-04.json", "version": "2099.01.04", "effectiveDate": "2099-01-04"}]
        entry = lambda version, effective, title, file, scheduled, n: {
            "contentVersion": f"2026.12.16-{n}", "published": today, "file": file, "title": title,
            "version": version, "effectiveDate": effective, "scheduledFile": scheduled}
        manifest["history"] = [
            entry("2099.01.04", "2099-01-04", "Important dates (academic calendar)", "academic-calendar.json", "academic-calendar-effective-2099-01-04.json", 5),
            entry("2099.01.04", "2099-01-04", "AI Policy", "ai-policy.html", "ai-policy-effective-2099-01-04.html", 4),
            entry("2099.01.04", "2099-01-04", "Pulse App for D2L", "pulse-app.html", "pulse-app-effective-2099-01-04.html", 3),
            entry("2026.12.01", "2026-12-01", "Pulse App for D2L", "pulse-app.html", "pulse-app-effective-2026-12-01.html", 2),
        ] + manifest["history"]
        manifest["contentVersion"] = "2026.12.16-5"
        write("content-manifest.json", json.dumps(manifest, indent=2) + "\n")
        code, output = content_check(folder)
        assert code == 0, output

        # Today: the version that has arrived is used, the far-future ones wait.
        b = Page(browser, site)
        b.page.click("[data-start='sample']")
        b.page.wait_for_timeout(800)
        now = b.page.evaluate("""async () => {
            const c = await SCTCC.contentLoader.loadContent(SCTCC.config);
            const pulse = c.sections.find((s) => s.definition.id === 'pulse-app');
            const ai = c.sections.find((s) => s.definition.id === 'ai-policy');
            return { pulse: pulse.fragment.textContent, aiPending: ai.pending === true, owner: c.academicCalendar.owner,
                     version: c.contentVersion, waiting: c.waiting.map((w) => w.title + ' ' + w.effectiveDate).sort(), errors: c.errors };
        }""")
        assert "Arrived pulse words." in now["pulse"] and "Far future" not in now["pulse"], now
        assert now["aiPending"] and now["owner"].startswith("Academic Affairs") and not now["errors"], now
        assert now["version"] == "2026.12.16-2", "the newest change in effect is the arrived Pulse version"
        assert now["waiting"] == ["Artificial Intelligence (AI) Policy 2099-01-04", "Important dates (academic calendar) 2099-01-04", "Pulse App for D2L 2099-01-04"], now
        body = b.page.inner_text("main")
        assert "Arrived pulse words." in body and "Far future pulse words." not in body, "the syllabus shows the version in effect"
        status = b.page.text_content("#builder-status-body")
        assert "Coming changes" in status and "Pulse App for D2L, version 2099.01.04, effective January 4, 2099" in status, status
        assert "Content date" not in status, "no notice on today's date"
        b.close()

        # On the far-future date every scheduled version is in effect, and the AI policy is no longer pending.
        later = Page(browser, site, "?contentDate=2099-01-04")
        then = later.page.evaluate("""async () => {
            const c = await SCTCC.contentLoader.loadContent(SCTCC.config);
            const pulse = c.sections.find((s) => s.definition.id === 'pulse-app');
            const ai = c.sections.find((s) => s.definition.id === 'ai-policy');
            return { pulse: pulse.fragment.textContent, ai: ai.fragment ? ai.fragment.textContent : '', aiPending: ai.pending === true,
                     owner: c.academicCalendar.owner, version: c.contentVersion, waiting: c.waiting.length };
        }""")
        assert "Far future pulse words." in then["pulse"] and "Arrived pulse words." not in then["pulse"], then
        assert not then["aiPending"] and "College AI rule for testing." in then["ai"], then
        assert then["owner"] == "Scheduled owner" and then["version"] == "2026.12.16-5" and then["waiting"] == 0, then
        later.close()

        # The editor starts from the version in effect today; a change effective today replaces it
        # and drops the scheduled version that had arrived, but keeps the far-future one.
        p = wording_page(browser, site, "pulse-app")
        info = p.text("#ce-section-info")
        assert "2026.12.01, effective December 1, 2026" in info and "takes effect January 4, 2099" in info, info
        text = p.page.input_value("#ce-text")
        assert "Arrived pulse words." in text, text
        p.page.fill("#ce-text", text.replace("Arrived pulse words.", "Arrived pulse words, edited."))
        p.page.fill("#ce-name", "Pat Example")
        p.page.fill("#ce-title", "eLearning")
        p.page.fill("#ce-effective", today)
        submission = p.page.evaluate("window.SCTCC.contentEditor.submissionText()")
        assert "Based on version: 2026.12.01" in submission, submission
        p.close()
        r = EditorPage(browser, site)
        r.page.evaluate("document.querySelector('.ce-reviewer').open = true")
        r.page.fill("#ce-submission", submission)
        r.page.click("#ce-open-submission")
        r.page.wait_for_selector("#ce-download-file:not([hidden])", timeout=10000)
        r.page.wait_for_timeout(400)
        with r.page.expect_download() as info:
            r.page.click("#ce-download-file")
        assert info.value.suggested_filename == "pulse-app.html", "a change effective today replaces the current file"
        section_file = open(info.value.path(), encoding="utf-8").read()
        with r.page.expect_download() as info:
            r.page.click("#ce-download-manifest")
        published = json.loads(open(info.value.path(), encoding="utf-8").read())
        r.close()
        pulse = next(section for section in published["sections"] if section["id"] == "pulse-app")
        assert pulse["version"] == today.replace("-", ".") and pulse["effectiveDate"] == today, pulse
        assert pulse["scheduled"] == [{"file": "pulse-app-effective-2099-01-04.html", "version": "2099.01.04", "effectiveDate": "2099-01-04"}], pulse
        assert "Arrived pulse words, edited." in section_file
        write("pulse-app.html", section_file)
        write("content-manifest.json", json.dumps(published, indent=2) + "\n")
        code, output = content_check(folder)
        assert code == 0 and "pulse-app-effective-2026-12-01.html" in output and "can be deleted" in output, output

        # A scheduled file uploaded without its manifest is an error.
        write("turnitin-effective-2099-02-01.html", scheduled_copy("turnitin.html", "2099.02.01", "2099-02-01", "Orphan."))
        code, output = content_check(folder)
        assert code == 1 and "turnitin-effective-2099-02-01.html" in output and "would never take effect" in output, output
    finally:
        server.shutdown()
        shutil.rmtree(folder, ignore_errors=True)


@test
def reviewer_opens_the_attached_txt_copy(browser, base):
    p = wording_page(browser, base, "diversity-statement")
    p.page.fill("#ce-text", p.page.input_value("#ce-text") + "\nA new closing sentence.")
    p.page.fill("#ce-name", "Pat Example")
    p.page.fill("#ce-title", "Diversity Office")
    p.page.fill("#ce-effective", "2027-01-04")
    with p.page.expect_download() as info:
        p.page.click("#ce-download-copy")
    copy = os.path.join(tempfile.mkdtemp(prefix="sctcc-change-"), info.value.suggested_filename)
    info.value.save_as(copy)
    p.close()
    r = EditorPage(browser, base)
    r.page.evaluate("document.querySelector('.ce-reviewer').open = true")
    r.page.set_input_files("#ce-submission-file", copy)
    r.page.wait_for_selector("#ce-download-file:not([hidden])", timeout=10000)
    assert "A new closing sentence." in r.page.input_value("#ce-text")
    r.close()


@test
def damaged_email_is_caught_before_download(browser, base):
    p = wording_page(browser, base, "diversity-statement")
    p.page.fill("#ce-text", p.page.input_value("#ce-text") + "\nAdded sentence.")
    p.page.fill("#ce-name", "Pat Example")
    p.page.fill("#ce-title", "Diversity Office")
    p.page.fill("#ce-effective", "2027-01-04")
    submission = p.page.evaluate("window.SCTCC.contentEditor.submissionText()")
    p.close()
    # Paragraph breaks lost: two paragraphs run together.
    damaged = submission.replace("\n\nAdded sentence.", "\nAdded sentence.")
    r = EditorPage(browser, base)
    r.page.evaluate("document.querySelector('.ce-reviewer').open = true")
    r.page.fill("#ce-submission", damaged)
    r.page.click("#ce-open-submission")
    r.page.wait_for_timeout(1200)
    assert "email changed this text" in r.text("#ce-reviewer-result")
    assert r.page.is_hidden("#ce-download-file")
    r.close()


@test
def aasc_review_makes_a_word_document_with_tracked_changes(browser, base):
    import zipfile
    p = wording_page(browser, base, "navigating-d2l")
    text = p.page.input_value("#ce-text")
    p.page.fill("#ce-text", text.replace("\n- ", "\n- A new first item\n- ", 1).replace("Briefly, these are", "These are") + "\nA new closing paragraph.")
    p.page.fill("#ce-name", "Pat Example")
    p.page.fill("#ce-title", "eLearning")
    p.page.fill("#ce-effective", "2027-01-04")
    p.page.fill("#ce-reason", "Clearer steps.")
    submission = p.page.evaluate("window.SCTCC.contentEditor.submissionText()")
    p.close()
    r = EditorPage(browser, base)
    r.page.evaluate("document.querySelector('.ce-reviewer').open = true")
    r.page.fill("#ce-submission", submission)
    r.page.click("#ce-open-submission")
    r.page.wait_for_selector("#ce-aasc:not([hidden])", timeout=10000)
    with r.page.expect_download() as info:
        r.page.click("#ce-aasc")
    assert info.value.suggested_filename == "AASC review - Navigating D2L - effective 2027-01-04.docx"
    path = os.path.join(tempfile.mkdtemp(prefix="sctcc-aasc-"), "review.docx")
    info.value.save_as(path)
    mailto = r.page.evaluate("window.SCTCC.contentEditor.lastAascMailto()")
    assert mailto.startswith("mailto:magen.henry%40sctcc.edu?subject=AASC%20review%3A%20Navigating%20D2L"), mailto
    assert "Drag the Word document" in r.text("#ce-aasc-result")
    r.close()

    with zipfile.ZipFile(path) as archive:
        assert archive.testzip() is None
        names = set(archive.namelist())
        assert {"[Content_Types].xml", "word/document.xml", "word/styles.xml", "word/numbering.xml", "word/footer1.xml"} <= names, names
        document = archive.read("word/document.xml").decode("utf-8")
    import xml.dom.minidom
    xml.dom.minidom.parseString(document)  # well-formed
    assert "<w:ins " in document and "<w:del " in document, "changes are Word tracked changes"
    assert "A new first item" in document and "A new closing paragraph." in document
    assert "{Accepted file formats}" in document, "fill-ins are shown by name"
    assert "Clearer steps." in document and "Pat Example, eLearning" in document
    assert "AASC decision" in document and "Curator approval" in document
    assert '<w:pStyle w:val="Heading1"/>' in document and "<w:numPr>" in document, "real headings and lists"


@test
def ai_rules_are_under_college_policies_right_after_the_college_policy(browser, base):
    p = Page(browser, base)
    p.page.click("[data-start='sample']")
    p.page.wait_for_timeout(800)
    heading = p.page.inner_text("#editor-college-policies > summary").strip()
    assert heading.startswith("3 ") and "College policies" in heading, heading
    assert p.page.locator("#editor-college-policies #ai-practices input[name='ai-practice']").count() == 3, "the course AI practices are offered"
    assert p.page.locator("#editor-college-policies #f-policies-aiPolicy").count() == 1
    assert p.page.locator("#editor-policies #f-policies-aiPolicy").count() == 0
    assert p.page.inner_text("#editor-policies > summary").strip().startswith("4 ")
    p.close()


@test
def college_and_course_policies_have_distinct_headings(browser, base):
    p = Page(browser, base)
    p.start_blank()
    heading = p.page.get_by_role("heading", name="College Academic Integrity Policy")
    assert heading.count() == 1 and heading.inner_text().startswith("3."), heading.all_inner_texts()
    assert p.page.locator("#editor-college-policies legend", has_text="College Academic Integrity Policy").count() == 1
    assert p.page.locator("label[for='f-policies-aiPolicy']").text_content().strip().startswith("Course AI Policy"), p.page.locator("label[for='f-policies-aiPolicy']").text_content()
    p.close()


@test
def content_editor_help_tooltips_report_link_and_https(browser, base):
    p = wording_page(browser, base, "technical-support", codes=False)
    order = p.page.evaluate("""() => {
        const help = document.getElementById('ce-format-help-box');
        const box = document.getElementById('ce-rich');
        return [help.open, !!(help.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING)];
    }""")
    assert order == [True, True], "How to format is open and above the editing box"
    tip = p.page.locator("#ce-tip-bold")
    assert not tip.is_visible()
    p.page.hover("button[data-format='bold']")
    assert tip.is_visible() and "Select words" in tip.inner_text(), "hover shows directions"
    p.page.keyboard.press("Escape")
    assert not tip.is_visible(), "Esc hides them"
    p.page.mouse.move(5, 5)
    p.page.focus("button[data-format='link']")
    p.page.keyboard.press("Shift+Tab")
    p.page.keyboard.press("Tab")
    assert p.page.locator("#ce-tip-link").is_visible(), "keyboard focus shows directions"
    for kind in ["bold", "italic", "bullet", "subbullet", "numbered", "link"]:
        described = p.page.get_attribute(f"button[data-format='{kind}']", "aria-describedby")
        assert described and p.page.locator(f"#{described}").inner_text().strip(), kind
    report = p.page.locator("#ce-report-problem")
    assert report.is_visible() and report.get_attribute("href").startswith("https://"), report.get_attribute("href")
    assert "Report a problem" in report.inner_text()
    p.page.check("#ce-codes")
    text = p.page.input_value("#ce-text")
    assert "http://" not in text, "the current wording already uses https"
    p.page.fill("#ce-text", text + "\nSee [the help page](http://www.sctcc.edu/help).")
    p.page.wait_for_timeout(500)
    assert p.page.locator("#ce-preview a[href='https://www.sctcc.edu/help']").count() == 1, p.page.inner_html("#ce-preview")
    assert "http://" not in p.text("#ce-checks")
    assert not p.errors, p.errors
    p.close()


@test
def word_like_box_formats_without_codes(browser, base):
    p = wording_page(browser, base, "turnitin", codes=False)
    assert p.page.is_visible("#ce-rich") and not p.page.is_visible("#ce-text"), "the Word-like box is the default"
    assert p.page.locator("#ce-rich a").count() >= 1 and "](" not in p.page.inner_text("#ce-rich"), "links show as links, not codes"
    select_in_rich(p.page, "Turnitin.com plagiarism")
    p.page.click("button[data-format='bold']")
    p.page.wait_for_timeout(400)
    assert "**Turnitin.com plagiarism**" in p.page.input_value("#ce-text"), p.page.input_value("#ce-text")[:200]
    select_in_rich(p.page, "Students agree")
    p.page.click("button[data-format='italic']")
    p.page.wait_for_timeout(400)
    assert "*Students agree*" in p.page.input_value("#ce-text")
    select_in_rich(p.page, "Terms and Conditions of Use")
    p.page.evaluate("window.prompt = () => 'www.turnitin.com/terms'")
    p.page.click("button[data-format='link']")
    p.page.wait_for_timeout(400)
    assert "[Terms and Conditions of Use](https://www.turnitin.com/terms)" in p.page.input_value("#ce-text"), "link made, and made https"
    # Lists: a paragraph becomes a bullet, and Sub-bullet moves the next bullet in under it.
    p.page.evaluate("""() => {
        const rich = document.getElementById('ce-rich');
        rich.insertAdjacentHTML('beforeend', '<p>First point</p><p>Second point</p>');
        rich.dispatchEvent(new Event('input'));
    }""")
    p.page.wait_for_timeout(300)
    select_in_rich(p.page, "First point")
    p.page.click("button[data-format='bullet']")
    select_in_rich(p.page, "Second point")
    p.page.click("button[data-format='bullet']")
    p.page.wait_for_timeout(200)
    select_in_rich(p.page, "Second point")
    p.page.click("button[data-format='subbullet']")
    p.page.wait_for_timeout(400)
    lines = p.page.input_value("#ce-text").split("\n")
    assert "- First point" in lines and "    - Second point" in lines, lines[-6:]
    # The preview and the plain text agree, and nothing was lost from the original wording.
    assert p.page.locator("#ce-preview ul ul li", has_text="Second point").count() == 1
    assert "Turnitin.com is just one of various plagiarism prevention tools" in p.page.input_value("#ce-text")
    # Typing works like a normal box.
    select_in_rich(p.page, "Second point")
    p.page.keyboard.press("End")
    p.page.keyboard.type(" and more")
    p.page.wait_for_timeout(400)
    assert "    - Second point and more" in p.page.input_value("#ce-text").split("\n")
    assert not p.errors, p.errors
    p.close()


@test
def word_like_box_leaves_every_section_unchanged(browser, base):
    p = EditorPage(browser, base)
    ids = p.page.evaluate("Array.from(document.querySelectorAll('#ce-section option')).map((o) => o.value).filter(Boolean)")
    changed = []
    for section_id in ids:
        if section_id in ("academic-calendar", "ai-practices"):
            continue
        p.page.select_option("#ce-section", section_id)
        p.page.wait_for_timeout(400)
        before = p.page.input_value("#ce-text")
        p.page.evaluate("document.getElementById('ce-rich').dispatchEvent(new Event('input'))")
        p.page.wait_for_timeout(300)
        if p.page.input_value("#ce-text") != before:
            changed.append(section_id)
    assert len(ids) >= 20 and not changed, changed
    assert not p.errors, p.errors
    p.close()


@test
def word_like_box_pastes_from_word_and_keeps_fill_ins(browser, base):
    p = wording_page(browser, base, "enrollment-requirements", codes=False)
    chip = p.page.locator("#ce-rich .ce-fill-in")
    assert chip.count() == 1 and chip.get_attribute("contenteditable") == "false", "fill-ins are protected tags"
    original = p.page.input_value("#ce-text")
    p.page.evaluate("""() => {
        const rich = document.getElementById('ce-rich');
        const p = document.createElement('p');
        p.append(document.createElement('br'));
        rich.append(p);
        const range = document.createRange();
        range.setStart(p, 0);
        rich.focus();
        getSelection().removeAllRanges();
        getSelection().addRange(range);
    }""")
    word = ("<html><head><style>p{color:red}</style></head><body><!--StartFragment-->"
            "<p class=MsoNormal><b>Note:</b> see the <a href='http://www.sctcc.edu/x'>help page</a>.</p>"
            "<p class=MsoListParagraphCxSpFirst><span style='font-family:Symbol'>·<span style='font:7.0pt'>&nbsp;&nbsp;&nbsp; </span></span>Item one</p>"
            "<p class=MsoListParagraphCxSpLast><span style='font-family:\"Courier New\"'>o<span>&nbsp;&nbsp; </span></span>Sub item</p>"
            "<script>alert(1)</script><!--EndFragment--></body></html>")
    paste_into_rich(p.page, word)
    p.page.wait_for_timeout(500)
    text = p.page.input_value("#ce-text")
    lines = [line for line in text.split("\n") if line.strip()]
    assert "**Note:** see the [help page](https://www.sctcc.edu/x)." in lines, lines[-4:]
    assert "- Item one" in lines and "    - Sub item" in lines, lines[-4:]
    assert "alert" not in text and "color" not in text
    assert text.startswith(original.strip()[:80]), "the original wording is still there"
    assert "{Withdrawal date}" in text, "the fill-in is kept"
    assert not p.errors, p.errors
    p.close()


@test
def owner_records_a_review_date_without_the_editor(browser, base):
    folder, server, site = site_copy()
    try:
        p = wording_page(browser, site, "turnitin")
        original = p.page.input_value("#ce-text")
        p.page.check("#ce-mode-review")
        assert p.page.is_visible("#ce-reviewed") and not p.page.is_visible("#ce-text"), "a date instead of the editing box"
        assert not p.page.is_visible("#ce-effective") and not p.page.is_visible("#ce-diff")
        assert p.page.is_visible("#ce-preview"), "the current wording is still shown to read"
        p.page.fill("#ce-reviewed", "2026-12-09")
        p.page.fill("#ce-name", "Pat Example")
        p.page.fill("#ce-title", "Academic Affairs")
        p.page.click("#ce-send")
        p.page.wait_for_timeout(500)
        mailto = p.page.evaluate("window.SCTCC.contentEditor.lastMailto()")
        assert "reviewed%2C%20no%20change" in mailto, mailto[:200]
        submission = p.page.evaluate("window.SCTCC.contentEditor.submissionText()")
        assert "Review only: yes" in submission and "Date reviewed: 2026-12-09" in submission, submission
        p.close()

        r = EditorPage(browser, site)
        r.page.evaluate("document.querySelector('.ce-reviewer').open = true")
        r.page.fill("#ce-submission", submission)
        r.page.click("#ce-open-submission")
        r.page.wait_for_timeout(800)
        assert "no change" in r.text("#ce-reviewer-result")
        assert r.page.is_visible("#ce-download-file") and not r.page.is_visible("#ce-download-manifest")
        assert r.page.input_value("#ce-reviewed") == "2026-12-09"
        with r.page.expect_download() as info:
            r.page.click("#ce-download-file")
        saved = os.path.join(folder, "downloaded-turnitin.html")
        info.value.save_as(saved)
        before = open(os.path.join(folder, "content", "turnitin.html"), encoding="utf-8").read()
        after = open(saved, encoding="utf-8").read()
        assert "LAST-REVIEWED: 2026-12-09" in after and "REVIEWED: 2026-12-09 by Pat Example, Academic Affairs, no wording change" in after, after[:600]
        body = lambda text: text.split("-->", 1)[1]
        assert body(before) == body(after), "the wording is unchanged"
        version = lambda text: re.search(r"VERSION:\s*(\S+)", text).group(1)
        assert version(before) == version(after), "the version is unchanged"
        assert not r.errors, r.errors
        r.close()
    finally:
        server.shutdown()
        shutil.rmtree(folder, ignore_errors=True)


@test
def ai_policy_editor_starts_with_the_placeholder(browser, base):
    p = wording_page(browser, base, "ai-policy")
    text = p.page.input_value("#ce-text")
    assert "written by an AI" in text, text
    assert "placeholder" in p.text("#ce-section-info").lower()
    assert not p.page.is_visible("#ce-mode-review"), "nothing to review yet"
    assert "still the placeholder" in p.text("#ce-checks")
    p.page.fill("#ce-name", "Pat Example")
    p.page.fill("#ce-title", "Academic Affairs")
    p.page.fill("#ce-effective", "2027-01-04")
    p.page.click("#ce-send")
    assert "problem" in p.text("#ce-send-result"), "the placeholder can't be sent"
    p.page.fill("#ce-text", "SCTCC expects students to use AI tools honestly.")
    p.page.wait_for_timeout(1000)
    assert "still the placeholder" not in p.text("#ce-checks")
    p.page.click("#ce-start-over")
    p.page.wait_for_timeout(300)
    assert "written by an AI" in p.page.input_value("#ce-text"), "Start over brings the placeholder back"
    assert not p.errors, p.errors
    p.close()


@test
def ai_policy_shows_for_instructors_before_there_is_text(browser, base):
    p = Page(browser, base)
    p.start_blank()
    placeholder = p.page.locator(".ai-policy-placeholder")
    assert placeholder.count() == 1 and placeholder.is_visible(), "the instructor sees 3.5 with a marker"
    assert "section-number" not in placeholder.inner_html(), "the placeholder gets no number"
    shown = placeholder.inner_text().lower()
    assert "written by an ai" in shown and "placeholder, not college policy" in shown, shown
    p.page.click(".ai-policy-placeholder button.missing-link")
    p.page.wait_for_timeout(300)
    assert p.page.evaluate("document.activeElement.id") == "f-policies-aiPolicy"
    p.page.get_by_role("button", name="Student preview").first.click()
    p.page.wait_for_timeout(300)
    assert not placeholder.is_visible(), "not in the student view"
    p.page.click("#toggle-mode")
    p.page.wait_for_timeout(300)
    p.page.emulate_media(media="print")
    assert not placeholder.is_visible(), "not in the PDF"
    p.page.emulate_media(media="screen")
    p.page.fill("#f-policies-aiPolicy", "AI tools may be used for brainstorming only.")
    p.page.wait_for_timeout(600)
    assert p.page.locator(".ai-policy-placeholder").count() == 0
    heading = p.page.get_by_role("heading", name="Artificial Intelligence (AI) Policy")
    assert heading.inner_text().startswith("3.5"), heading.inner_text()
    course_heading = p.page.locator("h4", has_text="Course AI Policy")
    assert course_heading.count() == 1 and course_heading.is_visible(), "the instructor's part has its own heading"
    stand_in = p.page.locator(".ai-policy-placeholder-text")
    assert stand_in.is_visible(), "the placeholder statement still leads 3.5 in the editing preview"
    p.page.emulate_media(media="print")
    assert not stand_in.is_visible() and p.page.get_by_text("AI tools may be used for brainstorming only.").is_visible(), "the PDF has only the instructor's rules"
    p.page.emulate_media(media="screen")
    p.close()


@test
def confirmed_term_is_confirmed_in_the_builder(browser, base):
    folder, server, site = site_copy()
    try:
        path = os.path.join(folder, "content", "academic-calendar.json")
        data = json.load(open(path, encoding="utf-8"))
        assert data["status"] == "published"
        for term in data["terms"]:
            term["verified"] = term["term"] == "Spring" and term["year"] == "2027"
        json.dump(data, open(path, "w", encoding="utf-8"), indent=2)
        b = Page(browser, site)
        b.page.click("[data-start='sample']")
        b.page.wait_for_timeout(800)
        b.page.evaluate("document.querySelectorAll('details').forEach((d) => { d.open = true; })")
        box = b.page.inner_text("#fill-college-dates >> xpath=ancestor::div[contains(@class,'notice')]")
        assert "College dates for Spring 2027" in box and "not yet confirmed" not in box, box
        b.page.get_by_role("button", name="Save as PDF").first.click()
        b.page.wait_for_timeout(600)
        assert "Spring 2027 have not yet been confirmed" not in b.page.inner_text("#print-dialog")
        b.close()
    finally:
        server.shutdown()
        shutil.rmtree(folder, ignore_errors=True)


@test
def content_editor_faqs_open_search_and_deep_link(browser, base):
    p = EditorPage(browser, base)
    link = p.page.locator("#ce-faq-link")
    assert link.is_visible() and link.get_attribute("href") == "content-editor-faq.html"
    with p.page.context.expect_page() as popup:
        link.click()
    faq = popup.value
    faq.wait_for_selector("body.faq-ready", timeout=15000)
    assert faq.inner_text("h1") == "College Content Editor FAQs"
    assert faq.locator(".faq-item").count() >= 30, "the content editor's own questions load"
    assert faq.locator("#what-is-it .faq-question-text").inner_text() == "What is the College Content Editor?"
    assert faq.is_visible("#faq-close"), "opened from the editor, so it offers Close"
    faq.fill("#faq-query", "effective date")
    faq.wait_for_timeout(900)
    assert faq.get_attribute("#effective-date button", "aria-expanded") == "true", "a match opens"
    assert "match" in faq.inner_text("#faq-count")
    faq.close()
    direct = browser.new_page()
    direct.goto(f"{base}/content-editor-faq.html#publish-change")
    direct.wait_for_selector("body.faq-ready", timeout=15000)
    assert direct.get_attribute("#publish-change button", "aria-expanded") == "true", "a link opens its question"
    assert direct.get_attribute("#faq-builder-link", "href") == "content-editor.html"
    direct.goto(f"{base}/faq.html")
    direct.wait_for_selector("body.faq-ready", timeout=15000)
    assert direct.inner_text("h1") == "Syllabus Builder FAQs" and direct.locator("#effective-date").count() == 0, "the builder FAQs are unchanged"
    direct.close()
    assert not p.errors, p.errors
    p.close()


@test
def office_hours_blocks_and_booking_link(browser, base):
    p = Page(browser, base)
    p.start_blank()
    p.open_group("editor-instructor")
    p.page.click("#add-office-hours")
    p.page.check("#f-instructor-officeHoursBlocks-0-days-tuesday")
    p.page.check("#f-instructor-officeHoursBlocks-0-days-thursday")
    p.page.select_option("#f-instructor-officeHoursBlocks-0-startTime", "1")
    assert p.page.input_value("#f-instructor-officeHoursBlocks-0-startTime-period") == "pm", "1 o'clock guesses p.m."
    p.page.select_option("#f-instructor-officeHoursBlocks-0-endTime", "2")
    p.page.select_option("#f-instructor-officeHoursBlocks-0-endTime-minute", "30")
    p.page.fill("#f-instructor-officeHoursBlocks-0-location", "Zoom")
    p.page.fill("#f-instructor-officeHours", "Other times by appointment")
    p.page.fill("#f-instructor-bookingUrl", "https://outlook.office.com/bookwithme/user/example")
    p.page.wait_for_timeout(400)
    hours = p.text("#instructor-information .office-hours-list")
    assert hours.strip() == "Tuesdays and Thursdays, 1:00 p.m. – 2:30 p.m. (Zoom)", hours
    assert "Other times by appointment" in p.text("#instructor-information")
    link = p.page.locator("#instructor-information a", has_text="Book time with me")
    assert link.get_attribute("href") == "https://outlook.office.com/bookwithme/user/example"
    p.close()


@test
def blended_hybrid_definition_follows_the_modality(browser, base):
    p = Page(browser, base)
    p.start_blank()
    p.open_group("editor-schedule")
    p.page.select_option("#f-course-modality", "hybrid")
    p.page.check("#f-course-meetingPattern-days-monday")
    p.page.check("#f-course-meetingPattern-days-wednesday")
    p.page.select_option("#f-course-meetingPattern-startTime", "9")
    p.page.select_option("#f-course-meetingPattern-endTime", "10")
    p.page.select_option("#f-course-meetingPattern-endTime-minute", "50")
    p.page.fill("#f-course-location", "1-405")
    p.page.wait_for_timeout(400)
    info = p.text("#course-information")
    assert "This is a blended/hybrid course which meets Mondays and Wednesdays from 9:00 a.m. to 10:50 a.m. in room 1-405." in info, info
    assert "A portion of instruction is online (asynchronously or synchronously), with regularly scheduled in-person meetings." in info
    assert "Meets Mondays and Wednesdays, 9:00 a.m. to 10:50 a.m. The course" in p.text("#meeting-summary")
    p.page.select_option("#f-course-modality", "residential")
    p.page.wait_for_timeout(400)
    assert "A portion of instruction is online" not in p.text("#course-information")
    p.close()


@test
def exclusively_online_asks_for_format_and_release_time(browser, base):
    p = Page(browser, base)
    p.start_blank()
    p.open_group("editor-schedule")
    assert not p.page.is_visible("#f-course-onlineFormat")
    p.page.select_option("#f-course-modality", "online")
    assert p.page.is_visible("#f-course-onlineFormat")
    assert not p.page.is_visible("#f-course-location"), "online courses have no room"
    p.page.select_option("#f-course-onlineFormat", "asynchronous")
    assert not p.page.is_visible("#f-course-meetingPattern-days-monday"), "asynchronous courses have no meeting days"
    assert p.page.input_value("#f-calendar-mode") == "weekly", "an empty calendar switches to one row per week"
    p.page.select_option("#f-course-releaseDay", "Monday")
    p.page.select_option("#f-course-releaseTime", "8")
    p.page.wait_for_timeout(400)
    info = p.text("#course-information")
    assert "there are no scheduled class meetings" in info, info
    assert "New course material is released each Monday at 8:00 a.m." in info, info
    p.page.select_option("#f-course-onlineFormat", "synchronous")
    assert p.page.is_visible("#f-course-meetingPattern-days-monday")
    assert p.page.input_value("#f-calendar-mode") == "meetings"
    p.page.check("#f-course-meetingPattern-days-tuesday")
    p.page.select_option("#f-course-meetingPattern-startTime", "6")
    p.page.select_option("#f-course-meetingPattern-endTime", "7")
    p.page.select_option("#f-course-meetingPattern-endTime-minute", "15")
    p.page.wait_for_timeout(400)
    info = p.text("#course-information")
    assert "Class meets live online Tuesdays from 6:00 p.m. to 7:15 p.m." in info, info
    p.close()


@test
def date_pickers_open_near_the_begin_date(browser, base):
    p = Page(browser, base)
    p.start_blank()
    p.open_group("editor-course")
    p.page.select_option("#f-course-term", "Fall")
    p.open_group("editor-schedule")
    p.page.fill("#f-course-startDate", "2026-08-24")
    expected = {"endDate": "2026-12-01", "dropDate": "2026-08-01", "withdrawalDate": "2026-10-01"}
    for key, month in expected.items():
        selector = f"#f-course-{key}"
        p.page.dispatch_event(selector, "pointerdown")
        assert p.page.input_value(selector) == month, (key, p.page.input_value(selector))
        p.page.focus(selector)
        p.page.focus("#f-course-startDate")  # leave without choosing: the field empties again
        assert p.page.input_value(selector) == "", key
    # Summer ends three months after the start month.
    p.page.select_option("#f-course-term", "Summer")
    p.page.fill("#f-course-startDate", "2027-05-24")
    p.page.dispatch_event("#f-course-endDate", "pointerdown")
    assert p.page.input_value("#f-course-endDate") == "2027-08-01"
    # A date the instructor picks is kept.
    p.page.fill("#f-course-endDate", "2027-08-13")
    p.page.focus("#f-course-startDate")
    assert p.page.input_value("#f-course-endDate") == "2027-08-13"
    # A field that already has a date is left alone.
    p.page.dispatch_event("#f-course-endDate", "pointerdown")
    assert p.page.input_value("#f-course-endDate") == "2027-08-13"
    p.close()


@test
def links_are_bold_with_a_heavy_underline(browser, base):
    p = Page(browser, base, "?example")
    style = p.page.eval_on_selector("#main a[href^='http'], #main a[href^='mailto']",
                                    "a => { const s = getComputedStyle(a); return [s.fontWeight, parseFloat(s.textDecorationThickness)]; }")
    assert style[0] == "700" and style[1] >= 2, style
    p.close()


@test
def missing_items_have_go_to_field_and_are_listed_once(browser, base):
    p = Page(browser, base)
    p.start_blank()
    p.page.click("#run-check")
    p.page.wait_for_timeout(300)
    items = p.page.eval_on_selector_all("#check-results li", """rows => rows
        .filter((row) => row.textContent.includes('Missing: '))
        .map((row) => [row.textContent.replace('Go to field', '').trim(), Boolean(row.querySelector('button[data-go-path]'))])""")
    names = [name for name, _ in items]
    assert len(names) > 20 and len(names) == len(set(names)), names
    assert not [name for name, button in items if not button], items
    assert not [name for name in names if "[" in name or "needed" in name], names
    assert sum("Course prefix" in name or "Course number" in name for name in names) == 1, names
    assert sum("Course title" in name for name in names) == 1, names
    p.page.click("#check-results li:has-text('Missing: Course title') button")
    p.page.wait_for_timeout(300)
    assert p.page.evaluate("document.activeElement.id") == "f-course-title"
    p.page.fill("#f-course-prefix", "CPTR")
    p.page.wait_for_timeout(600)
    p.page.click("#run-check")
    p.page.wait_for_timeout(300)
    assert "Missing: Course number." in p.text("#check-results") and "Course prefix" not in p.text("#check-results")
    p.close()


@test
def web_addresses_in_lists_and_calendar_are_links(browser, base):
    p = Page(browser, base, "?example")
    p.page.evaluate("document.querySelectorAll('details').forEach((d) => { d.open = true; })")
    p.page.fill("#f-materials-required", "Textbook: https://openstax.org/details/books/example (free)\nNotebook <b>any</b>")
    for name in ("topic", "preparation", "due", "notes"):
        p.page.fill(f"#f-calendar-entries-0-{name}", f"See https://example.org/{name}.")
    p.page.wait_for_timeout(600)
    link = p.page.locator("#course-information li a[href='https://openstax.org/details/books/example']")
    assert link.count() == 1
    assert p.page.locator("#course-information li", has_text="Notebook <b>any</b>").count() == 1, "typed text stays text"
    row = p.page.locator(".calendar-table tbody tr").first
    links = row.locator("a").evaluate_all("list => list.map((a) => a.getAttribute('href'))")
    assert links == [f"https://example.org/{name}" for name in ("topic", "preparation", "due", "notes")], links
    assert "See https://example.org/due." in row.inner_text()
    p.close()


FAKE_FILES = """() => {
    /* Stands in for the computer's Open and Save dialogs, which a test cannot click. */
    window.testFiles = {};
    window.testSaves = [];
    const handle = (name) => ({
        name,
        getFile: async () => new File([window.testFiles[name]], name),
        createWritable: async () => ({ write: async (text) => { window.testFiles[name] = text; }, close: async () => {} })
    });
    window.showOpenFilePicker = async () => [handle('old.json')];
    window.showSaveFilePicker = async (options) => { window.testSaves.push(options.suggestedName); return handle(options.suggestedName); };
}"""


def open_last_term(browser, base):
    """A builder with last term's syllabus (old.json, Fall 2020) opened from a stand-in file."""
    p = Page(browser, base)
    p.page.evaluate(FAKE_FILES)
    p.page.evaluate("""() => {
        const data = JSON.parse(JSON.stringify(window.SCTCC_SAMPLE_DATA));
        Object.assign(data.course, { prefix: 'CPTR', number: '1118', term: 'Fall', year: '2020',
            startDate: '2020-08-24', endDate: '2020-12-18', dropDate: '2020-08-28', withdrawalDate: '2020-11-20' });
        data.calendar.entries = [
            { week: 1, meeting: 1, date: '2020-08-24', topic: 'Welcome' },
            { week: 1, meeting: 2, date: '2020-08-26', topic: 'Networks' }];
        window.testFiles['old.json'] = JSON.stringify(data);
    }""")
    p.page.click("[data-start='open']")
    p.page.wait_for_function("document.querySelector('#file-status').textContent.includes('old.json')")
    p.before = p.page.evaluate("window.testFiles['old.json']")
    return p


@test
def starting_next_term_leaves_last_terms_file_alone(browser, base):
    p = open_last_term(browser, base)
    assert "Start next term from this syllabus" in p.text("#data-messages")
    asked = []
    p.page.on("dialog", lambda dialog: (asked.append(dialog.message), dialog.accept()))
    p.page.click("[data-action='next-term']")
    p.page.wait_for_timeout(400)
    assert len(asked) == 1 and "old.json stays as you last saved it" in asked[0], asked
    for field in ("term", "year", "startDate", "endDate", "dropDate", "withdrawalDate"):
        assert p.page.input_value(f"#f-course-{field}") == "", field
    assert p.page.input_value("#f-course-number") == "1118"
    assert p.page.input_value("#f-calendar-entries-1-topic") == "Networks"
    assert "not saved" in p.text("#file-status")
    p.open_group("editor-course")
    p.page.select_option("#f-course-term", "Spring")
    p.page.select_option("#f-course-year", index=2)
    year = p.page.input_value("#f-course-year")
    p.page.click("[data-action='save']")
    p.page.wait_for_timeout(300)
    name = f"CPTR-1118-Spring-{year}-Syllabus.json"
    assert p.page.evaluate("window.testSaves") == [name]
    assert p.page.evaluate("window.testFiles['old.json']") == p.before, "last term's file is unchanged"
    p.page.fill("#f-course-title", "New title")
    p.page.click("[data-action='save']")
    p.page.wait_for_timeout(300)
    assert p.page.evaluate("window.testSaves") == [name], "after that, Save updates the new file without asking"
    assert "New title" in p.page.evaluate("(name) => window.testFiles[name]", name)
    p.close()


@test
def start_next_term_can_be_cancelled_and_needs_a_syllabus(browser, base):
    p = Page(browser, base)
    p.start_blank()
    p.page.click("[data-action='next-term']")
    assert "Open last term’s syllabus first" in p.text("#data-messages")
    p.close()
    p = open_last_term(browser, base)
    p.page.on("dialog", lambda dialog: dialog.dismiss())
    p.page.click("[data-action='next-term']")
    p.page.wait_for_timeout(300)
    assert p.page.input_value("#f-course-startDate") == "2020-08-24"
    assert "old.json" in p.text("#file-status")
    p.close()


@test
def save_asks_for_a_new_file_when_the_term_changes(browser, base):
    p = open_last_term(browser, base)
    p.open_group("editor-course")
    p.page.fill("#f-course-title", "Same term edit")
    p.page.click("[data-action='save']")
    p.page.wait_for_timeout(300)
    assert p.page.evaluate("window.testSaves") == [] and "Same term edit" in p.page.evaluate("window.testFiles['old.json']")
    before = p.page.evaluate("window.testFiles['old.json']")
    p.page.select_option("#f-course-term", "Spring")
    p.page.click("[data-action='save']")
    p.page.wait_for_timeout(300)
    assert p.page.evaluate("window.testSaves") == ["CPTR-1118-Spring-2020-Syllabus.json"]
    assert p.page.evaluate("window.testFiles['old.json']") == before, "last term's file is unchanged"
    assert "old.json was not changed" in p.text("#data-messages")
    p.close()


@test
def shift_dates_works_after_starting_next_term(browser, base):
    p = open_last_term(browser, base)
    p.page.on("dialog", lambda dialog: dialog.accept())
    p.page.click("[data-action='next-term']")
    p.open_group("editor-schedule")
    p.page.fill("#f-course-startDate", "2021-08-23")
    p.open_group("editor-calendar")
    with p.page.expect_popup() as popup:
        p.page.click("#calendar-shift-dates")
    workspace = popup.value
    workspace.wait_for_selector("#shift-dialog[open]")
    assert workspace.input_value("#shift-old") == "2020-08-24"
    assert workspace.input_value("#shift-new") == "2021-08-23"
    workspace.close()
    p.close()


@test
def a_link_whose_words_are_its_address_is_not_called_plain_text(browser, base):
    p = EditorPage(browser, base)
    check = lambda text: p.page.evaluate("(text) => SCTCC.contentText.check(text, {}).map((item) => item.message)", text)
    assert not [m for m in check("Visit [www.sctcc.edu/accessibility](https://www.sctcc.edu/accessibility).") if "plain text" in m]
    assert [m for m in check("Visit www.sctcc.edu/accessibility.") if "plain text" in m]
    assert [m for m in check("[Office](https://www.sctcc.edu/a) or https://www.sctcc.edu/b") if "sctcc.edu/b is shown as plain text" in m]
    p.close()


def separate_lecture_and_lab(p, lab_days=("tuesday",)):
    """Lecture Monday and Wednesday 9:00 to 9:50 in 1-405; lab 1:00 to 2:50 in 1-410; Spring 2027 dates."""
    page = p.page
    p.open_group("editor-course")
    page.select_option("#f-course-term", "Spring")
    page.select_option("#f-course-year", "2027")
    p.open_group("editor-schedule")
    page.select_option("#f-course-modality", "residential")
    page.fill("#f-course-startDate", "2027-01-11")
    page.fill("#f-course-endDate", "2027-01-29")
    page.check("#f-course-meetingPattern-days-monday")
    page.check("#f-course-meetingPattern-days-wednesday")
    page.select_option("#f-course-meetingPattern-startTime", "9")
    page.select_option("#f-course-meetingPattern-endTime", "9")
    page.select_option("#f-course-meetingPattern-endTime-minute", "50")
    page.fill("#f-course-location", "1-405")
    assert not page.is_visible("#lab-fields")
    page.check("#f-course-separateLab")
    assert page.is_visible("#lab-fields")
    for day in lab_days:
        page.check(f"#f-course-labPattern-days-{day}")
    page.select_option("#f-course-labPattern-startTime", "1")
    page.select_option("#f-course-labPattern-endTime", "2")
    page.select_option("#f-course-labPattern-endTime-minute", "50")
    page.fill("#f-course-labPattern-location", "1-410")
    page.wait_for_timeout(500)


def word_file(paragraphs):
    """A small .docx: paragraphs = [(style, text)]."""
    space = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
    body = "".join(f'<w:p><w:pPr><w:pStyle w:val="{style}"/></w:pPr><w:r><w:t>{text}</w:t></w:r></w:p>' for style, text in paragraphs)
    data = io.BytesIO()
    with zipfile.ZipFile(data, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("word/document.xml", f"<w:document {space}><w:body>{body}</w:body></w:document>")
        archive.writestr("word/styles.xml", f"<w:styles {space}/>")
    return data.getvalue()


def calendar_days(p):
    return p.page.eval_on_selector_all(".calendar-table tbody tr", "rows => rows.map((row) => row.cells[3].textContent)")


@test
def lecture_and_lab_have_their_own_times_and_rooms(browser, base):
    p = Page(browser, base)
    p.start_blank()
    separate_lecture_and_lab(p)
    lines = p.page.eval_on_selector_all("#course-information .meeting-list li", "items => items.map((item) => item.textContent)")
    assert lines == ["Lecture: Mondays and Wednesdays from 9:00 a.m. to 9:50 a.m. in room 1-405.",
                     "Lab: Tuesdays from 1:00 p.m. to 2:50 p.m. in room 1-410."], lines
    summary = p.text("#meeting-summary")
    assert "Lecture meets Mondays and Wednesdays, 9:00 a.m. to 9:50 a.m. Lab meets Tuesdays" in summary, summary
    p.page.fill("#f-course-labPattern-location", "")
    p.page.wait_for_timeout(500)
    p.page.click("#run-check")
    p.page.click("#check-results li:has-text('Missing: Lab room number') button")
    p.page.wait_for_timeout(300)
    assert p.page.evaluate("document.activeElement.id") == "f-course-labPattern-location"
    # Overlapping times on a shared day are flagged; turning the box off keeps the lab information.
    p.page.check("#f-course-labPattern-days-monday")
    p.page.select_option("#f-course-labPattern-startTime", "9")
    p.page.select_option("#f-course-labPattern-startTime-period", "am")
    p.page.wait_for_timeout(300)
    assert "Lecture and lab overlap on Monday" in p.text("#meeting-summary")
    p.page.uncheck("#f-course-separateLab")
    p.page.wait_for_timeout(500)
    assert "course which meets Mondays and Wednesdays from 9:00 a.m. to 9:50 a.m. in room 1-405." in p.text("#course-information")
    p.page.check("#f-course-separateLab")
    assert p.page.is_checked("#f-course-labPattern-days-tuesday")
    p.close()


@test
def calendar_labels_lecture_and_lab_days(browser, base):
    p = Page(browser, base)
    p.start_blank()
    separate_lecture_and_lab(p, ("tuesday", "wednesday"))
    p.open_group("editor-calendar")
    p.page.click("#calendar-generate")
    p.page.wait_for_timeout(500)
    assert calendar_days(p)[:3] == ["Mon Lecture", "Tue Lab", "Wed Lecture and lab"], calendar_days(p)
    assert "Tue 01/12/2027 · Lab" in p.text("#calendar-summary-1")
    csv = p.page.evaluate("""() => {
        const data = SCTCC.createEmptySyllabusData();
        Object.assign(data.course, { separateLab: true, startDate: '2027-01-11', endDate: '2027-01-29' });
        data.course.meetingPattern.days = ['Monday', 'Wednesday', 'Friday'];
        data.course.labPattern.days = ['Tuesday', 'Thursday'];
        const made = SCTCC.calendar.generate(data);
        data.calendar.entries = made.entries;
        return [made.ok, made.entries.length, SCTCC.calendar.toCsv(data).split('\\r\\n').slice(0, 3)];
    }""")
    assert csv[0] and csv[1] == 15, "five class days a week are allowed for lecture plus lab"
    assert ",Day,Class,Topic," in csv[2][0] and ",Mon,Lecture," in csv[2][1] and ",Tue,Lab," in csv[2][2], csv
    p.close()


@test
def snow_day_moves_lab_topics_only_to_labs(browser, base):
    p = Page(browser, base)
    p.start_blank()
    separate_lecture_and_lab(p)
    p.open_group("editor-calendar")
    p.page.click("#calendar-generate")
    p.page.wait_for_timeout(300)
    for index in range(9):
        p.page.evaluate(f"document.querySelector('details.calendar-row[data-index=\"{index}\"]').open = true")
        p.page.fill(f"#f-calendar-entries-{index}-topic", f"T{index}")
    p.page.click("[data-action='calendar-shift'][data-index='1']")
    p.page.wait_for_timeout(500)
    topics = p.page.eval_on_selector_all(".calendar-table tbody tr", "rows => rows.map((row) => row.cells[4].textContent)")
    assert topics == ["T0", "", "T2", "T3", "T1", "T5", "T6", "T4", "T8", "T7"], topics
    p.close()


@test
def calendar_workspace_shows_lecture_and_lab(browser, base):
    p = Page(browser, base)
    p.start_blank()
    separate_lecture_and_lab(p)
    p.open_group("editor-calendar")
    p.page.click("#calendar-generate")
    p.page.wait_for_timeout(300)
    with p.page.expect_popup() as popup:
        p.page.click("#calendar-open-window")
    workspace = popup.value
    workspace.wait_for_selector(".ws-month .ws-entry")
    heads = workspace.eval_on_selector_all(".ws-month .ws-entry-head", "items => items.map((item) => item.textContent)")
    assert heads[:3] == ["Mtg 1 · Lecture", "Mtg 2 · Lab", "Mtg 3 · Lecture"], heads
    workspace.check("#set-lab-day-3")
    workspace.wait_for_timeout(300)
    assert p.page.is_checked("#f-course-labPattern-days-thursday") and p.page.is_checked("#f-course-labPattern-days-tuesday")
    assert not p.page.is_checked("#f-course-meetingPattern-days-thursday")
    workspace.click("#ws-shift")
    workspace.fill("#shift-lab-room", "2-100")
    workspace.press("#shift-lab-room", "Tab")
    workspace.wait_for_timeout(300)
    assert "lecture 9:00 a.m.–9:50 a.m., room 1-405; lab 1:00 p.m.–2:50 p.m., room 2-100" in workspace.inner_text("#shift-meeting-status")
    assert p.page.input_value("#f-course-labPattern-location") == "2-100"
    assert p.page.input_value("#f-course-location") == "1-405"
    # Reuse keeps lab topics on lab days.
    saved = p.page.evaluate("""() => {
        const data = SCTCC.createEmptySyllabusData();
        data.course.separateLab = true;
        data.course.meetingPattern.days = ['Monday'];
        data.course.labPattern.days = ['Friday'];
        data.calendar.entries = [
            { week: 1, meeting: 1, date: '2026-08-24', topic: 'Lecture one' }, { week: 1, meeting: 2, date: '2026-08-28', topic: 'Lab one' },
            { week: 2, meeting: 3, date: '2026-08-31', topic: 'Lecture two' }, { week: 2, meeting: 4, date: '2026-09-04', topic: 'Lab two' }];
        return JSON.stringify(data);
    }""")
    workspace.click("#shift-buttons button:has-text('Cancel')")
    workspace.click("#ws-reuse")
    workspace.set_input_files("#reuse-file", {"name": "old.json", "mimeType": "application/json", "buffer": saved.encode()})
    workspace.click("#reuse-body button:has-text('Place 4 topics')")
    workspace.wait_for_timeout(400)
    topics = p.page.eval_on_selector_all(".calendar-table tbody tr", "rows => rows.map((row) => row.cells[4].textContent)")
    assert topics[:5] == ["Lecture one", "Lab one", "Lecture two", "", "Lab two"], topics
    workspace.close()
    p.close()


@test
def lecture_and_lab_survive_saving_and_importing(browser, base):
    p = Page(browser, base)
    p.start_blank()
    separate_lecture_and_lab(p)
    kept = p.page.evaluate("""() => {
        const data = SCTCC.createEmptySyllabusData();
        data.course.separateLab = true;
        Object.assign(data.course.labPattern, { days: ['Tuesday'], startTime: '13:00', endTime: '14:50', location: '1-410' });
        const read = SCTCC.validateSyllabusData(JSON.parse(JSON.stringify(SCTCC.createExportEnvelope(data, ''))));
        const old = JSON.parse(JSON.stringify(data));
        old.schemaVersion = '1.1';
        delete old.course.separateLab;
        delete old.course.labPattern;
        const older = SCTCC.validateSyllabusData(old);
        return [read.data.course.separateLab, read.data.course.labPattern, older.ok, older.data.course.separateLab, older.data.course.labPattern.days];
    }""")
    assert kept == [True, {"days": ["Tuesday"], "startTime": "13:00", "endTime": "14:50", "location": "1-410"}, True, False, []], kept
    lines = p.page.eval_on_selector_all("#course-information .meeting-list li", "items => items.map((item) => item.textContent)")
    q = Page(browser, base)
    q.page.set_input_files("#import-word-file", {
        "name": "syllabus.docx",
        "mimeType": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "buffer": word_file([("Heading1", "Course Information"), ("Heading2", "General Information"),
                             ("Normal", "This is a residential course with separate lecture and lab meetings:"),
                             *[("Normal", line) for line in lines]])})
    q.page.wait_for_selector("#import-dialog[open]", timeout=30000)
    assert "Lecture and lab meetings" in q.text("#import-dialog"), q.text("#import-dialog")
    q.page.click("[data-review='apply']")
    q.page.wait_for_timeout(500)
    assert q.page.is_checked("#f-course-separateLab")
    assert q.page.is_checked("#f-course-labPattern-days-tuesday") and q.page.is_checked("#f-course-meetingPattern-days-monday")
    assert q.page.input_value("#f-course-labPattern-location") == "1-410" and q.page.input_value("#f-course-location") == "1-405"
    q.close()
    p.close()


# ---------- runner ----------

def main(filters):
    chosen = [t for t in TESTS if not filters or any(word in t.__name__ for word in filters)]
    server, base = serve()
    failures = []
    with sync_playwright() as playwright:
        options = {"args": ["--no-sandbox"]}
        if os.environ.get("CHROME_PATH"):
            options["executable_path"] = os.environ["CHROME_PATH"]
        browser = playwright.chromium.launch(**options)
        for function in chosen:
            try:
                function(browser, base)
                print(f"ok    {function.__name__}")
            except Exception:
                failures.append(function.__name__)
                print(f"FAIL  {function.__name__}\n{traceback.format_exc()}")
        browser.close()
    server.shutdown()
    print(f"browser tests: {len(chosen) - len(failures)} passed, {len(failures)} failed")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
