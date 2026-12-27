// Tests starting, stopping and connecting with a fake CARTA.
import assert from "node:assert/strict";
import {execFileSync, spawn} from "node:child_process";
import {constants, copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {after, afterEach, beforeEach, test} from "node:test";
import {fileURLToPath} from "node:url";

const folder = realpathSync(mkdtempSync(join(tmpdir(), "carta-mcp-session-")));
const log = join(folder, "log");
const fake = fileURLToPath(new URL("fake-carta.ts", import.meta.url));
process.env.CARTA_EXECUTABLE = fake;
// A workspace with a built backend and a built frontend
process.env.CARTA_WORKSPACE = folder;
for (const [repository, product] of [["carta-backend", "carta_backend"], ["carta-frontend", "index.html"]]) {
    const git = (...args: string[]) => execFileSync("git", ["-C", join(folder, repository), "-c", "user.name=t", "-c", "user.email=t", "-c", "commit.gpgsign=false", ...args], {stdio: "ignore"});
    mkdirSync(join(folder, repository, "build"), {recursive: true});
    git("init", "-b", "test");
    git("commit", "--allow-empty", "-m", "test");
    if (product === "carta_backend") symlinkSync(fake, join(folder, repository, "build", product));
    else writeFileSync(join(folder, repository, "build", product), "");
}
process.env.FAKE_CARTA_LOG = log;
delete process.env.CARTA_ARGS;
delete process.env.CARTA_FRONTEND;
const {connectCarta, getFrontendBuild, runSnippet, startCarta, stopCarta} = await import("../carta.ts");
const {findFreePort} = await import("../client.ts");

const sleep = (ms: number) => new Promise(done => setTimeout(done, ms));
const getStarted = () => readFileSync(log, "utf8").split("\n").filter(Boolean).map(Number);
const isRunning = (pid: number) => {
    try {
        return process.kill(pid, 0);
    } catch {
        return false;
    }
};
const limit = {timeout: 15000};

beforeEach(() => writeFileSync(log, ""));
afterEach(async () => {
    delete process.env.CARTA_ARGS;
    delete process.env.CARTA_FRONTEND;
    await stopCarta();
    getStarted().filter(isRunning).forEach(pid => process.kill(pid, "SIGKILL"));
});
after(() => rmSync(folder, {recursive: true, force: true}));

test("reports the alert that CARTA shows after the start", limit, async () => {
    assert.match(await startCarta({folder}), /CARTA shows an alert: ICD versions differ/);
});

test("starts one CARTA for two calls at once", limit, async () => {
    const [first, second] = await Promise.all([startCarta({folder}), startCarta({folder})]);
    assert.match(first, /^CARTA started/);
    assert.match(second, /^CARTA is already running \(session \d+\)\.$/);
    assert.equal(getStarted().length, 1);
    assert.equal(await stopCarta(), "CARTA stopped.");
    assert.ok(!getStarted().some(isRunning));
});

test("does not start a CARTA after a stop", limit, async () => {
    const starts = Promise.allSettled([startCarta({folder}), startCarta({folder})]);
    await sleep(50);
    await stopCarta();
    assert.deepEqual((await starts).map(({status}) => status), ["rejected", "rejected"]);
    assert.ok(!getStarted().some(isRunning));
});

test("starts again while the previous CARTA stops", limit, async () => {
    await startCarta({folder});
    const [, started] = await Promise.all([stopCarta(), startCarta({folder})]);
    assert.match(started, /^CARTA started/);
    assert.equal(await runSnippet("return 1"), "1");
});

test("keeps CARTA when the options for another one are wrong", limit, async () => {
    await startCarta({folder});
    const others = {backend: "test", frontend: "test"};
    await assert.rejects(startCarta({...others, folder: "/no/such/folder"}), /Not a folder/);
    assert.equal(await runSnippet("return 1"), "1");
    process.env.CARTA_ARGS = "--port 3010";
    await assert.rejects(startCarta({...others, folder}), /CARTA_ARGS must be a JSON list/);
    assert.equal(await runSnippet("return 1"), "1");
});

test("uses the frontend of CARTA_FRONTEND when none is named", limit, async () => {
    const build = join(folder, "carta-frontend/build");
    process.env.CARTA_FRONTEND = "test";
    assert.equal(getFrontendBuild()?.folder, build, "for carta_api before the start");
    assert.match(await startCarta({folder, backend: "test"}), /frontend: test \(/);
    assert.equal(await runSnippet("return app.frontendFolder"), JSON.stringify(build));

    process.env.CARTA_FRONTEND = "missing";
    assert.match(await startCarta(), /already running/, "a running CARTA stays");
    await stopCarta();
    await assert.rejects(startCarta({folder, backend: "test"}), /CARTA_FRONTEND setting: No frontend worktree matches "missing"/);
    assert.match(await startCarta({folder, backend: "test", frontend: "test"}), /frontend: test \(/, "a named one wins");
});

test("says that a running CARTA keeps its folder", limit, async () => {
    await startCarta({folder});
    assert.match(await startCarta({folder: tmpdir()}), /starting folder is still/);
    assert.doesNotMatch(await startCarta({folder}), /starting folder/);
    assert.doesNotMatch(await startCarta(), /starting folder/);
});

test("says that a snippet may have run when its result is lost", limit, async () => {
    await startCarta({folder});
    await assert.rejects(runSnippet("app.isResultLost = true"), /may have run/);
});

test("stays connected to the CARTA of carta_connect while its own one runs", limit, async () => {
    await startCarta({folder});
    // The server finds a backend by the name of its program.
    const program = join(folder, "carta_backend");
    copyFileSync(process.execPath, program, constants.COPYFILE_FICLONE);
    const port = await findFreePort(3500);
    const other = spawn(program, [fake, "--port", String(port)], {stdio: "ignore"});
    try {
        while (getStarted().length < 2) await sleep(50);
        await connectCarta(port, port);
        await sleep(300); // the own CARTA writes to its log meanwhile
        assert.equal(await runSnippet("return app.port"), String(port));
        await startCarta(); // goes back to the own one
        assert.notEqual(await runSnippet("return app.port"), String(port));
    } finally {
        other.kill("SIGKILL");
    }
});
