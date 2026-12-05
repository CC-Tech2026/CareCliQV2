/**
 * Settings > Services: the provider's own list of services (migration 282,
 * backend/app/api/organization_services.py). Booking screens offer these,
 * filling in the usual length, delivery and funding. Each provider builds its
 * own list and adds to it as it grows; archived services stay on past
 * appointments.
 */
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Archive, Loader2, Pencil, Plus, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { useToast } from "@/hooks/use-toast";
import { useOrgQuery } from "@/hooks/useOrgQuery";
import { apiFetch } from "@/lib/api-fetch";
import {
  getPracticeAdminSettings,
  savePracticeAdminSettings,
  DELIVERY_LABEL,
  FUNDING_LABEL,
  SERVICE_LABEL,
  type DeliveryMode,
  type FundingSource,
  type ServiceType,
} from "@/services/officeService";
import { SettingsCard, SettingsField, SettingsLoading, SettingsRow, SettingsSection, SettingsTag } from "./SettingsKit";

export type ProviderService = {
  id: string;
  name: string;
  kind: ServiceType;
  default_minutes: number;
  delivery_mode?: DeliveryMode | null;
  funding_source?: FundingSource | null;
  ndis_item_number?: string | null;
  medicare_item_number?: string | null;
  price_cents?: number | null;
  is_active: boolean;
  sort_order: number;
};
type Suggestion = Pick<ProviderService, "name" | "kind" | "default_minutes"> & Partial<ProviderService>;

const PATH = "/api/organization/services";
const KEY = ["settings", "services"];

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await apiFetch(url, { ...init, headers: { "Content-Type": "application/json" } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const detail = data?.detail;
    throw new Error(typeof detail === "string" ? detail : Array.isArray(detail) ? detail[0]?.msg ?? "Not saved." : "Not saved.");
  }
  return data as T;
}

const money = (cents?: number | null) =>
  cents == null ? null : (cents / 100).toLocaleString("en-AU", { style: "currency", currency: "AUD" });

function summary(s: ProviderService) {
  return [
    `${s.default_minutes} min`,
    s.delivery_mode ? DELIVERY_LABEL[s.delivery_mode] : null,
    s.funding_source ? FUNDING_LABEL[s.funding_source] : null,
    s.ndis_item_number ? `NDIS ${s.ndis_item_number}` : null,
    s.medicare_item_number ? `Medicare ${s.medicare_item_number}` : null,
    money(s.price_cents),
  ].filter(Boolean).join(" · ");
}

const selectClass =
  "h-11 md:h-9 w-full rounded-md border border-cc-border bg-cc-surface px-3 text-sm text-cc-text focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-cc-plum";

type Draft = {
  name: string;
  kind: ServiceType;
  minutes: string;
  delivery: DeliveryMode | "";
  funding: FundingSource | "";
  ndis: string;
  medicare: string;
  price: string;
};
const EMPTY: Draft = { name: "", kind: "session", minutes: "60", delivery: "", funding: "", ndis: "", medicare: "", price: "" };
const toDraft = (s: ProviderService): Draft => ({
  name: s.name,
  kind: s.kind,
  minutes: String(s.default_minutes),
  delivery: s.delivery_mode ?? "",
  funding: s.funding_source ?? "",
  ndis: s.ndis_item_number ?? "",
  medicare: s.medicare_item_number ?? "",
  price: s.price_cents == null ? "" : (s.price_cents / 100).toFixed(2),
});

function ServicePanel({
  open,
  editing,
  onClose,
  onSaved,
}: {
  open: boolean;
  editing: ProviderService | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { toast } = useToast();
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [saving, setSaving] = useState(false);
  const [lastOpened, setLastOpened] = useState<string | null>(null);
  const openKey = open ? editing?.id ?? "new" : null;
  if (openKey !== lastOpened) {
    setLastOpened(openKey);
    if (open) setDraft(editing ? toDraft(editing) : EMPTY);
  }

  const minutes = Number(draft.minutes);
  const minutesError = !Number.isInteger(minutes) || minutes < 5 || minutes > 600 ? "Between 5 and 600 minutes." : null;
  const priceError = draft.price.trim() && !/^\d+(\.\d{1,2})?$/.test(draft.price.trim()) ? "A dollar amount, like 193.99." : null;
  const nameError = !draft.name.trim() ? "Give the service a name." : null;
  const blocked = Boolean(minutesError || priceError || nameError);
  const set = <K extends keyof Draft>(key: K) => (value: Draft[K]) => setDraft((d) => ({ ...d, [key]: value }));

  async function save() {
    if (blocked) return;
    setSaving(true);
    const body = {
      name: draft.name.trim(),
      kind: draft.kind,
      default_minutes: minutes,
      delivery_mode: draft.delivery || null,
      funding_source: draft.funding || null,
      ndis_item_number: draft.ndis.trim() || null,
      medicare_item_number: draft.medicare.trim() || null,
      price_cents: draft.price.trim() ? Math.round(Number(draft.price) * 100) : null,
    };
    try {
      if (editing) await call(`${PATH}/${editing.id}`, { method: "PATCH", body: JSON.stringify(body) });
      else await call(PATH, { method: "POST", body: JSON.stringify(body) });
      toast({ title: editing ? "Service saved" : "Service added", description: body.name });
      onSaved();
      onClose();
    } catch (err) {
      toast({ title: "Not saved", description: err instanceof Error ? err.message : undefined, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  }

  return (
    <Sheet open={open} onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="flex w-full flex-col gap-0 p-0 sm:max-w-md">
        <SheetHeader className="border-b border-cc-border px-5 py-4 text-left">
          <SheetTitle>{editing ? "Edit service" : "Add a service"}</SheetTitle>
          <SheetDescription>What it's called, how long it usually runs, and how it's usually delivered and paid for. Bookings fill these in and can still be changed.</SheetDescription>
        </SheetHeader>
        <form
          id="service-form"
          className="flex-1 space-y-4 overflow-y-auto px-5 py-5"
          onSubmit={(e) => { e.preventDefault(); void save(); }}
        >
          <SettingsField label="Name" htmlFor="svc-name" error={draft.name ? nameError : undefined}>
            <Input id="svc-name" value={draft.name} maxLength={80} onChange={(e) => set("name")(e.target.value)} placeholder="e.g. Psychotherapy" autoFocus />
          </SettingsField>
          <div className="space-y-4">
            <SettingsField label="Usual length" htmlFor="svc-minutes" error={minutesError} hint={minutesError ? undefined : "Minutes"}>
              <Input id="svc-minutes" type="number" min={5} max={600} step={5} value={draft.minutes} onChange={(e) => set("minutes")(e.target.value)} />
            </SettingsField>
            <SettingsField label="Type" htmlFor="svc-kind" hint="Used to group reports">
              <select id="svc-kind" className={selectClass} value={draft.kind} onChange={(e) => set("kind")(e.target.value as ServiceType)}>
                {(Object.keys(SERVICE_LABEL) as ServiceType[]).map((k) => <option key={k} value={k}>{SERVICE_LABEL[k]}</option>)}
              </select>
            </SettingsField>
            <SettingsField label="Usually delivered" htmlFor="svc-delivery">
              <select id="svc-delivery" className={selectClass} value={draft.delivery} onChange={(e) => set("delivery")(e.target.value as DeliveryMode | "")}>
                <option value="">Choose when booking</option>
                {(Object.keys(DELIVERY_LABEL) as DeliveryMode[]).map((k) => <option key={k} value={k}>{DELIVERY_LABEL[k]}</option>)}
              </select>
            </SettingsField>
            <SettingsField label="Usually paid by" htmlFor="svc-funding">
              <select id="svc-funding" className={selectClass} value={draft.funding} onChange={(e) => set("funding")(e.target.value as FundingSource | "")}>
                <option value="">Choose when booking</option>
                {(Object.keys(FUNDING_LABEL) as FundingSource[]).map((k) => <option key={k} value={k}>{FUNDING_LABEL[k]}</option>)}
              </select>
            </SettingsField>
            <SettingsField label="NDIS item" htmlFor="svc-ndis" hint="Optional">
              <Input id="svc-ndis" value={draft.ndis} maxLength={40} onChange={(e) => set("ndis")(e.target.value)} placeholder="15_043_0128_1_3" />
            </SettingsField>
            <SettingsField label="Medicare item" htmlFor="svc-medicare" hint="Optional">
              <Input id="svc-medicare" value={draft.medicare} maxLength={20} onChange={(e) => set("medicare")(e.target.value)} placeholder="80110" />
            </SettingsField>
            <SettingsField label="Price" htmlFor="svc-price" error={priceError} hint={priceError ? undefined : "Optional, in dollars"}>
              <Input id="svc-price" inputMode="decimal" value={draft.price} onChange={(e) => set("price")(e.target.value)} placeholder="193.99" />
            </SettingsField>
          </div>
        </form>
        <SheetFooter className="flex-row justify-end gap-2 border-t border-cc-border px-5 py-3">
          <Button variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button type="submit" form="service-form" disabled={saving || blocked}>
            {saving && <Loader2 className="h-4 w-4 animate-spin" />}
            {editing ? "Save service" : "Add service"}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

/** Whether this provider has support workers on rostered shifts. Off for a
 *  practice whose clients only see practitioners at appointments: the roster,
 *  shift checks, travel claims, payroll and worker matching then leave the
 *  menus (useUsesSupportWorkers). Director only; can be turned back on. */
function SupportWorkersCard() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const setting = useOrgQuery(["practice-admin-setting"], { queryFn: getPracticeAdminSettings, retry: false });
  const [busy, setBusy] = useState(false);
  const on = setting.data?.uses_support_workers !== false;

  async function change(next: boolean) {
    setBusy(true);
    try {
      await savePracticeAdminSettings({ uses_support_workers: next });
      await queryClient.invalidateQueries({
        predicate: (q) => q.queryKey.includes("practice-admin-setting") || (q.queryKey.includes("appointments") && q.queryKey.includes("setup")),
      });
      toast({
        title: next ? "Support worker features are on" : "Support worker features are off",
        description: next
          ? "Rostering, shift checks, travel claims and payroll are back in the menus."
          : "Rostering, shift checks, travel claims and payroll have left the menus. Client sessions is where bookings happen.",
      });
    } catch (err) {
      toast({ title: "Not saved", description: err instanceof Error ? err.message : undefined, variant: "destructive" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <SettingsCard
      title="Support workers on rostered shifts"
      description={
        on
          ? "On: rostering, shift checks, travel claims, payroll and worker matching are in your menus."
          : "Off: your clients see practitioners at appointments, so rostering, shift checks, travel claims, payroll and worker matching are hidden. Turn it back on any time."
      }
      action={
        setting.isLoading ? (
          <Loader2 className="h-4 w-4 animate-spin text-cc-muted" aria-label="Loading" />
        ) : (
          <Switch
            aria-label="Support workers on rostered shifts"
            checked={on}
            disabled={busy || setting.isError || setting.data?.can_change === false}
            onCheckedChange={(next) => void change(next)}
          />
        )
      }
    />
  );
}

export function ServicesSection() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const query = useOrgQuery<{ services: ProviderService[]; suggestions: Suggestion[] }>(KEY, {
    queryFn: () => call(PATH),
  });
  const [panel, setPanel] = useState<{ open: boolean; editing: ProviderService | null }>({ open: false, editing: null });
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);

  const refresh = () =>
    queryClient.invalidateQueries({ predicate: (q) => q.queryKey.includes("services") || (q.queryKey.includes("appointments") && q.queryKey.includes("setup")) });

  const services = query.data?.services ?? [];
  const active = services.filter((s) => s.is_active);
  const archived = services.filter((s) => !s.is_active);
  const taken = new Set(active.map((s) => s.name.trim().toLowerCase()));
  const suggestions = (query.data?.suggestions ?? []).filter((s) => !taken.has(s.name.toLowerCase()));

  async function setActive(s: ProviderService, isActive: boolean) {
    setBusy(s.id);
    try {
      await call(`${PATH}/${s.id}`, { method: "PATCH", body: JSON.stringify({ is_active: isActive }) });
      toast({ title: isActive ? "Service back on the list" : "Service archived", description: isActive ? s.name : `${s.name} stays on past appointments.` });
      await refresh();
    } catch (err) {
      toast({ title: "Not saved", description: err instanceof Error ? err.message : undefined, variant: "destructive" });
    } finally {
      setBusy(null);
    }
  }

  async function addPicked() {
    const chosen = suggestions.filter((s) => picked.has(s.name));
    if (!chosen.length) return;
    setBusy("bulk");
    try {
      await call(`${PATH}/bulk`, { method: "POST", body: JSON.stringify({ services: chosen }) });
      toast({ title: `${chosen.length} service${chosen.length === 1 ? "" : "s"} added`, description: "Edit any of them to set prices and item numbers." });
      setPicked(new Set());
      await refresh();
    } catch (err) {
      toast({ title: "Not saved", description: err instanceof Error ? err.message : undefined, variant: "destructive" });
    } finally {
      setBusy(null);
    }
  }

  return (
    <SettingsSection
      title="Services"
      description="The services your organisation offers. Bookings use this list and fill in each one's usual length, delivery and funding. Add to it whenever you offer something new."
      actions={<Button onClick={() => setPanel({ open: true, editing: null })}><Plus className="h-4 w-4" /> Add a service</Button>}
    >
      <SupportWorkersCard />
      {query.isLoading ? (
        <SettingsCard><SettingsLoading label="Loading services" /></SettingsCard>
      ) : query.isError ? (
        <SettingsCard title="Services couldn't be loaded" description={query.error instanceof Error ? query.error.message : undefined}
          footer={<Button variant="outline" onClick={() => void query.refetch()}>Try again</Button>} />
      ) : (
        <>
          <SettingsCard
            title="Your services"
            description={active.length ? `${active.length} on the list. Booking shows them in this order.` : "None yet. Until you add some, bookings use CareCliQ's general types."}
            flush
          >
            {active.map((s) => (
              <SettingsRow
                key={s.id}
                title={s.name}
                description={summary(s)}
                control={
                  <div className="flex gap-1">
                    <Button size="icon" variant="ghost" className="h-9 w-9" aria-label={`Edit ${s.name}`} onClick={() => setPanel({ open: true, editing: s })}>
                      <Pencil className="h-4 w-4" />
                    </Button>
                    <Button size="icon" variant="ghost" className="h-9 w-9" aria-label={`Archive ${s.name}`} disabled={busy === s.id} onClick={() => void setActive(s, false)}>
                      {busy === s.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Archive className="h-4 w-4" />}
                    </Button>
                  </div>
                }
              />
            ))}
          </SettingsCard>

          {suggestions.length > 0 && (
            <SettingsCard
              title={active.length ? "More you could add" : "Start from common services"}
              description="Tick any you offer and add them together. You can rename them and set prices afterwards."
              flush
              footer={
                <Button onClick={() => void addPicked()} disabled={!picked.size || busy === "bulk"}>
                  {busy === "bulk" && <Loader2 className="h-4 w-4 animate-spin" />}
                  {picked.size ? `Add ${picked.size} service${picked.size === 1 ? "" : "s"}` : "Add services"}
                </Button>
              }
            >
              {suggestions.map((s) => {
                const id = `svc-suggest-${s.name.replace(/\W+/g, "-").toLowerCase()}`;
                return (
                  <label key={s.name} htmlFor={id} className="flex cursor-pointer items-center gap-3 px-5 py-3 hover:bg-cc-soft/60">
                    <input
                      id={id}
                      type="checkbox"
                      className="h-4 w-4 shrink-0 accent-[var(--cc-brand-purple)]"
                      checked={picked.has(s.name)}
                      onChange={(e) => setPicked((prev) => {
                        const next = new Set(prev);
                        if (e.target.checked) next.add(s.name); else next.delete(s.name);
                        return next;
                      })}
                    />
                    <span className="min-w-0 flex-1 text-sm text-cc-text">{s.name}</span>
                    <span className="shrink-0 text-[13px] text-cc-muted">{s.default_minutes} min</span>
                  </label>
                );
              })}
            </SettingsCard>
          )}

          {archived.length > 0 && (
            <SettingsCard
              title="Archived"
              description="Not offered for new bookings. Past appointments keep their service."
              action={<Button variant="ghost" onClick={() => setShowArchived((v) => !v)}>{showArchived ? "Hide" : `Show ${archived.length}`}</Button>}
              flush
            >
              {showArchived && archived.map((s) => (
                <SettingsRow
                  key={s.id}
                  title={<span className="flex items-center gap-2">{s.name}<SettingsTag>Archived</SettingsTag></span>}
                  description={summary(s)}
                  control={
                    <Button variant="outline" disabled={busy === s.id} onClick={() => void setActive(s, true)}>
                      {busy === s.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <RotateCcw className="h-4 w-4" />}
                      Restore
                    </Button>
                  }
                />
              ))}
            </SettingsCard>
          )}
        </>
      )}

      <ServicePanel
        open={panel.open}
        editing={panel.editing}
        onClose={() => setPanel({ open: false, editing: null })}
        onSaved={() => void refresh()}
      />
    </SettingsSection>
  );
}
