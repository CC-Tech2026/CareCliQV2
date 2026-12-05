import { PersonDetailsProvider } from "@/components/coordinator/PersonDetails";
import CoordinatorVerificationPage from "@/pages/coordinator-verification";
import { Switch, Route, Router as WouterRouter, Redirect, useSearch } from "wouter";
import { useOrgQuery } from "@/hooks/useOrgQuery";
import { listParticipantIntakes } from "@/services/participantIntakeService";
import { QueryClientProvider } from "@tanstack/react-query";
import { queryClient } from "@/lib/query-client";
import { Toaster } from "@/components/ui/toaster";
import { MeetingRecorderRoot } from "@/components/coordinator/meeting-capture/MeetingRecorderRoot";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AuthProvider } from "@/contexts/AuthContext";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import { AppErrorBoundary } from "@/components/ErrorBoundary";
import NotFound from "@/pages/not-found";
import Login from "@/pages/login";
import ForgotPassword from "@/pages/forgot-password";
import ResetPassword from "@/pages/reset-password";
import Signup from "@/pages/signup";
import GetStarted from "@/pages/get-started";
import PlatformBilling from "@/pages/platform-billing";
import AcceptInvite from "@/pages/accept-invite";
import OnboardingSignPage from "@/pages/onboarding-sign";
import AgreementSignPage from "@/pages/agreement-sign";
import ParticipantReferralPage from "@/pages/participant-referral";
import OnboardingWorkspace from "@/pages/md/onboarding-workspace";
import { AppLayout } from "@/components/layout/AppLayout";
import { HubLayout } from "@/components/layout/HubLayout";
import { useAuth } from "@/contexts/AuthContext";
import { defaultHomePathForRole } from "@/lib/auth-session";
import { AuthSessionGuards } from "@/components/auth/AuthSessionGuards";
import { WelcomeScreenGate } from "@/components/onboarding/WelcomeScreenGate";
import { OnboardingCompleteGate } from "@/components/onboarding/OnboardingCompleteGate";
import { SubscriptionBanner } from "@/components/billing/SubscriptionBanner";
import Dashboard from "@/pages/dashboard";
import Patients from "@/pages/patients";
import ParticipantNew from "@/pages/participant-new";
import ParticipantEdit from "@/pages/participant-edit";
import Sessions from "@/pages/sessions";
import SessionNew from "@/pages/session-new";
import SessionDetail from "@/pages/session-detail";
import Incidents from "@/pages/incidents";
import IncidentNew from "@/pages/incident-new";
import FeedbackReports from "@/pages/feedback-reports";
import IncidentDetail from "@/pages/incident-detail";
import Compliance from "@/pages/compliance";
import Reports from "@/pages/reports";
import Billing from "@/pages/billing";
import Settings from "@/pages/settings";
import XeroCallbackPage from "@/pages/xero-callback";
import MyobCallbackPage from "@/pages/myob-callback";
import EmploymentHeroCallbackPage from "@/pages/employment-hero-callback";
import MyClients from "@/pages/my-clients";
import MyClientDetail from "@/pages/my-client-detail";
import MyCompliance from "@/pages/my-compliance";
import WorkerNdisPlan from "@/pages/worker-ndis-plan";
import Team from "@/pages/team";
import CoordinatorRosteringPage from "@/pages/coordinator-rostering";
import CoordinatorLivePage from "@/pages/coordinator-live";
import CoordinatorMonitorPage from "@/pages/coordinator-monitor";
import AuditPack from "@/pages/audit-pack";
import DesignSystem from "@/pages/design-system";
import LegacySessionReviewRedirect from "@/pages/session-review";
import Toolkit from "@/pages/toolkit";
import VerifyEmail from "@/pages/verify-email";
import AccountDeactivated from "@/pages/account-deactivated";
import ProfileCompletion from "@/pages/profile-completion";
import WorkerOnboarding from "@/pages/worker-onboarding";
import CoordinatorOnboarding from "@/pages/coordinator-onboarding";
import HubPage from "@/pages/hub/HubPage";
import MDExecutivePage from "@/pages/md/executive";
import PlanningPage from "@/pages/md/planning";
import MDServiceDeliveryPage from "@/pages/md/service-delivery";
import MDStaffPage from "@/pages/md/staff";
import MDCompliancePage, { LegacyAuditRedirect } from "@/pages/md/compliance-workspace";
import MDVaultHomePage from "@/pages/md/vault/VaultHome";
import MDVaultFolderPage from "@/pages/md/vault/VaultFolder";
import MDVaultTreeFolderPage from "@/pages/md/vault/VaultTreeFolder";
import MDFinancialPage from "@/pages/md/financial";
import MDCalendarPage, { LegacyScheduleRedirect } from "@/pages/md/md-calendar";
import AdminDashboardPage from "@/pages/admin/dashboard";
import AdminProvidersPage from "@/pages/admin/providers";
import AdminProviderDetailPage from "@/pages/admin/provider-detail";
import AdminProviderImportPage from "@/pages/admin/provider-import";
import AdminMessagesPage from "@/pages/admin/messages";
import AdminMessageNewPage from "@/pages/admin/message-new";
import AdminMessageDetailPage from "@/pages/admin/message-detail";
import AdminActivityPage from "@/pages/admin/activity";
import AdminSystemPage from "@/pages/admin/system";
import EmailPreferencesPage from "@/pages/email-preferences";
import AdminOnboardingPage from "@/pages/admin/onboarding";
import AdminFeedbackPage from "@/pages/admin/feedback";
import AdminBugReportsPage from "@/pages/admin/bug-reports";
import AdminLayoutSettingsPage from "@/pages/admin/settings-layout";
import AdminAccessibilitySettingsPage from "@/pages/admin/settings-accessibility";
import ParticipantSchedulePage from "@/pages/participant-portal/schedule";
import ParticipantDocumentsPage from "@/pages/participant-portal/documents";
import ParticipantOverviewPage from "@/pages/participant-portal/overview";
import ParticipantPlanPage from "@/pages/participant-portal/plan";
import ParticipantSettingsPage from "@/pages/participant-portal/settings";
import ParticipantInvoicesPage from "@/pages/participant-portal/invoices";
import ParticipantChoosePage from "@/pages/participant-portal/choose";
import ParticipantProfilePage from "@/pages/participant-portal/profile";
import ParticipantInvitePage from "@/pages/participant-invite";
import PortalLoginPage from "@/pages/portal-login";
import PortalForgotPasswordPage from "@/pages/portal-forgot-password";
import { ParticipantPortalProvider } from "@/components/participant-portal/ParticipantPortalContext";
import MDOnboardingPage from "@/pages/md/onboarding";
import DataImportPage from "@/pages/md/data-import";
import MDOnboardingTrainingPage, { MDOnboardingSetupPage } from "@/pages/md/onboarding-training";
import TagManagementPage from "@/pages/md/tag-management";
import DevProgressTestPage from "@/pages/dev-progress-test";
import SessionLive from "@/pages/session-live";
import MyShifts from "@/pages/my-shifts";
import MyShiftDetail from "@/pages/my-shift-detail";
import MyShiftBriefing from "@/pages/my-shift-briefing";
import MyShiftMessageOffice from "@/pages/my-shift-message-office";
import WorkerScheduleCalendar from "@/pages/worker-schedule-calendar";
import WorkerScheduleRequests from "@/pages/worker-schedule-requests";
import WorkerAvailabilityPage from "@/pages/worker-availability";
import WorkerMessages from "@/pages/worker-messages";
import NotificationsPage, { NotificationSettingsRedirect } from "@/pages/worker-notifications";
import Tasks from "@/pages/tasks";
import WorkerProfile from "@/pages/worker-profile";
import WorkerSecurity from "@/pages/worker-security";
import WorkerPrivacy from "@/pages/worker-privacy";
import WorkerSyncStatus from "@/pages/worker-sync-status";
import WorkerHelp from "@/pages/worker-help";
import WorkerShiftHistory from "@/pages/worker-shift-history";
import WorkerPerformanceDashboard from "@/pages/worker-performance-dashboard";
import WorkerTraining from "@/pages/worker-training";
import WorkerInduction from "@/pages/worker-induction";
import WorkerPolicies from "@/pages/worker-policies";
import WorkerFeedback from "@/pages/worker-feedback";
import WorkerTravelExpenses from "@/pages/worker-travel-expenses";
import CoordinatorTravelExpenses from "@/pages/coordinator-travel-expenses";
import PayrollTimesheetsPage from "@/pages/payroll-timesheets";
import WorkerAccessibility from "@/pages/worker-accessibility";
import AccountSecure from "@/pages/account-secure";
import OfficeTodayPage from "@/pages/office/today";
import OfficeParticipantsPage from "@/pages/office/participants";
import OfficeRosterPage from "@/pages/office/roster";
import OfficeAppointmentsPage from "@/pages/office/appointments";
import StaffAppointmentsPage from "@/pages/appointments";
import OfficeTeamPage from "@/pages/office/team";
import OfficeOnboardingPage from "@/pages/office/onboarding";
import OfficeInboxPage from "@/pages/office/inbox";
import { OfflineSyncProvider } from "@/contexts/OfflineSyncContext";
import { AccessibilityProvider } from "@/contexts/AccessibilityContext";

// All authenticated roles
const ALL_ROLES = ["support_coordinator", "support_worker", "managing_director"] as const;

// Support Coordinator / CareCliQ Parent only — oversight, billing, team, compliance.
const COORDINATOR_ROLES = ["support_coordinator"] as const;
const WORKER_ROLES = ["support_worker"] as const;

// Managing Director only
const MD_ROLES = ["managing_director"] as const;

// CareCliQ vendor-side only — the Super Admin portal, not scoped to any org
const ADMIN_ROLES = ["super_admin"] as const;

// Participants Portal — a participant only, scoped to their own record via
// participant_id, never org-wide like the staff roles above.
const PARTICIPANT_ROLES = ["participant"] as const;

// Practice coordinator (office staff in a PBS practice). Has its own pages
// under /office that only call what the backend opens to this role.
const PRACTICE_ADMIN_ROLES = ["practice_admin"] as const;

// Managing directors live in HubLayout everywhere (a distinct shell befitting
// their org-wide privileges); everyone else uses the standard AppLayout
// sidebar. Used for shared pages like Settings that both reach.
function RoleAwareShell({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  if (user?.role === "managing_director") {
    return <HubLayout>{children}</HubLayout>;
  }
  return <AppLayout>{children}</AppLayout>;
}

// /patients is the coordinator's participant list. A managing director has
// their own participant view (Participants), so links that land here (a
// profile from the roster, a meeting, an incident) open the same participant
// there, by their onboarding record. A participant with no onboarding record
// (added before onboarding existed) stays on this page, the only place their
// full record is.
function ParticipantsForRole() {
  const { user } = useAuth();
  const isDirector = user?.role === "managing_director";
  const id = new URLSearchParams(useSearch()).get("id");
  const intakes = useOrgQuery(["participant-intakes", "for-profile-links"], {
    queryFn: listParticipantIntakes,
    enabled: isDirector && !!id,
    staleTime: 60_000,
  });

  if (isDirector && !id) return <Redirect to="/onboard-participant/active" replace />;
  if (isDirector && id) {
    if (intakes.isLoading) {
      return (
        <RoleAwareShell>
          <div role="status" className="flex justify-center py-24 text-sm text-cc-muted">Opening the participant…</div>
        </RoleAwareShell>
      );
    }
    const intake = intakes.data?.find((i) => i.participant_id === id);
    if (intake) return <Redirect to={`/onboard-participant?profile=${encodeURIComponent(intake.id)}`} replace />;
  }
  return <RoleAwareShell><Patients /></RoleAwareShell>;
}

// Not logged in yet (or role unknown) falls through to /dashboard, same as
// before this existed — its own ProtectedRoute redirects to /login.
function RootRedirect() {
  const { user } = useAuth();
  return <Redirect to={user ? defaultHomePathForRole(user.role) : "/dashboard"} />;
}

function Router() {
  return (
    <Switch>
      {/* ── Public routes ─────────────────────────────────────────────────── */}
      <Route path="/login" component={Login} />
      <Route path="/forgot-password" component={ForgotPassword} />
      <Route path="/reset-password" component={ResetPassword} />
      <Route path="/email-preferences" component={EmailPreferencesPage} />
      <Route path="/signup" component={Signup} />
      <Route path="/get-started" component={GetStarted} />
      <Route path="/accept-invite" component={AcceptInvite} />
      <Route path="/onboarding-sign" component={OnboardingSignPage} />
      <Route path="/agreement-sign" component={AgreementSignPage} />
      <Route path="/participant-referral" component={ParticipantReferralPage} />
      <Route path="/participant-invite" component={ParticipantInvitePage} />
      <Route path="/portal/login" component={PortalLoginPage} />
      <Route path="/portal/forgot-password" component={PortalForgotPasswordPage} />
      <Route path="/account/secure" component={AccountSecure} />
      <Route path="/" component={RootRedirect} />

      {/* ── Practice coordinator (office) ─────────────────────────────────── */}
      <Route path="/office/participants">
        <ProtectedRoute allowedRoles={[...PRACTICE_ADMIN_ROLES]} redirectTo="/">
          <OfficeParticipantsPage />
        </ProtectedRoute>
      </Route>
      <Route path="/office/roster">
        <ProtectedRoute allowedRoles={[...PRACTICE_ADMIN_ROLES]} redirectTo="/">
          <OfficeRosterPage />
        </ProtectedRoute>
      </Route>
      <Route path="/office/team">
        <ProtectedRoute allowedRoles={[...PRACTICE_ADMIN_ROLES]} redirectTo="/">
          <OfficeTeamPage />
        </ProtectedRoute>
      </Route>
      <Route path="/office/appointments">
        <ProtectedRoute allowedRoles={[...PRACTICE_ADMIN_ROLES]} redirectTo="/">
          <OfficeAppointmentsPage />
        </ProtectedRoute>
      </Route>
      <Route path="/office/onboarding">
        <ProtectedRoute allowedRoles={[...PRACTICE_ADMIN_ROLES]} redirectTo="/">
          <OfficeOnboardingPage />
        </ProtectedRoute>
      </Route>
      <Route path="/office/inbox">
        <ProtectedRoute allowedRoles={[...PRACTICE_ADMIN_ROLES]} redirectTo="/">
          <OfficeInboxPage />
        </ProtectedRoute>
      </Route>
      <Route path="/office">
        <ProtectedRoute allowedRoles={[...PRACTICE_ADMIN_ROLES]} redirectTo="/">
          <OfficeTodayPage />
        </ProtectedRoute>
      </Route>

      <Route path="/design-system">
        <ProtectedRoute allowedRoles={[...ALL_ROLES]}>
          <RoleAwareShell><DesignSystem /></RoleAwareShell>
        </ProtectedRoute>
      </Route>

      <Route path="/verify-email">
        <ProtectedRoute allowedRoles={[...ALL_ROLES]}>
          <RoleAwareShell><VerifyEmail /></RoleAwareShell>
        </ProtectedRoute>
      </Route>

      <Route path="/account-deactivated">
        <ProtectedRoute allowedRoles={[...WORKER_ROLES]}>
          <RoleAwareShell><AccountDeactivated /></RoleAwareShell>
        </ProtectedRoute>
      </Route>

      <Route path="/profile-completion">
        <ProtectedRoute allowedRoles={[...ALL_ROLES]}>
          <RoleAwareShell><ProfileCompletion /></RoleAwareShell>
        </ProtectedRoute>
      </Route>

      <Route path="/worker-onboarding">
        <ProtectedRoute allowedRoles={[...WORKER_ROLES]}>
          <AppLayout><WorkerOnboarding /></AppLayout>
        </ProtectedRoute>
      </Route>

      <Route path="/getting-started">
        <ProtectedRoute allowedRoles={[...COORDINATOR_ROLES]}>
          <CoordinatorOnboarding />
        </ProtectedRoute>
      </Route>

      {/* ── Hub — org intelligence layer, all roles ───────────────────────── */}
      <Route path="/hub">
        <ProtectedRoute allowedRoles={[...ALL_ROLES]}>
          <HubLayout><HubPage /></HubLayout>
        </ProtectedRoute>
      </Route>

      {/* ── Super Admin Portal — CareCliQ vendor-side, not org-scoped ───────── */}
      <Route path="/admin/dashboard">
        <ProtectedRoute allowedRoles={[...ADMIN_ROLES]}>
          <AdminDashboardPage />
        </ProtectedRoute>
      </Route>

      <Route path="/admin/messages/new">
        <ProtectedRoute allowedRoles={[...ADMIN_ROLES]}>
          <AdminMessageNewPage />
        </ProtectedRoute>
      </Route>

      <Route path="/admin/messages/:messageId">
        <ProtectedRoute allowedRoles={[...ADMIN_ROLES]}>
          <AdminMessageDetailPage />
        </ProtectedRoute>
      </Route>

      <Route path="/admin/messages">
        <ProtectedRoute allowedRoles={[...ADMIN_ROLES]}>
          <AdminMessagesPage />
        </ProtectedRoute>
      </Route>

      <Route path="/admin/activity">
        <ProtectedRoute allowedRoles={[...ADMIN_ROLES]}>
          <AdminActivityPage />
        </ProtectedRoute>
      </Route>

      <Route path="/admin/system">
        <ProtectedRoute allowedRoles={[...ADMIN_ROLES]}>
          <AdminSystemPage />
        </ProtectedRoute>
      </Route>

      <Route path="/admin/organizations/:organizationId/import">
        <ProtectedRoute allowedRoles={[...ADMIN_ROLES]}>
          <AdminProviderImportPage />
        </ProtectedRoute>
      </Route>

      <Route path="/admin/organizations/:organizationId">
        <ProtectedRoute allowedRoles={[...ADMIN_ROLES]}>
          <AdminProviderDetailPage />
        </ProtectedRoute>
      </Route>

      <Route path="/admin/organizations">
        <ProtectedRoute allowedRoles={[...ADMIN_ROLES]}>
          <AdminProvidersPage />
        </ProtectedRoute>
      </Route>

      <Route path="/admin/onboarding">
        <ProtectedRoute allowedRoles={[...ADMIN_ROLES]}>
          <AdminOnboardingPage />
        </ProtectedRoute>
      </Route>

      <Route path="/admin/feedback">
        <ProtectedRoute allowedRoles={[...ADMIN_ROLES]}>
          <AdminFeedbackPage />
        </ProtectedRoute>
      </Route>

      <Route path="/admin/bug-reports">
        <ProtectedRoute allowedRoles={[...ADMIN_ROLES]}>
          <AdminBugReportsPage />
        </ProtectedRoute>
      </Route>

      <Route path="/admin/settings/layout">
        <ProtectedRoute allowedRoles={[...ADMIN_ROLES]}>
          <AdminLayoutSettingsPage />
        </ProtectedRoute>
      </Route>

      <Route path="/admin/settings/accessibility">
        <ProtectedRoute allowedRoles={[...ADMIN_ROLES]}>
          <AdminAccessibilitySettingsPage />
        </ProtectedRoute>
      </Route>

      {/* ── Participants Portal — participant-only, scoped to their own record ─ */}
      <Route path="/participant-portal/choose">
        <ProtectedRoute allowedRoles={[...PARTICIPANT_ROLES]}>
          <ParticipantPortalProvider><ParticipantChoosePage /></ParticipantPortalProvider>
        </ProtectedRoute>
      </Route>

      <Route path="/participant-portal/schedule">
        <ProtectedRoute allowedRoles={[...PARTICIPANT_ROLES]}>
          <ParticipantPortalProvider><ParticipantSchedulePage /></ParticipantPortalProvider>
        </ProtectedRoute>
      </Route>

      <Route path="/participant-portal/documents">
        <ProtectedRoute allowedRoles={[...PARTICIPANT_ROLES]}>
          <ParticipantPortalProvider><ParticipantDocumentsPage /></ParticipantPortalProvider>
        </ProtectedRoute>
      </Route>

      <Route path="/participant-portal/settings">
        <ProtectedRoute allowedRoles={[...PARTICIPANT_ROLES]}>
          <ParticipantPortalProvider><ParticipantSettingsPage /></ParticipantPortalProvider>
        </ProtectedRoute>
      </Route>

      <Route path="/participant-portal/plan">
        <ProtectedRoute allowedRoles={[...PARTICIPANT_ROLES]}>
          <ParticipantPortalProvider><ParticipantPlanPage /></ParticipantPortalProvider>
        </ProtectedRoute>
      </Route>

      {/* Earlier portal addresses — bookmarks and old links still land somewhere sensible. */}
      <Route path="/participant-portal/service-agreement">
        <Redirect to="/participant-portal/documents" replace />
      </Route>
      <Route path="/participant-portal/profile">
        <ProtectedRoute allowedRoles={[...PARTICIPANT_ROLES]}>
          <ParticipantPortalProvider><ParticipantProfilePage /></ParticipantPortalProvider>
        </ProtectedRoute>
      </Route>

      <Route path="/participant-portal/invoices">
        <ProtectedRoute allowedRoles={[...PARTICIPANT_ROLES]}>
          <ParticipantPortalProvider><ParticipantInvoicesPage /></ParticipantPortalProvider>
        </ProtectedRoute>
      </Route>

      <Route path="/participant-portal">
        <ProtectedRoute allowedRoles={[...PARTICIPANT_ROLES]}>
          <ParticipantPortalProvider><ParticipantOverviewPage /></ParticipantPortalProvider>
        </ProtectedRoute>
      </Route>

      {/* ── Managing Director Workspaces ──────────────────────────────────── */}
      <Route path="/md/planning">
        <ProtectedRoute allowedRoles={[...MD_ROLES]} requiredCapability="executive_dashboard" capabilityLabel="Executive dashboard">
          <PlanningPage />
        </ProtectedRoute>
      </Route>

      <Route path="/md/executive">
        <ProtectedRoute allowedRoles={[...MD_ROLES]} requiredCapability="executive_dashboard" capabilityLabel="Executive dashboard">
          <MDExecutivePage />
        </ProtectedRoute>
      </Route>

      <Route path="/md/schedule">
        <ProtectedRoute allowedRoles={[...MD_ROLES]}>
          <LegacyScheduleRedirect />
        </ProtectedRoute>
      </Route>

      <Route path="/md/service-delivery">
        <ProtectedRoute allowedRoles={[...MD_ROLES]}>
          <MDServiceDeliveryPage />
        </ProtectedRoute>
      </Route>

      <Route path="/md/staff">
        <ProtectedRoute allowedRoles={[...MD_ROLES]}>
          <MDStaffPage />
        </ProtectedRoute>
      </Route>

      <Route path="/md/compliance">
        <ProtectedRoute allowedRoles={[...MD_ROLES]} requiredCapability="governance_vault" capabilityLabel="Audit & Compliance">
          <MDCompliancePage />
        </ProtectedRoute>
      </Route>

      <Route path="/md/audit-readiness">
        <ProtectedRoute allowedRoles={[...MD_ROLES]} requiredCapability="governance_vault" capabilityLabel="Audit readiness">
          <LegacyAuditRedirect />
        </ProtectedRoute>
      </Route>

      <Route path="/md/vault">
        <ProtectedRoute allowedRoles={[...MD_ROLES]} requiredCapability="governance_vault" capabilityLabel="Governance & policy document vault">
          <MDVaultHomePage />
        </ProtectedRoute>
      </Route>

      <Route path="/md/vault/tree/:top">
        {(params) => (
          <ProtectedRoute allowedRoles={[...MD_ROLES]} requiredCapability="governance_vault" capabilityLabel="Governance & policy document vault">
            <MDVaultTreeFolderPage top={params.top} />
          </ProtectedRoute>
        )}
      </Route>

      <Route path="/md/vault/tree/:top/person/:personId">
        {(params) => (
          <ProtectedRoute allowedRoles={[...MD_ROLES]} requiredCapability="governance_vault" capabilityLabel="Governance & policy document vault">
            <MDVaultTreeFolderPage top={params.top} personId={params.personId} />
          </ProtectedRoute>
        )}
      </Route>

      <Route path="/md/vault/tree/:top/person/:personId/:sub">
        {(params) => (
          <ProtectedRoute allowedRoles={[...MD_ROLES]} requiredCapability="governance_vault" capabilityLabel="Governance & policy document vault">
            <MDVaultTreeFolderPage top={params.top} personId={params.personId} sub={params.sub} />
          </ProtectedRoute>
        )}
      </Route>

      <Route path="/md/vault/tree/:top/:sub">
        {(params) => (
          <ProtectedRoute allowedRoles={[...MD_ROLES]} requiredCapability="governance_vault" capabilityLabel="Governance & policy document vault">
            <MDVaultTreeFolderPage top={params.top} sub={params.sub} />
          </ProtectedRoute>
        )}
      </Route>

      <Route path="/md/vault/:category">
        {(params) => (
          <ProtectedRoute allowedRoles={[...MD_ROLES]} requiredCapability="governance_vault" capabilityLabel="Governance & policy document vault">
            <MDVaultFolderPage category={params.category} />
          </ProtectedRoute>
        )}
      </Route>

      <Route path="/md/financial">
        <ProtectedRoute allowedRoles={[...MD_ROLES]} requiredCapability="financial_overview" capabilityLabel="Finances and wages">
          <MDFinancialPage />
        </ProtectedRoute>
      </Route>

      <Route path="/md/calendar">
        <ProtectedRoute allowedRoles={[...MD_ROLES]}>
          <MDCalendarPage />
        </ProtectedRoute>
      </Route>

      <Route path="/md/onboarding">
        <ProtectedRoute allowedRoles={[...MD_ROLES]}>
          <MDOnboardingPage />
        </ProtectedRoute>
      </Route>

      <Route path="/md/onboarding/setup">
        <ProtectedRoute allowedRoles={[...MD_ROLES]}>
          <MDOnboardingSetupPage />
        </ProtectedRoute>
      </Route>

      <Route path="/md/onboarding/training">
        <ProtectedRoute allowedRoles={[...MD_ROLES]} requiredCapability="onboarding_program_design" capabilityLabel="Staff onboarding program design">
          <MDOnboardingTrainingPage />
        </ProtectedRoute>
      </Route>

      {/* Worker-Participant Matching Enhancement, Phase 1 — shared tag taxonomy,
             same coordinator+MD access as /md/staff-onboarding. */}
      {/* Move to CareCliQ: CSV import of participants and staff. */}
      <Route path="/md/import">
        <ProtectedRoute allowedRoles={[...MD_ROLES]}>
          <DataImportPage />
        </ProtectedRoute>
      </Route>

      <Route path="/md/tags">
        <ProtectedRoute allowedRoles={["support_coordinator", "managing_director"]}>
          <TagManagementPage />
        </ProtectedRoute>
      </Route>

      {/* ── Staff / Participant Onboarding — both routes render the same
             OnboardingWorkspace shell so HubLayout mounts once and the
             Staff/Participants toggle switches without remounting the
             sidebar. Coordinators and MD both get staff read access;
             participant onboarding is MD-only. ─────────────────────────── */}
      <Route path="/md/staff-onboarding">
        <ProtectedRoute allowedRoles={["support_coordinator", "managing_director"]}>
          <OnboardingWorkspace />
        </ProtectedRoute>
      </Route>

      <Route path="/onboard-participant">
        <ProtectedRoute allowedRoles={[...MD_ROLES]}>
          <OnboardingWorkspace />
        </ProtectedRoute>
      </Route>

      <Route path="/onboard-participant/active">
        <ProtectedRoute allowedRoles={[...MD_ROLES]}>
          <OnboardingWorkspace />
        </ProtectedRoute>
      </Route>

      <Route path="/onboard-participant/complaints">
        <ProtectedRoute allowedRoles={[...MD_ROLES]}>
          <OnboardingWorkspace />
        </ProtectedRoute>
      </Route>

      {/* ── Dashboard — all roles ─────────────────────────────────────────── */}
      <Route path="/dashboard">
        <ProtectedRoute allowedRoles={[...ALL_ROLES]}>
          <RoleAwareShell><Dashboard /></RoleAwareShell>
        </ProtectedRoute>
      </Route>

      {/* ── Participants ──────────────────────────────────────────────────── */}
      {/* List: all roles (backend scopes to allocated for workers) */}
      <Route path="/my-clients">
        <ProtectedRoute allowedRoles={[...WORKER_ROLES]}>
          <AppLayout><MyClients /></AppLayout>
        </ProtectedRoute>
      </Route>

      <Route path="/my-clients/:id">
        {(params) => (
          <ProtectedRoute allowedRoles={[...WORKER_ROLES]}>
            <AppLayout><MyClientDetail id={params.id} /></AppLayout>
          </ProtectedRoute>
        )}
      </Route>

      <Route path="/my-compliance">
        <ProtectedRoute allowedRoles={[...WORKER_ROLES]}>
          <AppLayout><MyCompliance /></AppLayout>
        </ProtectedRoute>
      </Route>

      <Route path="/worker/shift-history">
        <ProtectedRoute allowedRoles={[...WORKER_ROLES]}>
          <AppLayout><WorkerShiftHistory /></AppLayout>
        </ProtectedRoute>
      </Route>

      <Route path="/worker/travel">
        <ProtectedRoute allowedRoles={[...WORKER_ROLES]}>
          <AppLayout><WorkerTravelExpenses /></AppLayout>
        </ProtectedRoute>
      </Route>

      <Route path="/worker/accessibility">
        <Redirect to="/accessibility" />
      </Route>

      <Route path="/accessibility">
        <ProtectedRoute allowedRoles={[...ALL_ROLES]}>
          <RoleAwareShell><WorkerAccessibility /></RoleAwareShell>
        </ProtectedRoute>
      </Route>

      <Route path="/worker/performance">
        <ProtectedRoute allowedRoles={[...WORKER_ROLES]}>
          <AppLayout><WorkerPerformanceDashboard /></AppLayout>
        </ProtectedRoute>
      </Route>

      <Route path="/worker/training">
        <ProtectedRoute allowedRoles={[...WORKER_ROLES]}>
          <AppLayout><WorkerTraining /></AppLayout>
        </ProtectedRoute>
      </Route>

      <Route path="/worker-induction">
        <ProtectedRoute allowedRoles={[...WORKER_ROLES]}>
          <AppLayout><WorkerInduction /></AppLayout>
        </ProtectedRoute>
      </Route>

      <Route path="/worker-policies">
        <ProtectedRoute allowedRoles={[...WORKER_ROLES]}>
          <AppLayout><WorkerPolicies /></AppLayout>
        </ProtectedRoute>
      </Route>

      <Route path="/worker/feedback/:id">
        {(params) => (
          <ProtectedRoute allowedRoles={[...WORKER_ROLES]}>
            <AppLayout><WorkerFeedback /></AppLayout>
          </ProtectedRoute>
        )}
      </Route>

      {/* <Route path="/calendar">
        <ProtectedRoute allowedRoles={[...WORKER_ROLES]}>
          <AppLayout><WorkerScheduleCalendar /></AppLayout>
        </ProtectedRoute>
      </Route> */}

      <Route path="/my-shifts/requests">
        <ProtectedRoute allowedRoles={[...WORKER_ROLES]}>
          <AppLayout><WorkerScheduleRequests /></AppLayout>
        </ProtectedRoute>
      </Route>

      <Route path="/my-shifts/:id/briefing">
        {(params) => (
          <ProtectedRoute allowedRoles={[...WORKER_ROLES]}>
            <AppLayout><MyShiftBriefing /></AppLayout>
          </ProtectedRoute>
        )}
      </Route>

      <Route path="/my-shifts/:id/message-office">
        {(params) => (
          <ProtectedRoute allowedRoles={[...WORKER_ROLES]}>
            <AppLayout><MyShiftMessageOffice /></AppLayout>
          </ProtectedRoute>
        )}
      </Route>

      <Route path="/my-shifts/:id">
        {(params) => (
          <ProtectedRoute allowedRoles={[...WORKER_ROLES]}>
            <AppLayout><MyShiftDetail id={params.id} /></AppLayout>
          </ProtectedRoute>
        )}
      </Route>

      <Route path="/my-shifts">
        <ProtectedRoute allowedRoles={[...WORKER_ROLES]}>
          <AppLayout><MyShifts /></AppLayout>
        </ProtectedRoute>
      </Route>

      <Route path="/tasks">
        <ProtectedRoute allowedRoles={[...WORKER_ROLES]}>
          <AppLayout><Tasks /></AppLayout>
        </ProtectedRoute>
      </Route>

      <Route path="/worker/messages">
        <ProtectedRoute allowedRoles={[...WORKER_ROLES]}>
          <AppLayout><WorkerMessages /></AppLayout>
        </ProtectedRoute>
      </Route>

      <Route path="/worker/availability">
        <ProtectedRoute allowedRoles={[...WORKER_ROLES]}>
          <AppLayout><WorkerAvailabilityPage /></AppLayout>
        </ProtectedRoute>
      </Route>

      <Route path="/worker/help">
        <ProtectedRoute allowedRoles={[...WORKER_ROLES]}>
          <AppLayout><WorkerHelp /></AppLayout>
        </ProtectedRoute>
      </Route>

      <Route path="/worker/sync-status">
        <ProtectedRoute allowedRoles={[...WORKER_ROLES]}>
          <AppLayout><WorkerSyncStatus /></AppLayout>
        </ProtectedRoute>
      </Route>

      <Route path="/notifications/settings">
        <ProtectedRoute allowedRoles={[...ALL_ROLES]}>
          <NotificationSettingsRedirect />
        </ProtectedRoute>
      </Route>

      <Route path="/notifications">
        <ProtectedRoute allowedRoles={[...ALL_ROLES]}>
          <RoleAwareShell><NotificationsPage /></RoleAwareShell>
        </ProtectedRoute>
      </Route>

      <Route path="/worker/notifications">
        <Redirect to="/notifications" />
      </Route>

      <Route path="/worker-ndis-plan">
        <ProtectedRoute allowedRoles={[...WORKER_ROLES]}>
          <AppLayout><WorkerNdisPlan /></AppLayout>
        </ProtectedRoute>
      </Route>

      <Route path="/toolkit">
        <ProtectedRoute allowedRoles={[...ALL_ROLES]}>
          <RoleAwareShell><Toolkit /></RoleAwareShell>
        </ProtectedRoute>
      </Route>

      {/* The managing director holds every coordinator authority, so these
          coordinator pages open for them too, inside the Hub layout. */}
      <Route path="/team">
        <ProtectedRoute allowedRoles={[...COORDINATOR_ROLES, ...MD_ROLES]}>
          <RoleAwareShell><Team /></RoleAwareShell>
        </ProtectedRoute>
      </Route>

      <Route path="/coordinator/verification">
        <ProtectedRoute allowedRoles={[...COORDINATOR_ROLES, ...MD_ROLES]}>
          <RoleAwareShell><CoordinatorVerificationPage /></RoleAwareShell>
        </ProtectedRoute>
      </Route>
      <Route path="/coordinator/rostering">
        <ProtectedRoute allowedRoles={[...COORDINATOR_ROLES, ...MD_ROLES]}>
          <RoleAwareShell><CoordinatorRosteringPage /></RoleAwareShell>
        </ProtectedRoute>
      </Route>

      <Route path="/appointments">
        <ProtectedRoute allowedRoles={[...COORDINATOR_ROLES, ...MD_ROLES]}>
          <RoleAwareShell><StaffAppointmentsPage /></RoleAwareShell>
        </ProtectedRoute>
      </Route>

      <Route path="/coordinator/live">
        <ProtectedRoute allowedRoles={[...COORDINATOR_ROLES, ...MD_ROLES]}>
          <RoleAwareShell><CoordinatorLivePage /></RoleAwareShell>
        </ProtectedRoute>
      </Route>

      <Route path="/coordinator/monitor">
        <ProtectedRoute allowedRoles={[...COORDINATOR_ROLES, ...MD_ROLES]}>
          <RoleAwareShell><CoordinatorMonitorPage /></RoleAwareShell>
        </ProtectedRoute>
      </Route>

      <Route path="/coordinator/travel">
        <ProtectedRoute allowedRoles={[...COORDINATOR_ROLES, ...MD_ROLES]}>
          <RoleAwareShell><CoordinatorTravelExpenses /></RoleAwareShell>
        </ProtectedRoute>
      </Route>

      <Route path="/payroll">
        <ProtectedRoute allowedRoles={[...COORDINATOR_ROLES, ...MD_ROLES]}>
          <RoleAwareShell><PayrollTimesheetsPage /></RoleAwareShell>
        </ProtectedRoute>
      </Route>

      <Route path="/audit-pack">
        <ProtectedRoute allowedRoles={[...COORDINATOR_ROLES, ...MD_ROLES]}>
          <RoleAwareShell><AuditPack /></RoleAwareShell>
        </ProtectedRoute>
      </Route>

      <Route path="/session-review">
        <ProtectedRoute allowedRoles={[...COORDINATOR_ROLES, ...MD_ROLES]}>
          <LegacySessionReviewRedirect />
        </ProtectedRoute>
      </Route>

      <Route path="/patients">
        <ProtectedRoute allowedRoles={[...COORDINATOR_ROLES, ...MD_ROLES]}>
          <ParticipantsForRole />
        </ProtectedRoute>
      </Route>

      {/* Create/Edit: coordinator + MD — workers cannot add or edit participants */}
      <Route path="/participants/new">
        <ProtectedRoute allowedRoles={[...COORDINATOR_ROLES, ...MD_ROLES]}>
          <RoleAwareShell><ParticipantNew /></RoleAwareShell>
        </ProtectedRoute>
      </Route>

      <Route path="/participants/:id/edit">
        {(params) => (
          <ProtectedRoute allowedRoles={[...COORDINATOR_ROLES, ...MD_ROLES]}>
            <RoleAwareShell><ParticipantEdit id={params.id} /></RoleAwareShell>
          </ProtectedRoute>
        )}
      </Route>

      {/* ── Sessions ─────────────────────────────────────────────────────── */}
      {/* All roles — backend scopes to allocated for workers */}
      <Route path="/sessions">
        <ProtectedRoute allowedRoles={[...COORDINATOR_ROLES, ...MD_ROLES]}>
          <RoleAwareShell><Sessions /></RoleAwareShell>
        </ProtectedRoute>
      </Route>

      <Route path="/sessions/new">
        <ProtectedRoute allowedRoles={[...COORDINATOR_ROLES, ...MD_ROLES]}>
          <RoleAwareShell><SessionNew /></RoleAwareShell>
        </ProtectedRoute>
      </Route>

      <Route path="/sessions/:id/live">
        {(params) => (
          <ProtectedRoute allowedRoles={[...ALL_ROLES]}>
            <SessionLive />
          </ProtectedRoute>
        )}
      </Route>

      <Route path="/sessions/:id">
        {(params) => (
          <ProtectedRoute allowedRoles={[...ALL_ROLES]}>
            <RoleAwareShell><SessionDetail id={params.id} /></RoleAwareShell>
          </ProtectedRoute>
        )}
      </Route>

      {/* ── Incidents ────────────────────────────────────────────────────── */}
      {/* All roles — backend scopes to own incidents for workers */}
      <Route path="/incidents">
        <ProtectedRoute allowedRoles={[...ALL_ROLES]}>
          <RoleAwareShell><Incidents /></RoleAwareShell>
        </ProtectedRoute>
      </Route>

      <Route path="/incidents/new">
        <ProtectedRoute allowedRoles={[...ALL_ROLES]}>
          <RoleAwareShell><IncidentNew /></RoleAwareShell>
        </ProtectedRoute>
      </Route>

      {/* Legacy nav links still point here — keep redirect so workers don't hit a blank 404 */}
      <Route path="/incident-new">
        <Redirect to="/incidents/new" />
      </Route>

      {/* ── Feedback & Reports ───────────────────────────────────────────── */}
      {/* All roles — any staff member can submit; backend scopes the list to
          own reports for support_worker, org-wide for coordinator/MD. */}
      <Route path="/feedback-reports">
        <ProtectedRoute allowedRoles={[...ALL_ROLES]}>
          <RoleAwareShell><FeedbackReports /></RoleAwareShell>
        </ProtectedRoute>
      </Route>

      <Route path="/incidents/:id">
        {(params) => (
          <ProtectedRoute allowedRoles={[...ALL_ROLES]}>
            <RoleAwareShell><IncidentDetail id={params.id} /></RoleAwareShell>
          </ProtectedRoute>
        )}
      </Route>

      {/* ── Compliance — support coordinator + managing director ─────────── */}
      <Route path="/compliance">
        <ProtectedRoute allowedRoles={[...COORDINATOR_ROLES, ...MD_ROLES]}>
          <AppLayout><Compliance /></AppLayout>
        </ProtectedRoute>
      </Route>

      {/* ── Reports — support coordinator + managing director + allied health ── */}
      <Route path="/reports">
        <ProtectedRoute allowedRoles={[...COORDINATOR_ROLES, ...MD_ROLES]}>
          <RoleAwareShell><Reports /></RoleAwareShell>
        </ProtectedRoute>
      </Route>

      <Route path="/documents">
        <ProtectedRoute allowedRoles={[...COORDINATOR_ROLES, ...MD_ROLES]}>
          <RoleAwareShell><Reports /></RoleAwareShell>
        </ProtectedRoute>
      </Route>

      <Route path="/billing">
        <ProtectedRoute allowedRoles={[...COORDINATOR_ROLES, ...MD_ROLES]}>
          <RoleAwareShell><Billing /></RoleAwareShell>
        </ProtectedRoute>
      </Route>

      <Route path="/platform-billing">
        <ProtectedRoute allowedRoles={[...MD_ROLES]}>
          <PlatformBilling />
        </ProtectedRoute>
      </Route>

      <Route path="/worker/profile">
        <ProtectedRoute allowedRoles={[...ALL_ROLES]}>
          <RoleAwareShell><WorkerProfile /></RoleAwareShell>
        </ProtectedRoute>
      </Route>

      <Route path="/worker/security">
        <ProtectedRoute allowedRoles={[...ALL_ROLES]}>
          <RoleAwareShell><WorkerSecurity /></RoleAwareShell>
        </ProtectedRoute>
      </Route>

      <Route path="/worker/privacy">
        <ProtectedRoute allowedRoles={[...WORKER_ROLES]}>
          <AppLayout><WorkerPrivacy /></AppLayout>
        </ProtectedRoute>
      </Route>

      {/* ── Settings — all roles (workers can manage their own settings) ─── */}
      <Route path="/settings">
        <ProtectedRoute allowedRoles={[...ALL_ROLES]}>
          <RoleAwareShell><Settings /></RoleAwareShell>
        </ProtectedRoute>
      </Route>

      {/* Xero sends the director back here after they choose their organisation. */}
      <Route path="/integrations/xero/callback">
        <ProtectedRoute allowedRoles={["managing_director"]}>
          <RoleAwareShell><XeroCallbackPage /></RoleAwareShell>
        </ProtectedRoute>
      </Route>

      {/* MYOB sends the director back here after they choose the company file. */}
      <Route path="/integrations/myob/callback">
        <ProtectedRoute allowedRoles={["managing_director"]}>
          <RoleAwareShell><MyobCallbackPage /></RoleAwareShell>
        </ProtectedRoute>
      </Route>

      {/* Employment Hero (payroll) sends the director back here after they sign in. */}
      <Route path="/integrations/employment-hero/callback">
        <ProtectedRoute allowedRoles={["managing_director"]}>
          <RoleAwareShell><EmploymentHeroCallbackPage /></RoleAwareShell>
        </ProtectedRoute>
      </Route>

      {/* API test console: development builds only (it reads a password from
          the build environment, which would be public in production). */}
      <Route path="/dev/progress-test">
        {import.meta.env.DEV ? (
          <ProtectedRoute allowedRoles={[...ALL_ROLES]}>
            <DevProgressTestPage />
          </ProtectedRoute>
        ) : (
          <NotFound />
        )}
      </Route>

      <Route component={NotFound} />
    </Switch>
  );
}

function App() {
  return (
    <AppErrorBoundary>
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <AuthProvider>
          <AccessibilityProvider>
            <OfflineSyncProvider>
              <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, "")}>
                <AuthSessionGuards />
                <WelcomeScreenGate />
                <OnboardingCompleteGate />
                <SubscriptionBanner />
                <PersonDetailsProvider><MeetingRecorderRoot><Router /></MeetingRecorderRoot></PersonDetailsProvider>
              </WouterRouter>
            </OfflineSyncProvider>
            <Toaster />
          </AccessibilityProvider>
        </AuthProvider>
      </TooltipProvider>
    </QueryClientProvider>
    </AppErrorBoundary>
  );
}

export default App;
