import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {createServer} from "node:http";
import type {AddressInfo, Server} from "node:net";
import {cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {PassThrough} from "node:stream";
import test, {after} from "node:test";

import type {Build} from "../builds.ts";

// Lists made by the tests go to a temporary folder, and come from a small carta-frontend there.
const workspace = mkdtempSync(join(tmpdir(), "carta-mcp-api-"));
const apiFolder = join(workspace, "api");
process.env.CARTA_WORKSPACE = workspace;
process.env.CARTA_API_FOLDER = apiFolder;
cpSync(new URL("../api/6.0.0.txt", import.meta.url), join(apiFolder, "6.0.0.txt"));
after(() => rmSync(workspace, {recursive: true}));

const stores = join(workspace, "carta-frontend/src/stores");
mkdirSync(stores, {recursive: true});
writeFileSync(
    join(stores, "AppStore.ts"),
    `export class AppStore {
    @flow.bound *openFile(path: string) {}
    async deleteWorkspace(name: string) {}
    closeAll() {}
    private hidden() {}
}
`
);
for (const args of [["init"], ["add", "."], ["-c", "user.name=t", "-c", "user.email=t", "-c", "commit.gpgsign=false", "commit", "-m", "test"], ["-c", "tag.gpgsign=false", "tag", "v5.1.0"]]) {
    execFileSync("git", ["-C", join(workspace, "carta-frontend"), ...args], {stdio: "ignore"});
}

const {searchApi} = await import("../api-search.ts");
const {describeBuilds, markInUse, parseWorktrees, pickBuild} = await import("../builds.ts");
const {RECIPES} = await import("../recipes.ts");
const {callScripting, findFreePort, parsePorts} = await import("../client.ts");
const {createCdp, createWindows, getChromeArguments} = await import("../browser.ts");
const {checkSyntax, getLayoutSnippet, getPopoutSnippet, parseBackendOutput, parseExtraOptions, shorten, wrapSnippet} = await import("../carta.ts");

const listen = (server: Server, host: string) => new Promise<void>(done => server.listen(0, host, done));

test("reads the URL, token and newest session from the log", () => {
    const log = "[info] CARTA is accessible at http://127.0.0.1:3002/?token=abc\nSession 11 [127.0.0.1] Connected. Num sessions: 1\nSession 22 [127.0.0.1] Connected.\n";
    assert.deepEqual(parseBackendOutput(log), {url: "http://127.0.0.1:3002", token: "abc", sessionId: 22});
    assert.equal(parseBackendOutput("starting").sessionId, undefined);
});

test("rejects code that does not compile, including code that closes the wrapper", () => {
    assert.throws(() => checkSyntax("const = 1"), /SyntaxError/);
    assert.throws(() => checkSyntax("})(); alert(1); (async () => {"), /SyntaxError/);
    checkSyntax("return await 1");
});

async function run(code: string) {
    let draft: string | undefined;
    const app: {__cartaMcp?: {id: string; ok: boolean; value?: string | null; error?: string}; snippetStore: object} = {snippetStore: {setSnippetString: (value: string) => (draft = value)}};
    const AsyncFunction = (async () => {}).constructor as FunctionConstructor;
    await assert.rejects(new AsyncFunction("app", wrapSnippet(code, "id", 'my "draft"'))(app), /expected/);
    return {...app.__cartaMcp, draft};
}

test("gives back values and errors, and restores the draft", async () => {
    assert.deepEqual(await run("return {a: [1, 2]} // note"), {id: "id", ok: true, value: '{"a":[1,2]}', draft: 'my "draft"'});
    assert.equal((await run("1 + 1")).value, null);
    assert.equal((await run("class FrameStore {}; return new FrameStore()")).value, '"[FrameStore]"');
    assert.deepEqual(await run("missing()"), {id: "id", ok: false, error: "ReferenceError: missing is not defined", draft: 'my "draft"'});
});

test("gives back numbers that JSON does not have", async () => {
    assert.equal((await run("return [1, NaN, -Infinity, new Float32Array([NaN, 2])]")).value, '[1,"NaN","-Infinity",["NaN",2]]');
});

test("uses only names of the alert store that CARTA has", () => {
    const names = new Set([...readFileSync(new URL("../api/6.0.0.txt", import.meta.url), "utf8").matchAll(/^AlertStore: (\w+)/gm)].map(match => match[1]));
    for (const file of ["../carta.ts", "live.ts"]) {
        const used = [...readFileSync(new URL(file, import.meta.url), "utf8").matchAll(/alertStore\.(\w+)/g)].map(match => match[1]);
        assert.ok(used.length, file);
        assert.deepEqual(used.filter(name => !names.has(name)), [], file);
    }
});

test("reads CARTA_ARGS", () => {
    assert.deepEqual(parseExtraOptions('["--port", "3010"]'), ["--port", "3010"]);
    assert.deepEqual(parseExtraOptions(""), []);
    for (const text of ["--port 3010", '"--port"', "[3010]"]) assert.throws(() => parseExtraOptions(text), /CARTA_ARGS must be/);
});

test("shortens long results", () => {
    assert.equal(shorten("abc", 5), "abc");
    assert.match(shorten("abcdefgh", 5), /^abcde… \(8 characters/);
});

test("finds API lines", () => {
    assert.match(searchApi("openFile", "6.0.0"), /AppStore: async openFile\(path: string/);
    assert.match(searchApi("nosuchfunctionname", "6.0.0"), /^No match for/);
});

test("gives the recipe for a task before the functions", () => {
    const titles = (query: string) => [...searchApi(query, "6.0.0").matchAll(/^Tested example, (.*?)\. Change/gm)].map(match => match[1]);
    const expected: Record<string, string> = {
        "point region": "add regions",
        "draw a circle": "add regions",
        "spectral profile": "spectral profile of a region and its peak",
        "z profile peak": "spectral profile of a region and its peak",
        "region statistics": "statistics of a region",
        rms: "statistics of a region",
        histogram: "histogram of a region",
        "contour levels": "contours",
        "moment 0": "moment maps",
        "pv image": "PV image",
        "match two images": "open images together and match them",
        "load catalog": "catalog on the image",
        "import ds9 regions": "import regions from a file",
        "velocity to channel": "channel of a velocity or frequency",
        "ra dec": "go to a sky position",
        "log scale": "color scale and range"
    };
    for (const [query, title] of Object.entries(expected)) assert.deepEqual(titles(query), [title], query);
    assert.deepEqual(titles("addPointRegion, setChannel, openFile, animation"), [], "function names give only functions");
    assert.deepEqual(titles("contours, contour levels"), ["contours"], "each recipe once");
    assert.ok(RECIPES.every(({code}) => (checkSyntax(code), code.length < 1200)), "short code that compiles");
});

test("reads ports once each, for IPv4 and IPv6", () => {
    assert.deepEqual(parsePorts("p12\nf9\nn*:3010\np11\nf7\nn127.0.0.1:3002\nn[::1]:3002\n"), [3002, 3010]);
    assert.deepEqual(parsePorts(""), []);
});

test("sends the token and explains errors", async () => {
    let status = 200;
    let seen;
    const server = createServer((request, response) => {
        let body = "";
        request.on("data", chunk => (body += chunk));
        request.on("end", () => {
            seen = {path: request.url, authorization: request.headers.authorization, body: JSON.parse(body)};
            response.writeHead(status).end(JSON.stringify(seen.body.action === "bad" ? {success: false, message: "no such action"} : {success: true, response: 5}));
        });
    });
    await listen(server, "127.0.0.1");
    const target = {url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, token: "abc", sessionId: 7};
    try {
        assert.equal(await callScripting(target, "a", "b", [1], 2000), 5);
        assert.deepEqual(seen, {path: "/api/scripting/action", authorization: "Bearer abc", body: {session_id: 7, path: "a", action: "b", parameters: [1], async: false}});
        await assert.rejects(callScripting(target, "", "bad", [], 2000), /no such action/);
        status = 403;
        await assert.rejects(callScripting(target, "", "b", [], 2000), /refused the token/);
    } finally {
        server.close();
        server.closeAllConnections();
    }
    await assert.rejects(callScripting(target, "", "b", [], 2000), /Cannot reach CARTA/);
});

test("makes the list for another version from its tag", () => {
    const result = searchApi("openFile", "5.1.0");
    assert.match(result, /AppStore: async openFile\(/);
    assert.doesNotMatch(result, /Note:/);
    assert.deepEqual(readFileSync(join(apiFolder, "5.1.0.txt"), "utf8").trim().split("\n"), ["AppStore: async deleteWorkspace(name: string)", "AppStore: async openFile(path: string)", "AppStore: closeAll()"]);
});

test("uses the newest list, with a note, for a version without a tag", () => {
    for (const version of ["99.0.0", "6.1.0-dev", undefined, "../../x"]) {
        assert.match(searchApi("openFile", version), /^Note: this list is for CARTA 6\.0\.0, but CARTA is .*\nAppStore/);
    }
});

const build = (names: string[], extra: Partial<Build> = {}): Build => ({names, path: `/w/${names[0]}`, commit: "0123456789abcdef", folder: `/w/${names[0]}/build`, time: 0, isOld: false, ...extra});

test("reads worktrees, with and without a branch", () => {
    const output = "worktree /a b\nHEAD 12ab\nbranch refs/heads/kc/x\n\nworktree /c\nHEAD 34cd\ndetached\n\nworktree /bare\nbare\n";
    assert.deepEqual(parseWorktrees(output), [
        {path: "/a b", commit: "12ab", branch: "kc/x"},
        {path: "/c", commit: "34cd", branch: undefined}
    ]);
});

test("picks a build by branch, folder, link or part of a name", () => {
    const builds = [build(["dev", "carta-frontend"]), build(["dev-5cb", "dev-current"]), build(["kc/3109_limit", "3109_limit"]), build(["kc/3109_other"], {folder: undefined}), build(["kc/new"], {folder: undefined})];
    const pick = (query: string) => pickBuild(builds, query, "frontend").names[0];
    assert.equal(pick("dev"), "dev");
    assert.equal(pick("dev-current"), "dev-5cb");
    assert.equal(pick("KC/3109_limit"), "kc/3109_limit");
    assert.equal(pick("3109"), "kc/3109_limit");
    assert.throws(() => pick("dev-"+"zzz"), /No frontend worktree/);
    assert.throws(() => pick("d"), /Several frontend builds/);
    assert.throws(() => pick("kc/new"), /not built/);
});

test("lists builds, newest first, and what is not built", () => {
    const text = describeBuilds("backend", [build(["old"], {isOld: true}), build(["fresh", "f"], {time: 864e5}), build(["none"], {folder: undefined})]);
    assert.equal(text, "backend:\ninstalled\nfresh = f, built 1970-01-02\nold, built 1970-01-01, older than its commit\nnot built: none");
});

test("marks a build while it is used", () => {
    const folder = mkdtempSync(join(tmpdir(), "carta-mcp-mark-"));
    const undo = markInUse(folder, 42);
    assert.ok(existsSync(join(folder, ".in-use/carta-mcp-42")));
    undo();
    assert.ok(!existsSync(join(folder, ".in-use/carta-mcp-42")));
    rmSync(folder, {recursive: true});
});

test("reads Chrome messages that arrive in pieces", async () => {
    const [input, output] = [new PassThrough(), new PassThrough()];
    const events: unknown[] = [];
    const send = createCdp(input, output, (method, params) => events.push([method, params]));
    const first = send("A", {x: 1});
    const second = send("B");
    assert.equal(input.read() + (input.read() ?? ""), '{"id":1,"method":"A","params":{"x":1}}\0{"id":2,"method":"B","params":{}}\0');
    output.write('{"method":"E","params":{"n":1}}\0{"id":1,"res');
    output.write('ult":{"ok":true}}\0{"id":2,"error":{"message":"refused"}}\0');
    assert.deepEqual(await first, {ok: true});
    await assert.rejects(second, /refused/);
    assert.deepEqual(events, [["E", {n: 1}]]);
    const third = send("C");
    output.destroy();
    await assert.rejects(third, /Chrome was closed/);
});

test("shows a minimized main window again when the last pop-out window closes", async () => {
    let calls: string[] = [];
    let windowState = "minimized";
    const windows = createWindows(async <Result>(method: string, params?: {bounds?: {windowState: string}}) => {
        calls.push(params?.bounds?.windowState ?? method);
        return {windowId: 1, bounds: {windowState}} as Result;
    });
    const create = (targetId: string, openerId?: string, type = "page") => windows.onEvent("Target.targetCreated", {targetInfo: {targetId, openerId, type}});
    const destroy = async (targetId: string) => {
        windows.onEvent("Target.targetDestroyed", {targetId});
        await new Promise(setImmediate);
    };
    create("worker", undefined, "worker");
    create("main");
    create("a", "main");
    create("b", "main");
    create("help", "a");
    assert.equal(windows.countPopouts(), 2);
    await destroy("a");
    await destroy("help");
    assert.deepEqual(calls, []);
    await destroy("b");
    assert.equal(calls.at(-1), "normal");

    // A main window in view keeps its size.
    calls = [];
    windowState = "maximized";
    create("c", "main");
    await destroy("c");
    assert.deepEqual(calls, ["Browser.getWindowForTarget"]);
    await destroy("main");
    assert.equal(calls.at(-1), "Browser.close");
});

test("opens Chrome without a debugging port", () => {
    const options = getChromeArguments("http://127.0.0.1:3002/?token=abc", "/p");
    assert.ok(options.includes("--app=http://127.0.0.1:3002/?token=abc"));
    assert.ok(options.includes("--remote-debugging-pipe"));
    assert.ok(!options.some(option => option.startsWith("--remote-debugging-port")));
});

test("makes a pop-out snippet that compiles for any name", () => {
    for (const type of ["image-view", '"); alert(1); ("']) checkSyntax(getPopoutSnippet(type));
    checkSyntax(getLayoutSnippet());
});

test("skips a port that a program uses on all addresses or on this computer only", async () => {
    for (const host of ["0.0.0.0", "127.0.0.1"]) {
        const server = createServer();
        await listen(server, host);
        const {port} = server.address() as AddressInfo;
        try {
            assert.ok((await findFreePort(port, 50)) > port, host);
            await assert.rejects(findFreePort(port, 1), /No free port/);
        } finally {
            await new Promise(done => server.close(done));
        }
        assert.equal(await findFreePort(port, 1), port);
    }
});

test("looks up several topics in one call, and gives the closest lines", () => {
    const [first, second] = searchApi("contour levels, addPointRegion", "6.0.0").split("\n\n");
    assert.match(first, /ContourConfigStore/);
    assert.match(second, /RegionSetStore: addPointRegion\(/);
    assert.match(searchApi("addPointRegion zzzz", "6.0.0"), /^No line has all of .*Closest:\nRegionSetStore: addPointRegion/);
    assert.match(searchApi("zzzz, openFile", "6.0.0"), /^No match for "zzzz".*\n\nAppStore/);
});

test("saves the list of a commit, and uses it the next time", async () => {
    const saved = join(apiFolder, "commits/2");
    mkdirSync(saved, {recursive: true});
    writeFileSync(join(saved, "abc123.txt"), "AppStore: fromCache()\n");
    assert.equal(searchApi("fromCache", undefined, {path: "/nowhere", commit: "abc123"}), "AppStore: fromCache()");
});
