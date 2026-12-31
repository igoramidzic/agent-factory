/**
 * Which code the chats run on, to tell whether it has changed since they were tested. It takes the
 * source, and git to say which commits changed it. The image of a deployment has no git repository, so
 * there it only tells one state from another.
 */

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

/** The service that holds the chats. Whatever it needs of this repository has a part in them. */
const SERVICE = "@af/api";
/** It only serves the pages about the chats, and nothing that a chat does goes through it. */
const APART = new Set(["@af/admin-api"]);
/** Files that are there for whoever works on the code. */
const BESIDE = /(^|\/)test\/|\.md$|(^|\/)(eslint|vitest)\.config\.\w+$/;
/** What is made from the source, or put beside it. Git leaves it out by itself. */
const MADE = /(^|\/)(node_modules|dist|coverage|\.turbo|\.DS_Store)(\/|$)/;
/** More than anybody reads. */
const COMMITS = 100;
const MOST_OUTPUT = 64 * 1024 * 1024;

export interface Commit {
  id: string;
  /** Its first line. */
  subject: string;
  at: Date;
}
export interface CodeState {
  /** Tells one state of these files from any other, whether it was committed or not. */
  code: string;
  /** The commit that is checked out. Null: there is no git here. */
  revision: string | null;
  /** Files of the chats that are not as they are in that commit. */
  changed: string[];
}

export class ChatCode {
  /** What a commit has in it stays the same. */
  private readonly known = new Map<string, Promise<string | null>>();

  constructor(private readonly root = fileURLToPath(new URL("../../..", import.meta.url))) {}

  /** Null: the source is not here. */
  async now(): Promise<CodeState | null> {
    let folders: string[];
    try {
      folders = this.folders();
    } catch {
      return null;
    }
    return (await this.fromGit(folders)) ?? (await this.fromFiles(folders));
  }

  /** The same `code` as git has for these files. */
  private async fromFiles(folders: string[]): Promise<CodeState | null> {
    try {
      const listed = await Promise.all(
        folders.map((folder) => readdir(this.at(folder), { recursive: true, withFileTypes: true })),
      );
      const files = listed
        .flat()
        .filter((entry) => entry.isFile())
        .map(({ parentPath, name }) =>
          relative(this.root, join(parentPath, name)).split(sep).join("/"),
        )
        .filter((file) => matters(file) && !MADE.test(file));
      const hashes: [string, string][] = [];
      for (const file of files) hashes.push([file, blobOf(await readFile(this.at(file)))]);
      return { code: hashOf(hashes), revision: null, changed: [] };
    } catch {
      return null;
    }
  }

  private async fromGit(folders: string[]): Promise<CodeState | null> {
    try {
      const [revision, listed, status] = await Promise.all([
        this.git(["rev-parse", "--short", "HEAD"]),
        this.git(["ls-files", "-z", "-co", "--exclude-standard", "--", ...folders]),
        this.git(["status", "--porcelain", "-z", "--no-renames", "-uall", "--", ...folders]),
      ]);
      const files = namesIn(listed).filter((file) => matters(file) && existsSync(this.at(file)));
      const hashes = await this.git(["hash-object", "--stdin-paths"], files.join("\n") + "\n");
      const lines = hashes.trim().split("\n");
      return {
        code: hashOf(files.map((file, index) => [file, lines[index]!])),
        revision: revision.trim(),
        // Two letters and a space stand before each name.
        changed: namesIn(status)
          .map((line) => line.slice(3))
          .filter(matters),
      };
    } catch {
      return null;
    }
  }

  /** What `code` was in a commit. Null: it is not there. */
  in(revision: string): Promise<string | null> {
    const known = this.known.get(revision) ?? this.read(revision);
    this.known.set(revision, known);
    return known;
  }

  private async read(revision: string): Promise<string | null> {
    try {
      const listed = await this.git(["ls-tree", "-r", "-z", revision, "--", ...this.folders()]);
      return hashOf(
        namesIn(listed).flatMap((line): [string, string][] => {
          const [about, file] = line.split("\t") as [string, string];
          return matters(file) ? [[file, about.split(" ")[2]!]] : [];
        }),
      );
    } catch {
      return null;
    }
  }

  /** The commits after this one that changed what the chats run on, the newest first. */
  async since(revision: string): Promise<Commit[] | null> {
    try {
      const said = await this.git([
        "log",
        `--max-count=${COMMITS}`,
        "--format=%h%x09%cI%x09%s",
        `${revision}..HEAD`,
        "--",
        ...this.folders(),
        ":(exclude,glob)**/test/**",
        ":(exclude,glob)**/*.md",
      ]);
      return said
        .split("\n")
        .filter(Boolean)
        .map((line) => {
          const [id, at, ...subject] = line.split("\t") as [string, string, ...string[]];
          return { id, at: new Date(at), subject: subject.join("\t") };
        });
    } catch {
      return null;
    }
  }

  /** The service, and every package that it needs, itself or through another one. */
  private folders(): string[] {
    const packages = new Map<string, { folder: string; needs: string[] }>();
    for (const parent of ["apps", "packages"])
      for (const name of readdirSync(this.at(parent))) {
        const folder = `${parent}/${name}`;
        const file = this.at(`${folder}/package.json`);
        if (!existsSync(file)) continue;
        const { name: called, dependencies = {} } = JSON.parse(readFileSync(file, "utf8")) as {
          name: string;
          dependencies?: Record<string, string>;
        };
        packages.set(called, { folder, needs: Object.keys(dependencies) });
      }
    const found = new Set<string>();
    const add = (name: string) => {
      const one = packages.get(name);
      if (!one || APART.has(name) || found.has(one.folder)) return;
      found.add(one.folder);
      one.needs.forEach(add);
    };
    add(SERVICE);
    if (!found.size) throw new Error(`${SERVICE} is not here.`);
    return [...found].sort();
  }

  private at(file: string): string {
    return join(this.root, file);
  }

  private git(args: string[], input = ""): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = execFile(
        "git",
        args,
        { cwd: this.root, maxBuffer: MOST_OUTPUT },
        (error, said) => (error ? reject(new Error(error.message)) : resolve(said)),
      );
      // It can end before it has read all of this, and says so by its exit code.
      child.stdin?.on("error", () => undefined).end(input);
    });
  }
}

const matters = (file: string) => !BESIDE.test(file);
const namesIn = (said: string) => said.split("\0").filter(Boolean);

/** What git calls the content of a file. */
const blobOf = (content: Buffer) =>
  createHash("sha1").update(`blob ${content.length}\0`).update(content).digest("hex");

function hashOf(files: [file: string, hash: string][]): string {
  const lines = files.map(([file, hash]) => `${file} ${hash}`).sort();
  return createHash("sha256").update(lines.join("\n")).digest("hex").slice(0, 16);
}
