/**
 * The back screen: the controls, drawn once, and the speed while measuring. 148×80 is free next to the firmware's
 * status bar.
 */

import type { DisplayDrawParams } from "@busy-app/busy-lib";

type Element = DisplayDrawParams["elements"][number];

const WHITE = "#FFFFFFFF";
const GREY = "#9A9A9AFF";

const CONTROLS: [string, string][] = [
  ["Wheel", "tilt the platform"],
  ["Start", "drop a grain"],
  ["OK", "clear"],
  ["Back", "quit"],
];

export function controls(): Element[] {
  const elements: Element[] = [
    { id: "title", type: "text", display: "back", x: 4, y: 3, text: "SAND TILT", font: "bold", color: WHITE },
  ];
  CONTROLS.forEach(([key, action], i) => {
    const y = 24 + i * 12;
    elements.push({ id: `key${i}`, type: "text", display: "back", x: 4, y, text: key, font: "small", color: WHITE });
    elements.push({ id: `act${i}`, type: "text", display: "back", x: 40, y, text: action, font: "small", color: GREY });
  });
  return elements;
}

/** One line of measurements at the bottom of the back screen. */
export function stats(text: string): Element[] {
  return [{ id: "stats", type: "text", display: "back", x: 0, y: 70, text, font: "tiny", color: GREY }];
}
