import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowRight, Briefcase } from "lucide-react";
import { api } from "../api/endpoints";
import { useLanguage } from "../context/LanguageContext";
import { useVoice } from "../context/VoiceContext";
import type {
  InstrumentOut,
  MarketDataRecordOut,
  PaperPortfolioOut,
  PaperTradeOut,
  SignalOut,
  UserPublic,
} from "../types/api";
import type { AppLanguage } from "../utils/beginnerGuide";
import { formatInr, formatInteger, formatSignedPct } from "../utils/format";
import { sanitizeDisplayText } from "../utils/security";
import { EmptyStatePanel, LoadingPanel } from "./EmptyErrorState";
import { PaperTradingPanel } from "./signals/PaperTradingPanel";
import { RunScopeBadge, SignalStateBadge } from "./StatusBadges";

interface SectionPaperTradingProps {
  instruments: InstrumentOut[];
  selectedInstrumentId: string;
  onSelectInstrument: (instrumentId: string) => void;
  onInspectSignals: (instrumentId: string) => void;
  user: UserPublic | null;
  onOpenAuth: () => void;
  language?: AppLanguage;
}

/**
 * Dedicated beginner-friendly Paper Trading tab reusing the existing validated
 * signal + ₹10,00,000 portfolio simulator without adding unapproved features.
 */
export function SectionPaperTrading({
  instruments,
  selectedInstrumentId,
  onSelectInstrument,
  onInspectSignals,
  user,
  onOpenAuth,
  language: langProp,
}: SectionPaperTradingProps) {
  const { language: ctxLang, t } = useLanguage();
  const { registerPageNarrator } = useVoice();
  const language = langProp ?? ctxLang;

  const [signals, setSignals] = useState<SignalOut[]>([]);
  const [loading, setLoading] = useState(true);
  const [marketData, setMarketData] = useState<MarketDataRecordOut | null>(null);
  const [portfolios, setPortfolios] = useState<PaperPortfolioOut[]>([]);
  const [selectedPortfolioId, setSelectedPortfolioId] = useState("");
  const [trades, setTrades] = useState<PaperTradeOut[]>([]);
  const tradesReqIdRef = useRef(0);

  const activeInstId = selectedInstrumentId || instruments[0]?.instrument_id || "";

  const loadSignalsForPaper = useCallback(async () => {
    setLoading(true);
    try {
      const list = await api.listSignals(
        activeInstId ? { instrument_id: activeInstId } : undefined,
      );
      setSignals(list);
    } catch {
      setSignals([]);
    } finally {
      setLoading(false);
    }
  }, [activeInstId]);

  useEffect(() => {
    void loadSignalsForPaper();
  }, [loadSignalsForPaper]);

  const activeSignal = signals[0] ?? null;
  const activeInstrument = instruments.find(
    (inst) => inst.instrument_id === (activeSignal?.instrument_id ?? activeInstId),
  );

  useEffect(() => {
    if (!activeInstId) return;
    let cancelled = false;
    api
      .getMarketData(activeInstId)
      .then((md) => {
        if (!cancelled) setMarketData(md);
      })
      .catch(() => {
        if (!cancelled) setMarketData(null);
      });
    return () => {
      cancelled = true;
    };
  }, [activeInstId]);

  const loadPortfolios = useCallback(async () => {
    if (!user) {
      setPortfolios([]);
      setSelectedPortfolioId("");
      setTrades([]);
      return;
    }
    const reqId = ++tradesReqIdRef.current;
    try {
      const list = await api.listPortfolios();
      if (reqId !== tradesReqIdRef.current) return;
      setPortfolios(list);
      const targetPid =
        selectedPortfolioId && list.some((p) => p.portfolio_id === selectedPortfolioId)
          ? selectedPortfolioId
          : list[0]?.portfolio_id ?? "";
      setSelectedPortfolioId(targetPid);
      if (targetPid) {
        const trList = await api.listPortfolioTrades(targetPid);
        if (reqId === tradesReqIdRef.current) setTrades(trList);
      }
    } catch {
      // Keep UI usable
    }
  }, [user, selectedPortfolioId]);

  useEffect(() => {
    void loadPortfolios();
  }, [user]);

  async function handleSelectPortfolio(pid: string) {
    setSelectedPortfolioId(pid);
    const reqId = ++tradesReqIdRef.current;
    try {
      const trList = await api.listPortfolioTrades(pid);
      if (reqId === tradesReqIdRef.current) setTrades(trList);
    } catch {
      if (reqId === tradesReqIdRef.current) setTrades([]);
    }
  }

  useEffect(() => {
    registerPageNarrator(() => {
      const name = activeInstrument?.company_name ?? activeInstId;
      if (language === "hi") {
        return activeSignal
          ? `पेपर ट्रेडिंग पेज। चुना गया शेयर ${name}। उपलब्ध नकली पूंजी से बिना असली पैसे के जोखिम के अभ्यास करें। अनुमानित शुद्ध रिटर्न ${formatSignedPct(activeSignal.estimated_net_return)} है।`
          : `पेपर ट्रेडिंग पेज। वर्चुअल दस लाख रुपये से अभ्यास करने के लिए साइन इन करें और एक शेयर चुनें।`;
      }
      return activeSignal
        ? `Paper Trading workspace for ${name}. Practice placing simulated buy or sell orders using virtual ₹10,00,000 capital with no real money at risk.`
        : `Paper Trading workspace. Select a stock and sign in to practice with virtual ₹10,00,000 capital.`;
    });
    return () => registerPageNarrator(null);
  }, [activeInstrument, activeInstId, activeSignal, language, registerPageNarrator]);

  return (
    <section className="stack-md" aria-labelledby="paper-workspace-heading">
      <div className="panel stack-md" data-tour="paper-workspace">
        <div className="split-row">
          <div>
            <div className="row-wrap">
              <Briefcase size={18} aria-hidden="true" />
              <h2 id="paper-workspace-heading" className="section-title">
                {t.paperTrading.workspaceTitle}
              </h2>
            </div>
            <p className="small muted" style={{ margin: "4px 0 0" }}>
              {t.paperTrading.workspaceSubtitle}
            </p>
          </div>
          {activeInstId ? (
            <button
              type="button"
              className="btn btn-sm"
              data-tour="paper-chart-link"
              onClick={() => onInspectSignals(activeInstId)}
            >
              {t.paperTrading.viewChartBtn} <ArrowRight size={13} aria-hidden="true" />
            </button>
          ) : null}
        </div>

        <div className="inline-form">
          <div className="field" style={{ minWidth: 260 }}>
            <label htmlFor="paper-stock-select">{t.signals.stock}</label>
            <select
              id="paper-stock-select"
              className="select"
              value={activeInstId}
              onChange={(e) => onSelectInstrument(e.target.value)}
            >
              {instruments.map((inst) => (
                <option key={inst.instrument_id} value={inst.instrument_id}>
                  {inst.ticker} — {inst.company_name}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {loading ? (
        <LoadingPanel label={t.common.loadingLive} />
      ) : !activeSignal ? (
        <EmptyStatePanel
          title={t.signals.emptyTitle}
          description={t.paperTrading.noSignalForStock}
        />
      ) : (
        <div className="stack-md">
          <div className="panel stack-sm">
            <div className="split-row">
              <div className="row-wrap">
                <strong>
                  {sanitizeDisplayText(activeInstrument?.company_name ?? activeSignal.ticker)} (
                  {activeSignal.ticker})
                </strong>
                <SignalStateBadge state={activeSignal.state} />
                <RunScopeBadge scope={activeSignal.run_scope} />
              </div>
              <span className="small muted mono">
                {t.signals.latestPrice}:{" "}
                {marketData ? formatInr(marketData.raw_price) : t.common.noData}
              </span>
            </div>
            <div className="hero-strip">
              <div className="kpi-card">
                <div className="kpi-label">{t.signals.buyZone}</div>
                <div className="kpi-value mono" style={{ fontSize: 15 }}>
                  {formatInr(activeSignal.eligible_entry_min)} –{" "}
                  {formatInr(activeSignal.eligible_entry_max)}
                </div>
              </div>
              <div className="kpi-card">
                <div className="kpi-label">{t.signals.profitTarget}</div>
                <div className="kpi-value mono text-positive">
                  {formatInr(activeSignal.profit_target)}
                </div>
                <div className="kpi-sub">
                  {t.signals.targetMoveLabel}:{" "}
                  {formatSignedPct(activeSignal.profit_target_move_pct)}
                </div>
              </div>
              <div className="kpi-card">
                <div className="kpi-label">{t.signals.riskStop}</div>
                <div className="kpi-value mono text-negative">
                  {formatInr(activeSignal.risk_threshold)}
                </div>
                <div className="kpi-sub">
                  {t.signals.riskRewardLabel}:{" "}
                  {activeSignal.risk_reward_ratio?.toFixed(2) ?? "—"}x
                </div>
              </div>
              <div className="kpi-card">
                <div className="kpi-label">{t.signals.maxPaperQty}</div>
                <div className="kpi-value mono">
                  {formatInteger(activeSignal.estimated_quantity)} {t.signals.sharesUnit}
                </div>
              </div>
            </div>
          </div>

          <div data-tour="paper-order-panel">
            <PaperTradingPanel
              user={user}
              selectedSignal={activeSignal}
              portfolios={portfolios}
              selectedPortfolioId={selectedPortfolioId}
              trades={trades}
              onSelectPortfolio={(pid) => void handleSelectPortfolio(pid)}
              onTradeSubmitted={loadPortfolios}
              onOpenAuth={onOpenAuth}
            />
          </div>
        </div>
      )}
    </section>
  );
}
