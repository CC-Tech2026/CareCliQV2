import { useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Clock, Download, FileArchive, Loader2, TriangleAlert } from "lucide-react";
import { ParticipantPortalShell } from "@/components/participant-portal/ParticipantPortalShell";
import { useViewingParticipant } from "@/components/participant-portal/ParticipantPortalContext";
import { useToast } from "@/hooks/use-toast";
import {
  downloadAllInvoices,
  downloadInvoicePdf,
  listMyInvoices,
  type ParticipantInvoice,
} from "@/services/participantPortalService";

const TEXT = "var(--cc-text)";
const MUTED = "var(--cc-muted)";
const BORDER = "var(--cc-border)";
const SOFT = "var(--cc-soft)";
const SURFACE = "var(--cc-surface)";
const PLUM = "var(--cc-plum)";
const AMBER = "#9A5B0A";
const AMBER_SOFT = "#FBF2E6";

// The backend only returns issued, sent, overdue and paid invoices.
type Bucket = "paid" | "awaiting" | "overdue";

function bucketOf(status: string): Bucket {
  if (status === "paid") return "paid";
  if (status === "overdue") return "overdue";
  return "awaiting";
}

// Translucent tints so tiles and pills read on light and dark surfaces;
// labels keep a strong accent for contrast.
const BUCKETS: Record<Bucket, { label: string; accent: string; tint: string; icon: typeof Clock }> = {
  paid: { label: "Paid", accent: "#1F7A4D", tint: "rgba(31, 122, 77, 0.12)", icon: CheckCircle2 },
  awaiting: { label: "Awaiting payment", accent: "#B45309", tint: "rgba(180, 83, 9, 0.12)", icon: Clock },
  overdue: { label: "Overdue", accent: "#C0392B", tint: "rgba(192, 57, 43, 0.12)", icon: TriangleAlert },
};

function formatDate(value?: string | null) {
  if (!value) return "N/A";
  return new Date(value).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" });
}

function formatShortDate(value?: string | null) {
  if (!value) return "N/A";
  return new Date(value).toLocaleDateString("en-AU", { day: "numeric", month: "short" });
}

const money = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" });

function StatusPill({ status }: { status: string }) {
  const b = BUCKETS[bucketOf(status)];
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium" style={{ color: TEXT }}>
      <span aria-hidden className="h-1.5 w-1.5 rounded-full" style={{ background: b.accent }} />
      {b.label}
    </span>
  );
}

function period(inv: ParticipantInvoice) {
  if (!inv.period_start && !inv.period_end) return "Not stated";
  return `${formatShortDate(inv.period_start)} to ${formatDate(inv.period_end)}`;
}

function DownloadButton({ busy, label, onClick }: { busy: boolean; label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={busy}
      aria-label={label}
      title="Download PDF"
      className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[12px] font-bold transition-colors hover:bg-black/5 disabled:opacity-60"
      style={{ color: PLUM }}
    >
      {busy ? <Loader2 size={15} className="animate-spin" /> : <Download size={15} />}
      <span className="hidden md:inline">Download</span>
    </button>
  );
}

export default function ParticipantInvoicesPage() {
  const { participantId } = useViewingParticipant();
  const { toast } = useToast();
  const [invoices, setInvoices] = useState<ParticipantInvoice[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [zipping, setZipping] = useState(false);

  async function downloadOne(invoice: ParticipantInvoice) {
    if (!participantId) return;
    setDownloadingId(invoice.id);
    try {
      await downloadInvoicePdf(participantId, invoice);
    } catch (e) {
      toast({ title: "Couldn't download invoice", description: e instanceof Error ? e.message : String(e), variant: "destructive" });
    } finally {
      setDownloadingId(null);
    }
  }

  async function downloadAll() {
    if (!participantId || !invoices?.length) return;
    setZipping(true);
    try {
      await downloadAllInvoices(participantId, invoices);
    } catch (e) {
      toast({ title: "Couldn't download invoices", description: e instanceof Error ? e.message : String(e), variant: "destructive" });
    } finally {
      setZipping(false);
    }
  }

  useEffect(() => {
    if (!participantId) return;
    let cancelled = false;
    setInvoices(null);
    setLoadError(null);
    listMyInvoices(participantId)
      .then((data) => { if (!cancelled) setInvoices(data); })
      .catch((e) => {
        if (cancelled) return;
        setLoadError(e instanceof Error ? e.message : "Could not load invoices.");
        setInvoices([]);
      });
    return () => { cancelled = true; };
  }, [participantId]);

  const totals: Record<Bucket, { count: number; amount: number }> = {
    paid: { count: 0, amount: 0 },
    awaiting: { count: 0, amount: 0 },
    overdue: { count: 0, amount: 0 },
  };
  for (const inv of invoices ?? []) {
    const t = totals[bucketOf(inv.status)];
    t.count += 1;
    t.amount += Number(inv.total_amount) || 0;
  }

  return (
    <ParticipantPortalShell>
      <div className="space-y-6">
        <div>
          <h1 className="text-xl font-semibold" style={{ color: TEXT, fontFamily: "var(--app-font-display)" }}>Invoices</h1>
          <p className="mt-1 text-sm" style={{ color: MUTED }}>Billing for the supports you've received.</p>
        </div>

        {loadError && (
          <div className="flex items-center gap-2 rounded-xl border p-4" style={{ borderColor: AMBER, background: AMBER_SOFT }}>
            <AlertTriangle size={15} style={{ color: AMBER }} className="shrink-0" />
            <p className="text-[12px] font-bold" style={{ color: AMBER }}>Couldn't load invoices: {loadError}</p>
          </div>
        )}

        {/* ── Summary strip ─────────────────────────────────────── */}
        <ul className="grid grid-cols-3 gap-px overflow-hidden rounded-xl border" style={{ borderColor: BORDER, background: BORDER }}>
          {(Object.keys(BUCKETS) as Bucket[]).map((key) => {
            const b = BUCKETS[key];
            const t = totals[key];
            return (
              <li key={key} className="px-4 py-3.5 sm:px-5" style={{ background: SURFACE }}>
                <p className="flex items-center gap-1.5 text-xs font-medium" style={{ color: MUTED }}>
                  <span aria-hidden className="h-1.5 w-1.5 rounded-full" style={{ background: b.accent }} />
                  {b.label}
                </p>
                <p className="mt-1 text-lg font-semibold tabular-nums leading-tight sm:text-xl" style={{ color: TEXT }}>
                  {invoices === null ? "..." : money.format(t.amount)}
                </p>
                <p className="mt-0.5 text-xs" style={{ color: key === "overdue" && t.count > 0 ? b.accent : MUTED }}>
                  {invoices === null ? "" : t.count === 0 ? "None" : `${t.count} ${t.count === 1 ? "invoice" : "invoices"}`}
                </p>
              </li>
            );
          })}
        </ul>

        {/* ── Invoice list ──────────────────────────────────────── */}
        <section className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-base font-semibold" style={{ color: TEXT, fontFamily: "var(--app-font-display)" }}>All invoices</h2>
            {invoices && invoices.length > 0 && (
              <button
                type="button"
                onClick={downloadAll}
                disabled={zipping}
                className="inline-flex min-h-11 items-center gap-2 rounded-lg border px-3 text-[13px] font-semibold transition-colors hover:bg-[var(--cc-soft)] disabled:opacity-60 md:min-h-8"
                style={{ borderColor: BORDER, color: TEXT, background: SURFACE }}
              >
                {zipping ? <Loader2 size={15} className="animate-spin" /> : <FileArchive size={15} />}
                {zipping ? "Preparing zip…" : "Download all (.zip)"}
              </button>
            )}
          </div>

          {invoices === null ? (
            <div className="space-y-2 rounded-xl border p-4" style={{ borderColor: BORDER, background: SURFACE }}>
              {[0, 1, 2].map((i) => <div key={i} className="h-10 animate-pulse rounded-lg" style={{ background: SOFT }} />)}
            </div>
          ) : invoices.length === 0 ? (
            <p className="rounded-xl border py-8 text-center text-[13px]" style={{ color: MUTED, borderColor: BORDER, background: SURFACE }}>No invoices yet.</p>
          ) : (
            <div className="overflow-hidden rounded-xl border" style={{ borderColor: BORDER, background: SURFACE }}>
              {/* Desktop / tablet: table */}
              <table className="hidden w-full text-left sm:table">
                <thead style={{ background: "var(--cc-grid-header)" }}>
                  <tr className="text-xs font-medium" style={{ color: MUTED }}>
                    <th className="px-5 py-2.5 font-medium">Invoice</th>
                    <th className="py-2.5 pr-3 font-medium">Period</th>
                    <th className="py-2.5 pr-3 font-medium">Date</th>
                    <th className="py-2.5 pr-3 text-right font-medium">Amount</th>
                    <th className="py-2.5 pl-4 pr-3 font-medium">Status</th>
                    <th className="py-2.5 pr-3"><span className="sr-only">Download</span></th>
                  </tr>
                </thead>
                <tbody>
                  {invoices.map((inv) => (
                    <tr key={inv.id} className="border-t text-[13px]" style={{ borderColor: BORDER }}>
                      <td className="px-5 py-3 font-semibold tabular-nums" style={{ color: TEXT }}>{inv.invoice_number}</td>
                      <td className="py-3 pr-3" style={{ color: MUTED }}>{period(inv)}</td>
                      <td className="py-3 pr-3" style={{ color: TEXT }}>{formatDate(inv.invoice_date)}</td>
                      <td className="py-3 pr-3 text-right font-semibold tabular-nums" style={{ color: TEXT }}>{money.format(Number(inv.total_amount) || 0)}</td>
                      <td className="py-3 pl-4 pr-3"><StatusPill status={inv.status} /></td>
                      <td className="py-3 pr-3 text-right">
                        <DownloadButton
                          busy={downloadingId === inv.id}
                          label={`Download invoice ${inv.invoice_number}`}
                          onClick={() => downloadOne(inv)}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>

              {/* Phones: stacked rows */}
              <ul className="divide-y divide-[var(--cc-border)] sm:hidden">
                {invoices.map((inv) => (
                  <li key={inv.id} className="flex items-center gap-3 px-4 py-3">
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold" style={{ color: TEXT }}>{inv.invoice_number}</p>
                      <p className="text-[13px]" style={{ color: MUTED }}>{formatDate(inv.invoice_date)}</p>
                      <div className="mt-1.5"><StatusPill status={inv.status} /></div>
                    </div>
                    <p className="text-sm font-semibold" style={{ color: TEXT }}>{money.format(Number(inv.total_amount) || 0)}</p>
                    <DownloadButton
                      busy={downloadingId === inv.id}
                      label={`Download invoice ${inv.invoice_number}`}
                      onClick={() => downloadOne(inv)}
                    />
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      </div>
    </ParticipantPortalShell>
  );
}
