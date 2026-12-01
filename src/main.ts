/**
 * Sand Tilt: coloured sand on a platform that tilts on a ball.
 *
 * Start drops a grain from the top; the wheel tilts the platform; the sand rolls and pours to the low side and piles
 * against the screen's edge. OK clears the platform, Back quits.
 *
 * The loop runs only while something moves: each pass steps the world by the time that passed and, when a pixel
 * changed, sends the whole front screen as one picture. One draw request is in flight at a time; the next step runs
 * while it is (the firmware draws in its own thread). With nothing moving the loop ends, and input starts it again.
 */

import { device } from "@shared/device";
import { loadValues } from "@shared/settings";

import manifest from "./appmeta/manifest.json";
import { controls, stats } from "./back.ts";
import { Frame, changed } from "./frame.ts";
import { World } from "./world.ts";

const APP = manifest.id;

/** The longest step, s: after a stall the world catches up in steps no grain can tunnel through. */
const MAX_STEP = 0.05;

/** Wait between steps that changed no pixel, ms: grains still gather speed below a pixel. */
const QUIET_MS = 10;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function main(): void {
  const world = new World();
  const frame = new Frame(APP);
  let running = true;
  let looping = false;
  let measure = false;

  const report = (err: unknown) => console.error(`${APP}: ${err instanceof Error ? err.message : String(err)}`);

  // Measurements over the last second: frames, the time between them while the loop runs (idle time left out), and the
  // time spent in the step, in building the body and in drawing.
  let frames = 0;
  let framedMs = 0;
  let intervals = 0;
  let lastSent = 0;
  let stepMs = 0;
  let buildMs = 0;
  let drawMs = 0;
  let windowStart = Date.now();
  let statsBusy = false;

  function showStats(now: number): void {
    if (!measure || statsBusy || now - windowStart < 1000) return;
    const per = (ms: number) => (frames ? Math.round(ms / frames) : 0);
    const spent = world.spent;
    const text =
      `${framedMs ? Math.round((1000 * intervals) / framedMs) : 0}fps s${per(stepMs)} b${per(buildMs)} d${per(drawMs)} ${world.grains}g ` +
      `t${per(spent.turn)} g${per(spent.grains)} n${spent.awake}`;
    spent.turn = 0;
    spent.grains = 0;
    spent.awake = 0;
    frames = 0;
    framedMs = 0;
    intervals = 0;
    stepMs = 0;
    buildMs = 0;
    drawMs = 0;
    windowStart = now;
    statsBusy = true;
    void device
      .DisplayDraw({ application_name: APP, elements: stats(text) })
      .catch(report)
      .then(() => {
        statsBusy = false;
      });
  }

  async function loop(): Promise<void> {
    looping = true;
    let last = Date.now();
    let pending: Promise<void> | null = null;
    let sentAt = 0;
    try {
      while (running) {
        const now = Date.now();
        const dt = Math.min(MAX_STEP, (now - last) / 1000);
        last = now;
        world.step(dt, measure);
        const stepped = Date.now();
        stepMs += stepped - now;
        if (pending) {
          await pending;
          pending = null;
          drawMs += Date.now() - sentAt;
        }
        if (changed(world)) {
          const before = Date.now();
          const body = frame.body(world);
          sentAt = Date.now();
          buildMs += sentAt - before;
          // Frames sent back to back count towards the rate; the first after a pause does not.
          if (lastSent > 0) {
            framedMs += sentAt - lastSent;
            intervals += 1;
          }
          lastSent = sentAt;
          pending = device.DrawRaw(body);
          frames += 1;
        } else if (!world.moving) {
          break;
        } else {
          await sleep(QUIET_MS);
        }
        showStats(Date.now());
      }
      if (pending) await pending;
    } finally {
      looping = false;
      lastSent = 0;
    }
  }

  function kick(): void {
    if (running && !looping) void loop().catch(report);
  }

  void device.DisplayDraw({ application_name: APP, elements: controls() }).catch(report);
  void loadValues().then((values) => {
    measure = values?.measure === true;
  });
  kick();

  const unbind = listen("input", (event) => {
    if (!running) return;
    if (event.key === "encoder") {
      // Counterclockwise lowers the left end, clockwise the right.
      world.turn(event.delta);
      kick();
    } else if (event.key === "start") {
      if (event.action === "press" || event.action === "repeat") {
        world.drop();
        kick();
      }
    } else if (event.key === "ok") {
      if (event.action === "press") {
        world.reset();
        kick();
      }
    } else if (event.key === "back" && event.action === "short") {
      running = false;
      // Not detached from inside the handler itself: with nothing else left the unbind stops the app on the spot.
      setTimeout(unbind, 0);
    }
  });
}

main();
