import { useEffect, useMemo, useState } from "react";
import { useLocation, useSearch } from "wouter";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, FileText, Search, UsersRound } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useOrgQuery } from "@/hooks/useOrgQuery";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { useToast } from "@/hooks/use-toast";
import { OfficeLayout, OfficePageTitle } from "@/components/office/OfficeLayout";
import {
  getCurrentBillingPeriod,
  getOfficeParticipant,
  listOfficeDocuments,
  listOfficeParticipants,
  listOfficeSessionNotes,
  listParticipantAgreements,
  openOfficeDocument,
  openAgreementDocument,
  updateOfficeParticipant,
  type OfficeParticipant,
  type OfficeParticipantUpdate,
} from "@/services/officeService";
import { Avatar, Chip, Empty, FilterChips, Loading, daysUntil } from "@/components/office/OfficeKit";
import { fmtDate, planLabel, todayKey } from "./format";

const EDITABLE: { key: keyof OfficeParticipantUpdate; label: string; type?: string; long?: boolean }[] = [
  { key: "preferred_name", label: "Preferred name" },
  { key: "phone", label: "Phone", type: "tel" },
  { key: "email", label: "Email", type: "email" },
  { key: "preferred_schedule", label: "Preferred days and times", long: true },
  { key: "case_manager_name", label: "Support coordinator (external)" },
  { key: "case_manager_phone", label: "Their phone", type: "tel" },
  { key: "case_manager_email", label: "Their email", type: "email" },
];

function Field({ label, value }: { label: string; value?: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] font-semibold uppercase tracking-[0.08em]" style={{ color: "var(--cc-muted)" }}>{label}</dt>
      <dd className="mt-0.5 break-words text-[13px]">{value || <span style={{ color: "var(--cc-muted)" }}>Not recorded</span>}</dd>
    </div>
  );
}

function ParticipantPanel({ id, onClose }: { id: string; onClose: () => void }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const participant = useOrgQuery(["office", "participant", id], { queryFn: () => getOfficeParticipant(id) });
  const agreements = useOrgQuery(["office", "participant", id, "agreements"], { queryFn: () => listParticipantAgreements(id) });
  const billing = useOrgQuery(["office", "participant", id, "billing"], { queryFn: () => getCurrentBillingPeriod(id) });
  const documents = useOrgQuery(["office", "participant", id, "documents"], { queryFn: () => listOfficeDocuments(id) });
  const clinical = documents.data?.clinical_access === true;
  const notes = useOrgQuery(["office", "participant", id, "notes"], { queryFn: () => listOfficeSessionNotes(id), enabled: clinical });
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<OfficeParticipantUpdate>({});

  useEffect(() => {
    if (participant.data) {
      const p = participant.data;
      setDraft(Object.fromEntries(EDITABLE.map(({ key }) => [key, p[key] ?? ""])) as OfficeParticipantUpdate);
    }
  }, [participant.data]);

  const save = useMutation({
    mutationFn: () => updateOfficeParticipant(id, draft),
    onSuccess: () => {
      toast({ title: "Details saved" });
      setEditing(false);
      void qc.invalidateQueries({ predicate: (q) => q.queryKey.includes("office") });
    },
    onError: (e: Error) => toast({ title: "Not saved", description: e.message, variant: "destructive" }),
  });

  const p = participant.data;
  return (
    <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-lg">
      <SheetHeader>
        <SheetTitle className="flex items-center gap-3">
          {p && <Avatar name={p.preferred_name || p.full_name} size={40} />}
          {p ? p.preferred_name || p.full_name : "Participant"}
        </SheetTitle>
        <SheetDescription>
          {p?.preferred_name ? `${p.full_name} · ` : ""}NDIS {p?.ndis_number || "number not recorded"}
        </SheetDescription>
      </SheetHeader>

      {participant.isLoading && <p className="mt-6 text-sm" style={{ color: "var(--cc-muted)" }}>Loading…</p>}
      {participant.isError && <p className="mt-6 text-sm">This participant couldn't be opened.</p>}

      {p && (
        <div className="mt-5 space-y-6">
          <section>
            <h3 className="mb-2 text-[13px] font-black">Plan</h3>
            <dl className="grid grid-cols-2 gap-3">
              <Field label="Plan" value={p.plan_start_date || p.plan_end_date ? `${fmtDate(p.plan_start_date)} to ${fmtDate(p.plan_end_date)}` : undefined} />
              <Field label="Managed by" value={planLabel(p.plan_management_type)} />
              <Field label="Next review" value={fmtDate(p.upcoming_review_date)} />
              <Field label="Date of birth" value={fmtDate(p.date_of_birth)} />
              <div className="col-span-2"><Field label="Address" value={p.address} /></div>
            </dl>
          </section>

          <section>
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-[13px] font-black">Contact and schedule</h3>
              {!editing && <Button size="sm" variant="outline" onClick={() => setEditing(true)}>Edit</Button>}
            </div>
            {editing ? (
              <form
                className="space-y-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  save.mutate();
                }}
              >
                {EDITABLE.map(({ key, label, type, long }) => (
                  <div key={key} className="space-y-1">
                    <Label htmlFor={`office-${key}`}>{label}</Label>
                    {long ? (
                      <Textarea id={`office-${key}`} value={draft[key] ?? ""} onChange={(e) => setDraft((d) => ({ ...d, [key]: e.target.value }))} rows={3} />
                    ) : (
                      <Input id={`office-${key}`} type={type ?? "text"} value={draft[key] ?? ""} onChange={(e) => setDraft((d) => ({ ...d, [key]: e.target.value }))} />
                    )}
                  </div>
                ))}
                <div className="flex gap-2 pt-1">
                  <Button type="submit" loading={save.isPending}>Save</Button>
                  <Button type="button" variant="ghost" onClick={() => setEditing(false)}>Cancel</Button>
                </div>
                <p className="text-[12px]" style={{ color: "var(--cc-muted)" }}>
                  Plan dates, funding, NDIS number and address are changed by a coordinator or the director.
                </p>
              </form>
            ) : (
              <dl className="grid grid-cols-2 gap-3">
                <Field label="Phone" value={p.phone} />
                <Field label="Email" value={p.email} />
                <div className="col-span-2"><Field label="Preferred days and times" value={p.preferred_schedule} /></div>
                <Field label="Support coordinator" value={p.case_manager_name} />
                <Field label="Their contact" value={[p.case_manager_phone, p.case_manager_email].filter(Boolean).join(" · ")} />
              </dl>
            )}
          </section>

          <section>
            <h3 className="mb-2 text-[13px] font-black">Service agreements</h3>
            {agreements.isLoading ? <p className="text-[13px]" style={{ color: "var(--cc-muted)" }}>Loading…</p> : (agreements.data ?? []).length === 0 ? (
              <p className="text-[13px]" style={{ color: "var(--cc-muted)" }}>No service agreements yet.</p>
            ) : (
              <ul className="divide-y rounded-xl border" style={{ borderColor: "var(--cc-border)" }}>
                {(agreements.data ?? []).map((a) => (
                  <li key={a.id} className="flex items-center gap-3 px-3 py-2.5">
                    <div className="min-w-0 flex-1">
                      <div className="text-[13px] font-semibold capitalize">{(a.status || "draft").replace(/_/g, " ")}</div>
                      <div className="text-[12px]" style={{ color: "var(--cc-muted)" }}>{fmtDate(a.start_date)} to {fmtDate(a.end_date)}</div>
                    </div>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => openAgreementDocument(a.id).catch((e: Error) => toast({ title: e.message, variant: "destructive" }))}
                    >
                      <FileText /> Open
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section>
            <h3 className="mb-2 text-[13px] font-black">Billing</h3>
            <p className="text-[13px]">
              {billing.data?.current_plan_management_type
                ? `Billed as ${planLabel(billing.data.current_plan_management_type)}`
                : billing.isLoading ? "Loading…" : "No billing period open yet."}
              {billing.data?.open_period?.started_at ? `, since ${fmtDate(billing.data.open_period.started_at)}` : ""}
            </p>
            {billing.data?.message && <p className="mt-1 text-[12px]" style={{ color: "#B45309" }}>{billing.data.message}</p>}
          </section>

          <section>
            <h3 className="mb-2 text-[13px] font-black">Documents</h3>
            {documents.isLoading ? <p className="text-[13px]" style={{ color: "var(--cc-muted)" }}>Loading…</p> : (documents.data?.documents ?? []).length === 0 ? (
              <p className="text-[13px]" style={{ color: "var(--cc-muted)" }}>
                No {clinical ? "" : "office "}documents yet.
              </p>
            ) : (
              <ul className="divide-y rounded-xl border" style={{ borderColor: "var(--cc-border)" }}>
                {(documents.data?.documents ?? []).map((d) => (
                  <li key={d.id} className="flex items-center gap-3 px-3 py-2.5">
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[13px] font-semibold">{d.title || d.category_label}</div>
                      <div className="text-[12px]" style={{ color: "var(--cc-muted)" }}>
                        {d.category_label}{d.document_date ? ` · ${fmtDate(d.document_date)}` : ""}
                      </div>
                    </div>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => openOfficeDocument(id, d.id).catch((e: Error) => toast({ title: e.message, variant: "destructive" }))}
                    >
                      <FileText /> Open
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            {!clinical && !documents.isLoading && (
              <p className="mt-1.5 text-[12px]" style={{ color: "var(--cc-muted)" }}>
                Clinical documents and session notes need clinical access from your managing director.
              </p>
            )}
          </section>

          {clinical && (
            <section>
              <h3 className="mb-1 text-[13px] font-black">Session notes</h3>
              <p className="mb-2 text-[12px]" style={{ color: "var(--cc-muted)" }}>
                Read only, through your temporary clinical access. Every look is recorded.
              </p>
              {notes.isLoading ? <p className="text-[13px]" style={{ color: "var(--cc-muted)" }}>Loading…</p> : (notes.data ?? []).length === 0 ? (
                <p className="text-[13px]" style={{ color: "var(--cc-muted)" }}>No sessions recorded yet.</p>
              ) : (
                <ul className="space-y-2">
                  {(notes.data ?? []).map((n) => (
                    <li key={n.id} className="rounded-xl border px-3 py-2.5" style={{ borderColor: "var(--cc-border)" }}>
                      <div className="text-[12px] font-semibold" style={{ color: "var(--cc-muted)" }}>
                        {fmtDate(n.session_date)}{n.worker_name ? ` · ${n.worker_name}` : ""}
                      </div>
                      {n.withheld ? (
                        <p className="mt-1 text-[13px] italic" style={{ color: "var(--cc-muted)" }}>
                          This note isn't shown: it records a restrictive practice. A coordinator or the director can read it.
                        </p>
                      ) : (
                        <>
                          {n.note && <p className="mt-1 whitespace-pre-wrap text-[13px]">{n.note}</p>}
                          {n.progress_toward_goals && (
                            <p className="mt-1 text-[12px]"><span className="font-semibold">Goals: </span>{n.progress_toward_goals}</p>
                          )}
                        </>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}

          <Button variant="ghost" onClick={onClose}>Close</Button>
        </div>
      )}
    </SheetContent>
  );
}

type PlanFilter = "all" | "ending" | "ndia" | "plan" | "self";

function planKey(value?: string | null): "ndia" | "plan" | "self" | null {
  const label = planLabel(value);
  if (!label) return null;
  if (label.startsWith("NDIA")) return "ndia";
  if (label.startsWith("Plan")) return "plan";
  if (label.startsWith("Self")) return "self";
  return null;
}

function PlanEnd({ date, today }: { date?: string | null; today: string }) {
  const days = daysUntil(date, today);
  if (!date || days === null) return <span style={{ color: "var(--cc-muted)" }}>Not recorded</span>;
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <span className="tabular-nums">{fmtDate(date)}</span>
      {days < 0 ? <Chip tone="red">Ended</Chip> : days <= 60 ? <Chip tone="amber">{days === 0 ? "Ends today" : `${days} days left`}</Chip> : null}
    </span>
  );
}

export default function OfficeParticipantsPage() {
  const { user } = useAuth();
  const [, navigate] = useLocation();
  const openId = new URLSearchParams(useSearch()).get("id");
  const [term, setTerm] = useState("");
  const [filter, setFilter] = useState<PlanFilter>("all");
  const today = todayKey(user?.timezone);
  const list = useOrgQuery(["office", "participants"], { queryFn: () => listOfficeParticipants() });
  const all = useMemo(
    () => [...(list.data ?? [])].sort((a, b) => (a.preferred_name || a.full_name).localeCompare(b.preferred_name || b.full_name)),
    [list.data],
  );

  const rows = useMemo(() => {
    const endingSoon = (p: OfficeParticipant) => {
      const d = daysUntil(p.plan_end_date, today);
      return d !== null && d <= 60;
    };
    const q = term.trim().toLowerCase();
    let out = all;
    if (filter === "ending") out = out.filter(endingSoon).sort((a, b) => (a.plan_end_date ?? "").localeCompare(b.plan_end_date ?? ""));
    else if (filter !== "all") out = out.filter((p) => planKey(p.plan_management_type) === filter);
    if (q) {
      out = out.filter((p) =>
        [p.full_name, p.preferred_name, p.ndis_number, p.phone, p.case_manager_name].some((v) => (v ?? "").toLowerCase().includes(q)),
      );
    }
    return out;
  }, [all, term, filter, today]);

  const endingCount = all.filter((p) => {
    const d = daysUntil(p.plan_end_date, today);
    return d !== null && d <= 60;
  }).length;
  const byPlan = (k: "ndia" | "plan" | "self") => all.filter((p) => planKey(p.plan_management_type) === k).length;
  const planOptions = (
    [
      ["ndia", "NDIA managed"],
      ["plan", "Plan managed"],
      ["self", "Self managed"],
    ] as const
  )
    .map(([value, label]) => ({ value, label, count: byPlan(value) }))
    .filter((o) => o.count > 0);

  const open = (id: string | null) => navigate(id ? `/office/participants?id=${encodeURIComponent(id)}` : "/office/participants");
  const name = (p: OfficeParticipant) => p.preferred_name || p.full_name;
  const narrowed = !!term.trim() || filter !== "all";

  return (
    <OfficeLayout>
      <OfficePageTitle
        title="Participants"
        info="Contact, plan and agreement details for everyone your practice supports. Clinical records stay with practitioners unless your director gives you temporary access."
        subtitle={list.isLoading ? undefined : `${all.length} ${all.length === 1 ? "participant" : "participants"}`}
      />

      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <FilterChips<PlanFilter>
          label="Show"
          value={filter}
          onChange={setFilter}
          options={[
            { value: "all", label: "All", count: all.length },
            { value: "ending", label: "Plan ending soon", count: endingCount },
            ...planOptions,
          ]}
        />
        <div className="relative w-full sm:w-72">
          <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2" style={{ color: "var(--cc-muted)" }} />
          <Input
            id="office-participant-search"
            aria-label="Search participants"
            placeholder="Name, NDIS number or phone"
            className="pl-9"
            value={term}
            onChange={(e) => setTerm(e.target.value)}
          />
        </div>
      </div>

      <div className="overflow-hidden rounded-2xl border" style={{ background: "var(--cc-surface)", borderColor: "var(--cc-border)" }}>
        {list.isLoading ? (
          <Loading text="Loading participants" />
        ) : list.isError ? (
          <Empty title="Participants couldn't be loaded" text="Refresh the page to try again." />
        ) : rows.length === 0 ? (
          <Empty
            icon={UsersRound}
            title={narrowed ? "No one matches" : "No participants yet"}
            text={narrowed ? "Try another search or filter." : "People show here once a coordinator makes them active from Onboarding."}
          />
        ) : (
          <>
            {/* Phones: one card per person. */}
            <ul className="divide-y divide-[var(--cc-border)] md:hidden">
              {rows.map((p) => (
                <li key={p.id}>
                  <button type="button" onClick={() => open(p.id)} className="flex w-full items-start gap-3 px-4 py-3 text-left hover:bg-[var(--cc-soft)]">
                    <Avatar name={name(p)} />
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="truncate text-[14px] font-semibold">{name(p)}</div>
                      <div className="text-[12px]" style={{ color: "var(--cc-muted)" }}>
                        {[planLabel(p.plan_management_type), p.phone].filter(Boolean).join(" · ") || "No details yet"}
                      </div>
                      <div className="text-[12px]">
                        <PlanEnd date={p.plan_end_date} today={today} />
                      </div>
                    </div>
                    <ChevronRight size={16} className="mt-2 shrink-0" style={{ color: "var(--cc-muted)" }} />
                  </button>
                </li>
              ))}
            </ul>

            {/* Wider screens: a table. */}
            <table className="hidden w-full text-left text-[13px] md:table">
              <thead>
                <tr style={{ color: "var(--cc-muted)" }} className="text-[11px] uppercase tracking-[0.08em]">
                  <th className="px-4 py-2.5 font-semibold">Name</th>
                  <th className="px-4 py-2.5 font-semibold">Plan ends</th>
                  <th className="px-4 py-2.5 font-semibold">Managed by</th>
                  <th className="hidden px-4 py-2.5 font-semibold lg:table-cell">Support coordinator</th>
                  <th className="px-4 py-2.5 font-semibold">Phone</th>
                  <th className="w-8">
                    <span className="sr-only">Open</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((p) => (
                  <tr
                    key={p.id}
                    tabIndex={0}
                    onClick={() => open(p.id)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") open(p.id);
                    }}
                    className="group cursor-pointer border-t transition-colors hover:bg-[var(--cc-soft)] focus:outline-none focus-visible:bg-[var(--cc-soft)]"
                    style={{ borderColor: "var(--cc-border)" }}
                  >
                    <td className="px-4 py-2.5">
                      <div className="flex items-center gap-3">
                        <Avatar name={name(p)} />
                        <div className="min-w-0">
                          <div className="truncate font-semibold">{name(p)}</div>
                          <div className="truncate text-[12px] tabular-nums" style={{ color: "var(--cc-muted)" }}>
                            {p.preferred_name ? `${p.full_name} · ` : ""}NDIS {p.ndis_number || "not recorded"}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-2.5">
                      <PlanEnd date={p.plan_end_date} today={today} />
                    </td>
                    <td className="px-4 py-2.5">{planLabel(p.plan_management_type) ?? <span style={{ color: "var(--cc-muted)" }}>Not recorded</span>}</td>
                    <td className="hidden px-4 py-2.5 lg:table-cell">{p.case_manager_name || <span style={{ color: "var(--cc-muted)" }}>None</span>}</td>
                    <td className="px-4 py-2.5 tabular-nums">{p.phone || <span style={{ color: "var(--cc-muted)" }}>None</span>}</td>
                    <td className="pr-3">
                      <ChevronRight size={16} className="opacity-0 transition-opacity group-hover:opacity-100" style={{ color: "var(--cc-muted)" }} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </div>

      <Sheet open={!!openId} onOpenChange={(o) => { if (!o) open(null); }}>
        {openId && <ParticipantPanel id={openId} onClose={() => open(null)} />}
      </Sheet>
    </OfficeLayout>
  );
}
