/**
 * The practice coordinator's office pages (role practice_admin). Every call
 * here is one the backend opens to that role (backend/app/core/security.py,
 * PRACTICE_ADMIN_WORK_PATHS); nothing clinical.
 */
import { apiFetch } from "@/lib/api-fetch";
import { jsonFetch } from "@/services/http";

const json = { "Content-Type": "application/json" };

// ── Participants (office details only) ───────────────────────────────────

export type OfficeParticipant = {
  id: string;
  full_name: string;
  preferred_name?: string | null;
  ndis_number?: string | null;
  date_of_birth?: string | null;
  email?: string | null;
  phone?: string | null;
  address?: string | null;
  plan_status?: string | null;
  plan_start_date?: string | null;
  plan_end_date?: string | null;
  plan_management_type?: string | null;
  service_category?: string | null;
  upcoming_review_date?: string | null;
  preferred_schedule?: string | null;
  case_manager_name?: string | null;
  case_manager_phone?: string | null;
  case_manager_email?: string | null;
  assigned_worker_id?: string | null;
};

export type OfficeParticipantUpdate = Partial<
  Pick<
    OfficeParticipant,
    "preferred_name" | "email" | "phone" | "preferred_schedule" | "case_manager_name" | "case_manager_phone" | "case_manager_email"
  >
>;

export function listOfficeParticipants(search?: string) {
  const qs = search ? `?search=${encodeURIComponent(search)}` : "";
  return jsonFetch<OfficeParticipant[]>(`/api/office/participants${qs}`);
}

export function getOfficeParticipant(id: string) {
  return jsonFetch<OfficeParticipant>(`/api/office/participants/${encodeURIComponent(id)}`);
}

export function updateOfficeParticipant(id: string, changes: OfficeParticipantUpdate) {
  return jsonFetch<OfficeParticipant>(`/api/office/participants/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: json,
    body: JSON.stringify(changes),
  });
}

// ── Documents and session notes ──────────────────────────────────────────

export type OfficeDocument = {
  id: string;
  group: "office" | "clinical";
  category_label: string;
  title?: string | null;
  document_date?: string | null;
  uploaded_at?: string | null;
};

export function listOfficeDocuments(participantId: string) {
  return jsonFetch<{ documents: OfficeDocument[]; clinical_access: boolean }>(
    `/api/office/participants/${encodeURIComponent(participantId)}/documents`,
  );
}

export async function openOfficeDocument(participantId: string, documentId: string) {
  const { url } = await jsonFetch<{ url: string }>(
    `/api/office/participants/${encodeURIComponent(participantId)}/documents/${encodeURIComponent(documentId)}/link`,
  );
  window.open(url, "_blank", "noopener");
}

export type OfficeSessionNote = {
  id: string;
  session_date?: string | null;
  session_type?: string | null;
  duration_minutes?: number | null;
  worker_name?: string | null;
  withheld: boolean;
  note?: string | null;
  outcomes?: string | null;
  participant_response?: string | null;
  progress_toward_goals?: string | null;
};

export async function listOfficeSessionNotes(participantId: string) {
  const data = await jsonFetch<{ notes: OfficeSessionNote[] }>(
    `/api/office/participants/${encodeURIComponent(participantId)}/session-notes?limit=30`,
  );
  return data.notes;
}

// ── Due dates ────────────────────────────────────────────────────────────

export type DueKind = "plan_end" | "review" | "bsp_review";

export type DueItem = {
  kind: DueKind;
  participant_id: string;
  participant_name: string;
  due_date: string;
  days_left: number;
  label: string;
};

export function listDueDates(days = 30) {
  return jsonFetch<DueItem[]>(`/api/office/due-dates?days=${days}`);
}

// ── Agreements and billing for one participant ───────────────────────────

export type OfficeAgreement = {
  id: string;
  status?: string | null;
  start_date?: string | null;
  end_date?: string | null;
  plan_management_type?: string | null;
  plan_manager_name?: string | null;
  signed_date?: string | null;
};

export function listParticipantAgreements(participantId: string) {
  return jsonFetch<OfficeAgreement[]>(`/api/participants/${encodeURIComponent(participantId)}/service-agreements`);
}

export async function openAgreementDocument(agreementId: string) {
  const res = await apiFetch(`/api/service-agreements/${encodeURIComponent(agreementId)}/document`);
  if (!res.ok) throw new Error("The agreement couldn't be opened.");
  const url = URL.createObjectURL(await res.blob());
  window.open(url, "_blank", "noopener");
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export type CurrentBillingPeriod = {
  current_plan_management_type?: string | null;
  open_period?: { started_at?: string | null; plan_management_type?: string | null } | null;
  message?: string | null;
};

export function getCurrentBillingPeriod(participantId: string) {
  return jsonFetch<CurrentBillingPeriod>(
    `/api/participants/${encodeURIComponent(participantId)}/billing-periods/current`,
  );
}

// ── Roster ───────────────────────────────────────────────────────────────

export type OfficeShift = {
  id: string;
  worker_id?: string | null;
  worker_name?: string | null;
  participant_id?: string | null;
  participant_name?: string | null;
  shift_type?: string | null;
  scheduled_start: string;
  scheduled_end?: string | null;
  duration_minutes?: number | null;
  status: string;
  cannot_attend_reason?: string | null;
};

/** Unassigned shifts are stored with this placeholder worker id
 *  (UNASSIGNED_SHIFT_PLACEHOLDER_ID in backend/app/api/coordinator.py). */
const UNASSIGNED_WORKER_ID = "00000000-0000-0000-0000-000000000000";

export function hasWorker(s: Pick<OfficeShift, "worker_id" | "status">) {
  return !!s.worker_id && s.worker_id !== UNASSIGNED_WORKER_ID && s.status !== "unassigned";
}

export function listShifts(startDate: string, endDate: string) {
  const qs = new URLSearchParams({ start_date: startDate, end_date: endDate, limit: "2000" });
  return jsonFetch<OfficeShift[]>(`/api/coordinator/shifts?${qs}`);
}

export type AvailableWorker = {
  id: string;
  full_name?: string | null;
  email?: string | null;
  phone?: string | null;
  availability_status: "available" | "warning" | "unavailable";
  conflicts?: { message?: string; severity?: string }[];
  skill_warnings?: { message?: string; severity?: string }[];
};

export function listAvailableWorkers(start: string, end: string, participantId?: string | null) {
  const qs = new URLSearchParams({ shift_start: start, shift_end: end });
  if (participantId) qs.set("participant_id", participantId);
  return jsonFetch<AvailableWorker[]>(`/api/coordinator/available-workers?${qs}`);
}

export function createShift(body: { participant_id: string; scheduled_start: string; scheduled_end: string; worker_id?: string }) {
  if (body.worker_id) {
    return jsonFetch<unknown>("/api/coordinator/shifts", { method: "POST", headers: json, body: JSON.stringify(body) });
  }
  const { worker_id: _unused, ...rest } = body;
  return jsonFetch<unknown>("/api/coordinator/shifts/unassigned", { method: "POST", headers: json, body: JSON.stringify(rest) });
}

export function assignShift(shiftId: string, workerId: string, confirmConflicts = false) {
  return jsonFetch<unknown>(`/api/coordinator/shifts/${encodeURIComponent(shiftId)}/assign`, {
    method: "PUT",
    headers: json,
    body: JSON.stringify({ worker_id: workerId, confirm_conflicts: confirmConflicts }),
  });
}

export function unassignShift(shiftId: string) {
  return jsonFetch<unknown>(`/api/coordinator/shifts/${encodeURIComponent(shiftId)}/unassign`, { method: "PUT" });
}

export function rescheduleShift(shiftId: string, scheduledStart: string, scheduledEnd: string) {
  return jsonFetch<unknown>(`/api/coordinator/shifts/${encodeURIComponent(shiftId)}/schedule`, {
    method: "PATCH",
    headers: json,
    body: JSON.stringify({ scheduled_start: scheduledStart, scheduled_end: scheduledEnd }),
  });
}

export function cancelShift(shiftId: string) {
  return jsonFetch<unknown>(`/api/coordinator/shifts/${encodeURIComponent(shiftId)}/cancel`, { method: "PATCH" });
}

// ── Inbox (the user's own notifications) ─────────────────────────────────

export type InboxItem = {
  id: string;
  title: string;
  body?: string | null;
  severity?: string | null;
  created_at: string;
  read_at?: string | null;
  is_read?: boolean;
  action_url?: string | null;
};

export async function listInbox() {
  const data = await jsonFetch<{ notifications: InboxItem[] }>("/api/worker/notifications?days=90&limit=100");
  return data.notifications ?? [];
}

export function markInboxRead(id: string) {
  return jsonFetch<unknown>(`/api/worker/notifications/${encodeURIComponent(id)}/read`, { method: "POST" });
}

export function markInboxAllRead() {
  return jsonFetch<unknown>("/api/worker/notifications/read-all", { method: "POST" });
}

// ── Director's setting ───────────────────────────────────────────────────

export type PracticeAdminSettings = {
  enabled: boolean;
  custom_labels: Record<string, string>;
  labels: Record<string, string>;
  can_change: boolean;
  /** Whether the practice has support workers on shifts (migration 281). */
  uses_support_workers?: boolean;
};

export function getPracticeAdminSettings() {
  return jsonFetch<PracticeAdminSettings>("/api/organization/practice-admin");
}

export function savePracticeAdminSettings(body: {
  enabled?: boolean;
  role_labels?: Record<string, string | null>;
  uses_support_workers?: boolean;
}) {
  return jsonFetch<PracticeAdminSettings>("/api/organization/practice-admin", {
    method: "PUT",
    headers: json,
    body: JSON.stringify(body),
  });
}

// ── Appointments (backend/app/api/appointments.py) ───────────────────────

export type ServiceType =
  | "session" | "initial_assessment" | "pbs_session" | "counselling" | "assessment"
  | "report_writing" | "supervision" | "group" | "support_coordination" | "other";
export type DeliveryMode = "clinic" | "telehealth" | "home" | "community";
export type FundingSource = "ndis" | "medicare" | "private" | "organisation";
export type AppointmentStatus = "booked" | "confirmed" | "completed" | "cancelled" | "did_not_attend";

export const SERVICE_LABEL: Record<ServiceType, string> = {
  session: "Session",
  initial_assessment: "Initial assessment",
  pbs_session: "PBS session",
  counselling: "Counselling",
  assessment: "Assessment",
  report_writing: "Report writing",
  supervision: "Clinical supervision",
  group: "Group program",
  support_coordination: "Support coordination",
  other: "Other",
};
export const DELIVERY_LABEL: Record<DeliveryMode, string> = {
  clinic: "Clinic",
  telehealth: "Telehealth",
  home: "Home visit",
  community: "Community",
};
export const FUNDING_LABEL: Record<FundingSource, string> = {
  ndis: "NDIS",
  medicare: "Medicare",
  private: "Private",
  organisation: "Organisation",
};
export const STATUS_LABEL: Record<AppointmentStatus, string> = {
  booked: "Booked",
  confirmed: "Confirmed",
  completed: "Attended",
  cancelled: "Cancelled",
  did_not_attend: "Did not attend",
};

export type Practitioner = {
  id: string;
  full_name: string;
  photo_url?: string | null;
  discipline?: string | null;
  role?: string;
};

export type OrganizationService = {
  id: string;
  name: string;
  kind: ServiceType;
  default_minutes: number;
  delivery_mode?: DeliveryMode | null;
  funding_source?: FundingSource | null;
};

export type AppointmentsSetup = { practitioners: Practitioner[]; uses_support_workers: boolean; services?: OrganizationService[] };

export type Appointment = {
  id: string;
  participant_id?: string | null;
  client_name?: string | null;
  client_display_name: string;
  practitioner_id: string;
  practitioner_name?: string | null;
  starts_at: string;
  ends_at: string;
  service_type: ServiceType;
  service_id?: string | null;
  service_name?: string | null;
  delivery_mode: DeliveryMode;
  funding_source?: FundingSource | null;
  status: AppointmentStatus;
  cancellation_reason?: string | null;
  office_notes?: string | null;
  telehealth_link?: string | null;
};

export type AppointmentInput = {
  participant_id?: string | null;
  client_name?: string | null;
  practitioner_id: string;
  starts_at: string;
  ends_at: string;
  service_type: ServiceType;
  service_id?: string | null;
  delivery_mode: DeliveryMode;
  funding_source?: FundingSource | null;
  office_notes?: string | null;
  telehealth_link?: string | null;
  allow_clash?: boolean;
};

export type AppointmentChange = Partial<Omit<AppointmentInput, "participant_id" | "client_name">> & {
  status?: AppointmentStatus;
  cancellation_reason?: string | null;
};

/** Thrown when the practitioner already has something then; the caller can
 *  ask and send the same request again with allow_clash. */
export class AppointmentClash extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AppointmentClash";
  }
}

async function appointmentRequest<T>(url: string, init: RequestInit): Promise<T> {
  const res = await apiFetch(url, { ...init, headers: json });
  const data = await res.json().catch(() => ({}));
  if (res.status === 409 && data?.detail?.code === "clash") throw new AppointmentClash(data.detail.message);
  if (!res.ok) {
    const detail = data?.detail;
    const msg = typeof detail === "string" ? detail : Array.isArray(detail) ? detail[0]?.msg : detail?.message;
    throw new Error(msg || "That didn't work. Try again.");
  }
  return data as T;
}

export function getAppointmentsSetup() {
  return jsonFetch<AppointmentsSetup>("/api/appointments/setup");
}

export function listAppointments(start: string, end: string) {
  const qs = new URLSearchParams({ start, end });
  return jsonFetch<Appointment[]>(`/api/appointments?${qs}`);
}

export function bookAppointment(body: AppointmentInput) {
  return appointmentRequest<Appointment>("/api/appointments", { method: "POST", body: JSON.stringify(body) });
}

export function changeAppointment(id: string, body: AppointmentChange) {
  return appointmentRequest<Appointment>(`/api/appointments/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(body) });
}
