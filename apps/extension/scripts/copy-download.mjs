import { copyFile, mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const source = fileURLToPath(new URL("../.output/hopp-chrome.zip", import.meta.url));
const directory = fileURLToPath(new URL("../../web/public/downloads/", import.meta.url));
await mkdir(directory, { recursive: true });
await copyFile(source, `${directory}hopp-chrome.zip`);
console.log("Hopp extension download prepared for the website.");
