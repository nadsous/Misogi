import { useEffect, useState } from "react";
import {
  api,
  type PeerCatalog,
  type SharePeer,
  type ShareView,
  type SkillPreview,
} from "../api";
import { useT } from "../i18n";
import { Button } from "./ui";

const fill = (s: string, vars: Record<string, string | number>) =>
  s.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? ""));
const kb = (n: number) =>
  n < 1024
    ? `${n} o`
    : n < 1024 * 1024
      ? `${(n / 1024).toFixed(0)} Ko`
      : `${(n / 1024 / 1024).toFixed(1)} Mo`;

/** Partage entre proches : association, ce que je partage, ce que les autres partagent. */
export function Share({
  share,
  setShare,
  onLibraryChanged,
}: {
  share: ShareView | null;
  setShare: (v: ShareView) => void;
  onLibraryChanged: () => void;
}) {
  const t = useT();
  const [error, setError] = useState<string | null>(null);
  const [addr, setAddr] = useState("");
  const [name, setName] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  // La découverte et les réponses d'association arrivent en continu.
  useEffect(() => {
    const id = setInterval(
      () =>
        void api
          .share()
          .then(setShare)
          .catch(() => {}),
      2000,
    );
    return () => clearInterval(id);
  }, [setShare]);

  const run = async (f: () => Promise<ShareView>) => {
    try {
      setShare(await f());
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  if (!share) return null;
  const busy = share.outgoing.filter((o) => o.status === "pending");

  return (
    <div className="pb-6">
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
      <p className="px-3 pt-3 pb-2 text-2xs leading-relaxed text-faint">
        {t("share.lead")}
      </p>

      <section className="mx-3 mb-3 rounded-[14px] border border-line bg-surface p-3">
        <label className="flex items-center gap-2 text-xs font-medium">
          <input
            type="checkbox"
            checked={share.enabled}
            onChange={(e) =>
              void run(() => api.shareSettings({ enabled: e.target.checked }))
            }
            className="size-4 accent-(--accent)"
          />
          {t("share.enable")}
          {share.enabled && (
            <span
              className={`ml-auto size-2 rounded-full ${share.listening ? "bg-ok" : "bg-bad"}`}
              title={
                share.listening ? t("share.listening") : t("share.notListening")
              }
            />
          )}
        </label>
        {share.error && (
          <p className="mt-1.5 text-2xs text-warn">{share.error}</p>
        )}
        {share.enabled && (
          <div className="mt-2.5 space-y-1.5 text-2xs">
            <div className="flex items-center gap-2">
              <span className="w-24 shrink-0 text-muted">
                {t("share.myName")}
              </span>
              <input
                value={name ?? share.me.name}
                onChange={(e) => setName(e.target.value)}
                onBlur={() =>
                  name !== null &&
                  name !== share.me.name &&
                  void run(() => api.shareSettings({ name })).then(() =>
                    setName(null),
                  )
                }
                className="min-w-0 flex-1 rounded-lg border border-line bg-bg px-2 py-0.5 text-xs"
              />
            </div>
            <div className="flex items-center gap-2">
              <span className="w-24 shrink-0 text-muted">
                {t("share.myAddress")}
              </span>
              <span className="font-mono select-all">
                {share.me.addresses
                  .map((a) => `${a}:${share.me.port}`)
                  .join("  ·  ") || "—"}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <span className="w-24 shrink-0 text-muted">
                {t("share.myKey")}
              </span>
              <span className="font-mono">{share.me.fingerprint}</span>
            </div>
            <p className="pt-1 text-faint">
              {fill(t("share.sharedCount"), {
                skills: share.shared.skills.length,
                mcp: share.shared.mcp.length,
              })}
            </p>
          </div>
        )}
      </section>

      {share.incoming.map((i) => (
        <section
          key={i.id}
          className="enter mx-3 mb-3 rounded-[14px] border border-accent/60 bg-accent/10 p-3"
          aria-live="polite"
        >
          <p className="text-xs">
            {fill(t("share.incoming"), { name: i.name, addr: i.addr })}
          </p>
          <p className="mt-2 text-center font-mono text-3xl font-semibold tracking-[0.2em] tabular-nums">
            {i.code}
          </p>
          <p className="mt-1 text-center text-2xs text-muted">
            {t("share.compare")}
          </p>
          <div className="mt-2 flex justify-center gap-2">
            <Button
              primary
              onClick={() => void run(() => api.shareAnswer(i.id, true))}
            >
              {t("share.accept")}
            </Button>
            <Button
              danger
              onClick={() => void run(() => api.shareAnswer(i.id, false))}
            >
              {t("share.refuse")}
            </Button>
          </div>
        </section>
      ))}

      {share.outgoing.map((o) => (
        <section
          key={o.id}
          className="enter mx-3 mb-3 rounded-[14px] border border-line bg-surface p-3"
        >
          {o.status === "pending" ? (
            <>
              <p className="text-xs">
                {fill(t("share.waiting"), { name: o.name })}
              </p>
              <p className="mt-2 text-center font-mono text-3xl font-semibold tracking-[0.2em] tabular-nums">
                {o.code}
              </p>
              <p className="mt-1 text-center text-2xs text-muted">
                {t("share.compareThem")}
              </p>
            </>
          ) : (
            <p className="text-xs text-bad">
              {fill(t("share.refused"), { name: o.name })}
            </p>
          )}
          <div className="mt-2 flex justify-center">
            <Button onClick={() => void run(() => api.shareCancel(o.id))}>
              {o.status === "pending" ? t("lib.cancel") : "OK"}
            </Button>
          </div>
        </section>
      ))}

      {share.enabled && (
        <>
          <section className="mx-3 mb-3 overflow-hidden rounded-[14px] border border-line bg-surface">
            <Heading>{t("share.peers")}</Heading>
            {!share.peers.length && (
              <p className="px-3 py-2 text-2xs text-faint">
                {t("share.noPeers")}
              </p>
            )}
            <ul className="divide-y divide-line/60">
              {share.peers.map((p) => (
                <PeerRow
                  key={p.id}
                  p={p}
                  open={open === p.id}
                  onToggle={() => setOpen(open === p.id ? null : p.id)}
                  onForget={() =>
                    confirm(fill(t("share.confirmForget"), { name: p.name })) &&
                    void run(() => api.shareForget(p.id))
                  }
                  onInstalled={onLibraryChanged}
                />
              ))}
            </ul>
          </section>

          <section className="mx-3 mb-3 overflow-hidden rounded-[14px] border border-line bg-surface">
            <Heading>{t("share.nearby")}</Heading>
            {!share.nearby.length && (
              <p className="px-3 py-2 text-2xs text-faint">
                {t("share.noNearby")}
              </p>
            )}
            <ul>
              {share.nearby.map((n) => (
                <li
                  key={n.id}
                  className="enter flex items-center gap-2 px-3 py-1.5"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs">{n.name}</span>
                    <span className="block font-mono text-2xs text-faint">
                      {n.addr} · {n.fingerprint}
                    </span>
                  </span>
                  <Button
                    primary
                    disabled={busy.length > 0}
                    onClick={() => void run(() => api.sharePair(n.id))}
                  >
                    {t("share.pair")}
                  </Button>
                </li>
              ))}
            </ul>
            <div className="border-t border-line/60 px-3 py-2.5">
              <p className="mb-1 text-2xs text-muted">{t("share.byAddress")}</p>
              <div className="flex gap-1">
                <input
                  value={addr}
                  onChange={(e) => setAddr(e.target.value)}
                  placeholder="192.168.1.20"
                  aria-label={t("share.byAddress")}
                  className="min-w-0 flex-1 rounded-lg border border-line bg-bg px-2.5 py-1 font-mono text-2xs placeholder:text-faint"
                />
                <Button
                  disabled={!addr.trim() || busy.length > 0}
                  onClick={() =>
                    void run(() => api.shareConnect(addr)).then(() =>
                      setAddr(""),
                    )
                  }
                >
                  {t("share.pair")}
                </Button>
              </div>
              <p className="mt-1.5 text-2xs text-faint">
                {t("share.firewall")}
              </p>
            </div>
          </section>
        </>
      )}
    </div>
  );
}

function Heading({ children }: { children: React.ReactNode }) {
  return (
    <div className="border-b border-line px-3 py-2 text-2xs font-medium text-muted">
      {children}
    </div>
  );
}

function PeerRow({
  p,
  open,
  onToggle,
  onForget,
  onInstalled,
}: {
  p: SharePeer;
  open: boolean;
  onToggle: () => void;
  onForget: () => void;
  onInstalled: () => void;
}) {
  const t = useT();
  return (
    <li>
      <div className="flex items-center gap-2 px-3 py-2 transition-colors duration-100 hover:bg-raised/50">
        <button
          onClick={onToggle}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
          aria-expanded={open}
        >
          <span
            className={`size-2 shrink-0 rounded-full ${p.online ? "bg-ok" : "bg-line"}`}
            title={p.online ? t("share.online") : t("share.offline")}
          />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-xs font-medium">{p.name}</span>
            <span className="block font-mono text-2xs text-faint">
              {p.addr} · {p.fingerprint}
            </span>
          </span>
          {p.updates > 0 && (
            <span className="rounded-full bg-warn/20 px-1.5 text-2xs text-warn">
              {fill(t("share.updatesBadge"), { n: p.updates })}
            </span>
          )}
          {p.news > 0 && (
            <span className="rounded-full bg-accent/20 px-1.5 text-2xs text-accent">
              {fill(t("share.newsBadge"), { n: p.news })}
            </span>
          )}
          <svg
            width="12"
            height="12"
            viewBox="0 0 12 12"
            aria-hidden
            className={`shrink-0 text-faint transition-transform duration-200 ease-[var(--ease-out)] ${open ? "rotate-90" : ""}`}
          >
            <path
              d="M4.5 2.5L8 6l-3.5 3.5"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
        <button
          onClick={onForget}
          className="press rounded-lg px-1.5 py-0.5 text-2xs text-faint hover:bg-bad/10 hover:text-bad"
        >
          {t("share.forget")}
        </button>
      </div>
      {open && (
        <div className="unfold">
          <PeerCatalogView peer={p} onInstalled={onInstalled} />
        </div>
      )}
    </li>
  );
}

function PeerCatalogView({
  peer,
  onInstalled,
}: {
  peer: SharePeer;
  onInstalled: () => void;
}) {
  const t = useT();
  const [cat, setCat] = useState<PeerCatalog | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<SkillPreview | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const load = () =>
    api
      .peerCatalog(peer.id)
      .then((c) => (setCat(c), setError(null)))
      .catch((e: Error) => setError(e.message));
  useEffect(() => void load(), [peer.id]);

  const act = async (key: string, f: () => Promise<unknown>, msg: string) => {
    setBusy(key);
    try {
      await f();
      setDone(msg);
      setPreview(null);
      onInstalled();
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  if (error) return <p className="px-3 pb-2 text-2xs text-bad">{error}</p>;
  if (!cat) return <p className="px-3 pb-2 text-2xs text-faint">…</p>;

  if (preview)
    return (
      <div className="enter mx-3 mb-3 rounded-[14px] border border-line bg-bg p-3">
        <div className="flex items-center gap-2">
          <span className="font-mono text-xs font-medium">{preview.name}</span>
          <span className="text-2xs text-faint">
            {preview.files.length} {t("share.files")} · {kb(preview.bytes)}
          </span>
          <button
            onClick={() => setPreview(null)}
            aria-label="fermer"
            className="press ml-auto rounded-lg px-1.5 text-2xs text-muted hover:bg-raised hover:text-fg"
          >
            ✕
          </button>
        </div>
        {preview.scripts && (
          <p className="mt-2 rounded-md bg-warn/15 px-2 py-1.5 text-2xs text-warn">
            {t("share.scriptsWarning")}
          </p>
        )}
        <pre className="mt-2 max-h-56 overflow-auto rounded-lg border border-line/60 bg-surface p-2.5 font-mono text-2xs whitespace-pre-wrap">
          {preview.skillMd}
        </pre>
        <ul className="mt-2 max-h-32 overflow-auto font-mono text-2xs">
          {preview.files.map((f) => (
            <li
              key={f.path}
              className={`flex gap-2 ${f.script ? "text-warn" : "text-faint"}`}
            >
              <span className="flex-1 truncate">{f.path}</span>
              <span>{kb(f.bytes)}</span>
            </li>
          ))}
        </ul>
        <div className="mt-2 flex gap-2">
          <Button
            primary
            disabled={!!busy}
            onClick={() =>
              void act(
                preview.name,
                () => api.peerInstall(peer.id, preview.name, preview.hash),
                fill(t("share.installedMsg"), { name: preview.name }),
              )
            }
          >
            {busy ? "…" : t("share.install")}
          </Button>
          <Button onClick={() => setPreview(null)}>{t("lib.cancel")}</Button>
        </div>
      </div>
    );

  return (
    <div className="pb-2">
      {done && (
        <p className="enter mx-3 mb-1 rounded-lg bg-ok/10 px-2 py-1 text-2xs text-ok">
          {done}
        </p>
      )}
      {!cat.skills.length && !cat.mcp.length && (
        <p className="px-3 py-1 text-2xs text-faint">
          {t("share.nothingShared")}
        </p>
      )}
      <ul>
        {cat.skills.map((s) => (
          <li key={s.name} className="flex items-center gap-2 py-1 pr-3 pl-7">
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-1.5">
                <span className="truncate font-mono text-xs">{s.name}</span>
                {s.scripts && (
                  <span
                    className="rounded bg-warn/15 px-1 text-2xs text-warn"
                    title={t("share.scriptsWarning")}
                  >
                    scripts
                  </span>
                )}
              </span>
              <span className="block truncate text-2xs text-faint">
                {s.description}
              </span>
            </span>
            <StatusAction
              status={s.status}
              busy={busy === s.name}
              onClick={() =>
                s.status === "update"
                  ? void act(
                      s.name,
                      () => api.peerInstall(peer.id, s.name, s.hash),
                      fill(t("share.updatedMsg"), { name: s.name }),
                    )
                  : void api
                      .peerPreview(peer.id, s.name)
                      .then(setPreview, (e: Error) => setError(e.message))
              }
            />
          </li>
        ))}
        {cat.mcp.map((m) => (
          <li
            key={`mcp:${m.name}`}
            className="flex items-center gap-2 py-1 pr-3 pl-7"
          >
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-1.5">
                <span className="truncate font-mono text-xs">{m.name}</span>
                <span className="rounded bg-raised px-1 text-2xs text-faint">
                  MCP {m.transport}
                </span>
              </span>
              <span className="block truncate font-mono text-2xs text-faint">
                {m.transport === "stdio"
                  ? [m.command, ...(m.args ?? [])].join(" ")
                  : m.url}
                {m.envKeys.length > 0 && ` · ${m.envKeys.join(", ")}`}
              </span>
            </span>
            <StatusAction
              status={m.status}
              busy={busy === `mcp:${m.name}`}
              onClick={() =>
                void act(
                  `mcp:${m.name}`,
                  () => api.peerInstallMcp(peer.id, m.name),
                  fill(t("share.mcpAddedMsg"), { name: m.name }),
                )
              }
            />
          </li>
        ))}
      </ul>
    </div>
  );
}

function StatusAction({
  status,
  busy,
  onClick,
}: {
  status: PeerCatalog["skills"][number]["status"];
  busy: boolean;
  onClick: () => void;
}) {
  const t = useT();
  if (status === "installed")
    return (
      <span className="shrink-0 text-2xs text-ok">✓ {t("share.have")}</span>
    );
  if (status === "conflict")
    return (
      <span
        className="shrink-0 text-2xs text-warn"
        title={t("share.conflictHelp")}
      >
        {t("share.conflict")}
      </span>
    );
  return (
    <Button disabled={busy} onClick={onClick}>
      {busy ? "…" : status === "update" ? t("share.update") : t("share.get")}
    </Button>
  );
}
