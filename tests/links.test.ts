import { expect, test } from "vitest";
import { hashFor, parseHash, type Route } from "../src/links";

test("a civilization, a year and a pin", () => {
  expect(parseHash("#c=mongol-empire&y=1241&p=107.5,47.9")).toMatchObject({
    civs: ["mongol-empire"],
    multi: false,
    year: 1241,
    pin: [107.5, 47.9],
  });
});

test("old links still open", () => {
  expect(parseHash("#y1241")).toEqual({ year: 1241 });
  expect(parseHash("#y-500").year).toBe(-500);
});

test("nonsense in an address is ignored", () => {
  expect(parseHash("#c=&y=soon&p=500,500")).toMatchObject({ civs: undefined, year: undefined, pin: null });
  expect(parseHash("")).toMatchObject({ civs: undefined, country: undefined, year: undefined });
});

test("every view's link opens that view again", () => {
  const views: Route[] = [
    { travel: true },
    { year: 1950 },
    { country: "france", view: "territory", year: 1900 },
    { country: "france", view: "nationality" },
    { civs: ["rome"], year: -44 },
    { civs: ["rome"], multi: true },
    { civs: ["rome", "carthage"], multi: true, year: -200, pin: [12.5, 41.9] },
  ];
  for (const view of views) expect(parseHash(hashFor(view))).toMatchObject(view);
});
