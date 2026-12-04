import { useEffect } from "react";
import { useLocation } from "wouter";
import { ArrowRight, Loader2, LogOut } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { CareCliQLogo } from "@/components/CareCliQLogoSVG";
import { useViewingParticipant } from "@/components/participant-portal/ParticipantPortalContext";
import { usePortalDocumentTitle } from "@/components/participant-portal/PortalAuthLayout";
import { ProfileAvatar, displayName } from "@/components/participant-portal/ProfileAvatar";

const BG = "var(--cc-bg)";
const SURFACE = "var(--cc-surface)";
const BORDER = "var(--cc-border)";
const TEXT = "var(--cc-text)";
const MUTED = "var(--cc-muted)";
const HOME = "/participant-portal";

/** Only return to portal pages after choosing — never an arbitrary URL. */
function safeNext(): string {
  const next = new URLSearchParams(window.location.search).get("next") ?? "";
  const isPortalPage = next === HOME || next.startsWith(`${HOME}/`);
  return isPortalPage && !next.startsWith(`${HOME}/choose`) ? next : HOME;
}

/**
 * Full-screen "Who would you like to view?" page for a login that covers
 * several participants (e.g. a parent of two). Choosing a tile opens the
 * portal showing only that person's information; "Switch profile" in the
 * portal sidebar comes back here.
 */
export default function ParticipantChoosePage() {
  const [, navigate] = useLocation();
  const { user, logout } = useAuth();
  const { participants, loadError, select } = useViewingParticipant();
  usePortalDocumentTitle("Choose profile");

  // Nothing to choose between — go straight in.
  useEffect(() => {
    if (participants?.length === 1) {
      select(participants[0].participant_id);
      navigate(safeNext(), { replace: true });
    }
  }, [participants, select, navigate]);

  function choose(participantId: string) {
    select(participantId);
    navigate(safeNext());
  }

  return (
    <div className="min-h-[100dvh] px-4 py-5 sm:px-8 sm:py-7" style={{ background: BG }}>
      <div className="mx-auto flex min-h-[calc(100dvh-3rem)] w-full max-w-5xl flex-col">
      <header className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <CareCliQLogo size={48} />
          <span className="border-l pl-3 text-[12px] font-bold uppercase tracking-[0.14em]" style={{ borderColor: BORDER, color: MUTED }}>Participants Portal</span>
        </div>
        <button
          onClick={() => { logout(); navigate("/portal/login"); }}
          className="flex min-h-10 items-center gap-2 rounded-xl border px-3 py-2 text-[13px] font-bold transition-colors hover:bg-cc-soft"
          style={{ borderColor: BORDER, background: SURFACE, color: TEXT }}
        >
          <LogOut size={16} /> Log out
        </button>
      </header>

      <main className="flex flex-1 flex-col justify-center py-12">
        {participants === null && <div className="flex justify-center"><Loader2 className="animate-spin" size={32} style={{ color: "var(--cc-plum)" }} /></div>}

        {participants !== null && (loadError || participants.length === 0) && (
          <div className="mx-auto max-w-md text-center">
            <h1 className="text-xl font-black" style={{ color: TEXT }}>
              {loadError ? "Something went wrong" : "No portal access"}
            </h1>
            <p role={loadError ? "alert" : undefined} className="mt-2 text-[15px] leading-relaxed" style={{ color: MUTED }}>
              {loadError || "Your account doesn't currently have access to anyone's information. Please contact your care provider."}
            </p>
          </div>
        )}

        {participants && participants.length > 1 && (
          <section aria-labelledby="choose-profile-title">
            <div className="mx-auto max-w-2xl text-center">
              <p className="text-[11px] font-bold uppercase tracking-[0.16em]" style={{ color: "var(--cc-plum)" }}>Choose a profile</p>
              <h1 id="choose-profile-title" className="mt-2 text-2xl font-black tracking-tight sm:text-4xl" style={{ color: TEXT }}>Whose portal would you like to open?</h1>
              <p className="mt-2 text-[14px] leading-relaxed sm:text-[15px]" style={{ color: MUTED }}>Choose a person to view their schedule, plan and documents. You can switch profiles later.</p>
              <p className="mt-3 text-[12px]" style={{ color: MUTED }}>Signed in as <strong style={{ color: TEXT }}>{user?.full_name || user?.email}</strong></p>
            </div>
            <ul className="mx-auto mt-8 grid max-w-3xl grid-cols-1 gap-3 sm:grid-cols-2 sm:gap-4">
              {participants.map((p, index) => (
                <li key={p.participant_id}>
                  <button
                    onClick={() => choose(p.participant_id)}
                    aria-label={`Open ${displayName(p)}'s portal`}
                    className="group flex min-h-[124px] w-full items-center gap-4 rounded-2xl border p-4 text-left shadow-[var(--cc-shadow-sm)] outline-none transition-all hover:-translate-y-0.5 hover:border-[var(--cc-plum)] hover:shadow-[var(--cc-shadow-md)] focus-visible:ring-2 focus-visible:ring-[var(--cc-plum)] sm:p-5"
                    style={{ borderColor: BORDER, background: SURFACE }}
                  >
                    <ProfileAvatar
                      participant={p}
                      index={index}
                      size={68}
                      className="rounded-2xl transition-transform duration-150 group-hover:scale-105"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[16px] font-bold" style={{ color: TEXT }}>
                        {displayName(p)}
                      </span>
                      <span className="mt-1 inline-flex rounded-full px-2 py-0.5 text-[11px] font-semibold" style={{ background: "var(--cc-plum-soft)", color: "var(--cc-plum)" }}>
                        {p.relationship === "self" ? "Your profile" : p.relationship_label || "Family member"}
                      </span>
                    </span>
                    <ArrowRight size={18} className="shrink-0 transition-transform group-hover:translate-x-0.5" style={{ color: "var(--cc-plum)" }} />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </main>

      <footer className="border-t py-4 text-center text-[12px]" style={{ borderColor: BORDER, color: MUTED }}>
        <p>Missing a profile? Contact your care provider.</p>
      </footer>
      </div>
    </div>
  );
}
