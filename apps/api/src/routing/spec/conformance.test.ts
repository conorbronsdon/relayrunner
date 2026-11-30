// Checks the real Router against RunnerPick.tla. Each scenario sets up machines, hosted providers
// and jobs, runs real picks through the Router and MachineLink Durable Objects, records what
// happened as a trace in the model's terms, and asks everystate whether the model allows that run
// (trace conformance). GitHub and a machine's live socket are the only stand-ins.
//
// RUNNER_PICK_TRACES=<file> appends every scenario's trace to the file, to read or to replay with
// `everystate conform`.
//
// The model only knows the machines, providers and jobs a scenario names, so each scenario gets
// its own MC module (mcModule). What each provider sells comes from labelForShape, so the model
// always checks the catalog the code has today.
import { appendFileSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import {
  labelForShape,
  SKIPS_PERSONAL_ACCOUNTS,
  SKIPS_PUBLIC_REPOS,
  shapePlatform,
  type ShapePlatform,
} from "@relayrunner/providers";
import { relayInputs, type RunnerKey } from "@relayrunner/runner-order";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import type { Env } from "../../env.ts";
import { createTestEnv } from "../../testing.ts";

const github = vi.hoisted(() => ({ orgAppSlugs: vi.fn(), userCanReadRepo: vi.fn() }));
vi.mock("../../github/github-app.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../github/github-app.ts")>()),
  appInstallationToken: async () => "ghs_test",
  orgAppSlugs: github.orgAppSlugs,
}));
vi.mock("../../github/repos-api.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../github/repos-api.ts")>()),
  userCanReadRepo: github.userCanReadRepo,
}));

const { Router } = await import("../../durable-objects/router.ts");
const { MachineLink } = await import("../../durable-objects/machine-link.ts");
const { autoPick } = await import("../auto-jobs.ts");
const { createDb } = await import("../../db/index.ts");
const { TRIP_AFTER } = await import("../provider-health.ts");
const { MISSED_AFTER_MS } = await import("../../reports/job-sql.ts");
const { watchWalks } = await import("../pick-trace.ts");
type WalkedPick = import("../pick-trace.ts").WalkedPick;

const everystate = (await import(
  createRequire(import.meta.url).resolve("everystate")
)) as typeof import("everystate");
const spec = readFileSync(new URL("RunnerPick.tla", import.meta.url), "utf8");

// ---------- The world every scenario shares ----------

const HOSTED = ["blacksmith", "boat", "starsling"] as const;
type Hosted = (typeof HOSTED)[number];
const PRICED = ["github", ...HOSTED] as const;
type Priced = (typeof PRICED)[number];
type Cond = "Ok" | "Blocked" | "Missed" | "Unhealthy";
type Mid = "m1" | "m2";
type Ws = "w1" | "w2";
type Status = "online" | "offline" | "paused";

const USERS = {
  u1: { id: "u1", github: 501, login: "ada" },
  u2: { id: "u2", github: 502, login: "bo" },
} as const;
type User = keyof typeof USERS;

interface Place {
  os: string;
  arch: string;
  cpus: number;
}
// m1: a Linux box anyone can use. m2: its owner's Mac, which also runs a Linux VM.
const MACHINES: Record<Mid, { name: string; host: Place; vm?: Place; slots: number; owner: User }> =
  {
    m1: { name: "linux-box", host: { os: "linux", arch: "x64", cpus: 8 }, slots: 2, owner: "u2" },
    m2: {
      name: "mac-mini",
      host: { os: "macos", arch: "arm64", cpus: 10 },
      vm: { os: "linux", arch: "arm64", cpus: 4 },
      slots: 1,
      owner: "u1",
    },
  };
const places = (m: Mid) => [MACHINES[m].host, ...(MACHINES[m].vm ? [MACHINES[m].vm] : [])];

const WORKSPACES: Record<Ws, { installationId: number; login: string; repositoryId: number }> = {
  w1: { installationId: 7, login: "acme", repositoryId: 1 },
  w2: { installationId: 8, login: "beta", repositoryId: 2 },
};

// ---------- Scenarios ----------

interface JobSpec {
  os?: "linux" | "macos" | "windows";
  arch?: "x64" | "arm64";
  cpus?: number;
  private: boolean;
  started: User;
  workspace?: Ws;
}
type Step =
  | { pick: number[] } // these jobs' picks run at once (each from its own workspace)
  | { otherFinishes: Mid } // a job from outside the model finishes
  | { drain: Ws } // the Router looks for free slots for its waiting jobs (its alarm)
  | { start: number } // the job starts on the machine it holds
  | { finish: number };
interface Scenario {
  name: string;
  order: RunnerKey[];
  jobs: JobSpec[];
  steps?: Step[];
  personal?: boolean; // w1 is a personal account
  status?: Partial<Record<Mid, Status>>;
  busy?: Partial<Record<Mid, number>>;
  m2Sharing?: "anyone" | "only_me";
  cond?: Partial<Record<Hosted, Cond>>;
}

const SCENARIOS: Scenario[] = [
  {
    name: "a machine with a free slot takes the job",
    order: ["machine", "blacksmith", "github"],
    jobs: [{ os: "linux", arch: "x64", cpus: 4, private: true, started: "u2" }],
  },
  {
    name: "the Mac's Linux VM takes its owner's arm64 job",
    order: ["machine", "blacksmith"],
    jobs: [{ os: "linux", arch: "arm64", cpus: 4, private: true, started: "u1" }],
  },
  {
    name: "an owner-only Mac refuses someone else's job",
    order: ["machine", "blacksmith"],
    jobs: [{ os: "linux", arch: "arm64", cpus: 2, private: true, started: "u2" }],
  },
  {
    name: "a public repo skips machines and Boat, and GitHub gives it a bigger runner",
    order: ["machine", "boat", "github", "blacksmith"],
    jobs: [{ os: "linux", cpus: 2, private: false, started: "u2" }],
  },
  {
    name: "a personal account skips Starsling",
    personal: true,
    order: ["starsling", "github"],
    jobs: [{ os: "linux", cpus: 2, private: true, started: "u2" }],
  },
  {
    name: "an unhealthy provider takes the job before it waits for a full machine",
    order: ["machine", "blacksmith", "github"],
    status: { m2: "offline" },
    busy: { m1: 2 },
    cond: { blacksmith: "Unhealthy" },
    jobs: [{ os: "linux", arch: "x64", cpus: 4, private: true, started: "u2" }],
  },
  {
    name: "an unhealthy provider goes before an earlier one that missed",
    order: ["boat", "blacksmith", "github"],
    cond: { boat: "Missed", blacksmith: "Unhealthy" },
    jobs: [{ os: "linux", cpus: 4, private: true, started: "u2" }],
  },
  {
    name: "a provider whose App isn't installed passes the job on",
    order: ["blacksmith", "boat"],
    cond: { blacksmith: "Blocked" },
    jobs: [{ os: "linux", cpus: 2, private: true, started: "u2" }],
  },
  {
    name: "a paused machine is skipped",
    order: ["machine", "github"],
    status: { m1: "paused", m2: "offline" },
    jobs: [{ os: "linux", arch: "x64", cpus: 2, private: true, started: "u2" }],
  },
  {
    name: "nothing can take the job, so the relay fails",
    order: ["machine", "github"],
    jobs: [{ os: "windows", cpus: 8, private: true, started: "u2" }],
  },
  {
    name: "a job waits for a full machine, then drains onto it",
    order: ["machine", "github"],
    status: { m2: "offline" },
    busy: { m1: 2 },
    jobs: [{ os: "linux", arch: "x64", cpus: 4, private: true, started: "u2" }],
    steps: [{ pick: [0] }, { otherFinishes: "m1" }, { drain: "w1" }, { start: 0 }, { finish: 0 }],
  },
  {
    name: "two workspaces race for one free slot",
    order: ["machine", "github"],
    status: { m2: "offline" },
    busy: { m1: 1 },
    jobs: [
      { os: "linux", arch: "x64", cpus: 4, private: true, started: "u2", workspace: "w1" },
      { os: "linux", arch: "x64", cpus: 4, private: true, started: "u2", workspace: "w2" },
    ],
    steps: [{ pick: [0, 1] }, { otherFinishes: "m1" }, { drain: "w1" }, { drain: "w2" }],
  },
  {
    name: "the job that waited first drains first",
    order: ["machine", "github"],
    status: { m2: "offline" },
    busy: { m1: 2 },
    jobs: [
      { os: "linux", arch: "x64", cpus: 4, private: true, started: "u2" },
      { os: "linux", arch: "x64", cpus: 4, private: true, started: "u2" },
    ],
    steps: [
      { pick: [0] },
      { pick: [1] },
      { otherFinishes: "m1" },
      { drain: "w1" },
      { otherFinishes: "m1" },
      { drain: "w1" },
    ],
  },
  ...randomScenarios(60, 20261130),
];

// Single picks over random shapes, repos, orders, machine states and provider conditions.
function randomScenarios(count: number, seed: number): Scenario[] {
  let s = seed;
  const rand = () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)]!;
  const out: Scenario[] = [];
  for (let i = 0; i < count; i++) {
    const keys: RunnerKey[] = ["machine", "github", ...HOSTED];
    const order = keys.filter(() => rand() < 0.75).toSorted(() => rand() - 0.5);
    if (!order.length) order.push("machine");
    const personal = rand() < 0.2;
    const os = pick([undefined, "linux", "linux", "macos", "windows"] as const);
    const arch = pick([undefined, "x64", "arm64"] as const);
    const cpus = pick([undefined, 2, 4, 8, 16]);
    const job: JobSpec = {
      ...(os && { os }),
      ...(arch && { arch }),
      ...(cpus && { cpus }),
      private: rand() < 0.8,
      started: pick(["u1", "u2"] as const),
    };
    if (!job.os && !job.arch && !job.cpus) job.os = "linux";
    const cond: Partial<Record<Hosted, Cond>> = {};
    for (const key of HOSTED)
      cond[key] = pick(
        key === "blacksmith" && !personal
          ? (["Ok", "Ok", "Blocked", "Missed", "Unhealthy"] as const)
          : (["Ok", "Ok", "Missed", "Unhealthy"] as const),
      );
    const busy = { m1: pick([0, 1, 2]), m2: pick([0, 1]) };
    out.push({
      name: `random ${i + 1}`,
      order,
      personal,
      jobs: [job],
      status: {
        m1: pick(["online", "online", "offline", "paused"]),
        m2: pick(["online", "offline"]),
      },
      busy,
      m2Sharing: pick(["anyone", "only_me"]),
      cond,
      steps: [
        { pick: [0] },
        ...(["m1", "m2"] as const).flatMap((m) =>
          Array.from({ length: busy[m] }, () => ({ otherFinishes: m })),
        ),
        { drain: "w1" },
      ],
    });
  }
  return out;
}

// ---------- Durable Object stand-ins ----------

// Storage like a Durable Object's, with blockConcurrencyWhile running one callback at a time.
function memoryState() {
  const data = new Map<string, unknown>();
  let lock = Promise.resolve();
  const storage = {
    get: async (key: string) => structuredClone(data.get(key)),
    put: async (key: string | Record<string, unknown>, value?: unknown) => {
      if (typeof key === "string") data.set(key, structuredClone(value));
      else for (const [k, v] of Object.entries(key)) data.set(k, structuredClone(v));
    },
    delete: async (keys: string | string[]) => {
      let deleted = false;
      for (const key of [keys].flat()) deleted = data.delete(key) || deleted;
      return deleted;
    },
    list: async ({ prefix = "", limit = Infinity }: { prefix?: string; limit?: number } = {}) =>
      new Map(
        [...data]
          .filter(([key]) => key.startsWith(prefix))
          .sort(([a], [b]) => a.localeCompare(b))
          .slice(0, limit)
          .map(([key, value]) => [key, structuredClone(value)]),
      ),
    getAlarm: async () => null,
    setAlarm: async () => {},
    deleteAlarm: async () => {},
    deleteAll: async () => data.clear(),
  };
  const blockConcurrencyWhile = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = lock.then(fn);
    lock = run.then(
      () => {},
      () => {},
    );
    return run;
  };
  return { data, ctx: { storage, blockConcurrencyWhile, getWebSockets: () => [] } };
}

// ---------- Running a scenario ----------

type Event =
  | { kind: "startPick"; j: number }
  | {
      kind: "hold";
      j: number;
      m: Mid;
      ws: Ws;
      granted: boolean;
      drain: boolean;
      holds: Record<Mid, string[]>;
    }
  | { kind: "walk"; j: number; pick: WalkedPick }
  | { kind: "routed"; j: number; runner: string | null; waited: boolean }
  | { kind: "start"; j: number; m: Mid }
  | { kind: "finish"; j: number; m: Mid }
  | { kind: "other"; m: Mid };

const runIdOf = (j: number) => 1000 + j;
const wsOf = (sc: Scenario, j: number): Ws => sc.jobs[j]!.workspace ?? "w1";
const jn = (j: number) => `j${j + 1}`;
const platformOf = (job: JobSpec): ShapePlatform => shapePlatform(job.os, job.arch);
const wantOf = (job: JobSpec) => job.cpus ?? 2;
const statusOf = (sc: Scenario, m: Mid): Status => sc.status?.[m] ?? "online";
const sharingOf = (sc: Scenario, m: Mid) => (m === "m1" ? "anyone" : (sc.m2Sharing ?? "only_me"));

async function run(sc: Scenario) {
  const env = await createTestEnv();
  const now = Date.now();
  const sql = [
    `insert into github_installation (id, account_id, account_login, account_type, created_at, updated_at) values (7, 10, 'acme', '${sc.personal ? "User" : "Organization"}', ?1, ?1)`,
    "insert into github_installation (id, account_id, account_login, account_type, created_at, updated_at) values (8, 11, 'beta', 'Organization', ?1, ?1)",
  ];
  const order = JSON.stringify({ steps: sc.order.map((key) => ({ key })) });
  for (const [ws, w] of Object.entries(WORKSPACES))
    sql.push(
      `insert into workspace (id, installation_id, name, slug, runner_order, created_at) values ('${ws}', ${w.installationId}, '${ws}', '${ws}', '${order}', ?1)`,
    );
  for (const u of Object.values(USERS)) {
    sql.push(
      `insert into user (id, name, email, email_verified, created_at, updated_at) values ('${u.id}', '${u.login}', '${u.login}@example.com', 1, ?1, ?1)`,
      `insert into account (id, account_id, provider_id, user_id, created_at, updated_at) values ('a-${u.id}', '${u.github}', 'github', '${u.id}', ?1, ?1)`,
    );
    for (const ws of Object.keys(WORKSPACES))
      sql.push(
        `insert into workspace_member (id, workspace_id, user_id, role, created_at) values ('${ws}-${u.id}', '${ws}', '${u.id}', 'member', ?1)`,
      );
  }
  for (const [m, spec] of Object.entries(MACHINES) as [Mid, (typeof MACHINES)[Mid]][]) {
    const vm = spec.vm;
    sql.push(
      `insert into machine (id, workspace_id, user_id, name, os, arch, cpu_cores, isolated_os, isolated_arch, vm_cpus, token_hash, source, sharing, paused_at, created_at, updated_at) values ('${m}', 'w1', '${spec.owner}', '${spec.name}', '${spec.host.os}', '${spec.host.arch}', ${spec.host.cpus}, ${vm ? `'${vm.os}'` : "null"}, ${vm ? `'${vm.arch}'` : "null"}, ${vm ? vm.cpus : "null"}, 'hash-${m}', 'connect', '${sharingOf(sc, m)}', ${statusOf(sc, m) === "paused" ? "?1" : "null"}, ?1, ?1)`,
    );
    for (const ws of Object.keys(WORKSPACES))
      sql.push(
        `insert into machine_workspace (machine_id, workspace_id, created_at) values ('${m}', '${ws}', ?1)`,
      );
  }
  for (const statement of sql) await env.DB.prepare(statement).bind(now).run();

  const events: Event[] = [];
  const current: Partial<Record<Ws, number>> = {};
  const waiting = new Map<string, number>(); // waiting route id -> job
  const routeIds = new Map<string, number>(); // machine route id -> job

  // Each machine: the real MachineLink, with its live status (normally its socket) set here. Calls
  // to one machine run one at a time, as a Durable Object's input gate keeps them.
  const busy: Record<Mid, number> = { m1: sc.busy?.m1 ?? 0, m2: sc.busy?.m2 ?? 0 };
  const running: Record<Mid, Set<number>> = { m1: new Set(), m2: new Set() };
  const links = {} as Record<
    Mid,
    { link: InstanceType<typeof MachineLink>; data: Map<string, unknown>; queue: Promise<unknown> }
  >;
  const holdsNow = () =>
    Object.fromEntries(
      (Object.keys(links) as Mid[]).map((m) => [
        m,
        [...links[m].data.keys()].filter((k) => k.startsWith("hold:")).map((k) => k.slice(5)),
      ]),
    ) as Record<Mid, string[]>;
  const fullEnv = { ...env } as Env;
  for (const m of ["m1", "m2"] as Mid[]) {
    const state = memoryState();
    const link = new MachineLink(state.ctx as never, fullEnv);
    link.status = async () => {
      const inUse = busy[m] + running[m].size;
      return {
        online: statusOf(sc, m) !== "offline",
        state: inUse > 0 ? "busy" : "idle",
        connectedAt: now,
        slots: MACHINES[m].slots,
        running: inUse,
      } as never;
    };
    links[m] = { link, data: state.data, queue: Promise.resolve() };
  }
  const serial = <T>(m: Mid, fn: () => Promise<T>): Promise<T> => {
    const next = links[m].queue.then(fn);
    links[m].queue = next.catch(() => {});
    return next;
  };
  Object.assign(fullEnv, {
    MACHINE_LINK: {
      getByName: (id: Mid) => ({
        status: () => links[id].link.status(),
        reserve: (want: { routeId: string; workspaceId: Ws }) =>
          serial(id, async () => {
            const granted = await links[id].link.reserve(want);
            const drained = waiting.get(want.routeId);
            const j = drained ?? current[want.workspaceId];
            if (j === undefined) throw new Error(`a hold for ${want.routeId} from no pick`);
            if (granted) routeIds.set(want.routeId, j);
            events.push({
              kind: "hold",
              j,
              m: id,
              ws: want.workspaceId,
              granted,
              drain: drained !== undefined,
              holds: holdsNow(),
            });
            return granted;
          }),
        dropHold: (routeId: string) => serial(id, () => links[id].link.dropHold(routeId)),
        run: async () => "sent",
        setWaiting: async () => {},
        spilled: async () => {},
      }),
    },
  });

  const routers = {} as Record<
    Ws,
    { router: InstanceType<typeof Router>; data: Map<string, unknown> }
  >;
  for (const ws of Object.keys(WORKSPACES) as Ws[]) {
    const state = memoryState();
    routers[ws] = { router: new Router(state.ctx as never, fullEnv), data: state.data };
  }

  // Provider conditions, set through the Router's own records.
  github.orgAppSlugs
    .mockReset()
    .mockResolvedValue(sc.cond?.blacksmith === "Blocked" ? [] : ["blacksmith-sh"]);
  github.userCanReadRepo.mockReset().mockResolvedValue(true);
  for (const key of HOSTED) {
    const cond = sc.cond?.[key] ?? "Ok";
    for (const ws of Object.keys(WORKSPACES) as Ws[]) {
      const { router } = routers[ws];
      if (cond === "Missed") await router.providerMissed(key, WORKSPACES[ws].repositoryId);
      if (cond === "Unhealthy")
        for (const [j, job] of sc.jobs.entries()) {
          if (wsOf(sc, j) !== ws) continue;
          const label = labelForShape(key, platformOf(job), wantOf(job), {
            runId: runIdOf(j),
            publicRepo: !job.private,
          });
          if (!label) continue;
          await router.updateHealth(
            Array.from({ length: TRIP_AFTER }, (_, k) => ({
              key,
              label,
              queuedAt: now - MISSED_AFTER_MS - (k + 1) * 1000,
              startedAt: null,
              missed: true,
            })),
            now,
          );
          expect((await router.unhealthy()).map((h) => h.label)).toContain(label);
        }
    }
  }

  const stop = watchWalks((pick) => {
    const runId = (pick.request as { runId?: number }).runId;
    const j = sc.jobs.findIndex((_, i) => runIdOf(i) === runId);
    if (j >= 0) events.push({ kind: "walk", j, pick });
  });
  try {
    for (const step of sc.steps ?? [{ pick: [0] }]) {
      if ("pick" in step) {
        await Promise.all(
          step.pick.map(async (j) => {
            const job = sc.jobs[j]!;
            const ws = wsOf(sc, j);
            const w = WORKSPACES[ws];
            const user = USERS[job.started];
            const actor = { id: user.github, login: user.login };
            const shape = {
              ...(job.os && { os: job.os }),
              ...(job.arch && { arch: job.arch }),
              ...(job.cpus && { cpus: job.cpus }),
            };
            // As the pick runner builds the Router's input (durable-objects/pick-runner.ts).
            const context = {
              repo: `${w.login}/app`,
              runId: runIdOf(j),
              runAttempt: 1,
              workflow: "CI",
              workflowPath: ".github/workflows/ci.yml",
              startedBy: actor,
              triggeredBy: actor,
              shape,
              ...relayInputs({}),
            };
            const auto = await autoPick(createDb(env.DB), {
              workspaceId: ws,
              repositoryId: w.repositoryId,
              context,
              relayJob: `relay-${j}`,
              private: job.private,
            });
            current[ws] = j;
            events.push({ kind: "startPick", j });
            const decision = await routers[ws].router.route({
              workspaceId: ws,
              installationId: w.installationId,
              repositoryId: w.repositoryId,
              repo: context.repo,
              runId: context.runId,
              ...relayInputs({ ...context, ...auto.inputs }),
              private: job.private,
              startedBy: actor,
              triggeredBy: actor,
              runAttempt: 1,
              retry: null,
              size: auto.size,
              first: auto.first,
              platform: auto.platform,
              cpus: job.cpus,
            });
            current[ws] = undefined;
            const waited = decision.runner !== null && Boolean(decision.waited);
            if (waited) waiting.set(decision.runner!.slice(3), j);
            events.push({ kind: "routed", j, runner: decision.runner, waited });
          }),
        );
      } else if ("otherFinishes" in step) {
        busy[step.otherFinishes]--;
        events.push({ kind: "other", m: step.otherFinishes });
      } else if ("drain" in step) {
        await routers[step.drain].router.alarm();
      } else if ("start" in step) {
        // As MachineLink.onJob does when the machine reports the job started.
        const j = step.start;
        const routeId = [...routeIds].find(([, job]) => job === j)![0];
        const m = (Object.keys(links) as Mid[]).find((id) =>
          links[id].data.has(`hold:${routeId}`),
        )!;
        await serial(m, () => links[m].link.dropHold(routeId));
        running[m].add(j);
        await routers[wsOf(sc, j)].router.release(routeId);
        events.push({ kind: "start", j, m });
      } else {
        const j = step.finish;
        const m = (Object.keys(running) as Mid[]).find((id) => running[id].has(j))!;
        running[m].delete(j);
        events.push({ kind: "finish", j, m });
      }
    }
  } finally {
    stop();
  }
  // Where each machine route sent its job: the machine itself or its VM.
  const placeOf = (j: number, m: Mid): Place => {
    const routeId = [...routeIds].find(([, job]) => job === j)?.[0];
    const route =
      routeId &&
      (routers[wsOf(sc, j)].data.get(`route:${routeId}`) as { isolated?: boolean } | undefined);
    return route && route.isolated ? MACHINES[m].vm! : MACHINES[m].host;
  };
  return { events, placeOf, routeIds, busy: { m1: sc.busy?.m1 ?? 0, m2: sc.busy?.m2 ?? 0 } };
}

// ---------- The trace, in the model's terms ----------

// What each provider sells, read from labelForShape: per platform, every size it answers with.
const PLATFORMS: ShapePlatform[] = [
  "linux",
  "arm",
  "macos",
  "macos-intel",
  "windows",
  "windows-arm",
];
function sizesSold(provider: string, platform: ShapePlatform, publicRepo: boolean) {
  const byLabel = new Map<string, number>();
  for (let vcpus = 1; vcpus <= 64; vcpus++) {
    const label = labelForShape(provider, platform, vcpus, { runId: 1, publicRepo });
    if (label) byLabel.set(label, vcpus);
  }
  return byLabel;
}
const catalog = (provider: string, publicRepo: boolean) =>
  PLATFORMS.flatMap((platform) =>
    [...sizesSold(provider, platform, publicRepo).values()].map(
      (size) => [platform, size] as const,
    ),
  );
const runnerSize = (provider: string, job: JobSpec, label: string) =>
  sizesSold(provider, platformOf(job), !job.private).get(label);

const NO_PLACE = { os: "none", arch: "none", cpus: 0 };
const outcome = (o: { kind: string; p?: string; size?: number; m?: string; place?: Place }) => ({
  kind: o.kind,
  p: o.p ?? "none",
  size: o.size ?? 0,
  m: o.m ?? "none",
  place: o.place ?? NO_PLACE,
});
const some = (key: string, value: unknown) => ({ [key]: value, "...": 0 });

// A skipped step's verdict in the model, and the condition the walk read for it.
function verdictOf(step: WalkedPick["walked"][number]): { v: string; cond?: Cond } {
  if (step.key === "machine") return { v: step.reason === "machine_full" ? "Full" : "Hard" };
  if (step.reason === "provider_unhealthy") return { v: "Unhealthy", cond: "Unhealthy" };
  if (step.reason === "provider_no_access" && step.access?.cause === "missed")
    return { v: "Missed", cond: "Missed" };
  if (
    [
      "provider_no_access",
      "minutes_limit",
      "minutes_runway",
      "spend_limit",
      "start_limit",
      "provider_held",
    ].includes(step.reason)
  )
    return { v: "Hard", cond: "Blocked" };
  return { v: "Hard" };
}

function traceOf(sc: Scenario, result: Awaited<ReturnType<typeof run>>) {
  const { events, placeOf } = result;
  const lines: object[] = [];
  const obs = (action: string, params: unknown[], state: object) =>
    lines.push({ action, params, state });
  const verdicts = sc.jobs.map(() => [] as { p: string; v: string }[]);
  const tried = sc.jobs.map(() => [] as Mid[]);
  const conds = sc.jobs.map(() => ({}) as Record<string, Cond>);
  const done = sc.jobs.map(() => new Set<string>()); // steps of each job already in the trace
  const machineStarted = sc.jobs.map(() => false);
  const holds: Record<Mid, string[]> = { m1: [], m2: [] };
  const running: Record<Mid, string[]> = { m1: [], m2: [] };
  const busy = { ...result.busy };
  const line: Record<Ws, string[]> = { w1: [], w2: [] };
  const holdsByJob = (byRoute: Record<Mid, string[]>) =>
    Object.fromEntries(
      (Object.keys(byRoute) as Mid[]).map((m) => [
        m,
        byRoute[m]
          .filter((routeId) => result.routeIds.has(routeId))
          .map((routeId) => jn(result.routeIds.get(routeId)!))
          .sort(),
      ]),
    ) as Record<Mid, string[]>;
  const walkOf = (j: number) =>
    (events.find((e) => e.kind === "walk" && e.j === j) as { pick: WalkedPick } | undefined)?.pick;
  const machineAt = sc.order.indexOf("machine");

  // A Walk observation for each skipped step not traced yet whose place in the order passes `include`.
  const walkSkipped = (j: number, walk: WalkedPick, include: (index: number) => boolean) => {
    for (const step of walk.walked) {
      if (
        step.key === "machine" ||
        done[j].has(step.key) ||
        !include(sc.order.indexOf(step.key as RunnerKey))
      )
        continue;
      done[j].add(step.key);
      const { v, cond } = verdictOf(step);
      verdicts[j].push({ p: step.key, v });
      if (cond) conds[j][step.key] = cond;
      obs("Walk", [jn(j)], {
        verdicts: some(jn(j), [...verdicts[j]]),
        ...(cond && { cond: some(jn(j), some(step.key, cond)) }),
      });
    }
  };
  const toHold = (j: number) => {
    const walk = walkOf(j)!;
    walkSkipped(j, walk, (i) => i < machineAt);
    machineStarted[j] = true;
    done[j].add("machine");
    obs("Walk", [jn(j)], { pc: some(jn(j), "hold") });
  };

  for (const e of events) {
    const j = "j" in e ? e.j : -1;
    if (e.kind === "startPick") obs("StartPick", [jn(j)], { pc: some(jn(j), "walk") });
    else if (e.kind === "hold" && e.drain) {
      if (!e.granted) continue; // a drain that found no slot changes nothing in the model
      Object.assign(holds, holdsByJob(e.holds));
      line[e.ws] = line[e.ws].filter((x) => x !== jn(j));
      obs("Drain", [e.ws, e.m], {
        outcome: some(
          jn(j),
          outcome({ kind: "machine", p: "machine", m: e.m, place: placeOf(j, e.m) }),
        ),
        holds: { ...holds },
        line: { ...line },
        life: some(jn(j), "held"),
      });
    } else if (e.kind === "hold") {
      if (!machineStarted[j]) toHold(j);
      Object.assign(holds, holdsByJob(e.holds));
      if (e.granted)
        obs("TryHold", [jn(j), e.m], {
          holds: { ...holds },
          pc: some(jn(j), "answered"),
          life: some(jn(j), "held"),
          outcome: some(
            jn(j),
            outcome({ kind: "machine", p: "machine", m: e.m, place: placeOf(j, e.m) }),
          ),
        });
      else {
        tried[j].push(e.m);
        obs("TryHold", [jn(j), e.m], {
          holds: { ...holds },
          tried: some(jn(j), [...tried[j]].sort()),
        });
      }
    } else if (e.kind === "routed") {
      const walk = walkOf(j);
      if (!walk) throw new Error(`${jn(j)} was routed without a walk`);
      walkSkipped(j, walk, (i) => i < machineAt || machineAt < 0);
      const machine = walk.walked.find((step) => step.key === "machine");
      if (machine && machine.reason === "machine_full") {
        if (!machineStarted[j]) toHold(j);
        // Machines the Router's own view already counted as full: it refused them without asking.
        const full = ((machine as { full?: { machine: string }[] }).full ?? [])
          .map((f) => (Object.keys(MACHINES) as Mid[]).find((m) => MACHINES[m].name === f.machine)!)
          .filter((m) => !tried[j].includes(m));
        for (const m of full) {
          tried[j].push(m);
          obs("TryHold", [jn(j), m], { tried: some(jn(j), [...tried[j]].sort()) });
        }
        verdicts[j].push({ p: "machine", v: "Full" });
        obs("NoneFree", [jn(j)], {
          verdicts: some(jn(j), [...verdicts[j]]),
          pc: some(jn(j), "walk"),
        });
      } else if (machine && !machineStarted[j]) {
        done[j].add("machine");
        verdicts[j].push({ p: "machine", v: "Hard" });
        obs("Walk", [jn(j)], { verdicts: some(jn(j), [...verdicts[j]]) });
      } else if (machine)
        throw new Error(`${jn(j)}'s machine step tried a hold and still says ${machine.reason}`);
      walkSkipped(j, walk, () => true);
      const answered = walk.decision;
      if (answered.step === "machine") continue; // its TryHold answered it
      const job = sc.jobs[j]!;
      if (answered.runner !== null) {
        const p = answered.step as Priced;
        const size = runnerSize(p, job, answered.runner);
        const o = some(jn(j), outcome({ kind: "hosted", p, size }));
        if (walk.walked.some((step) => step.key === p))
          obs("Decide", [jn(j)], { outcome: o, pc: some(jn(j), "answered") });
        else
          obs("Walk", [jn(j)], {
            outcome: o,
            pc: some(jn(j), "answered"),
            cond: some(jn(j), some(p, "Ok")),
          });
      } else if (e.waited) {
        line[wsOf(sc, j)] = [...line[wsOf(sc, j)], jn(j)];
        obs("Decide", [jn(j)], {
          outcome: some(jn(j), outcome({ kind: "waiting" })),
          line: { ...line },
        });
      } else
        obs("Decide", [jn(j)], {
          outcome: some(jn(j), outcome({ kind: "failed" })),
          pc: some(jn(j), "answered"),
        });
    } else if (e.kind === "start") {
      holds[e.m] = holds[e.m].filter((x) => x !== jn(j));
      running[e.m] = [...running[e.m], jn(j)].sort();
      obs("Start", [jn(j)], {
        holds: { ...holds },
        running: { ...running },
        life: some(jn(j), "running"),
      });
    } else if (e.kind === "finish") {
      running[e.m] = running[e.m].filter((x) => x !== jn(j));
      obs("Finish", [jn(j)], { running: { ...running }, life: some(jn(j), "done") });
    } else if (e.kind === "other") {
      busy[e.m]--;
      obs("OtherFinishes", [e.m], { busy: { ...busy } });
    }
  }
  const first = {
    state: {
      order: sc.order,
      status: { m1: statusOf(sc, "m1"), m2: statusOf(sc, "m2") },
      busy: result.busy,
    },
  };
  return [first, ...lines];
}

// ---------- The scenario's MC module ----------

const tla = (v: unknown): string => {
  if (typeof v === "string") return JSON.stringify(v);
  if (typeof v === "number") return String(v);
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  if (Array.isArray(v)) return `<<${v.map(tla).join(", ")}>>`;
  return `[${Object.entries(v as object)
    .map(([k, x]) => `${k} |-> ${tla(x)}`)
    .join(", ")}]`;
};
const set = (xs: unknown[]) => `{${xs.map(tla).join(", ")}}`;
const fn = (domain: string[], value: (k: string) => string) =>
  domain.length
    ? `[x \\in ${set(domain)} |-> CASE ${domain.map((k) => `x = ${tla(k)} -> ${value(k)}`).join("\n    [] ")}]`
    : "[x \\in {} |-> {}]";

function mcModule(sc: Scenario) {
  const jobs = sc.jobs.map((_, j) => jn(j));
  const priced = PRICED as readonly string[];
  const publicDiffers = priced.filter(
    (p) => JSON.stringify(catalog(p, true)) !== JSON.stringify(catalog(p, false)),
  );
  const record = (j: number) => {
    const job = sc.jobs[j]!;
    return tla({
      os: job.os ?? "none",
      arch: job.arch ?? "none",
      cpus: job.cpus ?? 0,
      private: job.private,
      personal: Boolean(sc.personal) && wsOf(sc, j) === "w1",
      started: job.started,
      triggered: job.started,
      rerun: false,
    });
  };
  const module = `---- MODULE MCConform ----
EXTENDS RunnerPick
MCHosted == ${set([...HOSTED])}
MCOrderChoices == {${tla(sc.order)}}
MCCatalog == ${fn([...priced], (p) => set(catalog(p, false)))}
MCPublicCatalog == ${fn(publicDiffers, (p) => set(catalog(p, true)))}
MCSkipsPublic == ${set(HOSTED.filter((k) => (SKIPS_PUBLIC_REPOS as readonly string[]).includes(k)))}
MCSkipsPersonal == ${set(HOSTED.filter((k) => (SKIPS_PERSONAL_ACCOUNTS as readonly string[]).includes(k)))}
MCMachines == {"m1", "m2"}
MCPlaces == ${fn(["m1", "m2"], (m) => set(places(m as Mid)))}
MCSlots == ${fn(["m1", "m2"], (m) => tla(MACHINES[m as Mid].slots))}
MCSharing == ${fn(["m1", "m2"], (m) => tla(sharingOf(sc, m as Mid)))}
MCOwner == ${fn(["m1", "m2"], (m) => tla(MACHINES[m as Mid].owner))}
MCUsers == {"u1", "u2"}
MCWorkspaces == {"w1", "w2"}
MCJobs == ${set(jobs)}
MCJobWorkspace == ${fn(jobs, (j) => tla(wsOf(sc, Number(j.slice(1)) - 1)))}
MCJobChoices == ${fn(jobs, (j) => `{${record(Number(j.slice(1)) - 1)}}`)}
MCStatusChoices == ${fn(["m1", "m2"], (m) => set([statusOf(sc, m as Mid)]))}
MCBusyChoices == ${fn(["m1", "m2"], (m) => set([sc.busy?.[m as Mid] ?? 0]))}
====
`;
  const constants = [
    "Hosted",
    "OrderChoices",
    "Catalog",
    "PublicCatalog",
    "SkipsPublic",
    "SkipsPersonal",
    "Machines",
    "Places",
    "Slots",
    "Sharing",
    "Owner",
    "Users",
    "Workspaces",
    "Jobs",
    "JobWorkspace",
    "JobChoices",
    "StatusChoices",
    "BusyChoices",
  ];
  const config = `INIT Init
NEXT Next
CONSTANTS
${constants.map((c) => `  ${c} <- MC${c}`).join("\n")}
  Conditions = {"Ok", "Blocked", "Missed", "Unhealthy"}
  EnvMoves = FALSE
  LateStart = FALSE
  Mutation = "none"
INVARIANTS
  TypeOK RightPlatform SmallestThatFits EnoughCpus NeverTooSmall OnlyInOrder FirstFit
  HardIsFinal SoftOnlyAsLastResort FailOnlyWhenNothing PublicNeverOnMachines SharingRespected
  NoOverbooking
`;
  return { module, config };
}

function conform(sc: Scenario, trace: object[]) {
  const { module, config } = mcModule(sc);
  return everystate.conform({
    root: "MCConform",
    modules: { RunnerPick: spec, MCConform: module },
    config,
    trace: trace as never,
  });
}

// A failure says which observation the model refused, what it allowed instead, and the trace.
function explain(result: ReturnType<typeof conform>, trace: object[]) {
  return JSON.stringify(
    {
      status: result.status,
      name: result.name,
      message: result.message,
      failed: result.failed?.observation,
      before: result.before,
      nearest: result.nearest,
      hints: result.hints,
      trace,
    },
    null,
    1,
  );
}

// ---------- Tests ----------

beforeAll(async () => {
  await everystate.init();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the Router's picks are runs RunnerPick.tla allows", () => {
  test.each(SCENARIOS.map((sc) => [sc.name, sc] as const))("%s", async (_, sc) => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const result = await run(sc);
    const trace = traceOf(sc, result);
    const verdict = conform(sc, trace);
    if (process.env.RUNNER_PICK_TRACES)
      appendFileSync(
        process.env.RUNNER_PICK_TRACES,
        `### ${sc.name}: ${verdict.status} ${verdict.matched}/${verdict.observations}\n${trace.map((l) => JSON.stringify(l)).join("\n")}\n`,
      );
    expect(verdict.status, explain(verdict, trace)).toBe("conforms");
  });
});

describe("conformance catches a run the model doesn't allow", () => {
  test("a trace that sends the job past a provider that fit is refused", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    const sc = SCENARIOS[0]!;
    const trace = traceOf(sc, await run(sc));
    // The real run took m1. Claim it went to Blacksmith instead, after the machine step.
    const tampered = trace.map((line) =>
      (line as { action?: string }).action === "TryHold"
        ? {
            action: "Walk",
            params: ["j1"],
            state: { outcome: some("j1", outcome({ kind: "hosted", p: "blacksmith", size: 4 })) },
          }
        : line,
    );
    expect(conform(sc, tampered).status).toBe("mismatch");
  });
});
