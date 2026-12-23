// Opens the CARTA URL in a headless browser, for the live test.
import {createRequire} from "node:module";
const {chromium} = createRequire(new URL("../../carta_e2e_lite/", import.meta.url))("playwright");
const browser = await chromium.launch({args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"]});
const page = await browser.newPage({viewport: {width: 1280, height: 800}});
await page.goto(process.argv[2]);
setTimeout(() => browser.close(), 180000).unref();
await new Promise(done => browser.on("disconnected", done));
