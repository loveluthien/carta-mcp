import assert from "node:assert/strict";
import {createServer} from "node:http";
import {cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import test, {after} from "node:test";

// Lists made by the tests go to a temporary folder.
process.env.CARTA_API_FOLDER = mkdtempSync(join(tmpdir(), "carta-mcp-api-"));
cpSync(new URL("../api/6.0.0.txt", import.meta.url), join(process.env.CARTA_API_FOLDER, "6.0.0.txt"));
after(() => rmSync(process.env.CARTA_API_FOLDER, {recursive: true}));
const {searchApi} = await import("../api-search.mjs");
import {describeBuilds, markInUse, parseWorktrees, pickBuild} from "../builds.mjs";
import {callScripting, parsePorts} from "../client.mjs";
import {checkSyntax, parseBackendOutput, shorten, wrapSnippet} from "../carta.mjs";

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

async function run(code) {
    let draft;
    const app = {snippetStore: {setSnippetString: value => (draft = value)}};
    const AsyncFunction = (async () => {}).constructor;
    await assert.rejects(new AsyncFunction("app", wrapSnippet(code, "id", 'my "draft"'))(app), /expected/);
    return {...app.__cartaMcp, draft};
}

test("gives back values and errors, and restores the draft", async () => {
    assert.deepEqual(await run("return {a: [1, 2]} // note"), {id: "id", ok: true, value: '{"a":[1,2]}', draft: 'my "draft"'});
    assert.equal((await run("1 + 1")).value, null);
    assert.equal((await run("class FrameStore {}; return new FrameStore()")).value, '"[FrameStore]"');
    assert.deepEqual(await run("missing()"), {id: "id", ok: false, error: "ReferenceError: missing is not defined", draft: 'my "draft"'});
});

test("shortens long results", () => {
    assert.equal(shorten("abc", 5), "abc");
    assert.match(shorten("abcdefgh", 5), /^abcde… \(8 characters/);
});

test("finds API lines", () => {
    assert.match(searchApi("openFile", "6.0.0"), /AppStore: async openFile\(path: string/);
    assert.match(searchApi("nosuchfunctionname", "6.0.0"), /^No match for/);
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
    await new Promise(done => server.listen(0, "127.0.0.1", done));
    const target = {url: `http://127.0.0.1:${server.address().port}`, token: "abc", sessionId: 7};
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
    assert.ok(existsSync(join(process.env.CARTA_API_FOLDER, "5.1.0.txt")));
});

test("uses the newest list, with a note, for a version without a tag", () => {
    for (const version of ["99.0.0", "6.1.0-dev", undefined, "../../x"]) {
        assert.match(searchApi("openFile", version), /^Note: this list is for CARTA 6\.0\.0, but CARTA is .*\nAppStore/);
    }
});

const build = (names, extra = {}) => ({names, path: `/w/${names[0]}`, commit: "0123456789abcdef", folder: `/w/${names[0]}/build`, time: 0, isOld: false, ...extra});

test("reads worktrees, with and without a branch", () => {
    const output = "worktree /a b\nHEAD 12ab\nbranch refs/heads/kc/x\n\nworktree /c\nHEAD 34cd\ndetached\n\nworktree /bare\nbare\n";
    assert.deepEqual(parseWorktrees(output), [
        {path: "/a b", commit: "12ab", branch: "kc/x"},
        {path: "/c", commit: "34cd", branch: undefined}
    ]);
});

test("picks a build by branch, folder, link or part of a name", () => {
    const builds = [build(["dev", "carta-frontend"]), build(["dev-5cb", "dev-current"]), build(["kc/3109_limit", "3109_limit"]), build(["kc/3109_other"], {folder: undefined}), build(["kc/new"], {folder: undefined})];
    const pick = query => pickBuild(builds, query, "frontend").names[0];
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

test("looks up several topics in one call, and gives the closest lines", () => {
    const [first, second] = searchApi("contour levels, addPointRegion", "6.0.0").split("\n\n");
    assert.match(first, /ContourConfigStore/);
    assert.match(second, /RegionSetStore: addPointRegion\(/);
    assert.match(searchApi("addPointRegion zzzz", "6.0.0"), /^No line has all of .*Closest:\nRegionSetStore: addPointRegion/);
    assert.match(searchApi("zzzz, openFile", "6.0.0"), /^No match for "zzzz".*\n\nAppStore/);
});

test("saves the list of a commit, and uses it the next time", async () => {
    const saved = join(process.env.CARTA_API_FOLDER, "commits");
    mkdirSync(saved, {recursive: true});
    writeFileSync(join(saved, "abc123.txt"), "AppStore: fromCache()\n");
    assert.equal(searchApi("fromCache", undefined, {path: "/nowhere", commit: "abc123"}), "AppStore: fromCache()");
});
