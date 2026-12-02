/**
 * The building blocks every Settings tab uses, so the tabs share one rhythm:
 *
 *   SettingsSection  the tab's title and one line of context
 *   SettingsCard     a flat bordered card: header (title, hint, action),
 *                    body (padded, or flush for rows), optional footer
 *   SettingsRow      one setting in a flush card: words left, control right
 *   SettingsField    label, control, hint or error, stacked
 *   SettingsSaveBar  "unsaved changes" bar pinned to the bottom of the tab
 *
 * Spacing: cards are 20px (px-5) inside, 16px apart; rows are 14px tall
 * padding; labels 13px medium, hints 12px muted. Change it here, not in a tab.
 */
import type { ReactNode } from "react";
import { Check, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export function SettingsSection({
  title,
  description,
  actions,
  children,
  labelledBy,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  labelledBy?: string;
}) {
  return (
    <section className="min-w-0 space-y-4" aria-labelledby={labelledBy}>
      <header className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 pb-1">
        <div className="min-w-0 max-w-2xl">
          <h2
            id={labelledBy}
            className="text-lg font-semibold tracking-tight text-cc-text"
            style={{ fontFamily: "var(--app-font-display)" }}
          >
            {title}
          </h2>
          {description && <p className="mt-1 text-sm leading-6 text-cc-muted">{description}</p>}
        </div>
        {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
      </header>
      {children}
    </section>
  );
}

export function SettingsCard({
  title,
  description,
  action,
  footer,
  flush = false,
  className,
  children,
}: {
  title?: ReactNode;
  description?: ReactNode;
  /** Small control at the right of the header, e.g. a switch or a status. */
  action?: ReactNode;
  /** Buttons for the card, right-aligned under a hairline. */
  footer?: ReactNode;
  /** Body without padding, for SettingsRow lists and tables. */
  flush?: boolean;
  className?: string;
  children?: ReactNode;
}) {
  const hasHeader = Boolean(title || description || action);
  return (
    <div className={cn("min-w-0 overflow-hidden rounded-xl border border-cc-border bg-cc-surface", className)}>
      {hasHeader && (
        <div className="flex items-start justify-between gap-4 px-5 pt-4">
          <div className="min-w-0">
            {title && <h3 className="text-[15px] font-semibold text-cc-text">{title}</h3>}
            {description && <p className="mt-0.5 text-[13px] leading-5 text-cc-muted">{description}</p>}
          </div>
          {action && <div className="shrink-0">{action}</div>}
        </div>
      )}
      {children !== undefined && children !== null && children !== false && (
        flush ? (
          <div className={cn("divide-y divide-cc-border", hasHeader && "mt-3 border-t border-cc-border")}>{children}</div>
        ) : (
          <div className={cn("px-5 pb-5", hasHeader ? "pt-4" : "pt-5")}>{children}</div>
        )
      )}
      {!children && hasHeader && <div className="pb-4" />}
      {footer && (
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-cc-border px-5 py-3">
          {footer}
        </div>
      )}
    </div>
  );
}

/** One setting inside a flush SettingsCard. */
export function SettingsRow({
  title,
  description,
  control,
  children,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  control?: ReactNode;
  /** Extra content under the words, e.g. a form that opens when switched on. */
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("px-5 py-3.5", className)}>
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-cc-text">{title}</p>
          {description && <p className="mt-0.5 text-[13px] leading-5 text-cc-muted">{description}</p>}
        </div>
        {control && <div className="shrink-0">{control}</div>}
      </div>
      {children}
    </div>
  );
}

export function SettingsField({
  label,
  htmlFor,
  hint,
  error,
  className,
  children,
}: {
  label: ReactNode;
  htmlFor?: string;
  hint?: ReactNode;
  error?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  const helpId = htmlFor ? `${htmlFor}-help` : undefined;
  return (
    <div className={cn("min-w-0 space-y-1.5", className)}>
      <label htmlFor={htmlFor} className="block text-[13px] font-medium text-cc-text">{label}</label>
      {children}
      {(error || hint) && (
        <p
          id={helpId}
          className="text-xs leading-5"
          style={{ color: error ? "var(--cc-status-danger)" : "var(--cc-muted)" }}
        >
          {error || hint}
        </p>
      )}
    </div>
  );
}

export function SettingsLoading({ label = "Loading" }: { label?: string }) {
  return (
    <div role="status" className="flex items-center gap-2 py-2 text-[13px] text-cc-muted">
      <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
      <span>{label}</span>
    </div>
  );
}

/** Shown at the bottom of a tab once its fields differ from what's saved. */
export function SettingsSaveBar({
  visible,
  saving,
  onSave,
  onCancel,
  saveLabel = "Save changes",
}: {
  visible: boolean;
  saving: boolean;
  onSave: () => void;
  onCancel: () => void;
  saveLabel?: string;
}) {
  if (!visible) return null;
  return (
    <div
      className="sticky bottom-3 z-10 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-cc-border bg-cc-surface px-5 py-3"
      style={{ boxShadow: "var(--cc-shadow-md)" }}
    >
      <p className="text-[13px] font-medium text-cc-muted">You have unsaved changes</p>
      <div className="flex items-center gap-2">
        <Button type="button" variant="outline" onClick={onCancel} disabled={saving}>
          Cancel
        </Button>
        <Button type="button" onClick={onSave} disabled={saving} className="min-w-[8rem]">
          {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
          {saveLabel}
        </Button>
      </div>
    </div>
  );
}

/** Small "Current" / "This device" style tag. */
export function SettingsTag({ children, tone = "neutral" }: { children: ReactNode; tone?: "neutral" | "good" | "warning" | "danger" }) {
  const styles = {
    neutral: { background: "var(--cc-soft)", color: "var(--cc-text)" },
    good: { background: "var(--cc-status-success-bg)", color: "var(--cc-status-success)" },
    warning: { background: "var(--cc-status-warning-bg)", color: "var(--cc-status-warning)" },
    danger: { background: "var(--cc-status-danger-bg)", color: "var(--cc-status-danger)" },
  }[tone];
  return (
    <span className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold" style={styles}>
      {children}
    </span>
  );
}
