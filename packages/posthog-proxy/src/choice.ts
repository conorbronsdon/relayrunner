/**
 * Whether this browser allows analytics, shared by the site and the dashboard. Analytics are on
 * unless the browser sends Global Privacy Control or the visitor turned them off on the privacy
 * choices page (apps/site/src/pages/privacy/choices.astro). Turning them off sets a cookie on the
 * root domain, so the choice covers relayrunner.dev and app.relayrunner.dev alike. It's the only
 * cookie analytics ever leave, and it's only there to remember that choice.
 */

export const ANALYTICS_COOKIE = "rr_analytics";

/** The domain both the site and the dashboard can read: the dashboard's host without its `app.`. */
export function sharedDomain(hostname: string): string {
  return hostname.startsWith("app.") ? hostname.slice("app.".length) : hostname;
}

/** Whether the browser sends Global Privacy Control, which we treat as a standing "no". */
export function sendsGlobalPrivacyControl(): boolean {
  return (
    (navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl === true
  );
}

/** Whether the visitor turned analytics off. */
export function analyticsTurnedOff(cookie: string = document.cookie): boolean {
  return cookie.split("; ").includes(`${ANALYTICS_COOKIE}=off`);
}

/** Whether analytics may run in this browser right now. */
export function analyticsAllowed(): boolean {
  return !sendsGlobalPrivacyControl() && !analyticsTurnedOff();
}

/** Turns analytics off (for a year) or back on, for the site and the dashboard. */
export function setAnalytics(on: boolean) {
  const domain = sharedDomain(location.hostname);
  const value = on ? "" : "off";
  const maxAge = on ? 0 : 60 * 60 * 24 * 365;
  document.cookie = `${ANALYTICS_COOKIE}=${value}; Domain=${domain}; Path=/; Max-Age=${maxAge}; Secure; SameSite=Lax`;
}
