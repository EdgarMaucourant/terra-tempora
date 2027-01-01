import { expect, test } from "vitest";
import { TODAY_COLOURS } from "../src/colors";
import type { Polity } from "../src/data";
import { HomeColours } from "../src/homeColours";

const realm = (name: string, lon: number, more: Partial<Polity> = {}) =>
  ({ name, from: 1900, to: 1950, area: 100, label: [lon, 0], ...more }) as Polity;

test("the build's colours come first, and stay", () => {
  const colours = new HomeColours({ France: 3 });
  colours.give([realm("France", 0)]);
  colours.show([realm("France", 0)]);
  expect(colours.shown.get("France")).toBe(TODAY_COLOURS[3]);
  expect(colours.give([realm("France", 0)])).toBe(false);
});

test("neighbours the build gave no colour get different ones", () => {
  const colours = new HomeColours();
  const shapes = ["A", "B", "C", "D"].map((name, i) => realm(name, i));
  colours.give(shapes);
  colours.show(shapes);
  expect(new Set(colours.shown.values()).size).toBe(4);
});

test("a group's members share its colour", () => {
  const colours = new HomeColours({ "French West Africa": 1 });
  const shapes = [realm("French Sudan", 0, { groups: ["French West Africa"] })];
  colours.give(shapes);
  colours.show(shapes);
  expect([...colours.shown]).toEqual([["French West Africa", TODAY_COLOURS[1]]]);
});
