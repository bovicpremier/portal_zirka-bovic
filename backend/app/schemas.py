from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator

from .models import JobStatus, JobType, Priority, ProjectStatus, Role, SubmissionStage


class ORM(BaseModel):
    model_config = ConfigDict(from_attributes=True)


# ---------------------------------------------------------------- auth
class LoginIn(BaseModel):
    email: str = Field(min_length=3, max_length=255)
    password: str = Field(min_length=1, max_length=200)


class TwoFactorIn(BaseModel):
    challenge_token: str
    code: str = Field(min_length=6, max_length=10)


class PasswordChangeIn(BaseModel):
    current_password: str
    new_password: str = Field(min_length=10, max_length=200)


class ForgotIn(BaseModel):
    email: EmailStr


class ResetIn(BaseModel):
    token: str
    new_password: str = Field(min_length=10, max_length=200)


class AcceptInviteIn(BaseModel):
    token: str
    full_name: str = Field(min_length=2, max_length=150)
    password: str = Field(min_length=10, max_length=200)


class TotpVerifyIn(BaseModel):
    code: str


class UserBrief(ORM):
    id: int
    full_name: str
    email: str
    job_title: str | None = None


class ProfileUpdate(BaseModel):
    full_name: str | None = Field(None, min_length=2, max_length=150)
    job_title: str | None = Field(None, max_length=150)
    phone: str | None = Field(None, max_length=50)
    bio: str | None = Field(None, max_length=4000)
    timezone: str | None = Field(None, max_length=64)


# ---------------------------------------------------------------- company
class CompanyOut(ORM):
    id: int
    slug: str
    name: str
    tagline: str | None
    logo_url: str | None
    primary_color: str
    accent_color: str


class CompanyCreate(BaseModel):
    slug: str = Field(pattern=r"^[a-z0-9-]{2,50}$")
    name: str = Field(min_length=2, max_length=150)
    tagline: str | None = None
    primary_color: str = Field("#1F3A5F", pattern=r"^#[0-9A-Fa-f]{6}$")
    accent_color: str = Field("#E8A33D", pattern=r"^#[0-9A-Fa-f]{6}$")


class CompanyUpdate(BaseModel):
    name: str | None = Field(None, min_length=2, max_length=150)
    tagline: str | None = None
    logo_url: str | None = Field(None, max_length=500)
    primary_color: str | None = Field(None, pattern=r"^#[0-9A-Fa-f]{6}$")
    accent_color: str | None = Field(None, pattern=r"^#[0-9A-Fa-f]{6}$")
    email_from_name: str | None = None
    performance_weights: dict[str, float] | None = None


class ProtectionIn(BaseModel):
    anti_screenshot: bool = False
    watermark: bool = False
    disable_copy: bool = False
    disable_print: bool = False
    block_devtools: bool = False
    block_downloads: bool = False
    idle_timeout_minutes: int = Field(0, ge=0, le=480)
    apply_to_managers: bool = False


class BanIn(BaseModel):
    reason: str | None = Field(None, max_length=500)


class ProtectionEventIn(BaseModel):
    kind: Literal["screenshot_key", "devtools_key", "print", "copy", "save_key", "context_menu"]


class DepartmentIn(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    description: str | None = None


class InviteIn(BaseModel):
    email: EmailStr
    full_name: str | None = None
    role: Role
    department_id: int | None = None


class MembershipUpdate(BaseModel):
    role: Role | None = None
    department_id: int | None = None
    is_active: bool | None = None


class ClientIn(BaseModel):
    name: str = Field(min_length=1, max_length=150)
    contact_name: str | None = None
    email: EmailStr | None = None
    phone: str | None = None
    website: str | None = None
    notes: str | None = None


# ---------------------------------------------------------------- projects
class ProjectIn(BaseModel):
    name: str = Field(min_length=2, max_length=200)
    description: str | None = None
    client_id: int | None = None
    department_id: int | None = None
    status: ProjectStatus = ProjectStatus.planning
    budget: float | None = Field(None, ge=0)
    currency: str = Field("USD", min_length=3, max_length=3)
    start_date: date | None = None
    end_date: date | None = None
    manager_id: int | None = None
    member_ids: list[int] = []


class ProjectUpdate(BaseModel):
    name: str | None = Field(None, min_length=2, max_length=200)
    description: str | None = None
    client_id: int | None = None
    department_id: int | None = None
    status: ProjectStatus | None = None
    budget: float | None = Field(None, ge=0)
    currency: str | None = None
    start_date: date | None = None
    end_date: date | None = None
    manager_id: int | None = None
    member_ids: list[int] | None = None


class MilestoneIn(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    due_date: date | None = None


# ---------------------------------------------------------------- jobs
class JobIn(BaseModel):
    title: str = Field(min_length=3, max_length=200)
    description: str | None = None
    job_type: JobType = JobType.general
    priority: Priority = Priority.medium
    project_id: int | None = None
    client_id: int | None = None
    department_id: int | None = None
    assignee_ids: list[int] = []
    manager_id: int | None = None
    start_date: date | None = None
    deadline: datetime | None = None
    estimated_hours: float | None = Field(None, ge=0, le=10000)
    deliverables: str | None = None
    special_instructions: str | None = None
    platforms: list[str] | None = None
    requires_publish_authorization: bool | None = None

    @field_validator("deadline")
    @classmethod
    def _naive_utc(cls, v):
        if v and v.tzinfo:
            from datetime import timezone

            v = v.astimezone(timezone.utc).replace(tzinfo=None)
        return v


class JobUpdate(JobIn):
    title: str | None = Field(None, min_length=3, max_length=200)
    job_type: JobType | None = None
    priority: Priority | None = None
    assignee_ids: list[int] | None = None


class StatusAction(BaseModel):
    note: str | None = Field(None, max_length=4000)


class ReviewIn(BaseModel):
    decision: str = Field(pattern="^(approve|reject|revise)$")
    note: str | None = Field(None, max_length=8000)
    rating: int | None = Field(None, ge=1, le=5)


class PublishIn(BaseModel):
    note: str | None = None


class PublishedUrlIn(BaseModel):
    published_url: str = Field(max_length=500)


class CommentIn(BaseModel):
    body: str = Field(min_length=1, max_length=8000)


class MessageIn(BaseModel):
    recipient_id: int
    body: str = Field(min_length=1, max_length=8000)
    job_id: int | None = None
    project_id: int | None = None


class AnnouncementIn(BaseModel):
    title: str = Field(min_length=2, max_length=200)
    body: str = Field(min_length=1, max_length=20000)
    department_id: int | None = None
    pinned: bool = False


class ReviewCreate(BaseModel):
    employee_id: int
    period_start: date
    period_end: date
    rating: int = Field(ge=1, le=5)
    strengths: str | None = None
    improvements: str | None = None
    feedback: str = Field(min_length=3)


class WorkReportIn(BaseModel):
    period: str = Field(pattern="^(daily|weekly)$")
    report_date: date
    summary: str = Field(min_length=3, max_length=10000)
    blockers: str | None = None
    next_steps: str | None = None
    hours_worked: float | None = Field(None, ge=0, le=168)


class EmailTemplateIn(BaseModel):
    subject: str = Field(min_length=1, max_length=255)
    body_html: str = Field(min_length=1, max_length=50000)
    enabled: bool = True


SubmissionStageT = SubmissionStage


class ThemeIn(BaseModel):
    mode: Literal["auto", "on", "off"]
