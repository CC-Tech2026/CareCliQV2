import { PasswordInput } from "@/components/PasswordInput";
import { useState } from "react";
import { CheckCircle2, Loader2 } from "lucide-react";
import { ParticipantPortalShell } from "@/components/participant-portal/ParticipantPortalShell";
import { AccessibilityPanel } from "@/components/AccessibilityPanel";
import { changePassword } from "@/services/userService";

const TEXT = "var(--cc-text)";
const MUTED = "var(--cc-muted)";
const BORDER = "var(--cc-border)";
const SURFACE = "var(--cc-surface)";
const DANGER = "#B42318";

function SettingsSection({ title, description, children, bare = false }: {
  title: string;
  description: string;
  children: React.ReactNode;
  /** The content brings its own surfaces (no card around it). */
  bare?: boolean;
}) {
  return (
    <section className="space-y-3">
      <div>
        <h2 className="text-lg font-semibold" style={{ color: TEXT, fontFamily: "var(--app-font-display)" }}>{title}</h2>
        <p className="text-[13px]" style={{ color: MUTED }}>{description}</p>
      </div>
      {bare ? children : <div className="rounded-xl border px-5 py-5" style={{ borderColor: BORDER, background: SURFACE }}>{children}</div>}
    </section>
  );
}

function PasswordForm() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setDone(false);
    if (next !== confirm) {
      setError("The new passwords don't match.");
      return;
    }
    setBusy(true);
    try {
      await changePassword({ current_password: current, new_password: next, confirm_password: confirm });
      setCurrent("");
      setNext("");
      setConfirm("");
      setDone(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not change your password.");
    } finally {
      setBusy(false);
    }
  }

  const field = "mt-1 w-full rounded-lg border px-3 py-2 text-sm";
  const fieldStyle = { borderColor: BORDER, color: TEXT, background: SURFACE };

  return (
    <form className="max-w-md space-y-4" onSubmit={submit}>
      <div>
        <label htmlFor="current-password" className="text-[13px] font-medium" style={{ color: TEXT }}>Current password</label>
        <PasswordInput id="current-password" autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} className={field} style={fieldStyle} />
      </div>
      <div>
        <label htmlFor="new-password" className="text-[13px] font-medium" style={{ color: TEXT }}>New password</label>
        <PasswordInput id="new-password" autoComplete="new-password" minLength={10} required value={next} onChange={(e) => setNext(e.target.value)} className={field} style={fieldStyle} />
        <p className="mt-1 text-[12px]" style={{ color: MUTED }}>At least 10 characters, with a capital letter and a number.</p>
      </div>
      <div>
        <label htmlFor="confirm-password" className="text-[13px] font-medium" style={{ color: TEXT }}>Confirm new password</label>
        <PasswordInput id="confirm-password" autoComplete="new-password" required value={confirm} onChange={(e) => setConfirm(e.target.value)} className={field} style={fieldStyle} />
      </div>
      {error && <p role="alert" className="text-[13px] font-semibold" style={{ color: DANGER }}>{error}</p>}
      {done && (
        <p role="status" className="flex items-center gap-1.5 text-[13px] font-semibold" style={{ color: "#1F7A4D" }}>
          <CheckCircle2 size={15} /> Your password has been changed.
        </p>
      )}
      <button
        type="submit"
        disabled={busy || !current || !next || !confirm}
        className="flex min-h-11 md:min-h-9 items-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold text-white disabled:opacity-60"
        style={{ background: "var(--cc-cta)" }}
      >
        {busy && <Loader2 size={15} className="animate-spin" />} Change password
      </button>
    </form>
  );
}

/** Account settings for whoever is signed in — display & accessibility and password. */
export default function ParticipantSettingsPage() {
  const [section, setSection] = useState<"display" | "password">("display");
  return (
    <ParticipantPortalShell>
      <div className="mx-auto w-full min-w-0 max-w-3xl space-y-5 pb-8">
        <header>
          <h1 className="text-xl font-semibold" style={{ color: TEXT, fontFamily: "var(--app-font-display)" }}>Settings</h1>
          <p className="mt-1 text-sm" style={{ color: MUTED }}>Choose how CareCliQ looks and keep your sign-in details secure.</p>
        </header>
        <nav aria-label="Settings sections" className="inline-flex rounded-lg border border-cc-border bg-cc-surface p-0.5">
          {(["display", "password"] as const).map(id => <button type="button" key={id} aria-pressed={section === id} onClick={() => setSection(id)} className={"min-h-11 rounded-md px-3 text-[13px] font-semibold md:min-h-8 " + (section === id ? "bg-cc-soft text-cc-text" : "text-cc-muted hover:text-cc-text")}>{id === "display" ? "Display & accessibility" : "Password"}</button>)}
        </nav>
        <div hidden={section !== "display"}>
          <SettingsSection bare title="Display & accessibility" description="Text size, colours and language.">
            <AccessibilityPanel showHeader={false} />
          </SettingsSection>
        </div>
        <div hidden={section !== "password"}>
          <SettingsSection title="Password" description="Change the password you sign in with.">
            <PasswordForm />
          </SettingsSection>
        </div>
      </div>
    </ParticipantPortalShell>
  );
}
