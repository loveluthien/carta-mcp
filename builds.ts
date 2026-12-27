// Finds the local builds of carta-backend and carta-frontend, so that branches can be tested.
import {execFileSync} from "node:child_process";
import {existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync} from "node:fs";
import {basename, join} from "node:path";
import {fileURLToPath} from "node:url";

export type Kind = "backend" | "frontend";

export interface Worktree {
    path: string;
    commit: string;
    branch?: string;
}

export interface Build {
    kind?: Kind;
    path: string;
    commit: string;
    /** The branch, the folder name and the links to it. */
    names: string[];
    /** Unset when the worktree is not built. */
    folder?: string;
    time?: number;
    /** The build is older than the last commit. */
    isOld: boolean;
}

export type FinishedBuild = Build & {folder: string; time: number};

const isFinished = (build: Build): build is FinishedBuild => build.folder !== undefined;

/** The folder that holds the clones. */
export const WORKSPACE = process.env.CARTA_WORKSPACE ?? fileURLToPath(new URL("..", import.meta.url));
const REPOSITORIES = {backend: "carta-backend", frontend: "carta-frontend"};
const PRODUCTS = {backend: "carta_backend", frontend: "index.html"};
export const INSTALLED = "installed";

const git = (folder: string, ...args: string[]) => execFileSync("git", ["-C", folder, ...args], {encoding: "utf8", stdio: ["ignore", "pipe", "ignore"]}).trim();

/** Reads the output of git worktree list --porcelain. */
export function parseWorktrees(output: string): Worktree[] {
    return output.split("\n\n").flatMap(block => {
        const path = /^worktree (.*)$/m.exec(block)?.[1];
        const commit = /^HEAD (\w+)$/m.exec(block)?.[1];
        const branch = /^branch refs\/heads\/(.*)$/m.exec(block)?.[1];
        return path && commit ? [{path, commit, branch}] : [];
    });
}

/** Gives the newest build of a worktree, or undefined. */
function findBuild(path: string, kind: Kind) {
    if (!existsSync(path)) return undefined;
    return readdirSync(path)
        .filter(name => name.startsWith("build"))
        .map(name => join(path, name))
        .filter(folder => existsSync(join(folder, PRODUCTS[kind])))
        .map(folder => ({folder, time: statSync(join(folder, PRODUCTS[kind])).mtimeMs}))
        .sort((a, b) => b.time - a.time)[0];
}

/** Lists the clone and its worktrees. One without a build has no folder. */
export function listBuilds(kind: Kind): Build[] {
    const repository = join(WORKSPACE, REPOSITORIES[kind]);
    if (!existsSync(repository)) return [];
    const links = new Map<string, string[]>(); // real path -> names such as dev-current
    const parent = join(WORKSPACE, "worktrees", REPOSITORIES[kind]);
    for (const name of existsSync(parent) ? readdirSync(parent) : []) {
        const path = join(parent, name);
        if (!lstatSync(path).isSymbolicLink() || !existsSync(path)) continue;
        const target = realpathSync(path);
        links.set(target, [...(links.get(target) ?? []), name]);
    }
    return parseWorktrees(git(repository, "worktree", "list", "--porcelain")).map(({path, commit, branch}) => {
        const build = findBuild(path, kind);
        const names = [branch, basename(path), ...(links.get(existsSync(path) ? realpathSync(path) : path) ?? [])].filter(name => name !== undefined);
        const isOld = build !== undefined && Number(git(path, "log", "-1", "--format=%ct")) * 1000 > build.time;
        return {kind, path, commit, names, folder: build?.folder, time: build?.time, isOld};
    });
}

/** Finds one build by its branch, its folder name, or a part of either that fits only one. */
export function pickBuild(builds: Build[], query: string, kind: Kind): FinishedBuild {
    const lower = query.toLowerCase();
    const matches = (test: (name: string) => boolean) => builds.filter(build => build.names.some(name => test(name.toLowerCase())));
    let found = matches(name => name === lower);
    if (!found.length) found = matches(name => name.includes(lower));
    // A worktree without a build matters only when nothing else fits.
    if (found.length > 1 && found.some(build => build.folder)) found = found.filter(build => build.folder);
    if (!found.length) throw new Error(`No ${kind} worktree matches "${query}". Call carta_builds for the names.`);
    if (found.length > 1) throw new Error(`Several ${kind} builds match "${query}": ${found.map(build => build.names[0]).join(", ")}`);
    const [build] = found;
    if (!isFinished(build)) throw new Error(`The ${kind} ${build.names[0]} is not built. Build it in ${build.path} first.`);
    return build;
}

export const findBuildByName = (kind: Kind, query: string) => pickBuild(listBuilds(kind), query, kind);

export const describeBuild = (build: Build) => `${build.names[0]} (${build.commit.slice(0, 9)}${build.isOld ? ", build is older than this commit" : ""})`;

/** Lists the names, for Claude to choose from. */
export function describeBuilds(kind: Kind, builds = listBuilds(kind)): string {
    const built = builds.filter(isFinished).sort((a, b) => b.time - a.time);
    const lines = built.map(build => {
        const date = new Date(build.time).toISOString().slice(0, 10);
        return `${[...new Set(build.names)].join(" = ")}, built ${date}${build.isOld ? ", older than its commit" : ""}`;
    });
    const missing = builds.filter(build => !build.folder).map(build => build.names[0]);
    return [`${kind}:`, INSTALLED, ...lines, ...(missing.length ? [`not built: ${missing.join(", ")}`] : [])].join("\n");
}

/** Marks a build as used while a process runs, so that others do not rebuild it. Returns the undo. */
export function markInUse(folder: string, pid: number): () => void {
    const mark = join(folder, ".in-use", `carta-mcp-${pid}`);
    try {
        mkdirSync(join(folder, ".in-use"), {recursive: true});
        writeFileSync(mark, `pid ${pid}\nstarted ${new Date().toISOString()}\n`);
    } catch {
        return () => {}; // The mark is a courtesy: a read-only folder must not stop the start.
    }
    return () => rmSync(mark, {force: true});
}
