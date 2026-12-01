import assert from "node:assert/strict";
import { test } from "node:test";

import { H, SAND_CHARS, W } from "../src/layout.ts";
import { World, rowText } from "../src/world.ts";

const DT = 1 / 20;
const run = (world: World, seconds: number) => {
  for (let t = 0; t < seconds; t += DT) world.step(DT);
};
const settle = (world: World, max = 20) => {
  let t = 0;
  for (; t < max && world.moving; t += DT) world.step(DT);
  return t;
};
const picture = (world: World) => Array.from({ length: H }, (_, y) => rowText(world, y)).join("\n");
/** The per-column grain counts the platform relies on agree with the grid. */
const columnsAgree = (world: World) => {
  const w = world as unknown as { columnGrains: number[] };
  for (let x = 0; x < W; x += 1) {
    let n = 0;
    for (let y = 0; y < H; y += 1) if (SAND_CHARS.includes(rowText(world, y)[x])) n += 1;
    assert.equal(w.columnGrains[x], n, `column ${x}`);
  }
};
const sand = (world: World) => {
  let n = 0;
  for (const row of world.rows) for (const p of row) if (SAND_CHARS.includes(String.fromCharCode(p))) n += 1;
  return n;
};

test("a grain falls onto the level platform, bounces and stays", () => {
  const world = new World();
  world.drop();
  assert.ok(settle(world) < 3);
  assert.match(rowText(world, 9), /^\.+[d-k]\.+$/);
});

test("tilted, a grain rolls to the edge and drops to the bottom", () => {
  const world = new World();
  world.turn(-3);
  run(world, 0.5);
  world.drop();
  assert.ok(settle(world) < 8, picture(world));
  // Left end down 30°, off the screen: the grain lies on the bottom row, left of the ball.
  assert.match(rowText(world, H - 1).slice(0, 30), /[d-k]/, picture(world));
});

test("no grain is lost through a full turn and back", () => {
  const world = new World();
  for (let i = 0; i < 200; i += 1) {
    world.drop();
    run(world, 0.06);
  }
  settle(world);
  assert.equal(sand(world), world.grains, picture(world));
  console.log(picture(world) + "\n");
  for (const clicks of [-9, 9, 9, -9]) {
    world.turn(clicks);
    settle(world);
    console.log(picture(world) + "\n");
    assert.equal(sand(world), world.grains, picture(world));
    columnsAgree(world);
  }
});

test("a fast turn sweeps through a heap without losing or splitting it", () => {
  const world = new World();
  for (let i = 0; i < 300; i += 1) {
    world.drop();
    world.step(0.04);
  }
  for (const clicks of [-9, 18, -18, 9]) {
    world.turn(clicks);
    for (let s = 0; s < 40; s += 1) world.step(0.05);
    columnsAgree(world);
  }
  settle(world);
  assert.equal(sand(world), world.grains);
});

test("platform cells match the angle", () => {
  const world = new World();
  world.turn(9);
  settle(world);
  assert.equal(W, 72);
  // Vertical: one column, the whole height.
  for (let y = 0; y < H; y += 1) assert.equal(rowText(world, y).split("P").length - 1, 1, picture(world));
});
