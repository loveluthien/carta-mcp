import {McpServer} from "@modelcontextprotocol/sdk/server/mcp.js";
import {StdioServerTransport} from "@modelcontextprotocol/sdk/server/stdio.js";
import type {CallToolResult} from "@modelcontextprotocol/sdk/types.js";
import {z} from "zod";

import {searchApi} from "./api-search.ts";
import {describeBuilds} from "./builds.ts";
import {captureView, connectCarta, getFrontendBuild, getVersion, runSnippet, shorten, startCarta, stopCarta} from "./carta.ts";
import {getMessage} from "./client.ts";

const server = new McpServer({name: "carta", version: "0.1.0"});

const text = (value: string): CallToolResult => ({content: [{type: "text", text: value}]});
/** Gives errors back as short text that Claude can act on. */
const guard =
    <Args>(action: (args: Args) => Promise<CallToolResult>) =>
    async (args: Args): Promise<CallToolResult> => {
        try {
            return await action(args);
        } catch (error) {
            return {...text(getMessage(error)), isError: true};
        }
    };

server.registerTool(
    "carta_start",
    {
        description: "Start CARTA (radio astronomy image viewer) on this computer and open it in the browser. Call before the other tools. Choosing other builds than the running ones restarts it.",
        inputSchema: {
            folder: z.string().optional().describe("Absolute starting folder for images"),
            backend: z.string().optional().describe("Branch or worktree to test, or part of its name. Default: installed"),
            frontend: z.string().optional().describe(`The same, for the frontend. Default: ${process.env.CARTA_FRONTEND || "installed"}`),
            popout: z.string().optional().describe("Open this widget in its own window, such as spectral-profiler, stats or histogram. Call again to add one. The main window has only the image viewer: image-view opens that window alone")
        }
    },
    guard(async args => text(await startCarta(args)))
);

server.registerTool(
    "carta_stop",
    {description: "Stop the CARTA that carta_start started.", inputSchema: {}},
    guard(async () => text(await stopCarta()))
);

server.registerTool(
    "carta_builds",
    {
        description: "List the local backend and frontend builds that carta_start can use.",
        inputSchema: {},
        annotations: {readOnlyHint: true}
    },
    guard(async () => text(`${describeBuilds("backend")}\n\n${describeBuilds("frontend")}`))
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
await app.delay(0) // after a change, before reading values that depend on it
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
        description: "Get tested examples and find CARTA store functions and properties for carta_run. Look up everything you need in one call. Examples: regions, spectral or spatial profile, statistics, histogram, contours, moment maps, PV image, catalog, match images, import regions, velocity to channel, sky position, color scale.",
        inputSchema: {query: z.string().min(2).describe("Topics separated by commas, for example: contour levels, point region")},
        annotations: {readOnlyHint: true}
    },
    guard(async ({query}) => text(searchApi(query, await getVersion(), getFrontendBuild())))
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

const shutdown = async () => {
    await stopCarta();
    process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
process.stdin.on("close", shutdown);

await server.connect(new StdioServerTransport());
