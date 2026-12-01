/**
 * The front screen's geometry and the palette.
 *
 * The front display is 72×16. The platform is a one-pixel line as long as the screen is wide, lying on a ball at the
 * bottom centre. The ball is 6 pixels wide, so the pivot sits between columns 35 and 36.
 */

export const W = 72;
export const H = 16;
export const CELLS = W * H;

/** The platform's row when level, right on top of the ball. */
export const PLATFORM_ROW = 10;

/**
 * The ball under the pivot, rows 11 to 15, as palette characters ("." is empty).
 * A rounded 6×5 shape, lit from the top left.
 */
export const BALL_LEFT = 33;
export const BALL_TOP = PLATFORM_ROW + 1;
export const BALL = [
  ".abba.",
  "abbbbc",
  "bbbbbc",
  "bbbbcc",
  ".bccc.",
];

/**
 * XPM2 palette. One character per pixel; none of them needs escaping inside a JSON string.
 * The firmware draws an XPM in about 14 ms with up to 16 colours and twice that with 32, so the palette stays small.
 */
export const EMPTY = ".";
export const PLATFORM = "P";

/** The ball: light, mid, dark. */
const BALL_COLOURS: Record<string, string> = {
  a: "#9A9A9A",
  b: "#5C5C5C",
  c: "#2E2E2E",
};

/** Sand: saturated colours, so each grain reads on the LEDs. */
export const SAND_COLOURS = [
  "#FF3B30",
  "#FF9500",
  "#FFD60A",
  "#30D158",
  "#00C7BE",
  "#0A84FF",
  "#BF5AF2",
  "#FF2D92",
];
export const SAND_CHARS = "defghijk";

export const PALETTE: [string, string][] = [
  [EMPTY, "#000000"],
  [PLATFORM, "#E6E6E6"],
  ...Object.entries(BALL_COLOURS),
  ...SAND_COLOURS.map((colour, i): [string, string] => [SAND_CHARS[i], colour]),
];
