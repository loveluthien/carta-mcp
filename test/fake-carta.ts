#!/usr/bin/env node
// Acts as a CARTA whose page is open, for the unit tests. It keeps writing to its log, as CARTA does.
import {appendFileSync} from "node:fs";
import {createServer} from "node:http";

const port = Number(process.argv[process.argv.indexOf("--port") + 1]);
const AsyncFunction = (async () => {}).constructor as FunctionConstructor;
let code = "";
const app: Record<string, any> = {
    port,
    frontendFolder: process.argv.find(option => option.startsWith("--frontend_folder="))?.split("=")[1],
    alertStore: {isAlertVisible: true, alertText: "ICD versions differ"},
    snippetStore: {setSnippetString: (value: string) => (code = value)}
};

async function answer(action: string, parameters: any[]) {
    if (action === "setSnippetString") code = parameters[0];
    if (action === "executeCurrentSnippet") await new AsyncFunction("app", code)(app).catch(() => {});
    if (action !== "fetchParameter") return true;
    const variable = parameters[0].macroVariable;
    if (variable === "__cartaMcp" && app.isResultLost) throw new Error("no answer");
    return variable === "code" ? "" : app[variable];
}

createServer((request, response) => {
    let body = "";
    request.on("data", chunk => (body += chunk));
    request.on("end", async () => {
        const {action, parameters} = JSON.parse(body);
        const result = await answer(action, parameters).then(
            value => ({success: true, response: value}),
            error => ({success: false, message: error.message})
        );
        response.end(JSON.stringify(result));
    });
}).listen(port, "127.0.0.1", () => {
    if (process.env.FAKE_CARTA_LOG) appendFileSync(process.env.FAKE_CARTA_LOG, `${process.pid}\n`);
    console.log(`CARTA is accessible at http://127.0.0.1:${port}/?token=t\nSession ${port} [127.0.0.1] Connected.`);
    setInterval(() => console.log("log line"), 50);
});
process.on("SIGINT", () => process.exit(0));
setTimeout(() => process.exit(0), 20000); // when a failed test leaves it behind
