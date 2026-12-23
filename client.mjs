// Finds local CARTA backends and calls their HTTP scripting interface.
import {execFile} from "node:child_process";
import {promisify} from "node:util";

const HTTP_ERRORS = {
    401: "CARTA refused the token.",
    403: "CARTA refused the token.",
    404: "This CARTA session does not exist. The page may have been closed or reloaded.",
    501: "Scripting is off. Start CARTA with --enable_scripting."
};

/** Calls one action of the frontend, and gives back its response. */
export async function callScripting({url, token, sessionId}, path, action, parameters, timeoutMs) {
    let response;
    try {
        response = await fetch(`${url}/api/scripting/action`, {
            method: "POST",
            headers: {"Content-Type": "application/json", ...(token && {Authorization: `Bearer ${token}`})},
            body: JSON.stringify({session_id: sessionId, path, action, parameters, async: false}),
            redirect: "error",
            signal: AbortSignal.timeout(timeoutMs)
        });
    } catch (error) {
        throw new Error(error.name === "TimeoutError" ? "CARTA did not answer in time. The snippet may still be running." : "Cannot reach CARTA. It may have been closed.");
    }
    if (!response.ok) throw new Error(HTTP_ERRORS[response.status] ?? `CARTA gave HTTP error ${response.status}.`);
    const result = await response.json();
    if (!result.success) throw new Error(result.message || "CARTA could not run the action.");
    return result.response;
}

/** Reads the ports from the field output (-F n) of lsof. */
export function parsePorts(output) {
    const ports = [...output.matchAll(/^n.*:(\d+)$/gm)].map(match => Number(match[1]));
    return [...new Set(ports)].sort((a, b) => a - b);
}

/** Lists the ports that CARTA backends listen on, on this computer. */
export async function findPorts() {
    const lsof = process.platform === "darwin" ? "/usr/sbin/lsof" : "lsof";
    try {
        const {stdout} = await promisify(execFile)(lsof, ["-nP", "-a", "-c", "carta_backend", "-iTCP", "-sTCP:LISTEN", "-Fn"], {timeout: 5000});
        return parsePorts(stdout);
    } catch (error) {
        if (error.code === 1) return []; // lsof found nothing
        throw new Error(`Cannot look for CARTA: ${error.message}`);
    }
}
