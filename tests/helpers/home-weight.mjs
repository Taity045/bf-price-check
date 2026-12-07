// PR2: the first-view weight of the home page, measured like the CI e2e test (tests/e2e/ci.e2e.mjs, "page weight"):
// the sum of the uncompressed bytes of the HTML, the app script, the fonts the page CSS loads, and /api/config.
// `getBytes(path)` answers the uncompressed byte count of one path on the site (or null when it fails).
export const HOME_BUDGET = 136 * 1024;
// The paths a first view loads from the HTML text: /app.<hash>.js and every /fonts/*.woff2 named in the page CSS.
export function homeAssets(html) {
  const app = (String(html).match(/<script src="(\/app\.[0-9a-f]{10}\.js)"/) || [])[1] || null;
  const fonts = [...new Set([...String(html).matchAll(/url\((\/fonts\/[\w.-]+\.woff2)\)/g)].map((m) => m[1]))];
  return { app, fonts };
}
export async function homeWeight(htmlBytes, html, getBytes) {
  const { app, fonts } = homeAssets(html);
  const parts = [{ path: "/", bytes: htmlBytes }];
  for (const path of [app, ...fonts, "/api/config"].filter(Boolean)) parts.push({ path, bytes: await getBytes(path) });
  const missing = parts.filter((x) => x.bytes == null).map((x) => x.path);
  if (!app) missing.push("app script (not in the HTML)");
  return { parts, total: parts.reduce((n, x) => n + (x.bytes || 0), 0), missing };
}
