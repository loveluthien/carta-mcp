#!/usr/bin/env node
import {McpServer} from "@modelcontextprotocol/sdk/server/mcp.js";
import {StdioServerTransport} from "@modelcontextprotocol/sdk/server/stdio.js";
import {z} from "zod";

import {searchApi} from "./api-search.mjs";
import {captureView, connectCarta, getVersion, runSnippet, shorten, startCarta, stopCarta} from "./carta.mjs";

const server = new McpServer({name: "carta", version: "0.1.0"});

const text = value => ({content: [{type: "text", text: value}]});
/** Gives errors back as short text that Claude can act on. */
const guard = action => async args => {
    try {
        return await action(args);
    } catch (error) {
        return {...text(error.message), isError: true};
    }
};

server.registerTool(
    "carta_start",
    {
        description: "Start CARTA (radio astronomy image viewer) on this computer and open it in the browser. Call before the other tools.",
        inputSchema: {folder: z.string().optional().describe("Absolute starting folder for images")}
    },
    guard(async ({folder}) => text(await startCarta(folder)))
);

server.registerTool(
    "carta_connect",
    {
        description: "Use a CARTA that is already open, instead of carta_start. It must run with --enable_scripting and the CARTA_AUTH_TOKEN of this server's configuration.",
        inputSchema: {
            session_id: z.number().int().positive().describe("From File > Server > Copy session ID"),
            port: z.number().int().optional()
        }
    },
    guard(async ({session_id, port}) => text(await connectCarta(session_id, port)))
);

server.registerTool(
    "carta_run",
    {
        description: `Run JavaScript in the CARTA page. Do many steps in one call, and return only small values.
const f = await app.openFile("/folder", "a.fits") // replaces images; app.appendFile adds one
const f = app.activeFrame // the current image; app.frames is all
f.setChannel(n) // from 0; f.frameInfo.fileInfoExtended has width, height, depth, stokes
f.renderConfig.setColorMap("viridis"); f.renderConfig.setPercentileRank(99.5)
f.setZoom(2); f.setCenter(x, y); f.fitZoom()
app.exportImage(1) // downloads a PNG
CARTA is usually read-only: it cannot save images or regions to disk.
For anything else use carta_api first.`,
        inputSchema: {code: z.string().describe("Body of an async function. Use return for a result.")},
        annotations: {destructiveHint: true}
    },
    guard(async ({code}) => {
        const value = await runSnippet(code);
        return text(value === null ? "ok" : shorten(value));
    })
);

server.registerTool(
    "carta_api",
    {
        description: "Find CARTA store functions and properties by name for carta_run. All words must match one line.",
        inputSchema: {query: z.string().min(2).describe("For example: contour levels")},
        annotations: {readOnlyHint: true}
    },
    guard(async ({query}) => text(searchApi(query, await getVersion())))
);

server.registerTool(
    "carta_view",
    {
        description: "Get a picture of the current image view. Costs many tokens: use only when you must see it.",
        inputSchema: {width: z.number().int().min(200).max(1600).optional().describe("Pixels, 800 by default")},
        annotations: {readOnlyHint: true}
    },
    guard(async ({width}) => ({content: [{type: "image", data: await captureView(width), mimeType: "image/jpeg"}]}))
);

const shutdown = () => {
    stopCarta();
    process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
process.stdin.on("close", shutdown);

await server.connect(new StdioServerTransport());
