// Makes and picks the list of store functions for a CARTA version. The lists are in api/<version>.txt.
import {execFileSync} from "node:child_process";
import {existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync} from "node:fs";
import {createRequire} from "node:module";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import type {Node, SignatureDeclarationBase} from "typescript";

import {WORKSPACE} from "./builds.ts";

const require = createRequire(import.meta.url);

/** A commit, and a clone or worktree that has it. */
export interface Commit {
    path: string;
    commit: string;
}

export interface ApiList {
    lines: string[];
    /** Says when the list is for another version. */
    note: string;
}

const FOLDER = process.env.CARTA_API_FOLDER ?? fileURLToPath(new URL("api", import.meta.url));
// Raise the number when makeApiList gives other lines, so that saved lists are made again.
const CACHE = join(FOLDER, "commits", "2");
const REPOSITORY = process.env.CARTA_FRONTEND_REPOSITORY ?? join(WORKSPACE, "carta-frontend");

/** Reads many files of a commit with one git process, which is much faster than one for each file. */
function readFiles(repository: string, ref: string, files: string[]): string[] {
    const input = files.map(file => `${ref}:${file}\n`).join("");
    const output = execFileSync("git", ["-C", repository, "cat-file", "--batch"], {input, maxBuffer: 1 << 28, stdio: ["pipe", "pipe", "ignore"]});
    let position = 0;
    return files.map(() => {
        // Each file is "<id> blob <size>", a line break, the content and a line break.
        const end = output.indexOf(10, position);
        const size = Number(output.toString("utf8", position, end).split(" ").at(-1));
        if (!Number.isInteger(size)) throw new Error("git cannot read a source file");
        position = end + 1 + size + 1;
        return output.toString("utf8", end + 1, end + 1 + size);
    });
}

/**
 * Lists the public members of the frontend's stores, one line each. It reads the source from git,
 * so the checkout does not change and needs no installed packages.
 */
export function makeApiList(ref: string, repository = REPOSITORY): string[] {
    // Loading the parser is slow, and most searches do not need it.
    const ts = require("typescript") as typeof import("typescript");
    const git = (...args: string[]) => execFileSync("git", ["-C", repository, ...args], {encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "ignore"]});
    const files = git("ls-tree", "-r", "--name-only", ref, "src/stores")
        .split("\n")
        .filter(file => /\.tsx?$/.test(file) && !/\.test\.|\/index\.ts$/.test(file));
    const lines = new Set<string>();

    const sources = readFiles(repository, ref, files);
    for (const [index, file] of files.entries()) {
        const source = ts.createSourceFile(file, sources[index], ts.ScriptTarget.Latest, true);
        const clean = (node: Node) => node.getText(source).replace(/\s+/g, " ");
        const signature = (node: SignatureDeclarationBase) => {
            const type = node.type ? `: ${clean(node.type)}` : "";
            return `(${node.parameters.map(clean).join(", ")})${type}`;
        };
        const visit = (node: Node) => {
            if (ts.isClassDeclaration(node) && node.name) {
                for (const member of node.members) {
                    const flags = ts.getCombinedModifierFlags(member);
                    if (!member.name || flags & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected)) continue;
                    const start = `${node.name.text}: ${flags & ts.ModifierFlags.Static ? "static " : ""}`;
                    const name = clean(member.name);
                    if (ts.isMethodDeclaration(member)) {
                        lines.add(`${start}${member.asteriskToken || flags & ts.ModifierFlags.Async ? "async " : ""}${name}${signature(member)}`);
                    } else if (ts.isGetAccessor(member)) {
                        lines.add(`${start}get ${name}${member.type ? `: ${clean(member.type)}` : ""}`);
                    } else if (ts.isPropertyDeclaration(member)) {
                        const value = member.initializer;
                        if (value && ts.isArrowFunction(value)) {
                            const isAsync = value.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword);
                            lines.add(`${start}${isAsync ? "async " : ""}${name}${signature(value)}`);
                        } else {
                            const type = member.type ? `: ${clean(member.type)}` : value ? ` = ${clean(value).slice(0, 80)}` : "";
                            lines.add(`${start}${name}${type}`);
                        }
                    }
                }
            }
            ts.forEachChild(node, visit);
        };
        visit(source);
    }
    return [...lines].sort();
}

const buildLists = new Map<string, string[]>();

/** Gives {lines, note} for a frontend build, from the commit of its worktree. */
export function getBuildApiList({path, commit}: Commit): ApiList {
    let lines = buildLists.get(commit);
    if (!lines) {
        const file = join(CACHE, `${commit}.txt`);
        lines = existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : makeApiList(commit, path);
        if (!existsSync(file)) {
            mkdirSync(CACHE, {recursive: true});
            writeFileSync(file, `${lines.join("\n")}\n`);
        }
        buildLists.set(commit, lines);
    }
    return {lines, note: ""};
}

/** Gives {lines, note} for a version. The note says when the list is for another version. */
export function getApiList(version?: string): ApiList {
    const known = version !== undefined && /^\d+\.\d+\.\d+[\w.-]*$/.test(version);
    const read = (name: string) => readFileSync(join(FOLDER, `${name}.txt`), "utf8").split("\n").filter(Boolean);
    if (known && existsSync(join(FOLDER, `${version}.txt`))) return {lines: read(version), note: ""};
    if (known) {
        try {
            const lines = makeApiList(`refs/tags/v${version}`);
            if (lines.length) {
                mkdirSync(FOLDER, {recursive: true});
                writeFileSync(join(FOLDER, `${version}.txt`), `${lines.join("\n")}\n`);
                return {lines, note: ""};
            }
        } catch {
            // No carta-frontend clone, or it does not have this tag yet.
        }
    }
    const newest = readdirSync(FOLDER)
        .filter(file => file.endsWith(".txt"))
        .map(file => file.slice(0, -4))
        .sort((a, b) => a.localeCompare(b, "en", {numeric: true}))
        .at(-1);
    if (!newest) throw new Error("There is no list of functions in api/.");
    return {lines: read(newest), note: `Note: this list is for CARTA ${newest}, but CARTA is ${version ?? "an unknown version"}. Names may differ.\n`};
}
