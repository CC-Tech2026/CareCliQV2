import { ParticipantPortalShell } from "@/components/participant-portal/ParticipantPortalShell";
import { ProfilePanel } from "@/components/participant-portal/ProfilePanel";

/** My details: the participant's full profile from intake. */
export default function ParticipantProfilePage() {
  return (
    <ParticipantPortalShell>
      <ProfilePanel />
    </ParticipantPortalShell>
  );
}
