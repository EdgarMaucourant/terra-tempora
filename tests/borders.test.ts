import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { coarsen, readShapes, writeSources, writeWindow } from "../scripts/border-files.mjs";
import { banded, encodeRing, inRing, sphereArea } from "../scripts/geometry.mjs";

const square = (x: number, y: number, size: number) => [[x, y], [x, y + size], [x + size, y + size], [x + size, y], [x, y]];

test("a degree square on the equator is about 12,400 km²", () => {
  expect(sphereArea(square(0, 0, 1))).toBeCloseTo(12_364, -2);
});

test("rings are stored as steps of 0.01°", () => {
  expect(encodeRing(square(10, 20, 1))).toEqual([1000, 2000, 0, 100, 100, 0, 0, -100]);
});

test("a spike left by two merged pieces is dropped", () => {
  const spike = [[0, 0], [0, 1], [0.5, 1], [0.5, 1.4], [0.5, 1], [1, 1], [1, 0], [0, 0]];
  expect(encodeRing(spike)).not.toContain(40);
});

test("points in and out of a ring", () => {
  expect(inRing([0.5, 0.5], square(0, 0, 1))).toBe(true);
  expect(inRing([1.5, 0.5], square(0, 0, 1))).toBe(false);
});

test("very wide land is cut into bands", () => {
  expect(banded(square(0, 0, 20))).toHaveLength(1);
  expect(banded([[1, 0], [1, 10], [89, 10], [89, 0], [1, 0]])).toHaveLength(3);
});

test("shapes are the same once written and read back, each once", () => {
  const dir = mkdtempSync(join(tmpdir(), "borders-"));
  try {
    const ring = encodeRing(square(0, 0, 10));
    const hole = encodeRing(square(2, 2, 1));
    const shapes = [
      { id: 1, name: "Outer", from: 1900, to: 1950, rings: [ring], holes: [[hole]], source: { title: "A" } },
      { id: 2, name: "Inner", from: 1900, to: 1950, rings: [hole], source: { title: "A" } },
    ];
    // Both shapes stand in both windows.
    const windows = [{ from: 1900, to: 1919 }, { from: 1920, to: 1950 }].map((w) => {
      const sources = writeSources(dir, w, shapes);
      return { ...w, file: writeWindow(dir, w, sources.shapes).file, sources: sources.file };
    });
    expect(readShapes(dir, { from: 1900, to: 2026, windows })).toEqual(shapes);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("the coarse copy never loses a small ring", () => {
  const island = encodeRing(square(0, 0, 0.05));
  const [shape] = coarsen([{ rings: [island] }]);
  expect(shape.rings[0].length).toBeGreaterThanOrEqual(6);
});
