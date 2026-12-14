// Bibliothèque : tes skills et tes serveurs MCP, partagés entre Claude, Codex et Kimi.
//
// Skills : la bibliothèque est ~/.agents/skills (le dossier de `npx skills`). Codex et Kimi le lisent d'eux-mêmes ;
// Claude ne lit que ~/.claude/skills, où Misogi pose une jonction (Windows, sans droits admin) ou un lien symbolique
// vers chaque skill. Un skill propre à une IA peut rejoindre la bibliothèque : il y est déplacé, et Claude garde un lien.
//
// MCP : la liste fait foi pour les serveurs qu'elle contient (~/.misogi/library/mcp.json), importée une fois depuis
// les trois IA puis écrite dans le format de chacune :
//   - Claude : mcpServers de ~/.claude.json (portée utilisateur) ;
//   - Kimi : ~/.kimi/mcp.json ;
//   - Codex : tables [mcp_servers.x] dans un bloc délimité de ~/.codex/config.toml.
// Les serveurs ajoutés à la main dans une IA et absents de la liste ne sont jamais touchés. Chaque fichier est
// sauvegardé (<fichier>.misogi-backup) avant la première écriture. Les variables marquées secrètes vont dans le
// trousseau : l'IA lance alors `misogi mcp-run <nom>`, qui les ajoute à l'environnement du serveur.

import { spawn, execFileSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { parse as parseToml, stringify as stringifyToml } from "smol-toml";
import { misogiHome } from "./config.js";
import { stableHookScript } from "./install.js";
import { getMcpSecret, setMcpSecret } from "./keys.js";
import { agentHome, portablePath, which } from "./platform.js";
import type { Agent } from "./types.js";

export const LIBRARY_AGENTS: Agent[] = ["claude", "codex", "kimi"];

// ---------------------------------------------------------------- Skills

/** Où en est un skill pour une IA. */
export type SkillLink =
  | "linked" // lien Misogi vers la bibliothèque
  | "native" // l'IA lit la bibliothèque d'elle-même
  | "own" // dossier propre à cette IA
  | "copy" // une copie porte le même nom que le skill de la bibliothèque (c'est elle que l'IA voit)
  | "broken" // lien dont la cible a disparu
  | "off";

export interface SkillView {
  name: string;
  description: string;
  /** library, ou l'IA où le skill vit seul. */
  home: "library" | Agent;
  path: string;
  agents: Record<Agent, SkillLink>;
}

export function libraryDir(): string {
  return process.env.MISOGI_SKILLS_DIR || join(homedir(), ".agents", "skills");
}

export function agentSkillDir(agent: Agent): string {
  return join(agentHome(agent), "skills");
}

/** Codex et Kimi lisent ~/.agents/skills nativement (vérifié : Codex 0.177, Kimi 1.30). */
const READS_LIBRARY: Record<Agent, boolean> = { claude: false, codex: true, kimi: true };

interface Entry {
  name: string;
  path: string;
  link: string | null; // cible si lien
  broken: boolean;
}

function entries(dir: string): Entry[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const out: Entry[] = [];
  for (const name of names) {
    if (name.startsWith(".")) continue;
    const path = join(dir, name);
    let st;
    try {
      st = lstatSync(path);
    } catch {
      continue;
    }
    if (st.isSymbolicLink()) {
      let target = "";
      try {
        target = resolve(dir, readlinkSync(path).replace(/^\\\\\?\\/, ""));
      } catch {
        // illisible : traité comme cassé
      }
      out.push({ name, path, link: target, broken: !target || !existsSync(target) });
    } else if (st.isDirectory()) out.push({ name, path, link: null, broken: false });
  }
  return out;
}

function samePathish(a: string, b: string): boolean {
  const n = (p: string) => {
    const s = portablePath(resolve(p)).replace(/\/+$/, "");
    return process.platform === "win32" ? s.toLowerCase() : s;
  };
  return n(a) === n(b);
}

/** Nom et description lus dans l'en-tête de SKILL.md. */
export function skillMeta(dir: string): { name?: string; description: string } | null {
  const file = join(dir, "SKILL.md");
  if (!existsSync(file)) return null;
  const text = readFileSync(file, "utf8").slice(0, 4000);
  const head = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? "";
  const field = (k: string) => {
    const m = new RegExp(`^${k}:\\s*(.*)$`, "m").exec(head)?.[1]?.trim() ?? "";
    return m.replace(/^["']|["']$/g, "");
  };
  return { name: field("name") || undefined, description: field("description") };
}

/** Le premier dossier « de marque » qui existe : Kimi ne lit que celui-là (kimi > claude > codex). */
function kimiBrandDir(): string | null {
  for (const a of ["kimi", "claude", "codex"] as Agent[]) if (existsSync(agentSkillDir(a))) return agentSkillDir(a);
  return null;
}

export function listSkills(): SkillView[] {
  const lib = libraryDir();
  const perAgent = Object.fromEntries(LIBRARY_AGENTS.map((a) => [a, entries(agentSkillDir(a))])) as Record<Agent, Entry[]>;
  const out: SkillView[] = [];
  const libNames = new Set<string>();

  for (const e of entries(lib)) {
    if (e.broken) continue;
    const meta = skillMeta(e.path);
    if (!meta) continue;
    libNames.add(e.name.toLowerCase());
    const agents = {} as Record<Agent, SkillLink>;
    for (const a of LIBRARY_AGENTS) {
      const there = perAgent[a].find((x) => x.name.toLowerCase() === e.name.toLowerCase());
      if (there?.link && samePathish(there.link, e.path)) agents[a] = "linked";
      else if (there?.broken) agents[a] = "broken";
      else if (there) agents[a] = "copy";
      else agents[a] = READS_LIBRARY[a] ? "native" : "off";
    }
    out.push({ name: e.name, description: meta.description, home: "library", path: e.path, agents });
  }

  const kimiBrand = kimiBrandDir();
  const seen = new Set<string>();
  for (const owner of LIBRARY_AGENTS) {
    for (const e of perAgent[owner]) {
      const key = e.name.toLowerCase();
      if (libNames.has(key) || seen.has(key)) continue;
      // Lien cassé, ou lien vers un autre dossier que la bibliothèque.
      const real = e.link && !e.broken ? e.link : e.path;
      const meta = e.broken ? null : skillMeta(real);
      if (!meta && !e.broken) continue;
      seen.add(key);
      const agents = {} as Record<Agent, SkillLink>;
      for (const a of LIBRARY_AGENTS) {
        const there = perAgent[a].find((x) => x.name.toLowerCase() === key);
        if (there) agents[a] = there.broken ? "broken" : "own";
        else if (a === "kimi" && kimiBrand && samePathish(kimiBrand, agentSkillDir(owner))) agents[a] = "native";
        else agents[a] = "off";
      }
      out.push({ name: e.name, description: meta?.description ?? "", home: owner, path: real, agents });
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

function linkDir(target: string, at: string): void {
  mkdirSync(dirname(at), { recursive: true });
  symlinkSync(target, at, process.platform === "win32" ? "junction" : "dir");
}

/** Retire un lien (jamais un vrai dossier). */
function unlink(at: string): void {
  const st = lstatSync(at);
  if (!st.isSymbolicLink()) throw new Error(`${at} est un vrai dossier, pas un lien : Misogi ne le supprime pas`);
  rmSync(at, { force: true, recursive: false });
  if (existsSync(at)) execFileSync("cmd", ["/c", "rmdir", at], { windowsHide: true, stdio: "ignore" });
}

function safeName(name: string): string {
  if (!/^[\w.@+-][\w .@+-]*$/.test(name) || name.includes("..")) throw new Error(`nom de skill refusé : ${name}`);
  return name;
}

/** Met en corbeille (~/.misogi/trash) au lieu de supprimer. */
function trash(path: string, label: string): string {
  const dest = join(misogiHome(), "trash", "skills", `${label}-${new Date().toISOString().replace(/[:.]/g, "-")}`);
  mkdirSync(dirname(dest), { recursive: true });
  move(path, dest);
  return dest;
}

function move(from: string, to: string): void {
  try {
    renameSync(from, to);
  } catch {
    cpSync(from, to, { recursive: true });
    rmSync(from, { recursive: true, force: true });
  }
}

/** Active ou coupe un skill de la bibliothèque pour une IA qui ne la lit pas d'elle-même. */
export function setSkillLink(name: string, agent: Agent, on: boolean): void {
  safeName(name);
  const target = join(libraryDir(), name);
  if (!skillMeta(target)) throw new Error(`« ${name} » n'est pas dans la bibliothèque`);
  const at = join(agentSkillDir(agent), name);
  const here = existsSync(at) || isLink(at);
  if (on) {
    if (here) {
      if (!isLink(at)) throw new Error(`une copie de « ${name} » existe déjà pour ${agent} : remplace-la par le lien`);
      unlink(at); // lien cassé ou vers ailleurs : on le refait
    }
    linkDir(target, at);
  } else if (here) unlink(at);
}

function isLink(p: string): boolean {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

/** Une copie propre à une IA porte le nom d'un skill de la bibliothèque : on la met en corbeille et on pose le lien. */
export function replaceCopyWithLink(name: string, agent: Agent): string {
  safeName(name);
  const at = join(agentSkillDir(agent), name);
  if (isLink(at)) unlink(at);
  const kept = existsSync(at) ? trash(at, `${agent}-${name}`) : "";
  if (!READS_LIBRARY[agent]) linkDir(join(libraryDir(), name), at);
  return kept;
}

/** Fait entrer dans la bibliothèque un skill propre à une IA : déplacé, et Claude garde un lien. */
export function shareSkill(name: string, from: Agent): void {
  safeName(name);
  const at = join(agentSkillDir(from), name);
  const dest = join(libraryDir(), name);
  if (existsSync(dest)) throw new Error(`« ${name} » existe déjà dans la bibliothèque`);
  mkdirSync(libraryDir(), { recursive: true });
  if (isLink(at)) {
    // Lien vers un dossier hors bibliothèque : on copie la cible, l'original reste où il est.
    cpSync(readlinkSync(at), dest, { recursive: true });
    unlink(at);
  } else move(at, dest);
  if (!READS_LIBRARY[from]) linkDir(dest, at);
}

/** Copie un dossier de skill (avec SKILL.md) dans la bibliothèque ; Claude le reçoit tout de suite. */
export function addSkill(source: string, linkClaude = true): string {
  const src = resolve(source);
  const meta = skillMeta(src);
  if (!meta) throw new Error(`pas de SKILL.md dans ${src}`);
  const name = safeName(basename(src));
  const dest = join(libraryDir(), name);
  if (existsSync(dest)) throw new Error(`« ${name} » existe déjà dans la bibliothèque`);
  cpSync(src, dest, { recursive: true });
  if (linkClaude && !existsSync(join(agentSkillDir("claude"), name))) linkDir(dest, join(agentSkillDir("claude"), name));
  return name;
}

/** Refait les liens cassés vers la bibliothèque, retire ceux dont le skill a disparu. */
export function repairSkillLinks(): { fixed: number; removed: number } {
  let fixed = 0;
  let removed = 0;
  for (const a of LIBRARY_AGENTS) {
    for (const e of entries(agentSkillDir(a))) {
      if (!e.broken) continue;
      const target = join(libraryDir(), e.name);
      unlink(e.path);
      if (skillMeta(target) && !READS_LIBRARY[a]) {
        linkDir(target, e.path);
        fixed++;
      } else removed++;
    }
  }
  return { fixed, removed };
}

// ---------------------------------------------------------------- MCP

export type Transport = "stdio" | "http" | "sse";

export interface McpServer {
  name: string;
  transport: Transport;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  /** Variables d'environnement rangées dans le trousseau (leur valeur n'est écrite nulle part). */
  secrets?: string[];
  agents: Record<Agent, boolean>;
  /** D'où vient le serveur à l'import, et les écarts relevés entre IA. */
  note?: string;
}

interface LibraryFile {
  version: 1;
  servers: McpServer[];
}

export function libraryFile(): string {
  return join(misogiHome(), "library", "mcp.json");
}

export function loadLibrary(): LibraryFile | null {
  try {
    return JSON.parse(readFileSync(libraryFile(), "utf8")) as LibraryFile;
  } catch {
    return null;
  }
}

function saveLibrary(lib: LibraryFile): void {
  mkdirSync(dirname(libraryFile()), { recursive: true });
  writeFileSync(libraryFile(), JSON.stringify(lib, null, 2) + "\n");
}

export function claudeJsonPath(): string {
  return process.env.CLAUDE_CONFIG_DIR ? join(process.env.CLAUDE_CONFIG_DIR, ".claude.json") : join(homedir(), ".claude.json");
}

function kimiMcpPath(): string {
  return join(agentHome("kimi"), "mcp.json");
}

function codexConfigPath(): string {
  return join(agentHome("codex"), "config.toml");
}

function readJson(file: string): Record<string, unknown> {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new Error(`${file} illisible : ${(err as Error).message}`);
  }
}

function readText(file: string): string {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

function backupOnce(file: string): void {
  if (existsSync(file) && !existsSync(file + ".misogi-backup")) copyFileSync(file, file + ".misogi-backup");
}

type Raw = Record<string, unknown>;

/** `cmd /c npx …` (nécessaire sous Windows) redevient `npx …` dans la bibliothèque. */
function unwrapCmd(command: string, args: string[]): { command: string; args: string[] } {
  if (/^cmd(\.exe)?$/i.test(command) && /^\/c$/i.test(args[0] ?? "") && args[1]) return { command: args[1], args: args.slice(2) };
  return { command, args };
}

/** Lit un serveur au format d'une IA. */
export function fromAgent(agent: Agent, name: string, raw: Raw): McpServer | null {
  const str = (v: unknown) => (typeof v === "string" ? v : undefined);
  const rec = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v as Raw).map(([k, x]) => [k, String(x)])) : undefined);
  const agents = { claude: false, codex: false, kimi: false, [agent]: true } as Record<Agent, boolean>;
  const url = str(raw.url);
  if (url) {
    const t = str(raw.type) ?? str(raw.transport);
    return { name, transport: t === "sse" ? "sse" : "http", url, headers: rec(agent === "codex" ? raw.http_headers : raw.headers), agents };
  }
  const command = str(raw.command);
  if (!command) return null;
  const args = Array.isArray(raw.args) ? raw.args.map(String) : [];
  // Lancé par Misogi (secrets) : la vraie définition est déjà dans la bibliothèque.
  if (args.includes("mcp-run") && /cli\.js$/.test(args[args.indexOf("mcp-run") - 1] ?? "")) return null;
  const u = unwrapCmd(command, args);
  return { name, transport: "stdio", command: u.command, args: u.args, env: rec(raw.env), agents };
}

/** Serveurs actuellement déclarés par chaque IA (portée globale). */
export function agentServers(agent: Agent): Record<string, Raw> {
  if (agent === "claude") return ((readJson(claudeJsonPath()).mcpServers ?? {}) as Record<string, Raw>) ?? {};
  if (agent === "kimi") return ((readJson(kimiMcpPath()).mcpServers ?? {}) as Record<string, Raw>) ?? {};
  try {
    return ((parseToml(readText(codexConfigPath())) as Raw).mcp_servers ?? {}) as Record<string, Raw>;
  } catch {
    return {};
  }
}

function sameDef(a: McpServer, b: McpServer): boolean {
  const pick = (s: McpServer) => JSON.stringify([s.transport, s.command, s.args, s.url, s.env ?? {}, s.headers ?? {}]);
  return pick(a) === pick(b);
}

/** Premier passage : la liste reprend ce que les trois IA déclarent déjà (Claude > Kimi > Codex en cas d'écart). */
export function importAll(): LibraryFile {
  const servers: McpServer[] = [];
  const add = (agent: Agent, name: string, raw: Raw, note?: string, active = true) => {
    const s = fromAgent(agent, name, raw);
    if (!s) return;
    s.agents[agent] = active;
    const prev = servers.find((x) => x.name === name);
    if (!prev) {
      if (note) s.note = note;
      servers.push(s);
      return;
    }
    if (active) prev.agents[agent] = true;
    if (!sameDef(prev, s)) prev.note = [prev.note, `définition différente chez ${agent} (celle de la liste est gardée)`].filter(Boolean).join(" · ");
  };
  for (const agent of LIBRARY_AGENTS) for (const [name, raw] of Object.entries(agentServers(agent))) add(agent, name, raw);
  // Claude : serveurs déclarés pour le dossier personnel seulement (portée « local » de ~). Repris, mais pas activés.
  const projects = (readJson(claudeJsonPath()).projects ?? {}) as Record<string, { mcpServers?: Record<string, Raw> }>;
  for (const [dir, p] of Object.entries(projects)) {
    if (!samePathish(dir, homedir())) continue;
    for (const [name, raw] of Object.entries(p.mcpServers ?? {})) add("claude", name, raw, "déclaré par Claude pour ton dossier personnel seulement", false);
  }
  const lib: LibraryFile = { version: 1, servers };
  saveLibrary(lib);
  return lib;
}

export function library(): LibraryFile {
  return loadLibrary() ?? importAll();
}

function cliScript(): string {
  // Même dossier que le hook stable (~/.misogi/bin pour l'appli, dist/ sinon).
  return portablePath(join(dirname(stableHookScript()), "cli.js"));
}

/** Sous Windows, les .cmd (npx, uvx…) ne se lancent pas sans cmd /c chez Claude et Codex. */
function winWrap(command: string, args: string[]): { command: string; args: string[] } {
  if (process.platform !== "win32" || /^cmd(\.exe)?$/i.test(command)) return { command, args };
  const found = /[\\/]/.test(command) ? command : which(command);
  if (found && /\.(cmd|bat)$/i.test(found)) return { command: "cmd", args: ["/c", command, ...args] };
  return { command, args };
}

/** Définition à écrire chez une IA ; null si l'IA ne sait pas parler ce transport. */
export function toAgent(agent: Agent, s: McpServer): Raw | null {
  if (s.transport !== "stdio") {
    if (agent === "codex") return s.transport === "http" ? { url: s.url, ...(s.headers && Object.keys(s.headers).length ? { http_headers: s.headers } : {}) } : null;
    const headers = s.headers && Object.keys(s.headers).length ? { headers: s.headers } : {};
    return agent === "claude" ? { type: s.transport, url: s.url, ...headers } : { url: s.url, transport: s.transport, ...headers };
  }
  let command = s.command ?? "";
  let args = s.args ?? [];
  let env = s.env && Object.keys(s.env).length ? { ...s.env } : undefined;
  if (s.secrets?.length) {
    // Les secrets restent dans le trousseau : Misogi lance le serveur et les ajoute à son environnement.
    command = "node";
    args = [cliScript(), "mcp-run", s.name];
    env = undefined;
  } else if (agent !== "kimi") ({ command, args } = winWrap(command, args));
  const out: Raw = agent === "claude" ? { type: "stdio", command, args } : { command, args };
  if (env) out.env = env;
  return out;
}

const CODEX_BEGIN = "# >>> misogi mcp (géré par Misogi, modifie la liste dans Misogi)";
const CODEX_END = "# <<< misogi mcp";

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Remplace le bloc géré de config.toml ; les serveurs déclarés hors du bloc restent tels quels. */
export function codexMcpToml(text: string, servers: Record<string, Raw>): string {
  let out = text.replace(new RegExp(`\\n*${escapeRe(CODEX_BEGIN)}[\\s\\S]*?${escapeRe(CODEX_END)}\\n?`), "\n").replace(/\n{3,}/g, "\n\n");
  if (Object.keys(servers).length) {
    const body = stringifyToml({ mcp_servers: servers }).trim();
    out = `${out.replace(/\s*$/, "")}\n\n${CODEX_BEGIN}\n${body}\n${CODEX_END}\n`;
  }
  out = out.replace(/^\n+/, "");
  parseToml(out); // jamais de config cassée
  return out === "\n" ? "" : out;
}

/** Noms déclarés à la main dans config.toml (hors bloc Misogi). */
function codexManualNames(text: string): Set<string> {
  const outside = text.replace(new RegExp(`${escapeRe(CODEX_BEGIN)}[\\s\\S]*?${escapeRe(CODEX_END)}`), "");
  try {
    return new Set(Object.keys(((parseToml(outside) as Raw).mcp_servers ?? {}) as Raw));
  } catch {
    return new Set();
  }
}

export interface ApplyReport {
  agent: Agent;
  file: string;
  changed: boolean;
  skipped: string[];
}

/** Écrit chez une IA ce que la liste demande ; ne touche pas aux autres serveurs. */
export function applyAgent(agent: Agent, lib = library()): ApplyReport {
  const skipped: string[] = [];
  const wanted: Record<string, Raw> = {};
  for (const s of lib.servers) {
    if (!s.agents[agent]) continue;
    const def = toAgent(agent, s);
    if (def) wanted[s.name] = def;
    else skipped.push(`${s.name} (transport ${s.transport} non pris en charge)`);
  }
  const managed = new Set(lib.servers.map((s) => s.name));

  if (agent === "codex") {
    const file = codexConfigPath();
    const text = readText(file);
    const manual = codexManualNames(text);
    for (const n of Object.keys(wanted))
      if (manual.has(n)) {
        delete wanted[n];
        skipped.push(`${n} (déjà déclaré à la main dans config.toml)`);
      }
    const next = codexMcpToml(text, wanted);
    if (next === text || (!text && !next)) return { agent, file, changed: false, skipped };
    mkdirSync(dirname(file), { recursive: true });
    backupOnce(file);
    writeFileSync(file, next, "utf8");
    return { agent, file, changed: true, skipped };
  }

  const file = agent === "claude" ? claudeJsonPath() : kimiMcpPath();
  const json = readJson(file);
  const current = { ...((json.mcpServers ?? {}) as Record<string, Raw>) };
  const next: Record<string, Raw> = {};
  for (const [n, v] of Object.entries(current)) if (!managed.has(n)) next[n] = v; // pas à nous : intact, à sa place
  for (const [n, v] of Object.entries(wanted)) next[n] = v;
  if (JSON.stringify(current) === JSON.stringify(next)) return { agent, file, changed: false, skipped };
  if (!Object.keys(next).length && !("mcpServers" in json)) return { agent, file, changed: false, skipped };
  // Relecture juste avant d'écrire : Claude Code réécrit ~/.claude.json souvent.
  const fresh = readJson(file);
  fresh.mcpServers = next;
  mkdirSync(dirname(file), { recursive: true });
  backupOnce(file);
  writeFileSync(file, JSON.stringify(fresh, null, 2) + (agent === "claude" ? "" : "\n"), "utf8");
  return { agent, file, changed: true, skipped };
}

export function applyAll(lib = library()): ApplyReport[] {
  return LIBRARY_AGENTS.map((a) => applyAgent(a, lib));
}

export interface McpView extends McpServer {
  /** Ce que chaque IA déclare vraiment : à jour, différent (modifié à la main), absent. */
  state: Record<Agent, "ok" | "differs" | "missing" | "extra" | "off">;
}

export interface LibraryView {
  dir: string;
  skills: SkillView[];
  mcp: McpView[];
  /** Déclarés par une IA mais absents de la liste. */
  outside: { agent: Agent; name: string; server: McpServer }[];
  file: string;
  configs: Record<Agent, string>;
}

export function libraryView(): LibraryView {
  const lib = library();
  const actual = Object.fromEntries(LIBRARY_AGENTS.map((a) => [a, agentServers(a)])) as Record<Agent, Record<string, Raw>>;
  const mcp: McpView[] = lib.servers.map((s) => {
    const state = {} as McpView["state"];
    for (const a of LIBRARY_AGENTS) {
      const have = actual[a][s.name];
      const want = s.agents[a] ? toAgent(a, s) : null;
      if (!s.agents[a]) state[a] = have ? "extra" : "off";
      else if (!have) state[a] = "missing";
      else state[a] = JSON.stringify(normalize(have)) === JSON.stringify(normalize(want ?? {})) ? "ok" : "differs";
    }
    return { ...s, env: maskSecrets(s), state };
  });
  const names = new Set(lib.servers.map((s) => s.name));
  const outside: LibraryView["outside"] = [];
  for (const a of LIBRARY_AGENTS)
    for (const [name, raw] of Object.entries(actual[a])) {
      if (names.has(name)) continue;
      const server = fromAgent(a, name, raw);
      if (server) outside.push({ agent: a, name, server });
    }
  return {
    dir: portablePath(libraryDir()),
    skills: listSkills(),
    mcp,
    outside,
    file: portablePath(libraryFile()),
    configs: { claude: portablePath(claudeJsonPath()), kimi: portablePath(kimiMcpPath()), codex: portablePath(codexConfigPath()) },
  };
}

/** Clés triées, sans `type: stdio` implicite : pour comparer ce qui est écrit à ce qui est voulu. */
function normalize(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(normalize);
  if (v && typeof v === "object") {
    const o = v as Raw;
    return Object.fromEntries(
      Object.keys(o)
        .filter((k) => !(k === "type" && o[k] === "stdio") && !(k === "env" && !Object.keys(o[k] as Raw).length))
        .sort()
        .map((k) => [k, normalize(o[k])]),
    );
  }
  return v;
}

function maskSecrets(s: McpServer): Record<string, string> | undefined {
  if (!s.env) return s.env;
  return Object.fromEntries(Object.entries(s.env).map(([k, v]) => [k, s.secrets?.includes(k) ? "" : v]));
}

function validName(name: string): string {
  const n = name.trim();
  if (!/^[\w.-]{1,64}$/.test(n)) throw new Error("nom de serveur : lettres, chiffres, - _ . (64 au plus)");
  return n;
}

/** Ajoute ou remplace un serveur (renommage compris), range ses secrets, puis met les IA à jour. */
export async function saveServer(input: McpServer, previousName?: string, secretValues: Record<string, string> = {}): Promise<ApplyReport[]> {
  const lib = library();
  const name = validName(input.name);
  if (previousName && previousName !== name && lib.servers.some((s) => s.name === name)) throw new Error(`« ${name} » existe déjà`);
  if (!previousName && lib.servers.some((s) => s.name === name)) throw new Error(`« ${name} » existe déjà`);
  const s: McpServer = {
    name,
    transport: input.transport,
    agents: { claude: !!input.agents?.claude, codex: !!input.agents?.codex, kimi: !!input.agents?.kimi },
    ...(input.note ? { note: input.note } : {}),
  };
  if (s.transport === "stdio") {
    if (!input.command?.trim()) throw new Error("commande manquante");
    s.command = input.command.trim();
    s.args = (input.args ?? []).filter((a) => a !== "");
    const secrets = (input.secrets ?? []).filter((k) => k in (input.env ?? {}));
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(input.env ?? {})) {
      if (!k.trim()) continue;
      env[k.trim()] = secrets.includes(k) ? "" : v;
    }
    for (const k of secrets) {
      const value = secretValues[k] ?? (input.env?.[k] || undefined);
      if (value) await setMcpSecret(name, k, value);
      else if (previousName && previousName !== name) {
        const old = await getMcpSecret(previousName, k);
        if (old) await setMcpSecret(name, k, old);
      }
      if (!(await getMcpSecret(name, k))) throw new Error(`valeur manquante pour le secret ${k}`);
    }
    if (Object.keys(env).length) s.env = env;
    if (secrets.length) s.secrets = secrets;
  } else {
    if (!/^https?:\/\//.test(input.url ?? "")) throw new Error("adresse http(s) attendue");
    s.url = input.url;
    if (input.headers && Object.keys(input.headers).length) s.headers = input.headers;
  }
  const i = lib.servers.findIndex((x) => x.name === (previousName ?? name));
  if (previousName && previousName !== name && i !== -1) {
    // Renommé : l'ancien nom disparaît d'abord de chaque IA.
    lib.servers[i] = { ...lib.servers[i]!, agents: { claude: false, codex: false, kimi: false } };
    applyAll(lib);
    lib.servers.splice(i, 1, s);
  } else if (i !== -1) lib.servers[i] = s;
  else lib.servers.push(s);
  saveLibrary(lib);
  return applyAll(lib);
}

export function setServerAgent(name: string, agent: Agent, on: boolean): ApplyReport {
  const lib = library();
  const s = lib.servers.find((x) => x.name === name);
  if (!s) throw new Error(`serveur inconnu : ${name}`);
  s.agents[agent] = on;
  saveLibrary(lib);
  return applyAgent(agent, lib);
}

/** Retire le serveur de chaque IA puis de la liste ; ses secrets quittent le trousseau. */
export async function deleteServer(name: string): Promise<void> {
  const lib = library();
  const s = lib.servers.find((x) => x.name === name);
  if (!s) return;
  s.agents = { claude: false, codex: false, kimi: false };
  applyAll(lib);
  lib.servers = lib.servers.filter((x) => x.name !== name);
  saveLibrary(lib);
  for (const k of s.secrets ?? []) await setMcpSecret(name, k, null);
}

/** Reprend dans la liste un serveur déclaré par une IA. */
export function adoptServer(agent: Agent, name: string): void {
  const lib = library();
  if (lib.servers.some((s) => s.name === name)) throw new Error(`« ${name} » est déjà dans la liste`);
  const raw = agentServers(agent)[name];
  const s = raw && fromAgent(agent, name, raw);
  if (!s) throw new Error(`serveur introuvable chez ${agent} : ${name}`);
  lib.servers.push(s);
  saveLibrary(lib);
}

/** Environnement complet du serveur, secrets du trousseau compris. */
export async function serverEnv(s: McpServer): Promise<Record<string, string>> {
  const env: Record<string, string> = { ...(s.env ?? {}) };
  for (const k of s.secrets ?? []) {
    const v = await getMcpSecret(s.name, k);
    if (v) env[k] = v;
    else delete env[k];
  }
  return env;
}

export function findServer(name: string): McpServer | undefined {
  return loadLibrary()?.servers.find((s) => s.name === name);
}

/** Lance le serveur comme une IA le ferait (pour `misogi mcp-run`, et pour le test). */
export function spawnServer(s: McpServer, env: Record<string, string>, stdio: "inherit" | "pipe") {
  const { command, args } = winWrap(s.command ?? "", s.args ?? []);
  return spawn(command, args, { env: { ...process.env, ...env }, stdio, windowsHide: true });
}

export interface TestResult {
  ok: boolean;
  ms: number;
  server?: string;
  tools?: number;
  error?: string;
}

const INIT = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "misogi", version: "1" } } };

/** Démarre le serveur, fait la poignée de main MCP et compte ses outils. */
export async function testServer(name: string, timeoutMs = 45_000): Promise<TestResult> {
  const s = findServer(name);
  if (!s) return { ok: false, ms: 0, error: "serveur inconnu" };
  const started = Date.now();
  if (s.transport !== "stdio") return testHttp(s, started, timeoutMs);
  const child = spawnServer(s, await serverEnv(s), "pipe");
  return new Promise<TestResult>((done) => {
    let buf = "";
    let err = "";
    let info: { server?: string } = {};
    const finish = (r: Omit<TestResult, "ms">) => {
      clearTimeout(timer);
      killTree(child.pid);
      done({ ...r, ms: Date.now() - started });
    };
    const timer = setTimeout(() => finish({ ok: false, error: `pas de réponse en ${Math.round(timeoutMs / 1000)} s${err ? ` : ${tail(err)}` : ""}` }), timeoutMs);
    child.on("error", (e) => finish({ ok: false, error: e.message }));
    child.on("exit", (code) => finish({ ok: false, error: `arrêté (code ${code})${err ? ` : ${tail(err)}` : ""}` }));
    child.stderr!.on("data", (d) => (err = (err + d).slice(-2000)));
    child.stdout!.on("data", (d) => {
      buf += d;
      let nl;
      while ((nl = buf.indexOf("\n")) !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        let msg: { id?: number; result?: { serverInfo?: { name?: string }; tools?: unknown[] }; error?: { message?: string } };
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        if (msg.id === 1) {
          if (msg.error) return finish({ ok: false, error: msg.error.message });
          info = { server: msg.result?.serverInfo?.name };
          child.stdin!.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
          child.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }) + "\n");
        } else if (msg.id === 2) return finish({ ok: true, ...info, tools: msg.result?.tools?.length ?? 0 });
      }
    });
    child.stdin!.write(JSON.stringify(INIT) + "\n");
  });
}

async function testHttp(s: McpServer, started: number, timeoutMs: number): Promise<TestResult> {
  try {
    const res = await fetch(s.url!, {
      method: s.transport === "sse" ? "GET" : "POST",
      headers: { accept: "application/json, text/event-stream", "content-type": "application/json", ...(s.headers ?? {}) },
      body: s.transport === "sse" ? undefined : JSON.stringify(INIT),
      signal: AbortSignal.timeout(Math.min(timeoutMs, 15_000)),
    });
    const ms = Date.now() - started;
    if (s.transport === "sse") {
      void res.body?.cancel();
      return res.ok ? { ok: true, ms } : { ok: false, ms, error: `HTTP ${res.status}` };
    }
    const text = await res.text();
    if (!res.ok) return { ok: false, ms, error: `HTTP ${res.status}${res.status === 401 ? " (connexion requise : fais-la depuis l'IA)" : ""}` };
    const name = /"serverInfo"\s*:\s*\{[^}]*"name"\s*:\s*"([^"]+)"/.exec(text)?.[1];
    return /"result"/.test(text) ? { ok: true, ms, server: name } : { ok: false, ms, error: tail(text) };
  } catch (err) {
    return { ok: false, ms: Date.now() - started, error: (err as Error).message };
  }
}

function tail(s: string): string {
  const t = s.trim().split(/\r?\n/).filter(Boolean).slice(-2).join(" · ");
  return t.length > 300 ? t.slice(-300) : t;
}

function killTree(pid?: number): void {
  if (!pid) return;
  try {
    if (process.platform === "win32") execFileSync("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    else process.kill(pid, "SIGTERM");
  } catch {
    // déjà arrêté
  }
}

/** Ajoute à la liste un serveur reçu d'un proche (coupé partout : ses variables sont à remplir). */
export function addServerDefinition(s: McpServer): void {
  const lib = library();
  if (lib.servers.some((x) => x.name === s.name)) throw new Error(`« ${s.name} » est déjà dans ta liste`);
  validName(s.name);
  lib.servers.push({ ...s, agents: { claude: false, codex: false, kimi: false } });
  saveLibrary(lib);
}
