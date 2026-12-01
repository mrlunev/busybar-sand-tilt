/**
 * The requests the app makes to the BUSY Bar it runs on, over plain `fetch`.
 *
 * Not `BusyBar` from @busy-app/busy-lib: that client puts a 3 s timeout on every request through `AbortController`,
 * which is a stub in the firmware and throws on the device, and it is script the app's heap has to hold. The frame
 * goes out as a body the app has already assembled, so nothing is serialised twice.
 */

import type { DisplayDrawParams } from "@busy-app/busy-lib";

type Element = DisplayDrawParams["elements"][number];

const BASE = `${__BUSY_ADDR__.indexOf("://") >= 0 ? __BUSY_ADDR__ : `http://${__BUSY_ADDR__}`}/api/`;

async function call(method: string, path: string, body?: string): Promise<Response> {
  // The firmware's fetch rejects `headers: undefined`, so the keys are only set when there is a body.
  const init: RequestInit = { method };
  if (body !== undefined) {
    init.headers = { "Content-Type": "application/json" };
    init.body = body;
  }
  const response = await fetch(BASE + path, init);
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(`${method} ${path}: HTTP ${response.status} ${text.slice(0, 80)}`);
  }
  return response;
}

export const device = {
  /** POST display/draw with a body already in JSON. */
  async DrawRaw(body: string): Promise<void> {
    await (await call("POST", "display/draw", body)).text();
  },

  async DisplayDraw(params: { application_name: string; priority?: number; elements: Element[] }): Promise<void> {
    await (await call("POST", "display/draw", JSON.stringify(params))).text();
  },

  async AppsSettingsGet(params: { app_id: string }): Promise<{ values: Record<string, unknown> }> {
    const response = await call("GET", `apps/settings?app_id=${params.app_id}`);
    return (await response.json()) as { values: Record<string, unknown> };
  },
};
