import { afterEach, beforeEach, expect, test, vi } from "vitest";
import worker from "../worker/index.js";

const SITE = "https://site.test";
const allow = { limit: async () => ({ success: true }) };
const refuse = { limit: async () => ({ success: false }) };

/** What GitHub received; `recent` is when the hundredth latest report was filed. */
let filed: { title: string; body: string; labels: string[] }[] = [];
let recent: string | undefined;

beforeEach(() => {
  filed = [];
  recent = undefined;
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit = {}) => {
    if (init.method !== "POST") return Response.json(recent ? [{ created_at: recent }] : []);
    filed.push(JSON.parse(String(init.body)));
    return Response.json({ number: 7, html_url: "https://github.com/a/b/issues/7" }, { status: 201 });
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const settings = { GITHUB_TOKEN: "test", GITHUB_REPO: "a/b", FEEDBACK_LIMIT: allow, ALL_FEEDBACK_LIMIT: allow };

function post(path: string, body: unknown, env: object = settings, headers: Record<string, string> = {}): Promise<Response> {
  const request = new Request(SITE + path, {
    method: "POST",
    body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { "CF-Connecting-IP": "192.0.2.1", Origin: SITE, ...headers },
  });
  return worker.fetch(request, env);
}
const report = { type: "error", message: "This border looks wrong in 1900." };

test("a report becomes an issue", async () => {
  expect((await post("/api/feedback", report)).status).toBe(201);
  expect(filed).toHaveLength(1);
  expect(filed[0].labels).toContain("feedback");
});

test("a report can't mention people or hide markup", async () => {
  await post("/api/feedback", { ...report, message: "Hello @someone, <img src=x> [click](https://bad.test)" });
  expect(filed[0].body).not.toMatch(/@someone|<img|[^\\]\[click\]\(/);
});

test("reports from other sites, bots and floods are refused", async () => {
  expect((await post("/api/feedback", report, settings, { Origin: "https://other.test" })).status).toBe(403);
  expect((await post("/api/feedback", report, { ...settings, FEEDBACK_LIMIT: refuse })).status).toBe(429);
  expect((await post("/api/feedback", report, { ...settings, ALL_FEEDBACK_LIMIT: refuse })).status).toBe(429);
  await post("/api/feedback", { ...report, website: "filled by a bot" });
  expect(filed).toHaveLength(0);
});

test("a hundred reports a day is the most", async () => {
  recent = new Date(Date.now() - 23 * 3_600_000).toISOString();
  expect((await post("/api/feedback", report)).status).toBe(429);
  recent = new Date(Date.now() - 25 * 3_600_000).toISOString();
  expect((await post("/api/feedback", report)).status).toBe(201);
});

test("bodies that are too large or unreadable are refused", async () => {
  expect((await post("/api/feedback", "x".repeat(20_000))).status).toBe(413);
  expect((await post("/api/feedback", "{")).status).toBe(400);
  expect((await post("/api/feedback", { ...report, message: "no" })).status).toBe(400);
});

test("usage counts keep known events only, with no address", async () => {
  const written: { blobs: string[] }[] = [];
  const env = { EVENTS: { writeDataPoint: (point: { blobs: string[] }) => written.push(point) } };
  const body = { lang: "fr", events: [{ name: "open", subject: "rome" }, { name: "made-up" }, null] };
  expect((await post("/api/track", body, env)).status).toBe(204);
  expect(written.map((p) => p.blobs.slice(0, 2))).toEqual([["open", "rome"]]);
  expect(JSON.stringify(written)).not.toContain("192.0.2.1");
});

test("the counts are closed to anyone not signed in", async () => {
  const env = { ACCESS_TEAM: "team.test", ACCESS_AUD: "aud", STATS_ACCOUNT_ID: "1", STATS_API_TOKEN: "t", STATS_DATASET: "d" };
  for (const token of ["", "a.b.c"]) {
    const request = new Request(`${SITE}/api/stats`, { headers: token ? { "Cf-Access-Jwt-Assertion": token } : {} });
    expect((await worker.fetch(request, env)).status).toBeGreaterThanOrEqual(401);
  }
});
