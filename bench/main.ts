/**
 * Sand Tilt's physics benchmark, to run on a BUSY Bar: the same drops and turns with a fixed step, timed per phase,
 * the results on the back screen. Nothing is drawn on the front, so only the physics is measured. The world's random
 * colours come from a fixed seed, so two builds run exactly the same simulation.
 *
 * Build with `node tools/bench.mjs`, install `dist/app.mrlunev.sand_tilt_bench.tgz`, start it from the bar's APPS
 * menu, and read the back screen after about 15 seconds.
 */

import manifest from "./appmeta/manifest.json";
import { World } from "./world.ts";

const STEP = 0.04;
const world = new World();
const lines: string[] = [];
let total = 0;

function phase(name: string, steps: number, each?: () => void): void {
  const started = Date.now();
  for (let i = 0; i < steps; i += 1) {
    if (each) each();
    world.step(STEP);
  }
  const ms = Date.now() - started;
  total += ms;
  lines.push(`${name} ${ms} ms`);
}

function main(): void {
  phase("drop 150", 150, () => world.drop());
  phase("settle", 60);
  world.turn(-9);
  phase("to -90", 40);
  world.turn(18);
  phase("to +90", 40);
  world.turn(-9);
  phase("back to 0", 40);
  lines.push(`total ${total} ms, ${world.grains} grains`);
  console.log(`bench: ${lines.join("; ")}`);

  const elements = lines.map((text, i) => ({
    id: `line${i}`,
    type: "text",
    display: "back",
    x: 0,
    y: i * 10 - 1,
    text,
    font: "small",
    color: "#FFFFFFFF",
  }));
  void fetch("http://localhost/api/display/draw", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ application_name: manifest.id, elements }),
  })
    .then((response) => response.text())
    // Keeps the app open for a minute, so the results stay on the screen.
    .then(() => setTimeout(() => {}, 60000));
}

main();
