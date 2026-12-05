from sqlalchemy import select
from sqlalchemy.orm import Session

from ..models import Company, Department, EmailTemplate
from .email_templates import DEFAULT_TEMPLATES

DEFAULT_DEPARTMENTS = [
    ("Social Media", "Content calendars, posting and community management"),
    ("Video Production", "Video editing and post-production"),
    ("Web Development", "Websites, web apps and maintenance"),
    ("Virtual Assistance", "Administration, research and client support"),
    ("Management", "Project and team management"),
]

# Brand colours and logos follow zirkadigitalsolutions.com and boviccleaning.com.
# Logos are served by the frontend from frontend/public/logos.
COMPANIES = [
    {"slug": "zirka", "name": "ZIRKA Digital Solutions", "tagline": "Digital solutions that move business forward",
     "primary_color": "#0A2C1F", "accent_color": "#B87333", "logo_url": "/logos/zirka-mark.png"},
    {"slug": "bovic", "name": "BOVIC", "tagline": "Premier cleaning & painting solutions",
     "primary_color": "#172A54", "accent_color": "#D92F78", "logo_url": "/logos/bovic-mark.png"},
]


def seed_company_defaults(db: Session, company: Company) -> None:
    existing = set(db.scalars(select(Department.name).where(Department.company_id == company.id)))
    for name, desc in DEFAULT_DEPARTMENTS:
        if name not in existing:
            db.add(Department(company_id=company.id, name=name, description=desc))
    have = set(db.scalars(select(EmailTemplate.event).where(EmailTemplate.company_id == company.id)))
    for event, (subject, body) in DEFAULT_TEMPLATES.items():
        if event not in have:
            db.add(EmailTemplate(company_id=company.id, event=event, subject=subject, body_html=body))
