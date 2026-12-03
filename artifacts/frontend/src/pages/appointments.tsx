/**
 * Client service sessions for practitioners and the director, in their usual shell. Same calendar as the office's
 * (pages/office/appointments.tsx): a practitioner opens on their own
 * appointments, the director on everyone's.
 */
import { useAuth } from "@/contexts/AuthContext";
import { AppointmentsWorkspace } from "@/pages/office/appointments";

export default function StaffAppointmentsPage() {
  const { user } = useAuth();
  return (
    <div className="w-full">
      <AppointmentsWorkspace basePath="/appointments" personal={user?.role !== "managing_director"} audience="provider" />
    </div>
  );
}
