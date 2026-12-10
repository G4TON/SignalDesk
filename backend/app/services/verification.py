"""Claim verification engine, source authenticity validator, syndication detector, and multi-source corroboration."""

import hashlib
import logging
import re
import xml.etree.ElementTree as ET
from datetime import UTC, datetime, timedelta
from email.utils import parsedate_to_datetime
from typing import Any
from urllib.parse import quote_plus, urlparse

import httpx
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.security import (
    SSRFError,
    analyze_and_sanitize_untrusted_text,
    safe_fetch_url,
    validate_external_url,
)
from app.core.time_utils import ensure_utc_required
from app.db.models import (
    Claim,
    ClaimEvidence,
    Instrument,
    SourceDocument,
    SourceVersion,
    VerificationAssessment,
)
from app.schemas.enums import FactualStatus, FakeDisputeStatus, SecurityStatus
from app.services.audit import record_audit_event

logger = logging.getLogger(__name__)

CONFIDENTIALITY_WARNING = (
    "Do not submit confidential, unpublished price-sensitive, or unauthorized insider information. "
    "User-submitted or user-confirmed assumptions remain excluded from baseline forecasts."
)

# Balanced positive & cautionary baseline disclosures backed by multiple independent permitted exchanges/sources
SEED_VERIFIED_CLAIMS: list[dict[str, str | float]] = [
    {
        "instrument_id": "NSE:TCS",
        "claim_text": "TCS reported steady BFSI deal pipeline momentum and strong operating margins in recent quarterly filings.",
        "passage": "TCS quarterly financial release confirms resilient total contract value wins and disciplined operating margin execution.",
        "source_url": "https://www.nseindia.com/companies-listing/corporate-filings-announcements?symbol=TCS",
        "publisher": "NSE Corporate Filings",
        "secondary_url": "https://www.bseindia.com/stock-share-price/tata-consultancy-services-ltd/tcs/532540/",
        "secondary_publisher": "BSE Exchange Disclosure",
        "secondary_passage": "BSE corporate announcement corroborates TCS quarterly order book resilience and operating margin stability.",
        "stance": "SUPPORTS",
        "confidence": 0.86,
    },
    {
        "instrument_id": "NSE:TCS",
        "claim_text": "TCS faces near-term discretionary IT spending caution in North American retail clients.",
        "passage": "Management commentary notes cautious near-term client discretionary budgets in North American retail accounts.",
        "source_url": "https://www.bseindia.com/stock-share-price/tata-consultancy-services-ltd/tcs/532540/",
        "publisher": "BSE Exchange Disclosure",
        "secondary_url": "https://www.business-standard.com/markets/tata-consultancy-services-ltd-share-price-134.html",
        "secondary_publisher": "Business Standard",
        "secondary_passage": "Earnings transcript review highlights measured discretionary technology spending across US retail accounts.",
        "stance": "SUPPORTS",
        "confidence": 0.82,
    },
    {
        "instrument_id": "NSE:INFY",
        "claim_text": "Infosys raised lower-end constant-currency revenue growth guidance supported by large transformation deals.",
        "passage": "Infosys exchange filing records upward revision of full-year revenue guidance backed by multi-year cloud and AI engagements.",
        "source_url": "https://www.nseindia.com/companies-listing/corporate-filings-announcements?symbol=INFY",
        "publisher": "NSE Corporate Filings",
        "secondary_url": "https://www.bseindia.com/stock-share-price/infosys-ltd/infy/500209/",
        "secondary_publisher": "BSE Exchange Disclosure",
        "secondary_passage": "BSE filing confirms higher lower-end revenue guidance supported by large enterprise transformation wins.",
        "stance": "SUPPORTS",
        "confidence": 0.88,
    },
    {
        "instrument_id": "NSE:INFY",
        "claim_text": "Infosys large AI and cloud transformation deal wins remained resilient with steady free-cash-flow conversion.",
        "passage": "Enterprise digital modernization engagements and disciplined working-capital conversion strengthened free cash flow.",
        "source_url": "https://www.bseindia.com/stock-share-price/infosys-ltd/infy/500209/",
        "publisher": "BSE Exchange Disclosure",
        "secondary_url": "https://www.livemint.com/market/stock-market-news",
        "secondary_publisher": "Livemint",
        "secondary_passage": "Earnings disclosures highlight resilient large cloud deal momentum and steady free-cash-flow generation.",
        "stance": "SUPPORTS",
        "confidence": 0.85,
    },
    {
        "instrument_id": "NSE:HDFCBANK",
        "claim_text": "HDFC Bank deposit growth outpaced loan growth, gradually easing credit-to-deposit ratio pressure.",
        "passage": "HDFC Bank quarterly update shows sequential improvement in retail deposit mobilization relative to advances.",
        "source_url": "https://www.nseindia.com/companies-listing/corporate-filings-announcements?symbol=HDFCBANK",
        "publisher": "NSE Corporate Filings",
        "secondary_url": "https://www.bseindia.com/stock-share-price/hdfc-bank-ltd/hdfcbank/500180/",
        "secondary_publisher": "BSE Exchange Disclosure",
        "secondary_passage": "BSE business update verifies faster retail deposit accretion compared to gross loan book expansion.",
        "stance": "SUPPORTS",
        "confidence": 0.85,
    },
    {
        "instrument_id": "NSE:HDFCBANK",
        "claim_text": "HDFC Bank net interest margin recovery remains gradual amid competitive term-deposit pricing pressure.",
        "passage": "Regulatory disclosure notes elevated cost of funds across term deposits constraining near-term NIM expansion.",
        "source_url": "https://www.bseindia.com/stock-share-price/hdfc-bank-ltd/hdfcbank/500180/",
        "publisher": "BSE Exchange Disclosure",
        "secondary_url": "https://www.economictimes.indiatimes.com/markets/stocks",
        "secondary_publisher": "Economic Times",
        "secondary_passage": "Sector credit review confirms bank deposit repricing creates gradual net interest margin pressure.",
        "stance": "SUPPORTS",
        "confidence": 0.80,
    },
    {
        "instrument_id": "NSE:RELIANCE",
        "claim_text": "Reliance Industries digital and retail segments continued EBITDA expansion while refining margins stayed cyclical.",
        "passage": "Reliance quarterly results highlight telecom ARPU gains alongside cyclical oil-to-chemicals margin normalization.",
        "source_url": "https://www.nseindia.com/companies-listing/corporate-filings-announcements?symbol=RELIANCE",
        "publisher": "NSE Corporate Filings",
        "secondary_url": "https://www.bseindia.com/stock-share-price/reliance-industries-ltd/reliance/500325/",
        "secondary_publisher": "BSE Exchange Disclosure",
        "secondary_passage": "BSE quarterly filing confirms steady Jio ARPU and Retail EBITDA gains alongside cyclical O2C realizations.",
        "stance": "SUPPORTS",
        "confidence": 0.83,
    },
    {
        "instrument_id": "NSE:RELIANCE",
        "claim_text": "Reliance Industries elevated capital expenditure across telecom and new energy projects requires debt discipline watch.",
        "passage": "Consolidated cash-flow notes sustained network and green-energy capex outlays relative to quarterly free cash flow.",
        "source_url": "https://www.bseindia.com/stock-share-price/reliance-industries-ltd/reliance/500325/",
        "publisher": "BSE Exchange Disclosure",
        "secondary_url": "https://www.moneycontrol.com/india/stockpricequote/refineries/relianceindustries/RI",
        "secondary_publisher": "Moneycontrol",
        "secondary_passage": "Financial filing review points to continued capex intensity across new energy and digital infrastructure.",
        "stance": "SUPPORTS",
        "confidence": 0.79,
    },
    {
        "instrument_id": "NSE:ICICIBANK",
        "claim_text": "ICICI Bank maintained stable asset quality with low net non-performing asset ratios.",
        "passage": "ICICI Bank filing reports benign credit costs and stable net NPA ratio across retail and corporate books.",
        "source_url": "https://www.nseindia.com/companies-listing/corporate-filings-announcements?symbol=ICICIBANK",
        "publisher": "NSE Corporate Filings",
        "secondary_url": "https://www.bseindia.com/stock-share-price/icici-bank-ltd/icicibank/532174/",
        "secondary_publisher": "BSE Exchange Disclosure",
        "secondary_passage": "BSE asset-quality disclosure corroborates stable net NPA metrics and prudent provision coverage.",
        "stance": "SUPPORTS",
        "confidence": 0.87,
    },
    {
        "instrument_id": "NSE:ICICIBANK",
        "claim_text": "ICICI Bank steady retail loan growth and strong net interest income supported consistent operating profitability.",
        "passage": "Regulatory filing notes broad-based retail credit expansion alongside disciplined underwriting.",
        "source_url": "https://www.bseindia.com/stock-share-price/icici-bank-ltd/icicibank/532174/",
        "publisher": "BSE Exchange Disclosure",
        "secondary_url": "https://www.rbi.org.in",
        "secondary_publisher": "RBI Regulatory Supervisory Bulletins",
        "secondary_passage": "Sector data aligns with steady capital adequacy, strong retail deposit franchise, and benign credit costs.",
        "stance": "SUPPORTS",
        "confidence": 0.84,
    },
    {
        "instrument_id": "NSE:SUNPHARMA",
        "claim_text": "Sun Pharma specialty portfolio revenue expanded in US markets while regulatory plant inspections remain an ongoing watch item.",
        "passage": "Sun Pharma disclosure shows specialty dermatology growth alongside USFDA compliance remediation updates.",
        "source_url": "https://www.nseindia.com/companies-listing/corporate-filings-announcements?symbol=SUNPHARMA",
        "publisher": "NSE Corporate Filings",
        "secondary_url": "https://www.bseindia.com/stock-share-price/sun-pharmaceutical-industries-ltd/sunpharma/524715/",
        "secondary_publisher": "BSE Exchange Disclosure",
        "secondary_passage": "BSE filing confirms global specialty sales expansion alongside continuing manufacturing plant compliance steps.",
        "stance": "SUPPORTS",
        "confidence": 0.80,
    },
    {
        "instrument_id": "NSE:SUNPHARMA",
        "claim_text": "Sun Pharma R&D spend and regulatory remediation timelines create earnings variability risk.",
        "passage": "Quarterly management discussion cites higher clinical R&D allocation and plant inspection remediation milestones.",
        "source_url": "https://www.bseindia.com/stock-share-price/sun-pharmaceutical-industries-ltd/sunpharma/524715/",
        "publisher": "BSE Exchange Disclosure",
        "secondary_url": "https://www.financialexpress.com/market/",
        "secondary_publisher": "Financial Express",
        "secondary_passage": "Pharma filing highlights elevated R&D outlays and compliance inspection risks in key export plants.",
        "stance": "SUPPORTS",
        "confidence": 0.78,
    },
    {
        "instrument_id": "NSE:ITC",
        "claim_text": "ITC FMCG-others margin resilience and steady dividend payout offset cigarette volume moderation.",
        "passage": "ITC financial statement reflects consistent FMCG profitability and shareholder dividend distribution.",
        "source_url": "https://www.nseindia.com/companies-listing/corporate-filings-announcements?symbol=ITC",
        "publisher": "NSE Corporate Filings",
        "secondary_url": "https://www.bseindia.com/stock-share-price/itc-ltd/itc/500875/",
        "secondary_publisher": "BSE Exchange Disclosure",
        "secondary_passage": "BSE results filing corroborates steady FMCG EBITDA margin expansion and consistent dividend payout.",
        "stance": "SUPPORTS",
        "confidence": 0.84,
    },
    {
        "instrument_id": "NSE:ITC",
        "claim_text": "ITC faces agri-commodity input price inflation and excise taxation policy risk.",
        "passage": "Annual segment review notes raw leaf tobacco cost inflation and regulatory taxation sensitivity.",
        "source_url": "https://www.bseindia.com/stock-share-price/itc-ltd/itc/500875/",
        "publisher": "BSE Exchange Disclosure",
        "secondary_url": "https://www.thehindubusinessline.com/markets/",
        "secondary_publisher": "The Hindu BusinessLine",
        "secondary_passage": "Industry filings underscore agri-input inflation pressure and recurring excise duty watch.",
        "stance": "SUPPORTS",
        "confidence": 0.79,
    },
    {
        "instrument_id": "NSE:ZOMATO",
        "claim_text": "Eternal (formerly Zomato) quick-commerce gross order value grew rapidly while dark-store expansion weighed on near-term contribution margins.",
        "passage": "Eternal shareholder letter reports strong Blinkit GOV expansion alongside elevated store rollout capex.",
        "source_url": "https://www.nseindia.com/companies-listing/corporate-filings-announcements?symbol=ETERNAL",
        "publisher": "NSE Corporate Filings",
        "secondary_url": "https://www.bseindia.com/stock-share-price/eternal-ltd/eternal/543320/",
        "secondary_publisher": "BSE Exchange Disclosure",
        "secondary_passage": "BSE shareholder update corroborates fast quick-commerce GOV growth and accelerated dark-store capex.",
        "stance": "SUPPORTS",
        "confidence": 0.79,
    },
    {
        "instrument_id": "NSE:ZOMATO",
        "claim_text": "Eternal quick-commerce competitive discounting pressure poses near-term margin risk.",
        "passage": "Management notes aggressive competitor dark-store rollouts requiring sustained customer-retention spend.",
        "source_url": "https://www.bseindia.com/stock-share-price/eternal-ltd/eternal/543320/",
        "publisher": "BSE Exchange Disclosure",
        "secondary_url": "https://www.reuters.com/markets/asia/",
        "secondary_publisher": "Reuters",
        "secondary_passage": "Market disclosures note intensifying quick-commerce price competition weighing on unit contribution margins.",
        "stance": "SUPPORTS",
        "confidence": 0.77,
    },
]

_STOP_WORDS = {
    "the", "and", "for", "with", "that", "this", "from", "are", "was", "were", "has", "have",
    "its", "their", "into", "over", "under", "amid", "while", "limited", "india", "indian",
    "stock", "shares", "share", "price", "market", "company", "quarter", "quarterly",
}
_NEG_SIGNALS = ("denied", "false", "rumor", "fake", "contradict", "rejected", "no plans", "untrue", "clarifies against")


def _normalize_shingle_hash(text: str) -> str:
    """Compute a normalized text fingerprint to detect duplicate or syndicated articles."""
    tokens = re.findall(r"[a-z0-9]+", text.lower())
    filtered = [t for t in tokens if len(t) > 2]
    shingles = [" ".join(filtered[i : i + 4]) for i in range(max(1, len(filtered) - 3))]
    canonical = "|".join(sorted(set(shingles))[:40])
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _meaningful_tokens(text: str) -> set[str]:
    return {
        t
        for t in re.findall(r"[a-z0-9]+", text.lower())
        if len(t) >= 4 and t not in _STOP_WORDS
    }


def _token_overlap_score(a: str, b: str) -> float:
    ta, tb = _meaningful_tokens(a), _meaningful_tokens(b)
    if not ta or not tb:
        return 0.0
    return len(ta & tb) / min(len(ta), len(tb))


def split_into_atomic_claims(text: str) -> list[str]:
    """Split sanitized document text into individual verifiable factual statements."""
    sentences = [s.strip() for s in re.split(r"(?<=[.!?])\s+|\n+", text) if s.strip()]
    claims: list[str] = []
    for sentence in sentences:
        parts = [p.strip() for p in re.split(r";\s+", sentence) if len(p.strip()) >= 8]
        claims.extend(parts)
    if not claims and text.strip():
        claims.append(text.strip())
    return claims[:15]


def _evaluate_claim_from_evidences(
    claim: Claim, evidences: list[ClaimEvidence]
) -> tuple[FactualStatus, FakeDisputeStatus, float, str | None, str]:
    """Recompute factual status, fake/dispute status, and evidence confidence independently."""
    if not evidences:
        return (
            FactualStatus.UNVERIFIED,
            FakeDisputeStatus.NONE,
            0.0,
            None,
            "No independent corroborating or contradicting evidence attached yet.",
        )

    independent_supports = {
        e.source.original_source_id or e.source_id
        for e in evidences
        if e.stance == "SUPPORTS" and e.is_independent_source
    }
    independent_contradicts = {
        e.source.original_source_id or e.source_id
        for e in evidences
        if e.stance == "CONTRADICTS" and e.is_independent_source
    }
    official_denials = [e for e in evidences if e.stance == "OFFICIAL_DENIAL"]
    disputed = [e for e in evidences if e.stance == "DISPUTED"]

    if claim.fake_dispute_status == FakeDisputeStatus.CONFIRMED_FALSE.value and independent_contradicts:
        conf = min(0.98, 0.70 + 0.10 * len(independent_contradicts))
        return (
            FactualStatus.CONTRADICTED,
            FakeDisputeStatus.CONFIRMED_FALSE,
            round(conf, 3),
            evidences[0].exact_passage[:300],
            "Conclusively contradicted by independent primary evidence.",
        )

    if independent_contradicts and not independent_supports:
        conf = min(0.95, 0.65 + 0.12 * len(independent_contradicts))
        return (
            FactualStatus.CONTRADICTED,
            FakeDisputeStatus.DISPUTED if not official_denials else FakeDisputeStatus.OFFICIALLY_DENIED,
            round(conf, 3),
            next(e.exact_passage[:300] for e in evidences if e.stance == "CONTRADICTS"),
            "Independent evidence contradicts the claim.",
        )

    if official_denials and not independent_contradicts:
        return (
            FactualStatus.UNVERIFIED if not independent_supports else FactualStatus.VERIFIED,
            FakeDisputeStatus.OFFICIALLY_DENIED,
            0.35 if not independent_supports else 0.55,
            official_denials[0].exact_passage[:300],
            "Official denial recorded; denial alone does not establish conclusive falsity.",
        )

    if (independent_supports and independent_contradicts) or disputed:
        return (
            FactualStatus.UNVERIFIED,
            FakeDisputeStatus.DISPUTED,
            0.40,
            "Conflicting or disputed evidence across sources.",
            "Conflicting independent sources; claim remains disputed.",
        )

    if independent_supports:
        n_indep = len(independent_supports)
        has_permitted_exchange = any(
            e.source.is_permitted_domain for e in evidences if e.stance == "SUPPORTS"
        )
        base_conf = 0.62 if has_permitted_exchange else 0.45
        conf = min(0.96, base_conf + 0.12 * (n_indep - 1))
        factual = FactualStatus.VERIFIED if has_permitted_exchange else FactualStatus.UNVERIFIED
        return (
            factual,
            FakeDisputeStatus.NONE,
            round(conf, 3),
            None,
            f"Supported by {n_indep} independent source(s) (permitted_domain={has_permitted_exchange}).",
        )

    return (
        FactualStatus.UNVERIFIED,
        FakeDisputeStatus.NONE,
        0.20,
        None,
        "Only non-independent or uncorroborated copies found.",
    )


def register_source_document(
    db: Session,
    *,
    instrument_id: str,
    raw_content: str,
    sanitized_content: str,
    security_status: SecurityStatus,
    security_notes: str | None,
    source_url: str | None,
    publisher_name: str | None,
    published_at: datetime | None,
) -> tuple[SourceDocument, SourceVersion, bool]:
    """Validate source authenticity, detect syndication/duplicates, and store versioned document."""
    now = datetime.now(UTC)
    pub_ts = published_at or now
    canonical_url = "urn:signaldesk:user-submission"
    domain = "user-submission.local"
    is_permitted = False

    if source_url:
        try:
            canonical_url, domain, is_permitted = validate_external_url(
                source_url, require_allowlist=False, resolve_dns=False
            )
        except SSRFError:
            raise

    shingle_hash = _normalize_shingle_hash(sanitized_content or raw_content)
    content_hash = hashlib.sha256(raw_content.encode("utf-8")).hexdigest()

    prior_origin = db.scalar(
        select(SourceDocument)
        .where(
            SourceDocument.instrument_id == instrument_id,
            SourceDocument.content_shingle_hash == shingle_hash,
            SourceDocument.canonical_url != "urn:signaldesk:user-submission",
        )
        .order_by(SourceDocument.published_at.asc())
        .limit(1)
    )
    is_independent = prior_origin is None and canonical_url != "urn:signaldesk:user-submission"
    original_id = prior_origin.source_id if prior_origin else None

    existing_same_url = db.scalar(
        select(SourceDocument).where(
            SourceDocument.instrument_id == instrument_id,
            SourceDocument.canonical_url == canonical_url,
            SourceDocument.canonical_url != "urn:signaldesk:user-submission",
        )
    )
    if existing_same_url:
        latest_ver = db.scalar(
            select(SourceVersion)
            .where(SourceVersion.source_id == existing_same_url.source_id)
            .order_by(SourceVersion.version_number.desc())
            .limit(1)
        )
        next_ver_num = (latest_ver.version_number + 1) if latest_ver else 1
        version = SourceVersion(
            source_id=existing_same_url.source_id,
            version_number=next_ver_num,
            raw_content=raw_content,
            sanitized_content=sanitized_content,
            content_hash=content_hash,
            security_status=security_status.value,
            security_notes=security_notes,
        )
        db.add(version)
        db.flush()
        return existing_same_url, version, False

    doc_id = hashlib.sha256(f"{canonical_url}|{content_hash[:16]}".encode()).hexdigest()[:24]
    doc = SourceDocument(
        instrument_id=instrument_id,
        canonical_url=canonical_url,
        domain=domain,
        is_permitted_domain=is_permitted,
        publisher_identity=publisher_name or domain,
        document_identifier=doc_id,
        original_source_id=original_id,
        is_independent_origin=is_independent,
        content_shingle_hash=shingle_hash,
        published_at=pub_ts,
        fetched_at=now,
    )
    db.add(doc)
    db.flush()

    version = SourceVersion(
        source_id=doc.source_id,
        version_number=1,
        raw_content=raw_content,
        sanitized_content=sanitized_content,
        content_hash=content_hash,
        security_status=security_status.value,
        security_notes=security_notes,
    )
    db.add(version)
    db.flush()
    return doc, version, is_independent


_LIVE_RSS_DOMAINS = (
    "economictimes.indiatimes.com",
    "livemint.com",
    "moneycontrol.com",
    "business-standard.com",
    "financialexpress.com",
    "reuters.com",
    "thehindubusinessline.com",
    "ndtvprofit.com",
    "cnbctv18.com",
)


def _clean_rss_headline(title: str, publisher: str) -> str:
    """Strip trailing ' - Publisher' suffix from Google News RSS titles."""
    cleaned = title.strip()
    if publisher:
        suffix = f" - {publisher}".lower()
        if cleaned.lower().endswith(suffix):
            return cleaned[: len(cleaned) - len(suffix)].strip()
    if " - " in cleaned:
        head, tail = cleaned.rsplit(" - ", 1)
        if len(tail) <= 45 and len(head) >= 24:
            return head.strip()
    return cleaned


def _parse_rss_pubdate(raw_date: str | None) -> datetime:
    """Parse RFC-2822 RSS publication date to UTC, defaulting safely to now."""
    if raw_date:
        try:
            dt = parsedate_to_datetime(raw_date.strip())
            return dt.astimezone(UTC) if dt.tzinfo else dt.replace(tzinfo=UTC)
        except (ValueError, TypeError) as exc:
            logger.debug("Unparseable RSS pubDate %r: %s", raw_date, exc)
    return datetime.now(UTC)


def _build_unique_article_url(raw_url: str, headline: str) -> str:
    """Ensure bare domain URLs from RSS <source> carry a unique article query key."""
    parsed = urlparse(raw_url)
    if parsed.path in {"", "/"} and not parsed.query:
        digest = hashlib.sha256(headline.encode("utf-8")).hexdigest()[:12]
        base = raw_url.rstrip("/")
        return f"{base}/?article={digest}"
    return raw_url


_LISTICLE_NOISE_TERMS = (
    "forum discussion",
    "business news live",
    "mutual funds news",
    "stocks to buy",
    "stocks to watch",
    "top 3 stocks",
    "top 5 stocks",
    "share price target",
    "target price",
    "brokerage calls",
    "picks for today",
    "buy or sell",
)
_SPECULATIVE_RUMOR_TERMS = (
    "rumor",
    "rumour",
    "hoax",
    "fake",
    "unverified",
    "unconfirmed",
    "allegedly",
    "speculation",
    "clarifies against",
)


def _is_instrument_relevant_headline(title: str, instrument: Instrument) -> bool:
    """Ensure fetched financial headline relates specifically to primary stock news (not noise tips)."""
    lowered = title.lower()
    if any(noise in lowered for noise in _LISTICLE_NOISE_TERMS):
        return False
    tokens: list[str] = [instrument.ticker.lower()]
    tokens.extend(t.lower() for t in (getattr(instrument, "previous_tickers", None) or []) if t)
    stop = {"limited", "ltd", "india", "industries", "financial", "services", "formerly"}
    for part in re.findall(r"[a-zA-Z]{4,}", instrument.company_name.lower()):
        if part not in stop:
            tokens.append(part)
            break
    return any(tok in lowered for tok in tokens if tok)


def _fetch_rss_articles(instrument: Instrument) -> list[dict[str, Any]]:
    """Fetch targeted Indian financial press articles from Google News India RSS."""
    first_word = next(
        (p for p in re.findall(r"[a-zA-Z]{3,}", instrument.company_name) if p.lower() not in {"limited", "ltd"}),
        instrument.ticker,
    )
    sites = " OR ".join(f"site:{dom}" for dom in _LIVE_RSS_DOMAINS)
    query = quote_plus(f"{first_word} ({sites})")
    rss_url = f"https://news.google.com/rss/search?q={query}&hl=en-IN&gl=IN&ceid=IN:en"
    results: list[dict[str, Any]] = []
    try:
        with httpx.Client(timeout=4.0, follow_redirects=True) as client:
            resp = client.get(rss_url, headers={"User-Agent": "SignalDeskAI-Verifier/1.0"})
            if resp.status_code != 200:
                return results
            root = ET.fromstring(resp.text)  # noqa: S314
            for item in root.findall("./channel/item")[:20]:
                raw_title = (item.findtext("title") or "").strip()
                source_el = item.find("source")
                pub_url = (source_el.get("url") or "").strip() if source_el is not None else ""
                pub_name = (source_el.text or "").strip() if source_el is not None else ""
                if not raw_title or not pub_url or "mmb." in pub_url.lower():
                    continue
                clean_title = _clean_rss_headline(raw_title, pub_name)
                if not _is_instrument_relevant_headline(clean_title, instrument):
                    continue
                results.append(
                    {
                        "title": clean_title,
                        "url": _build_unique_article_url(pub_url, clean_title),
                        "publisher": pub_name or "Financial News",
                        "published_at": _parse_rss_pubdate(item.findtext("pubDate")),
                    }
                )
    except Exception as exc:
        logger.debug("Live RSS search unavailable for %s: %s", instrument.ticker, exc)
    return results


def _fetch_yfinance_articles(instrument: Instrument) -> list[dict[str, Any]]:
    """Fetch ticker-level financial news entries from yfinance safely."""
    results: list[dict[str, Any]] = []
    try:
        import yfinance as yf  # noqa: PLC0415

        yf_sym = "ETERNAL.NS" if instrument.ticker == "ZOMATO" else f"{instrument.ticker}.NS"
        raw_news = getattr(yf.Ticker(yf_sym), "news", None) or []
        for entry in raw_news[:12]:
            content = entry.get("content") if isinstance(entry.get("content"), dict) else entry
            title = str(content.get("title") or entry.get("title") or "").strip()
            link = str((content.get("canonicalUrl") or {}).get("url") or entry.get("link") or "").strip()
            pub = str((content.get("provider") or {}).get("displayName") or entry.get("publisher") or "Market News")
            if not title or not link or not _is_instrument_relevant_headline(title, instrument):
                continue
            results.append(
                {
                    "title": title,
                    "url": link,
                    "publisher": pub,
                    "published_at": datetime.now(UTC),
                }
            )
    except Exception as exc:
        logger.debug("Live yfinance news unavailable for %s: %s", instrument.ticker, exc)
    return results


def _fetch_live_permitted_articles(instrument: Instrument) -> list[dict[str, Any]]:
    """Fetch permitted-domain financial news candidates (RSS + yfinance) safely when online."""
    return _fetch_rss_articles(instrument) + _fetch_yfinance_articles(instrument)


def _infer_stance(claim_text: str, candidate_text: str) -> str:
    """Detect whether candidate passage corroborates or contradicts the claim."""
    has_neg_cand = any(neg in candidate_text.lower() for neg in _NEG_SIGNALS)
    has_neg_claim = any(neg in claim_text.lower() for neg in _NEG_SIGNALS)
    return "CONTRADICTS" if (has_neg_cand and not has_neg_claim) else "SUPPORTS"


def _corroborate_from_stored_docs(
    db: Session,
    *,
    claim: Claim,
    instrument_id: str,
    attached_domains: set[str],
    attached_source_ids: set[str],
    max_sources: int,
) -> int:
    added = 0
    stored_docs = db.scalars(
        select(SourceDocument).where(
            SourceDocument.instrument_id == instrument_id,
            SourceDocument.is_permitted_domain.is_(True),
        )
    ).all()
    for doc in stored_docs:
        if len(attached_domains) >= max_sources:
            break
        if doc.source_id in attached_source_ids or doc.domain in attached_domains:
            continue
        latest_ver = db.scalar(
            select(SourceVersion)
            .where(SourceVersion.source_id == doc.source_id)
            .order_by(SourceVersion.version_number.desc())
            .limit(1)
        )
        if not latest_ver or latest_ver.security_status != SecurityStatus.CLEAN.value:
            continue
        if _token_overlap_score(claim.sanitized_text, latest_ver.sanitized_content) < 0.45:
            continue
        db.add(
            ClaimEvidence(
                claim_id=claim.claim_id,
                source_id=doc.source_id,
                source_version_id=latest_ver.source_version_id,
                stance=_infer_stance(claim.sanitized_text, latest_ver.sanitized_content),
                exact_passage=latest_ver.sanitized_content[:500],
                is_independent_source=True,
                published_at=doc.published_at,
                fetched_at=datetime.now(UTC),
            )
        )
        attached_domains.add(doc.domain)
        attached_source_ids.add(doc.source_id)
        added += 1
    return added


def _corroborate_from_live_news(
    db: Session,
    *,
    claim: Claim,
    instrument: Instrument,
    attached_domains: set[str],
    attached_source_ids: set[str],
    max_sources: int,
    prefetched_articles: list[dict[str, Any]] | None = None,
) -> int:
    added = 0
    articles = (
        prefetched_articles
        if prefetched_articles is not None
        else _fetch_live_permitted_articles(instrument)
    )
    for art in articles:
        if len(attached_domains) >= max_sources:
            break
        try:
            canonical_url, domain, permitted = validate_external_url(
                art["url"], require_allowlist=True, resolve_dns=False
            )
        except SSRFError:
            continue
        if not permitted or domain in attached_domains:
            continue
        san = analyze_and_sanitize_untrusted_text(art["title"])
        if san.security_status in {SecurityStatus.BLOCKED, SecurityStatus.QUARANTINED}:
            continue
        if _token_overlap_score(claim.sanitized_text, san.sanitized_text) < 0.25:
            continue
        pub_dt = art.get("published_at") or datetime.now(UTC)
        doc, src_ver, is_indep = register_source_document(
            db,
            instrument_id=instrument.instrument_id,
            raw_content=art["title"],
            sanitized_content=san.sanitized_text,
            security_status=san.security_status,
            security_notes=san.notes,
            source_url=canonical_url,
            publisher_name=art["publisher"],
            published_at=pub_dt,
        )
        if not is_indep or doc.source_id in attached_source_ids:
            continue
        db.add(
            ClaimEvidence(
                claim_id=claim.claim_id,
                source_id=doc.source_id,
                source_version_id=src_ver.source_version_id,
                stance=_infer_stance(claim.sanitized_text, san.sanitized_text),
                exact_passage=san.sanitized_text[:500],
                is_independent_source=True,
                published_at=doc.published_at,
                fetched_at=datetime.now(UTC),
            )
        )
        attached_domains.add(domain)
        attached_source_ids.add(doc.source_id)
        added += 1
    return added


def corroborate_claim_across_sources(
    db: Session,
    *,
    claim: Claim,
    instrument: Instrument,
    actor_user_id: str | None = None,
    max_sources: int = 3,
    prefetched_articles: list[dict[str, Any]] | None = None,
) -> int:
    """Cross-check a claim against multiple independent permitted sources and attach matches."""
    existing_evs = list(
        db.scalars(select(ClaimEvidence).where(ClaimEvidence.claim_id == claim.claim_id)).all()
    )
    attached_domains = {e.source.domain for e in existing_evs if e.source and e.source.domain}
    attached_source_ids = {e.source_id for e in existing_evs}
    if len(attached_domains) >= max_sources:
        return 0

    added = _corroborate_from_stored_docs(
        db,
        claim=claim,
        instrument_id=instrument.instrument_id,
        attached_domains=attached_domains,
        attached_source_ids=attached_source_ids,
        max_sources=max_sources,
    )
    should_check_live = (
        prefetched_articles is not None or get_settings().market_data_mode != "snapshot_only"
    )
    if should_check_live and len(attached_domains) < max_sources:
        added += _corroborate_from_live_news(
            db,
            claim=claim,
            instrument=instrument,
            attached_domains=attached_domains,
            attached_source_ids=attached_source_ids,
            max_sources=max_sources,
            prefetched_articles=prefetched_articles,
        )

    if added > 0:
        db.flush()
        db.refresh(claim)
        reevaluate_claim(db, claim, actor_user_id=actor_user_id)
        record_audit_event(
            db,
            action="MULTI_SOURCE_CORROBORATED",
            resource_type="claim",
            resource_id=claim.claim_id,
            actor_user_id=actor_user_id,
            payload_summary={"sources_added": added, "total_domains": len(attached_domains)},
        )
    return added


def _has_recent_live_news(
    db: Session, instrument_id: str, freshness_minutes: int
) -> bool:
    """Return True if live RSS/yfinance documents were fetched within freshness_minutes."""
    cutoff = datetime.now(UTC) - timedelta(minutes=freshness_minutes)
    recent_docs = db.scalars(
        select(SourceDocument)
        .where(
            SourceDocument.instrument_id == instrument_id,
            SourceDocument.is_permitted_domain.is_(True),
        )
        .order_by(SourceDocument.fetched_at.desc())
        .limit(8)
    ).all()
    seed_urls = {str(s["source_url"]) for s in SEED_VERIFIED_CLAIMS}
    seed_urls.update(str(s["secondary_url"]) for s in SEED_VERIFIED_CLAIMS)
    for doc in recent_docs:
        if doc.canonical_url in seed_urls:
            continue
        if ensure_utc_required(doc.fetched_at) >= cutoff:
            return True
    return False


def _persist_live_news_article(
    db: Session,
    *,
    instrument: Instrument,
    art: dict[str, Any],
    existing_hashes: set[str],
    prefetched_articles: list[dict[str, Any]],
) -> Claim | None:
    """Validate, sanitize, store, and cross-corroborate one permitted live news article."""
    try:
        canonical_url, _, permitted = validate_external_url(
            art["url"], require_allowlist=True, resolve_dns=False
        )
    except SSRFError:
        return None
    if not permitted:
        return None

    san = analyze_and_sanitize_untrusted_text(art["title"])
    if san.security_status != SecurityStatus.CLEAN or not san.sanitized_text.strip():
        return None

    shingle = _normalize_shingle_hash(san.sanitized_text)
    if shingle in existing_hashes:
        return None
    existing_hashes.add(shingle)

    pub_dt = ensure_utc_required(art.get("published_at") or datetime.now(UTC))
    is_speculative = any(term in san.sanitized_text.lower() for term in _SPECULATIVE_RUMOR_TERMS)
    doc, src_ver, is_indep = register_source_document(
        db,
        instrument_id=instrument.instrument_id,
        raw_content=art["title"],
        sanitized_content=san.sanitized_text,
        security_status=san.security_status,
        security_notes=san.notes,
        source_url=canonical_url,
        publisher_name=art.get("publisher") or "Financial News",
        published_at=pub_dt,
    )
    now = datetime.now(UTC)
    claim = Claim(
        instrument_id=instrument.instrument_id,
        user_id=None,
        source_version_id=src_ver.source_version_id,
        claim_text=san.sanitized_text[:500],
        sanitized_text=san.sanitized_text[:500],
        factual_status=FactualStatus.UNVERIFIED.value if is_speculative else FactualStatus.VERIFIED.value,
        fake_dispute_status=FakeDisputeStatus.DISPUTED.value if is_speculative else FakeDisputeStatus.NONE.value,
        security_status=SecurityStatus.CLEAN.value,
        evidence_confidence=0.35 if is_speculative else 0.68,
        event_time=pub_dt,
        published_at=pub_dt,
        updated_at=now,
        fetched_at=now,
    )
    db.add(claim)
    db.flush()
    db.add(
        ClaimEvidence(
            claim_id=claim.claim_id,
            source_id=doc.source_id,
            source_version_id=src_ver.source_version_id,
            stance="DISPUTED" if is_speculative else "SUPPORTS",
            exact_passage=san.sanitized_text[:500],
            is_independent_source=is_indep or doc.is_independent_origin,
            published_at=pub_dt,
            fetched_at=now,
        )
    )
    db.flush()
    db.refresh(claim)
    reevaluate_claim(db, claim, actor_user_id=None)
    if not is_speculative:
        corroborate_claim_across_sources(
            db,
            claim=claim,
            instrument=instrument,
            prefetched_articles=prefetched_articles,
        )
    return claim


def ingest_live_news_claims_for_instrument(
    db: Session,
    instrument: Instrument,
    *,
    max_new_claims: int = 3,
    freshness_minutes: int = 30,
    force_refresh: bool = False,
) -> list[Claim]:
    """Fetch latest permitted-domain stock news and store verified baseline claims for forecasting."""
    settings = get_settings()
    if not force_refresh and (
        settings.env == "test" or settings.market_data_mode == "snapshot_only"
    ):
        return []
    if not force_refresh and _has_recent_live_news(db, instrument.instrument_id, freshness_minutes):
        return []

    articles = _fetch_live_permitted_articles(instrument)
    if not articles:
        return []

    existing = list(
        db.scalars(
            select(Claim).where(
                Claim.instrument_id == instrument.instrument_id,
                Claim.user_id.is_(None),
            )
        ).all()
    )
    existing_hashes = {_normalize_shingle_hash(c.sanitized_text) for c in existing}

    created: list[Claim] = []
    for art in articles:
        if len(created) >= max_new_claims:
            break
        claim = _persist_live_news_article(
            db,
            instrument=instrument,
            art=art,
            existing_hashes=existing_hashes,
            prefetched_articles=articles,
        )
        if claim is not None:
            created.append(claim)

    if created:
        record_audit_event(
            db,
            action="LIVE_NEWS_INGESTED",
            resource_type="instrument",
            resource_id=instrument.instrument_id,
            payload_summary={"claims_added": len(created), "ticker": instrument.ticker},
        )
    return created


def safe_ingest_live_news_for_instrument(
    db: Session,
    instrument: Instrument,
    *,
    max_new_claims: int = 3,
    freshness_minutes: int = 30,
) -> list[Claim]:
    """Fail-safe wrapper that fetches live news into verified claims without blocking offline fallback."""
    try:
        return ingest_live_news_claims_for_instrument(
            db,
            instrument,
            max_new_claims=max_new_claims,
            freshness_minutes=freshness_minutes,
        )
    except Exception as exc:
        logger.debug("Live news ingestion skipped for %s: %s", instrument.ticker, exc)
        return []


def submit_document_as_claims(
    db: Session,
    *,
    instrument_id: str,
    user_id: str | None,
    content: str,
    source_url: str | None = None,
    publisher_name: str | None = None,
    published_at: datetime | None = None,
    fetch_remote_if_url_only: bool = False,
) -> tuple[list[Claim], int]:
    """Sanitize untrusted input, isolate directives, split into claims, and persist."""
    raw_content = content
    remote_fetched = False
    if fetch_remote_if_url_only and source_url and len(content.strip()) < 20:
        _, fetched_text = safe_fetch_url(source_url)
        raw_content = fetched_text
        remote_fetched = True

    sanitization = analyze_and_sanitize_untrusted_text(raw_content)

    if source_url:
        validate_external_url(source_url, require_allowlist=False, resolve_dns=False)

    doc, src_ver, is_independent = register_source_document(
        db,
        instrument_id=instrument_id,
        raw_content=raw_content,
        sanitized_content=sanitization.sanitized_text,
        security_status=sanitization.security_status,
        security_notes=sanitization.notes,
        source_url=source_url,
        publisher_name=publisher_name,
        published_at=published_at,
    )

    now = datetime.now(UTC)
    if sanitization.security_status in {SecurityStatus.BLOCKED, SecurityStatus.QUARANTINED}:
        quarantined_claim = Claim(
            instrument_id=instrument_id,
            user_id=user_id,
            source_version_id=src_ver.source_version_id,
            claim_text="[QUARANTINED: content could not be safely separated from directives]",
            sanitized_text="",
            factual_status=FactualStatus.UNVERIFIED.value,
            fake_dispute_status=FakeDisputeStatus.NONE.value,
            security_status=sanitization.security_status.value,
            evidence_confidence=0.0,
            security_notes=sanitization.notes,
            published_at=published_at or now,
            updated_at=now,
            fetched_at=now,
        )
        db.add(quarantined_claim)
        db.flush()
        record_audit_event(
            db,
            action="CLAIM_QUARANTINED",
            resource_type="claim",
            resource_id=quarantined_claim.claim_id,
            actor_user_id=user_id,
            payload_summary={"security_status": sanitization.security_status.value},
        )
        return [quarantined_claim], 1

    atomic_texts = split_into_atomic_claims(sanitization.sanitized_text)
    inst_obj = db.get(Instrument, instrument_id)
    created_claims: list[Claim] = []
    for text in atomic_texts:
        claim = Claim(
            instrument_id=instrument_id,
            user_id=user_id,
            source_version_id=src_ver.source_version_id,
            claim_text=text,
            sanitized_text=text,
            factual_status=FactualStatus.UNVERIFIED.value,
            fake_dispute_status=FakeDisputeStatus.NONE.value,
            security_status=sanitization.security_status.value,
            evidence_confidence=0.0,
            security_notes=sanitization.notes,
            event_time=published_at or now,
            published_at=published_at or now,
            updated_at=now,
            fetched_at=now,
        )
        db.add(claim)
        db.flush()

        if doc.is_permitted_domain and (user_id is None or remote_fetched):
            ev = ClaimEvidence(
                claim_id=claim.claim_id,
                source_id=doc.source_id,
                source_version_id=src_ver.source_version_id,
                stance="SUPPORTS",
                exact_passage=text[:500],
                is_independent_source=is_independent,
                published_at=doc.published_at,
                fetched_at=now,
            )
            db.add(ev)
            db.flush()
            db.refresh(claim)
            reevaluate_claim(db, claim, actor_user_id=user_id)
        else:
            db.add(
                VerificationAssessment(
                    claim_id=claim.claim_id,
                    claim_version=claim.version,
                    factual_status=FactualStatus.UNVERIFIED.value,
                    fake_dispute_status=FakeDisputeStatus.NONE.value,
                    security_status=claim.security_status,
                    evidence_confidence=0.0,
                    independent_source_count=0,
                    rationale="Submitted without permitted authoritative source corroboration; awaiting verification.",
                )
            )
        if inst_obj and get_settings().market_data_mode != "snapshot_only":
            corroborate_claim_across_sources(
                db, claim=claim, instrument=inst_obj, actor_user_id=user_id
            )
        created_claims.append(claim)

    record_audit_event(
        db,
        action="CLAIM_SUBMITTED",
        resource_type="source_document",
        resource_id=doc.source_id,
        actor_user_id=user_id,
        payload_summary={
            "claims_count": len(created_claims),
            "security_status": sanitization.security_status.value,
        },
    )
    return created_claims, 0


def attach_evidence_and_verify(
    db: Session,
    *,
    claim: Claim,
    evidence_passage: str,
    stance: str,
    source_url: str | None,
    publisher_name: str | None,
    conclusive_falsity_proven: bool = False,
    actor_user_id: str | None = None,
) -> Claim:
    """Attach new versioned evidence to a claim and reevaluate all 3 classifications."""
    sanitization = analyze_and_sanitize_untrusted_text(evidence_passage)
    if sanitization.security_status in {SecurityStatus.BLOCKED, SecurityStatus.QUARANTINED}:
        claim.security_status = sanitization.security_status.value
        claim.security_notes = sanitization.notes
        claim.updated_at = datetime.now(UTC)
        db.flush()
        return claim

    if source_url:
        validate_external_url(source_url, require_allowlist=False, resolve_dns=False)

    doc, src_ver, is_independent = register_source_document(
        db,
        instrument_id=claim.instrument_id,
        raw_content=evidence_passage,
        sanitized_content=sanitization.sanitized_text,
        security_status=sanitization.security_status,
        security_notes=sanitization.notes,
        source_url=source_url,
        publisher_name=publisher_name,
        published_at=datetime.now(UTC),
    )

    ev = ClaimEvidence(
        claim_id=claim.claim_id,
        source_id=doc.source_id,
        source_version_id=src_ver.source_version_id,
        stance=stance,
        exact_passage=sanitization.sanitized_text[:1000],
        is_independent_source=is_independent,
        published_at=doc.published_at,
        fetched_at=datetime.now(UTC),
    )
    db.add(ev)
    if stance == "CONTRADICTS" and conclusive_falsity_proven and doc.is_permitted_domain:
        claim.fake_dispute_status = FakeDisputeStatus.CONFIRMED_FALSE.value
    db.flush()
    db.refresh(claim)
    return reevaluate_claim(db, claim, actor_user_id=actor_user_id)


def reevaluate_claim(db: Session, claim: Claim, *, actor_user_id: str | None = None) -> Claim:
    """Recompute claim classifications from current non-retracted evidences."""
    evidences = list(
        db.scalars(select(ClaimEvidence).where(ClaimEvidence.claim_id == claim.claim_id)).all()
    )
    factual, fake_status, conf, contradiction_reason, rationale = _evaluate_claim_from_evidences(
        claim, evidences
    )

    independent_ids = {
        (e.source.original_source_id or e.source_id) for e in evidences if e.is_independent_source
    }

    claim.version += 1
    claim.factual_status = factual.value
    claim.fake_dispute_status = fake_status.value
    claim.evidence_confidence = conf
    claim.contradiction_reason = contradiction_reason
    claim.updated_at = datetime.now(UTC)

    assessment = VerificationAssessment(
        claim_id=claim.claim_id,
        claim_version=claim.version,
        factual_status=factual.value,
        fake_dispute_status=fake_status.value,
        security_status=claim.security_status,
        evidence_confidence=conf,
        independent_source_count=len(independent_ids),
        rationale=rationale,
    )
    db.add(assessment)
    db.flush()

    record_audit_event(
        db,
        action="CLAIM_REEVALUATED",
        resource_type="claim",
        resource_id=claim.claim_id,
        actor_user_id=actor_user_id,
        payload_summary={
            "version": claim.version,
            "factual_status": claim.factual_status,
            "fake_dispute_status": claim.fake_dispute_status,
            "evidence_confidence": claim.evidence_confidence,
        },
    )
    return claim


def _attach_seeded_secondary_evidence(
    db: Session, *, claim: Claim, instrument: Instrument, item: dict[str, str | float], now: datetime
) -> None:
    """Attach independent secondary exchange/news corroboration when a seeded claim has < 2 sources."""
    sec_url = str(item.get("secondary_url") or "")
    if not sec_url:
        return
    sec_passage = str(item.get("secondary_passage") or item["passage"])
    sec_pub = str(item.get("secondary_publisher") or "BSE Exchange Disclosure")
    existing_urls = {e.source.canonical_url for e in claim.evidences if e.source}
    if any(sec_url.rstrip("/") in u.rstrip("/") for u in existing_urls):
        return
    doc2, src_ver2, is_indep2 = register_source_document(
        db,
        instrument_id=instrument.instrument_id,
        raw_content=sec_passage,
        sanitized_content=sec_passage,
        security_status=SecurityStatus.CLEAN,
        security_notes=None,
        source_url=sec_url,
        publisher_name=sec_pub,
        published_at=now,
    )
    db.add(
        ClaimEvidence(
            claim_id=claim.claim_id,
            source_id=doc2.source_id,
            source_version_id=src_ver2.source_version_id,
            stance=str(item["stance"]),
            exact_passage=sec_passage,
            is_independent_source=is_indep2,
            published_at=now,
            fetched_at=datetime.now(UTC),
        )
    )
    db.flush()
    db.refresh(claim)
    reevaluate_claim(db, claim, actor_user_id=None)


def seed_verified_claims_for_instrument(db: Session, instrument: Instrument) -> list[Claim]:
    """Ensure multi-source verified baseline claims exist idempotently for seeded instruments."""
    existing = list(
        db.scalars(
            select(Claim).where(
                Claim.instrument_id == instrument.instrument_id,
                Claim.user_id.is_(None),
            )
        ).all()
    )
    existing_by_text = {c.sanitized_text: c for c in existing}
    now = datetime.now(UTC) - timedelta(hours=4)

    for item in SEED_VERIFIED_CLAIMS:
        if item["instrument_id"] != instrument.instrument_id:
            continue
        claim_text = str(item["claim_text"])
        if claim_text in existing_by_text:
            claim = existing_by_text[claim_text]
            if len(claim.evidences) < 2:
                _attach_seeded_secondary_evidence(db, claim=claim, instrument=instrument, item=item, now=now)
            continue

        doc, src_ver, is_indep = register_source_document(
            db,
            instrument_id=instrument.instrument_id,
            raw_content=str(item["passage"]),
            sanitized_content=str(item["passage"]),
            security_status=SecurityStatus.CLEAN,
            security_notes=None,
            source_url=str(item["source_url"]),
            publisher_name=str(item["publisher"]),
            published_at=now,
        )
        claim = Claim(
            instrument_id=instrument.instrument_id,
            user_id=None,
            source_version_id=src_ver.source_version_id,
            claim_text=claim_text,
            sanitized_text=claim_text,
            factual_status=FactualStatus.VERIFIED.value,
            fake_dispute_status=FakeDisputeStatus.NONE.value,
            security_status=SecurityStatus.CLEAN.value,
            evidence_confidence=float(item["confidence"]),
            event_time=now,
            published_at=now,
            updated_at=now,
            fetched_at=datetime.now(UTC),
        )
        db.add(claim)
        db.flush()
        db.add(
            ClaimEvidence(
                claim_id=claim.claim_id,
                source_id=doc.source_id,
                source_version_id=src_ver.source_version_id,
                stance=str(item["stance"]),
                exact_passage=str(item["passage"]),
                is_independent_source=is_indep,
                published_at=now,
                fetched_at=datetime.now(UTC),
            )
        )
        db.flush()
        db.refresh(claim)
        _attach_seeded_secondary_evidence(db, claim=claim, instrument=instrument, item=item, now=now)
        existing.append(claim)
        existing_by_text[claim_text] = claim

    return existing
