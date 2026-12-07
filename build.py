#!/usr/bin/env python3
"""Build dist/worker.js (HTML inlined) and deploy_exec.js (Cloudflare MCP 'execute' payload)."""
import json, pathlib, hashlib, sys
root = pathlib.Path(__file__).parent
def plan_src_hash(base):
    """PLAN-CACHE: a short hash of the planner's source (src/planner.js and src/plan_pick.js), built into the Worker as
    PL_SRC. The plan cache key is PL_VER plus this hash, so any change to the planner makes the old cached plans unused.
    Only the two files' bytes and their names in the repo: the same source gives the same hash on any path, at any time."""
    h = hashlib.sha256()
    for f in ("src/planner.js", "src/plan_pick.js"):
        h.update(f.encode() + b"\0" + (pathlib.Path(base) / f).read_bytes() + b"\0")
    return h.hexdigest()[:8]
if __name__ == "__main__" and "--plan-hash" in sys.argv:
    print(plan_src_hash(root)); sys.exit(0)
PL_SRC = plan_src_hash(root)
html = (root / "public/index.html").read_text()
import html as htmllib, urllib.parse
def picks_html(groups):
    """Home page picks: one row of group chips and one short list per group, written into the page at build time
    (no layout shift, no extra request). Only names, shops and links: never a price (prices come from a live check)."""
    if not groups: return ""
    e = lambda s: htmllib.escape(str(s), quote=True)
    chips = "".join(f'<button type="button" class="cat" data-g="{e(g["id"])}" aria-controls="pk-{e(g["id"])}" aria-pressed="{"true" if i == 0 else "false"}">{e(g["label"])}</button>' for i, g in enumerate(groups))
    lists = "".join(f'<ul class="picks" id="pk-{e(g["id"])}" aria-label="{e(g["label"])}"{"" if i == 0 else " hidden"}>' + "".join(
        f'<li><a href="/?u={e(urllib.parse.quote(it["url"], safe=""))}"><b>{e(it["name"])}</b><span>{e(it["shop"])}{" · UK" if it.get("cc") == "UK" else ""}</span></a></li>' for it in g["items"]) + "</ul>" for i, g in enumerate(groups))
    return f'<div class="cats" id="cats" role="group" aria-label="Product groups">{chips}</div><div id="chips">{lists}</div>'
examples = json.loads((root / "examples.json").read_text()) if (root / "examples.json").exists() else {}
# AB-43: the home page is South Africa first: no UK products in the picks (a pasted UK link still works).
sa_groups = [{**g, "items": [it for it in g["items"] if it.get("cc") != "UK"]} for g in examples.get("groups", [])]
html = html.replace("<!--PICKS-->", picks_html([g for g in sa_groups if g["items"]]))
import base64, hashlib, os, re, subprocess
# In-store flyer deals (src/flyer.js): one JSON file per printed flyer, built into the Worker as a constant.
FLYER_FILES = {"FLM_FLYER": "data/flm-flyer-2026-11-23.json", "PNP_FLYER": "data/pnp-flyer-2026-11-26.json",
               "SPAR_FLYER": "data/spar-flyer-2026-11-25.json", "SHOPRITE_FLYER": "data/shoprite-flyer-2026-11-26.json"}
FLYER_KEYS = ["id", "title", "brand", "price", "deal_text", "qty", "unit_price", "is_combo", "section", "valid_from", "valid_to"]
FLYER_OPT = ["regular_price", "smart_shopper", "rewards_card", "xtra_savings", "limit", "note", "price_basis"]
def flyer_js():
    """The typed flyers, only the fields the Worker uses. A deal with no printed price is never built in."""
    out = ""
    for name, f in FLYER_FILES.items():
        d = json.loads((root / f).read_text())
        deals = [x for x in d["deals"] if x.get("price") is not None and x.get("unit_price") is not None]
        keep = {"shop": d["shop"], "region": d["region"], "fine_print": d.get("fine_print"), "valid_from": d["valid_from"], "valid_to": d["valid_to"],
                "deals": [{**{k: x[k] for k in FLYER_KEYS}, **{k: x[k] for k in FLYER_OPT if x.get(k) is not None}} for x in deals]}
        out += "const " + name + " = " + json.dumps(keep, separators=(",", ":")) + ";\n"
    return out
TARGETS = "--target=chrome70,safari12,firefox68,edge79"
def esbuild(code, loader):
    """Minify and lower modern syntax for older browsers. Falls back to the source if esbuild is not available."""
    try:
        r = subprocess.run(["npx", "--yes", "esbuild@0.24.0", f"--loader={loader}", "--minify", TARGETS, "--log-level=error"], input=code, capture_output=True, text=True, timeout=120)
        if r.returncode == 0 and r.stdout.strip():
            return r.stdout.strip()
        print("esbuild failed:", r.stderr[:300])
    except Exception as e:
        print("esbuild not available:", e)
    return code
# The result view (public/result.js) is a second, long-cached file that loads on the first check.
# The Deal Score (src/score.js) is the same code on the page and in the Worker.
SCORE_JS = (root / "src/score.js").read_text()
# The planner's pick (src/plan_pick.js) is the same code on the page and in the Worker too.
PLAN_PICK_JS = (root / "src/plan_pick.js").read_text()
# The outdoor shop index (src/outdoor_sitemap.js) is an ES module for the daily job; the Worker gets it without "export".
OUTDOOR_SITEMAP_JS = re.sub(r"^export ", "", (root / "src/outdoor_sitemap.js").read_text(), flags=re.M)
LAZY_JS = esbuild((root / "public/result.js").read_text().replace("/*DEAL_SCORE*/", SCORE_JS).replace("/*PLAN_PICK*/", PLAN_PICK_JS), "js")
lazy_name = "result." + hashlib.sha1(LAZY_JS.encode()).hexdigest()[:10] + ".js"
html = html.replace("/*LAZY*/", "/" + lazy_name)
# AB-48: the small inline script (saved products, recent searches, For you) runs before the first paint: minified in place.
m = re.search(r"<script data-i>([\s\S]*?)</script>", html)
if m: html = html[:m.start()] + "<script data-i>" + esbuild(m.group(1), "js") + "</script>" + html[m.end():]
m = re.search(r"<script>([\s\S]*)</script>", html)
APP_JS = esbuild(m.group(1), "js")
app_name = "app." + hashlib.sha1(APP_JS.encode()).hexdigest()[:10] + ".js"
html = html[:m.start()] + f'<script src="/{app_name}" defer></script>' + html[m.end():]
m = re.search(r"<style>([\s\S]*?)</style>", html)
html = html[:m.start(1)] + esbuild(m.group(1), "css") + html[m.end(1):]
# Drop the indentation at the start of each HTML line (the page has no <pre> or <textarea>): smaller first view, same rendering.
html = re.sub(r"\n[ \t]+", "\n", html)
fonts = {}
for f in sorted((root / "public/fonts").glob("*.woff2")):
    data = f.read_bytes(); h = hashlib.sha1(data).hexdigest()[:10]
    hashed = f"{f.stem}.{h}.woff2"
    fonts[hashed] = base64.b64encode(data).decode()
    html = html.replace(f"/fonts/{f.name}", f"/fonts/{hashed}")
font = (root / "src/og_font.js").read_text().replace("export const OG_FONT", "const OG_FONT")
static = {n: base64.b64encode((root / "public" / n).read_bytes()).decode() for n in ["og-home.png", "og-home.jpg", "og-square.jpg", "favicon.ico", "apple-touch-icon.png"]}
worker = "const PL_SRC = " + json.dumps(PL_SRC) + ";\n" + flyer_js() + "const STATIC_IMG = " + json.dumps(static) + ";\nconst FONTS = " + json.dumps(fonts) + ";\nconst APP = " + json.dumps({"name": app_name, "js": APP_JS, "lazy_name": lazy_name, "lazy": LAZY_JS}) + ";\n" + (root / "src/shops.js").read_text() + "\n" + (root / "src/worker.js").read_text() + "\n" + (root / "src/readers.js").read_text() + "\n" + (root / "src/features.js").read_text() + "\n" + (root / "src/archive.js").read_text() + "\n" + OUTDOOR_SITEMAP_JS + "\n" + (root / "src/outdoor.js").read_text() + "\n" + (root / "src/daily.js").read_text() + "\n" + (root / "src/compare.js").read_text() + "\n" + (root / "src/search.js").read_text() + "\n" + (root / "src/assist.js").read_text() + "\n" + PLAN_PICK_JS + "\n" + (root / "src/planner.js").read_text() + "\n" + SCORE_JS + "\n" + (root / "src/flyer.js").read_text() + "\n" + (root / "src/home.js").read_text() + "\n" + (root / "src/og.js").read_text() + "\n" + (root / "src/stats.js").read_text() + "\n" + font + "\nconst HTML = " + json.dumps(html) + ";\n"
(root / "dist").mkdir(exist_ok=True)
def write_atomic(path, text):
    """Write to a temporary file, then rename it. Tests (and CI) run build.py in several processes at once while other
    tests read dist/worker.js: a plain write_text truncates the file first, and a reader could see it empty or half written."""
    tmp = path.with_name(path.name + ".tmp-" + str(os.getpid()))
    tmp.write_text(text)
    os.replace(tmp, path)
write_atomic(root / "dist/worker.js", worker)
schema = (root / "schema.sql").read_text()
DB_ID = "65e86f16-42db-4c07-bbd7-20ba0308d47e"
NAME = "bf-price-check"
exec_js = f"""async () => {{
  const name = {json.dumps(NAME)};
  const dbId = {json.dumps(DB_ID)};
  const migration = await cloudflare.request({{ method: "POST", path: `/accounts/${{accountId}}/d1/database/${{dbId}}/query`, body: {{ sql: {json.dumps(schema)} }} }});
  if (!migration.success || migration.result?.some(statement => statement.success === false)) throw new Error("D1 schema update failed");
  const code = {json.dumps(worker)};
  const metadata = {{ main_module: "worker.js", compatibility_date: "2026-11-01", bindings: [{{ type: "d1", name: "DB", id: dbId }}] }};
  const form = new FormData();
  form.append("metadata", new Blob([JSON.stringify(metadata)], {{ type: "application/json" }}));
  form.append("worker.js", new Blob([code], {{ type: "application/javascript+module" }}), "worker.js");
  const put = await cloudflare.request({{ method: "PUT", path: `/accounts/${{accountId}}/workers/scripts/${{name}}`, body: form }});
  if (!put.success) throw new Error("Worker upload failed");
  const sub = await cloudflare.request({{ method: "POST", path: `/accounts/${{accountId}}/workers/scripts/${{name}}/subdomain`, body: {{ enabled: true, previews_enabled: false }} }});
  const cron = await cloudflare.request({{ method: "PUT", path: `/accounts/${{accountId}}/workers/scripts/${{name}}/schedules`, body: [{{ cron: "* * * * *" }}] }});
  return {{ ok: sub.success && cron.success, size: code.length, subdomain: sub.result, schedules: cron.result }};
}}
"""
write_atomic(root / "deploy_exec.js", exec_js)
print("html bytes", len(html)); print("worker bytes", len(worker)); print("plan source hash", PL_SRC)
