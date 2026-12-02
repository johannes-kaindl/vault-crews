// RunPanelView: dünne Render-Schicht über dem ViewModel (panel-view-model.test.ts deckt
// die Entscheidungslogik ab). Hier: DOM-Struktur + Verdrahtung der Klicks an den
// PanelHost, Tab-Navigation, Statuszeile. Fake-Host über `as unknown as T` (Konvention
// aus settings.test.ts).
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeFakeApp } from "../__mocks__/obsidian";
import type { WorkspaceLeaf } from "obsidian";
import { registerI18n } from "../../src/i18n/strings";
import { setLang } from "../../src/vendor/kit/i18n";
import { RunPanelView, VIEW_TYPE_CREWS, type PanelHost, type PanelTeam, type RunSummary } from "../../src/obsidian/panel";
import { MAX_LIVE_CHARS } from "../../src/obsidian/panel-view-model";
import type { RunEvent } from "../../src/core/ports";
import type { RunResult } from "../../src/core/types";

beforeEach(() => {
  registerI18n();
  setLang("en");
});
afterEach(() => {
  setLang("en");
});

function makeHost(overrides: Partial<PanelHost> = {}): PanelHost {
  return {
    getTeams: vi.fn().mockReturnValue([]),
    runCrew: vi.fn(),
    abortCurrentRun: vi.fn(),
    undoLastRun: vi.fn(),
    openLog: vi.fn(),
    installExamples: vi.fn(),
    getLastRunSummary: vi.fn().mockReturnValue(null),
    openCrewLog: vi.fn(),
    getStrayCrewCount: vi.fn().mockReturnValue(0),
    openSettings: vi.fn(),
    getQueuedCount: vi.fn().mockReturnValue(0),
    ...overrides,
  };
}

function makeLeaf(): WorkspaceLeaf {
  return { app: makeFakeApp() } as unknown as WorkspaceLeaf;
}

/** Rekursive Suche über den Fake-El-Baum (kein querySelectorAll im Mock, PROF-OBS-08). */
function findAll(el: HTMLElement, pred: (e: HTMLElement) => boolean, out: HTMLElement[] = []): HTMLElement[] {
  if (pred(el)) out.push(el);
  for (const c of Array.from(el.children) as HTMLElement[]) findAll(c, pred, out);
  return out;
}
const buttons = (el: HTMLElement, text: string): HTMLElement[] =>
  findAll(el, (e) => e.tagName === "BUTTON" && e.textContent === text);
/** Tab-Knopf des Kit-Hubs mit gegebenem Label (`okit-hub-tab`, ARIA-Rolle `tab`). */
const hubTab = (view: RunPanelView, label: string): HTMLElement => {
  const [tab] = findAll(view.contentEl, (e) => e.hasClass("okit-hub-tab") && e.textContent === label);
  if (!tab) throw new Error(`kein Hub-Tab „${label}"`);
  return tab;
};
/** Container eines Tabs (`role=tabpanel`, `data-tab`) — Text-Assertions scopen darauf. */
const hubPanel = (view: RunPanelView, id: string): HTMLElement => {
  const [panel] = findAll(view.contentEl, (e) => e.hasClass("okit-hub-panel") && e.getAttribute("data-tab") === id);
  if (!panel) throw new Error(`kein Hub-Panel „${id}"`);
  return panel;
};
/** Erstes Element mit gegebener Klasse (Ersatz für querySelector, das der Mock nicht hat). */
const byClass = (el: HTMLElement, cls: string): HTMLElement | undefined =>
  findAll(el, (e) => e.hasClass(cls))[0];

function driveEvents(view: RunPanelView, events: RunEvent[]): void {
  for (const e of events) view.handleEvent(e);
}

/** Default-View mit Fake-Host für die Live-Streaming-Tests (kein Sonderfall nötig,
 *  da diese Tests nur `handleEvent` treiben und `contentEl` inspizieren). */
function makeView(): RunPanelView {
  return new RunPanelView(makeLeaf(), makeHost());
}

const okResult = (o: Partial<RunResult> = {}): RunResult => ({
  runId: "r1", status: "ok", undoable: true, writes: 1, durationS: 12, errorTask: null, errorKind: null, alwaysOnThinker: false, ...o,
});

describe("RunPanelView — identity & shell", () => {
  it("exposes the fixed view type, a display text and an icon", () => {
    const view = new RunPanelView(makeLeaf(), makeHost());
    expect(view.getViewType()).toBe(VIEW_TYPE_CREWS);
    expect(VIEW_TYPE_CREWS).toBe("vault-crews-panel");
    expect(view.getDisplayText().length).toBeGreaterThan(0);
    expect(view.getIcon().length).toBeGreaterThan(0);
  });

  it("renders a Crews and a History tab as Kit hub tabs (tablist/tab roles, icon + label)", async () => {
    const view = new RunPanelView(makeLeaf(), makeHost());
    await view.onOpen();
    const tabs = findAll(view.contentEl, (e) => e.hasClass("okit-hub-tab"));
    expect(tabs.map((t) => t.textContent)).toEqual(["Crews", "History"]);
    expect(tabs.map((t) => t.getAttribute("role"))).toEqual(["tab", "tab"]);
    expect(tabs.map((t) => t.getAttribute("aria-selected"))).toEqual(["true", "false"]);
    expect(findAll(view.contentEl, (e) => e.hasClass("okit-hub-tab-icon"))).toHaveLength(2);
    expect(findAll(view.contentEl, (e) => e.getAttribute("role") === "tablist")).toHaveLength(1);
  });
});

describe("RunPanelView — crews idle", () => {
  const teams: PanelTeam[] = [
    { id: "task-triage", name: "Task triage", description: "Sorts inbox tasks.", lastRun: null, problem: null, models: [] },
    { id: "daily-briefing", name: "Daily briefing", description: "Writes the daily note.", lastRun: { status: "ok", when: 0 }, problem: null, models: [] },
  ];

  it("renders one Run button per team, wired to host.runCrew with the team id", async () => {
    const host = makeHost({ getTeams: vi.fn().mockReturnValue(teams) });
    const view = new RunPanelView(makeLeaf(), host);
    await view.onOpen();

    const runButtons = buttons(view.contentEl, "Run");
    expect(runButtons).toHaveLength(2);
    runButtons[0]?.click();
    runButtons[1]?.click();
    expect(host.runCrew).toHaveBeenNthCalledWith(1, "task-triage");
    expect(host.runCrew).toHaveBeenNthCalledWith(2, "daily-briefing");
  });

  it("renders no configuration controls — only name, description, status and a Run button", async () => {
    const host = makeHost({ getTeams: vi.fn().mockReturnValue(teams) });
    const view = new RunPanelView(makeLeaf(), host);
    await view.onOpen();
    const inputs = findAll(view.contentEl, (e) => e.tagName === "INPUT" || e.tagName === "SELECT" || e.tagName === "TEXTAREA");
    expect(inputs).toHaveLength(0);
  });

  // Die Modellanzeige je Crew ist nur lesend: ein Aufklapper mit einer Zeile je Agent und ein Link in die Einstellungen, nie ein Schalter.
  describe("model lines per crew", () => {
    const withModels: PanelTeam[] = [
      {
        id: "task-triage", name: "Task triage", description: "", lastRun: null, problem: null,
        models: [{ taskId: "analyse", agentId: "analyst", agentName: "Analyst", wanted: "gross-27b", fallback: "zeile-7b", effective: "zeile-7b", source: "conditional", thinking: "off" }],
      },
      { id: "no-llm", name: "No LLM", description: "", lastRun: null, problem: null, models: [] },
    ];

    it("renders a details block with one line per agent for a crew with llm tasks, and none for a crew without", async () => {
      const view = new RunPanelView(makeLeaf(), makeHost({ getTeams: vi.fn().mockReturnValue(withModels) }));
      await view.onOpen();
      const blocks = findAll(view.contentEl, (e) => e.tagName === "DETAILS" && e.hasClass("vault-crews-team-models"));
      expect(blocks).toHaveLength(1);
      const items = findAll(blocks[0] as HTMLElement, (e) => e.tagName === "LI");
      expect(items.map((i) => i.textContent)).toEqual(["Analyst (analyse): gross-27b if the active endpoint has it, otherwise zeile-7b (endpoint row) · thinking off"]);
      expect(findAll(blocks[0] as HTMLElement, (e) => e.hasClass("vault-crews-team-models-summary"))[0]?.textContent).toBe("Models");
    });

    it("adds the last-run model lines after the configured ones, only when the last run named a model", async () => {
      const teams: PanelTeam[] = [
        { ...withModels[0]!, lastRun: { status: "ok", when: 0, models: [{ taskId: "analyse", model: "gross-27b" }] } },
        { ...withModels[0]!, id: "other", name: "Other", lastRun: { status: "ok", when: 0 } },
      ];
      const view = new RunPanelView(makeLeaf(), makeHost({ getTeams: vi.fn().mockReturnValue(teams) }));
      await view.onOpen();
      const [withLast, without] = findAll(view.contentEl, (e) => e.tagName === "DETAILS" && e.hasClass("vault-crews-team-models"));
      const texts = (b: HTMLElement | undefined) => findAll(b as HTMLElement, (e) => e.tagName === "LI").map((i) => i.textContent);
      expect(texts(withLast)).toHaveLength(2);
      expect(texts(withLast)[1]).toBe("Last run: Analyst (analyse): gross-27b");
      expect(texts(without)).toHaveLength(1);
    });

    it("has no control that switches anything: no select, no input, no button inside the block", async () => {
      const view = new RunPanelView(makeLeaf(), makeHost({ getTeams: vi.fn().mockReturnValue(withModels) }));
      await view.onOpen();
      const [block] = findAll(view.contentEl, (e) => e.tagName === "DETAILS" && e.hasClass("vault-crews-team-models"));
      const controls = findAll(block as HTMLElement, (e) => ["SELECT", "INPUT", "BUTTON", "TEXTAREA"].includes(e.tagName));
      expect(controls).toHaveLength(0);
    });

    it("the settings link opens this plugin's settings through the host", async () => {
      const host = makeHost({ getTeams: vi.fn().mockReturnValue(withModels) });
      const view = new RunPanelView(makeLeaf(), host);
      await view.onOpen();
      const [link] = findAll(view.contentEl, (e) => e.hasClass("vault-crews-team-models-settings"));
      expect(link?.textContent).toBe("Change the fallback model in the settings");
      link?.click();
      expect(host.openSettings).toHaveBeenCalledTimes(1);
    });
  });

  it("empty team list shows an Install button wired to host.installExamples", async () => {
    const host = makeHost({ getTeams: vi.fn().mockReturnValue([]) });
    const view = new RunPanelView(makeLeaf(), host);
    await view.onOpen();
    const install = buttons(view.contentEl, "Install example crews");
    expect(install).toHaveLength(1);
    install[0]?.click();
    expect(host.installExamples).toHaveBeenCalledTimes(1);
  });
});

describe("RunPanelView — running state & status line", () => {
  function startRunning(host: PanelHost): RunPanelView {
    const view = new RunPanelView(makeLeaf(), host);
    driveEvents(view, [
      { type: "runStarted", runId: "r1", teamId: "task-triage" },
      { type: "taskStarted", taskId: "collect", index: 1, total: 2 },
    ]);
    return view;
  }

  it("shows a status line with progress and exactly one warning Cancel button", () => {
    const view = startRunning(makeHost());
    expect(view.contentEl.textContent).toContain("1/2");
    const cancel = findAll(view.contentEl, (e) => e.tagName === "BUTTON" && e.hasClass("mod-warning"));
    expect(cancel).toHaveLength(1);
  });

  it("clicking Cancel calls host.abortCurrentRun once and turns the button into a disabled state", () => {
    const host = makeHost();
    const view = startRunning(host);
    const [cancel] = findAll(view.contentEl, (e) => e.tagName === "BUTTON" && e.hasClass("mod-warning"));
    cancel?.click();
    expect(host.abortCurrentRun).toHaveBeenCalledTimes(1);

    const [after] = findAll(view.contentEl, (e) => e.tagName === "BUTTON" && e.hasClass("mod-warning"));
    expect((after as unknown as { disabled: boolean }).disabled).toBe(true);
    expect(view.contentEl.textContent).toContain("Abort requested");
  });

  it("a late token event does not revive an active Cancel button, and a second click does not re-abort", () => {
    const host = makeHost();
    const view = startRunning(host);
    const [cancel] = findAll(view.contentEl, (e) => e.tagName === "BUTTON" && e.hasClass("mod-warning"));
    cancel?.click();
    driveEvents(view, [{ type: "token", taskId: "collect", isThink: false, text: "" }]);

    const [again] = findAll(view.contentEl, (e) => e.tagName === "BUTTON" && e.hasClass("mod-warning"));
    expect((again as unknown as { disabled: boolean }).disabled).toBe(true);
    again?.click();
    expect(host.abortCurrentRun).toHaveBeenCalledTimes(1);
  });

  it("task lines carry the status-indicator icon; the think block stays closed by default", () => {
    const host = makeHost();
    const view = new RunPanelView(makeLeaf(), host);
    driveEvents(view, [
      { type: "runStarted", runId: "r1", teamId: "task-triage" },
      { type: "taskStarted", taskId: "collect", index: 1, total: 1 },
      { type: "token", taskId: "collect", isThink: true, text: "th" },
      { type: "taskFinished", taskId: "collect", status: "ok" },
    ]);
    // Status-Indikator aus dem Kit (`buildStatus`/`paintStatus`): Lucide-Icon + Zustandsklasse + Text als aria-label (kein Sonderzeichen mehr).
    const [status] = findAll(view.contentEl, (e) => e.classList.contains("okit-status"));
    expect(status?.classList.contains("vault-crews-task-row")).toBe(true);
    expect(status?.classList.contains("is-ok")).toBe(true);
    expect(status?.getAttribute("aria-label")).toBe("collect — Ok");
    const [icon] = findAll(status as unknown as typeof view.contentEl, (e) => e.classList.contains("okit-status-icon"));
    expect((icon as unknown as { dataset?: Record<string, string> }).dataset?.icon).toBe("circle-check");
    expect(view.contentEl.textContent).not.toContain("✓");
    // Der Denkblock entsteht lazy (buildStreamArea: kein Ballast vor dem ersten Gedanken) —
    // aber der Token kam vor `taskFinished`, dessen voller Render das Kit-Modul neu baut;
    // reasoningOpen bleibt am Default (zu), solange niemand aufgeklappt hat.
    const [details] = findAll(view.contentEl, (e) => e.tagName === "DETAILS");
    expect((details as unknown as { open: boolean } | undefined)?.open).toBe(false);
  });

  it("shows no think block at all before the first reasoning token (kein leeres <details> als Ballast)", () => {
    const view = startRunning(makeHost());
    const [details] = findAll(view.contentEl, (e) => e.tagName === "DETAILS");
    expect(details).toBeUndefined();
  });
});

describe("RunPanelView — done state", () => {
  function done(view: RunPanelView, result: RunResult): void {
    driveEvents(view, [
      { type: "runStarted", runId: "r1", teamId: "task-triage" },
      { type: "taskStarted", taskId: "collect", index: 1, total: 1 },
      { type: "actionApplied", outcome: { action: { type: "note.create", path: "Inbox/foo.md", content: "" }, result: "applied", reason: null } },
      { type: "taskFinished", taskId: "collect", status: result.status === "ok" ? "ok" : "failed" },
      { type: "runFinished", result },
    ]);
  }

  it("ok renders one primary 'Open log', a quiet Undo, the written files as links, no Cancel", () => {
    const host = makeHost();
    const view = new RunPanelView(makeLeaf(), host);
    done(view, okResult());

    const primary = findAll(view.contentEl, (e) => e.tagName === "BUTTON" && e.hasClass("mod-cta"));
    expect(primary).toHaveLength(1);
    expect(primary[0]?.textContent).toBe("Open log");
    primary[0]?.click();
    expect(host.openLog).toHaveBeenCalledTimes(1);

    const undo = buttons(view.contentEl, "Undo");
    expect(undo).toHaveLength(1);
    undo[0]?.click();
    expect(host.undoLastRun).toHaveBeenCalledTimes(1);

    const links = findAll(view.contentEl, (e) => e.tagName === "A");
    expect(links.map((l) => l.getAttribute("href"))).toEqual(["Inbox/foo.md"]);
    expect(findAll(view.contentEl, (e) => e.tagName === "BUTTON" && e.hasClass("mod-warning"))).toHaveLength(0);
  });

  it("failed renders one primary 'View failure'", () => {
    const host = makeHost();
    const view = new RunPanelView(makeLeaf(), host);
    done(view, okResult({ status: "failed", errorKind: "io", undoable: false, writes: 0 }));
    const primary = findAll(view.contentEl, (e) => e.tagName === "BUTTON" && e.hasClass("mod-cta"));
    expect(primary[0]?.textContent).toBe("View failure");
  });

  it("Back to overview returns to the idle team list", () => {
    const host = makeHost({ getTeams: vi.fn().mockReturnValue([{ id: "t", name: "T", description: "", lastRun: null, problem: null }]) });
    const view = new RunPanelView(makeLeaf(), host);
    done(view, okResult());
    const [back] = buttons(view.contentEl, "Back to overview");
    back?.click();
    expect(buttons(view.contentEl, "Run")).toHaveLength(1);
  });

  it("clicked abort but finished ok shows the honest 'finished before abort' note", () => {
    const host = makeHost();
    const view = new RunPanelView(makeLeaf(), host);
    driveEvents(view, [
      { type: "runStarted", runId: "r1", teamId: "task-triage" },
      { type: "taskStarted", taskId: "collect", index: 1, total: 1 },
    ]);
    const [cancel] = findAll(view.contentEl, (e) => e.tagName === "BUTTON" && e.hasClass("mod-warning"));
    cancel?.click();
    driveEvents(view, [{ type: "runFinished", result: okResult() }]);
    expect(view.contentEl.textContent).toContain("nothing was aborted");
  });
});

describe("RunPanelView — history tab", () => {
  const latest: RunSummary = {
    teamName: "Task triage", status: "ok", runId: "r9", undoable: true,
    when: 0, writes: 3, durationS: 7, errorKind: null,
  };
  const teams: PanelTeam[] = [
    { id: "task-triage", name: "Task triage", description: "", lastRun: { status: "ok", when: 100 }, problem: null, models: [] },
  ];

  it("switching to History shows the latest run summary and a per-crew row wired to openCrewLog", async () => {
    const host = makeHost({
      getTeams: vi.fn().mockReturnValue(teams),
      getLastRunSummary: vi.fn().mockReturnValue(latest),
    });
    const view = new RunPanelView(makeLeaf(), host);
    await view.onOpen();

    // Vor dem Wechsel zeichnet die Crews-Liste „Task triage“ — der History-Container ist leer,
    // sonst bliebe der Text-Test auch bei leerem Verlauf grün.
    expect(hubPanel(view, "history").textContent).toBe("");
    hubTab(view, "History").click();

    expect(hubPanel(view, "history").textContent).toContain("Task triage");
    expect(buttons(hubPanel(view, "history"), "Undo")).toHaveLength(1); // undoable → Rückgängig-Button

    const [row] = findAll(view.contentEl, (e) => e.hasClass("vault-crews-history-row"));
    row?.click();
    expect(host.openCrewLog).toHaveBeenCalledWith("task-triage");
  });

  it("empty history shows a placeholder", async () => {
    const host = makeHost({ getTeams: vi.fn().mockReturnValue([]), getLastRunSummary: vi.fn().mockReturnValue(null) });
    const view = new RunPanelView(makeLeaf(), host);
    await view.onOpen();
    hubTab(view, "History").click();
    expect(hubPanel(view, "history").textContent).toContain("No runs yet");
  });

  it("the status line sits outside the hub and stays put when switching tabs", async () => {
    const host = makeHost({ getTeams: vi.fn().mockReturnValue(teams) });
    const view = new RunPanelView(makeLeaf(), host);
    await view.onOpen();
    view.handleEvent({ type: "runStarted", runId: "r1", teamId: "task-triage" });
    view.handleEvent({ type: "taskStarted", taskId: "collect", index: 1, total: 2 });

    const hubRoot = byClass(view.contentEl, "okit-hub-root") as HTMLElement;
    const cancelOutside = (): HTMLElement[] =>
      findAll(view.contentEl, (e) => e.hasClass("vault-crews-cancel")).filter((c) => findAll(hubRoot, (e) => e === c).length === 0);
    expect(cancelOutside()).toHaveLength(1);

    hubTab(view, "History").click();
    expect(cancelOutside()).toHaveLength(1);
    expect(hubPanel(view, "crews").textContent).toBe(""); // inaktiv: leer
    hubTab(view, "Crews").click();
    expect(cancelOutside()).toHaveLength(1);
    expect(byClass(view.contentEl, "okit-stream")).toBeDefined(); // Crews-Panel zeichnet den Lauf wieder
  });

  it("events while History is active do not draw the Crews panel (and the fast path stays off)", async () => {
    const host = makeHost({ getTeams: vi.fn().mockReturnValue(teams), getLastRunSummary: vi.fn().mockReturnValue(latest) });
    const view = new RunPanelView(makeLeaf(), host);
    await view.onOpen();
    hubTab(view, "History").click();
    view.handleEvent({ type: "runStarted", runId: "r1", teamId: "task-triage" });
    view.handleEvent({ type: "taskStarted", taskId: "a", index: 1, total: 1 });
    view.handleEvent({ type: "token", taskId: "a", isThink: false, text: "hi" });
    expect(hubPanel(view, "crews").textContent).toBe("");
    expect(hubPanel(view, "history").textContent).toContain("Task triage");
  });
});

describe("RunPanelView — live streaming (content + think, buildStreamArea)", () => {
  it("shows accumulated live content text while running", () => {
    const view = makeView();
    view.handleEvent({ type: "runStarted", runId: "r1", teamId: "t" });
    view.handleEvent({ type: "taskStarted", taskId: "a", index: 1, total: 1 });
    view.handleEvent({ type: "token", taskId: "a", isThink: false, text: "Hello " });
    view.handleEvent({ type: "token", taskId: "a", isThink: false, text: "world" });

    const tail = byClass(view.contentEl, "okit-stream-tail");
    expect(tail?.textContent).toContain("Hello world");
  });

  it("shows a placeholder before the first content token", () => {
    const view = makeView();
    view.handleEvent({ type: "runStarted", runId: "r1", teamId: "t" });
    view.handleEvent({ type: "taskStarted", taskId: "a", index: 1, total: 1 });
    expect(view.contentEl.textContent).toContain("Waiting for output");
  });

  it("appends think tokens into the reasoning block without losing tail content — the block is lazy (kein leeres <details>)", () => {
    const view = makeView();
    view.handleEvent({ type: "runStarted", runId: "r1", teamId: "t" });
    view.handleEvent({ type: "taskStarted", taskId: "a", index: 1, total: 1 });
    expect(findAll(view.contentEl, (e) => e.tagName === "DETAILS")).toHaveLength(0);

    view.handleEvent({ type: "token", taskId: "a", isThink: false, text: "body" });
    view.handleEvent({ type: "token", taskId: "a", isThink: true, text: "th1" });
    view.handleEvent({ type: "token", taskId: "a", isThink: true, text: "th2" });

    expect(byClass(view.contentEl, "okit-stream-tail")?.textContent).toContain("body");
    const reasoning = byClass(view.contentEl, "okit-stream-reasoning");
    expect(findAll(reasoning as HTMLElement, (e) => e.tagName === "PRE")[0]?.textContent).toContain("th1th2");
  });

  it("the reasoning summary line carries the live token counter (setReasoningSummary in the fast path)", () => {
    const view = makeView();
    view.handleEvent({ type: "runStarted", runId: "r1", teamId: "t" });
    view.handleEvent({ type: "taskStarted", taskId: "a", index: 1, total: 1 });
    const summaryText = (): string | undefined =>
      findAll(view.contentEl, (e) => e.tagName === "SUMMARY")[0]?.textContent;

    // Die Zahl schätzt Token aus Zeichen (⌈Zeichen / 3,5⌉), sie zählt keine Stücke.
    view.handleEvent({ type: "token", taskId: "a", isThink: true, text: "a" });
    expect(summaryText()).toBe("Thinking… 1 tokens");
    view.handleEvent({ type: "token", taskId: "a", isThink: true, text: "b".repeat(34) });
    expect(summaryText()).toBe("Thinking… 10 tokens");
    // Content-Token fasst die Zeile nicht an
    view.handleEvent({ type: "token", taskId: "a", isThink: false, text: "x" });
    expect(summaryText()).toBe("Thinking… 10 tokens");
  });

  it("the reasoning block stays open across the next full re-render once the user opened it (Verhaltenswechsel: bleibt WÄHREND des Streams offen, buildStreamArea steuert per Property statt Attribut)", () => {
    const view = makeView();
    view.handleEvent({ type: "runStarted", runId: "r1", teamId: "t" });
    view.handleEvent({ type: "taskStarted", taskId: "a", index: 1, total: 1 });
    view.handleEvent({ type: "token", taskId: "a", isThink: true, text: "th1" });

    // Default zu (Spec §4: „nie aufgedrängt") — buildStreamArea steuert `open` als
    // Property, nicht als Attribut (Kit-Vertrag, s. tests/stream-area.test.ts im Kit).
    const [details] = findAll(view.contentEl, (e) => e.tagName === "DETAILS");
    expect((details as unknown as { open: boolean } | undefined)?.open).toBe(false);

    // Nutzer klappt auf: der reale <details> spiegelt das in die Property, der Browser
    // feuert `toggle`.
    (details as unknown as { open: boolean }).open = true;
    details?.dispatchEvent({ type: "toggle" } as unknown as Event);

    // Folge-Token (kein voller Render nötig, buildStreamArea aktualisiert per Fast-Path)
    // — der Denkblock bleibt sichtbar offen, während weiter gestreamt wird.
    view.handleEvent({ type: "token", taskId: "a", isThink: false, text: "answer" });

    const [after] = findAll(view.contentEl, (e) => e.tagName === "DETAILS");
    expect((after as unknown as { open: boolean } | undefined)?.open).toBe(true);
    const reasoning = byClass(view.contentEl, "okit-stream-reasoning");
    expect(findAll(reasoning as HTMLElement, (e) => e.tagName === "PRE")[0]?.textContent).toContain("th1");
  });

  it("caps the live tail at MAX_LIVE_CHARS (tail kept), matching the reducer's cap", () => {
    const view = makeView();
    view.handleEvent({ type: "runStarted", runId: "r1", teamId: "t" });
    view.handleEvent({ type: "taskStarted", taskId: "a", index: 1, total: 1 });
    view.handleEvent({ type: "token", taskId: "a", isThink: false, text: "small-first-token" });
    const oversized = "a".repeat(300) + "b".repeat(MAX_LIVE_CHARS);
    view.handleEvent({ type: "token", taskId: "a", isThink: false, text: oversized });

    const tail = byClass(view.contentEl, "okit-stream-tail");
    const text = tail?.textContent ?? "";
    expect(text.length).toBe(MAX_LIVE_CHARS);
    expect(text).not.toContain("small-first-token");
    expect(text).not.toContain("a");
    expect(text.startsWith("b")).toBe(true);
    expect(text.endsWith("b")).toBe(true);
  });
});

describe("RunPanelView — no innerHTML", () => {
  it("the source never assigns .innerHTML (DOM built via createEl/createDiv only)", () => {
    const src = readFileSync(new URL("../../src/obsidian/panel.ts", import.meta.url), "utf8");
    expect(src).not.toMatch(/\.innerHTML\s*=/);
  });
});

describe("RunPanelView — wartende Übergaben (Plugin-API)", () => {
  const queueRow = (view: RunPanelView): HTMLElement[] => findAll(view.contentEl, (e) => e.hasClass("vault-crews-queue"));

  it("ohne wartende Übergaben keine Zeile", async () => {
    const view = new RunPanelView(makeLeaf(), makeHost());
    await view.onOpen();
    expect(queueRow(view)).toHaveLength(0);
  });

  it("zeigt die Zahl als Status-Indikator, auch während eines Laufs, und zieht bei refreshQueue nach", async () => {
    let queued = 1;
    const view = new RunPanelView(makeLeaf(), makeHost({ getQueuedCount: () => queued }));
    await view.onOpen();
    expect(queueRow(view)).toHaveLength(1);
    expect(queueRow(view)[0]!.hasClass("okit-status")).toBe(true);
    expect(queueRow(view)[0]!.textContent).toBe("1 handover waiting");
    driveEvents(view, [{ type: "runStarted", runId: "r1", teamId: "t" }]);
    queued = 3;
    view.refreshQueue();
    expect(queueRow(view)).toHaveLength(1);
    expect(queueRow(view)[0]!.textContent).toBe("3 handovers waiting");
    expect(findAll(view.contentEl, (e) => e.hasClass("vault-crews-statusline"))).toHaveLength(1);
    queued = 0;
    view.refreshQueue();
    expect(queueRow(view)).toHaveLength(0);
  });

  it("refreshQueue vor dem Öffnen wirft nicht", () => {
    expect(() => new RunPanelView(makeLeaf(), makeHost()).refreshQueue()).not.toThrow();
  });
});
