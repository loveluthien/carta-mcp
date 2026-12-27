// Starts or connects to a local CARTA, and runs snippets in its browser session.
import {type ChildProcess, execFile, spawn} from "node:child_process";
import {randomUUID} from "node:crypto";
import {existsSync, statSync} from "node:fs";
import {homedir} from "node:os";
import {join, resolve} from "node:path";
import {promisify} from "node:util";

import {type Browser, findChrome, openChrome} from "./browser.ts";
import {describeBuild, type FinishedBuild, findBuildByName, INSTALLED, type Kind, markInUse} from "./builds.ts";
import {callScripting, type Connection, findFreePort, findPorts, getMessage} from "./client.ts";

const AsyncFunction = (async () => {}).constructor as FunctionConstructor;
const START_TIMEOUT_MS = 40000;
export const MAX_RESULT_CHARS = 4000;
const IMAGE_VIEWER = "image-view";

/** The CARTA that carta_start started. */
interface Session {
    child: ChildProcess;
    /** The builds that it uses. */
    key: string;
    frontend?: FinishedBuild;
    folder: string;
    /** Set when the page connects, and again after each reload of the page. */
    connection?: Connection;
    /** The Chrome with pop-out windows, if carta_start opened one. */
    browser?: Browser;
    /** Set while it stops. */
    ending?: Promise<string>;
}

let session: Session | undefined;
/** The CARTA of carta_connect. The snippets go to it until the next carta_start. */
let external: Connection | undefined;
let stopCount = 0;

const getConnection = () => external ?? session?.connection;

/** Reads the session again, since the events of the child change it. */
const getSession = () => session;

let changes: Promise<unknown> = Promise.resolve();

/** Starts and connects one at a time, so that two calls at once cannot both start a CARTA. */
function inTurn<Result>(change: () => Promise<Result>): Promise<Result> {
    const run = changes.then(change);
    changes = run.catch(() => {});
    return run;
}

const sleep = (ms: number) => new Promise(done => setTimeout(done, ms));

/** Reads the URL, the token and the newest session ID from the backend's log. */
export function parseBackendOutput(text: string): Partial<Connection> {
    const plain = text.replace(/\x1b\[[0-9;]*m/g, "");
    const address = /CARTA is accessible at (http:\/\/\S+)/.exec(plain)?.[1];
    const sessions = [...plain.matchAll(/Session (\d+) \[[^\]]*\] Connected/g)];
    const url = address ? new URL(address) : undefined;
    return {
        url: url && `${url.origin}${url.pathname.replace(/\/+$/, "")}`,
        token: url?.searchParams.get("token") ?? undefined,
        sessionId: sessions.length ? Number(sessions[sessions.length - 1][1]) : undefined
    };
}

const APP = "/Applications/CARTA.app/Contents/Resources/app";

function findCarta(): string {
    if (process.env.CARTA_EXECUTABLE) return process.env.CARTA_EXECUTABLE;
    // Claude Desktop starts servers with a short PATH, without Homebrew.
    return [`${APP}/carta-backend/bin/carta.sh`, "/opt/homebrew/bin/carta", "/usr/local/bin/carta", "/usr/bin/carta"].find(existsSync) ?? "carta";
}

/** Gives the command for a backend and a frontend build. Without a build, it uses the installed one. */
export function getLaunch(backend?: FinishedBuild, frontend?: FinishedBuild): {command: string; options: string[]; env: NodeJS.ProcessEnv} {
    if (!backend && !frontend) return {command: findCarta(), options: [], env: {}};
    if ((!backend || !frontend) && !existsSync(APP)) throw new Error("CARTA.app is not installed, so choose both a backend and a frontend build.");
    return {
        // The script of CARTA.app always adds its own frontend, so call its backend directly.
        command: backend ? join(backend.folder, "carta_backend") : `${APP}/carta-backend/bin/carta_backend`,
        options: [`--frontend_folder=${frontend ? frontend.folder : APP}`],
        env: backend ? {} : {CASAPATH: `${APP}/carta-backend/etc linux`}
    };
}

/** Stops the CARTA that this server started, also while it starts, and waits until it has exited. */
export function stopCarta(): Promise<string> {
    stopCount++;
    return endSession();
}

async function endSession(): Promise<string> {
    if (!session) return "No CARTA started here is running.";
    return (session.ending ??= end(session));
}

async function end(ended: Session): Promise<string> {
    const {child: stopped, browser} = ended;
    ended.browser = undefined;
    await browser?.close();
    const signal = (name: NodeJS.Signals) => {
        if (!stopped.pid) return;
        try {
            // The carta command is a shell script, so signal its whole process group.
            process.kill(-stopped.pid, name);
        } catch {
            // It has already exited.
        }
    };
    const exited = stopped.exitCode !== null || stopped.signalCode !== null ? Promise.resolve() : new Promise(done => stopped.once("exit", done));
    signal("SIGINT");
    const timer = setTimeout(() => signal("SIGKILL"), 5000);
    await exited;
    clearTimeout(timer);
    return "CARTA stopped.";
}

/** The start of a snippet that works with the tabs and the pop-out windows of one widget type. */
export const getTabsCode = (type: string) => `const type = ${JSON.stringify(type)};
const findTabs = () => {
    const tabs = [];
    app.layoutStore.layoutModel?.visitNodes(node => {
        if (node.getType() === "tab" && node.getComponent() === type) tabs.push(node);
    });
    return tabs;
};
// CARTA 6.0 has an older FlexLayout, which keeps the windows in its model.
const getWindow = tab => (tab.getLayout ? tab.getLayout()?.getWindow() : tab.getModel().getwindowsMap().get(tab.getWindowId())?.window);
const findPopout = () => findTabs().filter(tab => tab.isPoppedOut()).map(getWindow).find(Boolean);
`;

/** Gives the snippet that pops out a widget, or brings its window to the front. It gives back false if the widget cannot pop out. */
export function getPopoutSnippet(type: string): string {
    return `${getTabsCode(type)}const {widgetsStore} = app;
const waitUntilPopped = async () => {
    for (let i = 0; i < 30 && !findPopout(); i++) await new Promise(done => setTimeout(done, 100));
    return !!findPopout();
};
const popout = findPopout();
if (popout) {
    popout.focus();
    return true;
}
// CARTA 6.0 has no such command.
if (!widgetsStore.popOutWidget) return false;
if (!findTabs().length && !widgetsStore.floatingWidgets.some(widget => widget.type === type)) widgetsStore.createFloatingWidgetOfType?.(type);
return widgetsStore.popOutWidget(type) && waitUntilPopped();`;
}

/** Gives the snippet that leaves only the image viewer in the main window, for this session. It saves nothing. */
export const getLayoutSnippet = () => `${getTabsCode(IMAGE_VIEWER)}const {layoutStore, preferenceStore, widgetsStore} = app;
// CARTA applies the layout of the user's preferences after the page answers.
for (let i = 0; i < 100 && !layoutStore.layoutModel; i++) await new Promise(done => setTimeout(done, 100));
// Otherwise the file browser applies the layout that the preferences give for the axes of a file. Setting the map does not save it.
preferenceStore.preferences.set("dynamicLayoutEnable", false);
if (!findTabs().length) layoutStore.applyLayout("Default");
widgetsStore.removeFloatingWidgets();
const others = [];
layoutStore.layoutModel.visitNodes(node => {
    if (node.getType() === "tab" && node.getComponent() !== type) others.push(node.getId());
});
for (const id of others) {
    // The same path as the close button of a tab, which also removes the widget.
    const action = widgetsStore.onAction({type: "FlexLayout_DeleteTab", data: {node: id}});
    if (action) layoutStore.layoutModel.doAction(action);
}`;

/** Gives the Chrome of the pop-out windows, for the live test. */
export const getBrowser = () => session?.browser;

/** Shows the image viewer in the main window, or any other widget in a window of its own. */
async function showWidget(browser: Browser, type: string): Promise<string> {
    await browser.keepMainActive();
    if (type === IMAGE_VIEWER) {
        // The user may have popped it out with its button.
        const isPoppedOut = (await runSnippet(`${getTabsCode(type)}const popout = findPopout();\npopout?.focus();\nreturn !!popout;`)) === "true";
        if (isPoppedOut) return "The image viewer is in a pop-out window.";
        await browser.showMain();
        return "The image viewer is in the main window. Give popout another widget to open it in a window of its own.";
    }
    if ((await runSnippet(getPopoutSnippet(type))) !== "true") return `Cannot pop out "${type}": this widget does not exist or this frontend cannot pop it out.`;
    return `"${type}" is in a pop-out window. Closing that window puts it back in the main window.`;
}

export interface StartOptions {
    folder?: string;
    backend?: string;
    frontend?: string;
    popout?: string;
}

/** Reads CARTA_ARGS, a JSON list of more options for CARTA. */
export function parseExtraOptions(text = process.env.CARTA_ARGS): string[] {
    if (!text) return [];
    let options: unknown;
    try {
        options = JSON.parse(text);
    } catch {
        // The check below reports it.
    }
    if (!Array.isArray(options) || !options.every(option => typeof option === "string")) throw new Error('CARTA_ARGS must be a JSON list of texts, such as ["--port", "3010"].');
    return options;
}

/** Finds the frontend build of CARTA_FRONTEND, which carta_start uses when it gets no frontend. */
function findDefaultFrontend(): FinishedBuild | undefined {
    const name = process.env.CARTA_FRONTEND;
    if (!name || name === INSTALLED) return undefined;
    try {
        return findBuildByName("frontend", name);
    } catch (error) {
        throw new Error(`Cannot use the CARTA_FRONTEND setting: ${getMessage(error)}`);
    }
}

export function startCarta(options: StartOptions = {}): Promise<string> {
    const stopsBefore = stopCount;
    return inTurn(() => startInTurn(options, () => stopCount !== stopsBefore));
}

async function startInTurn({folder, backend, frontend, popout}: StartOptions, isStopped: () => boolean): Promise<string> {
    const choose = (kind: Kind, name?: string) => (name && name !== INSTALLED ? findBuildByName(kind, name) : undefined);
    const cwd = resolve((folder ?? homedir()).replace(/^~(?=\/|$)/, homedir()));
    await session?.ending;
    const isKept = session && !backend && !frontend;
    const builds = {backend: choose("backend", backend), frontend: frontend || isKept ? choose("frontend", frontend) : findDefaultFrontend()};
    const key = JSON.stringify([builds.backend?.folder, builds.frontend?.folder]);
    if (session && (isKept || key === session.key)) {
        external = undefined;
        const lines = [`CARTA is already running (session ${session.connection?.sessionId}).`];
        if (folder && cwd !== session.folder) lines.push(`Its starting folder is still ${session.folder}. Files in other folders open with their full path. To change it, call carta_stop first.`);
        if (popout) lines.push(session.browser ? await showWidget(session.browser, popout) : "It is open in the usual browser. To use pop-out windows, call carta_stop first.");
        return lines.join("\n");
    }

    // Find what is wrong before a running CARTA stops.
    if (!existsSync(cwd) || !statSync(cwd).isDirectory()) throw new Error(`Not a folder: ${cwd}`);
    if (popout) findChrome();
    const extra = parseExtraOptions();
    const launch = getLaunch(builds.backend, builds.frontend);
    await endSession();

    const hasPort = extra.some(option => /^(--port|-p)(=|$)/.test(option));
    const port = hasPort ? [] : ["--port", String(await findFreePort())];
    if (isStopped()) throw new Error("CARTA did not start, because carta_stop was called.");
    // Scripting can run any code in the CARTA page, so listen on this machine only, and write no files.
    const canWrite = process.env.CARTA_ALLOW_WRITE === "1";
    const options = [...launch.options, "--enable_scripting", "--host", "127.0.0.1", ...port, ...(canWrite ? [] : ["--read_only_mode"]), ...(popout && !extra.includes("--no_browser") ? ["--no_browser"] : []), ...extra];
    const child = spawn(launch.command, options, {cwd, env: {...process.env, ...launch.env}, detached: true, stdio: ["ignore", "pipe", "pipe"]});
    const started: Session = {child, key, frontend: builds.frontend, folder: cwd};
    session = started;
    external = undefined;
    const {pid} = child;
    const unmark = pid ? [builds.backend, builds.frontend].filter(build => build !== undefined).map(build => markInUse(build.folder, pid)) : [];

    let output = "";
    let failure: string | undefined;
    let hasOpened = false;
    const openPopoutBrowser = async (found: Partial<Connection>) => {
        try {
            let opened: Browser | undefined;
            opened = await openChrome(`${found.url}/${found.token ? `?token=${found.token}` : ""}`, () => {
                // The images and widgets were in the page, so nothing is left to use.
                if (!opened || started.browser !== opened) return;
                started.browser = undefined;
                if (session === started) endSession();
            });
            if (session === started) started.browser = opened;
            else await opened.close();
        } catch (error) {
            failure ??= getMessage(error);
        }
    };
    const read = (chunk: Buffer) => {
        output = (output + chunk).slice(-200000);
        const found = parseBackendOutput(output);
        if (popout && found.url && !hasOpened) {
            hasOpened = true;
            openPopoutBrowser(found);
        }
        // Follow page reloads: each reload logs a new session.
        const url = found.url ?? started.connection?.url;
        if (found.sessionId && url) started.connection = {url, token: found.token ?? started.connection?.token, sessionId: found.sessionId};
    };
    const forget = () => {
        unmark.forEach(undo => undo());
        started.browser?.close();
        started.browser = undefined;
        if (session === started) session = undefined;
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    child.on("error", error => {
        failure = `Cannot start CARTA: ${error.message}. Set CARTA_EXECUTABLE to its full path.`;
        forget();
    });
    child.on("exit", code => {
        failure ??= `CARTA exited (code ${code}). ${output.trim().slice(0, 600)}`;
        forget();
    });

    const deadline = Date.now() + START_TIMEOUT_MS;
    while (Date.now() < deadline) {
        if (failure) {
            await endSession();
            throw new Error(failure);
        }
        const {connection, browser} = started;
        if (connection && (!popout || browser)) {
            await waitUntilReady(() => getSession()?.connection);
            const parts = [`CARTA started${canWrite ? "" : " in read-only mode"} (session ${started.connection?.sessionId}).`];
            if (builds.backend || builds.frontend) {
                for (const [kind, build] of Object.entries(builds)) parts.push(`${kind}: ${build ? describeBuild(build) : INSTALLED}`);
            }
            // A backend and a frontend that do not fit together show an alert, such as for the ICD version.
            const alert = await runSnippet("return app.alertStore.isAlertVisible ? String(app.alertStore.alertText) : null").catch(() => null);
            if (alert && alert !== "null") parts.push(`CARTA shows an alert: ${JSON.parse(alert)}`);
            if (popout) await runSnippet(getLayoutSnippet()).catch(error => parts.push(`Cannot close the other widgets: ${getMessage(error)}`));
            if (popout && browser) parts.push(await showWidget(browser, popout).catch(error => `Cannot pop out "${popout}": ${getMessage(error)}`));
            return parts.join("\n");
        }
        await sleep(200);
    }
    await endSession();
    throw new Error("CARTA started, but no browser session connected in time.");
}

export function connectCarta(sessionId: number, port?: number): Promise<string> {
    return inTurn(() => connectInTurn(sessionId, port));
}

async function connectInTurn(sessionId: number, port?: number): Promise<string> {
    const ports = await findPorts();
    const matches = port ? ports.filter(p => p === port) : ports;
    if (matches.length !== 1) {
        throw new Error(matches.length ? `Several CARTA backends are running. Give a port: ${matches.join(", ")}` : "No matching local CARTA backend is running.");
    }
    const found: Connection = {url: `http://127.0.0.1:${matches[0]}`, token: process.env.CARTA_AUTH_TOKEN, sessionId};
    await waitUntilReady(() => found, 5000);
    external = found;
    return `Connected to CARTA on port ${matches[0]}.`;
}

async function callAction(path: string, action: string, parameters: unknown[] = [], timeoutMs = 30000, connection = getConnection()): Promise<unknown> {
    if (!connection) throw new Error("Not connected to CARTA. Call carta_start first.");
    return callScripting(connection, path, action, parameters, timeoutMs);
}

const getValue = (target: string, variable: string, connection?: Connection) => callAction("", "fetchParameter", [{macroTarget: target, macroVariable: variable}], 30000, connection);

/** Gives the frontend build that the snippets go to, or the default one before the start. */
export function getFrontendBuild(): FinishedBuild | undefined {
    if (external) return undefined;
    return session ? session.frontend : findDefaultFrontend();
}

/** Gives the version of the open page, or of the installed CARTA when none is open. */
export async function getVersion(): Promise<string | undefined> {
    if (getConnection()) {
        const version = await getValue("", "frontendVersion").catch(() => undefined);
        if (version) return String(version).replace(/^v/, "");
    }
    try {
        const {stdout} = await promisify(execFile)(findCarta(), ["--version"], {timeout: 10000});
        return stdout.trim().split("\n").at(-1);
    } catch {
        return undefined;
    }
}

/** Waits for the page to answer, since a session connects before the page finishes loading. */
async function waitUntilReady(getTarget: () => Connection | undefined, timeoutMs = 15000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        const target = getTarget();
        if (!target) throw new Error("CARTA was closed while it started.");
        try {
            await callScripting(target, "", "fetchParameter", [1], 5000);
            return;
        } catch (error) {
            if (Date.now() > deadline) throw error;
            await sleep(500);
        }
    }
}

/**
 * Wraps the code so that its return value or error can be read back. CARTA's own snippet runner
 * reports only true or false. The wrapper also puts the user's draft back into the snippet editor.
 * It ends with an error on purpose: after a success CARTA saves the code as the _previous snippet,
 * which would replace the user's own, and would show an alert in read-only mode.
 */
export function wrapSnippet(code: string, id: string, draft: string): string {
    return `app.snippetStore.setSnippetString(${JSON.stringify(draft)});
const describe = (key, v) => {
    if (typeof v === "function") return undefined;
    // JSON has no NaN or Infinity, and would give null.
    if (typeof v === "bigint" || (typeof v === "number" && !Number.isFinite(v))) return String(v);
    if (ArrayBuffer.isView(v)) return Array.from(v);
    if (v === null || typeof v !== "object" || Array.isArray(v)) return v;
    const proto = Object.getPrototypeOf(v);
    return proto === null || proto === Object.prototype ? v : "[" + (proto.constructor?.name || "object") + "]";
};
app.__cartaMcp = {id: ${JSON.stringify(id)}, ok: false, error: "The snippet has not finished."};
try {
    const value = await (async () => {
${code}
    })();
    app.__cartaMcp = {id: ${JSON.stringify(id)}, ok: true, value: JSON.stringify(value, describe) ?? null};
} catch (error) {
    app.__cartaMcp = {id: ${JSON.stringify(id)}, ok: false, error: error instanceof Error ? error.name + ": " + error.message : String(error?.message ?? error)};
}
throw new Error("carta-mcp: finished; this message is expected");`;
}

export function checkSyntax(code: string): void {
    try {
        new AsyncFunction(code); // compiles the code without running it
    } catch (error) {
        throw new Error(error instanceof Error ? `${error.name}: ${error.message}` : String(error));
    }
}

/** What the wrapped snippet leaves in the page. */
type SnippetResult = {id: string; ok: true; value: string | null} | {id: string; ok: false; error: string};

let queue: Promise<unknown> = Promise.resolve();

/** Runs one snippet at a time. Returns the JSON text of its return value, or null. */
export function runSnippet(code: string, timeoutMs = 120000): Promise<string | null> {
    checkSyntax(code);
    const run = queue.then(async () => {
        const id = randomUUID();
        // The whole snippet goes to one CARTA, also when the connection changes meanwhile.
        const connection = getConnection();
        const draft = String((await getValue("snippetStore.activeSnippet", "code", connection)) ?? "");
        await callAction("snippetStore", "setSnippetString", [wrapSnippet(code, id, draft)], 30000, connection);
        await callAction("snippetStore", "executeCurrentSnippet", [], timeoutMs, connection);
        const result = (await getValue("", "__cartaMcp", connection).catch(error => {
            throw new Error(`The snippet may have run, but its result is lost: ${getMessage(error)} Check the state of CARTA before you run it again.`);
        })) as SnippetResult | undefined;
        if (result?.id !== id) {
            await callAction("snippetStore", "setSnippetString", [draft], 30000, connection);
            throw new Error("CARTA did not run the snippet. Another snippet may still be running.");
        }
        if (!result.ok) throw new Error(result.error);
        return result.value;
    });
    queue = run.catch(() => {});
    return run;
}

export function shorten(text: string, limit = MAX_RESULT_CHARS): string {
    return text.length <= limit ? text : `${text.slice(0, limit)}… (${text.length} characters in all; return less)`;
}

/** Gives the view as a small JPEG in base64. */
export async function captureView(width = 800): Promise<string> {
    const value = await runSnippet(`
await app.waitForImageData();
const url = app.getImageDataUrl(app.isDarkTheme ? "black" : "white");
if (!url) throw new Error("There is no image to show.");
const image = new Image();
image.src = url;
await image.decode();
const scale = Math.min(1, ${Number(width)} / image.width);
const canvas = document.createElement("canvas");
canvas.width = Math.round(image.width * scale);
canvas.height = Math.round(image.height * scale);
canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
return canvas.toDataURL("image/jpeg", 0.85).split(",")[1];`);
    return JSON.parse(value ?? "null") as string;
}
