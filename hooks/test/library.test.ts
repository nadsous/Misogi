import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "smol-toml";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { adoptServer, applyAll, codexMcpToml, deleteServer, fromAgent, importAll, libraryView, listSkills, replaceCopyWithLink, saveServer, setServerAgent, setSkillLink, shareSkill, testServer, toAgent } from "../src/library.js";

const VARS = ["MISOGI_HOME", "MISOGI_SKILLS_DIR", "CLAUDE_CONFIG_DIR", "KIMI_HOME", "CODEX_HOME"];
let root = "";

function skill(dir: string, name: string, description = `${name} fait quelque chose`): string {
  const d = join(dir, name);
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n`);
  return d;
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "library-"));
  process.env.MISOGI_HOME = join(root, "misogi");
  process.env.MISOGI_SKILLS_DIR = join(root, "agents", "skills");
  process.env.CLAUDE_CONFIG_DIR = join(root, "claude");
  process.env.KIMI_HOME = join(root, "kimi");
  process.env.CODEX_HOME = join(root, "codex");
  for (const d of ["claude", "kimi", "codex"]) mkdirSync(join(root, d, "skills"), { recursive: true });
});

afterEach(() => {
  for (const k of VARS) delete process.env[k];
});

describe("skills", () => {
  it("relie un skill de la bibliothèque à Claude ; Codex et Kimi la lisent d'eux-mêmes", () => {
    skill(process.env.MISOGI_SKILLS_DIR!, "pdf");
    expect(listSkills()[0]).toMatchObject({ name: "pdf", home: "library", agents: { claude: "off", codex: "native", kimi: "native" } });
    setSkillLink("pdf", "claude", true);
    const link = join(root, "claude", "skills", "pdf");
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readFileSync(join(link, "SKILL.md"), "utf8")).toContain("pdf fait");
    expect(listSkills()[0]!.agents.claude).toBe("linked");
    setSkillLink("pdf", "claude", false);
    expect(existsSync(link)).toBe(false);
    expect(existsSync(join(process.env.MISOGI_SKILLS_DIR!, "pdf", "SKILL.md"))).toBe(true); // la bibliothèque reste intacte
  });

  it("partage un skill propre à Claude : déplacé dans la bibliothèque, Claude garde un lien", () => {
    skill(join(root, "claude", "skills"), "mon-skill");
    expect(listSkills()[0]).toMatchObject({ name: "mon-skill", home: "claude", agents: { claude: "own", codex: "off" } });
    shareSkill("mon-skill", "claude");
    expect(existsSync(join(process.env.MISOGI_SKILLS_DIR!, "mon-skill", "SKILL.md"))).toBe(true);
    expect(listSkills()[0]).toMatchObject({ home: "library", agents: { claude: "linked", codex: "native", kimi: "native" } });
  });

  it("ne supprime jamais un vrai dossier : une copie part à la corbeille avant le lien", () => {
    skill(process.env.MISOGI_SKILLS_DIR!, "pdf");
    skill(join(root, "claude", "skills"), "pdf", "ancienne copie");
    expect(listSkills()[0]!.agents.claude).toBe("copy");
    expect(() => setSkillLink("pdf", "claude", true)).toThrow(/copie/);
    const kept = replaceCopyWithLink("pdf", "claude");
    expect(readFileSync(join(kept, "SKILL.md"), "utf8")).toContain("ancienne copie");
    expect(listSkills()[0]!.agents.claude).toBe("linked");
  });

  it("refuse les noms qui sortent du dossier", () => {
    expect(() => setSkillLink("../x", "claude", true)).toThrow(/refusé/);
  });
});

describe("serveurs MCP", () => {
  function seed() {
    writeFileSync(
      join(root, "claude", ".claude.json"),
      JSON.stringify({ numStartups: 3, mcpServers: { composio: { type: "http", url: "https://mcp.example/x", headers: { "x-key": "k" } } } }),
    );
    writeFileSync(
      join(root, "kimi", "mcp.json"),
      JSON.stringify({ mcpServers: { obsidian: { command: "obs.exe", args: [], env: { OBSIDIAN_API_KEY: "secret" } }, composio: { url: "https://autre" } } }),
    );
  }

  it("importe une fois les serveurs des trois IA, puis écrit chacun dans le format de chaque IA", () => {
    seed();
    const lib = importAll();
    expect(lib.servers.map((s) => s.name)).toEqual(["composio", "obsidian"]);
    expect(lib.servers[0]).toMatchObject({ agents: { claude: true, kimi: true, codex: false } });
    expect(lib.servers[0]!.note).toMatch(/différente chez kimi/);

    setServerAgent("obsidian", "claude", true);
    setServerAgent("composio", "codex", true);
    const claude = JSON.parse(readFileSync(join(root, "claude", ".claude.json"), "utf8"));
    expect(claude.numStartups).toBe(3); // le reste du fichier est intact
    expect(claude.mcpServers.obsidian).toMatchObject({ type: "stdio", command: "obs.exe", env: { OBSIDIAN_API_KEY: "secret" } });
    const codex = parse(readFileSync(join(root, "codex", "config.toml"), "utf8")) as { mcp_servers: Record<string, { url: string }> };
    expect(codex.mcp_servers.composio!.url).toBe("https://mcp.example/x");
    expect(existsSync(join(root, "claude", ".claude.json.misogi-backup"))).toBe(true);

    // Kimi reçoit la définition de la liste (celle de Claude) à la prochaine synchronisation.
    applyAll();
    const kimi = JSON.parse(readFileSync(join(root, "kimi", "mcp.json"), "utf8"));
    expect(kimi.mcpServers.composio).toEqual({ url: "https://mcp.example/x", transport: "http", headers: { "x-key": "k" } });
    expect(libraryView().mcp.every((s) => Object.values(s.state).every((x) => x === "ok" || x === "off"))).toBe(true);
  });

  it("ne touche pas aux serveurs ajoutés à la main hors de la liste, et les propose", () => {
    seed();
    importAll();
    const file = join(root, "kimi", "mcp.json");
    const j = JSON.parse(readFileSync(file, "utf8"));
    j.mcpServers.perso = { command: "perso" };
    writeFileSync(file, JSON.stringify(j));
    setServerAgent("obsidian", "kimi", false);
    const after = JSON.parse(readFileSync(file, "utf8")).mcpServers;
    expect(Object.keys(after).sort()).toEqual(["composio", "perso"]);
    expect(libraryView().outside).toEqual([{ agent: "kimi", name: "perso", server: expect.objectContaining({ command: "perso" }) }]);
    adoptServer("kimi", "perso");
    expect(libraryView().outside).toEqual([]);
  });

  it("garde le bloc Codex valide et laisse le reste de config.toml en place", () => {
    const base = 'model = "gpt-5"\n\n[mcp_servers.manuel]\ncommand = "x"\n';
    const out = codexMcpToml(base, { docs: { command: "npx", args: ["-y", "docs"] } });
    expect(parse(out)).toMatchObject({ model: "gpt-5", mcp_servers: { manuel: { command: "x" }, docs: { command: "npx" } } });
    expect(codexMcpToml(out, {})).toBe(base);
  });

  it("range les secrets dans le trousseau et fait lancer le serveur par Misogi", () => {
    const s = { name: "obs", transport: "stdio" as const, command: "obs.exe", args: [], env: { KEY: "" }, secrets: ["KEY"], agents: { claude: true, codex: false, kimi: false } };
    const def = toAgent("claude", s)!;
    expect(def.command).toBe("node");
    expect(def.args).toEqual([expect.stringMatching(/cli\.js$/), "mcp-run", "obs"]);
    expect(def.env).toBeUndefined();
    // La ligne écrite par Misogi n'est pas réimportée comme un nouveau serveur.
    expect(fromAgent("claude", "obs", def)).toBeNull();
  });

  it("sous Windows, défait le cmd /c à l'import", () => {
    expect(fromAgent("claude", "a", { command: "cmd", args: ["/c", "npx", "-y", "pkg"] })).toMatchObject({ command: "npx", args: ["-y", "pkg"] });
  });

  it("teste un serveur : poignée de main MCP puis liste des outils", async () => {
    const script = join(root, "fake-mcp.mjs");
    writeFileSync(
      script,
      `process.stdin.on("data", (d) => { for (const l of String(d).split("\\n").filter(Boolean)) { const m = JSON.parse(l);
        if (m.id === 1) console.log(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { serverInfo: { name: "faux" } } }));
        if (m.id === 2) console.log(JSON.stringify({ jsonrpc: "2.0", id: 2, result: { tools: [{}, {}] } })); } });`,
    );
    await saveServer({ name: "faux", transport: "stdio", command: process.execPath, args: [script], agents: { claude: false, codex: false, kimi: false } });
    expect(await testServer("faux", 10_000)).toMatchObject({ ok: true, server: "faux", tools: 2 });
    await deleteServer("faux");
    expect(libraryView().mcp).toEqual([]);
  });
});
