import { page } from "vitest/browser";

import { frames } from "./frames.ts";

/** The colours of the screenshot of `element`, as red, green, and blue at a point in CSS pixels from its top left. */
export async function pixelsOf(element: Element) {
  const image = new Image();
  image.src = `data:image/png;base64,${await page.screenshot({ element, save: false })}`;
  await image.decode();
  const canvas = Object.assign(document.createElement("canvas"), { width: image.width, height: image.height });
  const context = canvas.getContext("2d")!;
  context.drawImage(image, 0, 0);
  const { data } = context.getImageData(0, 0, image.width, image.height);
  const scale = image.width / element.getBoundingClientRect().width;
  return (x: number, y: number) => {
    const at = (Math.floor(y * scale) * image.width + Math.floor(x * scale)) * 4;
    return [data[at]!, data[at + 1]!, data[at + 2]!] as const;
  };
}

/** The place of the soft edge of a list that has more below, and at its end. */
export const SOFT_EDGE = { more: "bottom", end: "none" };

/** The place of the soft edge of `list` in a height of 60 px, at its start and at its end. The list then has its size again. */
export async function softEdgeOf(list: HTMLElement) {
  const { maxHeight, scrollTop } = { maxHeight: list.style.maxHeight, scrollTop: list.scrollTop };
  const red = Object.assign(document.createElement("style"), {
    textContent: ".soft-edge::after { background: rgb(255, 0, 0) !important; }" });
  document.head.append(red);
  try {
    list.style.maxHeight = "60px";
    list.scrollTop = 0;
    const more = await edgePlace(list);
    list.scrollTop = list.scrollHeight;
    return { more, end: await edgePlace(list) };
  } finally {
    list.style.maxHeight = maxHeight;
    list.scrollTop = scrollTop;
    red.remove();
  }
}

/** `bottom` for a red edge in the last 4 px of `list`, `none`, or the distances of its rows from the bottom. */
async function edgePlace(list: HTMLElement) {
  await frames(2);
  const pixel = await pixelsOf(list);
  const rows: number[] = [];
  const bottom = list.clientTop + list.clientHeight;
  for (let y = 0; y < bottom; y++) {
    const [r, g, b] = pixel(list.clientLeft + list.clientWidth / 2, y);
    if (r > 200 && g < 60 && b < 60) rows.push(bottom - y);
  }
  // A picture of a window above 1280 x 720 px is smaller than the page, so a row can be 1 px from its place.
  return rows.length === 0 ? "none" : Math.min(...rows) <= 2 && Math.max(...rows) <= 5 ? "bottom" : rows.join(" ");
}
