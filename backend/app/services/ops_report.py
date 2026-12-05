"""The Operations report, as a branded PDF and a working Excel file.

Both are built from the same `OpsData`, gathered once by the reports router:
headline figures, jobs by status, a 12-week trend, departments, the jobs that
need attention (overdue or due within two days) and the full job list.
"""
from __future__ import annotations

import io
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path

from openpyxl import Workbook
from openpyxl.chart import BarChart, LineChart, Reference
from openpyxl.formatting.rule import DataBarRule
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
from reportlab.graphics.shapes import Drawing, Line, PolyLine, Rect, String
from reportlab.lib import colors
from reportlab.lib.enums import TA_LEFT, TA_RIGHT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen import canvas as rl_canvas
from reportlab.platypus import (
    BaseDocTemplate, CondPageBreak, Frame, KeepTogether, PageTemplate, Paragraph, Spacer, Table, TableStyle,
)

from ..models import Job, JobStatus

S = JobStatus
STATUS_LABEL = {
    "new": "New", "assigned": "Assigned", "acknowledged": "Acknowledged", "in_progress": "In progress",
    "under_review": "Under review", "revision_required": "Revision required", "overdue": "Overdue",
    "approved": "Approved", "completed": "Completed", "cancelled": "Cancelled",
}
STATUS_ORDER = ["new", "assigned", "acknowledged", "in_progress", "under_review", "revision_required", "overdue", "approved", "completed", "cancelled"]
RED, AMBER, GREEN, GREY = "#B42318", "#9A6100", "#0F7B3E", "#6B7280"
STATUS_TONE = {"overdue": RED, "revision_required": AMBER, "under_review": AMBER, "approved": GREEN, "completed": GREEN, "cancelled": GREY}
TONE_BG = {RED: "#FBE7E5", AMBER: "#FBF0DC", GREEN: "#E5F3EA", GREY: "#EEEFF1"}
PRIORITY_LABEL = {"low": "Low", "medium": "Medium", "high": "High", "urgent": "Urgent"}
INK, INK_2, INK_3, LINE, SOFT = "#14161A", "#4B5060", "#80848F", "#E3E4E8", "#F6F6F4"
CLOSED = {"approved", "completed", "cancelled"}
JOB_LIMIT_PDF = 300


@dataclass
class OpsData:
    company_name: str
    company_slug: str
    brand: str
    accent: str
    logo_path: Path | None
    overview: dict
    jobs: list[Job]
    filters: list[tuple[str, str]]
    generated: datetime = field(default_factory=datetime.now)

    # -- derived figures shared by PDF and Excel
    @property
    def total(self) -> int:
        return sum(self.overview["by_status"].values())

    @property
    def completion_rate(self) -> float | None:
        done, late = self.overview["completed_jobs"], self.overview["overdue"]
        return round(done / (done + late) * 100, 1) if done + late else None

    def attention(self, now: datetime | None = None) -> list[tuple[Job, str, int]]:
        """Open jobs that are overdue or due within 48 hours: (job, 'late'|'soon', days)."""
        now = now or datetime.now(timezone.utc).replace(tzinfo=None)  # deadlines are stored as naive UTC
        out = []
        for j in self.jobs:
            if j.status.value in CLOSED or not j.deadline:
                continue
            delta = j.deadline - now
            if j.status == S.overdue or delta.total_seconds() < 0:
                out.append((j, "late", max(1, -delta.days)))
            elif delta <= timedelta(hours=48):
                out.append((j, "soon", max(0, delta.days)))
        out.sort(key=lambda t: (t[1] != "late", t[0].deadline))
        return out


def resolve_logo(logo_url: str | None, dist: Path) -> Path | None:
    """Company logos are served from the built frontend (e.g. /logos/zirka-mark.png)."""
    if not logo_url or not logo_url.startswith("/") or ".." in logo_url:
        return None
    for root in (dist, dist.parent / "public"):
        p = (root / logo_url.lstrip("/")).resolve()
        if p.suffix.lower() in (".png", ".jpg", ".jpeg") and p.is_file() and root.resolve() in p.parents:
            return p
    return None


def _fmt_dt(v: datetime | None, with_time: bool = True) -> str:
    if not v:
        return "—"
    return v.strftime("%d %b %Y, %H:%M" if with_time else "%d %b %Y")


def _mix(hex_a: str, hex_b: str, t: float) -> colors.Color:
    a, b = colors.HexColor(hex_a), colors.HexColor(hex_b)
    return colors.Color(a.red + (b.red - a.red) * t, a.green + (b.green - a.green) * t, a.blue + (b.blue - a.blue) * t)


def _hex(c: colors.Color) -> str:
    return "#%02X%02X%02X" % (round(c.red * 255), round(c.green * 255), round(c.blue * 255))


# =================================================================== PDF
class _NumberedCanvas(rl_canvas.Canvas):
    """Draws the header and footer once the page count is known ("Page 2 of 5")."""

    def __init__(self, *args, data: OpsData, **kwargs):
        super().__init__(*args, **kwargs)
        self._saved = []
        self._data = data

    def showPage(self):
        self._saved.append(dict(self.__dict__))
        self._startPage()

    def save(self):
        n = len(self._saved)
        for state in self._saved:
            self.__dict__.update(state)
            self._decorate(n)
            super().showPage()
        super().save()

    def _decorate(self, pages: int):
        d, (w, h) = self._data, A4
        brand, accent = colors.HexColor(d.brand), colors.HexColor(d.accent)
        first = self._pageNumber == 1
        band = 34 * mm if first else 13 * mm
        self.saveState()
        self.setFillColor(brand)
        self.rect(0, h - band, w, band, stroke=0, fill=1)
        # a soft lighter wedge for depth, and the accent rule under the band
        self.setFillColor(_mix(d.brand, "#FFFFFF", 0.08))
        p = self.beginPath(); p.moveTo(w * 0.55, h); p.lineTo(w, h); p.lineTo(w, h - band); p.lineTo(w * 0.68, h - band); p.close()
        self.drawPath(p, stroke=0, fill=1)
        self.setFillColor(accent)
        self.rect(0, h - band - 1.2 * mm, w, 1.2 * mm, stroke=0, fill=1)
        x = 16 * mm
        if first:
            if d.logo_path:
                self.setFillColor(colors.white)
                self.roundRect(x, h - 27 * mm, 20 * mm, 20 * mm, 3 * mm, stroke=0, fill=1)
                try:
                    self.drawImage(ImageReader(str(d.logo_path)), x + 2 * mm, h - 25 * mm, 16 * mm, 16 * mm, preserveAspectRatio=True, mask="auto")
                except Exception:  # a broken logo file shouldn't stop the report
                    pass
                x += 25 * mm
            self.setFillColor(colors.white)
            self.setFont("Helvetica-Bold", 19)
            self.drawString(x, h - 15.5 * mm, "Operations report")
            self.setFillColor(_mix(d.brand, "#FFFFFF", 0.78))
            self.setFont("Helvetica", 10.5)
            self.drawString(x, h - 22 * mm, d.company_name)
            self.setFont("Helvetica", 8.5)
            self.drawRightString(w - 16 * mm, h - 15.5 * mm, f"Generated {d.generated:%d %b %Y, %H:%M}")
            self.drawRightString(w - 16 * mm, h - 21 * mm, "Confidential · for internal use")
        else:
            self.setFillColor(colors.white)
            self.setFont("Helvetica-Bold", 10)
            self.drawString(x, h - 8.3 * mm, "Operations report")
            self.setFillColor(_mix(d.brand, "#FFFFFF", 0.7))
            self.setFont("Helvetica", 9)
            self.drawRightString(w - 16 * mm, h - 8.3 * mm, d.company_name)
        # footer
        self.setStrokeColor(colors.HexColor(LINE))
        self.setLineWidth(0.6)
        self.line(16 * mm, 13 * mm, w - 16 * mm, 13 * mm)
        self.setFillColor(colors.HexColor(INK_3))
        self.setFont("Helvetica", 8)
        self.drawString(16 * mm, 8.5 * mm, f"{d.company_name} · Operations report · {d.generated:%d %b %Y}")
        self.drawRightString(w - 16 * mm, 8.5 * mm, f"Page {self._pageNumber} of {pages}")
        self.restoreState()


def _styles(d: OpsData) -> dict[str, ParagraphStyle]:
    base = ParagraphStyle("base", fontName="Helvetica", fontSize=9, leading=12, textColor=colors.HexColor(INK))
    return {
        "base": base,
        "h2": ParagraphStyle("h2", parent=base, fontName="Helvetica-Bold", fontSize=12.5, leading=16, spaceBefore=4, spaceAfter=2, textColor=colors.HexColor(d.brand)),
        "sub": ParagraphStyle("sub", parent=base, fontSize=8.5, textColor=colors.HexColor(INK_3), spaceAfter=6),
        "cell": ParagraphStyle("cell", parent=base, fontSize=8.2, leading=10.5),
        "cellb": ParagraphStyle("cellb", parent=base, fontName="Helvetica-Bold", fontSize=8.2, leading=10.5),
        "cellr": ParagraphStyle("cellr", parent=base, fontSize=8.2, leading=10.5, alignment=TA_RIGHT),
        "small": ParagraphStyle("small", parent=base, fontSize=7.6, leading=9.5, textColor=colors.HexColor(INK_3)),
        "kv": ParagraphStyle("kv", parent=base, fontName="Helvetica-Bold", fontSize=22, leading=24),
        "kl": ParagraphStyle("kl", parent=base, fontSize=8, leading=10, textColor=colors.HexColor(INK_2)),
        "empty": ParagraphStyle("empty", parent=base, fontSize=9, textColor=colors.HexColor(INK_3), alignment=TA_LEFT),
    }


def _section(title: str, sub: str | None, st) -> list:
    out = [Spacer(1, 5 * mm), CondPageBreak(40 * mm), Paragraph(title, st["h2"])]
    if sub:
        out.append(Paragraph(sub, st["sub"]))
    return out


def _filters_box(d: OpsData, st) -> Table:
    parts = [f"<font color='{INK_3}'>{k}</font>&nbsp; <b>{v}</b>" for k, v in d.filters]
    t = Table([[Paragraph("&nbsp;&nbsp;&nbsp;·&nbsp;&nbsp;&nbsp;".join(parts), st["cell"])]], colWidths=[178 * mm])
    t.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), colors.HexColor(SOFT)), ("BOX", (0, 0), (-1, -1), 0.5, colors.HexColor(LINE)),
        ("LEFTPADDING", (0, 0), (-1, -1), 9), ("TOPPADDING", (0, 0), (-1, -1), 6), ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
    ]))
    return t


def _kpis(d: OpsData, st) -> Table:
    o = d.overview
    rate = d.completion_rate
    cards = [
        ("Jobs in report", d.total, f"{o['active_employees']} active people", d.brand),
        ("Active", o["active_jobs"], "Open or in progress", d.brand),
        ("Completed", o["completed_jobs"], "Approved or completed", GREEN),
        ("Awaiting review", o["pending_approvals"], "Submissions to decide", AMBER),
        ("Overdue", o["overdue"], "Past the deadline", RED if o["overdue"] else GREY),
        ("On-time rate", f"{rate:.0f}%" if rate is not None else "—", "Completed vs. overdue", GREEN if (rate or 0) >= 80 else AMBER if rate is not None else GREY),
    ]
    cells = []
    for label, value, hint, tone in cards:
        v = ParagraphStyle("v", parent=st["kv"], textColor=colors.HexColor(tone if tone in (RED, AMBER) and value not in (0, "—") else INK))
        cells.append([Paragraph(label, st["kl"]), Paragraph(str(value), v), Paragraph(hint, st["small"])])
    w = 178 * mm / 3
    rows = [[cells[i], cells[i + 1], cells[i + 2]] for i in (0, 3)]
    t = Table(rows, colWidths=[w] * 3, rowHeights=[21 * mm] * 2)
    style = [
        ("VALIGN", (0, 0), (-1, -1), "TOP"), ("LEFTPADDING", (0, 0), (-1, -1), 10), ("TOPPADDING", (0, 0), (-1, -1), 8),
        ("BOX", (0, 0), (-1, -1), 0.6, colors.HexColor(LINE)), ("INNERGRID", (0, 0), (-1, -1), 0.6, colors.HexColor(LINE)),
    ]
    for i, (_, _, _, tone) in enumerate(cards):
        r, c = divmod(i, 3)
        style.append(("LINEABOVE", (c, r), (c, r), 2.2, colors.HexColor(tone)))
    t.setStyle(TableStyle(style))
    return t


def _status_chart(d: OpsData, width: float, height: float) -> Drawing:
    by = d.overview["by_status"]
    rows = [(STATUS_LABEL[s], by.get(s, 0), STATUS_TONE.get(s, d.brand)) for s in STATUS_ORDER if by.get(s, 0) or s not in ("cancelled", "acknowledged")]
    dr = Drawing(width, height)
    top = height - 4
    step = (height - 8) / max(1, len(rows))
    mx = max([n for _, n, _ in rows] + [1])
    label_w, num_w = 32 * mm, 9 * mm
    bar_w = width - label_w - num_w - 4
    for i, (label, n, tone) in enumerate(rows):
        y = top - (i + 1) * step + step * 0.3
        dr.add(String(0, y + 1.5, label, fontName="Helvetica", fontSize=7.8, fillColor=colors.HexColor(INK_2)))
        dr.add(Rect(label_w, y, bar_w, step * 0.42, fillColor=colors.HexColor("#EFEFEC"), strokeColor=None, rx=2, ry=2))
        if n:
            dr.add(Rect(label_w, y, max(3, bar_w * n / mx), step * 0.42, fillColor=colors.HexColor(tone), strokeColor=None, rx=2, ry=2))
        dr.add(String(width, y + 1.5, str(n), fontName="Helvetica-Bold", fontSize=8, fillColor=colors.HexColor(INK), textAnchor="end"))
    return dr


def _trend_chart(d: OpsData, width: float, height: float) -> Drawing:
    trend = d.overview["trend"]
    dr = Drawing(width, height)
    left, bottom, right, top = 16, 22, width - 4, height - 18
    mx = max([max(t["created"], t["approved"]) for t in trend] + [1])
    steps = 4 if mx >= 4 else mx
    for k in range(steps + 1):
        y = bottom + (top - bottom) * k / steps
        dr.add(Line(left, y, right, y, strokeColor=colors.HexColor("#ECECEA"), strokeWidth=0.5))
        dr.add(String(left - 4, y - 2.5, f"{round(mx * k / steps)}", fontName="Helvetica", fontSize=6.8, fillColor=colors.HexColor(INK_3), textAnchor="end"))
    n = len(trend)
    xs = [left + (right - left) * i / max(1, n - 1) for i in range(n)]
    for i in range(0, n, 3):
        wk = datetime.fromisoformat(trend[i]["week"])
        dr.add(String(xs[i], bottom - 11, wk.strftime("%d %b"), fontName="Helvetica", fontSize=6.8, fillColor=colors.HexColor(INK_3), textAnchor="middle"))
    for key, color, wdt in (("created", _hex(_mix(d.brand, "#FFFFFF", 0.25)), 1.6), ("approved", d.accent, 1.9)):
        pts = []
        for i, t in enumerate(trend):
            pts += [xs[i], bottom + (top - bottom) * t[key] / mx]
        dr.add(PolyLine(pts, strokeColor=colors.HexColor(color), strokeWidth=wdt, strokeLineJoin=1, strokeLineCap=1))
    # legend
    for i, (label, color) in enumerate((("Jobs created", _hex(_mix(d.brand, "#FFFFFF", 0.25))), ("Jobs approved", d.accent))):
        x = left + i * 70
        dr.add(Rect(x, height - 8, 8, 3, fillColor=colors.HexColor(color), strokeColor=None))
        dr.add(String(x + 11, height - 9, label, fontName="Helvetica", fontSize=7.4, fillColor=colors.HexColor(INK_2)))
    return dr


def _charts_row(d: OpsData, st) -> Table:
    w = 178 * mm / 2 - 3 * mm
    head = lambda t, s: [Paragraph(f"<b>{t}</b>", st["cell"]), Paragraph(s, st["small"])]  # noqa: E731
    left = [*head("Jobs by status", "How the work in this report is spread"), Spacer(1, 3 * mm), _status_chart(d, w - 16, 56 * mm)]
    right = [*head("12-week throughput", "Jobs created and approved each week"), Spacer(1, 3 * mm), _trend_chart(d, w - 16, 56 * mm)]
    t = Table([[left, "", right]], colWidths=[w, 6 * mm, w])
    t.setStyle(TableStyle([
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("BOX", (0, 0), (0, 0), 0.6, colors.HexColor(LINE)), ("BOX", (2, 0), (2, 0), 0.6, colors.HexColor(LINE)),
        ("LEFTPADDING", (0, 0), (-1, -1), 8), ("RIGHTPADDING", (0, 0), (-1, -1), 8), ("TOPPADDING", (0, 0), (-1, -1), 8), ("BOTTOMPADDING", (0, 0), (-1, -1), 8),
        ("LEFTPADDING", (1, 0), (1, 0), 0), ("RIGHTPADDING", (1, 0), (1, 0), 0),
    ]))
    return t


def _table(header: list[str], rows: list[list], widths: list[float], st, *, extra: list | None = None, align_right: tuple = ()) -> Table:
    data = [[Paragraph(f"<b>{h}</b>", st["cellr"] if i in align_right else st["cell"]) for i, h in enumerate(header)]] + rows
    t = Table(data, colWidths=widths, repeatRows=1)
    style = [
        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor(SOFT)),
        ("LINEBELOW", (0, 0), (-1, 0), 0.8, colors.HexColor("#CFD0D4")),
        ("LINEBELOW", (0, 1), (-1, -1), 0.4, colors.HexColor(LINE)),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("TOPPADDING", (0, 0), (-1, -1), 4.5), ("BOTTOMPADDING", (0, 0), (-1, -1), 4.5),
        ("LEFTPADDING", (0, 0), (-1, -1), 5), ("RIGHTPADDING", (0, 0), (-1, -1), 5),
    ]
    t.setStyle(TableStyle(style + (extra or [])))
    return t


def _pill(text: str, tone: str, st) -> Paragraph:
    return Paragraph(f"<font color='{tone}'><b>{text}</b></font>", st["cell"])


def _meter(pct: float | None, brand: str) -> Drawing:
    dr = Drawing(34 * mm, 8)
    dr.add(Rect(0, 2, 22 * mm, 4, fillColor=colors.HexColor("#ECECE9"), strokeColor=None, rx=2, ry=2))
    if pct is not None:
        tone = GREEN if pct >= 80 else AMBER if pct >= 50 else RED
        dr.add(Rect(0, 2, max(2, 22 * mm * pct / 100), 4, fillColor=colors.HexColor(tone), strokeColor=None, rx=2, ry=2))
        dr.add(String(34 * mm, 1.8, f"{pct:.0f}%", fontName="Helvetica-Bold", fontSize=8, textAnchor="end", fillColor=colors.HexColor(INK)))
    else:
        dr.add(String(34 * mm, 1.8, "—", fontName="Helvetica", fontSize=8, textAnchor="end", fillColor=colors.HexColor(INK_3)))
    return dr


def _assignees(j: Job) -> str:
    names = [a.user.full_name for a in j.assignments if a.user]
    return ", ".join(names) if names else "Unassigned"


def _who(j: Job, st) -> Paragraph:
    names = [a.user.full_name for a in j.assignments if a.user]
    return Paragraph(", ".join(names) if names else f"<font color='{INK_3}'>Unassigned</font>", st["cell"])


PRIORITY_TONE = {"urgent": RED, "high": AMBER}


def _prio(j: Job, st) -> Paragraph:
    v = j.priority.value
    label = PRIORITY_LABEL.get(v, v)
    return Paragraph(f"<font color='{PRIORITY_TONE[v]}'><b>{label}</b></font>" if v in PRIORITY_TONE else label, st["cell"])


def build_pdf(d: OpsData) -> bytes:
    st = _styles(d)
    buf = io.BytesIO()
    doc = BaseDocTemplate(buf, pagesize=A4, title=f"{d.company_name} — Operations report", author=d.company_name,
                          leftMargin=16 * mm, rightMargin=16 * mm, topMargin=18 * mm, bottomMargin=18 * mm)
    w, h = A4
    first = Frame(16 * mm, 18 * mm, w - 32 * mm, h - 18 * mm - 44 * mm, id="first", leftPadding=0, rightPadding=0, topPadding=0, bottomPadding=0)
    later = Frame(16 * mm, 18 * mm, w - 32 * mm, h - 18 * mm - 22 * mm, id="later", leftPadding=0, rightPadding=0, topPadding=0, bottomPadding=0)
    doc.addPageTemplates([PageTemplate(id="First", frames=[first], autoNextPageTemplate="Later"), PageTemplate(id="Later", frames=[later])])

    story: list = [_filters_box(d, st), Spacer(1, 6 * mm), *_section("At a glance", None, st), Spacer(1, 1 * mm), _kpis(d, st), Spacer(1, 6 * mm), _charts_row(d, st)]

    # needs attention
    att = d.attention()
    story += _section("Needs attention", "Open jobs that are overdue or due within the next two days.", st)
    if att:
        rows, extra = [], []
        for i, (j, kind, days) in enumerate(att[:25], start=1):
            tone = RED if kind == "late" else AMBER
            when = (f"{days} day{'s' if days != 1 else ''} late" if kind == "late" else "Due today" if days == 0 else f"Due in {days} day{'s' if days != 1 else ''}")
            rows.append([Paragraph(j.reference, st["small"]), Paragraph(f"<b>{j.title}</b>", st["cell"]), _who(j, st),
                         Paragraph(_fmt_dt(j.deadline), st["cell"]), _pill(when, tone, st)])
            extra.append(("LINEBEFORE", (0, i), (0, i), 2.2, colors.HexColor(tone)))
        story.append(_table(["Ref", "Job", "Assigned to", "Deadline", "Status"], rows, [20 * mm, 64 * mm, 40 * mm, 30 * mm, 24 * mm], st, extra=extra))
        if len(att) > 25:
            story.append(Paragraph(f"+ {len(att) - 25} more in the job list below.", st["small"]))
    else:
        story.append(KeepTogether([_empty("Nothing overdue or due in the next two days.", st, GREEN)]))

    # departments
    story += _section("Departments", "Completion rate counts finished jobs against those that ran late.", st)
    depts = d.overview["departments"]
    if depts:
        rows = [[Paragraph(f"<b>{x['name']}</b>", st["cell"]), Paragraph(str(x["total"]), st["cellr"]), Paragraph(str(x["active"]), st["cellr"]),
                 Paragraph(str(x["completed"]), st["cellr"]), Paragraph(f"<font color='{RED if x['overdue'] else INK}'>{x['overdue']}</font>", st["cellr"]),
                 _meter(x["completion_rate"], d.brand)] for x in depts]
        story.append(_table(["Department", "Jobs", "Active", "Completed", "Overdue", "Completion"], rows,
                            [58 * mm, 18 * mm, 18 * mm, 22 * mm, 20 * mm, 42 * mm], st, align_right=(1, 2, 3, 4)))
    else:
        story.append(_empty("No jobs in this report belong to a department.", st))

    # job list
    shown = d.jobs[:JOB_LIMIT_PDF]
    story += _section("All jobs", f"{len(d.jobs)} job{'s' if len(d.jobs) != 1 else ''}, newest first."
                      + (f" The first {JOB_LIMIT_PDF} are listed; the Excel file has them all." if len(d.jobs) > JOB_LIMIT_PDF else ""), st)
    if shown:
        rows, extra = [], []
        for i, j in enumerate(shown, start=1):
            s = j.status.value
            tone = STATUS_TONE.get(s, d.brand)
            sub = " · ".join(x for x in (j.project.name if j.project else None, j.department.name if j.department else None) if x)
            rows.append([
                Paragraph(j.reference, st["small"]),
                Paragraph(f"<b>{j.title}</b>" + (f"<br/><font size='7' color='{INK_3}'>{sub}</font>" if sub else ""), st["cell"]),
                _pill(STATUS_LABEL.get(s, s), tone, st),
                _prio(j, st),
                _who(j, st),
                Paragraph(_fmt_dt(j.deadline, with_time=False), st["cell"]),
            ])
            if i % 2 == 0:
                extra.append(("BACKGROUND", (0, i), (-1, i), colors.HexColor("#FBFBFA")))
        story.append(_table(["Ref", "Job", "Status", "Priority", "Assigned to", "Deadline"], rows,
                            [19 * mm, 63 * mm, 26 * mm, 16 * mm, 32 * mm, 22 * mm], st, extra=extra))
    else:
        story.append(_empty("No jobs match these filters.", st))

    doc.build(story, canvasmaker=lambda *a, **k: _NumberedCanvas(*a, data=d, **k))
    return buf.getvalue()


def _empty(text: str, st, tone: str = GREY) -> Table:
    t = Table([[Paragraph(f"<font color='{tone}'>●</font>&nbsp;&nbsp;{text}", st["empty"])]], colWidths=[178 * mm])
    t.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, -1), colors.HexColor(SOFT)), ("LEFTPADDING", (0, 0), (-1, -1), 10),
                           ("TOPPADDING", (0, 0), (-1, -1), 8), ("BOTTOMPADDING", (0, 0), (-1, -1), 8)]))
    return t


# =================================================================== Excel
def build_xlsx(d: OpsData) -> bytes:
    brand = d.brand.lstrip("#").upper()
    accent = d.accent.lstrip("#").upper()
    head_fill = PatternFill("solid", fgColor=brand)
    soft_fill = PatternFill("solid", fgColor="F6F6F4")
    white_b = Font(bold=True, color="FFFFFF")
    thin = Side(style="thin", color="E3E4E8")
    wb = Workbook()

    def header(ws, row: int, labels: list[str]):
        for i, h in enumerate(labels, 1):
            c = ws.cell(row=row, column=i, value=h)
            c.font, c.fill = white_b, head_fill
            c.alignment = Alignment(vertical="center", horizontal="left" if i == 1 else "center")
        ws.row_dimensions[row].height = 20

    def title(ws, text: str, cols: int):
        ws.merge_cells(start_row=1, start_column=1, end_row=1, end_column=cols)
        c = ws.cell(row=1, column=1, value=text)
        c.font = Font(bold=True, size=16, color="FFFFFF")
        c.fill = head_fill
        c.alignment = Alignment(vertical="center", indent=1)
        ws.row_dimensions[1].height = 34
        ws.merge_cells(start_row=2, start_column=1, end_row=2, end_column=cols)
        c = ws.cell(row=2, column=1, value=f"{d.company_name} · generated {d.generated:%d %b %Y %H:%M} · " + " · ".join(f"{k}: {v}" for k, v in d.filters))
        c.font = Font(italic=True, size=9, color="80848F")
        c.alignment = Alignment(indent=1)

    # ---- Summary
    ws = wb.active
    ws.title = "Summary"
    title(ws, "Operations report", 6)
    o = d.overview
    rate = d.completion_rate
    kpis = [("Jobs in report", d.total), ("Active", o["active_jobs"]), ("Completed", o["completed_jobs"]),
            ("Awaiting review", o["pending_approvals"]), ("Overdue", o["overdue"]), ("On-time rate", (rate / 100) if rate is not None else None)]
    for i, (label, value) in enumerate(kpis, 1):
        lc = ws.cell(row=4, column=i, value=label)
        lc.font, lc.fill = Font(size=9, color="4B5060"), soft_fill
        vc = ws.cell(row=5, column=i, value=value if value is not None else "—")
        vc.font = Font(bold=True, size=18, color=("B42318" if label == "Overdue" and value else "14161A"))
        vc.fill = soft_fill
        if label == "On-time rate" and value is not None:
            vc.number_format = "0%"
        for r in (4, 5):
            ws.cell(row=r, column=i).border = Border(top=Side(style="medium", color=accent) if r == 4 else None, bottom=thin if r == 5 else None)
            ws.cell(row=r, column=i).alignment = Alignment(indent=1)
    ws.row_dimensions[5].height = 30

    r0 = 8
    ws.cell(row=r0 - 1, column=1, value="Jobs by status").font = Font(bold=True, size=12, color=brand)
    header(ws, r0, ["Status", "Jobs"])
    statuses = [s for s in STATUS_ORDER if o["by_status"].get(s, 0) or s not in ("cancelled", "acknowledged")]
    for i, s in enumerate(statuses, 1):
        ws.cell(row=r0 + i, column=1, value=STATUS_LABEL[s])
        ws.cell(row=r0 + i, column=2, value=o["by_status"].get(s, 0))
    chart = BarChart()
    chart.type, chart.style, chart.legend = "bar", 10, None
    chart.title = "Jobs by status"
    chart.add_data(Reference(ws, min_col=2, min_row=r0, max_row=r0 + len(statuses)), titles_from_data=True)
    chart.set_categories(Reference(ws, min_col=1, min_row=r0 + 1, max_row=r0 + len(statuses)))
    chart.series[0].graphicalProperties.solidFill = brand
    chart.y_axis.majorGridlines = None
    chart.x_axis.scaling.orientation = "maxMin"
    chart.height, chart.width = 7.5, 13
    ws.add_chart(chart, "D7")

    t0 = r0 + len(statuses) + 3
    ws.cell(row=t0 - 1, column=1, value="Weekly throughput (12 weeks)").font = Font(bold=True, size=12, color=brand)
    header(ws, t0, ["Week starting", "Created", "Approved"])
    for i, t in enumerate(o["trend"], 1):
        c = ws.cell(row=t0 + i, column=1, value=datetime.fromisoformat(t["week"]))
        c.number_format = "dd mmm yyyy"
        ws.cell(row=t0 + i, column=2, value=t["created"])
        ws.cell(row=t0 + i, column=3, value=t["approved"])
    line = LineChart()
    line.title, line.style = "Jobs created vs approved", 12
    line.add_data(Reference(ws, min_col=2, max_col=3, min_row=t0, max_row=t0 + len(o["trend"])), titles_from_data=True)
    line.set_categories(Reference(ws, min_col=1, min_row=t0 + 1, max_row=t0 + len(o["trend"])))
    line.series[0].graphicalProperties.line.solidFill = brand
    line.series[1].graphicalProperties.line.solidFill = accent
    for sr in line.series:
        sr.graphicalProperties.line.width = 28000
        sr.smooth = False
    line.x_axis.number_format = "dd mmm"
    line.height, line.width = 7.5, 13
    ws.add_chart(line, f"D{t0 - 1}")
    for col, wdt in zip("ABCDEF", (22, 14, 14, 16, 16, 16)):
        ws.column_dimensions[col].width = wdt
    ws.sheet_view.showGridLines = False

    # ---- Needs attention
    wa = wb.create_sheet("Needs attention")
    title(wa, "Needs attention: overdue or due within 2 days", 6)
    header(wa, 4, ["Ref", "Job", "Assigned to", "Deadline", "Status", "Days"])
    att = d.attention()
    for i, (j, kind, days) in enumerate(att, 5):
        tone = "B42318" if kind == "late" else "9A6100"
        vals = [j.reference, j.title, _assignees(j), j.deadline, "Late" if kind == "late" else "Due soon", days]
        for k, v in enumerate(vals, 1):
            c = wa.cell(row=i, column=k, value=v)
            c.border = Border(bottom=thin)
        wa.cell(row=i, column=4).number_format = "dd mmm yyyy hh:mm"
        wa.cell(row=i, column=5).font = Font(bold=True, color=tone)
        wa.cell(row=i, column=5).fill = PatternFill("solid", fgColor=TONE_BG[RED if kind == "late" else AMBER].lstrip("#"))
    if not att:
        wa.cell(row=5, column=1, value="Nothing overdue or due in the next two days.").font = Font(italic=True, color="0F7B3E")
    for col, wdt in zip("ABCDEF", (14, 46, 30, 20, 12, 8)):
        wa.column_dimensions[col].width = wdt
    wa.freeze_panes = "A5"

    # ---- Departments
    wd = wb.create_sheet("Departments")
    title(wd, "Department performance", 6)
    header(wd, 4, ["Department", "Jobs", "Active", "Completed", "Overdue", "Completion"])
    for i, x in enumerate(o["departments"], 5):
        vals = [x["name"], x["total"], x["active"], x["completed"], x["overdue"], (x["completion_rate"] / 100) if x["completion_rate"] is not None else None]
        for k, v in enumerate(vals, 1):
            c = wd.cell(row=i, column=k, value=v)
            c.border = Border(bottom=thin)
        wd.cell(row=i, column=6).number_format = "0%"
        if x["overdue"]:
            wd.cell(row=i, column=5).font = Font(bold=True, color="B42318")
    n = len(o["departments"])
    if n:
        wd.conditional_formatting.add(f"F5:F{4 + n}", DataBarRule(start_type="num", start_value=0, end_type="num", end_value=1, color="0F7B3E"))
    else:
        wd.cell(row=5, column=1, value="No jobs in this report belong to a department.").font = Font(italic=True, color="80848F")
    for col, wdt in zip("ABCDEF", (30, 10, 10, 12, 10, 16)):
        wd.column_dimensions[col].width = wdt
    wd.freeze_panes = "A5"

    # ---- Jobs (everything, with real dates and a filter)
    wj = wb.create_sheet("Jobs")
    cols = ["Ref", "Title", "Status", "Priority", "Type", "Project", "Client", "Department", "Assigned to", "Deadline", "Created", "Approved", "Est. hours"]
    title(wj, f"All jobs ({len(d.jobs)})", len(cols))
    header(wj, 4, cols)
    for i, j in enumerate(d.jobs, 5):
        s = j.status.value
        vals = [j.reference, j.title, STATUS_LABEL.get(s, s), PRIORITY_LABEL.get(j.priority.value, j.priority.value), j.job_type.value.replace("_", " ").title(),
                j.project.name if j.project else None, j.client.name if getattr(j, "client", None) else None, j.department.name if j.department else None,
                _assignees(j), j.deadline, j.created_at, j.approved_at, j.estimated_hours]
        for k, v in enumerate(vals, 1):
            wj.cell(row=i, column=k, value=v)
        for k in (10, 11, 12):
            wj.cell(row=i, column=k).number_format = "dd mmm yyyy hh:mm"
        tone = STATUS_TONE.get(s)
        if tone:
            sc = wj.cell(row=i, column=3)
            sc.font = Font(bold=True, color=tone.lstrip("#"))
            sc.fill = PatternFill("solid", fgColor=TONE_BG[tone].lstrip("#"))
        if j.priority.value == "urgent":
            wj.cell(row=i, column=4).font = Font(bold=True, color="B42318")
    last = 4 + len(d.jobs)
    wj.auto_filter.ref = f"A4:{get_column_letter(len(cols))}{max(last, 5)}"
    wj.freeze_panes = "C5"
    for k, wdt in enumerate((13, 44, 18, 10, 16, 22, 20, 18, 30, 18, 18, 18, 10), 1):
        wj.column_dimensions[get_column_letter(k)].width = wdt

    wb.properties.title = f"{d.company_name} — Operations report"
    wb.properties.creator = d.company_name
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()
