// PostHog in the dashboard. The landing site (apps/site/src/lib/analytics.ts) sends to the same
// project.
//
// Nothing is stored in the browser: PostHog keeps its ID in memory, so each page load starts
// anonymous until identify() ties it to the signed-in user.
//
// Autocapture is off: the dashboard sends pageviews only. The funnel steps
// (signup, App install, machine connected, first routed job) come from the API, which knows they
// happened even when the tab is closed.
//
// Nothing names a domain: events go to /ingest on this origin (worker/index.ts forwards them). It
// only runs in production builds on the live domain, not on localhost or workers.dev previews, and
// not when the browser sends Global Privacy Control or the person turned analytics off on the
// site's /privacy/choices page. Operators are turned off the same way, which covers the site too.
import { analyticsAllowed, setAnalytics } from "@relayrunner/posthog-proxy/choice";
import type { PostHog } from "posthog-js";
import type { Session } from "@/lib/auth-client";

/** The project's public token. It only lets a client send events, so it's fine in the bundle. */
export const POSTHOG_TOKEN = "phc_rKhrH8DbYLh3TKrdXtZjP5agS5a8xmj8tsEn6EJhQpCE";

/** Whether this build, on this host, should send analytics. */
export function analyticsEnabled(host: string, prod: boolean): boolean {
  if (!prod) return false;
  if (host === "localhost" || host === "127.0.0.1" || host === "[::1]") return false;
  return !host.endsWith(".workers.dev");
}

// posthog-js is about a quarter of the dashboard's JavaScript, so it loads once the page is idle
// instead of before the first render. Calls made before then queue on this promise and run in
// order once it's ready.
let ready: Promise<PostHog> | undefined;
let identified: string | undefined;
let grouped: string | undefined;

function whenIdle() {
  return new Promise<void>((resolve) => {
    if ("requestIdleCallback" in window) requestIdleCallback(() => resolve(), { timeout: 3000 });
    else setTimeout(resolve, 1000);
  });
}

function withPostHog(fn: (posthog: PostHog) => void) {
  void ready?.then(fn);
}

export function startAnalytics() {
  if (ready || !analyticsEnabled(location.hostname, import.meta.env.PROD) || !analyticsAllowed()) {
    return;
  }
  ready = whenIdle()
    .then(() => import("posthog-js"))
    .then(({ default: posthog }) => {
      posthog.init(POSTHOG_TOKEN, {
        api_host: "/ingest",
        ui_host: "https://us.posthog.com",
        defaults: "2026-08-30",
        autocapture: false,
        persistence: "memory",
        person_profiles: "identified_only",
        // Checked per event, so turning analytics off (or an operator signing in) stops them at once.
        before_send: (event) => (analyticsAllowed() ? event : null),
        disable_session_recording: true,
        disable_surveys: true,
      });
      posthog.register({ app: "dashboard" });
      return posthog;
    });
}

/**
 * Ties this page's events to the signed-in user (once per user, though the guards call it on every
 * navigation). Operators turn analytics off instead, so our own clicking around stays out of the
 * data.
 */
export function identifyUser(user: Session["user"]) {
  if (!ready || identified === user.id) return;
  identified = user.id;
  if (user.role === "operator") {
    setAnalytics(false);
    return;
  }
  withPostHog((posthog) => posthog.identify(user.id, { name: user.name }));
}

/** Puts the user's events in their active workspace's group, for workspace-level analytics. */
export function setWorkspace(workspace: { id: string; name: string; slug: string }) {
  withPostHog((posthog) => {
    if (grouped === workspace.id || !analyticsAllowed()) return;
    grouped = workspace.id;
    posthog.group("workspace", workspace.id, { name: workspace.name, slug: workspace.slug });
  });
}

/** On sign-out: the next person in this browser starts as a new anonymous visitor. */
export function resetAnalytics() {
  if (!ready) return;
  identified = undefined;
  grouped = undefined;
  withPostHog((posthog) => posthog.reset());
}
