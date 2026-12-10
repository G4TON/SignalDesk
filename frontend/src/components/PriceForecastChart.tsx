import { useId, useMemo, useRef, useState } from "react";
import { useLanguage } from "../context/LanguageContext";
import { useVoice } from "../context/VoiceContext";
import type { ForecastOut, ForecastPoint, MarketDataRecordOut } from "../types/api";
import { buildChartVoiceBrief } from "../utils/beginnerGuide";
import { formatInr, formatPct, formatSignedPct, formatTimestampIst } from "../utils/format";
import { VoiceBriefingButton } from "./VoiceBriefingButton";

interface PriceForecastChartProps {
  forecast: ForecastOut | null;
  marketData?: MarketDataRecordOut | null;
}

function isValidForecastPoint(pt: ForecastPoint): boolean {
  return (
    Number.isFinite(pt.day_offset) &&
    typeof pt.date_label === "string" &&
    pt.date_label.trim().length > 0 &&
    Number.isFinite(pt.lower_price) &&
    Number.isFinite(pt.central_price) &&
    Number.isFinite(pt.upper_price) &&
    Number.isFinite(pt.downside_price) &&
    pt.lower_price > 0 &&
    pt.central_price > 0 &&
    pt.upper_price > 0 &&
    pt.downside_price > 0 &&
    pt.lower_price <= pt.upper_price
  );
}

/**
 * Accessible INR price & uncertainty chart distinguishing the verified reference snapshot
 * from backend-projected trajectories, with Arrow-key navigation and full tabular view.
 */
export function PriceForecastChart({ forecast, marketData }: PriceForecastChartProps) {
  const { language, t } = useLanguage();
  const { autoVoiceEnabled, speak } = useVoice();
  const chartTitleId = useId();
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const [showDataTable, setShowDataTable] = useState(false);
  const pointRefs = useRef<Array<SVGCircleElement | null>>([]);

  const width = 760;
  const height = 290;
  const pad = { top: 22, right: 24, bottom: 44, left: 82 };

  const geometry = useMemo(() => {
    if (!forecast) return null;
    const series = Array.isArray(forecast.projected_series) ? forecast.projected_series : [];
    const allPointsValid = series.length >= 2 && series.every(isValidForecastPoint);
    const startPriceValid = Number.isFinite(forecast.starting_price) && forecast.starting_price > 0;
    if (!allPointsValid || !startPriceValid) {
      return { valid: false as const, seriesCount: series.length };
    }

    const plotW = width - pad.left - pad.right;
    const plotH = height - pad.top - pad.bottom;

    const allValues = [
      forecast.starting_price,
      ...series.flatMap((p) => [p.lower_price, p.central_price, p.upper_price, p.downside_price]),
    ];
    const rawMin = Math.min(...allValues);
    const rawMax = Math.max(...allValues);
    const span = Math.max(1, rawMax - rawMin);
    const yMin = Math.max(0, rawMin - span * 0.12);
    const yMax = rawMax + span * 0.12;

    const minDay = series[0]?.day_offset ?? 0;
    const maxDay = Math.max(minDay + 1, series[series.length - 1]?.day_offset ?? 1);

    const xForDay = (day: number) => pad.left + ((day - minDay) / (maxDay - minDay)) * plotW;
    const yForPrice = (price: number) =>
      pad.top + plotH - ((price - yMin) / Math.max(1e-6, yMax - yMin)) * plotH;

    const pathFor = (accessor: (p: ForecastPoint) => number) =>
      series
        .map(
          (pt, idx) =>
            `${idx === 0 ? "M" : "L"}${xForDay(pt.day_offset).toFixed(1)},${yForPrice(accessor(pt)).toFixed(1)}`,
        )
        .join(" ");

    const upperPoints = series.map(
      (pt) => `${xForDay(pt.day_offset).toFixed(1)},${yForPrice(pt.upper_price).toFixed(1)}`,
    );
    const lowerPointsReversed = [...series]
      .reverse()
      .map((pt) => `${xForDay(pt.day_offset).toFixed(1)},${yForPrice(pt.lower_price).toFixed(1)}`);

    const centralStr = pathFor((p) => p.central_price);
    const firstX = xForDay(series[0]!.day_offset).toFixed(1);
    const lastX = xForDay(series[series.length - 1]!.day_offset).toFixed(1);
    const bottomY = (pad.top + plotH).toFixed(1);
    const centralAreaPath = `${centralStr} L${lastX},${bottomY} L${firstX},${bottomY} Z`;

    return {
      valid: true as const,
      series,
      plotH,
      minDay,
      yTicks: [0, 0.25, 0.5, 0.75, 1].map((tVal) => yMin + tVal * (yMax - yMin)),
      xTickIndices: Array.from(
        new Set([0, Math.floor((series.length - 1) / 2), series.length - 1]),
      ),
      refY: yForPrice(forecast.starting_price),
      bandPolygon: [...upperPoints, ...lowerPointsReversed].join(" "),
      centralAreaPath,
      upperPath: pathFor((p) => p.upper_price),
      lowerPath: pathFor((p) => p.lower_price),
      downsidePath: pathFor((p) => p.downside_price),
      centralPath: centralStr,
      points: series.map((pt) => ({
        pt,
        cx: xForDay(pt.day_offset),
        cy: yForPrice(pt.central_price),
      })),
    };
  }, [forecast]);

  if (!forecast) {
    return (
      <div className="panel-elevated stack-sm">
        <div className="card-title">{t.chart.unavailableTitle}</div>
        <div className="small muted">{t.chart.unavailableDesc}</div>
      </div>
    );
  }

  if (!geometry || !geometry.valid) {
    return (
      <div className="panel-elevated stack-sm" role="status">
        <div className="card-title">{t.chart.invalidTitle}</div>
        <div className="small muted">{t.chart.invalidDesc}</div>
      </div>
    );
  }

  const activePt =
    activeIndex !== null && geometry.series[activeIndex] ? geometry.series[activeIndex] : null;

  return (
    <div className="panel stack-md">
      <div className="split-row">
        <div>
          <h3 id={chartTitleId} className="card-title">
            {forecast.ticker} —{" "}
            {language === "hi"
              ? `संदर्भ कीमत और ${forecast.forecast_horizon} अनुमानित सीमा (INR)`
              : `Reference Snapshot & ${forecast.forecast_horizon} Projected Price Range (INR)`}
          </h3>
          <div className="small muted">
            {t.chart.horizonLabel}: {t.options.horizons[forecast.forecast_horizon] ?? forecast.forecast_horizon} · {t.chart.benchmarkLabel}:{" "}
            {forecast.benchmark} · {t.chart.uncertaintyLabel} σ ={" "}
            {formatPct(forecast.forecast_uncertainty, 2)} ·{" "}
            {formatTimestampIst(forecast.price_timestamp, language)}
          </div>
        </div>
        <div className="row-wrap">
          {marketData?.is_cached_fallback ? (
            <span className="badge badge-warning">{t.chart.fallbackBadge}</span>
          ) : null}
          <VoiceBriefingButton
            text={buildChartVoiceBrief(forecast, language)}
            language={language}
            label={t.chart.speakChartBtn}
          />
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setShowDataTable((v) => !v)}
            aria-expanded={showDataTable}
          >
            {showDataTable ? t.chart.hideTable : t.chart.viewTable}
          </button>
        </div>
      </div>

      {/* Legend */}
      <div className="row-wrap small" aria-label="Chart series legend">
        <span className="row-wrap">
          <svg width="20" height="10" aria-hidden="true">
            <circle cx="5" cy="5" r="4" fill="#e2e8f0" />
            <line x1="9" y1="5" x2="20" y2="5" stroke="#94a3b8" strokeWidth="1.5" />
          </svg>
          <span>
            {t.chart.histAnchor} ({formatInr(forecast.starting_price)})
          </span>
        </span>
        <span className="row-wrap">
          <svg width="22" height="10" aria-hidden="true">
            <line
              x1="0"
              y1="5"
              x2="22"
              y2="5"
              stroke="#38bdf8"
              strokeWidth="2.5"
              strokeDasharray="6 3"
            />
          </svg>
          <span>
            {t.chart.centralForecast} ({formatSignedPct(forecast.central_estimate)})
          </span>
        </span>
        <span className="row-wrap">
          <svg width="22" height="12" aria-hidden="true">
            <rect
              x="0"
              y="1"
              width="22"
              height="10"
              fill="rgba(56, 189, 248, 0.22)"
              stroke="#38bdf8"
              strokeOpacity="0.45"
            />
          </svg>
          <span>
            {Math.round((forecast.confidence_level ?? 0.8) * 100)}%{" "}
            {t.chart.confidenceBandFmt} ({formatSignedPct(forecast.lower_estimate)} –{" "}
            {formatSignedPct(forecast.upper_estimate)})
          </span>
        </span>
        <span className="row-wrap">
          <svg width="22" height="10" aria-hidden="true">
            <line
              x1="0"
              y1="5"
              x2="22"
              y2="5"
              stroke="#f87171"
              strokeWidth="2"
              strokeDasharray="2 3"
            />
          </svg>
          <span>
            {t.chart.downsideScenario} ({formatSignedPct(forecast.downside_estimate)})
          </span>
        </span>
      </div>

      {/* Interactive SVG */}
      <div style={{ width: "100%", overflowX: "auto" }}>
        <svg
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-labelledby={chartTitleId}
          style={{ width: "100%", height: "auto", display: "block" }}
          onMouseLeave={() => setActiveIndex(null)}
        >
          <defs>
            <linearGradient id={`${chartTitleId}-area`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--accent-primary)" stopOpacity="0.22" />
              <stop offset="100%" stopColor="var(--accent-primary)" stopOpacity="0" />
            </linearGradient>
          </defs>
          {geometry.yTicks.map((val, idx) => {
            const minVal = geometry.yTicks[0] ?? 0;
            const maxVal = geometry.yTicks[geometry.yTicks.length - 1] ?? 1;
            const y =
              pad.top +
              geometry.plotH -
              ((val - minVal) / Math.max(1e-6, maxVal - minVal)) * geometry.plotH;
            return (
              <g key={idx}>
                <line
                  x1={pad.left}
                  y1={y}
                  x2={width - pad.right}
                  y2={y}
                  stroke="var(--border-subtle)"
                  strokeDasharray="3 3"
                />
                <text
                  x={pad.left - 8}
                  y={y + 4}
                  textAnchor="end"
                  fill="var(--text-secondary)"
                  fontSize="11"
                  fontFamily="IBM Plex Mono, monospace"
                >
                  ₹{val.toLocaleString("en-IN", { maximumFractionDigits: 0 })}
                </text>
              </g>
            );
          })}

          <line
            x1={pad.left}
            y1={geometry.refY}
            x2={width - pad.right}
            y2={geometry.refY}
            stroke="var(--text-muted)"
            strokeOpacity="0.5"
            strokeWidth="1.2"
          />

          <path d={geometry.centralAreaPath} fill={`url(#${chartTitleId}-area)`} />
          <polygon points={geometry.bandPolygon} fill="var(--accent-primary-bg)" />
          <path
            d={geometry.upperPath}
            fill="none"
            stroke="var(--accent-primary)"
            strokeOpacity="0.55"
            strokeWidth="1.2"
          />
          <path
            d={geometry.lowerPath}
            fill="none"
            stroke="var(--accent-primary)"
            strokeOpacity="0.55"
            strokeWidth="1.2"
          />
          <path
            d={geometry.downsidePath}
            fill="none"
            stroke="var(--negative)"
            strokeWidth="2"
            strokeDasharray="3 4"
          />
          <path
            d={geometry.centralPath}
            fill="none"
            stroke="var(--accent-primary)"
            strokeWidth="2.5"
            strokeDasharray="7 4"
          />

          <circle
            cx={geometry.points[0]?.cx ?? pad.left}
            cy={geometry.refY}
            r="5.5"
            fill="var(--text-primary)"
            stroke="var(--bg-canvas)"
            strokeWidth="2"
          />
          <text
            x={(geometry.points[0]?.cx ?? pad.left) + 8}
            y={geometry.refY - 8}
            fill="var(--text-primary)"
            fontSize="10.5"
            fontFamily="IBM Plex Mono, monospace"
          >
            Ref: {formatInr(forecast.starting_price)}
          </text>

          {geometry.points.length > 0 ? (
            <text
              x={geometry.points[geometry.points.length - 1]!.cx - 6}
              y={Math.max(16, geometry.points[geometry.points.length - 1]!.cy - 10)}
              textAnchor="end"
              fill="var(--accent-primary)"
              fontSize="11"
              fontWeight="600"
              fontFamily="IBM Plex Mono, monospace"
            >
              {t.chart.centralWord}: {formatInr(geometry.points[geometry.points.length - 1]!.pt.central_price)}
            </text>
          ) : null}

          {geometry.xTickIndices.map((idx) => {
            const item = geometry.points[idx];
            if (!item) return null;
            return (
              <g key={item.pt.day_offset}>
                <line
                  x1={item.cx}
                  y1={pad.top + geometry.plotH}
                  x2={item.cx}
                  y2={pad.top + geometry.plotH + 5}
                  stroke="var(--border-strong)"
                />
                <text
                  x={item.cx}
                  y={pad.top + geometry.plotH + 18}
                  textAnchor={
                    idx === 0
                      ? "start"
                      : idx === geometry.points.length - 1
                        ? "end"
                        : "middle"
                  }
                  fill="var(--text-secondary)"
                  fontSize="11"
                  fontFamily="IBM Plex Mono, monospace"
                >
                  {item.pt.date_label} (+{item.pt.day_offset}D)
                </text>
              </g>
            );
          })}

          {geometry.points.map(({ pt, cx, cy }, idx) => {
            const isActive = activeIndex === idx;
            return (
              <g key={pt.day_offset}>
                {isActive ? (
                  <line
                    x1={cx}
                    y1={pad.top}
                    x2={cx}
                    y2={pad.top + geometry.plotH}
                    stroke="#38bdf8"
                    strokeOpacity="0.5"
                  />
                ) : null}
                <circle
                  ref={(el) => {
                    pointRefs.current[idx] = el;
                  }}
                  cx={cx}
                  cy={cy}
                  r={isActive ? 5 : 3}
                  fill="#38bdf8"
                  tabIndex={0}
                  role="button"
                  aria-label={
                    language === "hi"
                      ? `दिन +${pt.day_offset} (${pt.date_label}): मुख्य अनुमान ${formatInr(pt.central_price)}, सीमा ${formatInr(pt.lower_price)} से ${formatInr(pt.upper_price)}, गिरावट ${formatInr(pt.downside_price)}`
                      : `Day +${pt.day_offset} (${pt.date_label}): Central ${formatInr(pt.central_price)}, Range ${formatInr(pt.lower_price)} to ${formatInr(pt.upper_price)}, Downside ${formatInr(pt.downside_price)}`
                  }
                  onMouseEnter={() => setActiveIndex(idx)}
                  onFocus={() => setActiveIndex(idx)}
                  onKeyDown={(e) => {
                    const announceIdx = (targetIdx: number) => {
                      const targetPt = geometry.series[targetIdx];
                      if (!targetPt || !autoVoiceEnabled) return;
                      const spoken =
                        language === "hi"
                          ? `दिन +${targetPt.day_offset}: मुख्य अनुमान ${formatInr(targetPt.central_price)}, सीमा ${formatInr(targetPt.lower_price)} से ${formatInr(targetPt.upper_price)}, गिरावट ${formatInr(targetPt.downside_price)}`
                          : `Day +${targetPt.day_offset}: Central ${formatInr(targetPt.central_price)}, band ${formatInr(targetPt.lower_price)} to ${formatInr(targetPt.upper_price)}, downside ${formatInr(targetPt.downside_price)}`;
                      speak(spoken, { id: "chart-point", language });
                    };
                    if (e.key === "ArrowRight") {
                      e.preventDefault();
                      const next = Math.min(geometry.points.length - 1, idx + 1);
                      pointRefs.current[next]?.focus();
                      setActiveIndex(next);
                      announceIdx(next);
                    } else if (e.key === "ArrowLeft") {
                      e.preventDefault();
                      const prev = Math.max(0, idx - 1);
                      pointRefs.current[prev]?.focus();
                      setActiveIndex(prev);
                      announceIdx(prev);
                    } else if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setActiveIndex(idx);
                      announceIdx(idx);
                    }
                  }}
                  onBlur={() => setActiveIndex(null)}
                />
              </g>
            );
          })}
        </svg>
      </div>

      <div className="split-row small" aria-live="polite">
        {activePt ? (
          <div className="row-wrap mono">
            <strong>
              +{activePt.day_offset}D ({activePt.date_label}):
            </strong>
            <span>
              {t.chart.centralWord} {formatInr(activePt.central_price)}
            </span>
            <span>
              · {t.chart.bandWord} {formatInr(activePt.lower_price)} –{" "}
              {formatInr(activePt.upper_price)}
            </span>
            <span className="text-negative">
              · {t.chart.downsideWord} {formatInr(activePt.downside_price)}
            </span>
          </div>
        ) : (
          <span className="muted">{t.chart.hoverHint}</span>
        )}
        <span className="muted">{t.chart.anchorNote}</span>
      </div>

      <div className="small muted">{forecast.calibration_notice}</div>
      <div className="small muted">{t.chart.grossCentralNote}</div>

      {showDataTable ? (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>{t.chart.colDay}</th>
                <th>{t.chart.colDate}</th>
                <th className="num-col">{t.chart.colDownside}</th>
                <th className="num-col">{t.chart.colLower}</th>
                <th className="num-col">{t.chart.colCentral}</th>
                <th className="num-col">{t.chart.colUpper}</th>
              </tr>
            </thead>
            <tbody className="mono">
              {geometry.series.map((pt) => (
                <tr key={pt.day_offset}>
                  <td>+{pt.day_offset}D</td>
                  <td>{pt.date_label}</td>
                  <td className="num-col text-negative">{formatInr(pt.downside_price)}</td>
                  <td className="num-col">{formatInr(pt.lower_price)}</td>
                  <td className="num-col">{formatInr(pt.central_price)}</td>
                  <td className="num-col">{formatInr(pt.upper_price)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}
