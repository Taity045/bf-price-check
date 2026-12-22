import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { W } from "../helpers/load-worker.mjs";

describe("Turnstile env aliases (optional)", () => {
  test("off when unset: never blocks", () => {
    assert.equal(W.turnstileOn({}), false);
    assert.equal(W.turnstileSiteKey({}), "");
  });
  test("accepts production names and SITE_KEY / SECRET_KEY aliases", () => {
    assert.equal(W.turnstileOn({ TURNSTILE_SITEKEY: "site", TURNSTILE_SECRET: "sec" }), true);
    assert.equal(W.turnstileSiteKey({ TURNSTILE_SITEKEY: "site", TURNSTILE_SECRET: "sec" }), "site");
    assert.equal(W.turnstileOn({ TURNSTILE_SITE_KEY: "site2", TURNSTILE_SECRET_KEY: "sec2" }), true);
    assert.equal(W.turnstileSiteKey({ TURNSTILE_SITE_KEY: "site2" }), "site2");
    assert.equal(W.turnstileSecretKey({ TURNSTILE_SECRET_KEY: "sec2" }), "sec2");
    // Prefer the existing production names when both are set.
    assert.equal(W.turnstileSiteKey({ TURNSTILE_SITEKEY: "prod", TURNSTILE_SITE_KEY: "alias" }), "prod");
  });
  test("verifyTurnstile is a no-op success when keys are unset", async () => {
    assert.equal(await W.verifyTurnstile({}, null, "1.2.3.4"), true);
    assert.equal(await W.verifyTurnstile({}, "", "1.2.3.4"), true);
  });
});
