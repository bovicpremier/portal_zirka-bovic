"""Default, per-company customisable email templates.

Templates are rendered with a sandboxed Jinja2 environment so company admins
can edit them safely. Available variables are documented in TEMPLATE_VARIABLES.
"""
from jinja2.sandbox import SandboxedEnvironment

env = SandboxedEnvironment(autoescape=True)

TEMPLATE_VARIABLES = [
    "company_name", "company_logo", "brand_color", "recipient_name", "job_title", "job_reference",
    "job_description", "priority", "deadline", "manager_name", "link", "message", "project_name", "actor_name",
]

EVENTS = {
    "job_assigned": "New job assigned",
    "job_reassigned": "Job reassigned",
    "deadline_approaching": "Deadline approaching",
    "job_overdue": "Job overdue",
    "revision_requested": "Revision requested",
    "submission_approved": "Work approved",
    "submission_rejected": "Work rejected",
    "submission_received": "Work submitted for review",
    "comment_added": "New comment",
    "project_assigned": "Added to project",
    "publish_authorized": "Publishing authorised",
    "invitation": "Invitation to the portal",
    "password_reset": "Password reset",
}

_JOB_BLOCK = """
<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;border:1px solid #E6E8EC;border-radius:8px;margin:16px 0">
  <tr><td style="padding:16px 20px">
    <div style="font-size:12px;color:#6B7280;letter-spacing:.04em;text-transform:uppercase">{{ job_reference }}</div>
    <div style="font-size:18px;font-weight:600;color:#111827;margin:4px 0 8px">{{ job_title }}</div>
    {% if job_description %}<div style="font-size:14px;color:#374151;line-height:1.55;margin-bottom:12px">{{ job_description }}</div>{% endif %}
    <table role="presentation" style="font-size:13px;color:#374151">
      <tr><td style="padding:2px 16px 2px 0;color:#6B7280">Priority</td><td><strong>{{ priority }}</strong></td></tr>
      <tr><td style="padding:2px 16px 2px 0;color:#6B7280">Deadline</td><td><strong>{{ deadline }}</strong></td></tr>
      <tr><td style="padding:2px 16px 2px 0;color:#6B7280">Manager</td><td>{{ manager_name }}</td></tr>
    </table>
  </td></tr>
</table>"""

_BUTTON = """<a href="{{ link }}" style="display:inline-block;background:{{ brand_color }};color:#fff;text-decoration:none;padding:11px 20px;border-radius:6px;font-weight:600;font-size:14px">{label}</a>"""


def _job_tpl(intro: str, label: str = "Open job in portal") -> str:
    return f"<p>Hi {{{{ recipient_name }}}},</p><p>{intro}</p>{_JOB_BLOCK}{{% if message %}}<p style=\"background:#F9FAFB;border-left:3px solid {{{{ brand_color }}}};padding:10px 14px\">{{{{ message }}}}</p>{{% endif %}}<p>{_BUTTON.replace("{label}", label)}</p>"


DEFAULT_TEMPLATES: dict[str, tuple[str, str]] = {
    "job_assigned": ("[{{ company_name }}] New job: {{ job_title }}", _job_tpl("You have been assigned a new job. Please acknowledge it in the portal.")),
    "job_reassigned": ("[{{ company_name }}] Job reassigned: {{ job_title }}", _job_tpl("A job has been reassigned and now includes you.")),
    "deadline_approaching": ("[{{ company_name }}] Due soon: {{ job_title }}", _job_tpl("This job is due soon.")),
    "job_overdue": ("[{{ company_name }}] Overdue: {{ job_title }}", _job_tpl("This job has passed its deadline.")),
    "revision_requested": ("[{{ company_name }}] Revision requested: {{ job_title }}", _job_tpl("{{ actor_name }} has requested revisions on your submission.", "View feedback")),
    "submission_approved": ("[{{ company_name }}] Approved: {{ job_title }}", _job_tpl("Good news — {{ actor_name }} approved your submission.", "View job")),
    "submission_rejected": ("[{{ company_name }}] Not approved: {{ job_title }}", _job_tpl("{{ actor_name }} did not approve your submission.", "View feedback")),
    "submission_received": ("[{{ company_name }}] Ready for review: {{ job_title }}", _job_tpl("{{ actor_name }} submitted work for your review.", "Review submission")),
    "comment_added": ("[{{ company_name }}] New comment on {{ job_title }}", _job_tpl("{{ actor_name }} commented.", "Reply")),
    "project_assigned": ("[{{ company_name }}] You were added to {{ project_name }}", "<p>Hi {{ recipient_name }},</p><p>{{ actor_name }} added you to the project <strong>{{ project_name }}</strong>.</p><p>" + _BUTTON.replace("{label}", "Open project") + "</p>"),
    "publish_authorized": ("[{{ company_name }}] Cleared for publishing: {{ job_title }}", _job_tpl("{{ actor_name }} authorised this work for publishing.", "View job")),
    "invitation": ("You're invited to {{ company_name }}", "<p>Hi {{ recipient_name }},</p><p>{{ actor_name }} invited you to join <strong>{{ company_name }}</strong> on the workforce portal.</p><p>" + _BUTTON.replace("{label}", "Accept invitation") + "</p><p style=\"color:#6B7280;font-size:13px\">This link expires in 7 days.</p>"),
    "password_reset": ("Reset your password", "<p>Hi {{ recipient_name }},</p><p>We received a request to reset your password. The link is valid for 1 hour.</p><p>" + _BUTTON.replace("{label}", "Reset password") + "</p><p style=\"color:#6B7280;font-size:13px\">If you didn't request this, you can ignore this email.</p>"),
}

LAYOUT = """<!doctype html><html><body style="margin:0;background:#F3F4F6;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 12px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;background:#fff;border-radius:10px;overflow:hidden">
<tr><td style="background:{{ brand_color }};padding:18px 28px">
{% if company_logo %}<img src="{{ company_logo }}" alt="{{ company_name }}" height="32" style="display:block">{% else %}<span style="color:#fff;font-size:18px;font-weight:700;letter-spacing:.02em">{{ company_name }}</span>{% endif %}
</td></tr>
<tr><td style="padding:24px 28px;font-size:15px;color:#1F2937;line-height:1.5">{{ content }}</td></tr>
<tr><td style="padding:16px 28px;border-top:1px solid #E5E7EB;font-size:12px;color:#9CA3AF">Sent by {{ company_name }} workforce portal. You receive this because you are a member of {{ company_name }}.</td></tr>
</table></td></tr></table></body></html>"""


def render(subject_tpl: str, body_tpl: str, ctx: dict) -> tuple[str, str]:
    subject = env.from_string(subject_tpl).render(**ctx)
    from markupsafe import Markup

    content = Markup(env.from_string(body_tpl).render(**ctx))
    html = env.from_string(LAYOUT).render(content=content, **ctx)
    return subject.strip().replace("\n", " "), html
