import { SettingsNavigation, resolveSettingsSection } from "@/components/settings/SettingsNavigation";
import { VoiceTranscriptionCard } from "@/components/settings/VoiceTranscriptionCard";
import { PracticeCoordinatorCard } from "@/components/settings/PracticeCoordinatorCard";
import { PageHeader } from "@/components/layout/PageKit";
import { BillingSection } from "@/components/settings/BillingSection";
import { DelegatedAccessSection } from "@/components/settings/DelegatedAccessSection";
import { MyTemporaryAccess } from "@/components/settings/MyTemporaryAccess";
import { useMyAccessGrants } from "@/hooks/useMyAccessGrants";
import { TemporaryAccessBanner } from "@/components/TemporaryAccessBanner";
import { useRef, useState, useEffect, useCallback } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { getStoredSignature, saveSignature, clearSignature } from "@/lib/signature-store";
import {
  changePassword,
  requestPasswordReset,
  getMe,
} from "@/services/userService";
import { DeviceNotifications } from "@/components/notifications/DeviceNotifications";
import { NotificationPreferencesEditor, type NotificationPrefGroup } from "@/components/notifications/NotificationPreferencesEditor";
import { NavLayoutCard } from "@/components/settings/NavLayoutSettings";
import { IntegrationsSection } from "@/components/settings/IntegrationsSection";
import { ServicesSection } from "@/components/settings/ServicesSection";
import { SettingsCard, SettingsField, SettingsLoading, SettingsRow, SettingsSaveBar, SettingsSection, SettingsTag } from "@/components/settings/SettingsKit";
import {
  PenLine,
  Upload,
  Trash2,
  Check,
  RotateCcw,
  ImageIcon,
  Loader2,
  Building2,
  Settings2,
  ShieldCheck,
  User,
  Plus,
  X,
  Info,
  Copy,
  Bell,
  LockKeyhole,
  Pencil,
  QrCode,
  AlertTriangle,
  Accessibility as AccessibilityIcon,
  Shield,
  CreditCard,
  Bug,
  Lightbulb,
  Paperclip,
  Video,
  Clock,
  Plug,
  ListChecks,
} from "lucide-react";
import { AccessibilityPanel } from "@/components/AccessibilityPanel";
import { ProfilePhotoUpload } from "@/components/ProfilePhotoUpload";
import WorkerPrivacy from "@/pages/worker-privacy";
import { formatDistanceToNow } from "date-fns";
import QRCode from "react-qr-code";
import { PasswordInput } from "@/components/PasswordInput";
import { useToast } from "@/hooks/use-toast";
import { submitBugReport } from "@/services/bugReportService";
import { readFileAsBase64 } from "@/lib/read-file-as-base64";
import {
  startNativeTotpEnrollment,
  verifyNativeTotpEnrollment,
  getNativeMfaStatus,
  unenrollNativeTotp,
  type NativeMfaStatus,
} from "@/services/nativeMfaService";
import { storeAndApplySupabaseSession } from "@/lib/supabase";
import { getRememberDevicePreference } from "@/lib/auth-session";
import { submitImprovementFeedback } from "@/services/improvementFeedbackService";
import { OrganisationDetailsCard } from "@/components/settings/OrganisationDetailsCard";
import { AgreementCheckCard } from "@/components/settings/AgreementCheckCard";
import { useAuth } from "@/contexts/AuthContext";
import { useAccessibility } from "@/contexts/AccessibilityContext";
import { apiFetch } from "@/lib/api-fetch";
import { BranchesSection, BranchStateSelect } from "@/components/branches/BranchesSection";
import { useBranches, useInvalidateBranches } from "@/hooks/useBranches";
import { useReAuth } from "@/hooks/useReAuth";
import { useSearch, useLocation } from "wouter";
import {
  useGetPractitionerSettings,
  useSavePractitionerSettings,
} from "@workspace/api-client-react";
import {
  disableMfa,
  getLoginHistory,
  getMfaStatus,
  listSessions,
  listTrustedDevices,
  logoutOtherSessions,
  renameSession,
  renameTrustedDevice,
  revokeTrustedDevice,
  startTotpEnrollment,
  verifyTotpEnrollment,
  type LoginHistoryEntry,
  type MfaStatus,
  type TrustedDevice,
  type UserSession,
} from "@/services/securityService";
import {
  getOrganizationBranding,
  updateOrganizationBranding,
  uploadOrganizationLogo,
  removeOrganizationLogo,
  type OrganizationBranding,
} from "@/services/organizationBrandingService";
import {
  getOrganizationAbbrevStatus,
  checkOrganizationAbbrevAvailable,
  setOrganizationAbbrev,
} from "@/services/organizationAbbrevService";

// ---------------------------------------------------------------------------
// ABN validation: 11 digits only (optional field)
// ---------------------------------------------------------------------------
function isValidABNFormat(abn: string): boolean {
  const digits = abn.replace(/\s/g, "");
  return digits === "" || /^\d{11}$/.test(digits);
}

// ---------------------------------------------------------------------------
// Sidebar nav items
// ---------------------------------------------------------------------------
type SectionId = "services" | "account" | "security" | "provider" | "defaults" | "compliance" | "notifications" | "accessibility" | "privacy" | "billing" | "branding" | "branches" | "bugReport" | "improvementFeedback" | "delegatedAccess" | "integrations";

const SETTINGS_DESCRIPTIONS: Partial<Record<SectionId, string>> = {
  account: "Profile and contact details", security: "Password, sign-in and devices",
  provider: "Organisation and business details", defaults: "Your documentation preferences",
  compliance: "Documentation and signature settings", accessibility: "Text, colours and language",
  privacy: "Your information and permissions", notifications: "Alerts and reminders",
  billing: "CareCliQ plan and subscription",
  branding: "Logo and organisation appearance", delegatedAccess: "Temporary access for staff",
  integrations: "Xero and other connected systems",
  services: "What you offer, for bookings",
  bugReport: "Get help with a technical issue", improvementFeedback: "Suggest an improvement",
};

const NAV_ITEMS: { id: SectionId; labelKey: string; icon: React.ComponentType<{ className?: string; style?: React.CSSProperties }>; coordinatorOrMdOnly?: boolean; mdOnly?: boolean; requiredCapability?: string }[] = [
  { id: "account",       labelKey: "settings.nav.account",          icon: User        },
  { id: "security",      labelKey: "settings.nav.security",         icon: LockKeyhole },
  { id: "provider",      labelKey: "settings.nav.provider",          icon: Building2   },
  { id: "defaults",      labelKey: "settings.nav.defaults",          icon: Settings2   },
  { id: "compliance",    labelKey: "settings.nav.compliance",        icon: ShieldCheck },
  { id: "accessibility", labelKey: "settings.nav.accessibility",     icon: AccessibilityIcon },
  { id: "privacy",       labelKey: "settings.nav.privacy",           icon: Shield      },
  { id: "notifications", labelKey: "settings.nav.notifications",     icon: Bell, coordinatorOrMdOnly: true },
  { id: "bugReport",     labelKey: "settings.nav.bugReport",         icon: Bug         },
  // improvementFeedback and delegatedAccess stay strictly MD-only — neither
  // is in the delegated-access capability catalog (product feedback to the
  // vendor isn't a delegable capability, and letting a coordinator grant
  // *more* delegated access would be a privilege-escalation hole).
  { id: "improvementFeedback", labelKey: "settings.nav.improvementFeedback", icon: Lightbulb, mdOnly: true },
  { id: "billing",       labelKey: "settings.nav.billing",           icon: CreditCard, mdOnly: true, requiredCapability: "platform_billing" },
  { id: "branding",      labelKey: "settings.nav.branding",          icon: ImageIcon, mdOnly: true, requiredCapability: "org_branding" },
  { id: "services",      labelKey: "settings.nav.services",          icon: ListChecks, mdOnly: true },
  { id: "integrations",  labelKey: "settings.nav.integrations",      icon: Plug, mdOnly: true },
  // "branches" intentionally left out of NAV_ITEMS for now — multi-office
  // management is deferred; single-office providers use the "Business
  // location" picker on the Provider tab instead. BranchesSection and the
  // /api/branches backend are untouched, just not linked from the sidebar.
  { id: "delegatedAccess", labelKey: "settings.nav.delegatedAccess", icon: Clock, mdOnly: true },
];

// ---------------------------------------------------------------------------
// Layout pieces: thin wrappers over components/settings/SettingsKit so every
// tab shares the same header, card, row and save-bar spacing.
// ---------------------------------------------------------------------------
function SettingRow({
  title,
  description,
  checked,
  onCheckedChange,
}: {
  title: string;
  description: string;
  checked: boolean;
  onCheckedChange: (v: boolean) => void;
}) {
  return (
    <SettingsRow
      title={title}
      description={description}
      control={<Switch aria-label={title} checked={checked} onCheckedChange={onCheckedChange} />}
    />
  );
}

function Section({
  title,
  description,
  actions,
  children,
}: {
  title: string;
  description: string;
  actions?: React.ReactNode;
  /** Kept for callers; the heading is text only. */
  icon?: React.ComponentType<{ className?: string; style?: React.CSSProperties }>;
  children: React.ReactNode;
}) {
  return <SettingsSection title={title} description={description} actions={actions}>{children}</SettingsSection>;
}

const StickyActionBar = SettingsSaveBar;

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------
// -----------------------------------------------------------------------------
// CARECLIQV2-241: Notification Preferences section
// -----------------------------------------------------------------------------

// What reaches coordinators and directors, grouped. Keys are backend
// NOTIFICATION_EVENTS (notification_service.py); a row toggles all its keys.
const OFFICE_NOTIF_GROUPS: NotificationPrefGroup[] = [
  { id: "safety", keys: ["safety_alert"], label: "Emergency incidents", description: "Always pops up, even during quiet hours.", popupLocked: true },
  { id: "cannot_attend", keys: ["worker_cannot_attend"], label: "A worker can't make their shift", description: "The shift needs reassigning." },
  { id: "offer_exhausted", keys: ["shift_offer_exhausted"], label: "No one accepted a shift offer", description: "Every suggested worker declined or didn't respond." },
  { id: "auto_cancelled", keys: ["shift_auto_cancelled_unassigned"], label: "Unfilled shift cancelled", description: "A shift reached its start time with no one assigned." },
  { id: "overdue", keys: ["shift_auto_ended_overdue", "shift_documentation_overdue"], label: "Overdue shifts and notes", description: "Shifts ended automatically, or shift notes not finished in time." },
  { id: "messages", keys: ["coordinator_message"], label: "Messages and incident reports", description: "Messages from staff on shift, new incident reports and staff requests." },
  { id: "incident_followups", keys: ["incident_pending_overdue", "incident_notification_alert"], label: "Incident follow-ups", description: "Reports still missing details, and NDIS notification deadlines." },
  { id: "medication", keys: ["medication_alert"], label: "Medication alerts", description: "Overdue doses and PRN limits reached." },
  { id: "training", keys: ["training_request", "training_completion_review"], label: "Training", description: "Training requests and completions to review." },
  { id: "screening", keys: ["ndis_screening_recheck_due"], label: "Worker screening rechecks", description: "NDIS Worker Screening coming up for renewal." },
  {
    id: "hiring",
    keys: ["invite_request", "applicant_stage_stuck", "onboarding_stage_reminder", "onboarding_stage_auto_inactive", "offer_letter_expired", "hire_invite_expired", "hire_invite_pending"],
    label: "Hiring and onboarding",
    description: "Requests to join, applicants waiting on you, and offers or invites that need attention.",
  },
];

function NotificationsSection() {
  const { translate } = useAccessibility();
  return (
    <Section
      title={translate("settings.notifications.title")}
      description={translate("settings.notifications.subtitle")}
      icon={Bell}
    >
      <SettingsCard title={translate("devices.title")} description={translate("devices.hint")}>
        <DeviceNotifications />
      </SettingsCard>
      <NotificationPreferencesEditor groups={OFFICE_NOTIF_GROUPS} />
    </Section>
  );
}

// -----------------------------------------------------------------------------
// Security Section: available to all roles
// -----------------------------------------------------------------------------

function ShowAllRow({ expanded, total, onToggle }: { expanded: boolean; total: number; onToggle: () => void }) {
  return (
    <button
      type="button"
      aria-expanded={expanded}
      onClick={onToggle}
      className="flex w-full items-center justify-center px-5 py-2.5 text-[13px] font-medium text-cc-plum transition-colors hover:bg-cc-soft focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cc-plum"
    >
      {expanded ? "Show fewer" : `Show all ${total}`}
    </button>
  );
}

function SecuritySection() {
  const { toast } = useToast();
  const { translate, translateParams } = useAccessibility();
  const { requireReAuth, modal } = useReAuth();

  function formatWhen(value?: string | null) {
    if (!value) return translate("common.emDash");
    try {
      return formatDistanceToNow(new Date(value), { addSuffix: true });
    } catch {
      return value;
    }
  }

  const [loading, setLoading] = useState(true);
  const [mfaStatus, setMfaStatus] = useState<MfaStatus | null>(null);
  const [trustedDevices, setTrustedDevices] = useState<TrustedDevice[]>([]);
  const [sessions, setSessions] = useState<UserSession[]>([]);
  const [loginHistory, setLoginHistory] = useState<LoginHistoryEntry[]>([]);

  const [enrolling, setEnrolling] = useState(false);
  const [enrollSecret, setEnrollSecret] = useState<string | null>(null);
  const [enrollOtpAuthUrl, setEnrollOtpAuthUrl] = useState<string | null>(null);
  const [qrOpen, setQrOpen] = useState(false);
  const [enrollCode, setEnrollCode] = useState("");
  const [enrollBusy, setEnrollBusy] = useState(false);
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);

  const [disablePassword, setDisablePassword] = useState("");
  const [disableBusy, setDisableBusy] = useState(false);

  // -- NEW Supabase-native MFA (kept fully separate from the OLD pyotp
  // state above) --------------------------------------------------------
  const [nativeMfaStatus, setNativeMfaStatus] = useState<NativeMfaStatus | null>(null);
  const [nativeEnrolling, setNativeEnrolling] = useState(false);
  const [nativeFactorId, setNativeFactorId] = useState<string | null>(null);
  const [nativeQrUri, setNativeQrUri] = useState<string | null>(null);
  const [nativeSecret, setNativeSecret] = useState<string | null>(null);
  const [nativeCode, setNativeCode] = useState("");
  const [nativeBusy, setNativeBusy] = useState(false);
  const [nativeDisablePassword, setNativeDisablePassword] = useState("");
  const [nativeDisableBusy, setNativeDisableBusy] = useState(false);

  const [logoutOthersPassword, setLogoutOthersPassword] = useState("");
  const [logoutOthersBusy, setLogoutOthersBusy] = useState(false);

  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [renameKind, setRenameKind] = useState<"device" | "session" | null>(null);
  // Long lists start short (this device first); "Show all" opens the rest.
  const LIST_PREVIEW = 5;
  const [showAllDevices, setShowAllDevices] = useState(false);
  const [showAllSessions, setShowAllSessions] = useState(false);

  const loadSecurityData = useCallback(async () => {
    const [status, devices, activeSessions, history] = await Promise.all([
      getMfaStatus(),
      listTrustedDevices(),
      listSessions(),
      getLoginHistory(),
    ]);
    setMfaStatus(status);
    setTrustedDevices(devices);
    setSessions(activeSessions);
    setLoginHistory(history);
    try {
      const nativeStatus = await getNativeMfaStatus();
      setNativeMfaStatus(nativeStatus);
    } catch {
      // Realtime/Supabase session may not be applied yet on first paint —
      // non-fatal, the panel just shows its "not enabled" state.
      setNativeMfaStatus({ enabled: false, factor_id: null, current_level: null, next_level: null });
    }
  }, []);

  async function handleStartNativeEnrollment() {
    setNativeBusy(true);
    try {
      const payload = await startNativeTotpEnrollment();
      setNativeFactorId(payload.factor_id);
      setNativeQrUri(payload.uri);
      setNativeSecret(payload.secret);
      setNativeEnrolling(true);
      setNativeCode("");
    } catch (error) {
      toast({ title: translate("security.start2faFailed"), description: error instanceof Error ? error.message : translate("toast.tryAgain"), variant: "destructive" });
    } finally {
      setNativeBusy(false);
    }
  }

  async function handleVerifyNativeEnrollment(event: React.FormEvent) {
    event.preventDefault();
    if (!nativeFactorId || !nativeCode.trim()) return;
    setNativeBusy(true);
    try {
      const result = await verifyNativeTotpEnrollment(nativeFactorId, nativeCode.trim());
      await storeAndApplySupabaseSession(result.supabase_session, getRememberDevicePreference());
      setNativeMfaStatus({ enabled: true, factor_id: nativeFactorId, current_level: "aal2", next_level: "aal2" });
      setNativeEnrolling(false);
      setNativeFactorId(null);
      setNativeQrUri(null);
      setNativeSecret(null);
      setNativeCode("");
      toast({ title: translate("security.twoFactorEnabled"), description: translate("security.twoFactorEnabledHint") });
    } catch (error) {
      toast({ title: translate("security.verifyFailed"), description: error instanceof Error ? error.message : translate("security.verifyFailedHint"), variant: "destructive" });
    } finally {
      setNativeBusy(false);
    }
  }

  async function handleDisableNativeMfa(event: React.FormEvent) {
    event.preventDefault();
    if (!nativeDisablePassword || !nativeMfaStatus?.factor_id) return;
    setNativeDisableBusy(true);
    try {
      await unenrollNativeTotp(nativeMfaStatus.factor_id, nativeDisablePassword);
      setNativeMfaStatus({ enabled: false, factor_id: null, current_level: null, next_level: null });
      setNativeDisablePassword("");
      toast({ title: translate("security.twoFactorDisabled") });
    } catch (error) {
      toast({ title: translate("security.verifyFailed"), description: error instanceof Error ? error.message : translate("toast.tryAgain"), variant: "destructive" });
    } finally {
      setNativeDisableBusy(false);
    }
  }

  useEffect(() => {
    let active = true;
    loadSecurityData()
      .catch(() => {
        if (!active) return;
        toast({ title: translate("security.loadFailed"), variant: "destructive" });
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [loadSecurityData, toast]);

  async function handleStartEnrollment() {
    setEnrollBusy(true);
    try {
      const payload = await startTotpEnrollment();
      setEnrollSecret(payload.secret);
      setEnrollOtpAuthUrl(payload.otpauth_url);
      setEnrolling(true);
      setEnrollCode("");
      setRecoveryCodes(null);
    } catch (error) {
      toast({ title: translate("security.start2faFailed"), description: error instanceof Error ? error.message : translate("toast.tryAgain"), variant: "destructive" });
    } finally {
      setEnrollBusy(false);
    }
  }

  async function handleVerifyEnrollment(event: React.FormEvent) {
    event.preventDefault();
    if (!enrollCode.trim()) return;
    setEnrollBusy(true);
    try {
      const result = await verifyTotpEnrollment(enrollCode.trim());
      setRecoveryCodes(result.recovery_codes);
      setMfaStatus({ enabled: true, method: "totp", phone: null });
      setEnrolling(false);
      setEnrollSecret(null);
      setEnrollCode("");
      toast({ title: translate("security.twoFactorEnabled"), description: translate("security.twoFactorEnabledHint") });
    } catch (error) {
      toast({ title: translate("security.verifyFailed"), description: error instanceof Error ? error.message : translate("security.verifyFailedHint"), variant: "destructive" });
    } finally {
      setEnrollBusy(false);
    }
  }

  async function handleDisableMfa(event: React.FormEvent) {
    event.preventDefault();
    if (!disablePassword) return;
    setDisableBusy(true);
    try {
      await requireReAuth(async () => {
        await disableMfa(disablePassword);
        return true;
      });
      setMfaStatus({ enabled: false, method: null, phone: null });
      setDisablePassword("");
      toast({ title: translate("security.twoFactorDisabled") });
    } catch { /* requireReAuth handles cancellation */ } finally {
      setDisableBusy(false);
    }
  }

  async function handleRevokeDevice(deviceId: string) {
    try {
      await requireReAuth(async () => {
        await revokeTrustedDevice(deviceId);
        await loadSecurityData();
        return true;
      });
      toast({ title: translate("security.deviceRemoved") });
    } catch { /* noop */ }
  }

  async function handleLogoutOthers(event: React.FormEvent) {
    event.preventDefault();
    if (!logoutOthersPassword) return;
    setLogoutOthersBusy(true);
    try {
      await logoutOtherSessions(logoutOthersPassword);
      setLogoutOthersPassword("");
      await loadSecurityData();
      toast({ title: translate("security.signOutOthersSuccess") });
    } catch (error) {
      toast({ title: translate("security.signOutOthersFailed"), description: error instanceof Error ? error.message : translate("toast.tryAgain"), variant: "destructive" });
    } finally {
      setLogoutOthersBusy(false);
    }
  }

  async function submitRename() {
    if (!renamingId || !renameKind || !renameValue.trim()) return;
    try {
      if (renameKind === "device") {
        await renameTrustedDevice(renamingId, renameValue.trim());
      } else {
        await renameSession(renamingId, renameValue.trim());
      }
      setRenamingId(null);
      setRenameKind(null);
      setRenameValue("");
      await loadSecurityData();
      toast({ title: translate("security.nameUpdated") });
    } catch (error) {
      toast({ title: translate("security.renameFailed"), description: error instanceof Error ? error.message : translate("toast.tryAgain"), variant: "destructive" });
    }
  }

  if (loading) {
    return (
      <div className="flex items-center gap-2 py-10 text-sm" style={{ color: "var(--cc-muted)" }}>
        <Loader2 size={14} className="animate-spin" /> {translate("settings.loadingSecurity")}
      </div>
    );
  }

  return (
    <Section
      title={translate("security.title")}
      description={translate("security.subtitle")}
      icon={LockKeyhole}
    >
      {modal}

      {/* QR code dialog */}
      <Dialog open={qrOpen} onOpenChange={setQrOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>{translate("security.scanQr")}</DialogTitle>
            <DialogDescription>{translate("security.qrDescription")}</DialogDescription>
          </DialogHeader>
          {enrollOtpAuthUrl && (
            <div className="flex justify-center rounded-lg border border-cc-border bg-white p-5">
              <QRCode value={enrollOtpAuthUrl} size={200} bgColor="#FFFFFF" fgColor="#1A1A2E" />
            </div>
          )}
          <p className="text-center text-xs" style={{ color: "var(--cc-muted)" }}>{translate("security.qrManualHint")}</p>
        </DialogContent>
      </Dialog>

      {/* Rename dialog */}
      <Dialog open={!!renamingId} onOpenChange={(open) => { if (!open) { setRenamingId(null); setRenameKind(null); setRenameValue(""); } }}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>{renameKind === "device" ? translate("security.renameDevice") : translate("settings.renameSession")}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 pt-1">
            <Input value={renameValue} onChange={(e) => setRenameValue(e.target.value)} autoFocus />
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => { setRenamingId(null); setRenameKind(null); setRenameValue(""); }}>{translate("common.cancel")}</Button>
              <Button onClick={() => void submitRename()} disabled={!renameValue.trim()}>{translate("common.save")}</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Two-factor authentication */}
      <SettingsCard
        title={translate("security.twoFactor")}
        description={mfaStatus?.enabled ? undefined : "Add an extra layer of protection with an authenticator app (Google Authenticator, Authy, 1Password)."}
        action={mfaStatus?.enabled ? <SettingsTag tone="good"><Check className="h-3 w-3" /> {translate("security.twoFactorActive")}</SettingsTag> : undefined}
      >
        {recoveryCodes && (
          <div className="mb-4 rounded-lg p-4" style={{ background: "var(--cc-status-warning-bg)" }}>
            <p className="text-sm font-semibold" style={{ color: "var(--cc-text)" }}>{translate("security.recoveryCodes")}</p>
            <p className="mt-1 text-[13px]" style={{ color: "var(--cc-muted)" }}>{translate("security.recoveryCodesHint")}</p>
            <div className="mt-3 grid grid-cols-2 gap-2 font-mono text-sm sm:grid-cols-4" style={{ color: "var(--cc-text)" }}>
              {recoveryCodes.map((code) => (
                <div key={code} className="rounded-md border border-cc-border bg-cc-surface px-3 py-2 text-center">{code}</div>
              ))}
            </div>
            <Button type="button" variant="outline" className="mt-3"
              onClick={() => { void navigator.clipboard.writeText(recoveryCodes.join("\n")); toast({ title: translate("security.codesCopied") }); }}>
              <Copy className="h-4 w-4" /> {translate("security.copyCodes")}
            </Button>
          </div>
        )}

        {!mfaStatus?.enabled ? (
          enrolling && enrollSecret ? (
            <form onSubmit={handleVerifyEnrollment} className="max-w-md space-y-4">
              <SettingsField label={translate("security.setupAuthenticator")} hint={translate("security.setupAuthenticatorHint")}>
                <div className="flex items-stretch gap-2">
                  <code className="flex-1 break-all rounded-md border border-cc-border bg-cc-soft px-3 py-2 text-sm font-semibold" style={{ color: "var(--cc-text)" }}>{enrollSecret}</code>
                  <Button type="button" variant="outline" onClick={() => setQrOpen(true)} aria-label={translate("security.showQrAria")} title={translate("security.showQrTitle")}>
                    <QrCode className="h-4 w-4" />
                  </Button>
                </div>
              </SettingsField>
              <SettingsField label={translate("security.totpCode")} htmlFor="sec-totp-code">
                <Input id="sec-totp-code" value={enrollCode} onChange={(e) => setEnrollCode(e.target.value)}
                  inputMode="numeric" autoComplete="one-time-code" className="max-w-[200px] tracking-widest" placeholder={translate("security.totpPlaceholder")} />
              </SettingsField>
              <div className="flex gap-2">
                <Button type="button" variant="outline" onClick={() => { setEnrolling(false); setEnrollSecret(null); setEnrollOtpAuthUrl(null); setQrOpen(false); setEnrollCode(""); }}>
                  Cancel
                </Button>
                <Button type="submit" disabled={enrollBusy || !enrollCode.trim()}>
                  {enrollBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : translate("security.verifyEnable")}
                </Button>
              </div>
            </form>
          ) : (
            <Button type="button" onClick={() => void handleStartEnrollment()} disabled={enrollBusy}>
              {enrollBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <LockKeyhole className="h-4 w-4" />}
              {translate("security.enableAuthenticator")}
            </Button>
          )
        ) : (
          <form onSubmit={handleDisableMfa} className="max-w-md space-y-3">
            <SettingsField label={translate("profile.currentPassword")} htmlFor="sec-disable-mfa" hint={translate("security.disableTwoFactorHint")}>
              <PasswordInput id="sec-disable-mfa" value={disablePassword} onChange={(e) => setDisablePassword(e.target.value)} />
            </SettingsField>
            <Button type="submit" variant="outline" disabled={disableBusy || !disablePassword} style={{ color: "var(--cc-status-danger)" }}>
              {disableBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : translate("security.disableTwoFactor")}
            </Button>
          </form>
        )}
      </SettingsCard>

      {/* NEW: Supabase-native two-factor authentication. Kept as its own,
          clearly-labeled panel rather than merged into the OLD one above,
          per the migration plan — both can coexist in the codebase while
          only one is ever active per user (enforced server-side). */}
      {/* Shown only to people who set up the newer system, so everyone else
          sees one two-factor option, not two. */}
      {nativeMfaStatus?.enabled && (
      <SettingsCard
        title={translate("security.twoFactor")}
        description={nativeMfaStatus?.enabled ? undefined : "Add an extra layer of protection with an authenticator app, verified directly by Supabase."}
        action={nativeMfaStatus?.enabled ? <SettingsTag tone="good"><Check className="h-3 w-3" /> {translate("security.twoFactorActive")}</SettingsTag> : undefined}
      >
        {!nativeMfaStatus?.enabled ? (
          nativeEnrolling && nativeFactorId ? (
            <form onSubmit={handleVerifyNativeEnrollment} className="max-w-md space-y-4">
              <SettingsField label={translate("security.setupAuthenticator")} hint={translate("security.setupAuthenticatorHint")}>
                <div className="space-y-2">
                  {nativeQrUri && (
                    <div className="inline-flex rounded-lg border border-cc-border bg-white p-4">
                      <QRCode value={nativeQrUri} size={168} bgColor="#FFFFFF" fgColor="#1A1A2E" />
                    </div>
                  )}
                  {nativeSecret && (
                    <code className="block break-all rounded-md border border-cc-border bg-cc-soft px-3 py-2 text-sm font-semibold" style={{ color: "var(--cc-text)" }}>{nativeSecret}</code>
                  )}
                </div>
              </SettingsField>
              <SettingsField label={translate("security.totpCode")} htmlFor="sec-native-totp-code">
                <Input id="sec-native-totp-code" value={nativeCode} onChange={(e) => setNativeCode(e.target.value)}
                  inputMode="numeric" autoComplete="one-time-code" className="max-w-[200px] tracking-widest" placeholder={translate("security.totpPlaceholder")} />
              </SettingsField>
              <div className="flex gap-2">
                <Button type="button" variant="outline" onClick={() => { setNativeEnrolling(false); setNativeFactorId(null); setNativeQrUri(null); setNativeSecret(null); setNativeCode(""); }}>
                  Cancel
                </Button>
                <Button type="submit" disabled={nativeBusy || !nativeCode.trim()}>
                  {nativeBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : translate("security.verifyEnable")}
                </Button>
              </div>
            </form>
          ) : (
            <Button type="button" onClick={() => void handleStartNativeEnrollment()} disabled={nativeBusy}>
              {nativeBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <LockKeyhole className="h-4 w-4" />}
              {translate("security.enableAuthenticator")}
            </Button>
          )
        ) : (
          <form onSubmit={handleDisableNativeMfa} className="max-w-md space-y-3">
            <SettingsField label={translate("profile.currentPassword")} htmlFor="sec-native-disable-mfa" hint={translate("security.disableTwoFactorHint")}>
              <PasswordInput id="sec-native-disable-mfa" value={nativeDisablePassword} onChange={(e) => setNativeDisablePassword(e.target.value)} />
            </SettingsField>
            <Button type="submit" variant="outline" disabled={nativeDisableBusy || !nativeDisablePassword} style={{ color: "var(--cc-status-danger)" }}>
              {nativeDisableBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : translate("security.disableTwoFactor")}
            </Button>
          </form>
        )}
      </SettingsCard>
      )}

      {/* Trusted devices */}
      <SettingsCard title={translate("security.trustedDevices")} description={translate("security.trustedDevicesHint")} flush>
        {trustedDevices.length === 0 ? (
          <p className="px-5 py-4 text-[13px] text-cc-muted">{translate("security.noTrustedDevices")}</p>
        ) : (
          [...trustedDevices].sort((a, b) => Number(b.is_current) - Number(a.is_current)).slice(0, showAllDevices ? undefined : LIST_PREVIEW).map((device) => (
            <SettingsRow
              key={device.id}
              title={<span className="flex flex-wrap items-center gap-2">{device.device_name}{device.is_current && <SettingsTag>{translate("security.thisDevice")}</SettingsTag>}</span>}
              description={translateParams("security.trustedUntil", { os: device.os_name, when: formatWhen(device.trusted_until) })}
              control={
                <div className="flex gap-1">
                  <Button type="button" size="icon" variant="ghost" className="h-9 w-9" aria-label={translate("security.renameDevice")}
                    onClick={() => { setRenamingId(device.id); setRenameKind("device"); setRenameValue(device.device_name); }}>
                    <Pencil className="h-4 w-4" />
                  </Button>
                  <Button type="button" size="icon" variant="ghost" className="h-9 w-9" aria-label="Remove device" style={{ color: "var(--cc-status-danger)" }}
                    onClick={() => void handleRevokeDevice(device.id)}>
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              }
            />
          ))
        )}
        {trustedDevices.length > LIST_PREVIEW && (
          <ShowAllRow expanded={showAllDevices} total={trustedDevices.length} onToggle={() => setShowAllDevices((v) => !v)} />
        )}
      </SettingsCard>

      {/* Active sessions */}
      <SettingsCard title={translate("security.activeSessions")} description={translate("security.sessionsHint")} flush>
        {sessions.length === 0 ? (
          <p className="px-5 py-4 text-[13px] text-cc-muted">{translate("settings.noActiveSessions")}</p>
        ) : (
          [...sessions].sort((a, b) => Number(b.is_current) - Number(a.is_current)).slice(0, showAllSessions ? undefined : LIST_PREVIEW).map((session) => (
            <SettingsRow
              key={session.id}
              title={<span className="flex flex-wrap items-center gap-2">{session.device_name}{session.is_current && <SettingsTag>{translate("security.currentSession")}</SettingsTag>}</span>}
              description={translateParams("security.sessionLocation", { city: session.city || translate("security.unknownCity"), country: session.country || translate("security.unknownCountry"), when: formatWhen(session.last_active_at) })}
              control={
                <Button type="button" size="icon" variant="ghost" className="h-9 w-9" aria-label={translate("settings.renameSession")}
                  onClick={() => { setRenamingId(session.id); setRenameKind("session"); setRenameValue(session.device_name); }}>
                  <Pencil className="h-4 w-4" />
                </Button>
              }
            />
          ))
        )}
        {sessions.length > LIST_PREVIEW && (
          <ShowAllRow expanded={showAllSessions} total={sessions.length} onToggle={() => setShowAllSessions((v) => !v)} />
        )}
        <form onSubmit={handleLogoutOthers} className="px-5 py-4">
          <p className="text-sm font-medium text-cc-text">{translate("security.signOutAllOthers")}</p>
          <label htmlFor="sec-logout-others" className="mt-0.5 block text-[13px] text-cc-muted">{translate("security.confirmPassword")}</label>
          <div className="mt-2 flex max-w-md flex-wrap gap-2">
            <PasswordInput id="sec-logout-others" value={logoutOthersPassword} onChange={(e) => setLogoutOthersPassword(e.target.value)} className="min-w-0 flex-1" />
            <Button type="submit" variant="outline" disabled={logoutOthersBusy || !logoutOthersPassword}>
              {logoutOthersBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : translate("security.signOutOthers")}
            </Button>
          </div>
        </form>
      </SettingsCard>

      {/* Recent sign-ins */}
      <SettingsCard title={translate("security.recentSignIns")} description={translate("security.recentSignInsHint")} flush>
        {loginHistory.length === 0 ? (
          <p className="px-5 py-4 text-[13px] text-cc-muted">{translate("security.noSignInHistory")}</p>
        ) : (
          loginHistory.slice(0, 10).map((entry) => (
            <SettingsRow
              key={entry.id}
              title={entry.device_name}
              description={`${entry.location_label} · ${formatDistanceToNow(new Date(entry.created_at), { addSuffix: true })}`}
              control={entry.is_suspicious ? <SettingsTag tone="danger"><AlertTriangle className="h-3 w-3" /> {translate("security.unusualSignIn")}</SettingsTag> : undefined}
            />
          ))
        )}
      </SettingsCard>
    </Section>
  );
}

// -----------------------------------------------------------------------------
// Bug reporting: any role reaches this (Account is every role's default
// landing tab). Submits to /api/bug-reports, scoped to the reporter's own
// org — visible only in the Master System (Super Admin) portal, never to
// this provider's own coordinators/MD. See backend/app/api/bug_reports.py.
// -----------------------------------------------------------------------------
const BUG_ATTACHMENT_MAX_COUNT = 3;
const BUG_ATTACHMENT_MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const BUG_ATTACHMENT_MAX_VIDEO_BYTES = 20 * 1024 * 1024;
const BUG_ATTACHMENT_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"];
const BUG_ATTACHMENT_VIDEO_TYPES = ["video/mp4", "video/webm", "video/quicktime"];
const BUG_ATTACHMENT_ACCEPT = [...BUG_ATTACHMENT_IMAGE_TYPES, ...BUG_ATTACHMENT_VIDEO_TYPES].join(",");

type PickedAttachment = { file: File; previewUrl: string | null };

type BugSeverity = "low" | "medium" | "urgent";

// Colors distinguish severity the same way the rest of the admin surfaces
// already use amber for "needs attention" and coral for "urgent/destructive"
// (see AdminShell/admin dashboard) — not new colors invented for this card.
const SEVERITY_OPTIONS: { value: BugSeverity; label: string; hint: string; color: string; soft: string }[] = [
  { value: "low", label: "Low", hint: "Something's a little off.", color: "var(--cc-plum)", soft: "var(--cc-plum-soft)" },
  { value: "medium", label: "Medium", hint: "Annoying, but I can work around it.", color: "#9A5B0A", soft: "#FBF2E6" },
  { value: "urgent", label: "Urgent", hint: "I can't use CareCliQ.", color: "var(--cc-coral)", soft: "var(--cc-coral-soft)" },
];

// The "Report a Bug" tab is open to every role, but the photo/video
// attachment picker is MD and coordinators only — workers keep the plain
// text-only report.
function BugReportCard() {
  const { toast } = useToast();
  const { user } = useAuth();
  const canAttach = user?.role === "managing_director" || user?.role === "support_coordinator";
  const [description, setDescription] = useState("");
  const [attachments, setAttachments] = useState<PickedAttachment[]>([]);
  const [severity, setSeverity] = useState<BugSeverity>("low");
  const [submitting, setSubmitting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  function addFiles(fileList: FileList | null) {
    if (!fileList) return;
    const incoming = Array.from(fileList);
    const room = BUG_ATTACHMENT_MAX_COUNT - attachments.length;
    if (room <= 0) {
      toast({ title: `You can attach up to ${BUG_ATTACHMENT_MAX_COUNT} files`, variant: "destructive" });
      return;
    }
    const accepted: PickedAttachment[] = [];
    for (const file of incoming.slice(0, room)) {
      const isImage = BUG_ATTACHMENT_IMAGE_TYPES.includes(file.type);
      const isVideo = BUG_ATTACHMENT_VIDEO_TYPES.includes(file.type);
      if (!isImage && !isVideo) {
        toast({ title: `${file.name}: unsupported file type`, variant: "destructive" });
        continue;
      }
      const maxBytes = isImage ? BUG_ATTACHMENT_MAX_IMAGE_BYTES : BUG_ATTACHMENT_MAX_VIDEO_BYTES;
      if (file.size > maxBytes) {
        toast({ title: `${file.name}: exceeds ${Math.round(maxBytes / (1024 * 1024))} MB limit`, variant: "destructive" });
        continue;
      }
      accepted.push({ file, previewUrl: isImage ? URL.createObjectURL(file) : null });
    }
    if (accepted.length) setAttachments((prev) => [...prev, ...accepted]);
  }

  function removeAttachment(index: number) {
    setAttachments((prev) => {
      const next = [...prev];
      const [removed] = next.splice(index, 1);
      if (removed?.previewUrl) URL.revokeObjectURL(removed.previewUrl);
      return next;
    });
  }

  async function handleSubmit() {
    if (!description.trim()) return;
    setSubmitting(true);
    try {
      const uploaded = await Promise.all(
        attachments.map(async ({ file }) => ({ mime_type: file.type, data: await readFileAsBase64(file) })),
      );
      await submitBugReport(description.trim(), window.location.pathname, uploaded, severity);
      setDescription("");
      attachments.forEach((a) => a.previewUrl && URL.revokeObjectURL(a.previewUrl));
      setAttachments([]);
      setSeverity("low");
      toast({ title: "Bug report sent", description: "Thanks — the CareCliQ team can now see this." });
    } catch (e) {
      toast({
        title: "Couldn't send that",
        description: e instanceof Error ? e.message : "Please try again.",
        variant: "destructive",
      });
    } finally {
      setSubmitting(false);
    }
  }

  const selectedSeverity = SEVERITY_OPTIONS.find((o) => o.value === severity);
  return (
    <SettingsCard
      title="Report a bug"
      description="The page you're on is attached automatically. This goes straight to CareCliQ, not to anyone at your organisation. Please leave out participants' names and other personal details."
      footer={
        <>
          {canAttach && (
            <>
              <input
                ref={fileInputRef}
                type="file"
                accept={BUG_ATTACHMENT_ACCEPT}
                multiple
                className="hidden"
                onChange={(e) => {
                  addFiles(e.target.files);
                  e.target.value = "";
                }}
              />
              <Button
                variant="outline"
                className="mr-auto"
                onClick={() => fileInputRef.current?.click()}
                disabled={attachments.length >= BUG_ATTACHMENT_MAX_COUNT}
              >
                <Paperclip className="h-4 w-4" />
                Add photo or video
              </Button>
            </>
          )}
          <Button onClick={handleSubmit} disabled={!description.trim() || submitting}>
            {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Bug className="h-4 w-4" />}
            {canAttach ? `Send ${selectedSeverity?.label.toLowerCase()} priority report` : "Send report"}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {canAttach && (
          <fieldset className="space-y-1.5">
            <legend className="text-[13px] font-medium text-cc-text">How bad is it?</legend>
            <div role="radiogroup" aria-label="How bad is it?" className="grid gap-2 sm:grid-cols-3">
              {SEVERITY_OPTIONS.map((opt) => {
                const selected = severity === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    onClick={() => setSeverity(opt.value)}
                    className="flex items-start gap-2.5 rounded-lg border px-3 py-2.5 text-left transition-colors hover:bg-cc-soft focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cc-plum"
                    style={{
                      borderColor: selected ? "var(--cc-brand-purple)" : "var(--cc-border)",
                      boxShadow: selected ? "0 0 0 1px var(--cc-brand-purple)" : undefined,
                    }}
                  >
                    <span className="mt-1 h-2 w-2 shrink-0 rounded-full" style={{ background: opt.color }} aria-hidden />
                    <span className="min-w-0">
                      <span className="block text-sm font-medium text-cc-text">{opt.label}</span>
                      <span className="block text-xs leading-5 text-cc-muted">{opt.hint}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          </fieldset>
        )}

        <SettingsField label="What happened?" htmlFor="bug-description">
          <Textarea
            id="bug-description"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="What happened, and what did you expect instead?"
            rows={5}
            className="resize-y text-sm"
            maxLength={5000}
          />
        </SettingsField>

        {canAttach && attachments.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {attachments.map((a, i) => (
              <div
                key={i}
                className="relative flex h-16 w-16 items-center justify-center overflow-hidden rounded-md border border-cc-border bg-cc-soft"
              >
                {a.previewUrl ? (
                  <img src={a.previewUrl} alt={a.file.name} className="h-full w-full object-cover" />
                ) : (
                  <Video className="h-5 w-5" style={{ color: "var(--cc-muted)" }} />
                )}
                <button
                  type="button"
                  aria-label={`Remove ${a.file.name}`}
                  onClick={() => removeAttachment(i)}
                  className="absolute right-1 top-1 flex h-5 w-5 items-center justify-center rounded-full bg-black/60 text-white hover:bg-black/80"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </SettingsCard>
  );
}

// -----------------------------------------------------------------------------
// Improvements & Feedback: managing director only (see settings.nav.improvementFeedback's
// mdOnly flag) — feature requests, improvement ideas, general product
// feedback about CareCliQ itself. Submits to /api/improvement-feedback,
// visible only in the Master System (Super Admin) portal. See
// backend/app/api/improvement_feedback.py.
// -----------------------------------------------------------------------------
function ImprovementFeedbackCard() {
  const { toast } = useToast();
  const [description, setDescription] = useState("");
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit() {
    if (!description.trim()) return;
    setSubmitting(true);
    try {
      await submitImprovementFeedback(description.trim());
      setDescription("");
      toast({ title: "Feedback sent", description: "Thanks — the CareCliQ team can now see this." });
    } catch (e) {
      toast({
        title: "Couldn't send that",
        description: e instanceof Error ? e.message : "Please try again.",
        variant: "destructive",
      });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <SettingsCard
      title="Send feedback"
      description="A feature you wish existed, or anything that would make CareCliQ work better for your business. This goes straight to CareCliQ. Please leave out participants' names and other personal details."
      footer={
        <Button onClick={handleSubmit} disabled={!description.trim() || submitting}>
          {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Lightbulb className="h-4 w-4" />}
          Send feedback
        </Button>
      }
    >
      <SettingsField label="Your idea" htmlFor="improvement-feedback">
        <Textarea
          id="improvement-feedback"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="What would make CareCliQ better for your team?"
          rows={5}
          className="resize-y text-sm"
          maxLength={5000}
        />
      </SettingsField>
    </SettingsCard>
  );
}

// -----------------------------------------------------------------------------
// Organisation branding (managing director only): logo, display name, and
// accent color used on onboarding-facing emails and the first-login welcome
// screen. Deliberately scoped to those touchpoints, not a general re-skin.
// -----------------------------------------------------------------------------
function OrganizationBrandingSection() {
  const { toast } = useToast();
  const { translate } = useAccessibility();
  const { user } = useAuth();
  const { grantFor } = useMyAccessGrants();
  const brandingGrant = user?.role !== "managing_director" ? grantFor("org_branding") : undefined;
  const [branding, setBranding] = useState<OrganizationBranding | null>(null);
  const [displayName, setDisplayName] = useState("");
  const [accentColor, setAccentColor] = useState("");
  const [identityPristine, setIdentityPristine] = useState({ displayName: "", accentColor: "" });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const logoInputRef = useRef<HTMLInputElement>(null);

  // Pre-existing orgs (created before the employee ID scheme) have no
  // org_abbrev yet — this is a compulsory one-time retrofit, MD-only.
  const [orgAbbrev, setOrgAbbrev] = useState<string | null>(null);
  const [abbrevInput, setAbbrevInput] = useState("");
  const [abbrevCheck, setAbbrevCheck] = useState<"idle" | "checking" | "available" | "taken">("idle");
  const [savingAbbrev, setSavingAbbrev] = useState(false);

  useEffect(() => {
    getOrganizationBranding()
      .then((data) => {
        setBranding(data);
        const name = data.display_name || "";
        const accent = data.brand_accent_color || "";
        setDisplayName(name);
        setAccentColor(accent);
        setIdentityPristine({ displayName: name, accentColor: accent });
      })
      .catch(() => {})
      .finally(() => setLoading(false));
    getOrganizationAbbrevStatus()
      .then((data) => setOrgAbbrev(data.org_abbrev))
      .catch(() => {});
  }, []);

  useEffect(() => {
    const candidate = abbrevInput.trim().toUpperCase();
    if (!/^[A-Z]{4}$/.test(candidate)) {
      setAbbrevCheck("idle");
      return;
    }
    setAbbrevCheck("checking");
    const timer = setTimeout(() => {
      checkOrganizationAbbrevAvailable(candidate)
        .then((data) => setAbbrevCheck(data.available ? "available" : "taken"))
        .catch(() => setAbbrevCheck("idle"));
    }, 400);
    return () => clearTimeout(timer);
  }, [abbrevInput]);

  async function handleSaveAbbrev() {
    const candidate = abbrevInput.trim().toUpperCase();
    setSavingAbbrev(true);
    try {
      const result = await setOrganizationAbbrev(candidate);
      setOrgAbbrev(result.org_abbrev);
      toast({
        title: "Organisation abbreviation set",
        description: result.backfilled_count
          ? `${result.backfilled_count} existing staff member${result.backfilled_count === 1 ? "" : "s"} were assigned an employee ID.`
          : undefined,
      });
    } catch (e) {
      toast({ variant: "destructive", title: translate("settings.toast.saveFailed"), description: e instanceof Error ? e.message : undefined });
    } finally {
      setSavingAbbrev(false);
    }
  }

  const identityDirty = displayName !== identityPristine.displayName || accentColor !== identityPristine.accentColor;
  function handleCancelIdentity() {
    setDisplayName(identityPristine.displayName);
    setAccentColor(identityPristine.accentColor);
  }

  async function handleSave() {
    setSaving(true);
    try {
      const updated = await updateOrganizationBranding({
        display_name: displayName.trim(),
        brand_accent_color: accentColor.trim(),
      });
      setBranding(updated);
      setIdentityPristine({ displayName, accentColor });
      toast({ title: translate("settings.branding.saved") });
    } catch (e) {
      toast({ variant: "destructive", title: translate("settings.toast.saveFailed"), description: e instanceof Error ? e.message : undefined });
    } finally {
      setSaving(false);
    }
  }

  async function handleLogoChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    try {
      const updated = await uploadOrganizationLogo(file);
      setBranding(updated);
      toast({ title: translate("settings.branding.logoUploaded") });
    } catch (err) {
      toast({ variant: "destructive", title: translate("settings.toast.saveFailed"), description: err instanceof Error ? err.message : undefined });
    } finally {
      setUploading(false);
      if (logoInputRef.current) logoInputRef.current.value = "";
    }
  }

  async function handleRemoveLogo() {
    setUploading(true);
    try {
      const updated = await removeOrganizationLogo();
      setBranding(updated);
    } catch (err) {
      toast({ variant: "destructive", title: translate("settings.toast.saveFailed"), description: err instanceof Error ? err.message : undefined });
    } finally {
      setUploading(false);
    }
  }

  if (loading) {
    return (
      <div className="flex items-center gap-2 py-10 text-sm" style={{ color: "var(--cc-muted)" }}>
        <Loader2 size={14} className="animate-spin" /> {translate("settings.loadingPreferences")}
      </div>
    );
  }

  return (
    <Section
      title={translate("settings.branding.title")}
      description={translate("settings.branding.subtitle")}
      icon={ImageIcon}
    >
      {brandingGrant && <TemporaryAccessBanner grant={brandingGrant} label="Organisation branding" />}
      <SettingsCard title={translate("settings.branding.logoLabel")} description={translate("settings.branding.logoHint")}>
        <div className="flex flex-wrap items-center gap-4">
          <div className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-cc-border bg-cc-soft">
            {branding?.logo_url ? (
              <img src={branding.logo_url} alt="" className="h-full w-full object-contain" />
            ) : (
              <ImageIcon className="h-6 w-6" style={{ color: "var(--cc-muted)" }} />
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => logoInputRef.current?.click()} disabled={uploading}>
              {uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
              {translate("settings.branding.uploadLogo")}
            </Button>
            {branding?.logo_url && (
              <Button variant="ghost" onClick={handleRemoveLogo} disabled={uploading} style={{ color: "var(--cc-status-danger)" }}>
                <Trash2 className="h-4 w-4" /> {translate("settings.branding.removeLogo")}
              </Button>
            )}
          </div>
          <input ref={logoInputRef} type="file" accept="image/png,image/jpeg,image/svg+xml,image/webp" className="hidden" onChange={handleLogoChange} />
        </div>
      </SettingsCard>

      <SettingsCard title={translate("settings.branding.identityLabel")}>
        <div className="grid max-w-3xl gap-4 sm:grid-cols-2">
          <SettingsField label={translate("settings.branding.displayName")} htmlFor="brand-display-name" hint={translate("settings.branding.displayNameHint")}>
            <Input
              id="brand-display-name"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder={translate("settings.branding.displayNamePlaceholder")}
            />
          </SettingsField>
          <SettingsField label={translate("settings.branding.accentColor")} htmlFor="brand-accent-color" hint={translate("settings.branding.accentColorHint")}>
            <div className="flex items-center gap-2">
              <input
                type="color"
                value={/^#[0-9a-fA-F]{6}$/.test(accentColor) ? accentColor : "#E8457A"}
                onChange={(e) => setAccentColor(e.target.value)}
                className="h-9 w-11 shrink-0 cursor-pointer rounded-md border border-cc-border bg-cc-surface p-1"
                aria-label={translate("settings.branding.accentColor")}
              />
              <Input
                id="brand-accent-color"
                value={accentColor}
                onChange={(e) => setAccentColor(e.target.value)}
                placeholder="#E8457A"
                className="max-w-[140px]"
              />
            </div>
          </SettingsField>
        </div>
      </SettingsCard>

      {orgAbbrev === null && (user?.role === "managing_director" || brandingGrant) && (
        <SettingsCard
          title="Organisation abbreviation"
          description="4 letters, unique to your organisation, used in every staff member's employee ID (e.g. SW003HARV). This can only be set once."
        >
          <SettingsField
            label="Abbreviation"
            htmlFor="org-abbrev"
            error={abbrevCheck === "taken" ? "That abbreviation is already taken. Try another." : undefined}
            hint={abbrevCheck === "available" ? "Available" : abbrevCheck === "checking" ? "Checking..." : undefined}
          >
            <div className="flex items-center gap-2">
              <Input
                id="org-abbrev"
                value={abbrevInput}
                onChange={(e) => setAbbrevInput(e.target.value.toUpperCase().slice(0, 4))}
                placeholder="HARV"
                className="max-w-[140px] uppercase tracking-wider"
              />
              <Button onClick={handleSaveAbbrev} disabled={abbrevCheck !== "available" || savingAbbrev}>
                {savingAbbrev && <Loader2 className="h-4 w-4 animate-spin" />}
                Save
              </Button>
            </div>
          </SettingsField>
        </SettingsCard>
      )}

      <NavLayoutCard />

      <StickyActionBar visible={identityDirty} saving={saving} onSave={handleSave} onCancel={handleCancelIdentity} />
    </Section>
  );
}

// LayoutPreview, NavLayoutCard, NavColorPicker and their nav-color presets
// live in components/settings/NavLayoutSettings.tsx — shared with the
// Master System admin portal's Account → Settings → Layout screen.

// -----------------------------------------------------------------------------
// Billing & Subscription: real CareCliQ platform subscription status
// (backend/app/api/platform_billing.py, Stripe-backed) — the full plan
// picker and Stripe billing portal live at /platform-billing already; this
// section shows the current status and links straight there rather than
// duplicating that page's logic inline.
// -----------------------------------------------------------------------------

export default function Settings() {
  const { toast } = useToast();
  const { translate, translateParams } = useAccessibility();
  const { user, token: authToken } = useAuth();
  const { requireReAuth, modal } = useReAuth();
  const isCoordinator = user?.role === "support_coordinator";
  const isMD = user?.role === "managing_director";
  const { hasCapability: hasDelegatedCapability, grantFor: delegatedGrantFor, grants: myGrants } = useMyAccessGrants();
  // A coordinator holding any grant sees Delegated Access as a read-only list
  // of what they can do and until when; only a director can give access.
  const seesOwnGrants = isCoordinator && myGrants.length > 0;
  const visibleNavItems = NAV_ITEMS.filter((item) =>
    (!item.coordinatorOrMdOnly || isCoordinator || isMD) &&
    (!item.mdOnly || isMD ||
      (item.id === "delegatedAccess" && seesOwnGrants) ||
      (item.requiredCapability ? hasDelegatedCapability(item.requiredCapability) : false)),
  );

  const allowedSectionsKey = visibleNavItems.map(item => item.id).join(",");
  const search = useSearch();
  const [, navigate] = useLocation();
  const contentRef = useRef<HTMLElement>(null);
  const [activeSection, setActiveSection] = useState<SectionId>(() =>
    resolveSettingsSection(search, visibleNavItems.map(item => item.id), "account"));
  useEffect(() => {
    setActiveSection(resolveSettingsSection(search, visibleNavItems.map(item => item.id), "account"));
  }, [search, user?.role, allowedSectionsKey]);
  // Team members and invitations live on the Team page now; old links and
  // bookmarks to Settings > Team go there.
  useEffect(() => {
    if (new URLSearchParams(search).get("section") === "team") navigate("/team", { replace: true });
  }, [search, navigate]);
  function selectSection(section: SectionId) {
    if (!visibleNavItems.some(item => item.id === section)) return;
    setActiveSection(section);
    navigate("/settings?section=" + encodeURIComponent(section), { replace: true });
    requestAnimationFrame(() => {
      contentRef.current?.scrollIntoView({ block: "start", behavior: "auto" });
      contentRef.current?.focus({ preventScroll: true });
    });
  }
  const [savedSignature, setSavedSignature] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<"draw" | "upload">("draw");

  // -- Draw pad state ---------------------------------------------------------
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const isDrawingRef = useRef(false);
  const lastPosRef = useRef<{ x: number; y: number } | null>(null);
  const [hasDrawing, setHasDrawing] = useState(false);

  // -- Upload state -----------------------------------------------------------
  const [uploadPreview, setUploadPreview] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // -- Practitioner Details state ---------------------------------------------
  const [practName, setPractName] = useState("");
  const [practCredentials, setPractCredentials] = useState("");
  const [isSavingPract, setIsSavingPract] = useState(false);
  const [practPristine, setPractPristine] = useState({ name: "", credentials: "" });

  // -- Employee ID (read-only, auto-generated — see employee_id_service.py) ---
  const [employeeId, setEmployeeId] = useState<string | null>(null);
  useEffect(() => {
    getMe()
      .then((profile) => setEmployeeId(profile.employee_id ?? null))
      .catch(() => {});
  }, []);

  // -- Provider Information state ---------------------------------------------
  const [businessName, setBusinessName] = useState("");
  const [abn, setAbn] = useState("");
  const [isSavingProvider, setIsSavingProvider] = useState(false);
  const [providerPristine, setProviderPristine] = useState({ businessName: "", abn: "" });

  // -- Session Defaults state -------------------------------------------------
  const [defaultDuration, setDefaultDuration] = useState<string>("60");
  const [autoStartTimer, setAutoStartTimer] = useState(false);
  const [enableVoice, setEnableVoice] = useState(false);
  const [isSavingDefaults, setIsSavingDefaults] = useState(false);
  const [defaultsPristine, setDefaultsPristine] = useState({ defaultDuration: "60", autoStartTimer: false, enableVoice: false });

  // -- Compliance Requirements state ------------------------------------------
  const [requireActivity, setRequireActivity] = useState(false);
  const [requireNotes, setRequireNotes] = useState(false);
  const [requireDuration, setRequireDuration] = useState(false);
  const [physicalExamSessionTypes, setPhysicalExamSessionTypes] = useState<string[]>([]);
  const [newSessionType, setNewSessionType] = useState("");
  const [isSavingCompliance, setIsSavingCompliance] = useState(false);
  const [compliancePristine, setCompliancePristine] = useState({ requireActivity: false, requireNotes: false, requireDuration: false, physicalExamSessionTypes: [] as string[] });

  const DEFAULT_PHYSICAL_TYPES = [
    "physiotherapy", "physio", "occupational therapy", "OT",
    "physical therapy", "therapy", "exercise physiology",
    "hydrotherapy", "rehabilitation", "rehab", "massage",
    "manual therapy", "sports therapy",
  ];

  const { multiBranch: branchesMulti, headOffice, states: branchStates, isLoading: branchesLoading } = useBranches();
  const invalidateBranches = useInvalidateBranches();

  // Single-office timezone picker — sets Head Office's state (and hence its
  // timezone) directly, so a small provider with one office never has to
  // learn "branches" as a concept. Multi-office providers still use the full
  // Branches screen. Kept separate from the businessName/ABN save flow below
  // since it hits a different endpoint (branches, not settings/provider).
  const [locationState, setLocationState] = useState("");
  const [savingLocation, setSavingLocation] = useState(false);
  useEffect(() => {
    if (headOffice) setLocationState(headOffice.state);
  }, [headOffice?.id, headOffice?.state]);
  const locationDirty = !!headOffice && locationState !== headOffice.state;
  const handleSaveLocation = async () => {
    if (!headOffice || !locationState) return;
    setSavingLocation(true);
    try {
      const res = await apiFetch(`/api/branches/${headOffice.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ state: locationState }),
      });
      if (!res.ok) throw new Error();
      invalidateBranches();
      toast({ title: "Business location updated" });
    } catch {
      toast({ title: "Could not update business location", variant: "destructive" });
    } finally {
      setSavingLocation(false);
    }
  };

  // -- API --------------------------------------------------------------------
  const { data: serverSettings, isLoading: isLoadingSettings } =
    useGetPractitionerSettings();

  const { mutateAsync: saveToServer, isPending: isSaving } =
    useSavePractitionerSettings();

  // -- Populate all fields from server settings -------------------------------
  useEffect(() => {
    if (isLoadingSettings || !serverSettings) return;

    if (serverSettings.signature) {
      setSavedSignature(serverSettings.signature);
      saveSignature(serverSettings.signature);
    } else {
      const local = getStoredSignature();
      if (local) setSavedSignature(local);
    }

    // Fall back to the real account name so the field is never blank on first
    // load: the system already knows this from signup/invite, no need to
    // make the user retype it just because practitioner_settings has nothing yet.
    const loadedName = serverSettings.name || user?.full_name || "";
    const loadedCredentials = serverSettings.credentials ?? "";
    setPractName(loadedName);
    setPractCredentials(loadedCredentials);
    setPractPristine({ name: loadedName, credentials: loadedCredentials });

    const provider = serverSettings.provider as {businessName?: string; abn?: string} | null;
    const loadedBusinessName = provider?.businessName ?? "";
    const loadedAbn = provider?.abn ?? "";
    if (provider?.businessName) setBusinessName(provider.businessName);
    if (provider?.abn) setAbn(provider.abn);
    setProviderPristine({ businessName: loadedBusinessName, abn: loadedAbn });

    const sd = serverSettings.sessionDefaults as {
      defaultDuration?: number | null;
      autoStartTimer?: boolean | null;
      enableVoice?: boolean | null;
    } | null;
    const loadedDuration = sd?.defaultDuration != null ? String(sd.defaultDuration) : "60";
    const loadedAutoStart = sd?.autoStartTimer ?? false;
    const loadedVoice = sd?.enableVoice ?? false;
    if (sd?.defaultDuration != null) setDefaultDuration(loadedDuration);
    if (sd?.autoStartTimer != null) setAutoStartTimer(loadedAutoStart);
    if (sd?.enableVoice != null) setEnableVoice(loadedVoice);
    setDefaultsPristine({ defaultDuration: loadedDuration, autoStartTimer: loadedAutoStart, enableVoice: loadedVoice });

    const comp = serverSettings.compliance as {
      requireActivity?: boolean | null;
      requireNotes?: boolean | null;
      requireDuration?: boolean | null;
      physicalExamSessionTypes?: string[] | null;
    } | null;
    const loadedActivity = comp?.requireActivity ?? false;
    const loadedNotes = comp?.requireNotes ?? false;
    const loadedReqDuration = comp?.requireDuration ?? false;
    const loadedTypes = comp?.physicalExamSessionTypes ?? [];
    if (comp?.requireActivity != null) setRequireActivity(loadedActivity);
    if (comp?.requireNotes != null) setRequireNotes(loadedNotes);
    if (comp?.requireDuration != null) setRequireDuration(loadedReqDuration);
    if (comp?.physicalExamSessionTypes != null) {
      setPhysicalExamSessionTypes(loadedTypes);
    }
    setCompliancePristine({ requireActivity: loadedActivity, requireNotes: loadedNotes, requireDuration: loadedReqDuration, physicalExamSessionTypes: loadedTypes });
  }, [serverSettings, isLoadingSettings]);

  // -- Canvas helpers ---------------------------------------------------------
  const getCanvasPos = (
    e: React.MouseEvent<HTMLCanvasElement> | React.TouchEvent<HTMLCanvasElement>
  ): { x: number; y: number } => {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    if ("touches" in e) {
      const touch = e.touches[0];
      return { x: (touch.clientX - rect.left) * scaleX, y: (touch.clientY - rect.top) * scaleY };
    }
    return { x: (e.clientX - rect.left) * scaleX, y: (e.clientY - rect.top) * scaleY };
  };

  const startDrawing = useCallback(
    (e: React.MouseEvent<HTMLCanvasElement> | React.TouchEvent<HTMLCanvasElement>) => {
      e.preventDefault();
      isDrawingRef.current = true;
      lastPosRef.current = getCanvasPos(e);
    },
    []
  );

  const draw = useCallback(
    (e: React.MouseEvent<HTMLCanvasElement> | React.TouchEvent<HTMLCanvasElement>) => {
      e.preventDefault();
      if (!isDrawingRef.current || !lastPosRef.current) return;
      const canvas = canvasRef.current!;
      const ctx = canvas.getContext("2d")!;
      const pos = getCanvasPos(e);
      ctx.beginPath();
      ctx.moveTo(lastPosRef.current.x, lastPosRef.current.y);
      ctx.lineTo(pos.x, pos.y);
      ctx.strokeStyle = "#1e293b";
      ctx.lineWidth = 2.5;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.stroke();
      lastPosRef.current = pos;
      setHasDrawing(true);
    },
    []
  );

  const stopDrawing = useCallback(() => {
    isDrawingRef.current = false;
    lastPosRef.current = null;
  }, []);

  const clearCanvas = useCallback(() => {
    const canvas = canvasRef.current!;
    const ctx = canvas.getContext("2d")!;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    setHasDrawing(false);
  }, []);

  // -- Save helpers -----------------------------------------------------------
  const persistSignature = useCallback(
    async (dataUrl: string) => {
      saveSignature(dataUrl);
      setSavedSignature(dataUrl);
      try {
        await saveToServer({
          data: {
            signature: dataUrl,
            name: serverSettings?.name ?? null,
            credentials: serverSettings?.credentials ?? null,
          },
        });
      } catch {
        toast({
          title: translate("settings.toast.savedLocally"),
          description: translate("settings.toast.savedLocallyDesc"),
          variant: "destructive",
        });
        return;
      }
      toast({
        title: translate("settings.toast.signatureSaved"),
        description: translate("settings.toast.signatureSavedDesc"),
      });
    },
    [saveToServer, serverSettings, toast]
  );

  const saveDrawn = useCallback(async () => {
    const canvas = canvasRef.current!;
    const dataUrl = canvas.toDataURL("image/png");
    await persistSignature(dataUrl);
  }, [persistSignature]);

  const saveUploaded = useCallback(async () => {
    if (!uploadPreview) return;
    await persistSignature(uploadPreview);
  }, [uploadPreview, persistSignature]);

  const handleClear = useCallback(async () => {
    clearSignature();
    setSavedSignature(null);
    clearCanvas();
    setUploadPreview(null);
    try {
      await saveToServer({
        data: {
          signature: null,
          name: serverSettings?.name ?? null,
          credentials: serverSettings?.credentials ?? null,
        },
      });
    } catch {
      // server sync failed: signature already cleared locally
    }
    toast({ title: translate("settings.toast.signatureRemoved"), description: translate("settings.toast.signatureRemovedDesc") });
  }, [clearCanvas, saveToServer, serverSettings, toast]);

  // -- File upload ------------------------------------------------------------
  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.type !== "image/png" && file.type !== "image/jpeg") {
      toast({ title: translate("settings.toast.invalidFileType"), description: translate("settings.toast.invalidFileTypeDesc"), variant: "destructive" });
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      toast({ title: translate("settings.toast.fileTooLarge"), description: translate("settings.toast.fileTooLargeDesc"), variant: "destructive" });
      return;
    }
    const reader = new FileReader();
    reader.onloadend = () => { setUploadPreview(reader.result as string); };
    reader.readAsDataURL(file);
  };

  // -- Section save handlers --------------------------------------------------
  const handleSavePractitioner = async () => {
    setIsSavingPract(true);
    try {
      await saveToServer({ data: { name: practName.trim() || null, credentials: practCredentials.trim() || null } });
      setPractPristine({ name: practName, credentials: practCredentials });
      toast({ title: translate("settings.toast.practitionerSaved") });
    } catch {
      toast({ title: translate("settings.toast.saveFailed"), description: translate("settings.toast.practitionerSaveFailed"), variant: "destructive" });
    } finally {
      setIsSavingPract(false);
    }
  };

  const practDirty = practName !== practPristine.name || practCredentials !== practPristine.credentials;
  const handleCancelPractitioner = () => {
    setPractName(practPristine.name);
    setPractCredentials(practPristine.credentials);
  };

  // -- Password state (MD/coordinator self-service; support workers request via admin) --
  const canChangeOwnPassword = user?.role !== "support_worker";
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [isChangingPassword, setIsChangingPassword] = useState(false);
  const [isRequestingReset, setIsRequestingReset] = useState(false);
  const [resetRequested, setResetRequested] = useState(false);

  const handleChangePassword = async (event: React.FormEvent) => {
    event.preventDefault();
    if (newPassword !== confirmPassword) {
      toast({ title: translate("profile.passwordsNoMatch"), variant: "destructive" });
      return;
    }
    setIsChangingPassword(true);
    try {
      const result = await changePassword({ current_password: currentPassword, new_password: newPassword, confirm_password: confirmPassword });
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      toast({ title: translate("profile.passwordUpdated"), description: result.message });
    } catch (error) {
      toast({ title: translate("profile.passwordChangeFailed"), description: error instanceof Error ? error.message : translate("toast.tryAgain"), variant: "destructive" });
    } finally {
      setIsChangingPassword(false);
    }
  };

  const handleRequestPasswordReset = async () => {
    setIsRequestingReset(true);
    try {
      const result = await requestPasswordReset();
      setResetRequested(true);
      toast({ title: translate("profile.passwordResetRequested"), description: result.message });
    } catch (error) {
      toast({ title: translate("profile.passwordResetRequestFailed"), description: error instanceof Error ? error.message : translate("toast.tryAgain"), variant: "destructive" });
    } finally {
      setIsRequestingReset(false);
    }
  };

  const abnDigits = abn.replace(/\s/g, "");
  const abnHas11Digits = /^\d{11}$/.test(abnDigits);
  const abnValid = isValidABNFormat(abn);
  const abnError = abnDigits.length > 0 && abnDigits.length >= 11 && !abnHas11Digits;
  const abnShowValid = abnHas11Digits;

  const handleSaveProvider = async () => {
    if (!abnValid) {
      toast({ title: translate("settings.toast.invalidAbn"), description: translate("settings.toast.invalidAbnDesc"), variant: "destructive" });
      return;
    }
    setIsSavingProvider(true);
    try {
      await saveToServer({ data: { provider: { businessName: businessName.trim() || null, abn: abn.replace(/\s/g, "") || null } } });
      setProviderPristine({ businessName, abn });
      toast({ title: translate("settings.toast.providerSaved") });
    } catch {
      toast({ title: translate("settings.toast.saveFailed"), description: translate("settings.toast.providerSaveFailed"), variant: "destructive" });
    } finally {
      setIsSavingProvider(false);
    }
  };

  const providerDirty = businessName !== providerPristine.businessName || abn !== providerPristine.abn;
  const handleCancelProvider = () => {
    setBusinessName(providerPristine.businessName);
    setAbn(providerPristine.abn);
  };

  const handleSaveDefaults = async () => {
    setIsSavingDefaults(true);
    try {
      await saveToServer({ data: { sessionDefaults: { defaultDuration: defaultDuration ? Number(defaultDuration) : null, autoStartTimer, enableVoice } } });
      setDefaultsPristine({ defaultDuration, autoStartTimer, enableVoice });
      toast({ title: translate("settings.toast.defaultsSaved") });
    } catch {
      toast({ title: translate("settings.toast.saveFailed"), description: translate("settings.toast.defaultsSaveFailed"), variant: "destructive" });
    } finally {
      setIsSavingDefaults(false);
    }
  };

  const defaultsDirty = defaultDuration !== defaultsPristine.defaultDuration
    || autoStartTimer !== defaultsPristine.autoStartTimer
    || enableVoice !== defaultsPristine.enableVoice;
  const handleCancelDefaults = () => {
    setDefaultDuration(defaultsPristine.defaultDuration);
    setAutoStartTimer(defaultsPristine.autoStartTimer);
    setEnableVoice(defaultsPristine.enableVoice);
  };

  const handleSaveCompliance = async () => {
    setIsSavingCompliance(true);
    try {
      await saveToServer({
        data: {
          compliance: {
            requireActivity,
            requireNotes,
            requireDuration,
            // Send null when list is empty so the backend falls back to built-in
            // defaults rather than treating an empty array as "no types required".
            physicalExamSessionTypes: physicalExamSessionTypes.length > 0 ? physicalExamSessionTypes : null,
          },
        },
      });
      setCompliancePristine({ requireActivity, requireNotes, requireDuration, physicalExamSessionTypes });
      toast({ title: translate("settings.toast.complianceSaved") });
    } catch {
      toast({ title: translate("settings.toast.saveFailed"), description: translate("settings.toast.complianceSaveFailed"), variant: "destructive" });
    } finally {
      setIsSavingCompliance(false);
    }
  };

  const complianceDirty = requireActivity !== compliancePristine.requireActivity
    || requireNotes !== compliancePristine.requireNotes
    || requireDuration !== compliancePristine.requireDuration
    || JSON.stringify(physicalExamSessionTypes) !== JSON.stringify(compliancePristine.physicalExamSessionTypes);
  const handleCancelCompliance = () => {
    setRequireActivity(compliancePristine.requireActivity);
    setRequireNotes(compliancePristine.requireNotes);
    setRequireDuration(compliancePristine.requireDuration);
    setPhysicalExamSessionTypes(compliancePristine.physicalExamSessionTypes);
  };

  const handleAddSessionType = () => {
    const trimmed = newSessionType.trim();
    if (!trimmed) return;
    const lower = trimmed.toLowerCase();
    if (physicalExamSessionTypes.some((t) => t.toLowerCase() === lower)) {
      toast({ title: translate("settings.toast.alreadyInList"), description: translateParams("settings.toast.alreadyInListDesc", { name: trimmed }) });
      return;
    }
    setPhysicalExamSessionTypes((prev) => [...prev, trimmed]);
    setNewSessionType("");
  };

  const handleRemoveSessionType = (index: number) => {
    setPhysicalExamSessionTypes((prev) => prev.filter((_, i) => i !== index));
  };

  const handleResetToDefaults = () => {
    setPhysicalExamSessionTypes(DEFAULT_PHYSICAL_TYPES);
  };

  // -- Render -----------------------------------------------------------------
  return (
    <div className="mx-auto flex min-h-full w-full max-w-[1760px] min-w-0 flex-col gap-4 pb-8">
      {modal}

      {/* -- Page header ------------------------------------------------------- */}
      <PageHeader
        eyebrow="Settings"
        title={translate("settings.title")}
        description={isMD ? "Manage your account, organisation and subscription in one place." : isCoordinator ? "Manage your account, team preferences and organisation details." : "Manage your profile, sign-in security and work preferences."}
      />

      <div className="flex min-w-0 flex-col items-stretch gap-5 lg:flex-row lg:gap-10">
        <SettingsNavigation<SectionId> items={visibleNavItems.map(item=>({...item,label:translate(item.labelKey),description:SETTINGS_DESCRIPTIONS[item.id]}))} active={activeSection} onChange={selectSection} />

      {/* -- Content panel ----------------------------------------------------- */}
      <main ref={contentRef} tabIndex={-1} aria-label={translate(visibleNavItems.find(item => item.id === activeSection)?.labelKey || "settings.nav.account")} className="w-full min-w-0 flex-1 scroll-mt-28 space-y-4 outline-none">

        {/* -- Account section ----------------------------------------------- */}
        {activeSection === "account" && (
          <Section
            title={translate("settings.account.title")}
            description={translate("settings.account.subtitle")}
            icon={User}
          >
            {/* Personal details */}
            <SettingsCard title={translate("settings.practitioner.label")} description={translate("settings.practitioner.hint")}>
              {isLoadingSettings ? (
                <SettingsLoading label={translate("settings.loading")} />
              ) : (
                <div className="space-y-5">
                  <ProfilePhotoUpload cropCircle />
                  <div className="grid max-w-3xl gap-4 sm:grid-cols-2">
                    <SettingsField label={translate("settings.practitioner.fullName")} htmlFor="pract-name">
                      <Input
                        id="pract-name"
                        value={practName}
                        onChange={(e) => setPractName(e.target.value)}
                        placeholder="e.g. Jane Smith"
                      />
                    </SettingsField>
                    {!isMD && (
                      <SettingsField label={translate("settings.practitioner.credentials")} htmlFor="pract-credentials">
                        <Input
                          id="pract-credentials"
                          value={practCredentials}
                          onChange={(e) => setPractCredentials(e.target.value)}
                          placeholder="e.g. RN, B.Sc. Nursing"
                        />
                      </SettingsField>
                    )}
                    <SettingsField label={translate("profile.email")} htmlFor="pract-email" hint={translate("settings.practitioner.fromAccount")}>
                      <Input id="pract-email" value={user?.email || ""} readOnly disabled />
                    </SettingsField>
                    {employeeId && (
                      <SettingsField label="Employee ID" htmlFor="pract-employee-id" hint="Set automatically. It can't be changed.">
                        <Input id="pract-employee-id" value={employeeId} readOnly disabled className="tabular-nums tracking-wide" />
                      </SettingsField>
                    )}
                  </div>
                </div>
              )}
            </SettingsCard>

            {/* Password */}
            {canChangeOwnPassword ? (
              <form onSubmit={(e) => void handleChangePassword(e)}>
                <SettingsCard
                  title={translate("settings.password.label")}
                  description={translate("profile.passwordPolicyHint")}
                  footer={
                    <Button type="submit" disabled={isChangingPassword || !currentPassword || !newPassword || !confirmPassword}>
                      {isChangingPassword ? <Loader2 className="h-4 w-4 animate-spin" /> : <LockKeyhole className="h-4 w-4" />}
                      {translate("profile.updatePassword")}
                    </Button>
                  }
                >
                  <div className="grid max-w-3xl gap-4 sm:grid-cols-2">
                    <SettingsField label={translate("profile.currentPassword")} htmlFor="current-password">
                      <PasswordInput id="current-password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} autoComplete="current-password" />
                    </SettingsField>
                    <div className="hidden sm:block" aria-hidden />
                    <SettingsField label={translate("profile.newPassword")} htmlFor="new-password">
                      <PasswordInput id="new-password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} autoComplete="new-password" />
                    </SettingsField>
                    <SettingsField
                      label={translate("profile.confirmPassword")}
                      htmlFor="confirm-password"
                      error={confirmPassword && newPassword && confirmPassword !== newPassword ? translate("profile.passwordsNoMatch") : undefined}
                    >
                      <PasswordInput id="confirm-password" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} autoComplete="new-password" />
                    </SettingsField>
                  </div>
                </SettingsCard>
              </form>
            ) : (
              <SettingsCard
                title={translate("settings.password.label")}
                description={translate("profile.passwordResetPolicyHint")}
                footer={
                  <Button
                    type="button"
                    onClick={() => void handleRequestPasswordReset()}
                    disabled={isRequestingReset || resetRequested}
                  >
                    {isRequestingReset ? <Loader2 className="h-4 w-4 animate-spin" /> : <LockKeyhole className="h-4 w-4" />}
                    {resetRequested ? translate("profile.passwordResetAlreadyRequested") : translate("profile.requestPasswordReset")}
                  </Button>
                }
              />
            )}

            {/* Signature */}
            <SettingsCard
              title={translate("settings.signature.label")}
              description="Appears in the sign-off block of every exported PDF audit report. Saved to your account and kept on this device for offline use."
            >
              {isLoadingSettings ? (
                <SettingsLoading label={translate("settings.loading")} />
              ) : (
                <div className="max-w-2xl space-y-4">
                  {savedSignature && (
                    <div className="flex flex-wrap items-center gap-4 rounded-lg border border-cc-border p-3">
                      <div className="flex h-16 w-48 items-center justify-center rounded-md bg-white p-2">
                        <img src={savedSignature} alt="Saved signature" className="max-h-full max-w-full object-contain" />
                      </div>
                      <SettingsTag tone="good"><Check className="h-3 w-3" /> {translate("settings.signature.saved")}</SettingsTag>
                      <Button
                        variant="ghost"
                        className="ml-auto"
                        style={{ color: "var(--cc-status-danger)" }}
                        onClick={handleClear}
                        disabled={isSaving}
                      >
                        <Trash2 className="h-4 w-4" /> {translate("common.remove")}
                      </Button>
                    </div>
                  )}

                  <Tabs value={activeTab} onValueChange={(v) => setActiveTab(v as "draw" | "upload")}>
                    <TabsList className="h-9">
                      <TabsTrigger value="draw" className="gap-1.5 px-4">
                        <PenLine className="h-4 w-4" /> {translate("settings.signature.draw")}
                      </TabsTrigger>
                      <TabsTrigger value="upload" className="gap-1.5 px-4">
                        <Upload className="h-4 w-4" /> {translate("settings.signature.upload")}
                      </TabsTrigger>
                    </TabsList>

                    <TabsContent value="draw" className="mt-4 space-y-3">
                      <p className="text-[13px] text-cc-muted">
                        Sign with your mouse, a stylus, or your finger on a touchscreen.
                      </p>
                      <div
                        className="cursor-crosshair overflow-hidden rounded-lg border border-dashed bg-white transition-colors"
                        style={{ borderColor: hasDrawing ? "var(--cc-brand-purple)" : "var(--cc-border)", touchAction: "none" }}
                      >
                        <canvas
                          ref={canvasRef}
                          width={560}
                          height={160}
                          className="block w-full"
                          style={{ touchAction: "none" }}
                          onMouseDown={startDrawing}
                          onMouseMove={draw}
                          onMouseUp={stopDrawing}
                          onMouseLeave={stopDrawing}
                          onTouchStart={startDrawing}
                          onTouchMove={draw}
                          onTouchEnd={stopDrawing}
                        />
                      </div>
                      <div className="flex gap-2">
                        <Button variant="outline" onClick={clearCanvas} disabled={!hasDrawing}>
                          <RotateCcw className="h-4 w-4" /> {translate("settings.signature.clear")}
                        </Button>
                        <Button className="ml-auto" onClick={saveDrawn} disabled={!hasDrawing || isSaving || isLoadingSettings}>
                          {isSaving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
                          {translate("settings.signature.save")}
                        </Button>
                      </div>
                    </TabsContent>

                    <TabsContent value="upload" className="mt-4 space-y-3">
                      <button
                        type="button"
                        className="flex w-full flex-col items-center justify-center rounded-lg border border-dashed bg-cc-surface py-8 transition-colors hover:bg-cc-soft focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cc-plum"
                        style={{ borderColor: uploadPreview ? "var(--cc-brand-purple)" : "var(--cc-border)" }}
                        onClick={() => fileInputRef.current?.click()}
                      >
                        {uploadPreview ? (
                          <img src={uploadPreview} alt="Signature preview" className="max-h-24 max-w-full rounded bg-white object-contain" />
                        ) : (
                          <>
                            <Upload className="mb-2 h-6 w-6" style={{ color: "var(--cc-muted)" }} />
                            <span className="text-sm font-medium text-cc-text">Choose a signature image</span>
                            <span className="mt-1 text-xs text-cc-muted">PNG or JPG on a white background, up to 2 MB</span>
                          </>
                        )}
                      </button>
                      <input ref={fileInputRef} type="file" accept="image/png,image/jpeg" title="Upload signature (PNG or JPG, max 2 MB)" className="hidden" onChange={handleFileChange} />
                      <div className="flex gap-2">
                        {uploadPreview && (
                          <Button variant="outline" onClick={() => { setUploadPreview(null); if (fileInputRef.current) fileInputRef.current.value = ""; }}>
                            <RotateCcw className="h-4 w-4" /> Choose another
                          </Button>
                        )}
                        <Button className="ml-auto" onClick={saveUploaded} disabled={!uploadPreview || isSaving || isLoadingSettings}>
                          {isSaving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
                          {translate("settings.signature.save")}
                        </Button>
                      </div>
                    </TabsContent>
                  </Tabs>
                </div>
              )}
            </SettingsCard>

            <StickyActionBar visible={practDirty} saving={isSavingPract} onSave={handleSavePractitioner} onCancel={handleCancelPractitioner} />
          </Section>
        )}

        {/* -- Security section (2FA, sessions, trusted devices) -------------- */}
        {activeSection === "security" && (
          <SecuritySection />
        )}

        {/* -- Report a bug section --------------------------------------------- */}
        {activeSection === "bugReport" && (
          <Section title={translate("settings.nav.bugReport")} description="Something not working right? Tell CareCliQ directly." icon={Bug}>
            <BugReportCard />
          </Section>
        )}

        {/* -- Improvements & Feedback section (MD only) ------------------------ */}
        {activeSection === "improvementFeedback" && (
          <Section
            title={translate("settings.nav.improvementFeedback")}
            description="Feature requests, improvement ideas, and general feedback about CareCliQ."
            icon={Lightbulb}
          >
            <ImprovementFeedbackCard />
          </Section>
        )}

        {/* -- Provider section ----------------------------------------------- */}
        {activeSection === "provider" && (
          <Section
            title={translate("settings.provider.title")}
            description={translate("settings.provider.subtitle")}
            icon={Building2}
          >
            {/* Organisation-level details — what invoices, agreements and NDIA
                claims actually print. The old form saved ABN to the user's own
                profile, where no document ever read it. */}
            <OrganisationDetailsCard profileAbn={providerPristine.abn} />

            {/* How strictly shifts are held to each participant's service
                agreement at rostering and verification (migration 239). */}
            <AgreementCheckCard />

            {/* Single-office timezone picker — hidden once a second branch
                exists, since multi-office providers manage this from the
                Branches screen instead (Settings → Branches). */}
            {!branchesMulti && (
              <SettingsCard
                title="Business location"
                description="Sets the timezone your organisation runs on: shift times, billing periods and &quot;today&quot; all follow it."
                footer={locationDirty ? (
                  <>
                    <Button variant="outline" onClick={() => headOffice && setLocationState(headOffice.state)}>Cancel</Button>
                    <Button disabled={savingLocation} onClick={handleSaveLocation}>
                      {savingLocation && <Loader2 className="h-4 w-4 animate-spin" />}
                      Save
                    </Button>
                  </>
                ) : undefined}
              >
                {branchesLoading ? (
                  <SettingsLoading label={translate("settings.loading")} />
                ) : (
                  <SettingsField label="State" htmlFor="business-state" className="max-w-sm">
                    <BranchStateSelect id="business-state" value={locationState} onChange={setLocationState} states={branchStates} />
                  </SettingsField>
                )}
              </SettingsCard>
            )}
          </Section>
        )}

        {/* -- Session Defaults section --------------------------------------- */}
        {activeSection === "defaults" && (
          <Section
            title={translate("settings.defaults.title")}
            description={translate("settings.defaults.subtitle")}
            icon={Settings2}
          >
            {isLoadingSettings ? (
              <SettingsCard><SettingsLoading label={translate("settings.loading")} /></SettingsCard>
            ) : (
              <SettingsCard flush>
                <SettingsRow
                  title={<label htmlFor="default-duration">Default duration</label>}
                  description="Used as the planned length when you create a session."
                  control={
                    <div className="flex items-center gap-2">
                      <Input
                        id="default-duration"
                        type="number"
                        min={1}
                        max={480}
                        value={defaultDuration}
                        onChange={(e) => setDefaultDuration(e.target.value)}
                        placeholder="60"
                        className="w-20 text-right tabular-nums"
                      />
                      <span className="text-[13px] text-cc-muted">min</span>
                    </div>
                  }
                />
                <SettingRow
                  title="Auto-start timer"
                  description="The timer starts when you open the session page, so you never forget to start it."
                  checked={autoStartTimer}
                  onCheckedChange={setAutoStartTimer}
                />
                <SettingRow
                  title="Voice dictation on by default"
                  description="Voice recording is ready when a session starts, so you can capture notes hands-free."
                  checked={enableVoice}
                  onCheckedChange={setEnableVoice}
                />
              </SettingsCard>
            )}

            <StickyActionBar visible={defaultsDirty} saving={isSavingDefaults} onSave={handleSaveDefaults} onCancel={handleCancelDefaults} />
          </Section>
        )}

        {/* -- Compliance section --------------------------------------------- */}
        {activeSection === "compliance" && (
          <Section
            title={translate("settings.compliance.title")}
            description={translate("settings.compliance.subtitle")}
            icon={ShieldCheck}
          >
            {isLoadingSettings ? (
              <SettingsCard><SettingsLoading label={translate("settings.loading")} /></SettingsCard>
            ) : (
              <>
                <SettingsCard
                  title={translate("settings.compliance.required")}
                  description="When a rule is on, Approve & Save is blocked with a clear message until it's met. The built-in NDIS checks (participant, duration, activities, notes, photos and goals) always run as well."
                  flush
                >
                  <SettingRow
                    title="Require activity log"
                    description="At least one support activity must be logged before the session can be approved."
                    checked={requireActivity}
                    onCheckedChange={setRequireActivity}
                  />
                  <SettingRow
                    title="Require clinical notes"
                    description="Clinical notes must be filled in with real content before the session can be approved."
                    checked={requireNotes}
                    onCheckedChange={setRequireNotes}
                  />
                  <SettingRow
                    title="Require session duration"
                    description="The session timer must have run and recorded more than zero minutes."
                    checked={requireDuration}
                    onCheckedChange={setRequireDuration}
                  />
                </SettingsCard>

                <SettingsCard
                  title={translate("settings.compliance.physicalExam")}
                  description="If a session's type matches one of these names (any capitalisation), you'll be warned when no body examination markers are recorded. Your list replaces the built-in one; leave it empty to keep the built-in set."
                  footer={
                    <Button variant="ghost" onClick={handleResetToDefaults}>
                      <RotateCcw className="h-4 w-4" /> Reset to built-in list
                    </Button>
                  }
                >
                  <div className="max-w-2xl space-y-3">
                    {physicalExamSessionTypes.length > 0 ? (
                      <div className="flex flex-wrap gap-1.5">
                        {physicalExamSessionTypes.map((type, i) => (
                          <span
                            key={i}
                            className="inline-flex items-center gap-1 rounded-md border border-cc-border bg-cc-soft py-1 pl-2.5 pr-1 text-[13px] text-cc-text"
                          >
                            {type}
                            <button
                              type="button"
                              onClick={() => handleRemoveSessionType(i)}
                              className="flex h-5 w-5 items-center justify-center rounded text-cc-muted transition-colors hover:bg-cc-border hover:text-cc-text"
                              aria-label={`Remove ${type}`}
                            >
                              <X className="h-3 w-3" />
                            </button>
                          </span>
                        ))}
                      </div>
                    ) : (
                      <p className="flex items-center gap-2 text-[13px] text-cc-muted">
                        <Info className="h-4 w-4 shrink-0" />
                        Using the built-in list (physiotherapy, OT, therapy, rehab and similar).
                      </p>
                    )}

                    <div className="flex gap-2">
                      <Input
                        aria-label="Add a session type"
                        value={newSessionType}
                        onChange={(e) => setNewSessionType(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") { e.preventDefault(); handleAddSessionType(); }
                        }}
                        placeholder="e.g. hydrotherapy"
                        className="flex-1"
                      />
                      <Button
                        variant="outline"
                        className="shrink-0"
                        onClick={handleAddSessionType}
                        disabled={!newSessionType.trim()}
                      >
                        <Plus className="h-4 w-4" /> Add
                      </Button>
                    </div>
                  </div>
                </SettingsCard>
              </>
            )}

            <StickyActionBar visible={complianceDirty} saving={isSavingCompliance} onSave={handleSaveCompliance} onCancel={handleCancelCompliance} />
          </Section>
        )}

        {/* -- Accessibility section ------------------------------------------- */}
        {activeSection === "accessibility" && (
          <Section title={translate("settings.nav.accessibility")} description="Text size, colours and language. Changes apply straight away on this account.">
            <AccessibilityPanel showHeader={false} />
          </Section>
        )}

        {/* -- Privacy & data section ------------------------------------------ */}
        {activeSection === "privacy" && (
          <Section
            title={translate("settings.privacy.title")}
            description={translate("settings.privacy.subtitle")}
            icon={Shield}
          >
            {(isCoordinator || isMD) && <VoiceTranscriptionCard />}
            <WorkerPrivacy showHeader={false} onManageSubscription={isMD ? () => setActiveSection("billing") : undefined} />
          </Section>
        )}

        {/* -- Notifications section (coordinator + managing director) ------- */}
        {activeSection === "notifications" && (isCoordinator || isMD) && (
          <NotificationsSection />
        )}

        {activeSection === "billing" && (isMD || hasDelegatedCapability("platform_billing")) && (
          <BillingSection />
        )}

        {activeSection === "branding" && (isMD || hasDelegatedCapability("org_branding")) && (
          <OrganizationBrandingSection />
        )}

        {activeSection === "services" && isMD && <ServicesSection />}

        {activeSection === "integrations" && isMD && <IntegrationsSection onSuggest={() => selectSection("improvementFeedback")} />}

        {activeSection === "branches" && isMD && (
          <BranchesSection />
        )}

        {activeSection === "delegatedAccess" && isMD && (
          <>
            <div className="mb-4"><PracticeCoordinatorCard /></div>
            <DelegatedAccessSection />
          </>
        )}

        {activeSection === "delegatedAccess" && !isMD && seesOwnGrants && <MyTemporaryAccess />}

      </main>

      </div>{/* end flex gap-6 */}

    </div>
  );
}
