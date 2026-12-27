// Tested snippets for tasks where the names alone are not enough, such as those that must wait for data.
// The live test runs each of them, in this order, so keep them runnable. The AI changes the values.

export interface Recipe {
    title: string;
    /** Other words that a user may say for this task. */
    words: string;
    code: string;
}

export const RECIPES: Recipe[] = [
    {
        title: "color scale and range",
        words: "colour colormap scaling log sqrt stretch clip min max percentile invert histogram render",
        code: `const r = app.activeFrame.renderConfig;
r.setColorMap("inferno"); r.setInverted(false);
r.setScaling(2); // 0 linear, 1 log, 2 sqrt, 3 square, 4 power, 5 gamma
r.setPercentileRank(99.5); // or r.setCustomScale(min, max)
return {min: r.scaleMinVal, max: r.scaleMaxVal};`
    },
    {
        title: "go to a sky position",
        words: "ra dec wcs world coordinate center centre pan zoom coordinates",
        code: `const f = app.activeFrame;
const [w] = f.getWCSFromImagePos([{x: 200, y: 200}]); // pixel to sky, as text such as "17:56:21.2"
const ok = f.setCenterWcs(w.x, w.y); // same text format; false when it is wrong
f.zoomToSizeXWcs('4"'); // width of the view
return {ok, sky: w, center: f.center};`
    },
    {
        title: "channel of a velocity or frequency",
        words: "spectral coordinate km/s ghz mhz go to channel convert",
        code: `const f = app.activeFrame;
f.setSpectralCoordinate("Radio velocity (km/s)"); // false if unknown; all: [...f.spectralCoordsSupported.keys()]
await app.delay(0); // the values below change only after an await
const {min, max} = f.channelValueBounds; // in that coordinate
const channel = f.findChannelIndexByValue((min + max) / 2);
f.setChannel(channel);
return {min, max, channel};`
    },
    {
        title: "add regions",
        words: "draw region point rectangle box circle ellipse polygon line polyline annulus roi",
        code: `const s = app.activeFrame.regionSet; // pixels; size is {x: width, y: height}
const add = (type, points, name) => s.addRegionAsync(type, points, 0, name); // 0 is the rotation in degrees
const point = await add(0, [{x: 200, y: 200}], "peak");
const line = await add(1, [{x: 150, y: 200}, {x: 250, y: 200}], "cut");
const box = await add(3, [{x: 200, y: 200}, {x: 60, y: 40}], "box"); // center, size
const ellipse = await add(4, [{x: 200, y: 200}, {x: 20, y: 30}], "ellipse"); // center, radii
const polygon = await add(6, [{x: 180, y: 180}, {x: 220, y: 180}, {x: 200, y: 220}], "polygon");
s.deleteRegion(polygon);
s.selectSingleRegion(box); // widgets show the selected region
return s.regions.map(r => [r.regionId, r.name]); // 0 is the cursor`
    },
    {
        title: "spectral profile of a region and its peak",
        words: "spectrum z profile spectral profiler emission peak channel line",
        code: `const f = app.activeFrame, id = f.frameInfo.fileId;
const region = await f.regionSet.addRegionAsync(0, [{x: 200, y: 200}]); // or f.regionSet.regions.find(r => r.name === "box")
f.regionSet.selectSingleRegion(region); // the profiler shows the selected region
if (!app.widgetsStore.spectralProfileWidgets.size) app.widgetsStore.createFloatingSpectralProfilerWidget();
let p; // a point has only Sum (2); other regions have Mean (4)
const read = () => (p = app.spectralProfiles.get(id)?.get(region.regionId)?.getProfile("z", region.regionType === 0 ? 2 : 4));
for (let i = 0; i < 300 && !(read()?.progress >= 1); i++) await app.delay(100);
if (!(p?.progress >= 1)) throw new Error("No profile yet");
let peak = -1;
p.values.forEach((v, i) => { if (Number.isFinite(v) && (peak < 0 || v > p.values[peak])) peak = i; });
f.setChannel(peak);
return {peakChannel: peak, value: p.values[peak], unit: f.headerUnit};`
    },
    {
        title: "statistics of a region",
        words: "stats flux density mean rms sigma sum min max noise",
        code: `const f = app.activeFrame, id = f.frameInfo.fileId;
const region = f.regionSet.regions.find(r => r.name === "box"); // use -1 below for the whole image
f.regionSet.selectSingleRegion(region); // a closed region, not a point or line
if (!app.widgetsStore.statsWidgets.size) app.widgetsStore.createFloatingStatsWidget();
let d; // the values follow the channel, so wait for the current one
const read = () => (d = [...(app.regionStats.get(id)?.get(region.regionId)?.values() ?? [])].find(x => x.channel === f.requiredChannel));
for (let i = 0; i < 300 && !read(); i++) await app.delay(100);
if (!d) throw new Error("No statistics yet");
const names = ["NumPixels", "NanCount", "Sum", "FluxDensity", "Mean", "RMS", "Sigma", "SumSq", "Min", "Max", "Extrema"];
return Object.fromEntries(d.statistics.map(s => [names[s.statsType], s.value]));`
    },
    {
        title: "histogram of a region",
        words: "distribution bins pixel values",
        code: `const f = app.activeFrame, id = f.frameInfo.fileId;
const region = f.regionSet.regions.find(r => r.name === "box"); // use -1 below for the whole image
f.regionSet.selectSingleRegion(region);
if (!app.widgetsStore.histogramWidgets.size) app.widgetsStore.createFloatingHistogramWidget();
let h;
const read = () => (h = [...(app.regionHistograms.get(id)?.get(region.regionId)?.values() ?? [])].find(x => x.channel === f.requiredChannel)?.histograms);
for (let i = 0; i < 300 && !read(); i++) await app.delay(100);
if (!h) throw new Error("No histogram yet");
return {bins: h.numBins, width: h.binWidth, first: h.firstBinCenter, mean: h.mean, sigma: h.stdDev};`
    },
    {
        title: "spatial profile along a line",
        words: "cut slice x y profile spatial profiler",
        code: `const f = app.activeFrame, id = f.frameInfo.fileId;
const line = f.regionSet.regions.find(r => r.name === "cut");
f.regionSet.selectSingleRegion(line);
if (!app.widgetsStore.spatialProfileWidgets.size) app.widgetsStore.createFloatingSpatialProfilerWidget();
let p;
const read = () => (p = [...(app.spatialProfiles.get(\`\${id}-\${line.regionId}\`)?.profiles.values() ?? [])][0]);
for (let i = 0; i < 300 && !read()?.values?.length; i++) await app.delay(100);
if (!p?.values?.length) throw new Error("No profile yet");
return {points: p.values.length, max: p.values.reduce((a, b) => (b > a ? b : a), -Infinity)};`
    },
    {
        title: "contours",
        words: "contour levels overlay sigma",
        code: `const f = app.activeFrame, max = f.renderConfig.scaleMaxVal;
app.setContourDataSource(f);
f.contourConfig.setContourConfiguration([0.3 * max, 0.6 * max, 0.9 * max], 2, 4); // levels, 0 none or 1 block or 2 gaussian, factor
f.contourConfig.setColor("white"); f.contourConfig.setThickness(1);
f.applyContours(); // f.clearContours() removes them
await app.waitForImageData();
return {levels: f.contourConfig.levels, progress: f.contourProgress};`
    },
    {
        title: "moment maps",
        words: "moment 0 1 2 integrated intensity velocity field dispersion collapse cube",
        code: `const f = app.activeFrame, id = f.frameInfo.fileId;
await app.requestMoment({fileId: id, axis: 0, regionId: -1, // -1 is the whole image
  moments: [1, 2], // CARTA's codes: 0 mean, 1 integrated (moment 0), 2 velocity (moment 1), 3 dispersion (moment 2), 9 max
  spectralRange: {min: 80, max: 90}, // channels
  mask: 1, pixelRange: {min: 0.01, max: 1000}, // 0 no mask, 1 use only these values, 2 leave them out
  keep: false, restFreq: f.restFreqStore?.restFreqInHz}, f);
app.setActiveImageById(0, f.momentImages[0].frameInfo.fileId); // each map is a new image
return f.momentImages.map(m => [m.frameInfo.fileId, m.filename]);`
    },
    {
        title: "PV image",
        words: "position velocity pv cut diagram",
        code: `const f = app.frames[0], id = f.frameInfo.fileId;
const line = f.regionSet.regions.find(r => r.name === "cut"); // a line or polyline
await app.requestPV({fileId: id, regionId: line.regionId, width: 3, // width in pixels
  spectralRange: {min: 60, max: 110}, reverse: false, keep: false}, f, false);
return f.pvImages.map(p => [p.frameInfo.fileId, p.filename]);`
    },
    {
        title: "open images together and match them",
        words: "append compare align wcs matching spatial spectral reference blink overlay two images",
        code: `const a = await app.openFile("/folder", "a.fits"); // replaces the open images
const b = await app.appendFile("/folder", "b.fits");
app.setSpatialReference(a); app.setSpectralReference(a); // the others follow this one
await app.setSpatialMatchingEnabled(b, true);
app.setSpectralMatchingEnabled(b, true);
app.setActiveImageById(0, a.frameInfo.fileId); // 0 is a normal image
return app.frames.map(f => [f.filename, f.spatialReference?.filename]);`
    },
    {
        title: "catalog on the image",
        words: "catalogue votable sources table overlay load markers",
        code: `const store = app.catalogStore, isNew = !!store.plotImageOverlay; // CARTA after 6.0 has other catalog functions
const id = await app.appendCatalog("/folder", "sources.vot", 50, ...(isNew ? [] : [1])); // a VOTable; 50 rows to preview
const show = isNew ? store.getOrCreateCatalogDisplayStore(id) : app.widgetsStore.catalogWidgets.get(store.catalogWidgets.get(id));
await app.delay(500); // CARTA chooses the RA and DEC columns
// show.setxAxis("RA"); show.setyAxis("DEC"); // other columns
show.setCatalogColor("yellow"); show.setCatalogSize(15);
if (isNew) store.plotImageOverlay(id);
else document.querySelector('[data-testid="catalog-plot-button"]').click(); // only the widget can draw
const read = () => store.catalogGLData.get(id)?.x?.length;
for (let i = 0; i < 100 && !read(); i++) await app.delay(100);
return {id, columns: store.catalogProfileStores.get(id).catalogHeader.map(h => h.name), x: show.xAxis, y: show.yAxis, drawn: read()};`
    },
    {
        title: "import regions from a file",
        words: "load ds9 reg crtf region file",
        code: `await app.importRegion("/folder", "regions.reg", 2); // 1 CRTF, 2 DS9
return app.activeFrame.regionSet.regions.map(r => [r.regionId, r.nameString]);`
    }
];

// Words that say nothing about the task
const COMMON = new Set("a an and at by for from in image images it make of on or show set get the to with".split(" "));
const singular = (word: string) => (word.length > 3 ? word.replace(/s$/, "") : word);
const split = (text: string) => text.toLowerCase().split(/[^a-z0-9/]+/).filter(word => word && !COMMON.has(word)).map(singular);

/** Finds the recipe for a topic. All its words must fit, or two of them, so that a function name gives none. */
export function findRecipe(topic: string): Recipe | undefined {
    const words = [...new Set(split(topic))];
    let best: Recipe | undefined;
    let bestScore = 0;
    for (const recipe of RECIPES) {
        const title = split(recipe.title);
        const all = [...title, ...split(recipe.words)];
        const found = words.filter(word => all.includes(word));
        if (!found.length || (found.length < words.length && found.length < 2)) continue;
        // A word of the title says more than another word
        const score = found.length + found.filter(word => title.includes(word)).length;
        if (score > bestScore) [best, bestScore] = [recipe, score];
    }
    return best;
}
