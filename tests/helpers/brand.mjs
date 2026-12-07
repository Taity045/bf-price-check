// The brand name and the site host are set in ONE place: src/brand.js. Tests read them from there (never a fixed
// string), so a new name needs one edit in src/brand.js and the tests keep passing.
import { readFileSync } from "node:fs";
const src = readFileSync(new URL("../../src/brand.js", import.meta.url), "utf8");
const grab = (n) => { const m = src.match(new RegExp(`const ${n} = "([^"]+)";`)); if (!m) throw new Error(n + " not found in src/brand.js"); return m[1]; };
export const BRAND = grab("BRAND");
export const SITE_HOST = grab("SITE_HOST");
export const BRAND_PLAIN = BRAND.replace(/[?!]+$/, "");
// The name as it is written in HTML text and in an attribute (the Worker escapes it the same way).
export const BRAND_HTML = BRAND.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
