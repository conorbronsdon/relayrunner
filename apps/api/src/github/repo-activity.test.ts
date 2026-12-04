import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createDb, type Db } from "../db/index.ts";
import type { Env } from "../env.ts";
import * as testing from "../testing.ts";
import { claimRepoActivityRead, listRepoActivity, REPO_ACTIVITY_TTL_MS } from "./repo-activity.ts";
import { recordRepositoryEvent, upsertRepositories } from "./repositories.ts";

vi.mock("./github-app.ts", async (original) => ({
  ...(await original<typeof import("./github-app.ts")>()),
  appInstallationToken: async () => "ghs_test",
}));

let env: Env;
let db: Db;
const NOW = Date.parse("2026-12-04T12:00:00Z");

beforeEach(async () => {
  env = await testing.createTestEnv();
  db = createDb(env.DB);
  for (const statement of [
    "insert into github_installation (id, account_id, account_login, account_type, created_at, updated_at) values (8, 11, 'acme', 'User', ?1, ?1)",
    "insert into workspace (id, installation_id, name, slug, created_at) values ('w1', 8, 'W1', 'w1', ?1)",
    "insert into github_repository (id, installation_id, full_name, private, github_state_at, created_at, updated_at) values (5, 8, 'acme/web', 1, ?1, ?1, ?1)",
  ])
    await env.DB.prepare(statement)
      .bind(NOW - 60_000)
      .run();
});

afterEach(() => vi.unstubAllGlobals());

const stored = async () =>
  (
    await env.DB.prepare(
      "select id, full_name, pushed_at, archived, fork, removed_at from github_repository order by id",
    ).all()
  ).results;

function listing(pages: unknown[][]) {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      const page = Number(new URL(url).searchParams.get("page"));
      return Response.json({ repositories: pages[page - 1] ?? [] });
    }),
  );
  return calls;
}

const repo = (id: number, rest: Record<string, unknown> = {}) => ({
  id,
  full_name: `acme/r${id}`,
  private: true,
  archived: false,
  fork: false,
  pushed_at: "2026-12-03T08:00:00Z",
  ...rest,
});

test("stores each listed repo's last push, archived and fork, and adds repos a webhook missed", async () => {
  const calls = listing([
    [
      repo(5, { full_name: "acme/web", fork: true }),
      ...Array.from({ length: 99 }, (_, i) => repo(100 + i)),
    ],
    [repo(300, { archived: true, pushed_at: null })],
  ]);
  expect(await listRepoActivity(env, db, 8, NOW)).toBe(101);
  expect(calls).toHaveLength(2);
  const rows = await stored();
  expect(rows).toHaveLength(101);
  expect(rows[0]).toMatchObject({
    id: 5,
    pushed_at: Date.parse("2026-12-03T08:00:00Z"),
    archived: 0,
    fork: 1,
  });
  expect(rows.at(-1)).toMatchObject({ id: 300, pushed_at: null, archived: 1 });
});

test("a webhook leaves the stored activity alone", async () => {
  listing([[repo(5, { full_name: "acme/web", fork: true })]]);
  await listRepoActivity(env, db, 8, NOW);
  await upsertRepositories(
    db,
    8,
    [{ id: 5, fullName: "acme/website", private: false }],
    new Date(NOW + 1000),
  );
  expect((await stored())[0]).toMatchObject({
    full_name: "acme/website",
    pushed_at: Date.parse("2026-12-03T08:00:00Z"),
    fork: 1,
  });
});

test("archiving a repo on GitHub marks it archived, and unarchiving clears it", async () => {
  const web = { id: 5, fullName: "acme/web", private: true };
  await recordRepositoryEvent(db, 8, "archived", web, new Date(NOW));
  expect((await stored())[0]).toMatchObject({ archived: 1 });
  await recordRepositoryEvent(db, 8, "unarchived", web, new Date(NOW + 1000));
  expect((await stored())[0]).toMatchObject({ archived: 0 });
});

test("the Router setup reads the list when it was never read or is over an hour old, once", async () => {
  expect(await claimRepoActivityRead(db, "w1", NOW)).toEqual({
    installationId: 8,
    firstRead: true,
  });
  // Claimed: a page load at the same moment doesn't read it again.
  expect(await claimRepoActivityRead(db, "w1", NOW)).toBeNull();
  expect(await claimRepoActivityRead(db, "w1", NOW + REPO_ACTIVITY_TTL_MS - 1)).toBeNull();
  expect(await claimRepoActivityRead(db, "w1", NOW + REPO_ACTIVITY_TTL_MS + 1)).toEqual({
    installationId: 8,
    firstRead: false,
  });
  expect(await claimRepoActivityRead(db, "missing", NOW)).toBeNull();
});
