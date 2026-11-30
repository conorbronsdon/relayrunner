// Specular Lite reproduction for D-1 (see ../report.md). Not part of the suite: run.sh copies it
// next to router.test.ts, runs it, and removes it again. Imports are written for that location.
//
// Two drains of the same Router overlap: an alarm's drain and a claim/requeue drain. Drain B lists
// the waiting job, then waits on MachineLink.status() (an RPC, so other events run meanwhile).
// Drain A gives the job a machine. When B's status answers come back, B's reserve sees the job
// already left the line and returns null, B's pick reads that as "no machine online", and
// noMachine writes the waiting entry back. The next drain sends the same job to a second machine.
import { relayInputs } from "@relayrunner/runner-order";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { Env } from "../env.ts";
import { createTestEnv } from "../testing.ts";

const { Router } = await import("./router.ts");

// Same storage stand-in as router.test.ts, but blockConcurrencyWhile really is exclusive: one
// callback at a time, in call order. That is stricter than the suite's `fn => fn()`, so a race
// shown here is not an artifact of a missing lock.
function memoryState() {
  const data = new Map<string, unknown>();
  let alarm: number | null = null;
  let lock: Promise<unknown> = Promise.resolve();
  const clone = <T>(value: T): T => structuredClone(value);
  const storage = {
    get: async (key: string) => clone(data.get(key)),
    put: async (key: string | Record<string, unknown>, value?: unknown) => {
      if (typeof key === "string") data.set(key, clone(value));
      else for (const [k, v] of Object.entries(key)) data.set(k, clone(v));
    },
    delete: async (keys: string | string[]) => {
      for (const key of [keys].flat()) data.delete(key);
    },
    list: async ({ prefix = "" }: { prefix?: string } = {}) =>
      new Map(
        [...data]
          .filter(([key]) => key.startsWith(prefix))
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([key, value]) => [key, clone(value)]),
      ),
    getAlarm: async () => alarm,
    setAlarm: async (at: number) => {
      alarm = at;
    },
  };
  const blockConcurrencyWhile = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = lock.then(fn);
    lock = next.catch(() => {});
    return next;
  };
  return { data, ctx: { storage, blockConcurrencyWhile } };
}

const owner = { id: 500, login: "leonel" };
const job = (runId: number) => ({
  workspaceId: "w1",
  installationId: 7,
  repositoryId: 1,
  repo: "leonel/cabal",
  runId,
  private: true,
  ...relayInputs({ machine: ["self-hosted"] }),
  startedBy: owner,
  triggeredBy: owner,
});

describe("Specular D-1: overlapping drains", () => {
  let env: Env;
  let state: ReturnType<typeof memoryState>;
  let router: InstanceType<typeof Router>;
  // Jobs running on each machine (one slot each).
  const running: Record<string, number> = { m1: 1, m2: 1 };
  // While `hold` is set, status() calls wait for `gate` (drain B's RPCs still in flight).
  let hold = false;
  let blocked = 0;
  let openGate = () => {};
  let gate = Promise.resolve();
  const run = vi.fn(async (_work: { route: { machineId: string; jobId?: number } }) => "sent");

  beforeEach(async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    running.m1 = 1;
    running.m2 = 1;
    run.mockClear();
    const testEnv = await createTestEnv();
    const now = Date.now();
    for (const sql of [
      "insert into github_installation (id, account_id, account_login, account_type, created_at, updated_at) values (7, 10, 'leonel', 'User', ?1, ?1)",
      "insert into workspace (id, installation_id, name, slug, created_at) values ('w1', 7, 'W', 'w', ?1)",
      "insert into user (id, name, email, email_verified, created_at, updated_at) values ('u1', 'Leonel', 'l@example.com', 1, ?1, ?1)",
      "insert into account (id, account_id, provider_id, user_id, created_at, updated_at) values ('a1', '500', 'github', 'u1', ?1, ?1)",
      "insert into machine (id, workspace_id, user_id, name, os, arch, token_hash, source, sharing, created_at, updated_at) values ('m1', 'w1', 'u1', 'mini-1', 'linux', 'x64', 'hash', 'connect', 'only_me', ?1, ?1)",
      "insert into machine (id, workspace_id, user_id, name, os, arch, token_hash, source, sharing, created_at, updated_at) values ('m2', 'w1', 'u1', 'mini-2', 'linux', 'x64', 'hash2', 'connect', 'only_me', ?1, ?1)",
    ])
      await testEnv.DB.prepare(sql).bind(now).run();
    env = {
      ...testEnv,
      MACHINE_LINK: {
        getByName: (id: string) => ({
          status: async () => {
            if (hold) {
              blocked++;
              await gate;
            }
            const busy = running[id]!;
            return {
              online: true,
              state: busy ? "busy" : "idle",
              connectedAt: now,
              slots: 1,
              running: busy,
            };
          },
          reserve: async () => running[id]! < 1,
          run,
          dropHold: async () => {},
          setWaiting: async () => {},
          spilled: async () => {},
        }),
      },
      STRANDED_JOB: { getByName: () => ({ start: vi.fn() }) },
    } as unknown as Env;
    state = memoryState();
    router = new Router(state.ctx as never, env);
  });

  test("a job a drain handed off is written back into line by an overlapping drain", async () => {
    // Both machines busy: the job waits, and its queued webhook says it is job 42.
    const routeId = (await router.route(job(1))).runner!.slice(3);
    expect(await router.claim(routeId, { jobId: 42, repositoryId: 1, runId: 1 })).toBe("waiting");
    expect(state.data.has(`wait:${routeId}`)).toBe(true);

    // m1 frees. Drain B (say, the alarm) lists the line and asks both machines for status.
    running.m1 = 0;
    gate = new Promise<void>((resolve) => (openGate = resolve));
    hold = true;
    blocked = 0;
    const drainB = router.alarm();
    while (blocked < 2) await new Promise((r) => setTimeout(r, 0));

    // Meanwhile drain A (say, another job's claim) runs to the end: m1 takes job 42.
    hold = false;
    await router.drain();
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]![0].route).toMatchObject({ id: routeId, machineId: "m1", jobId: 42 });
    expect(state.data.has(`wait:${routeId}`)).toBe(false);

    // B's answers come back. Its reserve sees the job left the line and returns null...
    openGate();
    await drainB;
    // ...and the job is back in line while its route to m1 still stands.
    const back = state.data.get(`wait:${routeId}`) as { jobId?: number; noMachineSince?: number };
    const route = state.data.get(`route:${routeId}`) as { machineId: string; state: string };
    expect(back).toMatchObject({ jobId: 42, noMachineSince: expect.any(Number) });
    expect(route).toMatchObject({ machineId: "m1", state: "dispatched" });

    // m1 is running job 42 now; m2 frees. The next drain sends job 42 again, to m2.
    running.m1 = 1;
    running.m2 = 0;
    await router.alarm();
    const sends = run.mock.calls.map(([work]) => [work.route.machineId, work.route.jobId]);
    expect(sends).toEqual([
      ["m1", 42],
      ["m2", 42],
    ]);
  });
});
