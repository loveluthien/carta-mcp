// Drives a real CARTA through the MCP server. Usage: node test/live.ts <image folder> <image file> [backend] [frontend]
// CARTA's settings go to a temporary home folder, so ~/.carta is not touched.
import assert from "node:assert/strict";
import {existsSync, writeFileSync} from "node:fs";
import {join} from "node:path";

import {call, canWrite, client, close, home, openWhenReady} from "./harness.ts";

const [folder, file, backend, frontend] = process.argv.slice(2);
if (!file) throw new Error("Usage: node test/live.ts <image folder> <image file>");
try {
    const {tools} = await client.listTools();
    console.log(tools.map(t => t.name).join(" "), `${JSON.stringify(tools).length} characters of definitions`);
    assert.ok((await call("carta_run", {code: "return 1"})).isError, "must fail before the start");
    openWhenReady();
    const started = await call("carta_start", {folder, backend, frontend});
    assert.equal(started.text.includes("read-only"), !canWrite);
    assert.doesNotMatch(started.text, /alert/);
    assert.equal((await call("carta_run", {code: "return !!app.alertStore.isAlertVisible"})).text, "false");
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
    assert.equal((await call("carta_run", {code: "return !!app.alertStore.isAlertVisible"})).text, "false", "no alert after runs");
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
    await close();
}
