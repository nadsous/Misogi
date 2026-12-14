// Partage entre proches : des Misogi du même réseau s'échangent des skills et des définitions de serveurs MCP.
//
// Découverte : chaque Misogi dont le partage est actif annonce sa présence en UDP (diffusion sur le port 4321,
// toutes les 5 s). Si le réseau bloque la diffusion (Wi-Fi invité, isolation des clients), on ajoute un proche
// par son adresse IP.
//
// Confiance : rien ne s'échange sans association. Chaque Misogi a une identité X25519. À l'association, les deux
// calculent le même secret (Diffie-Hellman) et en tirent un code à 6 chiffres affiché sur les deux écrans : s'ils
// sont identiques, personne ne s'est glissé entre les deux. Le propriétaire accepte, et c'est mutuel.
//
// Échanges : chaque requête est signée (HMAC, horodatée, rejeu refusé) et chaque réponse chiffrée (AES-256-GCM),
// avec des clés dérivées du secret commun. Un proche ne voit que ce que tu as coché comme partagé. Les serveurs MCP
// voyagent sans aucune valeur de variable ni d'en-tête : chacun remplit les siennes.
//
// Réception : aperçu (SKILL.md, liste des fichiers, alerte s'il y a des scripts), empreinte vérifiée, installation
// dans la bibliothèque (Claude reçoit son lien), origine retenue pour proposer les mises à jour.

import { createCipheriv, createDecipheriv, createHash, createHmac, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes, randomUUID, timingSafeEqual, type KeyObject } from "node:crypto";
import { createSocket, type Socket } from "node:dgram";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { hostname, networkInterfaces, userInfo } from "node:os";
import { dirname, join, posix, resolve, sep } from "node:path";
import type { McpServer } from "./library.js";

export const SHARE_PORT = Number(process.env.MISOGI_SHARE_PORT) || 4320;
export const BEACON_PORT = 4321;
const PROTOCOL = "misogi-share/1";
const BEACON_EVERY_MS = 5000;
const ONLINE_MS = 16_000;
const PAIR_TTL_MS = 10 * 60_000;
const MAX_FILES = 1000;
const MAX_BYTES = 20 * 1024 * 1024;
const CLOCK_SKEW_MS = 120_000;
const SCRIPT_EXT = /\.(sh|bash|zsh|py|js|mjs|cjs|ts|ps1|psm1|bat|cmd|exe|dll|rb|pl|php|jar|vbs)$/i;
const SKIP_DIRS = new Set([".git", "node_modules", "__pycache__", ".venv"]);

// ---------------------------------------------------------------- types

export interface Peer {
  id: string;
  name: string;
  pub: string;
  addr: string;
  port: number;
  pairedAt: string;
}

interface Identity {
  id: string;
  pub: string; // X25519, base64url (jwk x)
  priv: string; // jwk d
}

interface State {
  enabled: boolean;
  name: string;
  skills: string[];
  mcp: string[];
  peers: Record<string, Peer>;
}

export interface Origin {
  peer: string;
  peerName: string;
  hash: string;
  installedAt: string;
}

export interface CatalogSkill {
  name: string;
  description: string;
  hash: string;
  files: number;
  bytes: number;
  scripts: boolean;
}

export interface CatalogMcp {
  name: string;
  transport: McpServer["transport"];
  command?: string;
  args?: string[];
  url?: string;
  /** Noms seulement : aucune valeur ne quitte la machine. */
  envKeys: string[];
  headerKeys: string[];
}

export interface Catalog {
  name: string;
  skills: CatalogSkill[];
  mcp: CatalogMcp[];
}

/** Vu par le destinataire : ce qu'il a déjà, ce qui a changé. */
export type ItemStatus = "new" | "installed" | "update" | "conflict";

export interface PeerCatalog {
  peer: string;
  name: string;
  skills: (CatalogSkill & { status: ItemStatus })[];
  mcp: (CatalogMcp & { status: ItemStatus })[];
}

export interface Bundle {
  name: string;
  hash: string;
  files: { path: string; data: string }[];
}

export interface Preview {
  name: string;
  hash: string;
  skillMd: string;
  files: { path: string; bytes: number; script: boolean }[];
  scripts: boolean;
  bytes: number;
}

export interface ShareView {
  enabled: boolean;
  listening: boolean;
  error?: string;
  me: { id: string; name: string; fingerprint: string; port: number; addresses: string[] };
  shared: { skills: string[]; mcp: string[] };
  peers: (Peer & { online: boolean; fingerprint: string; updates: number; news: number })[];
  nearby: { id: string; name: string; addr: string; port: number; fingerprint: string }[];
  incoming: { id: string; name: string; addr: string; code: string; fingerprint: string }[];
  outgoing: { id: string; name: string; addr: string; code: string; status: "pending" | "accepted" | "refused" | "error"; error?: string }[];
  origins: Record<string, Origin>;
}

export interface ShareDeps {
  /** Dossier d'état (identité, proches, origines). */
  home: string;
  /** Bibliothèque de skills (~/.agents/skills). */
  libraryDir: () => string;
  /** Corbeille pour les versions remplacées. */
  trashDir: () => string;
  /** Serveurs MCP de la liste, et ajout d'un serveur reçu. */
  mcpList: () => McpServer[];
  mcpAdd: (s: McpServer) => void;
  /** Après l'installation d'un skill (lien Claude). */
  onInstalled?: (name: string) => void;
  /** Quelque chose a changé (demande d'association, proche en ligne, nouveautés). */
  onChange?: () => void;
  httpPort?: number;
  beaconPort?: number;
  /** Diffusion UDP (coupée dans les tests). */
  beacon?: boolean;
  /** Vérifie les nouveautés des proches (coupé dans les tests). */
  watch?: boolean;
}

// ---------------------------------------------------------------- crypto

function newIdentity(): Identity {
  const { privateKey } = generateKeyPairSync("x25519");
  const jwk = privateKey.export({ format: "jwk" }) as { x: string; d: string };
  return { id: randomUUID(), pub: jwk.x, priv: jwk.d };
}

function privKey(me: Identity): KeyObject {
  return createPrivateKey({ key: { kty: "OKP", crv: "X25519", x: me.pub, d: me.priv }, format: "jwk" });
}

function pubKey(x: string): KeyObject {
  if (!/^[A-Za-z0-9_-]{43}$/.test(x)) throw new Error("clé publique invalide");
  return createPublicKey({ key: { kty: "OKP", crv: "X25519", x }, format: "jwk" });
}

export function fingerprint(pub: string): string {
  return createHash("sha256").update(pub).digest("hex").slice(0, 8).toUpperCase().replace(/(.{4})/, "$1-");
}

interface Keys {
  mac: Buffer;
  enc: Buffer;
  code: string;
}

/** Secret commun, clés de signature et de chiffrement, code à comparer. */
export function deriveKeys(me: Identity, peerId: string, peerPub: string): Keys {
  const shared = diffieHellman({ privateKey: privKey(me), publicKey: pubKey(peerPub) });
  const salt = [me.id, peerId].sort().join("|");
  const k = (info: string) => Buffer.from(hkdfSync("sha256", shared, salt, info, 32));
  const n = k("misogi-share code").readUInt32BE(0) % 1_000_000;
  const code = String(n).padStart(6, "0").replace(/(\d{3})(\d{3})/, "$1 $2");
  return { mac: k("misogi-share mac"), enc: k("misogi-share enc"), code };
}

function sign(key: Buffer, method: string, path: string, ts: string, from: string): string {
  return createHmac("sha256", key).update(`${method}\n${path}\n${ts}\n${from}`).digest("hex");
}

function seal(key: Buffer, data: unknown, aad: string): { iv: string; tag: string; data: string } {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  c.setAAD(Buffer.from(aad));
  const body = Buffer.concat([c.update(JSON.stringify(data), "utf8"), c.final()]);
  return { iv: iv.toString("base64"), tag: c.getAuthTag().toString("base64"), data: body.toString("base64") };
}

function open<T>(key: Buffer, box: { iv: string; tag: string; data: string }, aad: string): T {
  const d = createDecipheriv("aes-256-gcm", key, Buffer.from(box.iv, "base64"));
  d.setAAD(Buffer.from(aad));
  d.setAuthTag(Buffer.from(box.tag, "base64"));
  return JSON.parse(Buffer.concat([d.update(Buffer.from(box.data, "base64")), d.final()]).toString("utf8")) as T;
}

// ---------------------------------------------------------------- skills sur disque

interface FileEntry {
  path: string; // relatif, avec des /
  abs: string;
  bytes: number;
}

/** Fichiers d'un skill, sans suivre les liens, avec des limites de taille. */
export function skillFiles(dir: string): FileEntry[] {
  const out: FileEntry[] = [];
  let total = 0;
  const walk = (d: string, rel: string) => {
    for (const name of readdirSync(d).sort()) {
      const abs = join(d, name);
      const st = lstatSync(abs);
      if (st.isSymbolicLink()) continue;
      const r = rel ? `${rel}/${name}` : name;
      if (st.isDirectory()) {
        if (!SKIP_DIRS.has(name)) walk(abs, r);
        continue;
      }
      if (!st.isFile()) continue;
      total += st.size;
      out.push({ path: r, abs, bytes: st.size });
      if (out.length > MAX_FILES) throw new Error(`plus de ${MAX_FILES} fichiers`);
      if (total > MAX_BYTES) throw new Error("plus de 20 Mo");
    }
  };
  walk(dir, "");
  return out;
}

export function hashFiles(files: { path: string; data: Buffer }[]): string {
  const h = createHash("sha256");
  for (const f of [...files].sort((a, b) => (a.path < b.path ? -1 : 1))) h.update(`${f.path}\0${createHash("sha256").update(f.data).digest("hex")}\n`);
  return h.digest("hex");
}

function skillHash(dir: string): { hash: string; files: FileEntry[] } {
  const files = skillFiles(dir);
  return { hash: hashFiles(files.map((f) => ({ path: f.path, data: readFileSync(f.abs) }))), files };
}

function description(dir: string): string {
  try {
    const head = /^---\r?\n([\s\S]*?)\r?\n---/.exec(readFileSync(join(dir, "SKILL.md"), "utf8").slice(0, 4000))?.[1] ?? "";
    return (/^description:\s*(.*)$/m.exec(head)?.[1] ?? "").trim().replace(/^["']|["']$/g, "");
  } catch {
    return "";
  }
}

function validSkillName(name: string): string {
  if (!/^[\w.@+-][\w .@+-]{0,99}$/.test(name) || name.includes("..")) throw new Error(`nom de skill refusé : ${name}`);
  return name;
}

/** Chemin relatif sûr : pas d'absolu, pas de .., pas de lecteur Windows. */
export function safeRelPath(p: string): string {
  const n = posix.normalize(p.replace(/\\/g, "/"));
  if (!n || n.startsWith("/") || n.startsWith("../") || n === ".." || /^[a-zA-Z]:/.test(n) || n.split("/").some((s) => s === ".." || s === "")) throw new Error(`chemin refusé : ${p}`);
  return n;
}

// ---------------------------------------------------------------- nœud

interface Incoming {
  id: string;
  name: string;
  pub: string;
  addr: string;
  port: number;
  code: string;
  at: number;
  status: "pending" | "accepted" | "refused";
}

interface Outgoing {
  id: string;
  name: string;
  pub: string;
  addr: string;
  port: number;
  code: string;
  at: number;
  status: "pending" | "accepted" | "refused" | "error";
  error?: string;
}

export class ShareNode {
  private me: Identity;
  private state: State;
  private origins: Record<string, Origin>;
  private server: Server | null = null;
  private socket: Socket | null = null;
  private timers: ReturnType<typeof setInterval>[] = [];
  private nearby = new Map<string, { id: string; name: string; addr: string; port: number; pub: string; seen: number }>();
  private seenAt = new Map<string, number>();
  private incoming = new Map<string, Incoming>();
  private outgoing = new Map<string, Outgoing>();
  private keys = new Map<string, Keys>();
  private usedSigs = new Map<string, number>();
  private previews = new Map<string, Bundle>();
  private news = new Map<string, { updates: number; news: number; known: Set<string> }>();
  private error: string | undefined;
  port = 0;

  constructor(private deps: ShareDeps) {
    mkdirSync(deps.home, { recursive: true });
    this.me = this.load<Identity>("identity.json") ?? this.save("identity.json", newIdentity());
    this.state = { enabled: false, name: defaultName(), skills: [], mcp: [], peers: {}, ...(this.load<State>("state.json") ?? {}) };
    this.origins = this.load<Record<string, Origin>>("origins.json") ?? {};
  }

  get id(): string {
    return this.me.id;
  }

  // ------------------------------------------------ état

  private load<T>(file: string): T | null {
    try {
      return JSON.parse(readFileSync(join(this.deps.home, file), "utf8")) as T;
    } catch {
      return null;
    }
  }

  private save<T>(file: string, data: T): T {
    writeFileSync(join(this.deps.home, file), JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
    return data;
  }

  private persist(): void {
    this.save("state.json", this.state);
    this.deps.onChange?.();
  }

  private keysFor(peerId: string, pub: string): Keys {
    const cacheKey = `${peerId}:${pub}`;
    let k = this.keys.get(cacheKey);
    if (!k) {
      k = deriveKeys(this.me, peerId, pub);
      this.keys.set(cacheKey, k);
    }
    return k;
  }

  // ------------------------------------------------ démarrage

  async setEnabled(on: boolean): Promise<void> {
    this.state.enabled = on;
    this.persist();
    if (on) await this.start();
    else this.stop();
  }

  setName(name: string): void {
    const n = name.trim().slice(0, 40);
    if (!n) throw new Error("nom vide");
    this.state.name = n;
    this.persist();
    this.announce();
  }

  /** Lance l'écoute si le partage est actif. */
  async start(): Promise<void> {
    if (!this.state.enabled || this.server) return;
    this.error = undefined;
    const server = createServer((req, res) => void this.handle(req, res));
    try {
      await new Promise<void>((ok, fail) => {
        server.once("error", fail);
        server.listen(this.deps.httpPort ?? SHARE_PORT, process.env.MISOGI_SHARE_LISTEN || "0.0.0.0", () => ok());
      });
    } catch (err) {
      this.error = `port ${this.deps.httpPort ?? SHARE_PORT} indisponible : ${(err as Error).message}`;
      this.deps.onChange?.();
      return;
    }
    this.server = server;
    this.port = (server.address() as { port: number }).port;
    if (this.deps.beacon !== false) this.startBeacon();
    if (this.deps.watch !== false) {
      this.timers.push(setInterval(() => void this.checkNews(), 60_000));
      setTimeout(() => void this.checkNews(), 3000).unref();
    }
    this.timers.push(setInterval(() => this.expire(), 30_000));
    this.deps.onChange?.();
  }

  stop(): void {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    this.server?.close();
    this.server = null;
    this.socket?.close();
    this.socket = null;
    this.nearby.clear();
    this.deps.onChange?.();
  }

  private expire(): void {
    const now = Date.now();
    for (const [k, v] of this.incoming) if (now - v.at > PAIR_TTL_MS) this.incoming.delete(k);
    for (const [k, v] of this.outgoing) if (now - v.at > PAIR_TTL_MS) this.outgoing.delete(k);
    for (const [k, t] of this.usedSigs) if (now - t > CLOCK_SKEW_MS * 2) this.usedSigs.delete(k);
    for (const [k, v] of this.nearby) if (now - v.seen > ONLINE_MS * 4) this.nearby.delete(k);
  }

  // ------------------------------------------------ découverte

  private startBeacon(): void {
    const s = createSocket({ type: "udp4", reuseAddr: true });
    s.on("error", (err) => {
      this.error = `découverte indisponible (${err.message}) : ajoute tes proches par adresse IP`;
      s.close();
      this.socket = null;
      this.deps.onChange?.();
    });
    s.on("message", (msg, rinfo) => this.onBeacon(msg, rinfo.address));
    s.bind(this.deps.beaconPort ?? BEACON_PORT, () => {
      s.setBroadcast(true);
      this.socket = s;
      this.announce();
      this.timers.push(setInterval(() => this.announce(), BEACON_EVERY_MS));
    });
  }

  private announce(): void {
    if (!this.socket) return;
    const msg = Buffer.from(JSON.stringify({ p: PROTOCOL, id: this.me.id, name: this.state.name, port: this.port, pub: this.me.pub }));
    for (const addr of broadcastAddresses()) this.socket.send(msg, this.deps.beaconPort ?? BEACON_PORT, addr, () => {});
  }

  private onBeacon(msg: Buffer, addr: string): void {
    let b: { p?: string; id?: string; name?: string; port?: number; pub?: string };
    try {
      b = JSON.parse(msg.toString("utf8"));
    } catch {
      return;
    }
    if (b.p !== PROTOCOL || !b.id || b.id === this.me.id || typeof b.port !== "number" || typeof b.pub !== "string") return;
    const isNew = !this.nearby.has(b.id);
    this.nearby.set(b.id, { id: b.id, name: String(b.name ?? "?").slice(0, 40), addr, port: b.port, pub: b.pub, seen: Date.now() });
    this.markSeen(b.id);
    const p = this.state.peers[b.id];
    // Un proche associé qui change d'adresse (DHCP) : on suit, tant que c'est bien sa clé.
    if (p && p.pub === b.pub && (p.addr !== addr || p.port !== b.port)) {
      p.addr = addr;
      p.port = b.port;
      this.persist();
    } else if (isNew) this.deps.onChange?.();
  }

  private markSeen(id: string): void {
    const was = this.online(id);
    this.seenAt.set(id, Date.now());
    if (!was && this.state.peers[id]) {
      this.deps.onChange?.();
      void this.checkNews(id);
    }
  }

  private online(id: string): boolean {
    return Date.now() - (this.seenAt.get(id) ?? 0) < ONLINE_MS;
  }

  // ------------------------------------------------ serveur réseau

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://x");
    const remote = (req.socket.remoteAddress ?? "").replace(/^::ffff:/, "");
    try {
      if (req.method === "GET" && url.pathname === "/peer/hello") return json(res, 200, { p: PROTOCOL, id: this.me.id, name: this.state.name, pub: this.me.pub, port: this.port });
      if (req.method === "POST" && url.pathname === "/peer/pair") return json(res, 200, this.onPairRequest(await readBody(req, 4096), remote));
      if (req.method === "GET" && url.pathname === "/peer/pair/status") {
        const i = this.incoming.get(url.searchParams.get("id") ?? "");
        const p = this.state.peers[url.searchParams.get("id") ?? ""];
        return json(res, 200, { status: p ? "accepted" : (i?.status ?? "unknown") });
      }
      const peer = this.authenticate(req, url, remote);
      if (!peer) return json(res, 401, { error: "non associé" });
      const { keys, sig } = peer;
      const reply = (data: unknown) => json(res, 200, seal(keys.enc, data, sig));
      switch (url.pathname) {
        case "/peer/catalog":
          return reply(this.catalog());
        case "/peer/skill":
          return reply(this.bundle(url.searchParams.get("name") ?? ""));
        case "/peer/mcp": {
          const m = this.catalog().mcp.find((x) => x.name === url.searchParams.get("name"));
          return m ? reply(m) : json(res, 404, { error: "non partagé" });
        }
        default:
          return json(res, 404, { error: "inconnu" });
      }
    } catch (err) {
      return json(res, 400, { error: (err as Error).message });
    }
  }

  private authenticate(req: IncomingMessage, url: URL, remote: string): { peer: Peer; keys: Keys; sig: string } | null {
    const from = String(req.headers["x-misogi-peer"] ?? "");
    const ts = String(req.headers["x-misogi-ts"] ?? "");
    const sig = String(req.headers["x-misogi-sig"] ?? "");
    const peer = this.state.peers[from];
    if (!peer || !/^\d+$/.test(ts) || !/^[0-9a-f]{64}$/.test(sig)) return null;
    if (Math.abs(Date.now() - Number(ts)) > CLOCK_SKEW_MS) return null;
    const keys = this.keysFor(peer.id, peer.pub);
    const want = Buffer.from(sign(keys.mac, req.method ?? "GET", url.pathname + url.search, ts, from), "hex");
    if (!timingSafeEqual(want, Buffer.from(sig, "hex"))) return null;
    if (this.usedSigs.has(sig)) return null; // rejeu
    this.usedSigs.set(sig, Date.now());
    if (remote && peer.addr !== remote) {
      peer.addr = remote;
      this.persist();
    }
    this.markSeen(peer.id);
    return { peer, keys, sig };
  }

  private onPairRequest(body: unknown, remote: string): { status: string; id: string; name: string; pub: string } {
    const b = body as { id?: string; name?: string; pub?: string; port?: number };
    if (!this.state.enabled) throw new Error("partage coupé");
    if (!b.id || typeof b.pub !== "string" || b.id === this.me.id || !/^[\w-]{8,64}$/.test(b.id)) throw new Error("demande invalide");
    const me = { id: this.me.id, name: this.state.name, pub: this.me.pub };
    const known = this.state.peers[b.id];
    if (known && known.pub === b.pub) return { status: "accepted", ...me };
    if (this.incoming.size >= 5 && !this.incoming.has(b.id)) throw new Error("trop de demandes en attente");
    const { code } = this.keysFor(b.id, b.pub);
    this.incoming.set(b.id, { id: b.id, name: String(b.name ?? "?").slice(0, 40), pub: b.pub, addr: remote, port: Number(b.port) || SHARE_PORT, code, at: Date.now(), status: "pending" });
    this.deps.onChange?.();
    return { status: "pending", ...me };
  }

  // ------------------------------------------------ association

  /** Demande d'association à un proche vu sur le réseau. */
  async pair(id: string): Promise<void> {
    const n = this.nearby.get(id);
    if (!n) throw new Error("proche introuvable sur le réseau");
    await this.requestPair(n.addr, n.port);
  }

  /** Demande d'association par adresse (192.168.1.12 ou 192.168.1.12:4320). */
  async connect(address: string): Promise<void> {
    const m = /^\s*\[?([^\]\s]+?)\]?(?::(\d+))?\s*$/.exec(address);
    if (!m) throw new Error("adresse invalide");
    await this.requestPair(m[1]!, Number(m[2]) || SHARE_PORT);
  }

  private async requestPair(addr: string, port: number): Promise<void> {
    if (!this.server) throw new Error("active d'abord le partage");
    const hello = (await fetchJson(`http://${host(addr)}:${port}/peer/hello`)) as { p: string; id: string; name: string; pub: string };
    if (hello.p !== PROTOCOL) throw new Error("ce n'est pas un Misogi compatible");
    if (hello.id === this.me.id) throw new Error("c'est cette machine");
    const r = (await fetchJson(`http://${host(addr)}:${port}/peer/pair`, { id: this.me.id, name: this.state.name, pub: this.me.pub, port: this.port })) as { status: string; id: string; name: string; pub: string };
    if (r.id !== hello.id || r.pub !== hello.pub) throw new Error("réponse incohérente : association annulée");
    const { code } = this.keysFor(r.id, r.pub);
    const o: Outgoing = { id: r.id, name: String(r.name).slice(0, 40), pub: r.pub, addr, port, code, at: Date.now(), status: "pending" };
    this.outgoing.set(r.id, o);
    if (r.status === "accepted") this.trust(o);
    else void this.pollPair(o);
    this.deps.onChange?.();
  }

  private async pollPair(o: Outgoing): Promise<void> {
    while (o.status === "pending" && Date.now() - o.at < PAIR_TTL_MS && this.outgoing.get(o.id) === o) {
      await sleep(1500);
      try {
        const r = (await fetchJson(`http://${host(o.addr)}:${o.port}/peer/pair/status?id=${encodeURIComponent(this.me.id)}`)) as { status: string };
        if (r.status === "accepted") this.trust(o);
        else if (r.status === "refused" || r.status === "unknown") {
          o.status = "refused";
          this.deps.onChange?.();
        }
      } catch (err) {
        o.error = (err as Error).message;
      }
    }
  }

  private trust(o: { id: string; name: string; pub: string; addr: string; port: number; status: string }): void {
    o.status = "accepted";
    this.state.peers[o.id] = { id: o.id, name: o.name, pub: o.pub, addr: o.addr, port: o.port, pairedAt: new Date().toISOString() };
    this.markSeen(o.id);
    this.persist();
  }

  answer(id: string, accept: boolean): void {
    const i = this.incoming.get(id);
    if (!i || i.status !== "pending") throw new Error("demande expirée");
    if (accept) this.trust(i);
    else {
      i.status = "refused";
      this.deps.onChange?.();
    }
  }

  cancelOutgoing(id: string): void {
    this.outgoing.delete(id);
    this.deps.onChange?.();
  }

  forget(id: string): void {
    delete this.state.peers[id];
    this.incoming.delete(id);
    this.outgoing.delete(id);
    this.news.delete(id);
    this.persist();
  }

  // ------------------------------------------------ ce que je partage

  setShared(kind: "skills" | "mcp", name: string, on: boolean): void {
    const list = new Set(this.state[kind]);
    if (on) list.add(name);
    else list.delete(name);
    this.state[kind] = [...list].sort();
    this.persist();
  }

  setAllShared(kind: "skills" | "mcp", names: string[]): void {
    this.state[kind] = [...new Set(names)].sort();
    this.persist();
  }

  catalog(): Catalog {
    const lib = this.deps.libraryDir();
    const skills: CatalogSkill[] = [];
    for (const name of this.state.skills) {
      const dir = join(lib, name);
      if (!existsSync(join(dir, "SKILL.md"))) continue;
      try {
        const { hash, files } = skillHash(dir);
        skills.push({ name, description: description(dir), hash, files: files.length, bytes: files.reduce((n, f) => n + f.bytes, 0), scripts: files.some((f) => isScript(f.path)) });
      } catch {
        // trop gros ou illisible : pas partagé
      }
    }
    const shared = new Set(this.state.mcp);
    const mcp: CatalogMcp[] = this.deps
      .mcpList()
      .filter((s) => shared.has(s.name))
      .map((s) => ({
        name: s.name,
        transport: s.transport,
        ...(s.transport === "stdio" ? { command: s.command, args: s.args ?? [] } : { url: s.url }),
        envKeys: Object.keys(s.env ?? {}),
        headerKeys: Object.keys(s.headers ?? {}),
      }));
    return { name: this.state.name, skills, mcp };
  }

  private bundle(name: string): Bundle {
    validSkillName(name);
    if (!this.state.skills.includes(name)) throw new Error("non partagé");
    const dir = join(this.deps.libraryDir(), name);
    const files = skillFiles(dir).map((f) => ({ path: f.path, data: readFileSync(f.abs) }));
    return { name, hash: hashFiles(files), files: files.map((f) => ({ path: f.path, data: f.data.toString("base64") })) };
  }

  // ------------------------------------------------ ce que je reçois

  private async call<T>(peerId: string, path: string): Promise<T> {
    const peer = this.state.peers[peerId];
    if (!peer) throw new Error("proche non associé");
    const keys = this.keysFor(peer.id, peer.pub);
    const ts = String(Date.now());
    const sig = sign(keys.mac, "GET", path, ts, this.me.id);
    const res = await fetch(`http://${host(peer.addr)}:${peer.port}${path}`, {
      headers: { "x-misogi-peer": this.me.id, "x-misogi-ts": ts, "x-misogi-sig": sig },
      signal: AbortSignal.timeout(path.startsWith("/peer/skill") ? 60_000 : 6000),
    });
    const body = (await res.json()) as { error?: string; iv: string; tag: string; data: string };
    if (res.status === 401) throw new Error(`${peer.name} ne te reconnaît plus : refais l'association`);
    if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
    this.markSeen(peer.id);
    return open<T>(keys.enc, body, sig);
  }

  private localStatus(name: string, hash: string, peerId: string): ItemStatus {
    const dir = join(this.deps.libraryDir(), name);
    if (!existsSync(dir)) return "new";
    const origin = this.origins[name];
    if (origin?.peer !== peerId) {
      try {
        return skillHash(dir).hash === hash ? "installed" : "conflict";
      } catch {
        return "conflict";
      }
    }
    return origin.hash === hash ? "installed" : "update";
  }

  async peerCatalog(peerId: string): Promise<PeerCatalog> {
    const c = await this.call<Catalog>(peerId, "/peer/catalog");
    const mine = new Set(this.deps.mcpList().map((s) => s.name));
    const out: PeerCatalog = {
      peer: peerId,
      name: c.name,
      skills: c.skills.map((s) => ({ ...s, status: this.localStatus(s.name, s.hash, peerId) })),
      mcp: c.mcp.map((m) => ({ ...m, status: mine.has(m.name) ? "installed" : "new" })),
    };
    this.rememberNews(peerId, out, true);
    return out;
  }

  /** Nouveautés et mises à jour, pour le badge. `seen` : l'utilisateur vient de regarder le catalogue. */
  private rememberNews(peerId: string, c: PeerCatalog, seen: boolean): void {
    const prev = this.news.get(peerId);
    const names = new Set([...c.skills.map((s) => `s:${s.name}`), ...c.mcp.map((m) => `m:${m.name}`)]);
    const known = seen || !prev ? names : prev.known;
    const updates = c.skills.filter((s) => s.status === "update").length;
    const news = seen ? 0 : [...names].filter((n) => !known.has(n)).length;
    const changed = !prev || prev.updates !== updates || prev.news !== news;
    this.news.set(peerId, { updates, news, known });
    if (changed) this.deps.onChange?.();
  }

  private async checkNews(only?: string): Promise<void> {
    for (const id of Object.keys(this.state.peers)) {
      if (only && id !== only) continue;
      try {
        const c = await this.call<Catalog>(id, "/peer/catalog");
        const mine = new Set(this.deps.mcpList().map((s) => s.name));
        this.rememberNews(id, { peer: id, name: c.name, skills: c.skills.map((s) => ({ ...s, status: this.localStatus(s.name, s.hash, id) })), mcp: c.mcp.map((m) => ({ ...m, status: mine.has(m.name) ? "installed" : "new" })) }, false);
      } catch {
        // hors ligne
      }
    }
  }

  private async fetchBundle(peerId: string, name: string): Promise<Bundle> {
    validSkillName(name);
    const b = await this.call<Bundle>(peerId, `/peer/skill?name=${encodeURIComponent(name)}`);
    if (b.name !== name) throw new Error("réponse incohérente");
    let total = 0;
    const files = b.files.map((f) => {
      const data = Buffer.from(f.data, "base64");
      total += data.length;
      return { path: safeRelPath(f.path), data };
    });
    if (files.length > MAX_FILES || total > MAX_BYTES) throw new Error("skill trop gros");
    if (!files.some((f) => f.path === "SKILL.md")) throw new Error("pas de SKILL.md : ce n'est pas un skill");
    if (hashFiles(files) !== b.hash) throw new Error("empreinte incorrecte : contenu altéré en route");
    this.previews.set(`${peerId}:${name}`, b);
    return b;
  }

  async preview(peerId: string, name: string): Promise<Preview> {
    const b = await this.fetchBundle(peerId, name);
    const files = b.files.map((f) => ({ path: f.path, bytes: Buffer.from(f.data, "base64").length, script: isScript(f.path) }));
    const md = b.files.find((f) => f.path === "SKILL.md")!;
    return { name, hash: b.hash, skillMd: Buffer.from(md.data, "base64").toString("utf8").slice(0, 20_000), files, scripts: files.some((f) => f.script), bytes: files.reduce((n, f) => n + f.bytes, 0) };
  }

  /** Installe (ou met à jour) un skill reçu : écrit à côté, puis remplace d'un coup ; l'ancienne version va à la corbeille. */
  async install(peerId: string, name: string, hash?: string): Promise<{ name: string; replaced: string | null }> {
    const cached = this.previews.get(`${peerId}:${name}`);
    const b = cached && (!hash || cached.hash === hash) ? cached : await this.fetchBundle(peerId, name);
    if (hash && b.hash !== hash) throw new Error("le skill a changé depuis l'aperçu : rouvre-le");
    const lib = this.deps.libraryDir();
    const dest = join(lib, validSkillName(name));
    const origin = this.origins[name];
    if (existsSync(dest) && origin?.peer !== peerId) throw new Error(`« ${name} » existe déjà chez toi et ne vient pas de ce proche`);
    const tmp = join(lib, `.misogi-incoming-${randomBytes(4).toString("hex")}`);
    try {
      for (const f of b.files) {
        const abs = resolve(tmp, ...safeRelPath(f.path).split("/"));
        if (!abs.startsWith(resolve(tmp) + sep)) throw new Error(`chemin refusé : ${f.path}`);
        mkdirSync(dirname(abs), { recursive: true });
        writeFileSync(abs, Buffer.from(f.data, "base64"));
      }
      let replaced: string | null = null;
      if (existsSync(dest)) {
        replaced = join(this.deps.trashDir(), `${name}-${new Date().toISOString().replace(/[:.]/g, "-")}`);
        mkdirSync(dirname(replaced), { recursive: true });
        renameSync(dest, replaced);
      }
      renameSync(tmp, dest);
      const peer = this.state.peers[peerId]!;
      this.origins[name] = { peer: peerId, peerName: peer.name, hash: b.hash, installedAt: new Date().toISOString() };
      this.save("origins.json", this.origins);
      this.previews.delete(`${peerId}:${name}`);
      this.deps.onInstalled?.(name);
      const n = this.news.get(peerId);
      if (n && n.updates > 0 && origin) n.updates--;
      this.deps.onChange?.();
      return { name, replaced };
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }

  /** Ajoute à ta liste un serveur MCP partagé (coupé pour toutes les IA : à toi de remplir ses variables). */
  async installMcp(peerId: string, name: string): Promise<void> {
    const m = await this.call<CatalogMcp>(peerId, `/peer/mcp?name=${encodeURIComponent(name)}`);
    if (m.name !== name) throw new Error("réponse incohérente");
    const peer = this.state.peers[peerId]!;
    const s: McpServer = {
      name,
      transport: m.transport,
      agents: { claude: false, codex: false, kimi: false },
      note: `reçu de ${peer.name}${m.envKeys.length || m.headerKeys.length ? " — remplis ses variables avant de l'activer" : ""}`,
    };
    if (m.transport === "stdio") {
      s.command = String(m.command ?? "");
      s.args = (m.args ?? []).map(String);
      if (m.envKeys.length) s.env = Object.fromEntries(m.envKeys.map((k) => [k, ""]));
    } else {
      s.url = String(m.url ?? "");
      if (m.headerKeys.length) s.headers = Object.fromEntries(m.headerKeys.map((k) => [k, ""]));
    }
    this.deps.mcpAdd(s);
    this.deps.onChange?.();
  }

  // ------------------------------------------------ vue

  view(): ShareView {
    const paired = this.state.peers;
    return {
      enabled: this.state.enabled,
      listening: !!this.server,
      error: this.error,
      me: { id: this.me.id, name: this.state.name, fingerprint: fingerprint(this.me.pub), port: this.port || (this.deps.httpPort ?? SHARE_PORT), addresses: lanAddresses() },
      shared: { skills: this.state.skills, mcp: this.state.mcp },
      peers: Object.values(paired).map((p) => ({ ...p, online: this.online(p.id), fingerprint: fingerprint(p.pub), updates: this.news.get(p.id)?.updates ?? 0, news: this.news.get(p.id)?.news ?? 0 })),
      nearby: [...this.nearby.values()].filter((n) => !paired[n.id] && Date.now() - n.seen < ONLINE_MS).map((n) => ({ id: n.id, name: n.name, addr: n.addr, port: n.port, fingerprint: fingerprint(n.pub) })),
      incoming: [...this.incoming.values()].filter((i) => i.status === "pending").map((i) => ({ id: i.id, name: i.name, addr: i.addr, code: i.code, fingerprint: fingerprint(i.pub) })),
      outgoing: [...this.outgoing.values()].filter((o) => o.status !== "accepted").map((o) => ({ id: o.id, name: o.name, addr: o.addr, code: o.code, status: o.status, error: o.error })),
      origins: this.origins,
    };
  }

  /** Résumé pour la fenêtre (bannière, badge). */
  summary(): { incoming: number; incomingName?: string; updates: number; news: number } {
    let updates = 0;
    let news = 0;
    for (const n of this.news.values()) {
      updates += n.updates;
      news += n.news;
    }
    const pending = [...this.incoming.values()].filter((i) => i.status === "pending");
    return { incoming: pending.length, incomingName: pending[0]?.name, updates, news };
  }
}

// ---------------------------------------------------------------- outils

function isScript(path: string): boolean {
  return SCRIPT_EXT.test(path) || /(^|\/)scripts?\//.test(path);
}

function defaultName(): string {
  try {
    return `${userInfo().username} · ${hostname()}`.slice(0, 40);
  } catch {
    return hostname().slice(0, 40);
  }
}

function host(addr: string): string {
  return addr.includes(":") ? `[${addr}]` : addr;
}

/** Cartes virtuelles (WSL, Hyper-V, VMware, VirtualBox, Docker, VPN) : jamais l'adresse que voit un proche. */
const VIRTUAL = /vethernet|wsl|hyper-v|vmware|vmnet|virtualbox|vbox|docker|br-|veth|loopback|tailscale|zerotier|utun|tun|tap/i;

/** Adresses à donner à un proche : celles du vrai réseau d'abord (les cartes virtuelles seulement s'il n'y a rien d'autre). */
export function lanAddresses(): string[] {
  const all = Object.entries(networkInterfaces()).flatMap(([name, list]) => (list ?? []).filter((i) => i.family === "IPv4" && !i.internal).map((i) => ({ name, address: i.address })));
  const real = all.filter((i) => !VIRTUAL.test(i.name));
  return (real.length ? real : all).map((i) => i.address);
}

/** 255.255.255.255 plus l'adresse de diffusion de chaque réseau (certains routeurs ne relaient que celle-ci). */
function broadcastAddresses(): string[] {
  const out = new Set(["255.255.255.255"]);
  for (const i of Object.values(networkInterfaces()).flat()) {
    if (!i || i.family !== "IPv4" || i.internal) continue;
    const a = i.address.split(".").map(Number);
    const m = i.netmask.split(".").map(Number);
    out.add(a.map((x, k) => (x | (~m[k]! & 255)) >>> 0).join("."));
  }
  return [...out];
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function fetchJson(url: string, body?: unknown): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: body === undefined ? "GET" : "POST",
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    });
  } catch (err) {
    const cause = (err as { cause?: { code?: string } }).cause?.code;
    throw new Error(cause === "ECONNREFUSED" ? "personne n'écoute à cette adresse (partage coupé chez ton proche ?)" : (err as Error).name === "TimeoutError" ? "pas de réponse (pare-feu ou autre réseau ?)" : (err as Error).message);
  }
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data;
}

function json(res: ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
}

async function readBody(req: IncomingMessage, max: number): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > max) throw new Error("requête trop grosse");
    chunks.push(c as Buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}
