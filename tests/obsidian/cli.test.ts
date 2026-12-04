// The plugin's commands at the Obsidian CLI, wired through the real `onload` against the kit mock (`runCli` stands in for the CLI).
// Crews, runs and notes are invented. What only the real CLI can show is not claimed here.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { App, PluginManifest } from "obsidian";
import { makeFakeApp, Notice, runCli } from "../__mocks__/obsidian";
import VaultCrewsPlugin from "../../src/main";
import { crewsCliActions } from "../../src/obsidian/cli";
import { registerCliActions } from "../../src/vendor/kit-obsidian/cli-actions";
import { validateCliEnvelope, validateCliStatus } from "../../src/vendor/kit/cli-contract";
import { fnv1a } from "../../src/core/collectors";
import { setLang } from "../../src/vendor/kit/i18n";
import { InMemoryVaultPort } from "../helpers/in-memory-vault";
import { FakeSnapshotStore } from "../helpers/fake-snapshot";

const MANIFEST: PluginManifest = { id: "vault-crews", name: "Vault Crews", version: "9.9.9", minAppVersion: "1.7.2", author: "Test", description: "Test" };
const COMMANDS = ["vault-crews:status", "vault-crews:list-crews", "vault-crews:last-run", "vault-crews:undo", "vault-crews:abort"];
const ACTIONS = COMMANDS.slice(1);
const RUN = "r-demo";
const LOG = `_crews/runs/${RUN}/run.md`;

interface Inner {
  vault: InMemoryVaultPort;
  snapshot: FakeSnapshotStore;
  lastRuns: Record<string, unknown>;
  teamCache: unknown[];
  strayCount: number;
  crewsListed: Promise<void>;
  queue: {
    deps: { execute(job: unknown, signal: AbortSignal): Promise<unknown> };
    startNow(request: { crewId: string; caller: string; notes: string[] }): unknown;
    submit(request: { crewId: string; caller: string; notes: string[] }): unknown;
    hold(): (() => void) | null;
    status(): { running: unknown; queued: number };
  };
  cliHandlers: Record<string, unknown>;
}

async function start(): Promise<Inner> {
  const plugin = new VaultCrewsPlugin(makeFakeApp() as App, MANIFEST);
  await plugin.onload();
  const p = plugin as unknown as Inner;
  await p.crewsListed;
  // Let the background init finish before the crew list is replaced.
  await new Promise((resolve) => { setTimeout(resolve, 0); });
  p.vault = new InMemoryVaultPort();
  p.snapshot = new FakeSnapshotStore();
  p.teamCache = [
    { id: "tidy", name: "Tidy notes", description: "Sorts the inbox.", valid: true, acceptsNotes: true, writeScope: ["Inbox/**", "Done/**"], review: false, problem: null, intervalMinutes: null, agents: [] },
    { id: "broken", name: "broken", description: "", valid: false, acceptsNotes: false, writeScope: [], review: false, problem: "x", intervalMinutes: null, agents: [] },
  ];
  return p;
}

/** A run that changed one note, created one and moved one, with its snapshot. */
async function withRun(p: Inner, over: Record<string, unknown> = {}): Promise<void> {
  p.lastRuns = { tidy: { status: "ok", when: Date.UTC(2026, 0, 2, 3, 4), runId: RUN, undoable: true, writes: 3, durationS: 7, errorKind: null, ...over } };
  await p.vault.create(LOG, "# run");
  await p.vault.create("Inbox/changed.md", "NEW");
  await p.vault.create("Inbox/made.md", "MADE");
  await p.vault.create("Done/moved.md", "MOVED");
  p.snapshot.blobs.set(`${RUN}/0.snapshot`, "OLD");
  p.snapshot.manifests.set(RUN, {
    runId: RUN, teamId: "tidy", createdAt: 1,
    entries: [
      { path: "Inbox/changed.md", existedBefore: true, preHash: fnv1a("OLD"), postHash: fnv1a("NEW"), blob: "0.snapshot" },
      { path: "Inbox/made.md", existedBefore: false, preHash: null, postHash: fnv1a("MADE"), blob: null },
      { path: "Done/moved.md", movedFrom: "Inbox/moved.md", existedBefore: true, preHash: null, postHash: fnv1a("MOVED"), blob: null },
    ],
  });
}

async function ask(p: unknown, command: string, params: Record<string, string> = {}): Promise<Record<string, any>> {
  const out = await runCli(p, command, { ...params, format: "json" });
  const parsed = JSON.parse(out) as Record<string, any>;
  expect(validateCliEnvelope(parsed), out).toEqual([]);
  return parsed;
}

const snapshotOf = async (v: InMemoryVaultPort): Promise<Record<string, string>> => {
  const out: Record<string, string> = {};
  for (const path of [LOG, "Inbox/changed.md", "Inbox/made.md", "Done/moved.md", "Inbox/moved.md"]) if (await v.exists(path)) out[path] = await v.read(path);
  return out;
};

beforeEach(() => { setLang("en"); Notice.instances.length = 0; });
afterEach(() => { setLang("en"); });

describe("CLI wiring", () => {
  it("onload registers status and the actions", async () => {
    const p = await start();
    expect(Object.keys(p.cliHandlers)).toEqual(COMMANDS);
  });

  it("the descriptions have no defects", () => {
    const plugin = new VaultCrewsPlugin(makeFakeApp() as App, MANIFEST);
    const registered = registerCliActions(plugin, crewsCliActions({} as never), { state: () => ({}) });
    expect(registered).toEqual({ available: true, commands: COMMANDS, defects: [] });
  });

  it("status is a valid status answer that shows switches and counts, and no endpoint", async () => {
    const p = await start();
    await withRun(p);
    const status = await ask(p, "vault-crews:status");
    expect(validateCliStatus(status)).toEqual([]);
    expect(status.data.state).toMatchObject({
      crew_folder: "_crews", crews_listed: true, crews_valid: 1, crews_invalid: 1, run_active: false, runs_queued: 0,
      last_run_crew: "tidy", last_run_status: "ok", last_run_when: "2026-01-02T03:04:00.000Z", last_run_writes: 3,
      last_run_undoable: true, undo_write_scope: "Inbox/**, Done/**",
    });
    expect(JSON.stringify(status)).not.toMatch(/localhost|1234|8080/);
  });

  it("status without any run shows empty values", async () => {
    const p = await start();
    const status = await ask(p, "vault-crews:status");
    expect(validateCliStatus(status)).toEqual([]);
    expect(status.data.state).toMatchObject({ last_run_crew: "", last_run_when: "", last_run_undoable: false, undo_write_scope: "" });
  });

  it.each(ACTIONS)("%s refuses an unknown parameter as usage", async (command) => {
    const p = await start();
    const answer = await ask(p, command, { bogus: "1" });
    expect(answer).toMatchObject({ ok: false, error: { code: "usage" } });
  });

  it.each(ACTIONS)("%s refuses vault= behind the command and a scope it does not take", async (command) => {
    const p = await start();
    expect(await ask(p, command, { vault: "elsewhere" })).toMatchObject({ ok: false, error: { code: "usage" } });
    expect(await ask(p, command, { path: "Inbox/a.md" })).toMatchObject({ ok: false, error: { code: "usage" } });
  });
});

describe("vault-crews:list-crews", () => {
  it("lists the crews with their traits and writes nothing", async () => {
    const p = await start();
    p.strayCount = 1;
    const answer = await ask(p, "vault-crews:list-crews");
    expect(answer).toMatchObject({ ok: true, effect: "none", paths: [], data: { crew_folder: "_crews", stray_crew_files: 1 } });
    expect(answer.data.crews).toEqual([
      { id: "tidy", name: "Tidy notes", description: "Sorts the inbox.", valid: true, accepts_notes: true, write_scope: ["Inbox/**", "Done/**"] },
      { id: "broken", name: "broken", description: "", valid: false, accepts_notes: false, write_scope: [] },
    ]);
    const text = await runCli(p, "vault-crews:list-crews", {});
    expect(text).toContain("2 crews in the crew folder _crews (1 with an error in the crew file).");
    expect(text).toContain("tidy: writes to Inbox/**, Done/**; accepts notes");
    expect(text).toContain("not loaded");
  });

  it("an empty list is an ordinary answer", async () => {
    const p = await start();
    p.teamCache = [];
    expect(await ask(p, "vault-crews:list-crews")).toMatchObject({ ok: true, data: { crews: [] } });
  });
});

describe("vault-crews:last-run", () => {
  it("answers without a run", async () => {
    const p = await start();
    expect(await ask(p, "vault-crews:last-run")).toMatchObject({ ok: true, effect: "none", data: { run: null } });
  });

  it("shows the last run with its log", async () => {
    const p = await start();
    await withRun(p, { status: "failed", errorKind: "io" });
    const answer = await ask(p, "vault-crews:last-run");
    expect(answer.data.run).toMatchObject({ crew_id: "tidy", crew_name: "Tidy notes", status: "failed", run_id: RUN, writes: 3, duration_s: 7, error_kind: "io", undoable: true, log: LOG });
    expect(typeof answer.data.run.error).toBe("string");
    expect(answer.data.run.error).not.toBe("io");
  });

  it("says so when the log is gone", async () => {
    const p = await start();
    await withRun(p);
    await p.vault.trash(LOG);
    expect((await ask(p, "vault-crews:last-run")).data.run.log).toBeNull();
    expect(await runCli(p, "vault-crews:last-run", {})).toContain("not there any more");
  });
});

describe("vault-crews:undo", () => {
  const PATHS = ["Done/moved.md", "Inbox/moved.md", "Inbox/changed.md", "Inbox/made.md", LOG];

  it("the dry run plans what the app would do and writes nothing", async () => {
    const p = await start();
    await withRun(p);
    const before = await snapshotOf(p.vault);
    const answer = await ask(p, "vault-crews:undo", { "dry-run": "true" });
    expect(answer).toMatchObject({ ok: true, dry_run: true, effect: "none", planned: { effect: "deleted", paths: PATHS } });
    expect(answer.data).toMatchObject({ run_id: RUN, crew_id: "tidy", moves: [{ from: "Done/moved.md", to: "Inbox/moved.md" }], restores: ["Inbox/changed.md"], deletes: ["Inbox/made.md"], cannot_restore: [] });
    expect(await snapshotOf(p.vault)).toEqual(before);
    expect(p.snapshot.manifests.has(RUN)).toBe(true);
  });

  it("a real call answers needs-review with the plan and writes nothing", async () => {
    const p = await start();
    await withRun(p);
    const before = await snapshotOf(p.vault);
    const answer = await ask(p, "vault-crews:undo");
    expect(answer).toMatchObject({ ok: false, error: { code: "needs-review" }, data: { planned: { effect: "deleted", paths: PATHS } } });
    expect(await snapshotOf(p.vault)).toEqual(before);
    expect(p.snapshot.manifests.has(RUN)).toBe(true);
    expect((p.lastRuns.tidy as { undoable: boolean }).undoable).toBe(true);
  });

  it("names what changed since the run, and plans changed when nothing goes to the trash", async () => {
    const p = await start();
    await withRun(p);
    await p.vault.modify("Inbox/changed.md", "EDITED BY HAND");
    await p.vault.trash("Inbox/made.md");
    const answer = await ask(p, "vault-crews:undo", { "dry-run": "true" });
    expect(answer.planned.effect).toBe("changed");
    expect(answer.planned.paths).not.toContain("Inbox/made.md");
    expect(answer.data.changed_since_run).toEqual(["Inbox/changed.md", "Inbox/made.md"]);
  });

  it("leaves the log out and asks for a review where an entry cannot be restored", async () => {
    const p = await start();
    await withRun(p);
    await p.vault.create("Inbox/moved.md", "SOMETHING ELSE");
    const manifest = p.snapshot.manifests.get(RUN)!;
    manifest.entries = [{ ...manifest.entries[2]!, blob: "0.snapshot" }];
    const dry = await ask(p, "vault-crews:undo", { "dry-run": "true" });
    expect(dry).toMatchObject({ ok: true, planned: { effect: "unchanged", paths: [] }, needs_review: ["Done/moved.md"] });
    expect(await ask(p, "vault-crews:undo")).toMatchObject({ ok: false, error: { code: "needs-review" } });
  });

  it("nothing to undo is unchanged", async () => {
    const p = await start();
    expect(await ask(p, "vault-crews:undo")).toMatchObject({ ok: true, effect: "unchanged" });
    await withRun(p, { undoable: false });
    expect(await ask(p, "vault-crews:undo")).toMatchObject({ ok: true, effect: "unchanged" });
    await withRun2(p);
    expect(await ask(p, "vault-crews:undo", { "dry-run": "true" })).toMatchObject({ ok: true, planned: { effect: "unchanged" } });
  });

  async function withRun2(p: Inner): Promise<void> {
    (p.lastRuns.tidy as { undoable: boolean }).undoable = true;
    p.snapshot.manifests.delete(RUN);
  }

  it("is refused while a run or an undo is under way", async () => {
    const p = await start();
    await withRun(p);
    const release = p.queue.hold();
    expect(await ask(p, "vault-crews:undo", { "dry-run": "true" })).toMatchObject({ ok: false, error: { code: "refused" } });
    expect(await ask(p, "vault-crews:undo")).toMatchObject({ ok: false, error: { code: "refused" } });
    release?.();
  });

  it("a snapshot that cannot be read is failed", async () => {
    const p = await start();
    await withRun(p);
    p.snapshot.readBlob = async () => { throw new Error("blob gone"); };
    expect(await ask(p, "vault-crews:undo", { "dry-run": "true" })).toMatchObject({ ok: false, error: { code: "failed" } });
  });
});

describe("vault-crews:abort", () => {
  async function running(): Promise<{ p: Inner; signals: AbortSignal[] }> {
    const p = await start();
    const signals: AbortSignal[] = [];
    p.queue.deps.execute = (_job, signal) => { signals.push(signal); return new Promise(() => {}); };
    p.queue.startNow({ crewId: "tidy", caller: "test", notes: [] });
    p.queue.submit({ crewId: "broken", caller: "test", notes: [] });
    return { p, signals };
  }

  it("is unchanged when no run is under way, without a notice", async () => {
    const p = await start();
    expect(await ask(p, "vault-crews:abort")).toMatchObject({ ok: true, effect: "unchanged", data: { running: null } });
    expect(await ask(p, "vault-crews:abort", { "dry-run": "true" })).toMatchObject({ ok: true, planned: { effect: "unchanged" } });
    expect(Notice.instances).toHaveLength(0);
  });

  it("the dry run names the run and leaves it going", async () => {
    const { p, signals } = await running();
    const answer = await ask(p, "vault-crews:abort", { "dry-run": "true" });
    expect(answer).toMatchObject({ ok: true, dry_run: true, state_only: true, planned: { effect: "changed", paths: [] }, data: { running: { crew_id: "tidy" }, queued: 1 } });
    expect(signals[0]?.aborted).toBe(false);
  });

  it("cancels the run that is under way and names where its log goes", async () => {
    const { p, signals } = await running();
    const status = await ask(p, "vault-crews:status");
    expect(status.data.state).toMatchObject({ run_active: true, run_crew: "tidy", runs_queued: 1 });
    const answer = await ask(p, "vault-crews:abort");
    expect(answer).toMatchObject({ ok: true, effect: "changed", paths: [], state_only: true, data: { running: { crew_id: "tidy" }, writes_to: { place: "_crews" } } });
    expect(signals[0]?.aborted).toBe(true);
  });
});
