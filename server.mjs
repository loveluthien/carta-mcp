#!/usr/bin/env node
// Starts server.ts. It is JavaScript, so that an old Node.js gives a clear message.
if (!process.features.typescript) {
    console.error(`carta-mcp needs Node.js 22.18 or later, but this is ${process.version}.`);
    process.exit(1);
}
await import("./server.ts");
