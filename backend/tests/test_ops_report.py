"""The Operations report: what goes into the PDF and the Excel file."""
import io
from datetime import datetime, timedelta

from openpyxl import load_workbook

from app.models import Job, utcnow


def test_operations_report_contents(client, world, auth, db):
    zid = world["companies"]["zirka"].id
    mgr = auth("z_manager")
    dev = world["users"]["z_dev"]
    soon = client.post(f"/api/companies/{zid}/jobs", headers=mgr, json={
        "title": "Due tomorrow", "priority": "urgent", "assignee_ids": [dev.id],
        "deadline": (datetime.utcnow() + timedelta(hours=20)).isoformat()}).json()
    late = client.post(f"/api/companies/{zid}/jobs", headers=mgr, json={"title": "Running late", "assignee_ids": [dev.id]}).json()
    client.post(f"/api/companies/{zid}/jobs", headers=mgr, json={"title": "No deadline"})
    j = db.get(Job, late["id"])
    j.deadline = utcnow() - timedelta(days=2)
    db.commit()

    pdf = client.get(f"/api/companies/{zid}/reports/overview.pdf", headers=mgr)
    assert pdf.status_code == 200 and pdf.content.startswith(b"%PDF")
    assert "operations" in pdf.headers["content-disposition"]

    r = client.get(f"/api/companies/{zid}/reports/overview.xlsx", headers=mgr)
    wb = load_workbook(io.BytesIO(r.content))
    assert wb.sheetnames == ["Summary", "Needs attention", "Departments", "Jobs"]
    assert len(wb["Summary"]._charts) == 2
    # the filter line uses readable labels, not ids
    assert "Period: All time" in wb["Summary"]["A2"].value and "Person: Everyone" in wb["Summary"]["A2"].value
    # both the late job and the one due tomorrow need attention; the one without a deadline doesn't
    attention = {wb["Needs attention"].cell(row=r, column=2).value for r in range(5, wb["Needs attention"].max_row + 1)}
    assert {"Due tomorrow", "Running late"} <= attention and "No deadline" not in attention
    jobs = wb["Jobs"]
    titles = [jobs.cell(row=r, column=2).value for r in range(5, jobs.max_row + 1)]
    assert set(titles) == {"Due tomorrow", "Running late", "No deadline"}
    assert isinstance(jobs["J5"].value, datetime) or jobs["J5"].value is None  # real dates, not text
    assert jobs.auto_filter.ref.startswith("A4:")

    # filtering by person narrows the job list and names them in the header
    r = client.get(f"/api/companies/{zid}/reports/overview.xlsx", headers=mgr, params={"employee_id": dev.id})
    wb = load_workbook(io.BytesIO(r.content))
    assert dev.full_name in wb["Summary"]["A2"].value
    titles = {wb["Jobs"].cell(row=r, column=2).value for r in range(5, wb["Jobs"].max_row + 1)}
    assert titles == {"Due tomorrow", "Running late"}
    assert soon["reference"]
