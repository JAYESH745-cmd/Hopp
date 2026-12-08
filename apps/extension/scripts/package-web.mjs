import { copyFile, mkdir } from "node:fs/promises";
import { zip } from "wxt";

if (!process.argv.includes("--local")) {
  process.env.WXT_HOPP_WEB_URL ||= "https://web-weld-mu-14.vercel.app";
}

const [source] = await zip({ browser: "chrome" });
const directory = new URL("../../web/public/downloads/", import.meta.url);
await mkdir(directory, { recursive: true });
await copyFile(source, new URL("hopp-chrome.zip", directory));
console.log("Hopp extension download prepared for the website.");
