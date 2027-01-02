// Opens the built site in a real browser and uses it a little: `npm run build`,
// then `npm run smoke`. It needs Chrome, or the path of a Chromium in CHROME.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { preview } from "vite";

const server = await preview({ preview: { port: 4199 }, logLevel: "warn" });
const site = server.resolvedUrls.local[0];
const browser = await chromium.launch({
  ...(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: "chrome" }),
  // The globe drawn without a graphics card.
  args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});

/** Opens a page of the site as a returning visitor, runs the steps, and fails on any error in the page. */
async function check(name, address, steps, phone = false) {
  const context = await browser.newContext({ viewport: { width: 400, height: 640 }, hasTouch: phone, isMobile: phone, locale: "en" });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => localStorage.setItem("terra-tempora:whats-new-off", "1"));
  await page.addInitScript(() => localStorage.setItem("terra-tempora:version-seen", "1.0.0"));
  const started = Date.now();
  await page.goto(site + address, { waitUntil: "commit" });
  await page.waitForFunction(() => "terraTempora" in window && !document.documentElement.hasAttribute("data-loading"), null, { timeout: 90_000 });
  await steps(page, context);
  assert.deepEqual(errors, [], `${name}: errors in the page`);
  await context.close();
  console.log(`ok  ${name} (${((Date.now() - started) / 1000).toFixed(1)} s)`);
}

const text = (page, id) => page.locator(`#${id}`).innerText();
const press = (page, id) => page.evaluate((name) => document.getElementById(name).click(), id);

try {
  await check("the home page opens on today's world", "", async (page) => {
    assert.match(await text(page, "year-number"), /^20\d\d$/);
    assert.equal(await page.locator("#hint").isHidden(), true, "borders are drawn");
    assert.equal(await page.locator("#app[inert], .timeline[inert]").count(), 0, "the page can be used");
  });

  await check("a link opens its civilization and year", "#c=french-west-africa&y=1930", async (page) => {
    assert.equal(await text(page, "civ-title"), "French West Africa");
    assert.equal(await text(page, "year-number"), "1930");
    await press(page, "year-next");
    await page.waitForFunction(() => location.hash.includes("y=1931"));
  });

  await check("the French page, on a phone", "fr.html#y=1900", async (page) => {
    assert.equal(await page.evaluate(() => document.documentElement.lang), "fr");
    assert.equal(await text(page, "year-number"), "1900");
  }, true);

  await check("borders that fail to download can be asked for again", "", async (page, context) => {
    const connection = await context.newCDPSession(page);
    await connection.send("Network.enable");
    await connection.send("Network.setBlockedURLs", { urls: ["*/data/borders-*"] });
    await page.evaluate(() => /** @type {any} */ (window).terraTempora.setYear(1900));
    const again = page.locator("#hint button");
    await again.waitFor({ timeout: 30_000 });
    await connection.send("Network.setBlockedURLs", { urls: [] });
    await again.click();
    await page.locator("#hint").waitFor({ state: "hidden", timeout: 30_000 });
  });
} finally {
  await browser.close();
  await server.close();
}
