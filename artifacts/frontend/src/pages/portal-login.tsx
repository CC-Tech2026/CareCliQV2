import { Redirect } from "wouter";

/** Keep existing participant sign-in links working with the unified login. */
export default function PortalLoginPage() {
  return <Redirect to="/login?audience=participants" />;
}
