// Contrat avec le serveur local (hooks/src/server.ts) et le format de log (hooks/src/types.ts).

import { useEffect, useRef, useState } from "react";

export type Agent = "claude" | "codex" | "kimi";
export type Decision = "allow" | "block" | "would_block" | "error";
export type StateLevel = "full" | "reduced" | "minimal";

export interface Answer {
  answer: string | number;
  confidence: number;
  probabilities?: Record<string, number>;
}

export interface MisogiEvent {
  ts: string;
  agent: Agent;
  project: string;
  session: string;
  hook: string;
  mode: "shadow" | "active";
  model: string;
  questions: Record<string, string>;
  answers: Record<string, Answer>;
  decision: Decision;
  latency_ms: number;
  input_tokens: number;
  state_level: StateLevel;
  state_hash: string;
  state?: unknown;
  reason?: string;
  subject?: string;
  relaunches?: number;
  limit_reached?: boolean;
  resolved_by?: "user" | "override" | "timeout";
  origin?: string;
  ticket?: { provider: "github" | "gitlab" | "linear"; id: string; title: string; url: string };
  summary?: { request: string; files: string[]; test?: { command: string; failed: boolean }; checks?: { command: string; failed: boolean; after_last_edit: boolean }[]; final: string };
  facts?: { file_changes: number; checks_run: number; verified_after_last_edit: boolean; failed_after_last_edit: boolean };
  skipped?: "no_changes" | "verified";
  prompt?: { clear: number; missing: string | null; size: string; model: string; skill: { name: string; path?: string; p: number } | null; section: { name: string; p: number } | null; injected: boolean };
  review?: Review;
  compact?: { kept: string[]; candidates: number };
  loop?: { signal: string; stuck: number };
  read?: { file: string; lines: number; window: [number, number] | null; p: number; saved?: number };
  search?: { query: string; scanned: number; results: { path: string; line?: number; p: number }[] };
  route?: { tier: "fast" | "balanced" | "frontier"; model: string; previous?: string; escalated: boolean };
}

export interface Review {
  claims: { text: string; verdict: "supported" | "contradicted" | "not_in_diff" | "not_a_change"; p: number }[];
  files: { path: string; related: number; sensitive: number }[];
  suggested_check?: { command: string; p: number };
}

export type Verdict = "right" | "wrong";

export interface Reliability {
  rated: number;
  right: number;
  accuracy: number | null;
  falseAlarms: number;
  missed: number;
  byHook?: Record<string, { rated: number; right: number; accuracy: number | null }>;
}

/** Kimi et Codex passent-ils par le relais de Misogi (réglage de la machine) ? */
export interface RelayStatus {
  kimi: boolean;
  codex: boolean;
  codexModels: { slug: string; description?: string }[];
}

export interface ThresholdSuggestion {
  rated: number;
  needed: number;
  threshold: number | null;
  gain: number;
}

export interface Replay {
  threshold: number;
  total: number;
  flaggedBefore: number;
  flaggedAfter: number;
  changes: { ts: string; session: string; before: boolean; after: boolean; feedback?: Verdict }[];
  fixed: number;
  broken: number;
}

export interface Integrations {
  github: "env" | "keychain" | "none";
  githubCli: boolean;
  gitlab: "env" | "keychain" | "none";
  linear: "env" | "keychain" | "none";
}

export type OverrideAction = "allow" | "relaunch";

/** Jev en train de juger une décision de ce projet. */
export interface Busy {
  agent: Agent;
  project: string;
  hook: "stop" | "pretool" | "prompt";
  since: number;
}

/** Ce qui se passe sur un projet, pour les pastilles autour de son avatar. */
export interface ProjectActivity {
  /** L'IA travaille (ou attend ton approbation). */
  working?: Agent;
  /** L'IA a terminé son travail récemment. */
  done?: Agent;
  jevBusy?: boolean;
  jevDone?: boolean;
}

export interface Pending {
  id: string;
  event: MisogiEvent;
  deadline: number;
  fallback: OverrideAction;
}

export interface GlobalSettings {
  retention_days: number;
  ui?: Record<string, string>;
}

export interface SessionStatus {
  agent: Agent;
  session: string;
  project: string;
  status: "working" | "waiting" | "done";
  updatedAt: number;
}

export interface ProjectConfig {
  mode: "shadow" | "active";
  profile: "default" | "client";
  threshold: number;
  state_level: StateLevel;
  log_state: boolean;
  model: string;
  timeout_ms: number;
  max_relaunches: number;
  ask_before_relaunch: boolean;
  ask_timeout_ms: number;
  max_state_tokens: number;
  guard: { enabled: boolean; mode: "shadow" | "active"; threshold: number };
  tickets: boolean;
  assist: { prompt: boolean; review: boolean; compact: boolean; loops: boolean; read: boolean };
  router: { enabled: boolean; models: { fast: string; balanced: string; frontier: string }; kimi: { fast: string; balanced: string; frontier: string }; codex: Partial<{ fast: string; balanced: string; frontier: string }> };
}

/** Projet où un agent a travaillé récemment, sans Misogi. */
export interface Suggested {
  path: string;
  name: string;
  agents: Agent[];
  updatedAt: number;
}

export interface Project {
  path: string;
  name: string;
  agents: Agent[];
  installed: Record<Agent, boolean>;
  config: ProjectConfig;
  key: "env" | "keychain" | "none";
}

export interface QuotaWindow {
  label: "5h" | "7d";
  usedPercent: number;
  resetsAt: number | null;
}

export interface AgentUsage {
  windows: QuotaWindow[];
  tokens5h: number;
  tokens24h: number;
  seenAt: number | null;
  plan?: string;
}

export interface Usage {
  claude: AgentUsage | null;
  codex: AgentUsage | null;
  kimi: AgentUsage | null;
  jev: { callsToday: number; tokensToday: number; tokens7d: number; costToday: number; cost7d: number; avgLatencyMs: number | null; errorsToday: number };
  statusline: boolean;
  router?: { since: number; models: Record<string, { requests: number; input: number; output: number }>; fallbacks?: number };
  assists?: { narrowed: number; savedTokens: number; searches: number };
}

export interface Guide {
  agent: Agent | "all";
  kind: "instructions" | "skill" | "agent" | "command" | "hook" | "mcp";
  name: string;
  path: string;
  scope: "project" | "global";
  updatedAt: number;
  detail?: string;
}

export type SkillLink = "linked" | "native" | "own" | "copy" | "broken" | "off";
export interface SkillView {
  name: string;
  description: string;
  home: "library" | Agent;
  path: string;
  agents: Record<Agent, SkillLink>;
}
export type Transport = "stdio" | "http" | "sse";
export interface McpServer {
  name: string;
  transport: Transport;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  secrets?: string[];
  agents: Record<Agent, boolean>;
  note?: string;
}
export type McpState = "ok" | "differs" | "missing" | "extra" | "off";
export interface McpView extends McpServer {
  state: Record<Agent, McpState>;
}
export interface ApplyReport {
  agent: Agent;
  file: string;
  changed: boolean;
  skipped: string[];
}
export interface LibraryView {
  dir: string;
  skills: SkillView[];
  mcp: McpView[];
  outside: { agent: Agent; name: string; server: McpServer }[];
  file: string;
  configs: Record<Agent, string>;
  reports?: ApplyReport[];
  kept?: string;
}
export interface McpTest {
  ok: boolean;
  ms: number;
  server?: string;
  tools?: number;
  error?: string;
}

export type ItemStatus = "new" | "installed" | "update" | "conflict";
export interface SharePeer {
  id: string;
  name: string;
  addr: string;
  port: number;
  pairedAt: string;
  online: boolean;
  fingerprint: string;
  updates: number;
  news: number;
}
export interface ShareView {
  enabled: boolean;
  listening: boolean;
  error?: string;
  me: { id: string; name: string; fingerprint: string; port: number; addresses: string[] };
  shared: { skills: string[]; mcp: string[] };
  peers: SharePeer[];
  nearby: { id: string; name: string; addr: string; port: number; fingerprint: string }[];
  incoming: { id: string; name: string; addr: string; code: string; fingerprint: string }[];
  outgoing: { id: string; name: string; addr: string; code: string; status: "pending" | "accepted" | "refused" | "error"; error?: string }[];
  origins: Record<string, { peer: string; peerName: string; hash: string; installedAt: string }>;
}
export interface ShareSummary {
  incoming: number;
  incomingName?: string;
  updates: number;
  news: number;
}
export interface PeerCatalog {
  peer: string;
  name: string;
  skills: { name: string; description: string; hash: string; files: number; bytes: number; scripts: boolean; status: ItemStatus }[];
  mcp: { name: string; transport: Transport; command?: string; args?: string[]; url?: string; envKeys: string[]; headerKeys: string[]; status: ItemStatus }[];
}
export interface SkillPreview {
  name: string;
  hash: string;
  skillMd: string;
  files: { path: string; bytes: number; script: boolean }[];
  scripts: boolean;
  bytes: number;
}

export const AGENTS: Agent[] = ["claude", "codex", "kimi"];
export const AGENT_LABEL: Record<Agent, string> = { claude: "Claude", codex: "GPT", kimi: "Kimi" };

async function call<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: method === "POST" ? { "content-type": "application/json", "x-misogi": "1" } : undefined,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error ?? res.statusText);
  return data as T;
}

export const api = {
  usage: () => call<Usage>("GET", "/api/usage"),
  feedback: () => call<Record<string, Verdict>>("GET", "/api/feedback"),
  setFeedback: (key: string, verdict: Verdict | null) => call<Record<string, Verdict>>("POST", "/api/feedback", { key, verdict }),
  reliability: (path: string) => call<Reliability>("GET", `/api/reliability?path=${encodeURIComponent(path)}`),
  thresholdSuggestion: (path: string) => call<ThresholdSuggestion>("GET", `/api/threshold-suggestion?path=${encodeURIComponent(path)}`),
  replay: (path: string, threshold: number) => call<Replay>("GET", `/api/replay?path=${encodeURIComponent(path)}&threshold=${threshold}`),
  removeProject: (path: string) => call("POST", "/api/projects/remove", { path }),
  integrations: () => call<Integrations>("GET", "/api/integrations"),
  setIntegration: (name: "github" | "gitlab" | "linear", token: string | null) => call("POST", "/api/integrations", { name, token }),
  answerPending: (id: string, action: OverrideAction) => call("POST", "/api/pending/answer", { id, action }),
  override: (agent: Agent, session: string, action: OverrideAction) => call("POST", "/api/override", { agent, session, action }),
  settings: () => call<GlobalSettings>("GET", "/api/settings"),
  relay: () => call<RelayStatus>("GET", "/api/relay"),
  setRelay: (agent: "kimi" | "codex", on: boolean) => call<{ ok: boolean; note?: string }>("POST", "/api/relay", { agent, on }),
  saveSettings: (patch: Partial<GlobalSettings>) => call<GlobalSettings & { purged: number }>("POST", "/api/settings", patch),
  remote: () => call<{ token: string; port: number; listen: string; addresses: string[] }>("GET", "/api/remote"),
  setStatusline: (on: boolean) => call("POST", "/api/usage/statusline", { on }),
  guides: (path: string) => call<Guide[]>("GET", `/api/guides?path=${encodeURIComponent(path)}`),
  meta: () => call<{ home: string; platform: string; log: string }>("GET", "/api/meta"),
  projects: () => call<Project[]>("GET", "/api/projects"),
  agents: () => call<Record<Agent, string | null>>("GET", "/api/agents"),
  saveConfig: (path: string, patch: Partial<ProjectConfig>) => call<ProjectConfig>("POST", "/api/config", { path, patch }),
  setKey: (path: string, key: string, all = false) => call<{ ok: true; count: number }>("POST", "/api/key", { path, key, all }),
  deleteKey: (path: string) => call<{ ok: true }>("POST", "/api/key/delete", { path }),
  testKey: (path: string, key?: string) => call<{ ok: boolean; ms?: number; model?: string; error?: string }>("POST", "/api/key/test", { path, key }),
  addProject: (path: string) => call<Project>("POST", "/api/projects/add", { path }),
  suggested: () => call<Suggested[]>("GET", "/api/projects/suggested"),
  install: (agent: Agent, path: string) => call("POST", "/api/install", { agent, path }),
  uninstall: (agent: Agent, path: string) => call("POST", "/api/uninstall", { agent, path }),
  uninstallAll: () => call("POST", "/api/uninstall-all", {}),
  installPreview: (agent: Agent, path: string) =>
    call<{ file: string; command: string; source: string }>("GET", `/api/install/preview?agent=${agent}&path=${encodeURIComponent(path)}`),
  statePreview: (path: string) => call<{ level: StateLevel; agent?: Agent; state: unknown }>("GET", `/api/preview?path=${encodeURIComponent(path)}`),
  share: () => call<ShareView>("GET", "/api/share"),
  shareSettings: (patch: { enabled?: boolean; name?: string }) => call<ShareView>("POST", "/api/share/settings", patch),
  shareItem: (kind: "skills" | "mcp", name: string, on: boolean) => call<ShareView>("POST", "/api/share/item", { kind, name, on }),
  shareAll: (kind: "skills" | "mcp", all: string[]) => call<ShareView>("POST", "/api/share/item", { kind, all }),
  shareConnect: (addr: string) => call<ShareView>("POST", "/api/share/connect", { addr }),
  sharePair: (id: string) => call<ShareView>("POST", "/api/share/pair", { id }),
  shareAnswer: (id: string, accept: boolean) => call<ShareView>("POST", "/api/share/answer", { id, accept }),
  shareCancel: (id: string) => call<ShareView>("POST", "/api/share/cancel", { id }),
  shareForget: (id: string) => call<ShareView>("POST", "/api/share/forget", { id }),
  peerCatalog: (peer: string) => call<PeerCatalog>("GET", `/api/share/catalog?peer=${encodeURIComponent(peer)}`),
  peerPreview: (peer: string, name: string) => call<SkillPreview>("GET", `/api/share/preview?peer=${encodeURIComponent(peer)}&name=${encodeURIComponent(name)}`),
  peerInstall: (peer: string, name: string, hash?: string) => call<{ name: string; replaced: string | null }>("POST", "/api/share/install", { peer, name, hash }),
  peerInstallMcp: (peer: string, name: string) => call<{ ok: true }>("POST", "/api/share/install-mcp", { peer, name }),
  library: () => call<LibraryView>("GET", "/api/library"),
  linkSkill: (name: string, agent: Agent, on: boolean) => call<LibraryView>("POST", "/api/library/skill", { name, agent, on }),
  shareSkill: (name: string, from: Agent) => call<LibraryView>("POST", "/api/library/skill/share", { name, from }),
  replaceSkillCopy: (name: string, agent: Agent) => call<LibraryView>("POST", "/api/library/skill/replace", { name, agent }),
  addSkill: (path: string) => call<LibraryView>("POST", "/api/library/skill/add", { path }),
  repairSkills: () => call<LibraryView>("POST", "/api/library/skill/repair", {}),
  saveMcp: (server: McpServer, previous?: string, secrets?: Record<string, string>) => call<LibraryView>("POST", "/api/library/mcp", { server, previous, secrets }),
  setMcpAgent: (name: string, agent: Agent, on: boolean) => call<LibraryView>("POST", "/api/library/mcp/agent", { name, agent, on }),
  deleteMcp: (name: string) => call<LibraryView>("POST", "/api/library/mcp/delete", { name }),
  adoptMcp: (agent: Agent, name: string) => call<LibraryView>("POST", "/api/library/mcp/adopt", { agent, name }),
  syncMcp: () => call<LibraryView>("POST", "/api/library/mcp/sync", {}),
  testMcp: (name: string) => call<McpTest>("POST", "/api/library/mcp/test", { name }),
  favicon: (path: string) => `/api/favicon?path=${encodeURIComponent(path)}`,
};

/** Flux temps réel : historique au branchement, puis chaque nouvelle décision. */
export function useStream(onDecision: (e: MisogiEvent) => void) {
  const [events, setEvents] = useState<MisogiEvent[]>([]);
  const [pending, setPending] = useState<Pending[]>([]);
  const [busy, setBusy] = useState<Busy[]>([]);
  const [sessions, setSessions] = useState<SessionStatus[]>([]);
  const [online, setOnline] = useState(true);
  const [share, setShare] = useState<ShareSummary>({ incoming: 0, updates: 0, news: 0 });
  const cb = useRef(onDecision);
  cb.current = onDecision;

  useEffect(() => {
    // EventSource se reconnecte seul… sauf quand il abandonne (serveur arrêté puis relancé) ou qu'une veille
    // laisse une connexion morte sans erreur. On le recrée donc nous-mêmes, surveillé par le ping du serveur.
    let es: EventSource | undefined;
    let lastSeen = Date.now();
    let retry: ReturnType<typeof setTimeout> | undefined;
    let delay = 1000;
    const seen = () => {
      lastSeen = Date.now();
      delay = 1000;
      setOnline(true);
    };
    const connect = () => {
      es?.close();
      lastSeen = Date.now();
      const s = new EventSource("/api/stream");
      es = s;
      s.onopen = seen;
      s.addEventListener("ping", seen);
      s.addEventListener("backlog", (m) => {
        seen();
        setEvents(JSON.parse((m as MessageEvent).data));
      });
      s.addEventListener("sessions", (m) => setSessions(JSON.parse((m as MessageEvent).data)));
      s.addEventListener("pending", (m) => setPending(JSON.parse((m as MessageEvent).data)));
      s.addEventListener("busy", (m) => setBusy(JSON.parse((m as MessageEvent).data)));
      s.addEventListener("share", (m) => setShare(JSON.parse((m as MessageEvent).data)));
      s.addEventListener("decision", (m) => {
        const e = JSON.parse((m as MessageEvent).data) as MisogiEvent;
        setEvents((prev) => [...prev.slice(-999), e]);
        cb.current(e);
      });
      s.onerror = () => {
        setOnline(false);
        if (s.readyState === EventSource.CLOSED && !retry) {
          retry = setTimeout(() => {
            retry = undefined;
            connect();
          }, delay);
          delay = Math.min(delay * 2, 15_000);
        }
      };
    };
    connect();
    const watchdog = setInterval(() => {
      if (Date.now() - lastSeen > 40_000) connect();
    }, 10_000);
    const onWake = () => {
      if (document.visibilityState === "visible" && Date.now() - lastSeen > 20_000) connect();
    };
    document.addEventListener("visibilitychange", onWake);
    return () => {
      clearInterval(watchdog);
      clearTimeout(retry);
      document.removeEventListener("visibilitychange", onWake);
      es?.close();
    };
  }, []);

  return { events, sessions, online, pending, busy, share };
}

/** Chemins comparables : le journal écrit ~/..., les sessions des chemins absolus Windows ou POSIX. */
export function normPath(p: string, home?: string): string {
  let n = p.replace(/\\/g, "/").replace(/\/+$/, "");
  if (home && n.startsWith("~")) n = home.replace(/\\/g, "/") + n.slice(1);
  return /^[a-z]:/i.test(n) ? n.toLowerCase() : n;
}

export function baseName(p: string): string {
  return p.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || p;
}
