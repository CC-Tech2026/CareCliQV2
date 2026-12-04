import { createRoot } from "react-dom/client";
import { setAuthTokenGetter, setBaseUrl, setWebClient } from "@workspace/api-client-react";
import { bearerToken } from "@/lib/auth-session";
import { initTheme } from "@/lib/theme-apply";

import App from "./App";
import "./index.css";
import { unlockPageInteraction } from "@/lib/unlock-page-interaction";
import { installGlobalErrorReporting } from "@/lib/error-reporting";

installGlobalErrorReporting();

// Apply stored theme before first paint to prevent flash
initTheme();

// Clear stale tutorial driver overlays from prior sessions
unlockPageInteraction();
document.querySelectorAll(".driver-overlay, .driver-popover").forEach((el) => el.remove());

const apiUrl = import.meta.env.VITE_API_URL;
if (apiUrl) setBaseUrl(apiUrl);

// The website: send cookies and say so, so the API can keep the sign-in in
// an httpOnly cookie (core/session_cookie.py). No token when it does.
setWebClient(true);
setAuthTokenGetter(() => bearerToken());

createRoot(document.getElementById("root")!).render(<App />);