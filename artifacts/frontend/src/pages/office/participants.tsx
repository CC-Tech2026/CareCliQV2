import { useEffect, useMemo, useState } from "react";
import { useLocation, useSearch } from "wouter";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { FileText, Search } from "lucide-react";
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
import { fmtDate, planLabel } from "./format";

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
      <dd className="mt-0.5 break-words text-[13px]">{value || "—"}</dd>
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
        <SheetTitle>{p ? p.preferred_name || p.full_name : "Participant"}</SheetTitle>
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

export default function OfficeParticipantsPage() {
  const { user } = useAuth();
  const [, navigate] = useLocation();
  const openId = new URLSearchParams(useSearch()).get("id");
  const [term, setTerm] = useState("");
  const list = useOrgQuery(["office", "participants"], { queryFn: () => listOfficeParticipants() });

  const rows = useMemo(() => {
    const q = term.trim().toLowerCase();
    const all = list.data ?? [];
    if (!q) return all;
    return all.filter((p: OfficeParticipant) =>
      [p.full_name, p.preferred_name, p.ndis_number, p.phone].some((v) => (v ?? "").toLowerCase().includes(q)),
    );
  }, [list.data, term]);

  const open = (id: string | null) => navigate(id ? `/office/participants?id=${encodeURIComponent(id)}` : "/office/participants");

  return (
    <OfficeLayout>
      <OfficePageTitle
        title="Participants"
        subtitle="Contact, plan and agreement details. Clinical records stay with coordinators."
        action={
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
        }
      />

      <div className="overflow-x-auto rounded-2xl border" style={{ background: "var(--cc-surface)", borderColor: "var(--cc-border)" }}>
        <table className="w-full min-w-[640px] text-left text-[13px]">
          <thead>
            <tr style={{ color: "var(--cc-muted)" }} className="text-[11px] uppercase tracking-[0.08em]">
              <th className="px-4 py-2.5 font-semibold">Name</th>
              <th className="px-4 py-2.5 font-semibold">NDIS number</th>
              <th className="px-4 py-2.5 font-semibold">Plan ends</th>
              <th className="px-4 py-2.5 font-semibold">Managed by</th>
              <th className="px-4 py-2.5 font-semibold">Phone</th>
            </tr>
          </thead>
          <tbody>
            {list.isLoading && (
              <tr><td colSpan={5} className="px-4 py-6" style={{ color: "var(--cc-muted)" }}>Loading participants…</td></tr>
            )}
            {!list.isLoading && rows.length === 0 && (
              <tr><td colSpan={5} className="px-4 py-6" style={{ color: "var(--cc-muted)" }}>{term ? "No one matches that search." : "No participants yet."}</td></tr>
            )}
            {rows.map((p) => (
              <tr
                key={p.id}
                tabIndex={0}
                onClick={() => open(p.id)}
                onKeyDown={(e) => { if (e.key === "Enter") open(p.id); }}
                className="cursor-pointer border-t hover:bg-black/[0.02] focus:outline-none focus-visible:bg-black/[0.03]"
                style={{ borderColor: "var(--cc-border)" }}
              >
                <td className="px-4 py-2.5 font-semibold">
                  {p.preferred_name || p.full_name}
                  {p.preferred_name && <span className="ml-1.5 font-normal" style={{ color: "var(--cc-muted)" }}>({p.full_name})</span>}
                </td>
                <td className="px-4 py-2.5 tabular-nums">{p.ndis_number || "—"}</td>
                <td className="px-4 py-2.5 tabular-nums">{fmtDate(p.plan_end_date, user?.timezone)}</td>
                <td className="px-4 py-2.5">{planLabel(p.plan_management_type) ?? "—"}</td>
                <td className="px-4 py-2.5 tabular-nums">{p.phone || "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <Sheet open={!!openId} onOpenChange={(o) => { if (!o) open(null); }}>
        {openId && <ParticipantPanel id={openId} onClose={() => open(null)} />}
      </Sheet>
    </OfficeLayout>
  );
}
