import { useViewingParticipant } from "@/components/participant-portal/ParticipantPortalContext";
import { ProfileAvatar } from "@/components/participant-portal/ProfileAvatar";
import { usePortalOverview } from "@/components/participant-portal/usePortalOverview";
import { GENDER_OPTIONS, PRONOUN_OPTIONS, intakeOptionLabel } from "@/services/participantIntakeService";


const FUNDING_LABELS: Record<string, string> = {
  ndia_managed: "NDIA-managed",
  plan_managed: "Plan-managed",
  self_managed: "Self-managed",
  "NDIA-managed": "NDIA-managed",
  "plan-managed": "Plan-managed",
  "self-managed": "Self-managed",
};
const SERVICE_LABELS: Record<string, string> = { disability: "Disability support (NDIS)", aged_care: "Aged care" };

function formatDate(value?: string | null) {
  if (!value) return undefined;
  return new Date(value).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" });
}

function Section({ title, children }: { title: string; children: React.ReactNode; defaultOpen?: boolean }) {
  return (
    <section className="break-inside-avoid border-t border-cc-border py-5">
      <h2 className="mb-3 text-sm font-semibold text-cc-text" style={{ fontFamily: "var(--app-font-display)" }}>{title}</h2>
      <dl className="space-y-2.5">{children}</dl>
    </section>
  );
}

function Row({ label, value }: { label: string; value?: React.ReactNode }) {
  if (value === undefined || value === null || value === "") return null;
  return (
    <div className="grid grid-cols-[120px_1fr] gap-3 text-sm sm:grid-cols-[150px_1fr]">
      <dt className="text-cc-muted">{label}</dt>
      <dd className="min-w-0 break-words font-medium text-cc-text">{value}</dd>
    </div>
  );
}

/**
 * The participant's full profile from intake (the My details page). Reads the
 * same allowlisted overview data as the Home page.
 */
export function ProfilePanel() {
  const { participantId, participants, current } = useViewingParticipant();
  const { data, error } = usePortalOverview(participantId);

  if (error) {
    return (
      <div className="rounded-xl border border-cc-border bg-cc-surface p-5">
        <p className="text-sm text-cc-muted">{error}</p>
      </div>
    );
  }
  if (!data) {
    return <div className="h-[420px] animate-pulse rounded-xl bg-cc-soft" />;
  }

  const p = data.profile;
  const intake = p.intake;
  const address =
    p.address ||
    [intake.street_address, intake.suburb, [intake.state, intake.postcode].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  const funding = FUNDING_LABELS[p.plan_management_type ?? ""] || FUNDING_LABELS[intake.funding_type ?? ""];
  const planDates =
    intake.plan_start || intake.plan_end ? `${formatDate(intake.plan_start) ?? "N/A"} to ${formatDate(intake.plan_end) ?? "N/A"}` : undefined;
  const hasPlanManager = intake.plan_manager_name || intake.plan_manager_org || intake.plan_manager_phone || intake.plan_manager_email;
  const nextOfKin = intake.next_of_kin ?? [];
  const activities = [
    ...(Array.isArray(p.preferred_activities) ? p.preferred_activities : (p.preferred_activities ?? "").split(",")),
    ...(p.favourite_activities ?? "").split(","),
  ]
    .map((a) => a.trim())
    .filter((a, i, all) => a && all.indexOf(a) === i);
  const index = participants && current ? participants.indexOf(current) : 0;

  return (
    <div className="rounded-xl border border-cc-border bg-cc-surface px-5 pt-5 sm:px-6">
      <div className="flex items-center gap-4 pb-5">
        {current && (
          <ProfileAvatar
            participant={{ ...current, profile_photo_url: p.profile_photo_url ?? current.profile_photo_url }}
            index={index}
            size={56}
            className="!rounded-full"
          />
        )}
        <div className="min-w-0">
          <h1 className="text-xl font-semibold leading-tight text-cc-text" style={{ fontFamily: "var(--app-font-display)" }}>{p.full_name}</h1>
          {p.active_since && (
            <p className="mt-0.5 text-sm text-cc-muted">{p.ndis_number ? `NDIS ${p.ndis_number} · ` : ""}Supported since {formatDate(p.active_since)}</p>
          )}
        </div>
      </div>

      <div className="gap-x-12 lg:columns-2">
      <Section title="Personal details">
        <Row label="Preferred name" value={p.preferred_name || intake.preferred_name} />
        <Row label="Pronouns" value={intakeOptionLabel(PRONOUN_OPTIONS, intake.pronouns)} />
        <Row label="Gender" value={intakeOptionLabel(GENDER_OPTIONS, intake.gender)} />
        <Row label="Date of birth" value={formatDate(p.date_of_birth)} />
        <Row label="Language" value={intake.preferred_language} />
      </Section>

      <Section title="Contact & address">
        <Row label="Email" value={p.email} />
        <Row label="Phone" value={p.phone} />
        <Row label="Address" value={address || undefined} />
      </Section>

      <Section title="NDIS & plan">
        <Row label="NDIS number" value={p.ndis_number} />
        <Row label="Service" value={SERVICE_LABELS[p.service_category ?? ""]} />
        <Row label="Funding" value={funding} />
        <Row label="Plan dates" value={planDates} />
        <Row label="Support hours" value={p.service_hours_required ? `${p.service_hours_required} hours` : undefined} />
      </Section>

      {hasPlanManager && (
        <Section title="Plan manager" defaultOpen={false}>
          <Row label="Name" value={intake.plan_manager_name} />
          <Row label="Organisation" value={intake.plan_manager_org} />
          <Row label="Phone" value={intake.plan_manager_phone} />
          <Row label="Email" value={intake.plan_manager_email} />
        </Section>
      )}

      {(nextOfKin.length > 0 || p.emergency_contact_name) && (
        <Section title="Next of kin & emergency contact" defaultOpen={false}>
          {nextOfKin.map((k, i) => (
            <Row key={i} label={k.relationship || "Next of kin"} value={[k.name, k.phone, k.email].filter(Boolean).join(" · ")} />
          ))}
          {p.emergency_contact_name && (
            <Row
              label={p.emergency_contact_relationship || "Emergency"}
              value={[p.emergency_contact_name, p.emergency_contact_number].filter(Boolean).join(" · ")}
            />
          )}
        </Section>
      )}

      {(intake.presenting_needs?.length ?? 0) > 0 && (
        <Section title="Support needs">
          <div className="flex flex-wrap gap-1.5">
            {intake.presenting_needs!.map((need) => (
              <span key={need} className="rounded-md bg-cc-soft px-2.5 py-1 text-[13px] font-medium text-cc-text">
                {need}
              </span>
            ))}
          </div>
        </Section>
      )}

      {/* The support team lives on the Overview, beside who's coming next. */}
      {(activities.length > 0 || p.interests || p.daily_routine) && (
        <Section title="Interests & routine">
          <Row label="Interests" value={p.interests} />
          <Row label="Daily routine" value={p.daily_routine} />
          {activities.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {activities.map((a) => (
                <span key={a} className="rounded-md bg-cc-soft px-2.5 py-1 text-[13px] font-medium text-cc-text">
                  {a}
                </span>
              ))}
            </div>
          )}
        </Section>
      )}
      </div>
    </div>
  );
}
