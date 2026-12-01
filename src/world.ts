/**
 * The sand's physics, on the screen's own grid: one grain is one pixel, a rigid body with a velocity. The platform,
 * the ball and the screen's edges are colliders.
 *
 * The platform turns from -90° to +90° about the top of the ball; past a few degrees its ends leave the screen, and
 * the sand pours off them onto the bottom of the screen. As it turns it sweeps through the sand: in each column (each
 * row, when it is steeper than 45°) it moves from its old cell to its new one, and the grains on the way are pushed
 * ahead of it, the whole row of them, taking on its speed. Where sand packed against the bottom leaves no room
 * ahead, the grain passes to the platform's other side: a platform coming back into the frame scoops up the sand in
 * its way, and a quick turn flings it. However fast it turns, it cannot pass through a grain.
 *
 * Each step a grain:
 * - falls under gravity; landing fast, it bounces back up with some of its speed and knocks the grain it landed on
 *   sideways;
 * - resting on something, slides down off a ledge (sand's 45° angle of repose), or, on the platform, rolls along its
 *   slope against friction;
 * - rolling into another grain, hands it most of its speed, like balls on a table;
 * - sleeps once nothing can move it. A grain wakes when a cell next to it empties, when it is hit, or when the
 *   platform moves through or near it.
 *
 * Budget, from probes on the bar (28.11, firmware 1.5.1): JavaScript runs about 3 µs per bytecode instruction, and
 * every arithmetic result with a fraction is a number allocated on the heap, at about 0.9 µs a byte, in a heap of
 * 128 KiB. So only awake grains cost anything, the hot loop does integer arithmetic only (speeds in 1/64 px/s, time
 * in ms, ratios as a multiply and a shift), and the state is sized for the screen: plain arrays where the hot loop
 * reads (faster on the bar), typed arrays where it does not (four times denser). The grid has a border of solid cells
 * around the screen, so finding whether a cell is free is one read, with no bounds to check.
 */

import { BALL, BALL_LEFT, BALL_TOP, EMPTY, H, PLATFORM, SAND_CHARS, W } from "./layout.ts";
import { NONE_CHAR, OFFSET, SHALLOW_RASTERS, STEEP_RASTERS } from "./rasters.ts";

/** The grid: the screen with a one-cell solid border. */
const GW = W + 2;
const GH = H + 2;
const CELLS = GW * GH;
/** A grid cell holds a grain's id + 1, or one of these. */
const FREE = 0;
const SOLID = -1;
const PLAT = -2;

/** Most grains: about as many as fit on the screen beside the platform with room to move. */
const MAX_GRAINS = 640;

/** The pivot, in screen coordinates (a cell spans x..x+1): between columns 35 and 36, mid-row 10. The platform's
 * cells at each angle come from tools/make-rasters.mjs, which uses the same pivot. */
const PIVOT_X = 36;
const PIVOT_Y = 10.5;

/** Degrees per wheel click, the most the platform turns, and how fast it turns, degrees/s. */
export const CLICK_DEGREES = 10;
const MAX_ANGLE = 90;
const TURN_SPEED = 450;

/** Speeds are kept in 1/64 px/s, so that speed × ms is travel in 1/64000 px: integers all the way. */
const V = 64;
const CELL = V * 1000;
/** Gravity, px/s²: a grain falls the 10 rows to the level platform in about 0.35 s. */
const GRAVITY = 165;
const MAX_SPEED = 90 * V;
/** A grain landing faster than this bounces. */
const BOUNCE_MIN = 18 * V;
/**
 * Ratios, out of 256: the speed a bounce keeps; the share of a landing's speed knocked into the grain below; the
 * share of its speed a rolling grain hands the grain it runs into, and what it keeps, backwards; off a wall.
 */
const RESTITUTION = 115;
const KNOCK = 90;
const HAND_OVER = 205;
const REBOUND = 51;
const WALL = 58;
/** Rolling down the platform: acceleration per unit of sin θ × cos θ of its angle, and friction, px/s². */
const ROLL = 300;
const FRICTION_PLATFORM = 12;
const FRICTION_SAND = 45;
/** Speed a grain leaves a ledge with. */
const SLIDE = 10 * V;

/** The platform's rasters: a row per column up to 45°, a column per row beyond; NONE where it does not reach. */
const NONE = 127;
const SHALLOW = 45;

const EMPTY_CODE = EMPTY.charCodeAt(0);
const PLATFORM_CODE = PLATFORM.charCodeAt(0);

const filled = (n: number, value: number): number[] => {
  const a: number[] = [];
  for (let i = 0; i < n; i += 1) a.push(value);
  return a;
};

export class World {
  /** The screen as palette character codes, one array per row; the frame reads them. */
  readonly rows: number[][] = [];
  /** Rows changed since the frame last took them. */
  readonly dirtyRows = filled(H, 1);

  /** The grid, and each cell's screen row and column (-1 on the border). */
  private readonly grid = filled(CELLS, FREE);
  private readonly rowOf = filled(CELLS, -1);
  private readonly colOf = filled(CELLS, -1);
  /** What a cell holds without the platform (the border, the ball) and how it looks. */
  private readonly bare = new Int8Array(CELLS);
  private readonly bareCode = new Uint8Array(CELLS).fill(EMPTY_CODE);

  /** Per grain: grid cell, velocity, sub-cell travel, colour, and whether it is awake. */
  private readonly pos = filled(MAX_GRAINS, 0);
  private readonly vx = filled(MAX_GRAINS, 0);
  private readonly vy = filled(MAX_GRAINS, 0);
  private readonly rx = filled(MAX_GRAINS, 0);
  private readonly ry = filled(MAX_GRAINS, 0);
  private readonly code = filled(MAX_GRAINS, 0);
  private readonly awake = filled(MAX_GRAINS, 0);

  /** Awake grains: this step's and the next step's, and this step's bottom-up. */
  private active = filled(MAX_GRAINS, 0);
  private next = filled(MAX_GRAINS, 0);
  private nextCount = 0;
  private readonly order = filled(MAX_GRAINS, 0);
  private readonly rowStart = filled(GH + 1, 0);
  /** Grains the platform is carrying along one column or row: those it passed and those they displace. */
  private readonly carry = filled(2 * W, 0);
  /** Grains in each column, so the platform passes through empty ones without looking at their cells. */
  private readonly columnGrains = filled(W, 0);

  /** The platform: its angle, the wheel's, and the whole-degree angle drawn on the grid. */
  private angle = 0;
  private target = 0;
  private drawn = 0;
  private readonly stamp = new Uint8Array(CELLS);
  /** The platform has moved since it last stood still: grains on it are woken once it stops. */
  private turned = false;
  /** The step's length, ms, for the speed the platform gives the grains it pushes. */
  private stepMs = 20;

  /** Grains in the world. */
  grains = 0;
  private steps = 0;
  private seed = 0x2545f491;

  /** Time spent in each part of the step, ms, and the most grains awake, while measuring. */
  readonly spent = { turn: 0, grains: 0, awake: 0 };

  constructor() {
    for (let y = 0; y < H; y += 1) this.rows.push(filled(W, EMPTY_CODE));
    for (let i = 0; i < CELLS; i += 1) {
      const gx = i % GW;
      const gy = (i - gx) / GW;
      if (gx === 0 || gy === 0 || gx === GW - 1 || gy === GH - 1) this.bare[i] = SOLID;
      else {
        this.rowOf[i] = gy - 1;
        this.colOf[i] = gx - 1;
      }
    }
    for (let r = 0; r < BALL.length; r += 1) {
      for (let c = 0; c < BALL[r].length; c += 1) {
        const ch = BALL[r].charCodeAt(c);
        if (ch === EMPTY_CODE) continue;
        const i = cellAt(BALL_LEFT + c, BALL_TOP + r);
        this.bare[i] = SOLID;
        this.bareCode[i] = ch;
      }
    }
    this.reset();
  }

  /** Empties the screen and levels the platform. */
  reset(): void {
    this.grains = 0;
    this.nextCount = 0;
    this.angle = 0;
    this.target = 0;
    this.drawn = 0;
    this.turned = false;
    for (let g = 0; g < MAX_GRAINS; g += 1) this.awake[g] = 0;
    for (let x = 0; x < W; x += 1) this.columnGrains[x] = 0;
    for (let i = 0; i < CELLS; i += 1) {
      this.grid[i] = this.bare[i];
      const r = this.rowOf[i];
      if (r >= 0) this.rows[r][this.colOf[i]] = this.bareCode[i];
    }
    const level = this.rowsAt(0);
    for (let x = 0; x < W; x += 1) this.place(cellAt(x, rowIn(level + x)));
    this.dirtyRows.fill(1);
  }

  /** Whether anything still moves: grains awake or the platform turning. */
  get moving(): boolean {
    return this.nextCount > 0 || this.angle !== this.target || this.turned;
  }

  /** The wheel: each click turns the platform CLICK_DEGREES; negative lowers the left end. */
  turn(clicks: number): void {
    let target = this.target + clicks * CLICK_DEGREES;
    if (target > MAX_ANGLE) target = MAX_ANGLE;
    if (target < -MAX_ANGLE) target = -MAX_ANGLE;
    this.target = target;
  }

  /** Drops a grain of a random colour from the top centre, or the nearest free cell of the top row. */
  drop(): boolean {
    if (this.grains >= MAX_GRAINS) return false;
    const centre = this.grains & 1 ? 36 : 35;
    for (let d = 0; d < 2 * W; d += 1) {
      const x = d & 1 ? centre + ((d + 1) >> 1) : centre - (d >> 1);
      if (x < 0 || x >= W) continue;
      const i = cellAt(x, 0);
      if (this.grid[i] !== FREE) continue;
      const g = this.grains;
      this.grains += 1;
      this.pos[g] = i;
      this.vx[g] = 0;
      this.vy[g] = 0;
      this.rx[g] = 0;
      this.ry[g] = 0;
      this.code[g] = SAND_CHARS.charCodeAt(this.random() % SAND_CHARS.length);
      this.grid[i] = g + 1;
      this.columnGrains[x] += 1;
      this.rows[0][x] = this.code[g];
      this.dirtyRows[0] = 1;
      this.wake(g);
      return true;
    }
    return false;
  }

  /** Advances the world by dt seconds. */
  step(dt: number, measure = false): void {
    this.steps += 1;
    let ms = (dt * 1000 + 0.5) | 0;
    if (ms < 1) ms = 1;
    if (ms > 50) ms = 50;
    this.stepMs = ms;
    const t0 = measure ? Date.now() : 0;
    if (this.angle !== this.target || this.turned) this.turnPlatform(ms);
    const t1 = measure ? Date.now() : 0;
    if (this.nextCount > 0) this.moveGrains(ms);
    if (measure) {
      this.spent.turn += t1 - t0;
      this.spent.grains += Date.now() - t1;
    }
  }

  // ---- grains -------------------------------------------------------------------------------------------------------

  private moveGrains(ms: number): void {
    // Constants in locals: on the bar a local is a register, a module constant costs 3 µs more a read, an import 8.
    const kGw = GW;
    const kGh = GH;
    const kFree = FREE;
    const kPlat = PLAT;
    const kCell = CELL;
    const kMaxSpeed = MAX_SPEED;
    const kBounceMin = BOUNCE_MIN;
    const kKnock = KNOCK;
    const kRestitution = RESTITUTION;
    const kHandOver = HAND_OVER;
    const kRebound = REBOUND;
    const kWall = WALL;
    const kSlide = SLIDE;
    const kEmptyCode = EMPTY_CODE;
    // This step's grains: the ones the last step left awake and those woken since.
    const active = this.next;
    const next = this.active;
    this.next = next;
    this.active = active;
    const count = this.nextCount;
    if (count > this.spent.awake) this.spent.awake = count;

    // Bottom-up, by a counting sort on the grid row, so a column falls together.
    const order = this.order;
    const rowStart = this.rowStart;
    const pos = this.pos;
    const rowOf = this.rowOf;
    for (let r = 0; r <= kGh; r += 1) rowStart[r] = 0;
    for (let i = 0; i < count; i += 1) rowStart[rowOf[pos[active[i]]] + 1] += 1;
    for (let r = 0; r < kGh; r += 1) rowStart[r + 1] += rowStart[r];
    for (let i = 0; i < count; i += 1) {
      const g = active[i];
      const r = rowOf[pos[g]];
      order[rowStart[r]] = g;
      rowStart[r] += 1;
    }

    // The step's constants and the state, in locals: the loop below calls nothing and does integer arithmetic
    // only. Moves are written out where they happen; `nc` counts the next step's grains.
    const grid = this.grid;
    const vxs = this.vx;
    const vys = this.vy;
    const rxs = this.rx;
    const rys = this.ry;
    const awake = this.awake;
    const colOf = this.colOf;
    const rows = this.rows;
    const dirty = this.dirtyRows;
    const codes = this.code;
    const columnGrains = this.columnGrains;
    let nc = 0;
    const fall = ((GRAVITY * V * ms + 500) / 1000) | 0;
    const brakePlatform = ((FRICTION_PLATFORM * V * ms + 500) / 1000) | 0;
    const brakeSand = ((FRICTION_SAND * V * ms + 500) / 1000) | 0;
    const theta = (this.angle * Math.PI) / 180;
    const pull = ROLL * Math.sin(theta) * Math.cos(theta);
    const rolls = pull > FRICTION_PLATFORM || pull < -FRICTION_PLATFORM;
    const roll = ((pull * V * ms) / 1000) | 0;
    const downhill = this.angle > 0 ? 1 : this.angle < 0 ? -1 : 0;
    const parity = this.steps & 1;

    for (let k = count - 1; k >= 0; k -= 1) {
      const g = order[k];
      const code = codes[g];
      let p = pos[g];
      let vx = vxs[g];
      let vy = vys[g];
      let rx = rxs[g];
      let ry = rys[g];
      let moved = false;

      // Vertical: gravity, a bounce on landing, a slide off a ledge.
      let ledge = 0;
      if (grid[p + kGw] !== kFree && vy >= 0) {
        const first = downhill !== 0 ? downhill : vx > 0 ? 1 : vx < 0 ? -1 : ((g + parity) & 1) === 1 ? 1 : -1;
        if (grid[p + first] === kFree && grid[p + kGw + first] === kFree) ledge = first;
        else if (grid[p - first] === kFree && grid[p + kGw - first] === kFree) ledge = -first;
      }
      if (vy < 0 || ledge !== 0 || grid[p + kGw] === kFree) {
        vy += fall;
        if (vy > kMaxSpeed) vy = kMaxSpeed;
        ry += vy * ms;
        while (ry >= kCell) {
          if (grid[p + kGw] === kFree) {
            {
              const from = p;
              const to = p + kGw;
              grid[from] = kFree;
              grid[to] = g + 1;
              const fr = rowOf[from];
              const tr = rowOf[to];
              const fc = colOf[from];
              const tc = colOf[to];
              rows[fr][fc] = kEmptyCode;
              rows[tr][tc] = code;
              dirty[fr] = 1;
              dirty[tr] = 1;
              // The emptied cell may let the grains above and beside it move.
              let n = grid[from - kGw];
              if (n > 0 && awake[n - 1] === 0) {
                awake[n - 1] = 1;
                next[nc++] = n - 1;
              }
              n = grid[from - kGw - 1];
              if (n > 0 && awake[n - 1] === 0) {
                awake[n - 1] = 1;
                next[nc++] = n - 1;
              }
              n = grid[from - kGw + 1];
              if (n > 0 && awake[n - 1] === 0) {
                awake[n - 1] = 1;
                next[nc++] = n - 1;
              }
              n = grid[from - 1];
              if (n > 0 && awake[n - 1] === 0) {
                awake[n - 1] = 1;
                next[nc++] = n - 1;
              }
              n = grid[from + 1];
              if (n > 0 && awake[n - 1] === 0) {
                awake[n - 1] = 1;
                next[nc++] = n - 1;
              }
            }
            p += kGw;
            ry -= kCell;
            moved = true;
            continue;
          }
          if (ledge !== 0 && grid[p + ledge] === kFree && grid[p + kGw + ledge] === kFree) {
            {
              const from = p;
              const to = p + kGw + ledge;
              grid[from] = kFree;
              grid[to] = g + 1;
              const fr = rowOf[from];
              const tr = rowOf[to];
              const fc = colOf[from];
              const tc = colOf[to];
              rows[fr][fc] = kEmptyCode;
              rows[tr][tc] = code;
              dirty[fr] = 1;
              dirty[tr] = 1;
              if (fc !== tc) {
                columnGrains[fc] -= 1;
                columnGrains[tc] += 1;
              }
              // The emptied cell may let the grains above and beside it move.
              let n = grid[from - kGw];
              if (n > 0 && awake[n - 1] === 0) {
                awake[n - 1] = 1;
                next[nc++] = n - 1;
              }
              n = grid[from - kGw - 1];
              if (n > 0 && awake[n - 1] === 0) {
                awake[n - 1] = 1;
                next[nc++] = n - 1;
              }
              n = grid[from - kGw + 1];
              if (n > 0 && awake[n - 1] === 0) {
                awake[n - 1] = 1;
                next[nc++] = n - 1;
              }
              n = grid[from - 1];
              if (n > 0 && awake[n - 1] === 0) {
                awake[n - 1] = 1;
                next[nc++] = n - 1;
              }
              n = grid[from + 1];
              if (n > 0 && awake[n - 1] === 0) {
                awake[n - 1] = 1;
                next[nc++] = n - 1;
              }
            }
            p += kGw + ledge;
            ry -= kCell;
            moved = true;
            if (vx * ledge < kSlide) vx = ledge * kSlide;
            ledge = 0;
            continue;
          }
          // Landed: fast enough, it bounces and knocks the grain it hit aside.
          if (vy > kBounceMin) {
            const hit = grid[p + kGw];
            if (hit > 0) {
              const h = hit - 1;
              const knock = (vy * kKnock) >> 8;
              vxs[h] += ((g + parity) & 1) === 1 ? knock : -knock;
              if (awake[h] === 0) {
                awake[h] = 1;
                next[nc++] = h;
              }
            }
            vy = -((vy * kRestitution) >> 8);
          } else vy = 0;
          ry = 0;
          break;
        }
        while (ry <= -kCell) {
          if (grid[p - kGw] === kFree) {
            {
              const from = p;
              const to = p - kGw;
              grid[from] = kFree;
              grid[to] = g + 1;
              const fr = rowOf[from];
              const tr = rowOf[to];
              const fc = colOf[from];
              const tc = colOf[to];
              rows[fr][fc] = kEmptyCode;
              rows[tr][tc] = code;
              dirty[fr] = 1;
              dirty[tr] = 1;
              // The emptied cell may let the grains above and beside it move.
              let n = grid[from - kGw];
              if (n > 0 && awake[n - 1] === 0) {
                awake[n - 1] = 1;
                next[nc++] = n - 1;
              }
              n = grid[from - kGw - 1];
              if (n > 0 && awake[n - 1] === 0) {
                awake[n - 1] = 1;
                next[nc++] = n - 1;
              }
              n = grid[from - kGw + 1];
              if (n > 0 && awake[n - 1] === 0) {
                awake[n - 1] = 1;
                next[nc++] = n - 1;
              }
              n = grid[from - 1];
              if (n > 0 && awake[n - 1] === 0) {
                awake[n - 1] = 1;
                next[nc++] = n - 1;
              }
              n = grid[from + 1];
              if (n > 0 && awake[n - 1] === 0) {
                awake[n - 1] = 1;
                next[nc++] = n - 1;
              }
            }
            p -= kGw;
            ry += kCell;
            moved = true;
            continue;
          }
          vy = 0;
          ry = 0;
          break;
        }
      } else {
        vy = 0;
        ry = 0;
      }

      // Horizontal: on the platform its slope pulls; friction brakes whatever rests on something.
      const below = grid[p + kGw];
      if (below !== kFree && vy === 0) {
        let brake = brakeSand;
        if (below === kPlat) {
          brake = brakePlatform;
          if (vx !== 0 || rolls) vx += roll;
        }
        if (vx > brake) vx -= brake;
        else if (vx < -brake) vx += brake;
        else vx = 0;
      }
      if (vx > kMaxSpeed) vx = kMaxSpeed;
      else if (vx < -kMaxSpeed) vx = -kMaxSpeed;
      let blocked = false;
      if (vx !== 0) {
        rx += vx * ms;
        while (rx >= kCell || rx <= -kCell) {
          const d = rx > 0 ? 1 : -1;
          const ahead = grid[p + d];
          if (ahead === kFree) {
            {
              const from = p;
              const to = p + d;
              grid[from] = kFree;
              grid[to] = g + 1;
              const fr = rowOf[from];
              const tr = rowOf[to];
              const fc = colOf[from];
              const tc = colOf[to];
              rows[fr][fc] = kEmptyCode;
              rows[tr][tc] = code;
              dirty[fr] = 1;
              dirty[tr] = 1;
              if (fc !== tc) {
                columnGrains[fc] -= 1;
                columnGrains[tc] += 1;
              }
              // The emptied cell may let the grains above and beside it move.
              let n = grid[from - kGw];
              if (n > 0 && awake[n - 1] === 0) {
                awake[n - 1] = 1;
                next[nc++] = n - 1;
              }
              n = grid[from - kGw - 1];
              if (n > 0 && awake[n - 1] === 0) {
                awake[n - 1] = 1;
                next[nc++] = n - 1;
              }
              n = grid[from - kGw + 1];
              if (n > 0 && awake[n - 1] === 0) {
                awake[n - 1] = 1;
                next[nc++] = n - 1;
              }
              n = grid[from - 1];
              if (n > 0 && awake[n - 1] === 0) {
                awake[n - 1] = 1;
                next[nc++] = n - 1;
              }
              n = grid[from + 1];
              if (n > 0 && awake[n - 1] === 0) {
                awake[n - 1] = 1;
                next[nc++] = n - 1;
              }
            }
            p += d;
            rx -= d * kCell;
            moved = true;
            continue;
          }
          // Into a grain: it takes on most of this one's speed. Into a wall: a weak bounce.
          if (ahead > 0) {
            const h = ahead - 1;
            vxs[h] += (vx * kHandOver) >> 8;
            if (awake[h] === 0) {
              awake[h] = 1;
              next[nc++] = h;
            }
            vx = -((vx * kRebound) >> 8);
          } else vx = -((vx * kWall) >> 8);
          rx = 0;
          blocked = true;
          break;
        }
      }

      pos[g] = p;
      vxs[g] = vx;
      vys[g] = vy;
      rxs[g] = rx;
      rys[g] = ry;

      // Asleep once it rests, with nothing to slide off and no speed it can use.
      if (!moved && vy === 0 && ledge === 0 && grid[p + kGw] !== kFree && (vx === 0 || blocked)) {
        awake[g] = 0;
        vxs[g] = 0;
        rxs[g] = 0;
      } else next[nc++] = g;
    }
    this.nextCount = nc;
  }

  private wake(g: number): void {
    if (this.awake[g] === 1) return;
    this.awake[g] = 1;
    this.next[this.nextCount++] = g;
  }

  /** Wakes the grains above and beside cell i. */
  private wakeAbove(i: number): void {
    const grid = this.grid;
    const awake = this.awake;
    let n = grid[i - GW];
    if (n > 0 && awake[n - 1] === 0) this.wake(n - 1);
    n = grid[i - GW - 1];
    if (n > 0 && awake[n - 1] === 0) this.wake(n - 1);
    n = grid[i - GW + 1];
    if (n > 0 && awake[n - 1] === 0) this.wake(n - 1);
    n = grid[i - 1];
    if (n > 0 && awake[n - 1] === 0) this.wake(n - 1);
    n = grid[i + 1];
    if (n > 0 && awake[n - 1] === 0) this.wake(n - 1);
  }

  // ---- platform -----------------------------------------------------------------------------------------------------

  /** Turns the platform towards the wheel's angle, sweeping the sand in its way. */
  private turnPlatform(ms: number): void {
    const before = this.angle;
    const most = (TURN_SPEED * ms) / 1000;
    let angle = this.target;
    if (angle > before + most) angle = before + most;
    else if (angle < before - most) angle = before - most;
    this.angle = angle;
    const goal = angle < 0 ? -((-angle + 0.5) | 0) : (angle + 0.5) | 0;
    const from = this.drawn;
    if (goal !== from) {
      // Up to ±45° the platform is swept column by column, beyond row by row; crossing 45° it is redrawn there.
      // A step turns at most 22.5°, so it never crosses from one steep side to the other.
      const shallowFrom = from >= -SHALLOW && from <= SHALLOW;
      const shallowGoal = goal >= -SHALLOW && goal <= SHALLOW;
      if (shallowFrom && shallowGoal) this.sweep(from, goal, true);
      else if (!shallowFrom && !shallowGoal) this.sweep(from, goal, false);
      else if (shallowFrom) {
        const edge = goal > 0 ? SHALLOW : -SHALLOW;
        this.sweep(from, edge, true);
        this.switchAt(edge, true);
        this.sweep(edge, goal, false);
      } else {
        const edge = from > 0 ? SHALLOW : -SHALLOW;
        this.sweep(from, edge, false);
        this.switchAt(edge, false);
        this.sweep(edge, goal, true);
      }
      this.drawn = goal;
      this.turned = true;
    }
    // Standing still again: the grains resting on it feel its new slope.
    if (angle === this.target && this.turned) {
      this.turned = false;
      if (this.drawn >= -SHALLOW && this.drawn <= SHALLOW) {
        const a = this.rowsAt(this.drawn);
        for (let x = 0; x < W; x += 1) {
          const y = rowIn(a + x);
          if (y >= 0 && y < H) this.wakeAbove(cellAt(x, y));
        }
      } else {
        const a = this.colsAt(this.drawn);
        for (let y = 0; y < H; y += 1) {
          const x = colIn(a + y);
          if (x >= 0 && x < W) this.wakeAbove(cellAt(x, y));
        }
      }
    }
  }

  /**
   * Sweeps the platform from one whole-degree angle to another: column by column within ±45°, row by row beyond. In
   * each line its cell moves from a to b (NONE: beyond its ends), carrying the grains it passes: they are lifted out
   * and laid down ahead of it, in front of the grains already there, which move on only as far as they must. Each
   * grain moves once, however far the platform went. Where the platform only appears, it pushes the way it turns.
   * Grains with no room ahead go behind it, scooped up, or to the nearest free cell. One method with its state in
   * locals: on the bar a call and its setup cost as much as sweeping a line.
   */
  private sweep(from: number, to: number, column: boolean): void {
    // Constants in locals: on the bar a local is a register, a module constant costs 3 µs more a read, an import 8.
    const kGw = GW;
    const kFree = FREE;
    const kPlat = PLAT;
    const kCell = CELL;
    const kMaxSpeed = MAX_SPEED;
    const kEmptyCode = EMPTY_CODE;
    const kPlatformCode = PLATFORM_CODE;
    const kNone = NONE;
    const kNoneCode = NONE_CODE;
    const kOffset = OFFSET;
    const kPivotX = PIVOT_X;
    const kPivotY = PIVOT_Y;
    const kW = W;
    const kH = H;
    if (from === to) return;
    const table = column ? SHALLOW_RASTERS : STEEP_RASTERS;
    const lines = column ? kW : kH;
    const size = column ? kH : kW;
    const step = column ? kGw : 1;
    const ta = column ? this.rowsAt(from) : this.colsAt(from);
    const tb = column ? this.rowsAt(to) : this.colsAt(to);
    const turningUp = to > from;
    const grid = this.grid;
    const bare = this.bare;
    const bareCode = this.bareCode;
    const pos = this.pos;
    const codes = this.code;
    const rowOf = this.rowOf;
    const colOf = this.colOf;
    const rows = this.rows;
    const dirty = this.dirtyRows;
    const awake = this.awake;
    const columnGrains = this.columnGrains;
    const carry = this.carry;
    const next = this.next;
    const rxs = this.rx;
    const rys = this.ry;
    const speeds = column ? this.vy : this.vx;
    let nc = this.nextCount;

    for (let line = 0; line < lines; line += 1) {
      const ca = table.charCodeAt(ta + line);
      const cb = table.charCodeAt(tb + line);
      if (ca === cb) continue;
      const a = ca === kNoneCode ? kNone : ca - kOffset;
      const b = cb === kNoneCode ? kNone : cb - kOffset;
      const origin = column ? kGw + 1 + line : (line + 1) * kGw + 1;

      // The old cell: the platform leaves it, and the grains above it may fall.
      if (a !== kNone && a >= 0 && a < size) {
        const i = origin + a * step;
        if (grid[i] === kPlat) {
          grid[i] = bare[i];
          rows[rowOf[i]][colOf[i]] = bareCode[i];
          dirty[rowOf[i]] = 1;
          let n = grid[i - kGw];
          if (n > 0 && awake[n - 1] === 0) {
            awake[n - 1] = 1;
            next[nc++] = n - 1;
          }
          n = grid[i - kGw - 1];
          if (n > 0 && awake[n - 1] === 0) {
            awake[n - 1] = 1;
            next[nc++] = n - 1;
          }
          n = grid[i - kGw + 1];
          if (n > 0 && awake[n - 1] === 0) {
            awake[n - 1] = 1;
            next[nc++] = n - 1;
          }
          n = grid[i - 1];
          if (n > 0 && awake[n - 1] === 0) {
            awake[n - 1] = 1;
            next[nc++] = n - 1;
          }
          n = grid[i + 1];
          if (n > 0 && awake[n - 1] === 0) {
            awake[n - 1] = 1;
            next[nc++] = n - 1;
          }
        }
      }
      if (b === kNone) continue;
      const onScreen = b >= 0 && b < size;
      if (column && columnGrains[line] === 0) {
        // Nothing to carry: only the platform's cell moves.
        if (onScreen) {
          const i = origin + b * step;
          grid[i] = kPlat;
          rows[rowOf[i]][colOf[i]] = kPlatformCode;
          dirty[rowOf[i]] = 1;
        }
        continue;
      }

      // Which way it moves: turning by +dθ, the part right of the pivot moves down and the part below it left.
      let dir = column ? (line + 0.5 > kPivotX === turningUp ? 1 : -1) : line + 0.5 > kPivotY === turningUp ? -1 : 1;
      let start = b;
      if (a !== kNone) {
        dir = b > a ? 1 : -1;
        start = a + dir;
      }
      const speed = ((((b > start ? b - start : start - b) + 1) * kCell) / this.stepMs) | 0;

      // Lift the grains out of the cells it passes, on the screen.
      let head = 0;
      let tail = 0;
      let first = start;
      let last = b;
      if (dir > 0) {
        if (first < 0) first = 0;
        if (last > size - 1) last = size - 1;
      } else {
        if (first > size - 1) first = size - 1;
        if (last < 0) last = 0;
      }
      if (dir > 0 ? first <= last : first >= last) {
        for (let v = first; ; v += dir) {
          const i = origin + v * step;
          const held = grid[i];
          if (held > 0) {
            carry[tail++] = held - 1;
            grid[i] = kFree;
            columnGrains[colOf[i]] -= 1;
            rows[rowOf[i]][colOf[i]] = kEmptyCode;
            dirty[rowOf[i]] = 1;
            let n = grid[i - kGw];
            if (n > 0 && awake[n - 1] === 0) {
              awake[n - 1] = 1;
              next[nc++] = n - 1;
            }
            n = grid[i - kGw - 1];
            if (n > 0 && awake[n - 1] === 0) {
              awake[n - 1] = 1;
              next[nc++] = n - 1;
            }
            n = grid[i - kGw + 1];
            if (n > 0 && awake[n - 1] === 0) {
              awake[n - 1] = 1;
              next[nc++] = n - 1;
            }
            n = grid[i - 1];
            if (n > 0 && awake[n - 1] === 0) {
              awake[n - 1] = 1;
              next[nc++] = n - 1;
            }
            n = grid[i + 1];
            if (n > 0 && awake[n - 1] === 0) {
              awake[n - 1] = 1;
              next[nc++] = n - 1;
            }
          }
          if (v === last) break;
        }
      }
      if (onScreen) {
        const i = origin + b * step;
        grid[i] = kPlat;
        rows[rowOf[i]][colOf[i]] = kPlatformCode;
        dirty[rowOf[i]] = 1;
      }
      if (tail === 0) continue;

      // Lay them down ahead: each cell ahead takes the next grain waiting; a grain it held waits in turn. Beyond the
      // screen's edge there is no room ahead.
      const d = dir * step;
      const v = (speed > kMaxSpeed ? kMaxSpeed : speed) * (d > 0 ? 1 : -1);
      let i = origin + b * step + d;
      while (head < tail && onScreen) {
        const held = grid[i];
        if (held < 0) break;
        if (held > 0) carry[tail++] = held - 1;
        else columnGrains[colOf[i]] += 1;
        const g = carry[head++];
        grid[i] = g + 1;
        pos[g] = i;
        rows[rowOf[i]][colOf[i]] = codes[g];
        dirty[rowOf[i]] = 1;
        speeds[g] = v;
        rxs[g] = 0;
        rys[g] = 0;
        if (awake[g] === 0) {
          awake[g] = 1;
          next[nc++] = g;
        }
        i += d;
      }
      // No room ahead: behind the platform, or the nearest free cell anywhere. Rare, so through the methods.
      if (head < tail) {
        this.nextCount = nc;
        while (head < tail) {
          const g = carry[head++];
          this.put(g, this.freeNear(origin + (b < 0 ? 0 : b >= size ? size - 1 : b) * step, -d));
          this.fling(g, -d, 0, column);
        }
        nc = this.nextCount;
      }
    }
    this.nextCount = nc;
  }

  /** Takes a grain out of cell i without putting it anywhere yet; the grains around may move. */
  private lift(i: number): void {
    this.grid[i] = FREE;
    this.columnGrains[this.colOf[i]] -= 1;
    const r = this.rowOf[i];
    this.rows[r][this.colOf[i]] = EMPTY_CODE;
    this.dirtyRows[r] = 1;
    this.wakeAbove(i);
  }

  /** Puts grain g in cell i, whatever held it. */
  private put(g: number, i: number): void {
    this.grid[i] = g + 1;
    this.columnGrains[this.colOf[i]] += 1;
    this.pos[g] = i;
    const r = this.rowOf[i];
    this.rows[r][this.colOf[i]] = this.code[g];
    this.dirtyRows[r] = 1;
  }

  /** The free cell nearest to cell i, looking first along d from it. There is always one: grains are capped. */
  private freeNear(i: number, d: number): number {
    const grid = this.grid;
    for (let j = 1; j <= W; j += 1) {
      const n = grid[i + j * d];
      if (n === FREE) return i + j * d;
      if (n === SOLID) break;
    }
    for (let r = 1; r < W; r += 1) {
      for (let dy = -r; dy <= r; dy += 1) {
        for (let dx = -r; dx <= r; dx += 1) {
          if (dx !== -r && dx !== r && dy !== -r && dy !== r) continue;
          const c = i + dy * GW + dx;
          if (c >= 0 && c < CELLS && grid[c] === FREE) return c;
        }
      }
    }
    return i;
  }

  /** Pushes grain g out of cell i, which the platform takes at ±45°: ahead along d, or to the nearest free cell. */
  private push(g: number, i: number, d: number): void {
    this.lift(i);
    this.put(g, this.freeNear(i, d));
    this.wake(g);
  }

  /** Gives a grain the platform's speed, along its motion. */
  private fling(g: number, d: number, speed: number, vertical: boolean): void {
    const v = (speed > MAX_SPEED ? MAX_SPEED : speed) * (d > 0 ? 1 : -1);
    if (vertical) this.vy[g] = v;
    else this.vx[g] = v;
    this.rx[g] = 0;
    this.ry[g] = 0;
    if (this.awake[g] === 0) {
      this.awake[g] = 1;
      this.next[this.nextCount++] = g;
    }
  }

  /** At ±45°, swaps the column raster for the row raster (or back): the two differ by a cell here and there. */
  private switchAt(edge: number, toRows: boolean): void {
    const stamp = this.stamp;
    stamp.fill(0);
    const byColumn = this.rowsAt(edge);
    const byRow = this.colsAt(edge);
    const columnCells: number[] = [];
    const rowCells: number[] = [];
    for (let x = 0; x < W; x += 1) {
      const y = rowIn(byColumn + x);
      if (y >= 0 && y < H) columnCells.push(cellAt(x, y));
    }
    for (let y = 0; y < H; y += 1) {
      const x = colIn(byRow + y);
      if (x >= 0 && x < W) rowCells.push(cellAt(x, y));
    }
    const fromCells = toRows ? columnCells : rowCells;
    const toCells = toRows ? rowCells : columnCells;
    for (const i of toCells) stamp[i] = 1;
    for (const i of fromCells) if (stamp[i] === 0) this.unplace(i);
    for (const i of toCells) {
      const n = this.grid[i];
      if (n === PLAT) continue;
      if (n > 0) this.push(n - 1, i, -GW);
      this.place(i);
    }
  }

  /** Puts the platform in cell i, unless a grain could not be pushed out of it. */
  private place(i: number): void {
    if (this.grid[i] > 0) return;
    this.grid[i] = PLAT;
    const r = this.rowOf[i];
    this.rows[r][this.colOf[i]] = PLATFORM_CODE;
    this.dirtyRows[r] = 1;
  }

  /** Takes the platform out of cell i; the grains above may fall. */
  private unplace(i: number): void {
    if (this.grid[i] !== PLAT) return;
    this.grid[i] = this.bare[i];
    const r = this.rowOf[i];
    this.rows[r][this.colOf[i]] = this.bareCode[i];
    this.dirtyRows[r] = 1;
    this.wakeAbove(i);
  }

  /** Where the platform's row in each column at a whole degree within ±45° starts, for rowIn(). */
  private rowsAt(degrees: number): number {
    return (degrees + SHALLOW) * W;
  }

  /** Where the platform's column in each row at a whole degree from ±45° on starts, for colIn(). */
  private colsAt(degrees: number): number {
    return (degrees + MAX_ANGLE) * H;
  }

  private random(): number {
    // xorshift32
    let s = this.seed;
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    this.seed = s >>> 0;
    return this.seed;
  }
}

const NONE_CODE = NONE_CHAR.charCodeAt(0);

/** The platform's row at entry i of the generated column rasters (src/rasters.ts), or NONE. */
function rowIn(i: number): number {
  const c = SHALLOW_RASTERS.charCodeAt(i);
  return c === NONE_CODE ? NONE : c - OFFSET;
}

/** The platform's column at entry i of the generated row rasters, or NONE. */
function colIn(i: number): number {
  const c = STEEP_RASTERS.charCodeAt(i);
  return c === NONE_CODE ? NONE : c - OFFSET;
}

/** The grid cell of screen cell (x, y). */
function cellAt(x: number, y: number): number {
  return (y + 1) * GW + x + 1;
}

/** For tests: a row of the screen as text. */
export function rowText(world: World, y: number): string {
  return String.fromCharCode.apply(null, world.rows[y]);
}
