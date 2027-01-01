import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { siteJson } from "../src/siteFile";

const answers = vi.fn<() => Promise<Response>>();
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", answers);
  vi.stubGlobal("window", new EventTarget());
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  answers.mockReset();
});

const good = async () => Response.json({ ok: true });
const broken = async () => Promise.reject(new TypeError("Failed to fetch"));

test("a download that fails is tried again", async () => {
  answers.mockImplementationOnce(broken).mockImplementationOnce(async () => new Response("", { status: 503 })).mockImplementation(good);
  const file = siteJson("x.json");
  await vi.runAllTimersAsync();
  expect(await file).toEqual({ ok: true });
  expect(answers).toHaveBeenCalledTimes(3);
});

test("a file cut short is tried again", async () => {
  answers.mockImplementationOnce(async () => new Response('{"ok":')).mockImplementation(good);
  const file = siteJson("x.json");
  await vi.runAllTimersAsync();
  expect(await file).toEqual({ ok: true });
});

test("a file that is gone is not asked for again", async () => {
  answers.mockImplementation(async () => new Response("", { status: 404 }));
  await expect(siteJson("x.json")).rejects.toMatchObject({ status: 404 });
  expect(answers).toHaveBeenCalledTimes(1);
});

test("it gives up after four tries", async () => {
  answers.mockImplementation(broken);
  const file = expect(siteJson("x.json")).rejects.toThrow("Failed to fetch");
  await vi.runAllTimersAsync();
  await file;
  expect(answers).toHaveBeenCalledTimes(4);
});

test("the connection coming back cuts the wait short", async () => {
  answers.mockImplementationOnce(broken).mockImplementation(good);
  const file = siteJson("x.json");
  await vi.advanceTimersByTimeAsync(10);
  window.dispatchEvent(new Event("online"));
  expect(await file).toEqual({ ok: true });
});
