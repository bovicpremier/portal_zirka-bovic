"""Downloadable PDF and Excel reports."""
import io
from datetime import date, datetime

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse
from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4, landscape
from reportlab.lib.styles import getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle
from sqlalchemy import select
from sqlalchemy.orm import selectinload

from ..deps import CompanyContext, require_perm
from ..models import Job, JobAssignment, JobStatus
from ..services import audit
from .company import company_overview
from .performance import period_bounds, team

router = APIRouter(prefix="/api/companies/{company_id}/reports", tags=["reports"])


def _fmt(v):
    if v is None:
        return "—"
    if isinstance(v, datetime):
        return v.strftime("%Y-%m-%d %H:%M")
    if isinstance(v, date):
        return v.isoformat()
    return v


def _xlsx(title: str, sheets: list[tuple[str, list[str], list[list]]], brand: str) -> bytes:
    wb = Workbook()
    wb.remove(wb.active)
    fill = PatternFill("solid", fgColor=brand.lstrip("#"))
    for name, headers, rows in sheets:
        ws = wb.create_sheet(name[:31])
        ws.append(headers)
        for c in ws[1]:
            c.font = Font(bold=True, color="FFFFFF")
            c.fill = fill
            c.alignment = Alignment(vertical="center")
        for r in rows:
            ws.append([_fmt(v) if not isinstance(v, (int, float)) else v for v in r])
        for i, h in enumerate(headers, 1):
            width = max([len(str(h))] + [len(str(_fmt(r[i - 1]))) for r in rows[:500]]) + 2
            ws.column_dimensions[get_column_letter(i)].width = min(width, 60)
        ws.freeze_panes = "A2"
    buf = io.BytesIO()
    wb.properties.title = title
    wb.save(buf)
    return buf.getvalue()


def _pdf(title: str, subtitle: str, sections: list[tuple[str, list[str], list[list]]], brand: str) -> bytes:
    buf = io.BytesIO()
    doc = SimpleDocTemplate(buf, pagesize=landscape(A4), leftMargin=14 * mm, rightMargin=14 * mm, topMargin=14 * mm, bottomMargin=14 * mm, title=title)
    styles = getSampleStyleSheet()
    story = [Paragraph(f"<font color='{brand}'><b>{title}</b></font>", styles["Title"]), Paragraph(subtitle, styles["Normal"]), Spacer(1, 6 * mm)]
    for heading, headers, rows in sections:
        story.append(Paragraph(heading, styles["Heading3"]))
        data = [headers] + [[str(_fmt(v)) for v in r] for r in rows] if rows else [headers, ["No data"] + [""] * (len(headers) - 1)]
        t = Table(data, repeatRows=1)
        t.setStyle(TableStyle([
            ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor(brand)),
            ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
            ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
            ("FONTSIZE", (0, 0), (-1, -1), 8),
            ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#F4F5F7")]),
            ("GRID", (0, 0), (-1, -1), 0.25, colors.HexColor("#D9DCE1")),
            ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ]))
        story += [t, Spacer(1, 6 * mm)]
    doc.build(story)
    return buf.getvalue()


def _respond(content: bytes, filename: str, fmt: str) -> StreamingResponse:
    media = "application/pdf" if fmt == "pdf" else "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    return StreamingResponse(io.BytesIO(content), media_type=media, headers={"Content-Disposition": f'attachment; filename="{filename}"'})


@router.get("/overview.{fmt}")
def overview_report(
    fmt: str, department_id: int | None = None, employee_id: int | None = None, project_id: int | None = None,
    date_from: date | None = None, date_to: date | None = None, status: JobStatus | None = None,
    ctx: CompanyContext = Depends(require_perm("reports.export")),
):
    if fmt not in ("pdf", "xlsx"):
        raise HTTPException(404, "Unsupported format")
    o = company_overview(ctx.db, ctx.company_id, department_id=department_id, employee_id=employee_id, project_id=project_id,
                         date_from=date_from, date_to=date_to, status=status)
    stmt = select(Job).where(Job.company_id == ctx.company_id).options(selectinload(Job.assignments).selectinload(JobAssignment.user), selectinload(Job.project), selectinload(Job.department))
    if department_id:
        stmt = stmt.where(Job.department_id == department_id)
    if project_id:
        stmt = stmt.where(Job.project_id == project_id)
    if status:
        stmt = stmt.where(Job.status == status)
    if employee_id:
        stmt = stmt.where(Job.id.in_(select(JobAssignment.job_id).where(JobAssignment.user_id == employee_id)))
    if date_from:
        stmt = stmt.where(Job.created_at >= datetime.combine(date_from, datetime.min.time()))
    if date_to:
        stmt = stmt.where(Job.created_at <= datetime.combine(date_to, datetime.max.time()))
    jobs = ctx.db.scalars(stmt.order_by(Job.created_at.desc()).limit(5000)).all()

    summary = [["Total employees", o["employees"]], ["Active employees", o["active_employees"]], ["Projects", o["projects"]],
               ["Active jobs", o["active_jobs"]], ["Completed jobs", o["completed_jobs"]], ["Pending approvals", o["pending_approvals"]],
               ["Overdue", o["overdue"]]]
    dept = [[d["name"], d["total"], d["active"], d["completed"], d["overdue"], d["completion_rate"]] for d in o["departments"]]
    job_rows = [[j.reference, j.title, j.status.value, j.priority.value, j.job_type.value, j.project.name if j.project else None,
                 j.department.name if j.department else None, ", ".join(a.user.full_name for a in j.assignments), j.deadline, j.created_at, j.approved_at] for j in jobs]
    job_headers = ["Ref", "Title", "Status", "Priority", "Type", "Project", "Department", "Assignees", "Deadline", "Created", "Approved"]
    sections = [("Summary", ["Metric", "Value"], summary),
                ("Department performance", ["Department", "Total", "Active", "Completed", "Overdue", "Completion %"], dept),
                ("Jobs", job_headers, job_rows)]
    audit.record_ctx(ctx, "report.exported", "report", None, f"overview.{fmt}")
    ctx.db.commit()
    stamp = datetime.now().strftime("%Y%m%d")
    name = f"{ctx.company.slug}-overview-{stamp}.{fmt}"
    if fmt == "xlsx":
        return _respond(_xlsx("Overview", sections, ctx.company.primary_color), name, fmt)
    sub = f"Generated {datetime.now():%d %b %Y %H:%M} · Filters: " + (", ".join(f"{k}={v}" for k, v in {
        "department": department_id, "employee": employee_id, "project": project_id, "from": date_from, "to": date_to, "status": status.value if status else None}.items() if v) or "none")
    return _respond(_pdf(f"{ctx.company.name} — Operations report", sub, [s if s[0] != "Jobs" else (s[0], s[1][:9], [r[:9] for r in s[2][:300]]) for s in sections], ctx.company.primary_color), name, fmt)


@router.get("/performance.{fmt}")
def performance_report(fmt: str, period: str | None = "month", start: date | None = None, end: date | None = None, department_id: int | None = None,
                       ctx: CompanyContext = Depends(require_perm("reports.export"))):
    if fmt not in ("pdf", "xlsx"):
        raise HTTPException(404, "Unsupported format")
    data = team(period=period, start=start, end=end, department_id=department_id, ctx=ctx)
    s, e = period_bounds(period, start, end)
    headers = ["Employee", "Role", "Department", "Score", "Assigned", "Completed", "Pending", "Overdue", "Avg hrs", "On-time %", "First-pass %", "Revisions/job", "Rating"]
    rows = [[r["user"]["full_name"], r["role_label"], r["department"], r["score"], r["total_assigned"], r["completed"], r["pending"], r["overdue"],
             r["avg_completion_hours"], r["on_time_rate"], r["first_pass_approval_rate"], r["revision_frequency"], r["avg_rating"]] for r in data["items"]]
    weights = [[k.replace("_", " ").title(), v] for k, v in data["weights"].items()]
    sections = [("Employee performance", headers, rows), ("Score weights", ["Metric", "Weight"], weights)]
    audit.record_ctx(ctx, "report.exported", "report", None, f"performance.{fmt}")
    ctx.db.commit()
    name = f"{ctx.company.slug}-performance-{s or 'all'}-{e or 'time'}.{fmt}"
    if fmt == "xlsx":
        return _respond(_xlsx("Performance", sections, ctx.company.primary_color), name, fmt)
    return _respond(_pdf(f"{ctx.company.name} — Performance report", f"Period: {s or 'all time'} to {e or 'today'}", sections, ctx.company.primary_color), name, fmt)
