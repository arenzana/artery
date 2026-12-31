// That a missing browser ends the tests at once, with word of what to do, and leaves none of the others running.
import assert from "node:assert/strict";
import { test } from "node:test";
import { startBrowsers } from "./lib/browsers.mjs";

test("a browser that can't start is named, and those that did are closed, slow ones too", async () => {
  const closed = [];
  const works = (name, ms) => async () => { await new Promise((done) => setTimeout(done, ms)); return { close: async () => void closed.push(name) }; };
  const missing = async () => { throw new Error("Executable doesn't exist at /somewhere\n a box of advice"); };
  await assert.rejects(startBrowsers(["chromium", "webkit", "firefox"], { chromium: works("chromium", 0), webkit: works("webkit", 60), firefox: missing }), (error) => {
    assert.match(error.message, /^firefox can't start \(Executable doesn't exist at \/somewhere\)\. .*npx playwright-core install chromium firefox webkit$/);
    return true;
  });
  assert.deepEqual(closed.sort(), ["chromium", "webkit"]);
});
