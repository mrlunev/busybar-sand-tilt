/**
 * The front screen as one XPM2 picture, in the body of a display/draw request, ready to send.
 *
 * One 72×16 picture costs the firmware about 14 ms to draw (probe of 28.11 on firmware 1.5.1), where a single
 * rectangle costs 2.5 ms and a frame holds under 200 elements: the whole screen in one picture is the cheapest way to
 * show hundreds of moving grains. On the app's side the body is assembled from cached row strings: only the rows the
 * world changed are rebuilt (0.7 ms a row on the bar, from a plain array; 1.2 ms from a typed one), and the JSON is
 * concatenated by hand, since the palette needs no escaping.
 */

import { H, PALETTE, W } from "./layout.ts";
import type { World } from "./world.ts";

const NEWLINE = "\\n";

export class Frame {
  private readonly rows: string[] = [];
  private readonly prefix: string;
  private readonly suffix = '"}]}';

  constructor(application: string) {
    const header = ["! XPM2", `${W} ${H} ${PALETTE.length} 1`, ...PALETTE.map(([char, colour]) => `${char} c ${colour}`)];
    this.prefix =
      `{"application_name":"${application}","priority":50,"elements":[` +
      `{"id":"sand","type":"xpmbitmap","display":"front","x":0,"y":0,"z_index":0,"data":"` +
      header.join(NEWLINE) +
      NEWLINE;
    for (let y = 0; y < H; y += 1) this.rows.push("");
  }

  /** The request body for the world as it is now; takes the world's changed rows. */
  body(world: World): string {
    const rows = world.rows;
    const dirty = world.dirtyRows;
    for (let y = 0; y < H; y += 1) {
      if (!dirty[y]) continue;
      dirty[y] = 0;
      this.rows[y] = String.fromCharCode.apply(null, rows[y]);
    }
    return this.prefix + this.rows.join(NEWLINE) + this.suffix;
  }
}

/** Whether the world changed since the last body. */
export function changed(world: World): boolean {
  const dirty = world.dirtyRows;
  for (let y = 0; y < H; y += 1) if (dirty[y]) return true;
  return false;
}
