// Drives a real CARTA through the MCP server. Usage: node test/live.ts <image folder> <image file> [backend] [frontend]
// CARTA's settings go to a temporary home folder, so ~/.carta is not touched.
import assert from "node:assert/strict";
import {type ChildProcess, spawn} from "node:child_process";
import {existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {homedir, tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {Client} from "@modelcontextprotocol/sdk/client/index.js";
import {StdioClientTransport} from "@modelcontextprotocol/sdk/client/stdio.js";

const canWrite = process.env.CARTA_ALLOW_WRITE === "1";
const [folder, file, backend, frontend] = process.argv.slice(2);
if (!file) throw new Error("Usage: node test/live.ts <image folder> <image file>");
const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const home = mkdtempSync(join(tmpdir(), "carta-mcp-"));
const browsers = process.env.PLAYWRIGHT_BROWSERS_PATH ?? join(homedir(), "Library/Caches/ms-playwright");
let browser: ChildProcess | undefined;
const getBrowser = () => browser;
/** Opens CARTA in a headless browser, once its log shows the address. */
async function openWhenReady() {
    for (let i = 0; i < 100; i++) {
        const log = join(home, ".carta/log/carta.log");
        const address = existsSync(log) && /CARTA is accessible at (http:\S+)/.exec(readFileSync(log, "utf8"))?.[1];
        if (address) {
            browser = spawn(process.execPath, [here("headless-browser.ts"), address], {stdio: "inherit", env: {...process.env, PLAYWRIGHT_BROWSERS_PATH: browsers}});
            return;
        }
        await new Promise(done => setTimeout(done, 200));
    }
}

const client = new Client({name: "live-test", version: "1"});
await client.connect(
    new StdioClientTransport({
        command: process.execPath,
        args: [here("../server.mjs")],
        // The short PATH that Claude Desktop gives
        env: {HOME: home, PATH: "/usr/bin:/bin:/usr/sbin:/sbin", ...(canWrite && {CARTA_ALLOW_WRITE: "1"}), CARTA_ARGS: JSON.stringify(["--no_browser"])}
    })
);
const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({name, arguments: args}, undefined, {timeout: 150000});
    const [item] = result.content as {type: string; text: string; mimeType: string; data: string}[];
    console.log(name, result.isError ? "ERROR" : "", item.type === "text" ? item.text : `${item.mimeType}, ${item.data.length} base64 characters`);
    return {...item, isError: result.isError};
};
try {
    const {tools} = await client.listTools();
    console.log(tools.map(t => t.name).join(" "), `${JSON.stringify(tools).length} characters of definitions`);
    assert.ok((await call("carta_run", {code: "return 1"})).isError, "must fail before the start");
    openWhenReady();
    const started = await call("carta_start", {folder, backend, frontend});
    assert.equal(started.text.includes("read-only"), !canWrite);
    assert.doesNotMatch(started.text, /alert/);
    assert.equal((await call("carta_run", {code: "return !!app.alertStore.alertVisible"})).text, "false");
    const opened = await call("carta_run", {
        code: `const f = await app.openFile(${JSON.stringify(folder)}, ${JSON.stringify(file)});
f.setChannel(5); f.renderConfig.setColorMap("viridis"); f.renderConfig.setPercentileRank(99.5); f.setZoom(2); f.fitZoom();
const i = f.frameInfo.fileInfoExtended;
return {channel: f.requiredChannel, colormap: f.renderConfig.colorMap, width: i.width, depth: i.depth};`
    });
    assert.ok(!opened.isError);
    const state = JSON.parse(opened.text);
    assert.equal(state.channel, 5);
    assert.equal(state.colormap, "viridis");
    assert.ok(state.width > 0);
    assert.match((await call("carta_run", {code: "return app.activeFrame"})).text, /^"\[/);
    assert.match((await call("carta_run", {code: "nope()"})).text, /ReferenceError/);
    assert.match((await call("carta_run", {code: "const = 1"})).text, /SyntaxError/);
    assert.equal((await call("carta_run", {code: "app.activeFrame.setChannel(0)"})).text, "ok");
    assert.equal((await call("carta_run", {code: "return app.snippetStore.activeSnippet.code"})).text, '""', "the draft must be restored");
    // A small save proves the mode: CARTA writes the file only when writing is allowed.
    assert.equal((await call("carta_run", {code: "return !!app.alertStore.alertVisible"})).text, "false", "no alert after runs");
    const saved = await call("carta_run", {code: `await app.saveFile(${JSON.stringify(home)}, "saved.fits", 3, undefined, [0, 0, 1]); return app.alertStore.alertText ?? null`});
    if (!canWrite) assert.match(saved.text, /read-only/);
    assert.equal(existsSync(join(home, "saved.fits")), canWrite, "saved file");
    assert.equal(existsSync(join(home, ".carta/config/snippets/_previous.json")), false, "_previous must be kept");
    const api = await call("carta_api", {query: "openFile"});
    assert.doesNotMatch(api.text, /Note:/, "the list must match the open CARTA");
    const view = await call("carta_view");
    assert.equal(view.type, "image");
    if (process.env.VIEW_FILE) writeFileSync(process.env.VIEW_FILE, Buffer.from(view.data, "base64"));
    assert.equal((await call("carta_stop")).text, "CARTA stopped.");
    assert.ok((await call("carta_run", {code: "return 1"})).isError, "must fail after the stop");
    console.log("live test passed");
} finally {
    getBrowser()?.kill();
    await client.close();
    rmSync(home, {recursive: true, force: true, maxRetries: 5, retryDelay: 200});
}
