import { defineConfig } from "vitest/config";

// The unit tests (npm test). They need no browser; tests/smoke.mjs opens the
// built site in one.
export default defineConfig({
  test: { include: ["tests/*.test.ts"] },
  // Only Cloudflare has this module: the tests get a stand-in.
  resolve: { alias: { "cloudflare:email": new URL("tests/email-stub.ts", import.meta.url).pathname } },
});
