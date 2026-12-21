import { afterEach, expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { followView } from "../../src/view-follow.ts";
import { frameEnd, frames } from "./frames.ts";

// ADR 0145: the follow of the end of a view. Each test has a view of 100 px with content of `height` px.
let view: HTMLElement;
let follower: ReturnType<typeof followView>;
const following = { current: true };

function mount(height: number) {
  view = Object.assign(document.createElement("div"), { style: "height: 100px; overflow: auto; overflow-anchor: none" });
  view.append(Object.assign(document.createElement("div"), { style: `height: ${height}px` }));
  document.body.append(view);
  following.current = true;
  follower = followView(view, following);
}
afterEach(() => {
  follower.dispose();
  view.remove();
});

const end = () => view.scrollHeight - view.clientHeight;
/** A move of the author to `top`, and the scroll event of it. */
async function move(top: number) {
  view.scrollTop = top;
  await frameEnd();
  await frameEnd();
}

it("keeps the follow after a small move of the author down that ends far from the end", async () => {
  mount(1000);
  view.scrollTop = end() - 200;
  follower.toEnd(true);
  await frameEnd();
  await move(view.scrollTop + 10);

  expect(following.current).toBe(true);
  await expect.poll(() => end() - view.scrollTop).toBeLessThan(1);
});

it("keeps the follow after a wheel up in a view that cannot move", async () => {
  mount(50);
  view.dispatchEvent(new WheelEvent("wheel", { deltaY: -100 }));

  expect(following.current).toBe(true);
});

/** An element of 50 px at the end of the content, with `style`, that holds `inner`. */
function inner(style: string, inner: string) {
  const box = Object.assign(document.createElement("div"), { style });
  box.append(Object.assign(document.createElement("div"), { style: inner }));
  view.append(box);
  return box;
}

it("turns the follow on again after a wheel up at the end that an inner element takes", async () => {
  mount(1000);
  const scroller = inner("height: 50px; overflow: auto", "height: 200px");
  scroller.scrollTop = 150;
  view.scrollTop = end();
  await frameEnd();
  const top = view.scrollTop;
  await userEvent.wheel(scroller, { delta: { y: -60 } });
  await expect.poll(() => scroller.scrollTop).toBeLessThan(150);
  await frames(3);

  expect({ top: view.scrollTop, following: following.current }).toEqual({ top, following: true });
});

it("keeps the follow off after a wheel up that moves no view above the end", async () => {
  mount(1000);
  view.scrollTop = end();
  await frameEnd();
  await move(end() - 100);
  view.dispatchEvent(new WheelEvent("wheel", { deltaY: -100 }));
  await frames(3);

  expect(following.current).toBe(false);
});

// A wide table scrolls only to the side, so a wheel up over it moves the view.
it("stops the follow at a wheel up over a wide table", async () => {
  mount(1000);
  inner("overflow-x: auto", "width: 1000px; height: 30px");
  view.scrollTop = end();
  await frameEnd();
  const top = view.scrollTop;
  await userEvent.wheel(view.lastElementChild!, { delta: { y: -60 } });
  await expect.poll(() => view.scrollTop).toBeLessThan(top);
  await frames(3);

  expect(following.current).toBe(false);
});

it("starts the follow again at 24 px from the end", async () => {
  mount(1000);
  view.scrollTop = end();
  await frameEnd();
  await move(end() - 300);
  const stopped = following.current;
  await move(end() - 24);

  expect([stopped, following.current]).toEqual([false, true]);
  await expect.poll(() => end() - view.scrollTop).toBeLessThan(1);
});

it("keeps the follow off after a move of the author down that ends more than 24 px from the end", async () => {
  mount(1000);
  view.scrollTop = end();
  await frameEnd();
  await move(end() - 300);
  await move(end() - 25);

  expect({ following: following.current, place: end() - view.scrollTop }).toEqual({ following: false, place: 25 });
});

// The browser of the test keeps whole pixels, as a screen with one device pixel for each CSS pixel does. This view of
// 100 px with content of 1000 px keeps the parts of a pixel, as a screen with more device pixels does.
function fractionalView() {
  const fake = new EventTarget();
  let top = 900;
  Object.defineProperties(fake, {
    scrollTop: { get: () => top, set: (value: number) => { top = Math.max(0, Math.min(900, value)); } },
    scrollHeight: { get: () => 1000 },
    clientHeight: { get: () => 100 },
    offsetWidth: { get: () => 300 },
    offsetHeight: { get: () => 100 },
  });
  const scroll = (to: number) => {
    top = to;
    fake.dispatchEvent(new Event("scroll"));
  };
  return { fake: fake as HTMLElement, scroll };
}

it("reads a move of the author of less than 1 px by the place of the end", () => {
  const state = { current: true };
  const { fake, scroll } = fractionalView();
  // The hook after each test disposes this follow, and removes an element of no use.
  follower = followView(fake, state);
  view = document.createElement("div");
  scroll(897.5);
  const off = state.current;
  scroll(898.25);
  const on = state.current;
  scroll(897.75);

  // 2.5 px from the end, then 1.75 px, then 2.25 px.
  expect([off, on, state.current]).toEqual([false, true, false]);
});

it("lets a spring that moves come to the end by itself when the view goes to the end at once", async () => {
  mount(1000);
  view.scrollTop = end() - 120;
  follower.toEnd(true);
  await frameEnd();
  await frameEnd();
  const before = view.scrollTop;
  follower.toEnd(false);
  const after = view.scrollTop;

  expect(after).toBe(before);
  expect(end() - after).toBeGreaterThan(10);
  await expect.poll(() => end() - view.scrollTop).toBeLessThan(1);
});

it("follows after a move of the page only when the view is then at the end", async () => {
  mount(1000);
  view.scrollTop = end();
  await frameEnd();
  follower.moveTo(end() - 10);
  await frameEnd();
  await frameEnd();
  const stopped = following.current;
  follower.moveTo(end());

  expect([stopped, following.current]).toEqual([false, true]);
});

it("starts a move after a stop as a new move, with no time of the stop in its first frame", async () => {
  mount(3000);
  const firstFrame = async () => {
    await move(end() - 2000);
    following.current = true;
    const from = view.scrollTop;
    follower.toEnd(true);
    await frameEnd();
    return view.scrollTop - from;
  };
  const fresh = await firstFrame();
  await frameEnd();
  view.dispatchEvent(new WheelEvent("wheel", { deltaY: -100 }));
  await new Promise((resolve) => setTimeout(resolve, 200));
  const afterStop = await firstFrame();

  expect(Math.round(afterStop)).toBe(Math.round(fresh));
});
