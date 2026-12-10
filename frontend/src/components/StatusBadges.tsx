import {
  AlertOctagon,
  AlertTriangle,
  Ban,
  CheckCircle2,
  Clock,
  Eye,
  HelpCircle,
  Lock,
  PauseCircle,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  TrendingUp,
  XCircle,
} from "lucide-react";
import { useLanguage } from "../context/LanguageContext";
import type {
  FactualStatus,
  FakeDisputeStatus,
  RunScope,
  SecurityStatus,
  SignalState,
} from "../types/api";

export function SignalStateBadge({ state }: { state: SignalState }) {
  const { t } = useLanguage();
  const label = t.badges.signalStates[state];
  switch (state) {
    case "BUY_CONDITION_MET":
      return (
        <span className="badge badge-positive" aria-label={label}>
          <TrendingUp size={13} aria-hidden="true" />
          {label}
        </span>
      );
    case "HOLD":
      return (
        <span className="badge badge-info" aria-label={label}>
          <CheckCircle2 size={13} aria-hidden="true" />
          {label}
        </span>
      );
    case "WATCH":
      return (
        <span className="badge badge-warning" aria-label={label}>
          <Eye size={13} aria-hidden="true" />
          {label}
        </span>
      );
    case "EXIT_CONDITION_MET":
      return (
        <span className="badge badge-negative" aria-label={label}>
          <AlertOctagon size={13} aria-hidden="true" />
          {label}
        </span>
      );
    case "RECHECK_REQUIRED":
      return (
        <span className="badge badge-warning" aria-label={label}>
          <RefreshCw size={13} aria-hidden="true" />
          {label}
        </span>
      );
    case "WAIT":
      return (
        <span className="badge badge-warning" aria-label={label}>
          <PauseCircle size={13} aria-hidden="true" />
          {label}
        </span>
      );
    case "EXPIRED":
      return (
        <span className="badge badge-neutral" aria-label={label}>
          <Clock size={13} aria-hidden="true" />
          {label}
        </span>
      );
    case "CLOSED":
      return (
        <span className="badge badge-neutral" aria-label={label}>
          <Lock size={13} aria-hidden="true" />
          {label}
        </span>
      );
    case "NO_SIGNAL":
    default:
      return (
        <span className="badge badge-neutral" aria-label={label}>
          <HelpCircle size={13} aria-hidden="true" />
          {label}
        </span>
      );
  }
}

export function FactualStatusBadge({ status }: { status: FactualStatus }) {
  const { t } = useLanguage();
  const label = t.badges.factualStatuses[status];
  switch (status) {
    case "VERIFIED":
      return (
        <span className="badge badge-positive" title={label}>
          <CheckCircle2 size={12} aria-hidden="true" />
          {label}
        </span>
      );
    case "CONTRADICTED":
      return (
        <span className="badge badge-negative" title={label}>
          <XCircle size={12} aria-hidden="true" />
          {label}
        </span>
      );
    case "USER_CONFIRMED":
      return (
        <span className="badge badge-scenario" title={label}>
          <Sparkles size={12} aria-hidden="true" />
          {label}
        </span>
      );
    case "UNVERIFIED":
    default:
      return (
        <span className="badge badge-warning" title={label}>
          <HelpCircle size={12} aria-hidden="true" />
          {label}
        </span>
      );
  }
}

export function FakeDisputeBadge({ status }: { status: FakeDisputeStatus }) {
  const { t } = useLanguage();
  const label = t.badges.fakeStatuses[status];
  switch (status) {
    case "CONFIRMED_FALSE":
      return (
        <span className="badge badge-negative" title={label}>
          <AlertOctagon size={12} aria-hidden="true" />
          {label}
        </span>
      );
    case "OFFICIALLY_DENIED":
      return (
        <span className="badge badge-warning" title={label}>
          <AlertTriangle size={12} aria-hidden="true" />
          {label}
        </span>
      );
    case "DISPUTED":
      return (
        <span className="badge badge-warning" title={label}>
          <AlertTriangle size={12} aria-hidden="true" />
          {label}
        </span>
      );
    case "NONE":
    default:
      return (
        <span className="badge badge-neutral" title={label}>
          <CheckCircle2 size={12} aria-hidden="true" />
          {label}
        </span>
      );
  }
}

export function SecurityStatusBadge({ status }: { status: SecurityStatus }) {
  const { t } = useLanguage();
  const label = t.badges.securityStatuses[status];
  switch (status) {
    case "CLEAN":
      return (
        <span className="badge badge-positive" title={label}>
          <ShieldCheck size={12} aria-hidden="true" />
          {label}
        </span>
      );
    case "INJECTION_DETECTED":
      return (
        <span className="badge badge-warning" title={label}>
          <ShieldAlert size={12} aria-hidden="true" />
          {label}
        </span>
      );
    case "QUARANTINED":
      return (
        <span className="badge badge-negative" title={label}>
          <ShieldAlert size={12} aria-hidden="true" />
          {label}
        </span>
      );
    case "BLOCKED":
    default:
      return (
        <span className="badge badge-negative" title={label}>
          <Ban size={12} aria-hidden="true" />
          {label}
        </span>
      );
  }
}

export function RunScopeBadge({ scope }: { scope: RunScope }) {
  const { t } = useLanguage();
  const label = t.badges.scopes[scope];
  if (scope === "SCENARIO") {
    return (
      <span className="badge badge-scenario" aria-label={label}>
        <Sparkles size={12} aria-hidden="true" />
        {label}
      </span>
    );
  }
  return (
    <span className="badge badge-info" aria-label={label}>
      <ShieldCheck size={12} aria-hidden="true" />
      {label}
    </span>
  );
}
