import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { McpServer } from "../src/library.js";
import { safeRelPath, ShareNode } from "../src/share.js";

const nodes: ShareNode[] = [];

function makeNode(label: string) {
  const root = mkdtempSync(join(tmpdir(), `share-${label}-`));
  const lib = join(root, "skills");
  mkdirSync(lib, { recursive: true });
  const mcp: McpServer[] = [];
  const installed: string[] = [];
  const node = new ShareNode({
    home: join(root, "state"),
    libraryDir: () => lib,
    trashDir: () => join(root, "trash"),
    mcpList: () => mcp,
    mcpAdd: (s) => void mcp.push(s),
    onInstalled: (n) => void installed.push(n),
    httpPort: 0,
    beacon: false,
    watch: false,
  });
  nodes.push(node);
  return { node, lib, mcp, installed, root };
}

function skill(lib: string, name: string, body = "v1", extra: Record<string, string> = {}) {
  mkdirSync(join(lib, name), { recursive: true });
  writeFileSync(join(lib, name, "SKILL.md"), `---\nname: ${name}\ndescription: ${name} pour les proches\n---\n${body}\n`);
  for (const [p, c] of Object.entries(extra)) {
    mkdirSync(join(lib, name, p, ".."), { recursive: true });
    writeFileSync(join(lib, name, p), c);
  }
}

async function paired() {
  const a = makeNode("a");
  const b = makeNode("b");
  await a.node.setEnabled(true);
  await b.node.setEnabled(true);
  await b.node.connect(`127.0.0.1:${a.node.port}`);
  return { a, b };
}

async function until(f: () => boolean, ms = 5000) {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error("délai dépassé");
    await new Promise((r) => setTimeout(r, 50));
  }
}

afterEach(() => {
  for (const n of nodes.splice(0)) n.stop();
});

describe("partage entre proches", () => {
  it("associe deux Misogi avec le même code des deux côtés, après accord du propriétaire", async () => {
    const { a, b } = await paired();
    const asked = a.node.view().incoming[0]!;
    const waiting = b.node.view().outgoing[0]!;
    expect(asked.code).toMatch(/^\d{3} \d{3}$/);
    expect(asked.code).toBe(waiting.code);
    expect(a.node.view().peers).toEqual([]); // rien sans accord
    a.node.answer(b.node.id, true);
    await until(() => b.node.view().peers.length === 1);
    expect(a.node.view().peers[0]).toMatchObject({ id: b.node.id, online: true });
    expect(b.node.view().peers[0]).toMatchObject({ id: a.node.id });
  });

  it("refuse : rien n'est associé", async () => {
    const { a, b } = await paired();
    a.node.answer(b.node.id, false);
    await until(() => b.node.view().outgoing[0]?.status === "refused");
    expect(b.node.view().peers).toEqual([]);
    await expect(b.node.peerCatalog(a.node.id)).rejects.toThrow(/non associé/);
  });

  it("ne montre que ce qui est partagé, installe avec vérification, puis propose la mise à jour", async () => {
    const { a, b } = await paired();
    a.node.answer(b.node.id, true);
    await until(() => b.node.view().peers.length === 1);
    skill(a.lib, "recettes", "v1", { "scripts/run.py": "print(1)" });
    skill(a.lib, "prive");
    a.node.setShared("skills", "recettes", true);
    a.mcp.push({ name: "github", transport: "stdio", command: "npx", args: ["-y", "gh"], env: { GITHUB_TOKEN: "ghp_secret" }, secrets: ["GITHUB_TOKEN"], agents: { claude: true, codex: true, kimi: true } });
    a.node.setShared("mcp", "github", true);

    const cat = await b.node.peerCatalog(a.node.id);
    expect(cat.skills.map((s) => [s.name, s.status, s.scripts])).toEqual([["recettes", "new", true]]);
    expect(JSON.stringify(cat)).not.toContain("ghp_secret"); // jamais de valeur
    expect(cat.mcp[0]).toMatchObject({ name: "github", envKeys: ["GITHUB_TOKEN"] });

    const pv = await b.node.preview(a.node.id, "recettes");
    expect(pv.skillMd).toContain("v1");
    expect(pv.files.find((f) => f.path === "scripts/run.py")?.script).toBe(true);
    await b.node.install(a.node.id, "recettes", pv.hash);
    expect(readFileSync(join(b.lib, "recettes", "scripts", "run.py"), "utf8")).toBe("print(1)");
    expect(b.installed).toEqual(["recettes"]);
    expect((await b.node.peerCatalog(a.node.id)).skills[0]!.status).toBe("installed");

    skill(a.lib, "recettes", "v2");
    expect((await b.node.peerCatalog(a.node.id)).skills[0]!.status).toBe("update");
    const r = await b.node.install(a.node.id, "recettes");
    expect(readFileSync(join(b.lib, "recettes", "SKILL.md"), "utf8")).toContain("v2");
    expect(existsSync(join(r.replaced!, "SKILL.md"))).toBe(true); // l'ancienne version à la corbeille

    await b.node.installMcp(a.node.id, "github");
    expect(b.mcp[0]).toMatchObject({ name: "github", command: "npx", env: { GITHUB_TOKEN: "" }, agents: { claude: false, codex: false, kimi: false } });

    await expect(b.node.preview(a.node.id, "prive")).rejects.toThrow(/non partagé/);
  });

  it("n'écrase pas un skill local qui ne vient pas de ce proche", async () => {
    const { a, b } = await paired();
    a.node.answer(b.node.id, true);
    await until(() => b.node.view().peers.length === 1);
    skill(a.lib, "notes", "de A");
    skill(b.lib, "notes", "à moi");
    a.node.setShared("skills", "notes", true);
    expect((await b.node.peerCatalog(a.node.id)).skills[0]!.status).toBe("conflict");
    await expect(b.node.install(a.node.id, "notes")).rejects.toThrow(/existe déjà/);
    expect(readFileSync(join(b.lib, "notes", "SKILL.md"), "utf8")).toContain("à moi");
  });

  it("refuse les requêtes non signées, rejouées ou d'un proche oublié", async () => {
    const { a, b } = await paired();
    a.node.answer(b.node.id, true);
    await until(() => b.node.view().peers.length === 1);
    const url = `http://127.0.0.1:${a.node.port}/peer/catalog`;
    expect((await fetch(url)).status).toBe(401);
    expect((await fetch(url, { headers: { "x-misogi-peer": b.node.id, "x-misogi-ts": String(Date.now()), "x-misogi-sig": "0".repeat(64) } })).status).toBe(401);
    a.node.forget(b.node.id);
    await expect(b.node.peerCatalog(a.node.id)).rejects.toThrow(/ne te reconnaît plus/);
  });

  it("refuse les chemins qui sortent du dossier du skill", () => {
    for (const p of ["../x", "/etc/passwd", "a/../../b", "C:/Windows/x", ".."]) expect(() => safeRelPath(p)).toThrow(/refusé/);
    expect(safeRelPath("scripts\\run.py")).toBe("scripts/run.py");
  });
});
