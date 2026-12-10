import { useState, type FormEvent } from "react";
import { RefreshCw } from "lucide-react";
import { useLanguage } from "../../context/LanguageContext";
import type { PaperPortfolioOut, ProductType } from "../../types/api";
import { formatInr, formatPct } from "../../utils/format";

interface PaperPortfolioHeaderProps {
  activePortfolio: PaperPortfolioOut;
  portfolios: PaperPortfolioOut[];
  onSelectPortfolio: (portfolioId: string) => void;
  onCheckTriggers: () => Promise<void>;
  onCreatePortfolio: (payload: {
    name: string;
    initial_capital: number;
    product_type: ProductType;
  }) => Promise<boolean>;
  onResetPortfolio: (startingCapital: number | null) => Promise<boolean>;
}

/**
 * Portfolio selector, creation/reset controls, cash/equity/fee summary tiles,
 * and configured risk-cap summary.
 */
export function PaperPortfolioHeader({
  activePortfolio,
  portfolios,
  onSelectPortfolio,
  onCheckTriggers,
  onCreatePortfolio,
  onResetPortfolio,
}: PaperPortfolioHeaderProps) {
  const { t } = useLanguage();
  const [showNewPortfolio, setShowNewPortfolio] = useState(false);
  const [newPfName, setNewPfName] = useState("");
  const [newPfCapital, setNewPfCapital] = useState("");
  const [newPfProduct, setNewPfProduct] = useState<ProductType>("DELIVERY");

  const [showResetCapital, setShowResetCapital] = useState(false);
  const [resetCapitalInput, setResetCapitalInput] = useState("");

  async function handleCreateSubmit(e: FormEvent) {
    e.preventDefault();
    const cap = Number(newPfCapital.trim());
    const ok = await onCreatePortfolio({
      name: newPfName.trim(),
      initial_capital: cap,
      product_type: newPfProduct,
    });
    if (ok) {
      setShowNewPortfolio(false);
      setNewPfName("");
      setNewPfCapital("");
    }
  }

  async function handleResetSubmit(e: FormEvent) {
    e.preventDefault();
    const cap = resetCapitalInput.trim() ? Number(resetCapitalInput.trim()) : null;
    const ok = await onResetPortfolio(cap);
    if (ok) {
      setShowResetCapital(false);
      setResetCapitalInput("");
    }
  }

  return (
    <div className="stack-md">
      <div className="split-row">
        <div className="field" style={{ minWidth: 220 }}>
          <label htmlFor="paper-portfolio-select">{t.paperTrading.portfolio}</label>
          <select
            id="paper-portfolio-select"
            className="select"
            value={activePortfolio.portfolio_id}
            onChange={(e) => onSelectPortfolio(e.target.value)}
          >
            {portfolios.map((p) => (
              <option key={p.portfolio_id} value={p.portfolio_id}>
                {p.name ?? "Portfolio"} ({p.run_scope}/{p.product_type ?? "DELIVERY"}) ·{" "}
                {formatInr(p.total_equity)}
              </option>
            ))}
          </select>
        </div>
        <div className="row-wrap">
          <button type="button" className="btn btn-sm" onClick={() => void onCheckTriggers()}>
            <RefreshCw size={12} aria-hidden="true" /> {t.paperTrading.checkTriggersBtn}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            aria-expanded={showNewPortfolio}
            onClick={() => setShowNewPortfolio((v) => !v)}
          >
            {t.paperTrading.newPortfolioBtn}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            aria-expanded={showResetCapital}
            onClick={() => {
              setResetCapitalInput(String(activePortfolio.initial_capital));
              setShowResetCapital((v) => !v);
            }}
          >
            {t.paperTrading.resetPortfolioBtn}
          </button>
        </div>
      </div>

      {showNewPortfolio ? (
        <form className="panel-elevated inline-form" onSubmit={handleCreateSubmit}>
          <div className="field" style={{ minWidth: 160 }}>
            <label htmlFor="new-pf-name">{t.paperTrading.portfolioNameLabel}</label>
            <input
              id="new-pf-name"
              className="input"
              required
              value={newPfName}
              onChange={(e) => setNewPfName(e.target.value)}
              placeholder="e.g. Swing Book"
            />
          </div>
          <div className="field" style={{ minWidth: 130 }}>
            <label htmlFor="new-pf-cap">{t.paperTrading.capitalLabel}</label>
            <input
              id="new-pf-cap"
              className="input mono"
              type="number"
              min={1000}
              step="1000"
              required
              value={newPfCapital}
              onChange={(e) => setNewPfCapital(e.target.value)}
              placeholder={String(activePortfolio.initial_capital)}
            />
          </div>
          <div className="field" style={{ minWidth: 130 }}>
            <label htmlFor="new-pf-prod">{t.paperTrading.productType}</label>
            <select
              id="new-pf-prod"
              className="select"
              value={newPfProduct}
              onChange={(e) => setNewPfProduct(e.target.value as ProductType)}
            >
              <option value="DELIVERY">{t.paperTrading.delivery}</option>
              <option value="INTRADAY">{t.paperTrading.intraday}</option>
            </select>
          </div>
          <button type="submit" className="btn btn-primary btn-sm">
            {t.paperTrading.createBtn}
          </button>
        </form>
      ) : null}

      {showResetCapital ? (
        <form className="panel-elevated inline-form" onSubmit={handleResetSubmit}>
          <div className="field" style={{ minWidth: 160 }}>
            <label htmlFor="reset-pf-cap">{t.paperTrading.newCapitalLabel}</label>
            <input
              id="reset-pf-cap"
              className="input mono"
              type="number"
              min={1000}
              step="1000"
              value={resetCapitalInput}
              onChange={(e) => setResetCapitalInput(e.target.value)}
            />
          </div>
          <button type="submit" className="btn btn-danger btn-sm">
            {t.paperTrading.confirmResetBtn}
          </button>
        </form>
      ) : null}

      <div className="metrics-grid">
        <div className="metric-tile">
          <div className="metric-label">{t.paperTrading.cash}</div>
          <div className="metric-value mono">{formatInr(activePortfolio.available_cash)}</div>
        </div>
        <div className="metric-tile">
          <div className="metric-label">{t.paperTrading.equity}</div>
          <div className="metric-value mono">{formatInr(activePortfolio.total_equity)}</div>
        </div>
        <div className="metric-tile">
          <div className="metric-label">{t.paperTrading.drawdown}</div>
          <div className="metric-value mono">{formatPct(activePortfolio.drawdown_pct, 2)}</div>
        </div>
        <div className="metric-tile">
          <div className="metric-label">{t.paperTrading.colFees}</div>
          <div className="metric-value mono">{formatInr(activePortfolio.total_fees_paid ?? 0)}</div>
        </div>
      </div>

      <div className="metrics-grid">
        <div className="metric-tile">
          <div className="metric-label">
            {t.paperTrading.realizedPnl} ({t.paperTrading.exclFees} / {t.paperTrading.inclFees})
          </div>
          <div className="metric-value small mono">
            {formatInr(activePortfolio.realized_pnl_excl_fees ?? 0)} /{" "}
            {formatInr(activePortfolio.realized_pnl_incl_fees ?? 0)}
          </div>
        </div>
        <div className="metric-tile">
          <div className="metric-label">
            {t.paperTrading.unrealizedPnl} ({t.paperTrading.exclFees} / {t.paperTrading.inclFees})
          </div>
          <div className="metric-value small mono">
            {formatInr(activePortfolio.unrealized_pnl_excl_fees ?? 0)} /{" "}
            {formatInr(activePortfolio.unrealized_pnl_incl_fees ?? 0)}
          </div>
        </div>
        <div className="metric-tile">
          <div className="metric-label">{t.paperTrading.riskCapsLabel}</div>
          <div className="metric-value small mono">
            {formatPct(activePortfolio.max_position_pct ?? 0.2, 0)} ·{" "}
            {formatPct(activePortfolio.daily_loss_limit_pct ?? 0.05, 1)} · Max{" "}
            {activePortfolio.max_positions ?? 10}
          </div>
        </div>
      </div>
    </div>
  );
}
