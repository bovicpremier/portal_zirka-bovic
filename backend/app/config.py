from functools import lru_cache
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

BASE_DIR = Path(__file__).resolve().parent.parent


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=BASE_DIR / ".env", extra="ignore")

    app_name: str = "Zirka & Bovic Workforce Portal"
    environment: str = "development"  # development | production | test
    secret_key: str = "change-me-in-production-please-use-a-64-char-random-string"
    bcrypt_rounds: int = 12
    access_token_minutes: int = 60 * 12
    database_url: str = f"sqlite:///{(BASE_DIR / 'data' / 'portal.db').as_posix()}"
    frontend_url: str = "http://localhost:5173"
    cors_origins: str = "http://localhost:5173"

    # File storage: "local" or "s3"
    storage_backend: str = "local"
    storage_local_path: str = str(BASE_DIR / "data" / "uploads")
    s3_bucket: str = ""
    s3_endpoint_url: str = ""
    s3_region: str = ""
    s3_access_key: str = ""
    s3_secret_key: str = ""
    max_upload_mb: int = 2048

    # Email
    smtp_host: str = ""
    smtp_port: int = 587
    smtp_user: str = ""
    smtp_password: str = ""
    smtp_use_tls: bool = True
    email_from_address: str = "no-reply@portal.local"
    email_max_attempts: int = 5

    # Claude (AI helper on the Prospects page). Leave the key empty to turn the helper off.
    anthropic_api_key: str = ""
    ai_model: str = "claude-opus-5-5"
    gemini_api_key: str = ""
    gemini_model: str = "gemini-3.8-flash"
    ai_find_provider: str = "gemini"  # who finds businesses: gemini (Google Maps + Search) or claude
    ai_write_provider: str = "claude"  # who writes outreach: claude or gemini
    market_area: str = "Atlanta, Georgia"  # where the agency is based (used in outreach)
    search_region: str = "United States"  # where Claude looks for prospects
    outreach_postal_address: str = ""  # required in every sales email (US CAN-SPAM law)
    outreach_daily_limit: int = 40  # sales emails per workspace per day, to protect the sending domain
    outreach_drafts_per_day: int = 15  # emails the AI pre-writes each morning per workspace
    drafts_start_hour_utc: int = 10  # when the morning drafts start (10 UTC = 5-6am in Atlanta)
    weekly_report_hour_utc: int = 12  # Monday hour (UTC) the weekly sales report goes out
    ai_searches_per_pass: int = 1  # automatic searches the worker runs per pass (each takes 1-2 minutes)

    # Worker
    worker_interval_seconds: int = 30
    reminder_hours_before_deadline: int = 24

    # Bootstrap super admin (used by `python -m app.bootstrap`)
    bootstrap_admin_email: str = ""
    bootstrap_admin_password: str = ""

    @property
    def is_production(self) -> bool:
        return self.environment == "production"


@lru_cache
def get_settings() -> Settings:
    return Settings()
