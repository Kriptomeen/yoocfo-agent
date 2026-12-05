"""Application configuration loaded from environment variables."""

from __future__ import annotations

from functools import lru_cache
from pathlib import Path

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Strongly typed runtime settings for YooCFO Agent."""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    app_env: str = Field(default="development")
    app_encryption_key: str = Field(default="")
    operator_session_secret: str = Field(default="dev-insecure-change-me")
    database_url: str = Field(default="sqlite:///./data/yoocfo.db")

    # Primary YooKassa MCP defaults
    yookassa_mcp_url: str = Field(default="https://mcp.yookassa.ru/hackathon")
    yookassa_shop_id: str = Field(default="")
    yookassa_mcp_token: str = Field(default="")
    yookassa_gateway_id: str = Field(default="")
    yookassa_send_receipts: bool = Field(default=True)
    yookassa_tax_system_code: int = Field(default=2)
    yookassa_default_vat_code: int = Field(default=1)
    yookassa_fallback_receipt_email: str = Field(default="receipts@yoocfo.dagger.su")
    yookassa_secret_key: str = Field(default="")

    # Secondary store for Track 2 multi-tenant demo
    secondary_yookassa_mcp_url: str = Field(default="https://mcp.yookassa.ru")
    secondary_yookassa_shop_id: str = Field(default="")
    secondary_yookassa_mcp_token: str = Field(default="")

    # Cognitive Memory provider ("sqlite" or "dagger")
    memory_backend: str = Field(default="sqlite")
    dagger_mcp_bin: str = Field(default="")
    dagger_mcp_args: str = Field(default="--mcp")
    dagger_license_path: str = Field(default="")

    # GigaChat LLM provider
    llm_provider: str = Field(default="gigachat")
    gigachat_base_url: str = Field(default="https://api.giga.chat/")
    gigachat_auth_url: str = Field(
        default="https://ngw.devices.sberbank.ru:9443/api/v2/oauth"
    )
    gigachat_model: str = Field(default="GigaChat-3-Ultra")
    gigachat_scope: str = Field(default="GIGACHAT_API_PERS")
    gigachat_client_id: str = Field(default="")
    gigachat_client_secret: str = Field(default="")
    gigachat_auth_key: str = Field(default="")
    gigachat_ssl_verify: bool = Field(default=True)
    gigachat_ca_bundle: str = Field(default="")

    # Data directory root for tenant workspaces and SQLite files
    data_dir: Path = Field(default=Path("data"))

    # Optional static SPA export directory (used for single-origin deploy on yoocfo.dagger.su)
    frontend_static_dir: str = Field(default="")

    # Security & runtime controls
    cors_allowed_origins: str = Field(
        default="http://localhost:3000,http://127.0.0.1:3000,https://yoocfo.dagger.su"
    )
    allowed_mcp_hosts: str = Field(default="mcp.yookassa.ru")
    allowed_gigachat_hosts: str = Field(
        default="api.giga.chat,gigachat.devices.sberbank.ru,ngw.devices.sberbank.ru"
    )
    enable_demo_bootstrap: bool = Field(default=True)
    cash_guard_interval_seconds: int = Field(default=0)
    telegram_bot_token: str = Field(default="")

    @property
    def cors_origins_list(self) -> list[str]:
        return [o.strip() for o in self.cors_allowed_origins.split(",") if o.strip()]

    @property
    def allowed_mcp_hosts_set(self) -> set[str]:
        return {h.strip().lower() for h in self.allowed_mcp_hosts.split(",") if h.strip()}

    @property
    def allowed_gigachat_hosts_set(self) -> set[str]:
        return {h.strip().lower() for h in self.allowed_gigachat_hosts.split(",") if h.strip()}


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    """Return cached application settings instance."""
    return Settings()
