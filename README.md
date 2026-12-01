# Sand Tilt

A testbed app for the [BUSY Bar](https://busy.bar): rigid-body physics for a few hundred grains on the 72×16 front
screen, and a record of what it took to make JavaScript fast on the bar. Every number here was measured on a stock BUSY
Bar running firmware 1.5.1.

![Sand Tilt: sand pouring off the tilted platform](screenshots/front-2@8x.png)

Drop grains of colored sand with **Start** and tilt the platform with the **Scroll Wheel**, up to 90° each way. The
grains fall, bounce, knock each other aside, roll down the platform and pour off its ends onto the bottom of the screen.
Turn the platform back and it scoops them up; turn it fast and it flings them.

## Install

Download `app.mrlunev.sand_tilt-<version>.tgz` from the
[latest release](https://github.com/mrlunev/busybar-sand-tilt/releases/latest) and install it on a bar connected over USB:

```bash
npx -p @busy-app/cli busy-cli app install app.mrlunev.sand_tilt-0.1.0.tgz
```

Over Wi-Fi add `--addr <bar address>`, and `--password <password>` if the bar has one. The app needs firmware 1.4.1 or
newer (HTTP API 27.15.0).

## Controls

| Control | Action |
| --- | --- |
| Scroll Wheel | Tilts the platform, 10° a click, up to 90° each way |
| Start | Drops a grain; hold it to pour |
| OK | Clears the screen and levels the platform |
| Back | Quits |

The app's settings page in the bar's web interface has one switch, **Show speed**: frames per second and where the time
goes, on the back screen.

## How it works

- **One grid.** The screen with a one-cell solid border, 74×18. A cell holds a grain, the platform, the ball, the border
  or nothing, so whether a grain can move is one read, with no bounds to check.
- **Grains are rigid bodies** with a velocity and a sub-pixel remainder on each axis. A grain falls under gravity,
  bounces when it lands fast and knocks the grain below sideways, slides off ledges (a 45° angle of repose), rolls down
  the platform against friction and hands most of its speed to a grain it runs into. A grain that nothing can move
  sleeps and costs nothing until a cell next to it changes.
- **The platform** turns from -90° to +90° about the top of the ball. Its cells at each whole degree are precomputed.
  Each frame it moves from the old angle's cells to the new one's, column by column up to 45° and row by row beyond,
  and carries the grains it passes ahead of it. Grains with no room ahead pass behind it: that is how it scoops sand off
  the bottom.
- **One picture per frame.** The whole front screen goes to the firmware as one XPM image in one `display/draw`
  request. The loop runs only while something moves.

## Performance

The bar runs app JavaScript in JerryScript on an STM32U595 (Cortex-M33, 160 MHz), with a 128 KiB heap per app. The
first version ran at 8–10 frames per second with 28 grains. The current one keeps 20–21 with 150 grains on the screen.

### What things cost

Measured with probe apps on the bar. JavaScript costs are per iteration of a loop of a few thousand.

| Operation | Cost |
| --- | --- |
| Empty loop iteration | 7.7 µs |
| Reading a local variable | the baseline |
| Reading a number literal | +2 µs |
| Reading a constant of the same module | +3 µs |
| Reading an imported binding | +8 µs |
| Reading a variable of an enclosing function | +9 µs |
| Reading `this.x` on an object with 31 fields | +14 µs |
| Plain array read and write | +11 µs |
| Typed array read and write | +25 µs |
| Free function call | +13 µs |
| Method call | +29 µs |
| `Math.round` | +38 µs |
| `String.fromCharCode.apply` on 72 codes | 0.7 ms from a plain array, 1.2 ms from a typed one |

| Drawing | Cost |
| --- | --- |
| Smallest `display/draw` from the app (one text element) | 25–31 ms |
| Full-screen 72×16 XPM from the app | 28–38 ms (about 9 µs per byte of the request) |
| Full-screen 72×16 XPM from a computer over USB | 14 ms with up to 16 colors, 30 ms with 32 |
| One rectangle element, from a computer | 2.5 ms |
| Elements an app can have on screen | fewer than 200 |

### Changes, in the order they were made

| Change | Before | After |
| --- | --- | --- |
| The whole screen as one XPM picture instead of a rectangle per grain | 2.5 ms per changed grain, under 200 grains | 28–38 ms per frame, any number of grains |
| A palette of 13 colors | 30 ms per frame with 32 colors | 14 ms (drawn from a computer) |
| Rows of the picture built from plain arrays, only the rows that changed | 1.2 ms per row from a typed array | 0.7 ms per row |
| The first physics model rewritten for the engine's budget (about 1500 simple operations a frame) | physics 82 ms a frame with 28 grains, 8–10 fps | 13–22 fps with 114 grains |
| Integer arithmetic only (speeds in 1/64 px/s, ratios as a multiply and a shift); arrays sized to the screen | the bar rebooted, most likely a heap overflow | heap peak 93–95 of 128 KiB under stress |
| The platform carries the grains it passes in one pass per column, each moved once | 200–500 moves in a frame of a fast turn | 15–40 |
| Platform cells precomputed at build time (`tools/make-rasters.mjs`) | about 11 ms per new angle | a table lookup |
| Moves and wake-ups written out in the hot loops, no calls | 800–1000 calls in a frame of a fast turn | about 350 |
| The platform's sweep in one method with its state in locals | about 100 ms a frame of a fast turn | 23–43 ms |
| Module constants and imports copied into locals in the hot functions | bench 5368–5375 ms | bench 4270–4278 ms (−20 %) |

The bench is the same physics run with a fixed step (see [Bench](#bench)). Phase by phase:

| Phase | Before | After |
| --- | --- | --- |
| Drop 150 grains | 1547–1550 ms | 1238–1243 ms |
| Settle | 266–270 ms | 222–223 ms |
| Turn to -90° | 1230–1234 ms | 973 ms |
| Turn to +90° | 1688–1692 ms | 1328 ms |
| Back to 0° | 633 ms | 508–512 ms |

### Frame rate now

Counted over the time the loop runs, pauses left out, with 150 grains:

| Scene | Frames per second |
| --- | --- |
| Grains landing, a heap settling | 20–21 |
| Sand pouring down the platform | 15–18 |
| The first half second of a fast turn through a heap | 7–10 |

The ceiling is the drawing: a full-screen picture costs the bar 28–38 ms whatever the app does, which caps the frame
rate at about 25.

### What did not help

- **Drawing only the rows that changed.** A 72×4 band costs 30 ms against 38 ms for the whole screen, and four bands in
  one request 45 ms.
- **Several draw requests in flight.** Two or three at once give 25–27 ms a frame against 28 ms for one: the cost is the
  processor's work, not waiting.
- **Short names and minification.** JerryScript compiles the source to bytecode once, at launch: a local variable
  becomes a stack slot and a property name an interned string, so the length of a name costs nothing at run time.
  `busy-cli build` minifies anyway.

## Bench

`bench/main.ts` runs the same simulation with a fixed step and a fixed random seed, times each phase, and shows the
results on the back screen. It builds as an app of its own, so the game is not touched:

```bash
npm run bench
npx busy-cli app install dist/app.mrlunev.sand_tilt_bench.tgz
```

Start **Sand Tilt Bench** from the bar's APPS menu and read the back screen after about 15 seconds.

## Source

| Path | What it is |
| --- | --- |
| `src/main.ts` | The frame loop, the buttons, the speed line |
| `src/world.ts` | The physics: grid, grains, platform |
| `src/frame.ts` | The front screen as one XPM picture, in the body of a draw request |
| `src/layout.ts` | Screen geometry, the ball, the palette |
| `src/back.ts` | The back screen |
| `src/rasters.ts` | The platform's cells at each whole degree, generated by `tools/make-rasters.mjs` |
| `shared/device.ts` | A thin `fetch` client for the bar's API |
| `test/world.test.ts` | Physics tests: no grain lost, none passed through, counts consistent |
| `bench/main.ts`, `tools/bench.mjs` | The bench and its build |

## Development

Node.js 24.

```bash
npm ci
npm run typecheck
npm test
npm run build      # dist/app.mrlunev.sand_tilt.tgz
npm run rasters    # after changing the platform's geometry
```

Releases are built by GitHub Actions: a tag equal to the version in `src/appmeta/manifest.json` attaches
`app.mrlunev.sand_tilt-<version>.tgz` to the release.

## License

MIT, see [LICENSE](LICENSE).
