import { createContext, useContext, useEffect, useMemo, useState } from "react";
import {
  AGENT_LABEL,
  AGENTS,
  api,
  type Agent,
  type ApplyReport,
  type LibraryView,
  type McpServer,
  type McpTest,
  type McpView,
  type SkillLink,
  type ShareView,
  type SkillView,
  type Transport,
} from "../api";
import { useT, type Key } from "../i18n";
import { inTauri, pickFolder } from "../platform";
import { AgentIcon } from "./Brand";
import { Share } from "./Share";
import { Button, Segmented } from "./ui";

type Tab = "skills" | "mcp" | "share";

/** Partage avec les proches : état et bascule d'un élément, pour les lignes des deux listes. */
const ShareCtx = createContext<{
  share: ShareView | null;
  toggle: (kind: "skills" | "mcp", name: string, on: boolean) => void;
  all: (kind: "skills" | "mcp", names: string[]) => void;
}>({
  share: null,
  toggle: () => {},
  all: () => {},
});

function ShareHead() {
  const t = useT();
  const { share } = useContext(ShareCtx);
  if (!share?.enabled) return null;
  return (
    <span
      className="grid w-10 shrink-0 place-items-center text-faint"
      title={t("share.sharedCol")}
    >
      <ShareIcon />
    </span>
  );
}

function ShareToggle({ kind, name }: { kind: "skills" | "mcp"; name: string }) {
  const t = useT();
  const { share, toggle } = useContext(ShareCtx);
  if (!share?.enabled) return null;
  const on = share.shared[kind].includes(name);
  const label = `${name} : ${t(on ? "share.sharedOn" : "share.sharedOff")}`;
  return (
    <button
      onClick={() => toggle(kind, name, !on)}
      aria-pressed={on}
      title={label}
      aria-label={label}
      className={`press grid w-10 shrink-0 place-items-center rounded-lg py-0.5 hover:bg-raised ${on ? "text-accent" : "text-faint/50"}`}
    >
      <ShareIcon />
    </button>
  );
}

function ShareIcon() {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      aria-hidden
    >
      <circle cx="4" cy="8" r="2" />
      <circle cx="12" cy="3.5" r="2" />
      <circle cx="12" cy="12.5" r="2" />
      <path d="M5.8 7l4.4-2.5M5.8 9l4.4 2.5" />
    </svg>
  );
}

const fill = (s: string, vars: Record<string, string>) =>
  s.replace(/\{(\w+)\}/g, (_, k: string) => vars[k] ?? "");

/** Tes skills et tes serveurs MCP, partagés entre Claude, Codex et Kimi. */
export function Library({ onClose }: { onClose: () => void }) {
  const t = useT();
  const [tab, setTab] = useState<Tab>("skills");
  const [view, setView] = useState<LibraryView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reports, setReports] = useState<ApplyReport[] | null>(null);

  const [share, setShare] = useState<ShareView | null>(null);
  const load = () =>
    api
      .library()
      .then(setView)
      .catch((e: Error) => setError(e.message));
  useEffect(() => {
    void load();
    void api
      .share()
      .then(setShare)
      .catch(() => {});
  }, []);
  const shareCtx = {
    share,
    toggle: (kind: "skills" | "mcp", name: string, on: boolean) =>
      void api
        .shareItem(kind, name, on)
        .then(setShare, (e: Error) => setError(e.message)),
    all: (kind: "skills" | "mcp", names: string[]) =>
      void api
        .shareAll(kind, names)
        .then(setShare, (e: Error) => setError(e.message)),
  };
  const shareBadge = share
    ? share.incoming.length +
      share.peers.reduce((n, p) => n + p.updates + p.news, 0)
    : 0;

  /** Chaque action rend la nouvelle vue ; les erreurs s'affichent en haut. */
  const run = async (f: () => Promise<LibraryView>) => {
    try {
      const v = await f();
      setView(v);
      setError(null);
      if (v.reports?.some((r) => r.changed || r.skipped.length))
        setReports(v.reports);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center gap-2 border-b border-line px-3 py-2">
        <button
          onClick={onClose}
          className="press rounded-lg px-1.5 py-0.5 text-xs text-muted hover:bg-raised hover:text-fg"
        >
          ← {t("back")}
        </button>
        <span className="ml-auto">
          <Segmented
            value={tab}
            onChange={setTab}
            options={[
              {
                value: "skills",
                label: `${t("lib.skills")}${view ? ` ${view.skills.length}` : ""}`,
              },
              {
                value: "mcp",
                label: `MCP${view ? ` ${view.mcp.length}` : ""}`,
              },
              {
                value: "share",
                label: `${t("share.tab")}${shareBadge ? ` • ${shareBadge}` : ""}`,
              },
            ]}
          />
        </span>
        <span className="text-xs font-medium">{t("library")}</span>
      </header>
      {error && (
        <p
          role="alert"
          className="enter flex items-start gap-2 border-b border-line bg-bad/10 px-3 py-1.5 text-2xs text-bad"
        >
          <span className="flex-1">{error}</span>
          <button onClick={() => setError(null)} aria-label="ok">
            ✕
          </button>
        </p>
      )}
      {reports && (
        <Reports reports={reports} onClose={() => setReports(null)} />
      )}
      <div className="flex-1 overflow-y-auto">
        <ShareCtx.Provider value={shareCtx}>
          {!view ? null : tab === "skills" ? (
            <Skills view={view} run={run} />
          ) : tab === "mcp" ? (
            <Mcp view={view} run={run} />
          ) : (
            <Share
              share={share}
              setShare={setShare}
              onLibraryChanged={() => void load()}
            />
          )}
        </ShareCtx.Provider>
      </div>
    </div>
  );
}

function Reports({
  reports,
  onClose,
}: {
  reports: ApplyReport[];
  onClose: () => void;
}) {
  const t = useT();
  return (
    <div className="unfold border-b border-line bg-ok/10 px-3 py-1.5 text-2xs">
      <div className="flex items-start gap-2">
        <ul className="flex-1 space-y-0.5">
          {reports
            .filter((r) => r.changed || r.skipped.length)
            .map((r) => (
              <li key={r.agent}>
                {r.changed && (
                  <span>
                    {t("lib.written")}{" "}
                    <span className="font-mono">{r.file}</span>
                  </span>
                )}
                {r.skipped.map((s) => (
                  <span key={s} className="block text-warn">
                    {AGENT_LABEL[r.agent]} · {t("lib.skipped")} : {s}
                  </span>
                ))}
              </li>
            ))}
          <li className="text-faint">{t("lib.restart")}</li>
        </ul>
        <button onClick={onClose} aria-label="ok">
          ✕
        </button>
      </div>
    </div>
  );
}

function AgentHeads() {
  return (
    <span className="flex shrink-0 gap-1">
      {AGENTS.map((a) => (
        <span
          key={a}
          className="grid w-12 place-items-center"
          title={AGENT_LABEL[a]}
        >
          <AgentIcon agent={a} size={16} />
        </span>
      ))}
    </span>
  );
}

// ---------------------------------------------------------------- Skills

function Skills({
  view,
  run,
}: {
  view: LibraryView;
  run: (f: () => Promise<LibraryView>) => Promise<void>;
}) {
  const t = useT();
  const [q, setQ] = useState("");
  const [path, setPath] = useState("");
  const match = (s: SkillView) =>
    !q || `${s.name} ${s.description}`.toLowerCase().includes(q.toLowerCase());
  const lib = view.skills.filter((s) => s.home === "library" && match(s));
  const own = view.skills.filter((s) => s.home !== "library" && match(s));
  const broken = view.skills.some((s) =>
    Object.values(s.agents).includes("broken"),
  );

  const click = (s: SkillView, a: Agent) => {
    const st = s.agents[a];
    if (st === "broken") return run(api.repairSkills);
    if (s.home !== "library")
      return st === "off"
        ? run(() => api.shareSkill(s.name, s.home as Agent))
        : undefined;
    if (st === "linked") return run(() => api.linkSkill(s.name, a, false));
    if (st === "off") return run(() => api.linkSkill(s.name, a, true));
    if (
      st === "copy" &&
      confirm(
        fill(t("lib.confirmReplace"), { name: s.name, agent: AGENT_LABEL[a] }),
      )
    )
      return run(() => api.replaceSkillCopy(s.name, a));
  };

  return (
    <>
      <p className="px-3 pt-3 pb-2 text-2xs leading-relaxed text-faint">
        {fill(t("lib.skills.lead"), { dir: view.dir })}
      </p>
      <div className="flex items-center gap-2 px-3 pb-2">
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={t("lib.search")}
          aria-label={t("lib.search")}
          className="min-w-0 flex-1 rounded-lg border border-line bg-surface px-2.5 py-1 text-xs placeholder:text-faint"
        />
        {broken && (
          <Button onClick={() => void run(api.repairSkills)}>
            {t("lib.repair")}
          </Button>
        )}
        <ShareAllButton
          names={view.skills
            .filter((s) => s.home === "library")
            .map((s) => s.name)}
        />
      </div>
      {!view.skills.length && (
        <p className="px-3 py-4 text-xs text-faint">{t("lib.noSkills")}</p>
      )}
      <SkillGroup title={t("lib.inLibrary")} skills={lib} onClick={click} />
      {own.length > 0 && (
        <SkillGroup
          title={t("lib.ownOnly")}
          help={t("lib.ownOnly.help")}
          skills={own}
          onClick={click}
          onShare={(s) =>
            void run(() => api.shareSkill(s.name, s.home as Agent))
          }
        />
      )}
      <div className="mx-3 mb-3 overflow-hidden rounded-[14px] border border-line bg-surface p-3">
        <p className="mb-1.5 text-2xs text-muted">{t("lib.addSkill")}</p>
        <div className="flex gap-1">
          <input
            value={path}
            onChange={(e) => setPath(e.target.value)}
            placeholder="C:/…/mon-skill"
            aria-label={t("lib.addSkill")}
            className="min-w-0 flex-1 rounded-lg border border-line bg-bg px-2.5 py-1 font-mono text-2xs placeholder:text-faint"
          />
          {inTauri && (
            <Button onClick={async () => setPath((await pickFolder()) ?? path)}>
              {t("lib.browse")}
            </Button>
          )}
          <Button
            primary
            disabled={!path.trim()}
            onClick={() =>
              void run(() => api.addSkill(path)).then(() => setPath(""))
            }
          >
            {t("lib.add")}
          </Button>
        </div>
      </div>
    </>
  );
}

function SkillGroup({
  title,
  help,
  skills,
  onClick,
  onShare,
}: {
  title: string;
  help?: string;
  skills: SkillView[];
  onClick: (s: SkillView, a: Agent) => void;
  onShare?: (s: SkillView) => void;
}) {
  const t = useT();
  if (!skills.length) return null;
  return (
    <section className="mx-3 mb-3 overflow-hidden rounded-[14px] border border-line bg-surface">
      <div className="flex items-center gap-2 border-b border-line px-3 py-2">
        <span className="flex-1 text-2xs font-medium text-muted">
          {title}{" "}
          <span className="rounded-full bg-raised px-1.5 text-faint">
            {skills.length}
          </span>
        </span>
        {!onShare && <ShareHead />}
        <AgentHeads />
      </div>
      {help && <p className="px-3 pt-1.5 text-2xs text-faint">{help}</p>}
      <ul className="divide-y divide-line/60">
        {skills.map((s) => (
          <li
            key={`${s.home}:${s.name}`}
            className="flex items-center gap-2 px-3 py-1.5 transition-colors duration-100 hover:bg-raised/50"
          >
            <span className="min-w-0 flex-1" title={s.path}>
              <span className="block truncate font-mono text-xs">{s.name}</span>
              {s.description && (
                <span className="block truncate text-2xs text-faint">
                  {s.description}
                </span>
              )}
            </span>
            {onShare && (
              <button
                onClick={() => onShare(s)}
                className="press shrink-0 rounded-lg border border-accent/50 px-2 py-0.5 text-2xs font-medium text-accent hover:bg-accent/10"
              >
                {t("lib.share")}
              </button>
            )}
            {!onShare && <ShareToggle kind="skills" name={s.name} />}
            <span className="flex shrink-0 gap-1">
              {AGENTS.map((a) => (
                <SkillCell
                  key={a}
                  state={s.agents[a]}
                  shareable={s.home !== "library"}
                  agent={a}
                  onClick={() => onClick(s, a)}
                />
              ))}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function SkillCell({
  state,
  agent,
  shareable,
  onClick,
}: {
  state: SkillLink;
  agent: Agent;
  shareable: boolean;
  onClick: () => void;
}) {
  const t = useT();
  const title = `${AGENT_LABEL[agent]} : ${t(state === "off" && shareable ? "lib.state.offShare" : (`lib.state.${state}` as Key))}`;
  const clickable =
    state === "linked" ||
    state === "off" ||
    state === "copy" ||
    state === "broken";
  const inner =
    state === "linked" || state === "off" ? (
      // Même élément allumé ou éteint : la coche grandit en place au lieu de surgir.
      <span className="relative grid size-5 place-items-center">
        <span className="absolute inset-0 rounded-full border border-dashed border-line" />
        <span
          data-on={state === "linked"}
          className="pop absolute inset-0 grid place-items-center rounded-full bg-accent text-[11px] text-bg"
        >
          ✓
        </span>
      </span>
    ) : state === "own" ? (
      <span className="grid size-5 place-items-center rounded-full bg-raised text-[11px] text-fg ring-1 ring-line">
        ✓
      </span>
    ) : state === "native" ? (
      <span className="rounded bg-ok/15 px-1 text-2xs text-ok">
        {t("lib.auto")}
      </span>
    ) : state === "copy" ? (
      <span className="rounded bg-warn/15 px-1 text-2xs text-warn">
        {t("lib.copy")}
      </span>
    ) : state === "broken" ? (
      <span className="rounded bg-bad/15 px-1 text-2xs text-bad">
        {t("lib.broken")}
      </span>
    ) : null;
  return clickable ? (
    <button
      onClick={onClick}
      title={title}
      aria-label={title}
      aria-pressed={state === "linked"}
      className="press grid w-12 place-items-center rounded-lg py-0.5 hover:bg-raised"
    >
      {inner}
    </button>
  ) : (
    <span
      title={title}
      aria-label={title}
      className="grid w-12 place-items-center py-0.5"
    >
      {inner}
    </span>
  );
}

// ---------------------------------------------------------------- MCP

function Mcp({
  view,
  run,
}: {
  view: LibraryView;
  run: (f: () => Promise<LibraryView>) => Promise<void>;
}) {
  const t = useT();
  const [editing, setEditing] = useState<McpServer | "new" | null>(null);
  const [tests, setTests] = useState<Record<string, McpTest | "running">>({});
  const drift = view.mcp.some((s) =>
    Object.values(s.state).some(
      (x) => x === "differs" || x === "missing" || x === "extra",
    ),
  );

  const test = async (name: string) => {
    setTests((x) => ({ ...x, [name]: "running" }));
    const r = await api
      .testMcp(name)
      .catch((e: Error) => ({ ok: false, ms: 0, error: e.message }));
    setTests((x) => ({ ...x, [name]: r }));
  };

  if (editing)
    return (
      <McpForm
        initial={editing === "new" ? null : editing}
        onCancel={() => setEditing(null)}
        onSave={async (server, secrets) => {
          await run(() =>
            api.saveMcp(
              server,
              editing === "new" ? undefined : editing.name,
              secrets,
            ),
          );
          setEditing(null);
        }}
      />
    );

  return (
    <>
      <p className="px-3 pt-3 pb-2 text-2xs leading-relaxed text-faint">
        {t("lib.mcp.lead")}
      </p>
      <div className="flex items-center gap-2 px-3 pb-2">
        <Button primary onClick={() => setEditing("new")}>
          + {t("lib.newServer")}
        </Button>
        <span className="ml-auto" />
        <Button disabled={!drift} onClick={() => void run(api.syncMcp)}>
          {t("lib.sync")}
        </Button>
      </div>
      {!view.mcp.length && (
        <p className="px-3 py-4 text-xs text-faint">{t("lib.noServers")}</p>
      )}
      {view.mcp.length > 0 && (
        <section className="mx-3 mb-3 overflow-hidden rounded-[14px] border border-line bg-surface">
          <div className="flex items-center gap-2 border-b border-line px-3 py-2">
            <span className="flex-1 text-2xs font-medium text-muted">
              {t("lib.mcp")}
            </span>
            <ShareHead />
            <AgentHeads />
          </div>
          <ul className="divide-y divide-line">
            {view.mcp.map((s) => (
              <McpRow
                key={s.name}
                s={s}
                test={tests[s.name]}
                onTest={() => void test(s.name)}
                onEdit={() => setEditing(s)}
                run={run}
              />
            ))}
          </ul>
        </section>
      )}
      {view.outside.length > 0 && (
        <section className="mx-3 mb-3 overflow-hidden rounded-[14px] border border-line bg-surface">
          <div className="border-b border-line px-3 py-2 text-2xs font-medium text-muted">
            {t("lib.outside")}
          </div>
          <p className="px-3 pt-1.5 text-2xs text-faint">
            {t("lib.outside.help")}
          </p>
          <ul>
            {view.outside.map((o) => (
              <li
                key={`${o.agent}:${o.name}`}
                className="flex items-center gap-2 px-3 py-1.5"
              >
                <AgentIcon agent={o.agent} size={15} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-mono text-xs">
                    {o.name}
                  </span>
                  <span className="block truncate font-mono text-2xs text-faint">
                    {summary(o.server)}
                  </span>
                </span>
                <Button
                  onClick={() => void run(() => api.adoptMcp(o.agent, o.name))}
                >
                  {t("lib.adopt")}
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

function summary(s: McpServer): string {
  return s.transport === "stdio"
    ? [s.command, ...(s.args ?? [])].join(" ")
    : `${s.transport} ${s.url}`;
}

function McpRow({
  s,
  test,
  onTest,
  onEdit,
  run,
}: {
  s: McpView;
  test?: McpTest | "running";
  onTest: () => void;
  onEdit: () => void;
  run: (f: () => Promise<LibraryView>) => Promise<void>;
}) {
  const t = useT();
  return (
    <li className="px-3 py-2 transition-colors duration-100 hover:bg-raised/50">
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            <span className="truncate font-mono text-xs font-medium">
              {s.name}
            </span>
            <span className="rounded bg-raised px-1 text-2xs text-faint">
              {s.transport}
            </span>
            {!!s.secrets?.length && (
              <span
                className="rounded bg-accent/15 px-1 text-2xs text-accent"
                title={t("lib.secret.help")}
              >
                🔒 {s.secrets.length}
              </span>
            )}
          </span>
          <span
            className="block truncate font-mono text-2xs text-faint"
            title={summary(s)}
          >
            {summary(s)}
          </span>
        </span>
        <ShareToggle kind="mcp" name={s.name} />
        <span className="flex shrink-0 gap-1">
          {AGENTS.map((a) => (
            <McpCell
              key={a}
              s={s}
              agent={a}
              onToggle={(on) => void run(() => api.setMcpAgent(s.name, a, on))}
            />
          ))}
        </span>
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-1.5">
        <Button disabled={test === "running"} onClick={onTest}>
          {test === "running" ? t("lib.testing") : t("lib.test")}
        </Button>
        <Button onClick={onEdit}>{t("lib.edit")}</Button>
        <Button
          danger
          onClick={() =>
            confirm(fill(t("lib.confirmDelete"), { name: s.name })) &&
            void run(() => api.deleteMcp(s.name))
          }
        >
          {t("lib.delete")}
        </Button>
        {test && test !== "running" && (
          <span
            className={`unfold min-w-0 flex-1 truncate text-2xs ${test.ok ? "text-ok" : "text-bad"}`}
            title={test.error}
          >
            {test.ok
              ? `✓ ${test.server ?? ""}${test.tools !== undefined ? ` · ${test.tools} ${t("lib.tools")}` : ""} · ${(test.ms / 1000).toFixed(1)} s`
              : `✕ ${test.error}`}
          </span>
        )}
      </div>
      {s.note && <p className="mt-1 text-2xs text-faint">{s.note}</p>}
    </li>
  );
}

function McpCell({
  s,
  agent,
  onToggle,
}: {
  s: McpView;
  agent: Agent;
  onToggle: (on: boolean) => void;
}) {
  const t = useT();
  const st = s.state[agent];
  const unsupported = agent === "codex" && s.transport === "sse";
  const title = `${AGENT_LABEL[agent]} : ${unsupported ? t("lib.codexSse") : t(`lib.mcpState.${st}` as Key)}`;
  const tone =
    st === "ok"
      ? "bg-accent text-bg"
      : st === "differs" || st === "missing"
        ? "bg-warn text-bg"
        : st === "extra"
          ? "bg-bad/20 text-bad ring-1 ring-bad/50"
          : "border border-dashed border-line";
  return (
    <button
      disabled={unsupported}
      onClick={() => onToggle(!s.agents[agent])}
      title={title}
      aria-label={title}
      aria-pressed={s.agents[agent]}
      className="press grid w-12 place-items-center rounded-lg py-0.5 hover:bg-raised disabled:opacity-30"
    >
      <span
        className={`grid size-5 place-items-center rounded-full text-[11px] transition-colors duration-150 ${tone}`}
      >
        {s.agents[agent]
          ? st === "ok"
            ? "✓"
            : "!"
          : st === "extra"
            ? "!"
            : ""}
      </span>
    </button>
  );
}

type Row = { k: string; v: string; secret?: boolean };

function McpForm({
  initial,
  onCancel,
  onSave,
}: {
  initial: McpServer | null;
  onCancel: () => void;
  onSave: (s: McpServer, secrets: Record<string, string>) => Promise<void>;
}) {
  const t = useT();
  const [name, setName] = useState(initial?.name ?? "");
  const [transport, setTransport] = useState<Transport>(
    initial?.transport ?? "stdio",
  );
  const [command, setCommand] = useState(initial?.command ?? "");
  const [args, setArgs] = useState((initial?.args ?? []).join("\n"));
  const [url, setUrl] = useState(initial?.url ?? "");
  const [env, setEnv] = useState<Row[]>(() =>
    Object.entries(initial?.env ?? {}).map(([k, v]) => ({
      k,
      v,
      secret: initial?.secrets?.includes(k),
    })),
  );
  const [headers, setHeaders] = useState<Row[]>(() =>
    Object.entries(initial?.headers ?? {}).map(([k, v]) => ({ k, v })),
  );
  const [agents, setAgents] = useState<Record<Agent, boolean>>(
    initial?.agents ?? { claude: true, codex: true, kimi: true },
  );
  const [busy, setBusy] = useState(false);
  const known = useMemo(() => new Set(initial?.secrets ?? []), [initial]);

  const save = async () => {
    setBusy(true);
    const secrets: Record<string, string> = {};
    for (const r of env) if (r.secret && r.v) secrets[r.k] = r.v;
    const server: McpServer = {
      name,
      transport,
      agents,
      ...(initial?.note ? { note: initial.note } : {}),
      ...(transport === "stdio"
        ? {
            command,
            args: args
              .split("\n")
              .map((a) => a.trim())
              .filter(Boolean),
            env: Object.fromEntries(
              env
                .filter((r) => r.k.trim())
                .map((r) => [r.k.trim(), r.secret ? "" : r.v]),
            ),
            secrets: env
              .filter((r) => r.secret && r.k.trim())
              .map((r) => r.k.trim()),
          }
        : {
            url,
            headers: Object.fromEntries(
              headers.filter((r) => r.k.trim()).map((r) => [r.k.trim(), r.v]),
            ),
          }),
    };
    await onSave(server, secrets).finally(() => setBusy(false));
  };

  const field =
    "w-full rounded-lg border border-line bg-bg px-2.5 py-1 font-mono text-xs placeholder:text-faint";
  return (
    <div className="enter m-3 space-y-3 rounded-[14px] border border-line bg-surface p-3">
      <label className="block">
        <span className="mb-1 block text-2xs text-muted">{t("lib.name")}</span>
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          className={field}
          placeholder="github"
        />
      </label>
      <Segmented
        value={transport}
        onChange={setTransport}
        options={[
          { value: "stdio", label: "stdio" },
          { value: "http", label: "http" },
          { value: "sse", label: "sse" },
        ]}
      />
      {transport === "stdio" ? (
        <>
          <label className="block">
            <span className="mb-1 block text-2xs text-muted">
              {t("lib.command")}
            </span>
            <input
              value={command}
              onChange={(e) => setCommand(e.target.value)}
              className={field}
              placeholder="npx"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-2xs text-muted">
              {t("lib.args")}
            </span>
            <textarea
              value={args}
              onChange={(e) => setArgs(e.target.value)}
              rows={3}
              className={field}
              placeholder={"-y\n@modelcontextprotocol/server-github"}
            />
          </label>
          <Rows
            label={t("lib.env")}
            rows={env}
            setRows={setEnv}
            secrets
            known={known}
          />
        </>
      ) : (
        <>
          <label className="block">
            <span className="mb-1 block text-2xs text-muted">
              {t("lib.url")}
            </span>
            <input
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              className={field}
              placeholder="https://…/mcp"
            />
          </label>
          <Rows label={t("lib.headers")} rows={headers} setRows={setHeaders} />
        </>
      )}
      <div>
        <span className="mb-1 block text-2xs text-muted">
          {t("lib.enabledFor")}
        </span>
        <div className="flex gap-3">
          {AGENTS.map((a) => (
            <label key={a} className="flex items-center gap-1.5 text-xs">
              <input
                type="checkbox"
                checked={agents[a]}
                disabled={a === "codex" && transport === "sse"}
                onChange={(e) =>
                  setAgents({ ...agents, [a]: e.target.checked })
                }
                className="size-4 accent-(--accent)"
              />
              <AgentIcon agent={a} size={14} /> {AGENT_LABEL[a]}
            </label>
          ))}
        </div>
      </div>
      <div className="flex gap-2">
        <Button
          primary
          disabled={
            busy ||
            !name.trim() ||
            (transport === "stdio" ? !command.trim() : !url.trim())
          }
          onClick={() => void save()}
        >
          {t("lib.save")}
        </Button>
        <Button onClick={onCancel}>{t("lib.cancel")}</Button>
      </div>
    </div>
  );
}

function Rows({
  label,
  rows,
  setRows,
  secrets,
  known,
}: {
  label: string;
  rows: Row[];
  setRows: (r: Row[]) => void;
  secrets?: boolean;
  known?: Set<string>;
}) {
  const t = useT();
  const set = (i: number, patch: Partial<Row>) =>
    setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <div>
      <span className="mb-1 block text-2xs text-muted">{label}</span>
      <div className="space-y-1">
        {rows.map((r, i) => (
          <div key={i} className="flex items-center gap-1">
            <input
              value={r.k}
              onChange={(e) => set(i, { k: e.target.value })}
              placeholder="NOM"
              aria-label="nom"
              className="w-36 rounded-lg border border-line bg-bg px-2 py-0.5 font-mono text-2xs placeholder:text-faint"
            />
            <input
              type={r.secret ? "password" : "text"}
              value={r.v}
              onChange={(e) => set(i, { v: e.target.value })}
              placeholder={
                r.secret && known?.has(r.k) ? t("lib.keepSecret") : "valeur"
              }
              aria-label="valeur"
              className="min-w-0 flex-1 rounded-lg border border-line bg-bg px-2 py-0.5 font-mono text-2xs placeholder:text-faint"
            />
            {secrets && (
              <label
                className="flex items-center gap-1 text-2xs text-muted"
                title={t("lib.secret.help")}
              >
                <input
                  type="checkbox"
                  checked={!!r.secret}
                  onChange={(e) => set(i, { secret: e.target.checked })}
                  className="accent-(--accent)"
                />
                {t("lib.secret")}
              </label>
            )}
            <button
              onClick={() => setRows(rows.filter((_, j) => j !== i))}
              className="px-1 text-faint hover:text-bad"
              aria-label={t("lib.delete")}
            >
              ✕
            </button>
          </div>
        ))}
        <button
          onClick={() => setRows([...rows, { k: "", v: "" }])}
          className="text-2xs text-accent"
        >
          {t("lib.addRow")}
        </button>
      </div>
    </div>
  );
}

function ShareAllButton({ names }: { names: string[] }) {
  const t = useT();
  const { share, all } = useContext(ShareCtx);
  if (!share?.enabled || !names.length) return null;
  const every = names.every((n) => share.shared.skills.includes(n));
  return (
    <Button onClick={() => all("skills", every ? [] : names)}>
      {t(every ? "share.unshareAll" : "share.shareAll")}
    </Button>
  );
}
