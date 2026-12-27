// Runs every recipe in a real CARTA. Usage: node test/recipes.ts <image folder> <cube> [backend] [frontend]
// The cube needs at least 300 x 300 pixels and 111 channels.
import assert from "node:assert/strict";
import {writeFileSync} from "node:fs";
import {join} from "node:path";

import {RECIPES} from "../recipes.ts";
import {call, close, home, openWhenReady} from "./harness.ts";

const [folder, file, backend, frontend] = process.argv.slice(2);
if (!file) throw new Error("Usage: node test/recipes.ts <image folder> <cube>");
writeFileSync(join(home, "regions.reg"), "# Region file format: DS9 version 4.1\nimage\ncircle(200,200,20)\nbox(150,150,30,20,0)\n");

const columns = '<FIELD name="RA" datatype="double" unit="deg" ucd="pos.eq.ra"/><FIELD name="DEC" datatype="double" unit="deg" ucd="pos.eq.dec"/>';
const rows = "<TR><TD>269.0886</TD><TD>-21.9562</TD></TR><TR><TD>269.0890</TD><TD>-21.9560</TD></TR>";
writeFileSync(
    join(home, "sources.vot"),
    `<?xml version="1.0"?><VOTABLE version="1.3" xmlns="http://www.ivoa.net/xml/VOTable/v1.3"><COOSYS ID="c" system="ICRS"/><RESOURCE><TABLE>${columns}<DATA><TABLEDATA>${rows}</TABLEDATA></DATA></TABLE></RESOURCE></VOTABLE>`
);

/** Puts the files of this test in place of the example names. */
const fill = (code: string) => code.replaceAll(/"\/folder", "[ab]\.fits"/g, `${JSON.stringify(folder)}, ${JSON.stringify(file)}`).replaceAll('"/folder"', JSON.stringify(home));

/** What the result must have, where a wrong value could look right. */
const isRight: Record<string, (result: any) => boolean> = {
    "go to a sky position": r => r.ok && Math.abs(r.center.x - 200) < 0.01,
    "channel of a velocity or frequency": r => r.min < 0 && r.max > 0 && r.channel > 0,
    "add regions": r => r.length === 5 && r.every(([id]: number[], i: number) => id === i),
    "spectral profile of a region and its peak": r => r.peakChannel > 0 && r.value > 0,
    "statistics of a region": r => r.NumPixels > 2000 && r.NumPixels < 3000 && r.Min < r.Mean && r.Mean < r.Max,
    "statistics of the image": r => r.NumPixels > 90000,
    "histogram of a region": r => r.bins > 1 && r.sigma > 0,
    "spatial profile along a line": r => r.points === 101 && Number.isFinite(r.max),
    contours: r => r.levels.length === 3 && r.progress === 1,
    "moment maps": r => r.length === 2,
    "PV image": r => r.length === 1,
    "open images together and match them": r => r.length === 2 && r[1][1] === r[0][0],
    "catalog on the image": r => r.drawn === 2 && r.x === "RA" && r.y === "DEC",
    "import regions from a file": r => r.length === 3
};

const failed: string[] = [];
try {
    openWhenReady();
    await call("carta_start", {folder, backend, frontend});
    await call("carta_run", {code: `await app.openFile(${JSON.stringify(folder)}, ${JSON.stringify(file)}); await app.waitForImageData()`});
    // Also what the comments of the recipes say to change
    const find = (start: string) => RECIPES.find(({title}) => title.startsWith(start))?.code ?? "";
    const box = 'f.regionSet.regions.find(r => r.name === "box")';
    const variants = [
        {title: "spectral profile of a box", code: find("spectral profile").replace("await f.regionSet.addRegionAsync(0, [{x: 200, y: 200}])", box)},
        {title: "statistics of the image", code: find("statistics").replace(box, "{regionId: -1}").replace("f.regionSet.selectSingleRegion(region);", "f.regionSet.selectSingleRegion(f.regionSet.regions[0]);")},
        {title: "histogram of the image", code: find("histogram").replace(box, "{regionId: -1}").replace("f.regionSet.selectSingleRegion(region);", "f.regionSet.selectSingleRegion(f.regionSet.regions[0]);")}
    ];
    const last = RECIPES.findIndex(({title}) => title === "contours");
    for (const {title, code} of [...RECIPES.slice(0, last), ...variants, ...RECIPES.slice(last)]) {
        const start = Date.now();
        console.log(`\n# ${title}`);
        const result = await call("carta_run", {code: fill(code)});
        console.log(`${Date.now() - start} ms`);
        const alert = await call("carta_run", {code: "const s = app.alertStore, t = s.isAlertVisible ? s.alertText : ''; if (t) s.dismissAlert(); return t"});
        if (result.isError || alert.text !== '""' || isRight[title]?.(JSON.parse(result.text)) === false) failed.push(title);
    }
    assert.deepEqual(failed, [], "recipes that failed");
    console.log("recipe test passed");
} finally {
    await close();
}
