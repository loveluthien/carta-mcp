// Shows a real CARTA as pop-out windows in the installed Chrome. Windows appear for some seconds.
// Usage: node test/popout.mjs <image folder> <image file> [backend] [frontend] [another widget]
// The other widget must be one that the frontend can pop out. CARTA's settings go to a temporary home folder.
import assert from "node:assert/strict";
import {mkdtempSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";

const [folder, file, backend, frontend, widget] = process.argv.slice(2);
if (!file) throw new Error("Usage: node test/popout.mjs <image folder> <image file> [backend] [frontend] [another widget]");
const home = mkdtempSync(join(tmpdir(), "carta-mcp-"));
const {findChrome} = await import("../browser.mjs");
process.env.CARTA_CHROME ??= findChrome();
process.env.HOME = home;
const {captureView, getBrowser, getTabsCode, runSnippet, startCarta, stopCarta} = await import("../carta.mjs");

const waitFor = async (check, message) => {
    for (let i = 0; i < 50; i++) {
        if (await check()) return;
        await new Promise(done => setTimeout(done, 200));
    }
    assert.fail(message);
};
/** Closes the window of a widget, as its user does. */
const closePopout = type => runSnippet(`${getTabsCode(type)}findPopout().close();`);
const options = {folder, backend, frontend};
try {
    assert.match(await startCarta({...options, popout: "image-view"}), /"image-view" is in a pop-out window/);
    assert.equal(await getBrowser().getMainState(), "minimized");
    assert.equal(getBrowser().countPopouts(), 1);

    // The minimized window still draws at full speed, and the pop-out window has no address bar.
    const state = JSON.parse(
        await runSnippet(`${getTabsCode("image-view")}const f = await app.openFile(${JSON.stringify(folder)}, ${JSON.stringify(file)});
f.setChannel(2);
await app.waitForImageData();
const popout = findPopout();
const count = await new Promise(done => {
    let frames = 0;
    const next = () => { frames++; requestAnimationFrame(next); };
    requestAnimationFrame(next);
    setTimeout(() => done(frames), 1000);
});
return {channel: f.channel, count, hasAddress: popout.locationbar.visible, hasView: !!popout.document.querySelector("canvas")};`)
    );
    console.log(state);
    assert.equal(state.channel, 2);
    assert.ok(state.count > 20, "frames in a second");
    assert.equal(state.hasAddress, false);
    assert.ok(state.hasView);
    assert.ok((await captureView()).length > 1000);

    assert.match(await startCarta({popout: "no-such-widget"}), /Cannot pop out "no-such-widget"/);
    if (widget) {
        assert.match(await startCarta({popout: widget}), /is in a pop-out window/);
        assert.equal(getBrowser().countPopouts(), 2);
        await closePopout(widget);
        await waitFor(() => getBrowser().countPopouts() === 1, "one window left");
        assert.equal(await getBrowser().getMainState(), "minimized");
    }
    await closePopout("image-view");
    await waitFor(async () => (await getBrowser().getMainState()) === "normal", "the main window must be shown again");
    assert.match(await startCarta({popout: "image-view"}), /is in a pop-out window/);

    // Closing CARTA's main window stops CARTA.
    await runSnippet("setTimeout(() => window.close(), 300)");
    await waitFor(() => !getBrowser(), "Chrome must close");
    await waitFor(async () => (await stopCarta()).startsWith("No CARTA"), "CARTA must stop");

    assert.match(await startCarta({...options, popout: "image-view"}), /is in a pop-out window/);
    assert.equal(await stopCarta(), "CARTA stopped.");
    console.log("pop-out test passed");
} finally {
    await stopCarta();
    rmSync(home, {recursive: true, force: true, maxRetries: 5, retryDelay: 200});
}
