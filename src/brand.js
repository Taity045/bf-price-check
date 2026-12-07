// The site name and the site host: one place. Everything that shows the name (page title, heading, footer, og tags, share
// text, emails, the stats page) and every link the site makes (canonical, og:url, sitemap, share links) reads these.
// build.py puts this file first in the Worker. The page gets the name from the server (token {{BRAND}} in public/index.html).
// Tests, the smoke test and the browser tests read the name from this file (tests/helpers/brand.mjs): never a fixed string.
const BRAND = "Deal or Dud?";
// The name without the question mark, for places that do not allow it (a header value).
const BRAND_PLAIN = BRAND.replace(/[?!]+$/, "");
// The host the site has today. Share links from our own hosts point here until NEW_HOST is set.
const SITE_HOST = "eish.veldwire.com";
// NEW_HOST (a Worker variable, empty today): the host the site moves to. When it is set, canonical, og:url, the sitemap and
// share links use it, and a request for SITE_HOST (not /api/*) gets a 301 to the same path and query on the new host.
// See "Moving to a new host" in README.md. A host name is letters, digits, dots and hyphens only.
function newHost(env) {
  const h = String((env && env.NEW_HOST) || "").trim().toLowerCase();
  return /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(h) && h.includes(".") && h !== SITE_HOST ? h : "";
}
// The request URL with the site's own host: the same URL while NEW_HOST is empty (so nothing changes today).
function siteUrl(req, env) {
  const u = new URL(req.url), h = newHost(env);
  if (h) { u.protocol = "https:"; u.host = h; }
  return u;
}
// The 301 to the new host, or null: off while NEW_HOST is empty; only for SITE_HOST; GET and HEAD; never /api/*
// (open tabs and scripts call /api/* on the old host: a redirect would change a POST and break the browser's same-origin calls).
function hostRedirect(req, env) {
  const h = newHost(env);
  if (!h) return null;
  const u = new URL(req.url);
  if (u.hostname.toLowerCase() !== SITE_HOST || (req.method !== "GET" && req.method !== "HEAD") || /^\/api(\/|$)/.test(u.pathname)) return null;
  return new Response(null, { status: 301, headers: { location: "https://" + h + u.pathname + u.search, "cache-control": "public, max-age=300" } });
}
// The page text for the name and the host: {{BRAND}} (escaped for HTML), and {{BRAND_JS}} and {{SITE_HOST_JS}} (inside a JavaScript string).
function brandHtml(html, env) {
  const esc = BRAND.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const js = (v) => JSON.stringify(v).slice(1, -1).replace(/</g, "\\u003c");
  return html.split("{{BRAND_JS}}").join(js(BRAND)).split("{{SITE_HOST_JS}}").join(js(newHost(env) || SITE_HOST)).split("{{BRAND}}").join(esc);
}
