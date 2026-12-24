// Opens CARTA in a Chrome of its own, and keeps its main window minimized while a widget is popped out.
import {spawn} from "node:child_process";
import {existsSync, mkdtempSync, rmSync} from "node:fs";
import {homedir, tmpdir} from "node:os";
import {join} from "node:path";

const MAC_APPS = ["Google Chrome", "Chromium", "Microsoft Edge", "Brave Browser"];
const LINUX_COMMANDS = ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge"];

export function findChrome() {
    if (process.env.CARTA_CHROME) return process.env.CARTA_CHROME;
    const candidates = [
        ...["/Applications", join(homedir(), "Applications")].flatMap(folder => MAC_APPS.map(name => `${folder}/${name}.app/Contents/MacOS/${name}`)),
        ...["/usr/bin", "/usr/local/bin", "/snap/bin"].flatMap(folder => LINUX_COMMANDS.map(name => join(folder, name)))
    ];
    const found = candidates.find(existsSync);
    if (!found) throw new Error("Showing only a pop-out window needs Google Chrome. Set CARTA_CHROME to its full path.");
    return found;
}

export function getChromeArguments(address, profile) {
    return [
        // App mode has no address bar, in the main window and in the pop-out windows.
        `--app=${address}`,
        `--user-data-dir=${profile}`,
        // Only this process can use the pipe, unlike a debugging port.
        "--remote-debugging-pipe",
        "--no-first-run",
        "--no-default-browser-check",
        "--use-mock-keychain",
        "--password-store=basic",
        // A pop-out window opens without a click.
        "--disable-popup-blocking",
        // The minimized main window draws the pop-out windows, so it must keep its full speed.
        "--disable-background-timer-throttling",
        "--disable-backgrounding-occluded-windows",
        "--disable-renderer-backgrounding"
    ];
}

/** Sends commands of the Chrome DevTools Protocol, as JSON messages that each end with a null character. */
export function createCdp(input, output, onEvent) {
    const pending = new Map();
    let lastId = 0;
    let buffer = "";
    output.setEncoding("utf8");
    output.on("data", chunk => {
        const messages = (buffer + chunk).split("\0");
        buffer = messages.pop();
        for (const message of messages.map(text => JSON.parse(text))) {
            const request = pending.get(message.id);
            pending.delete(message.id);
            if (!request) onEvent(message.method, message.params);
            else if (message.error) request.reject(new Error(message.error.message));
            else request.done(message.result);
        }
    });
    const fail = () => {
        pending.forEach(({reject}) => reject(new Error("Chrome was closed.")));
        pending.clear();
    };
    output.on("close", fail);
    output.on("error", fail);
    input.on("error", fail);
    return (method, params = {}, sessionId = undefined) =>
        new Promise((done, reject) => {
            if (!input.writable) return reject(new Error("Chrome was closed."));
            pending.set(++lastId, {done, reject});
            input.write(`${JSON.stringify({id: lastId, method, params, sessionId})}\0`);
        });
}

/**
 * Follows the windows of CARTA. The first page is the main window, and a page that it opens is a
 * pop-out window. When the last pop-out window closes, its widget is back in the main window, so
 * that window is shown again.
 */
export function createWindows(send) {
    let main;
    let isKeptActive = false;
    const popouts = new Set();
    const getMainWindow = () => send("Browser.getWindowForTarget", {targetId: main});
    const getMainState = async () => (await getMainWindow()).bounds.windowState;
    const setState = async windowState => {
        const {windowId} = await getMainWindow();
        await send("Browser.setWindowBounds", {windowId, bounds: {windowState}});
    };
    return {
        countPopouts: () => popouts.size,
        getMainState,
        async minimizeMain() {
            if (!isKeptActive) {
                // Chrome stops drawing in a minimized window, and the pop-out windows with it, unless the page acts as if it has the focus.
                const {sessionId} = await send("Target.attachToTarget", {targetId: main, flatten: true});
                await send("Emulation.setFocusEmulationEnabled", {enabled: true}, sessionId);
                isKeptActive = true;
            }
            await setState("minimized");
            // macOS reports the new state after its animation.
            for (let i = 0; i < 20 && (await getMainState()) !== "minimized"; i++) await new Promise(done => setTimeout(done, 100));
        },
        onEvent(method, params) {
            if (method === "Target.targetCreated" && params.targetInfo.type === "page") {
                const {targetId, openerId} = params.targetInfo;
                if (!main) main = targetId;
                else if (openerId === main) popouts.add(targetId);
            } else if (method === "Target.targetDestroyed") {
                if (params.targetId === main) {
                    // Without the main window, CARTA is closed. On macOS, Chrome would go on without windows.
                    send("Browser.close").catch(() => {});
                } else if (popouts.delete(params.targetId) && !popouts.size) {
                    setState("normal").catch(() => {});
                }
            }
        }
    };
}

/** Opens the address, and calls `onExit` when this Chrome closes. */
export async function openChrome(address, onExit) {
    const command = findChrome();
    const profile = mkdtempSync(join(tmpdir(), "carta-mcp-chrome-"));
    const chrome = spawn(command, getChromeArguments(address, profile), {stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"]});
    const exited = new Promise(done => {
        chrome.once("exit", done);
        chrome.once("error", done);
    }).then(() => {
        try {
            rmSync(profile, {recursive: true, force: true, maxRetries: 5, retryDelay: 200});
        } catch {
            // Only a temporary folder is left behind.
        }
        onExit();
    });
    let windows;
    const send = createCdp(chrome.stdio[3], chrome.stdio[4], (method, params) => windows.onEvent(method, params));
    windows = createWindows(send);
    const close = async () => {
        send("Browser.close").catch(() => {});
        const timer = setTimeout(() => chrome.kill("SIGKILL"), 5000);
        await exited;
        clearTimeout(timer);
    };
    try {
        await send("Target.setDiscoverTargets", {discover: true});
    } catch (error) {
        await close();
        throw new Error(`Cannot open ${command}: ${error.message}`);
    }
    return {countPopouts: windows.countPopouts, getMainState: windows.getMainState, minimizeMain: windows.minimizeMain, close};
}
