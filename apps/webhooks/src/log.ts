/**
 * The webhook ingress's logger (@relayrunner/log). Every line names an event from WEBHOOK_EVENTS,
 * so a typo fails the typecheck and this list is the catalog of what the ingress logs.
 * docs/observability.md has the line shape and which fields every line carries.
 *
 * The ingress logs each delivery it queues or drops with the delivery id GitHub gave it, so a
 * delivery that shows as sent in an App's Recent Deliveries but never reached the API can be found
 * here and matched to the consumer's `webhook.processed` line (apps/api/src/ingest/webhook-queue.ts).
 */
import { env } from "cloudflare:workers";
import { createLogger, workerLogConfig, type WorkerLogVars } from "@relayrunner/log";

export const WEBHOOK_EVENTS = [
  // One per delivery: queued for the API, or an event this path doesn't act on.
  "webhook.enqueued",
  "webhook.ignored",
  // GitHub's ping after an App's webhook URL is set.
  "webhook.ping",
  // Deliveries the ingress could not take: no secret to verify with, a signature that didn't
  // match, a queue that refused the message.
  "webhook.secret_unreadable",
  "webhook.signature_rejected",
  "webhook.enqueue_failed",
] as const;

export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

export const log = createLogger<WebhookEvent>(() => {
  // Read on the first line, once the Worker's bindings exist. Env is declared in ingress.ts, which
  // imports this module, so only the log bindings are read here.
  return workerLogConfig("webhooks", (env ?? {}) as Partial<WorkerLogVars>);
});
