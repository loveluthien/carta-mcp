// Starts the MCP server and a headless browser, for the tests that drive a real CARTA.
// CARTA's settings go to a temporary home folder, so ~/.carta is not touched.
import {type ChildProcess, spawn} from "node:child_process";
import {existsSync, mkdtempSync, readFileSync, rmSync} from "node:fs";
import {homedir, tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {Client} from "@modelcontextprotocol/sdk/client/index.js";
import {StdioClientTransport} from "@modelcontextprotocol/sdk/client/stdio.js";

export const canWrite = process.env.CARTA_ALLOW_WRITE === "1";
const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
export const home = mkdtempSync(join(tmpdir(), "carta-mcp-"));
const browsers = process.env.PLAYWRIGHT_BROWSERS_PATH ?? join(homedir(), "Library/Caches/ms-playwright");
let browser: ChildProcess | undefined;
const getBrowser = () => browser;
/** Opens CARTA in a headless browser, once its log shows the address. */
export async function openWhenReady() {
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

export const client = new Client({name: "live-test", version: "1"});
await client.connect(
    new StdioClientTransport({
        command: process.execPath,
        args: [here("../server.mjs")],
        // The short PATH that Claude Desktop gives
        env: {HOME: home, PATH: "/usr/bin:/bin:/usr/sbin:/sbin", ...(canWrite && {CARTA_ALLOW_WRITE: "1"}), CARTA_ARGS: JSON.stringify(["--no_browser"])}
    })
);
export const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({name, arguments: args}, undefined, {timeout: 150000});
    const [item] = result.content as {type: string; text: string; mimeType: string; data: string}[];
    console.log(name, result.isError ? "ERROR" : "", item.type === "text" ? item.text : `${item.mimeType}, ${item.data.length} base64 characters`);
    return {...item, isError: result.isError};
};

export async function close() {
    getBrowser()?.kill();
    await client.close();
    rmSync(home, {recursive: true, force: true, maxRetries: 5, retryDelay: 200});
}
