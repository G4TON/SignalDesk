"""Application configuration via pydantic-settings."""

import os
from functools import lru_cache
from typing import Literal

from pydantic import Field, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Runtime settings loaded from environment variables or .env file."""

    model_config = SettingsConfigDict(
        env_prefix="SIGNALDESK_",
        env_file=".env",
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",
    )

    env: Literal["development", "test", "production"] = "development"
    app_name: str = "SignalDesk AI"
    api_v1_prefix: str = "/api/v1"
    database_url: str = "sqlite:///./signaldesk_dev.db"
    backup_dir: str = "./backups"

    secret_key: str = Field(
        default="dev-only-insecure-key-replace-in-production-32bytes",
        min_length=16,
    )
    access_token_expire_minutes: int = 60

    market_data_mode: Literal["auto", "live", "snapshot_only"] = "auto"
    provider_timeout_seconds: float = 8.0
    provider_max_retries: int = 2
    upstox_access_token: str = ""

    llm_provider: Literal["deterministic", "gemini", "openai_compatible"] = "deterministic"
    gemini_api_key: str = ""
    openai_api_key: str = ""
    openai_base_url: str = ""
    llm_model: str = "gemini-3-flash-preview"
    llm_timeout_seconds: float = 15.0

    allowed_source_domains: str = (
        "nseindia.com,bseindia.com,sebi.gov.in,rbi.org.in,reuters.com,"
        "economictimes.indiatimes.com,livemint.com,moneycontrol.com,"
        "business-standard.com,thehindubusinessline.com,financialexpress.com,"
        "ndtvprofit.com,cnbctv18.com,businesstoday.in"
    )
    cors_origins: str = "http://localhost:3000,http://localhost:5173"
    max_request_bytes: int = 1_048_576
    rate_limit_per_minute: int = 60
    max_concurrent_jobs: int = 4

    model_version: str = "signaldesk-model-v1.0.0"
    formula_version: str = "deterministic-formula-v1.0.0"

    # Paper trading & risk rules (all configurable; zero hardcoded portfolio limits)
    default_starting_capital: float = Field(default=1_000_000.0, gt=0)
    default_max_position_pct: float = Field(default=0.20, gt=0, le=1.0)
    default_max_sector_exposure_pct: float = Field(default=0.35, gt=0, le=1.0)
    default_max_positions: int = Field(default=10, ge=1, le=200)
    default_max_drawdown_pct: float = Field(default=0.15, gt=0, le=1.0)
    default_daily_loss_limit_pct: float = Field(default=0.05, gt=0, le=1.0)
    default_risk_per_trade_pct: float = Field(default=0.015, gt=0, le=0.25)
    max_adv_participation: float = Field(default=0.01, gt=0, le=0.25)
    max_order_quantity: int = Field(default=1_000_000, ge=1)
    signal_allocation_pct: float = Field(default=0.10, gt=0, le=1.0)

    # Full Indian Fee & Slippage Schedule (Delivery & Intraday)
    delivery_brokerage_pct: float = Field(default=0.0005, ge=0.0)
    delivery_brokerage_cap_inr: float = Field(default=20.0, ge=0.0)
    delivery_stt_pct: float = Field(default=0.001, ge=0.0)
    delivery_exchange_txn_pct: float = Field(default=0.0000325, ge=0.0)
    delivery_sebi_pct: float = Field(default=0.000001, ge=0.0)
    delivery_stamp_duty_pct: float = Field(default=0.00015, ge=0.0)

    intraday_brokerage_pct: float = Field(default=0.0003, ge=0.0)
    intraday_brokerage_cap_inr: float = Field(default=20.0, ge=0.0)
    intraday_stt_pct: float = Field(default=0.00025, ge=0.0)
    intraday_exchange_txn_pct: float = Field(default=0.0000325, ge=0.0)
    intraday_sebi_pct: float = Field(default=0.000001, ge=0.0)
    intraday_stamp_duty_pct: float = Field(default=0.00003, ge=0.0)

    gst_rate: float = Field(default=0.18, ge=0.0, le=1.0)
    slippage_base_pct: float = Field(default=0.0005, ge=0.0)
    slippage_impact_pct: float = Field(default=0.001, ge=0.0)

    # Volatility, Forecast Bands, Stop-Loss & Signal Quality
    volatility_lookback_days: int = Field(default=20, ge=5, le=252)
    trading_days_per_year: int = Field(default=252, ge=200, le=366)
    default_annualized_volatility: float = Field(default=0.22, gt=0.0, le=2.0)
    forecast_band_confidence: float = Field(default=0.80, gt=0.50, lt=0.999)
    downside_confidence: float = Field(default=0.95, gt=0.50, lt=0.999)
    stop_loss_volatility_multiplier: float = Field(default=1.5, gt=0.2, le=5.0)
    min_stop_distance_pct: float = Field(default=0.02, gt=0.001, le=0.50)
    min_risk_reward_ratio: float = Field(default=1.5, ge=0.5, le=10.0)
    min_signal_net_return: float = Field(default=0.015, ge=-0.5, le=1.0)
    min_signal_win_probability: float = Field(default=0.56, ge=0.0, le=1.0)
    min_watch_win_probability: float = Field(default=0.50, ge=0.0, le=1.0)
    exit_signal_net_return_threshold: float = Field(default=-0.02, ge=-0.5, le=0.5)
    min_verified_claims_for_high_conf: int = Field(default=2, ge=0)
    min_checked_forecasts_for_high_conf: int = Field(default=5, ge=0)
    min_win_prob_for_high_conf: float = Field(default=0.55, ge=0.0, le=1.0)
    signal_min_expiry_days: int = Field(default=2, ge=1, le=90)
    signal_max_expiry_days: int = Field(default=14, ge=1, le=180)
    entry_band_lower_pct: float = Field(default=0.015, ge=0.0, le=0.25)
    entry_band_upper_pct: float = Field(default=0.010, ge=0.0, le=0.25)
    scanner_min_adv_liquidity: float = Field(default=500_000.0, ge=0.0)
    scanner_min_net_return: float = Field(default=0.005, ge=-0.5, le=1.0)

    # NSE Market Hours & Trading Calendar
    nse_preopen_time_ist: str = "09:00"
    nse_open_time_ist: str = "09:15"
    nse_close_time_ist: str = "15:30"
    enforce_market_hours: bool = True
    nse_holidays_csv: str = (
        "2026-01-26,2026-03-03,2026-03-26,2026-03-31,2026-04-03,"
        "2026-04-14,2026-05-01,2026-08-15,2026-10-02,2026-10-20,"
        "2026-11-10,2026-12-25"
    )
    market_closed_order_policy: Literal["QUEUE", "BLOCK"] = "QUEUE"

    # Track Record & Drift Guard
    reliability_warming_min_samples: int = Field(default=5, ge=1, le=500)
    reliability_drift_window: int = Field(default=10, ge=1, le=500)
    reliability_drift_suspend_threshold: float = Field(default=0.35, gt=0.0, le=1.0)

    @field_validator("secret_key")
    @classmethod
    def validate_production_secret(cls, value: str, info) -> str:
        env = info.data.get("env", "development")
        if env == "production" and "dev-only" in value:
            raise ValueError("Production requires a non-default SIGNALDESK_SECRET_KEY")
        return value

    @model_validator(mode="after")
    def adapt_serverless_paths(self) -> "Settings":
        """Route local SQLite & backups to /tmp on Vercel read-only serverless filesystems."""
        if os.environ.get("VERCEL") or os.environ.get("VERCEL_ENV"):
            if self.database_url == "sqlite:///./signaldesk_dev.db":
                self.database_url = "sqlite:////tmp/signaldesk.db"  # noqa: S108
            if self.backup_dir == "./backups":
                self.backup_dir = "/tmp/signaldesk_backups"  # noqa: S108
        return self

    @property
    def allowed_domain_list(self) -> list[str]:
        return [d.strip().lower() for d in self.allowed_source_domains.split(",") if d.strip()]

    @property
    def cors_origin_list(self) -> list[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]

    @property
    def nse_holiday_set(self) -> set[str]:
        return {h.strip() for h in self.nse_holidays_csv.split(",") if h.strip()}


@lru_cache
def get_settings() -> Settings:
    """Return cached settings instance."""
    return Settings()
