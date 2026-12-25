// Opens CARTA in a Chrome of its own, where widgets can pop out to their own windows.
import {spawn} from "node:child_process";
import {existsSync, mkdtempSync, rmSync} from "node:fs";
import {homedir, tmpdir} from "node:os";
import {join} from "node:path";
import type {Readable, Writable} from "node:stream";

import {getMessage} from "./client.ts";

type WindowState = "normal" | "minimized" | "maximized" | "fullscreen";

/** Sends one command to Chrome. The caller knows the type of the result. */
type Send = <Result = unknown>(method: string, params?: object, sessionId?: string) => Promise<Result>;

/** The parts of the events that this file reads. */
interface TargetEvent {
    targetId?: string;
    targetInfo?: {targetId: string; openerId?: string; type: string};
}

interface CdpMessage {
    id?: number;
    method: string;
    params: TargetEvent;
    result?: unknown;
    error?: {message: string};
}

const MAC_APPS = ["Google Chrome", "Chromium", "Microsoft Edge", "Brave Browser"];
const LINUX_COMMANDS = ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge"];

export function findChrome(): string {
    if (process.env.CARTA_CHROME) return process.env.CARTA_CHROME;
    const candidates = [
        ...["/Applications", join(homedir(), "Applications")].flatMap(folder => MAC_APPS.map(name => `${folder}/${name}.app/Contents/MacOS/${name}`)),
        ...["/usr/bin", "/usr/local/bin", "/snap/bin"].flatMap(folder => LINUX_COMMANDS.map(name => join(folder, name)))
    ];
    const found = candidates.find(existsSync);
    if (!found) throw new Error("Pop-out windows need Google Chrome. Set CARTA_CHROME to its full path.");
    return found;
}

export function getChromeArguments(address: string, profile: string): string[] {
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
        // The main window draws the pop-out windows, so it must keep its full speed when it is covered or minimized.
        "--disable-background-timer-throttling",
        "--disable-backgrounding-occluded-windows",
        "--disable-renderer-backgrounding"
    ];
}

/** Sends commands of the Chrome DevTools Protocol, as JSON messages that each end with a null character. */
export function createCdp(input: Writable, output: Readable, onEvent: (method: string, params: TargetEvent) => void): Send {
    const pending = new Map<number, {done: (result: any) => void; reject: (error: Error) => void}>();
    let lastId = 0;
    let buffer = "";
    output.setEncoding("utf8");
    output.on("data", (chunk: string) => {
        const messages = (buffer + chunk).split("\0");
        buffer = messages.pop() ?? "";
        for (const message of messages.map(text => JSON.parse(text) as CdpMessage)) {
            const request = message.id === undefined ? undefined : pending.get(message.id);
            if (message.id !== undefined) pending.delete(message.id);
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
 * that window is shown again if its user minimized it.
 */
export function createWindows(send: Send) {
    let main: string | undefined;
    let isKeptActive = false;
    const popouts = new Set<string>();
    const getMainWindow = () => send<{windowId: number; bounds: {windowState: WindowState}}>("Browser.getWindowForTarget", {targetId: main});
    const getMainState = async () => (await getMainWindow()).bounds.windowState;
    const setState = async (windowState: WindowState) => {
        const {windowId} = await getMainWindow();
        await send("Browser.setWindowBounds", {windowId, bounds: {windowState}});
    };
    /** Shows a minimized main window. A maximized or full-screen one stays as it is. */
    const showMain = async () => {
        if ((await getMainState()) === "minimized") await setState("normal");
    };
    return {
        countPopouts: () => popouts.size,
        getMainState,
        setMainState: setState,
        showMain,
        /** Lets the pop-out windows go on when the main window is minimized. */
        async keepMainActive() {
            if (isKeptActive) return;
            // Chrome stops drawing in a minimized window, and the pop-out windows with it, unless the page acts as if it has the focus.
            const {sessionId} = await send<{sessionId: string}>("Target.attachToTarget", {targetId: main, flatten: true});
            await send("Emulation.setFocusEmulationEnabled", {enabled: true}, sessionId);
            isKeptActive = true;
        },
        onEvent(method: string, params: TargetEvent) {
            if (method === "Target.targetCreated" && params.targetInfo?.type === "page") {
                const {targetId, openerId} = params.targetInfo;
                if (!main) main = targetId;
                else if (openerId === main) popouts.add(targetId);
            } else if (method === "Target.targetDestroyed" && params.targetId) {
                if (params.targetId === main) {
                    // Without the main window, CARTA is closed. On macOS, Chrome would go on without windows.
                    send("Browser.close").catch(() => {});
                } else if (popouts.delete(params.targetId) && !popouts.size) {
                    showMain().catch(() => {});
                }
            }
        }
    };
}

/** Opens the address, and calls `onExit` when this Chrome closes. */
export async function openChrome(address: string, onExit: () => void) {
    const command = findChrome();
    const profile = mkdtempSync(join(tmpdir(), "carta-mcp-chrome-"));
    const chrome = spawn(command, getChromeArguments(address, profile), {stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"]});
    const exited = new Promise<unknown>(done => {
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
    let windows: ReturnType<typeof createWindows>;
    const send = createCdp(chrome.stdio[3] as Writable, chrome.stdio[4] as Readable, (method, params) => windows.onEvent(method, params));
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
        throw new Error(`Cannot open ${command}: ${getMessage(error)}`);
    }
    return {...windows, close};
}

export type Browser = Awaited<ReturnType<typeof openChrome>>;
