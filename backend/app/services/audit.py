from sqlalchemy.orm import Session

from ..models import AuditLog


def record(
    db: Session,
    action: str,
    *,
    actor_id: int | None = None,
    company_id: int | None = None,
    entity_type: str | None = None,
    entity_id: int | None = None,
    summary: str | None = None,
    meta: dict | None = None,
    ip: str | None = None,
) -> AuditLog:
    log = AuditLog(
        action=action,
        actor_id=actor_id,
        company_id=company_id,
        entity_type=entity_type,
        entity_id=entity_id,
        summary=(summary or "")[:500] or None,
        meta=meta,
        ip_address=ip,
    )
    db.add(log)
    return log


def record_ctx(ctx, action: str, entity_type: str | None = None, entity_id: int | None = None, summary: str | None = None, meta: dict | None = None):
    return record(
        ctx.db,
        action,
        actor_id=ctx.user.id,
        company_id=ctx.company_id,
        entity_type=entity_type,
        entity_id=entity_id,
        summary=summary,
        meta=meta,
        ip=ctx.ip,
    )
