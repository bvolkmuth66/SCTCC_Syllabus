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
import os
import socketserver
import sys
import threading
import traceback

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


def serve():
    handler = functools.partial(QuietHandler, directory=ROOT)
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
    assert download.suggested_filename == "academic-calendar.json"
    import json
    data = json.loads(open(download.path(), encoding="utf-8").read())
    fall = next(term for term in data["terms"] if term["term"] == "Fall" and term["year"] == "2026")
    assert fall["lastDayToDrop"] == "2026-09-04" and fall["lastDayToWithdraw"] == "2026-11-06"
    assert fall["verified"] is True
    assert {"date": "2026-10-02", "label": "Faculty Development Day - No Classes"} in fall["noClassDates"]
    assert [d["date"] for d in fall["noClassDates"]] == sorted(d["date"] for d in fall["noClassDates"]), "no-class dates are sorted"
    assert data["lastEditedBy"].startswith("Pat Example, Academic Affairs")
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
