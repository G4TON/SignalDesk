"""Shared UTC timestamp normalization and IST conversion utilities.

All persisted database timestamps are stored in UTC and normalized to explicit
tz-aware UTC datetimes upon serialization (fixing SQLite naive datetime reads).
IST conversion is reserved strictly for market-session calendar checks and UI display.
"""

from datetime import UTC, datetime, time, timedelta
from zoneinfo import ZoneInfo

IST = ZoneInfo("Asia/Kolkata")


def ensure_utc(dt: datetime | None) -> datetime | None:
    """Return a timezone-aware UTC datetime (treating naive SQLite datetimes as UTC)."""
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=UTC)
    return dt.astimezone(UTC)


def ensure_utc_required(dt: datetime) -> datetime:
    """Strict non-None variant of ensure_utc."""
    if dt.tzinfo is None:
        return dt.replace(tzinfo=UTC)
    return dt.astimezone(UTC)


def to_ist(dt: datetime) -> datetime:
    """Convert a UTC (or naive->UTC) datetime into Asia/Kolkata (IST)."""
    return ensure_utc_required(dt).astimezone(IST)


def format_ist_label(dt: datetime) -> str:
    """Format a UTC timestamp explicitly as IST for server-side audit/export notes."""
    return to_ist(dt).strftime("%d %b %Y %H:%M IST")


def parse_hhmm(value: str, fallback: time) -> time:
    """Parse HH:MM clock strings cleanly from config."""
    try:
        parts = value.strip().split(":")
        return time(int(parts[0]), int(parts[1]))
    except (ValueError, IndexError):
        return fallback


def ist_date_str(dt: datetime | None = None, *, offset_days: int = 0) -> str:
    """Return YYYY-MM-DD calendar date in IST with optional day offset."""
    base = to_ist(dt or datetime.now(UTC))
    return (base + timedelta(days=offset_days)).strftime("%Y-%m-%d")
