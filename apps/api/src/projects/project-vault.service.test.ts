import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { Project } from "@zibby/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { VaultService } from "../memory/vault.service";
import { ProjectVaultService } from "./project-vault.service";

const project = { id: "acme", name: "Acme" } as Project;

describe("ProjectVaultService (folder layout)", () => {
  let dir: string;
  let svc: ProjectVaultService;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "project-vault-"));
    svc = new ProjectVaultService(dir);
  });
  afterEach(() => fs.rm(dir, { recursive: true, force: true }));

  it("writes projects/<id>/<id>.md and migrates a legacy flat note", async () => {
    await fs.mkdir(path.join(dir, "projects"), { recursive: true });
    await fs.writeFile(path.join(dir, "projects", "acme.md"), "old");
    await svc.write(project);
    expect(await fs.readFile(path.join(dir, "projects", "acme", "acme.md"), "utf8")).toContain(
      "# Acme",
    );
    await expect(fs.stat(path.join(dir, "projects", "acme.md"))).rejects.toThrow();
  });

  it("remove deletes the note but keeps TODO.md", async () => {
    await svc.write(project);
    await fs.writeFile(path.join(dir, "projects", "acme", "TODO.md"), "1. [ ] x");
    await svc.remove("acme");
    await expect(fs.stat(path.join(dir, "projects", "acme", "acme.md"))).rejects.toThrow();
    await expect(fs.stat(path.join(dir, "projects", "acme", "TODO.md"))).resolves.toBeTruthy();
  });

  it("VaultService resolves folder + legacy notes and ignores index.md/TODO.md", async () => {
    await svc.write(project);
    await fs.writeFile(path.join(dir, "projects", "acme", "TODO.md"), "1. [ ] x");
    await fs.writeFile(path.join(dir, "projects", "index.md"), "# projects");
    await fs.writeFile(path.join(dir, "projects", "legacy.md"), "# Legacy");
    const vault = new VaultService(dir);
    expect((await vault.note("acme")).path).toBe(path.join("projects", "acme", "acme.md"));
    expect((await vault.note("legacy")).path).toBe(path.join("projects", "legacy.md"));
    await expect(vault.note("TODO")).rejects.toThrow();
    await expect(vault.note("index")).rejects.toThrow();
  });

  describe("keeps what it did not generate", () => {
    const note = () => path.join(dir, "projects", "acme", "acme.md");
    const read = () => fs.readFile(note(), "utf8");
    const before = {
      id: "acme",
      name: "Acme",
      desc: "Old\nsecond line\n\nthird",
      identity: { people: [{ name: "Ann", role: "PM", vip: true }] },
    } as Project;
    const after = {
      id: "acme",
      name: "Acme 2",
      desc: "New desc",
      identity: { people: [{ name: "Bob", role: "Dev", vip: false }] },
    } as Project;
    const tail =
      "## Decisions and lessons (ZIBBY)\n\n- 2026-12-27 · r1 · keep\n- [[distilled-2026-12-27]]\n\n## Audity\n\noperator text\n";

    async function annotate(): Promise<void> {
      const raw = (await read()).replace("---\n", "---\nowner: karel\n");
      await fs.writeFile(note(), `${raw}\n${tail}`);
    }

    it("replaces the generated parts and keeps the rest", async () => {
      await svc.write(before);
      await annotate();
      await svc.write(after, before);
      const raw = await read();
      expect(raw).toContain("# Acme 2\n\n> New desc\n");
      expect(raw).toContain("| Bob | Dev |");
      expect(raw).toContain("owner: karel");
      expect(raw.endsWith(`\n\n${tail}`)).toBe(true);
      expect(raw).not.toMatch(/Old|second line|third|\| Ann |# Acme\n/);
      expect(raw.match(/## Team/g)).toHaveLength(1);
    });

    it("drops the generated team and desc when the project no longer has them", async () => {
      await svc.write(before);
      await annotate();
      await svc.write(project, before);
      const raw = await read();
      expect(raw).not.toMatch(/## Team|\| Ann |second line|^desc:/m);
      expect(raw.endsWith(`# Acme\n\n${tail}`)).toBe(true);
    });

    it("does not grow on repeated updates with a multi-line desc", async () => {
      await svc.write(before);
      await annotate();
      await svc.write(before);
      const once = await read();
      for (let i = 0; i < 10; i++) await svc.write(before);
      expect(await read()).toBe(once);
    });

    it("keeps an operator heading that stands where the generated title was", async () => {
      await svc.write(before);
      await fs.writeFile(note(), (await read()).replace("# Acme\n", "# Audit log\n"));
      await svc.write(after, before);
      const raw = await read();
      expect(raw).toContain("# Acme 2\n");
      expect(raw).toContain("# Audit log\n");
    });

    it("keeps a row the operator added to the Team table, once, on every update", async () => {
      await svc.write(before);
      // Obsidian pads the table; the operator adds a row and changes nothing else.
      const padded = (await read())
        .replace("| Name | Role | VIP |", "| Name | Role   | VIP |")
        .replace("| Ann | PM | ✓ |", "| Ann  | PM     | ✓   |\n| Eve  | Client |     |");
      await fs.writeFile(note(), padded);
      await svc.write(after, before);
      await svc.write(after, after);
      const raw = await read();
      expect(raw).toContain("| Bob | Dev |  |\n| Eve  | Client |     |\n");
      expect(raw).not.toContain("Ann");
      expect(raw.match(/Eve/g)).toHaveLength(1);
      expect(raw.match(/## Team/g)).toHaveLength(1);
      await svc.write(project, after);
      expect(await read()).toContain("| Eve  | Client |");
    });

    it("keeps a plain date and CRLF line ends", async () => {
      await svc.write(before);
      const crlf = `${await read()}\nmine\n`
        .replace("---\n", "---\ncreated: 2026-12-01\n")
        .replace(/\n/g, "\r\n");
      await fs.writeFile(note(), crlf);
      await svc.write(after, before);
      const raw = await read();
      expect(raw).toContain("created: 2026-12-01\r\n");
      expect(raw).toContain("mine\r\n");
      expect(raw).not.toMatch(/(?<!\r)\n/);
    });

    it("leaves a note that does not parse as it is", async () => {
      await fs.mkdir(path.dirname(note()), { recursive: true });
      const broken = "---\ntitle: [unclosed\n---\nmine\n";
      await fs.writeFile(note(), broken);
      await svc.write(after);
      await svc.write(after);
      expect(await read()).toBe(broken);
    });

    it("carries a legacy flat note's text into the folder note", async () => {
      await fs.mkdir(path.join(dir, "projects"), { recursive: true });
      await fs.writeFile(path.join(dir, "projects", "acme.md"), "# Acme\n\nmine\n");
      await svc.write(after);
      expect(await read()).toContain("mine");
      await expect(fs.stat(path.join(dir, "projects", "acme.md"))).rejects.toThrow();
    });
  });
});
