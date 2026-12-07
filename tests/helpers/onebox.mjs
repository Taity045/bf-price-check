// PR 3 (one box): the routing rules of the home page, run for real. The page has one module script; the part from
// `const isLink` to `const routeOf` has no DOM calls, so it runs here in a sandbox. The tests then ask the page's own
// functions (isLink, wantPlan, wantAsk, routeOf), not a copy of the rules.
import { readFileSync } from "node:fs";
import vm from "node:vm";

export const PAGE = readFileSync(new URL("../../public/index.html", import.meta.url), "utf8");
export const RESULT_JS = readFileSync(new URL("../../public/result.js", import.meta.url), "utf8");
const a = PAGE.indexOf("const isLink = "), b = PAGE.indexOf("const routeOf = ");
if (a < 0 || b < a) throw new Error("the routing code moved: update tests/helpers/onebox.mjs");
const code = PAGE.slice(a, PAGE.indexOf("\n", b));
const ctx = {}; vm.createContext(ctx);
vm.runInContext(code + "\n;this.api = { isLink, isAsk, wantPlan, wantAsk, routeOf, GOAL_RE, ASK_RE, OFF_RE };", ctx);
export const box = ctx.api;
