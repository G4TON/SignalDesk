# SignalDesk AI

Autonomous Indian stock research, anti-manipulation claim verification, multi-agent debate, deterministic forecasting, and educational paper-trading intelligence platform (`FastAPI` + `React` / `TypeScript`).

> **Educational & Paper-Trading Guardrail:** SignalDesk AI is strictly an educational research and paper-trading simulation platform. It does not execute real-money trades, connect to live brokerage execution accounts, or provide personalized SEBI-registered investment advice.

---

## 1. Challenge Vertical Selected

**PromptWaves — Problem Statement: Signal in the Noise** (*"Build an autonomous AI research desk that is right, sourced and hard to fool"* — Autonomous Financial Research, Anti-Manipulation Claim Verification & Educational Paper-Trading Intelligence for Indian Equities NSE/BSE).

Satisfies the eight core platform requirements:
1. Researches companies across verified Indian equity disclosures and market data.
2. Debates using four specialized agents (`BULL`, `BEAR`, `RISK`, and `JUDGE`).
3. Commits to probability-backed deterministic forecasts (`PRICE_RETURN` & `TOTAL_RETURN`).
4. Cites every claim with versioned, traceable evidence passages and independent source tracking.
5. Rejects prompt-injection, SSRF, and syndicated/fabricated claims.
6. Enforces portfolio risk limits (position size, sector concentration, liquidity, drawdown, slippage, taxes).
7. Explains findings in plain language for first-time investors.
8. Operates strictly inside educational and paper-trading guardrails.

---

## 2. Target User Persona

**First-time Indian retail equity investor** who:
- Wants transparent, jargon-free research on NSE/BSE stocks without manually reading dozens of exchange filings.
- Needs protection against unverified WhatsApp/social rumors, syndicated echo-chamber news, and hidden manipulation.
- Wants to test "what-if" scenarios and practice simulated paper trading safely with realistic brokerage, STT, spread, and liquidity constraints before risking real capital.

---

## 3. Problem Statement

First-time retail investors in India face three compounding challenges:
1. **Information overload & noise**: Hundreds of copied/syndicated articles repeat one unverified rumor as if it were dozens of independent confirmations.
2. **Untrustworthy AI summaries**: Standard LLM chatbots hallucinate financial numbers, blindly trust prompt-injected external documents, and mix user speculation with verified facts.
3. **Unrealistic paper trading**: Toy simulators ignore Indian delivery taxes (STT, stamp duty, GST), bid-ask spreads, market-impact slippage, partial fills, trading halts, and circuit limits.

---

## 4. Approach and Decision-Making Logic

- **Strict Baseline vs. Scenario Isolation**:
  - `BASELINE` forecasts, scanner rankings, and baseline paper portfolios ONLY use independently `VERIFIED`, `CLEAN`, non-disputed claims and immutable market snapshots.
  - `SCENARIO` runs anchor to an explicit `baseline_forecast_id` and `baseline_snapshot_id`, and isolate user-confirmed assumptions, hypothetical market shocks, and scenario portfolios so baseline truth is never contaminated.
- **Three-Axis Claim Classification**:
  - `factual_status`: `VERIFIED`, `CONTRADICTED`, `UNVERIFIED`, `USER_CONFIRMED`.
  - `fake_dispute_status`: `CONFIRMED_FALSE`, `OFFICIALLY_DENIED`, `DISPUTED`, `NONE` (an official company denial alone does not automatically prove conclusive falsity).
  - `security_status`: `CLEAN`, `INJECTION_DETECTED`, `QUARANTINED`, `BLOCKED`.
- **Two-Stage Double Confirmation**:
  - Confirmed-false or contradicted claims cannot be used in scenarios without Stage 1 evidence disclosure (`confirm-prepare`) followed by Stage 2 explicit acknowledgement with a fresh, single-use, time-bound, version-locked challenge token (`confirm-complete`).
- **Deterministic Financial Math**:
  - All returns, uncertainty intervals, transaction costs, signals, and paper-trade fills are computed deterministically in Python (`backend/app/services/forecast.py`, `scanner.py`, `signals.py`, `paper_trading.py`, `fees.py`). Models never invent numbers.

---

## 5. How the Solution Works

1. **Market Data Collection (`backend/app/services/market_data.py`)**: Resolves instruments strictly by ID, ISIN, or exact/previous ticker; captures immutable 19-field market snapshots; checks NSE trading hours/holidays/halts/circuits; marks fallback snapshots clearly (`is_cached_fallback=true`).
2. **Claim Ingestion & Verification (`backend/app/services/verification.py`)**: Validates external URLs against SSRF and private IP ranges, strips/quarantines prompt-injection directives, splits documents into atomic claims, detects syndicated duplicates via normalized shingle hashes, and evaluates independent sources.
3. **4-Agent Research & Deterministic Forecast (`backend/app/services/agents.py`, `forecast.py`, `fees.py`)**: Runs bounded `BULL`, `BEAR`, `RISK`, and `JUDGE` agents with strict Pydantic schema validation and evidence IDs, then computes gross & net expected returns (via one shared Indian delivery/intraday statutory fee + slippage schedule), configurable confidence bounds, probabilities, and UTC/IST-aligned trajectories (`core/time_utils.py`).
4. **One-Click Stock Scanner (`backend/app/services/scanner.py`)**: Evaluates the eligible NSE universe, applies configurable liquidity, risk/reward, and verified-evidence gates, adjusts for selection bias, returns the highest potential-return candidate plus best risk-adjusted alternative (or `NO_RELIABLE_OPPORTUNITY` if none qualify), and exposes full scan coverage.
5. **Signal Lifecycle, Order Book & Risk Engines (`backend/app/services/signals.py`, `paper_trading.py`, `paper_orders.py`, `paper_analytics.py`)**: Enforces idempotent deduplicated signals and backend-driven state transitions (`NO_SIGNAL` → `WATCH` → `BUY_CONDITION_MET` → `HOLD` → `EXIT_CONDITION_MET` → `CLOSED`), volatility stop-loss & risk/reward gating, `MARKET`/`LIMIT`/`STOP_LOSS`/`TAKE_PROFIT` orders with NSE calendar hours, bracket stop/target auto-execution, partial/full close, corporate actions (`DIVIDEND`, `SPLIT`, `BONUS`), excl/incl fee analytics with SVG equity curve vs. benchmark, formula-safe CSV export, and automatic closed-trade Track Record linkage (`reliability.py`).
6. **Tamper-Evident Audit Ledger (`backend/app/services/audit.py`)**: Chains every state change with SHA-256 `prev_hash` → `entry_hash` verification.

---

## 6. Technologies

- **Frontend**: React 19, TypeScript, Vite (lazy-split bundles), Driver.js (bilingual EN/Hindi product tour), responsive SVG charts, accessible keyboard navigation & Web Speech voice guidance (EN + Hindi)
- **Backend & Validation**: Python 3.13+, `uv`, FastAPI, Pydantic v2, `pydantic-settings` (`SIGNALDESK_*` config-driven rules), Uvicorn
- **Database & Migrations**: SQLite (WAL mode, `PRAGMA foreign_keys=ON`, online backup/restore), SQLAlchemy 2.x, Alembic
- **API Contract**: OpenAPI 3.1 (`docs/api/openapi.yaml`)
- **Security**: `scrypt` password hashing, HMAC-SHA256 JWT with token revocation (`jti`), idempotency keys, SSRF DNS/IP/obfuscated-IP guardrails, multi-layer Unicode NFKC prompt-injection isolation, sliding-window rate limiting, formula-safe CSV export, SHA-256 tamper-evident audit chain, log credential redaction
- **Testing & Quality**: `pytest`, `httpx`, `ruff` (including Bandit `S` checks), `vitest`, `@testing-library/react`, `tsc`

---

## 7. Market-Data Sources

- **yfinance** (unofficial Yahoo Finance interface, `.NS`/`.BO` tickers): Primary historical & delayed quote adapter when `SIGNALDESK_MARKET_DATA_MODE` is `auto` or `live`. Not guaranteed for commercial redistribution.
- **NSE Public Quote Interface** (`nseindia.com`): Secondary exchange quote & circuit-limit cross-check adapter when reachable; subject to exchange rate limits and terms of use.
- **Upstox Developer API**: Optional configuration placeholder (`SIGNALDESK_UPSTOX_ACCESS_TOKEN`); personal-use-only per provider terms.
- **Labelled Snapshot Fallback (`snapshot_fallback`)**: Explicitly tagged (`is_cached_fallback=true`) baseline snapshots used when live providers are unavailable or in offline/test mode; never disguised as live market data.

---

## 8. AI Models and Providers

- **Default Mode (`SIGNALDESK_LLM_PROVIDER=deterministic`)**: Zero external LLM dependency; four-agent debate (`BULL`, `BEAR`, `RISK`, `JUDGE`) synthesizes strictly from verified claim passages, evidence confidence, and deterministic financial metrics.
- **Optional Pluggable LLM Adapters**: Environment-configured support for Gemini (`gemini-3-flash-preview`) or OpenAI-compatible endpoints (`SIGNALDESK_LLM_PROVIDER`) strictly for natural-language synthesis/explanation — never for numeric calculation or self-verifying claims.

---

## 9. AI Coding Assistants Used

In accordance with project compliance disclosure requirements:
- **Antigravity (Google DeepMind) & OpenAI Codex**: Used for architecture design, FastAPI backend endpoints, SQLAlchemy/Alembic models, security/verification hardening, deterministic financial engines, React + TypeScript frontend dashboard, OpenAPI contract alignment, and automated backend/frontend test suites.

---

## 10. Assumptions and Limitations

- **Uncalibrated Analytical Intervals**: Forecast lower/central/upper/downside estimates are deterministic analytical intervals and are explicitly labelled uncalibrated until sufficient out-of-sample outcomes are evaluated (`evaluated_forecasts >= reliability_warming_min_samples` and `interval_coverage_rate >= 0.65`).
- **Unofficial Market Feeds**: `yfinance` and NSE public endpoints may experience throttling, schema changes, or downtime; fallback snapshots are clearly labelled `is_cached_fallback=true`.
- **Single-Node State**: Default SQLite WAL configuration and in-process rate limiter/job semaphore target single-instance deployments; horizontal scaling would replace SQLite with PostgreSQL and move rate-limit/job locks to Redis.
- **Educational Scope**: Virtual portfolio capital (`SIGNALDESK_DEFAULT_STARTING_CAPITAL`, default ₹10,00,000), simulated fills, and tax estimates are approximations for paper trading only and do not constitute financial advice.

---

## Dashboard Sections

1. **Find Best Opportunity** — One-click baseline stock scanner with scan coverage, exclusion reasons, data freshness, top return candidate, risk-adjusted alternative, and `NO_RELIABLE_OPPORTUNITY` handling.
2. **Buy / Sell Signals** — Backend-driven signal lifecycle (`NO_SIGNAL`, `WATCH`, `BUY_CONDITION_MET`, `HOLD`, `EXIT_CONDITION_MET`, `CLOSED`, `EXPIRED`, `RECHECK_REQUIRED`, `WAIT`), entry/exit/position sizing, confidence intervals & blockers, and INR price & uncertainty chart.
3. **Paper Trading** — Isolated simulated execution (`MARKET`, `LIMIT`, `STOP_LOSS`, `TAKE_PROFIT`), Indian delivery/intraday fees & slippage, bracket triggers, partial/full close, NSE calendar queuing/blocking, corporate actions, multi-portfolio management, excl/incl fee analytics with equity curve vs. benchmark, and formula-safe CSV export.
4. **Research & Evidence** — 3-axis claim verification (`factual_status`, `fake_dispute_status`, `security_status`), live judge feed item submission + instant re-run, two-stage confirmed-fake workflow, 4-agent debate (`BULL`, `BEAR`, `RISK`, `JUDGE`), Baseline vs. Scenario isolation + Market Shocks, Track Record & Accuracy, and SHA-256 audit log.

## Local Development Quickstart

```bash
# 1. Backend setup (Python / uv)
uv venv
uv pip install -e ".[dev]"
cp .env.example .env            # Configure env (never commit .env)
.venv/bin/alembic upgrade head
PYTHONPATH=backend .venv/bin/uvicorn app.main:app --reload --port 8000

# 2. Frontend setup (in a second terminal)
cd frontend
cp .env.example .env
npm install
npm run dev                     # http://localhost:5173 (proxies /api -> 127.0.0.1:8000)

# 3. Run full test & lint suite
.venv/bin/pytest backend/tests -v
.venv/bin/ruff check backend
npm --prefix frontend test
npm --prefix frontend run build
```

- Canonical OpenAPI contract for frontend coordination: [`docs/api/openapi.yaml`](docs/api/openapi.yaml)
