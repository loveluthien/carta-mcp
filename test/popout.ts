// Shows a real CARTA with pop-out windows in the installed Chrome. Windows appear for some seconds.
// Usage: node test/popout.ts <image folder> <image file> [backend] [frontend] [widget]
// The widget must be one that the frontend can pop out. CARTA's settings go to a temporary home folder.
import assert from "node:assert/strict";
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";

const [folder, file, backend, frontend, widget] = process.argv.slice(2);
if (!file) throw new Error("Usage: node test/popout.ts <image folder> <image file> [backend] [frontend] [widget]");
const home = mkdtempSync(join(tmpdir(), "carta-mcp-"));
// With these preferences, the file browser applies a layout when it opens an image.
const preferences = join(home, ".carta/config/preferences.json");
mkdirSync(join(home, ".carta/config"), {recursive: true});
writeFileSync(preferences, JSON.stringify({version: 2, dynamicLayoutEnable: true, dynamicLayout: {"XY,XY": "Cube Analysis", "XY,XY,Z": "Cube Analysis"}}));
const {findChrome} = await import("../browser.ts");
process.env.CARTA_CHROME ??= findChrome();
process.env.HOME = home;
const {captureView, getBrowser, getTabsCode, runSnippet, startCarta, stopCarta} = await import("../carta.ts");

const waitFor = async (check: () => unknown, message: string) => {
    for (let i = 0; i < 50; i++) {
        if (await check()) return;
        await new Promise(done => setTimeout(done, 200));
    }
    assert.fail(message);
};
const getChrome = () => {
    const chrome = getBrowser();
    assert.ok(chrome, "Chrome must be open");
    return chrome;
};
/** Runs a snippet that gives back a value. */
const run = async (code: string) => (await runSnippet(code)) ?? "null";
/** Closes the window of a widget, as its user does. */
const closePopout = (type: string) => runSnippet(`${getTabsCode(type)}findPopout().close();`);
const options = {folder, backend, frontend};
/** Gives the types of the widgets that are open, docked, popped out or floating. */
const getWidgets = async () =>
    JSON.parse(
        await run(`const types = app.widgetsStore.floatingWidgets.map(widget => widget.type);
app.layoutStore.layoutModel.visitNodes(node => { if (node.getType() === "tab") types.push(node.getComponent()); });
return types.sort();`)
    );
/** Loads the image with the file browser, as its user does. */
const loadInFileBrowser = () =>
    runSnippet(`const store = app.fileBrowserStore;
const until = async check => {
    for (let i = 0; i < 100; i++) {
        const value = check();
        if (value) return value;
        await new Promise(done => setTimeout(done, 100));
    }
    throw new Error("Timeout: " + check);
};
store.showFileBrowser(0);
const fileInfo = await until(() => store.getfileListByMode?.files?.find(info => info.name === ${JSON.stringify(file)}));
const selected = {fileInfo, hdu: fileInfo.HDUList?.[0], isFile: true};
store.selectFile(selected);
await store.setSelectedFiles([selected]);
const previous = app.activeFrame;
const findLoad = () => [...document.querySelectorAll('[data-testid="file-browser-dialog"] a')].find(link => link.textContent.trim() === "Load" && !link.classList.contains("bp6-disabled") && !link.classList.contains("bp5-disabled"));
(await until(findLoad)).click();
await until(() => app.activeFrame && app.activeFrame !== previous);
await app.waitForImageData();`);
/** Counts the frames that the main window draws in a second. */
const countFrames = () =>
    runSnippet(`let frames = 0;
const next = () => { frames++; requestAnimationFrame(next); };
requestAnimationFrame(next);
await new Promise(done => setTimeout(done, 1000));
return frames;`).then(Number);
try {
    assert.match(await startCarta({...options, popout: "image-view"}), /The image viewer is in the main window/);
    assert.equal(await getChrome().getMainState(), "normal");
    assert.equal(getChrome().countPopouts(), 0);
    assert.deepEqual(await getWidgets(), ["image-view"]);

    const state = JSON.parse(
        await run(`${getTabsCode("image-view")}const f = await app.openFile(${JSON.stringify(folder)}, ${JSON.stringify(file)});
f.setChannel(2);
await app.waitForImageData();
return {channel: f.channel, isPoppedOut: !!findPopout(), hasView: !!document.querySelector("canvas"), barHeight: window.outerHeight - window.innerHeight};`)
    );
    console.log(state);
    assert.equal(state.channel, 2);
    assert.equal(state.isPoppedOut, false);
    assert.ok(state.hasView);
    // Only a title bar: tabs and an address bar take about 85 pixels.
    assert.ok(state.barHeight < 60, "no address bar");
    assert.ok((await captureView()).length > 1000);
    assert.match(await startCarta({popout: "no-such-widget"}), /Cannot pop out "no-such-widget"/);

    // Opening a file keeps the layout, and the preferences on the disk stay as they were.
    await loadInFileBrowser();
    assert.deepEqual(await getWidgets(), ["image-view"]);
    assert.equal(JSON.parse(readFileSync(preferences, "utf8")).dynamicLayoutEnable, true);

    if (widget) {
        assert.match(await startCarta({popout: widget}), /is in a pop-out window/);
        await waitFor(() => getChrome().countPopouts() === 1, "one pop-out window");
        assert.equal(await getChrome().getMainState(), "normal");
        assert.equal(await runSnippet(`${getTabsCode(widget)}return findPopout().locationbar.visible;`), "false");
        assert.equal(await runSnippet(`${getTabsCode("image-view")}return !!findPopout();`), "false");

        // A minimized main window still draws at full speed, and comes back after the last pop-out window.
        await getChrome().setMainState("minimized");
        await waitFor(async () => (await getChrome().getMainState()) === "minimized", "the main window must be minimized");
        const frames = await countFrames();
        console.log({frames});
        assert.ok(frames > 20, "frames in a second");
        await loadInFileBrowser();
        assert.equal(getChrome().countPopouts(), 1);
        assert.deepEqual(await getWidgets(), ["image-view", widget].sort());
        await closePopout(widget);
        await waitFor(async () => (await getChrome().getMainState()) === "normal", "the main window must be shown again");
    }

    // The preference would have changed the layout, so the checks above can fail.
    await runSnippet('app.preferenceStore.preferences.set("dynamicLayoutEnable", true);');
    await loadInFileBrowser();
    assert.ok((await getWidgets()).length > 2, "the layout of the preferences");

    // Closing CARTA's main window stops CARTA.
    await runSnippet("setTimeout(() => window.close(), 300)");
    await waitFor(() => !getBrowser(), "Chrome must close");
    await waitFor(async () => (await stopCarta()).startsWith("No CARTA"), "CARTA must stop");

    // CARTA can also start with a pop-out window.
    if (widget) assert.match(await startCarta({...options, popout: widget}), /is in a pop-out window/);
    else await startCarta({...options, popout: "image-view"});
    assert.equal(await stopCarta(), "CARTA stopped.");
    console.log("pop-out test passed");
} finally {
    await stopCarta();
    rmSync(home, {recursive: true, force: true, maxRetries: 5, retryDelay: 200});
}
