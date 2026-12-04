import { createRoot } from "react-dom/client";
import { setAuthTokenGetter, setBaseUrl, setWebClient } from "@workspace/api-client-react";
import { bearerToken } from "@/lib/auth-session";
import { initTheme } from "@/lib/theme-apply";

import App from "./App";
import "./index.css";
import { unlockPageInteraction } from "@/lib/unlock-page-interaction";
import { installGlobalErrorReporting } from "@/lib/error-reporting";

installGlobalErrorReporting();

// Never offer to install the website. Coordinators and directors use it in the
// browser, and support workers use the CareCliQ app from the app stores, so
// Chrome's automatic "Install app" banner only confuses people (it showed on
// invitation links opened on a phone). The manifest stays: on iPhone, office
// staff who want notifications add CareCliQ to their Home Screen themselves,
// as Settings > Notifications explains.
window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
});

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

// The static HTML splash is visible before the application bundle starts.
// Keep it briefly after React mounts, then fade it away into the app.
const appSplash = document.getElementById("carecliq-splash");
if (appSplash) {
  const splashVideo = appSplash.querySelector<HTMLVideoElement>("video");
  const splashInitialLogo = appSplash.querySelector<HTMLElement>(".splash-initial-logo");
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (splashVideo && !reduceMotion) {
    // Move quickly from the complete mark into the smaller contained loop.
    splashVideo.addEventListener("playing", () => {
      splashInitialLogo?.classList.add("is-hidden");
      splashVideo.classList.add("is-playing");
    }, { once: true });
    window.setTimeout(() => {
      void splashVideo.play().catch(() => undefined);
    }, 160);
  }
  window.setTimeout(() => {
    appSplash.classList.add("is-ready");
    window.setTimeout(() => appSplash.remove(), 320);
  }, 1700);
}
