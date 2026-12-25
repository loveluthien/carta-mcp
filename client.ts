// Finds local CARTA backends and calls their HTTP scripting interface.
import {execFile} from "node:child_process";
import {connect} from "node:net";
import {promisify} from "node:util";

export interface Connection {
    url: string;
    token?: string;
    sessionId: number;
    /** The CARTA was open already, so this server did not start it. */
    isExternal?: boolean;
}

export const getMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const HTTP_ERRORS: Record<number, string> = {
    401: "CARTA refused the token.",
    403: "CARTA refused the token.",
    404: "This CARTA session does not exist. The page may have been closed or reloaded.",
    501: "Scripting is off. Start CARTA with --enable_scripting."
};

/** Calls one action of the frontend, and gives back its response. */
export async function callScripting({url, token, sessionId}: Connection, path: string, action: string, parameters: unknown[], timeoutMs: number): Promise<unknown> {
    let response: Response;
    try {
        response = await fetch(`${url}/api/scripting/action`, {
            method: "POST",
            headers: {"Content-Type": "application/json", ...(token && {Authorization: `Bearer ${token}`})},
            body: JSON.stringify({session_id: sessionId, path, action, parameters, async: false}),
            redirect: "error",
            signal: AbortSignal.timeout(timeoutMs)
        });
    } catch (error) {
        throw new Error(error instanceof Error && error.name === "TimeoutError" ? "CARTA did not answer in time. The snippet may still be running." : "Cannot reach CARTA. It may have been closed.");
    }
    if (!response.ok) throw new Error(HTTP_ERRORS[response.status] ?? `CARTA gave HTTP error ${response.status}.`);
    const result = (await response.json()) as {success?: boolean; message?: string; response?: unknown};
    if (!result.success) throw new Error(result.message || "CARTA could not run the action.");
    return result.response;
}

const answers = (host: string, port: number) =>
    new Promise<boolean>(done => {
        const socket = connect({host, port, timeout: 1000});
        const finish = (isOpen: boolean) => {
            socket.destroy();
            done(isOpen);
        };
        socket.once("connect", () => finish(true));
        socket.once("timeout", () => finish(true));
        socket.once("error", () => finish(false));
    });

/**
 * Finds a port that nothing on this computer answers on. It connects instead of trying to listen,
 * because macOS lets 127.0.0.1 share a port with a program that listens on all addresses.
 */
export async function findFreePort(first = 3002, count = 100) {
    for (let port = first; port < first + count; port++) {
        if (!(await answers("127.0.0.1", port)) && !(await answers("::1", port))) return port;
    }
    throw new Error(`No free port from ${first} to ${first + count - 1}.`);
}

/** Reads the ports from the field output (-F n) of lsof. */
export function parsePorts(output: string): number[] {
    const ports = [...output.matchAll(/^n.*:(\d+)$/gm)].map(match => Number(match[1]));
    return [...new Set(ports)].sort((a, b) => a - b);
}

/** Lists the ports that CARTA backends listen on, on this computer. */
export async function findPorts(): Promise<number[]> {
    const lsof = process.platform === "darwin" ? "/usr/sbin/lsof" : "lsof";
    try {
        const {stdout} = await promisify(execFile)(lsof, ["-nP", "-a", "-c", "carta_backend", "-iTCP", "-sTCP:LISTEN", "-Fn"], {timeout: 5000});
        return parsePorts(stdout);
    } catch (error) {
        if ((error as {code?: unknown}).code === 1) return []; // lsof found nothing
        throw new Error(`Cannot look for CARTA: ${getMessage(error)}`);
    }
}
