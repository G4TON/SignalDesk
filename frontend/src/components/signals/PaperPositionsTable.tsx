import { useState } from "react";
import { useLanguage } from "../../context/LanguageContext";
import type { PaperPositionOut } from "../../types/api";
import { formatInr, formatSignedPct } from "../../utils/format";

interface PaperPositionsTableProps {
  positions: PaperPositionOut[];
  submittingTrade: boolean;
  onClosePosition: (instrumentId: string, partialQty?: number) => Promise<void>;
}

/**
 * Displays all open positions across the active portfolio regardless of the selected
 * top stock, including excl/incl fee P&L, stop/target distances, and partial/full close actions.
 */
export function PaperPositionsTable({
  positions,
  submittingTrade,
  onClosePosition,
}: PaperPositionsTableProps) {
  const { t } = useLanguage();
  const [partialQtyMap, setPartialQtyMap] = useState<Record<string, string>>({});

  return (
    <div className="panel-elevated stack-sm">
      <div className="split-row">
        <strong>
          {t.paperTrading.positionsLabel} ({positions.length})
        </strong>
        <span className="small muted">{t.paperTrading.allPositionsNote}</span>
      </div>

      {positions.length === 0 ? (
        <div className="small muted">{t.paperTrading.noOpenPositions}</div>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>{t.paperTrading.colStock}</th>
                <th className="num-col">{t.paperTrading.colQty}</th>
                <th className="num-col">{t.paperTrading.colAvg}</th>
                <th className="num-col">{t.paperTrading.colPrice}</th>
                <th className="num-col">P&amp;L ({t.paperTrading.exclFees})</th>
                <th className="num-col">P&amp;L ({t.paperTrading.inclFees})</th>
                <th className="num-col">{t.paperTrading.stopTargetCol}</th>
                <th>{t.paperTrading.colStatus}</th>
                <th>{t.paperTrading.actionsCol}</th>
              </tr>
            </thead>
            <tbody className="mono small">
              {positions.map((pos) => {
                const exclPnl = pos.unrealized_pnl_excl_fees ?? pos.unrealized_pnl;
                const inclPnl = pos.unrealized_pnl_incl_fees ?? pos.unrealized_pnl;
                const partialVal = Number(partialQtyMap[pos.instrument_id] ?? "");
                const validPartial =
                  Boolean(partialQtyMap[pos.instrument_id]) &&
                  Number.isInteger(partialVal) &&
                  partialVal >= 1 &&
                  partialVal <= pos.quantity;

                return (
                  <tr key={pos.instrument_id}>
                    <td>
                      {pos.ticker}{" "}
                      <span className="badge badge-neutral" style={{ fontSize: 10 }}>
                        {pos.product_type ?? "DELIVERY"}
                      </span>
                    </td>
                    <td className="num-col">{pos.quantity}</td>
                    <td className="num-col">{formatInr(pos.average_price)}</td>
                    <td className="num-col">
                      {formatInr(pos.current_price ?? pos.average_price)}
                    </td>
                    <td
                      className={`num-col ${exclPnl >= 0 ? "text-positive" : "text-negative"}`}
                    >
                      {formatInr(exclPnl)} ({formatSignedPct(pos.return_pct_excl_fees ?? 0)})
                    </td>
                    <td
                      className={`num-col ${inclPnl >= 0 ? "text-positive" : "text-negative"}`}
                    >
                      {formatInr(inclPnl)} ({formatSignedPct(pos.return_pct_incl_fees ?? 0)})
                    </td>
                    <td className="num-col">
                      {pos.stop_loss_price ? formatInr(pos.stop_loss_price) : "—"}
                      {pos.distance_to_stop_pct !== undefined && pos.distance_to_stop_pct !== null
                        ? ` (${formatSignedPct(pos.distance_to_stop_pct)})`
                        : ""}
                      {" / "}
                      {pos.take_profit_price ? formatInr(pos.take_profit_price) : "—"}
                      {pos.distance_to_target_pct !== undefined &&
                      pos.distance_to_target_pct !== null
                        ? ` (${formatSignedPct(pos.distance_to_target_pct)})`
                        : ""}
                    </td>
                    <td>
                      {pos.trigger_status && pos.trigger_status !== "NONE" ? (
                        <span
                          className={`badge ${
                            pos.trigger_status === "TARGET_HIT"
                              ? "badge-positive"
                              : "badge-danger"
                          }`}
                        >
                          {pos.trigger_status}
                        </span>
                      ) : (
                        <span className="muted">OPEN</span>
                      )}
                    </td>
                    <td>
                      <div className="row-wrap">
                        <input
                          aria-label={`Partial sell qty for ${pos.ticker}`}
                          className="input mono"
                          style={{ width: 62, padding: "2px 6px", fontSize: 12 }}
                          type="number"
                          min={1}
                          max={pos.quantity}
                          placeholder="Qty"
                          value={partialQtyMap[pos.instrument_id] ?? ""}
                          onChange={(e) =>
                            setPartialQtyMap((prev) => ({
                              ...prev,
                              [pos.instrument_id]: e.target.value,
                            }))
                          }
                        />
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={submittingTrade || !validPartial}
                          onClick={() => void onClosePosition(pos.instrument_id, partialVal)}
                        >
                          {t.paperTrading.partialSellBtn}
                        </button>
                        <button
                          type="button"
                          className="btn btn-danger btn-sm"
                          disabled={submittingTrade}
                          onClick={() => void onClosePosition(pos.instrument_id)}
                        >
                          {t.paperTrading.closeBtn}
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
