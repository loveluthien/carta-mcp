// Makes and picks the list of store functions for a CARTA version. The lists are in api/<version>.txt.
import {execFileSync} from "node:child_process";
import {existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync} from "node:fs";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import ts from "typescript";

const FOLDER = process.env.CARTA_API_FOLDER ?? fileURLToPath(new URL("api", import.meta.url));
const REPOSITORY = process.env.CARTA_FRONTEND_REPOSITORY ?? fileURLToPath(new URL("../carta-frontend", import.meta.url));

/**
 * Lists the public members of the frontend's stores, one line each. It reads the source from git,
 * so the checkout does not change and needs no installed packages.
 */
export function makeApiList(ref, repository = REPOSITORY) {
    const git = (...args) => execFileSync("git", ["-C", repository, ...args], {encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "ignore"]});
    const files = git("ls-tree", "-r", "--name-only", ref, "src/stores")
        .split("\n")
        .filter(file => /\.tsx?$/.test(file) && !/\.test\.|\/index\.ts$/.test(file));
    const lines = new Set();

    for (const file of files) {
        const source = ts.createSourceFile(file, git("show", `${ref}:${file}`), ts.ScriptTarget.Latest, true);
        const clean = node => node.getText(source).replace(/\s+/g, " ");
        const signature = node => {
            const type = node.type ? `: ${clean(node.type)}` : "";
            return `(${node.parameters.map(clean).join(", ")})${type}`;
        };
        const visit = node => {
            if (ts.isClassDeclaration(node) && node.name) {
                for (const member of node.members) {
                    const flags = ts.getCombinedModifierFlags(member);
                    if (!member.name || flags & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected)) continue;
                    const start = `${node.name.text}: ${flags & ts.ModifierFlags.Static ? "static " : ""}`;
                    const name = clean(member.name);
                    if (ts.isMethodDeclaration(member)) {
                        lines.add(`${start}${member.asteriskToken ? "async " : ""}${name}${signature(member)}`);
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

const buildLists = new Map();

/** Gives {lines, note} for a frontend build, from the commit of its worktree. */
export function getBuildApiList({path, commit}) {
    if (!buildLists.has(commit)) buildLists.set(commit, makeApiList(commit, path));
    return {lines: buildLists.get(commit), note: ""};
}

/** Gives {lines, note} for a version. The note says when the list is for another version. */
export function getApiList(version) {
    const known = /^\d+\.\d+\.\d+[\w.-]*$/.test(version ?? "");
    const read = name => readFileSync(join(FOLDER, `${name}.txt`), "utf8").split("\n").filter(Boolean);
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
    return {lines: read(newest), note: `Note: this list is for CARTA ${newest}, but CARTA is ${version ?? "an unknown version"}. Names may differ.\n`};
}
