/**
 * The agents Worker's logger (@relayrunner/log). Every line names an event from AGENT_EVENTS, so a
 * typo fails the typecheck and this list is the catalog of what this Worker logs.
 *
 * The API already logs its own 5xx answers (`http.request_failed`), and nothing for a refused token
 * or a rate limit. These two answers reach the agent from this Worker, so only this Worker can say
 * that a person has to sign in again or that a connection is being throttled.
 */
import { env } from "cloudflare:workers";
import { createLogger, workerLogConfig, type WorkerLogVars } from "@relayrunner/log";

export const AGENT_EVENTS = [
  // The API refused the agent's access token: the person signs in again.
  "agent.sign_in_required",
  // The connection is over the 120 requests a minute its LIMITER binding allows.
  "agent.rate_limited",
] as const;

export type AgentEvent = (typeof AGENT_EVENTS)[number];

export const log = createLogger<AgentEvent>(() => {
  // Read on the first line, once the Worker's bindings exist.
  return workerLogConfig("agents", (env ?? {}) as Partial<WorkerLogVars>);
});
