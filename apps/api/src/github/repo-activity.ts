// Each repo's last push, and whether it's archived or a fork, from GitHub's list of the repos an
// installation sees (GET /installation/repositories). Webhooks carry only id, name and visibility,
// so without this an account with hundreds of repos has no way to tell its busy repos from the
// rest: the install's run history import (src/ingest/run-history.ts) takes the most recently
// pushed, and the Router's Route a repo sheet lists them first.
//
// Read once when the App is installed, then again when the Router setup loads and the last read is
// over an hour old. The list also reconciles github_repository, in case a webhook was ever short.
//
// GitHub cost: one call per 100 repos, at most MAX_LISTED / 100.
import { and, eq, isNull, lt, or, sql } from "drizzle-orm";
import { type Db, schema } from "../db/index.ts";
import type { Env } from "../env.ts";
import { HOUR_MS } from "../time.ts";
import { appInstallationToken } from "./github-app.ts";
import { listAll } from "./github-api.ts";
import { upsertListedRepositories } from "./repositories.ts";

/** How old the last read may be before the Router setup reads the list again. */
export const REPO_ACTIVITY_TTL_MS = HOUR_MS;

interface ListedRepo {
  id: number;
  full_name: string;
  private: boolean;
  archived?: boolean;
  fork?: boolean;
  pushed_at?: string | null;
}

/** Reads the installation's repo list and stores each repo's activity. Returns how many it listed. */
export async function listRepoActivity(env: Env, db: Db, installationId: number, now = Date.now()) {
  const token = await appInstallationToken(env, installationId);
  const listed = await listAll<ListedRepo>(token, "/installation/repositories", "repositories", {
    cache: false,
  });
  const observedAt = new Date(now);
  await upsertListedRepositories(
    db,
    installationId,
    listed.map((repo) => ({
      id: repo.id,
      fullName: repo.full_name,
      private: repo.private,
      pushedAt: repo.pushed_at ? new Date(repo.pushed_at) : null,
      archived: repo.archived ?? false,
      fork: repo.fork ?? false,
    })),
    observedAt,
  );
  await db
    .update(schema.githubInstallation)
    .set({ reposListedAt: observedAt })
    .where(eq(schema.githubInstallation.id, installationId));
  return listed.length;
}

/**
 * Claims a fresh read of a workspace's repo list when the last one is over REPO_ACTIVITY_TTL_MS
 * old, so that page loads at the same moment read it once. Null when it's fresh (or the workspace
 * has no installation); otherwise the installation and whether its list was never read.
 */
export async function claimRepoActivityRead(db: Db, workspaceId: string, now = Date.now()) {
  const installation = schema.githubInstallation;
  const found = await db
    .select({ id: installation.id, reposListedAt: installation.reposListedAt })
    .from(installation)
    .where(
      sql`${installation.id} = (select ${schema.workspace.installationId} from ${schema.workspace} where ${schema.workspace.id} = ${workspaceId})`,
    )
    .get();
  if (!found) return null;
  const staleBefore = new Date(now - REPO_ACTIVITY_TTL_MS);
  const [claimed] = await db
    .update(installation)
    .set({ reposListedAt: new Date(now) })
    .where(
      and(
        eq(installation.id, found.id),
        or(isNull(installation.reposListedAt), lt(installation.reposListedAt, staleBefore)),
      ),
    )
    .returning({ id: installation.id });
  return claimed ? { installationId: claimed.id, firstRead: found.reposListedAt === null } : null;
}
