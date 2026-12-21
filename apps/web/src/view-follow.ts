// The smooth time of the follow of a text that grows, and the distance from the end inside which a move of the author
// down to the end starts the follow again (ADR 0145).
const FOLLOW_MS = 220;
const RESUME_PX = 24;

/**
 * The follow of the end of `view`. `following` is true while the view shows the end: a move of the author up from the
 * end stops it, and a move down to 24 px from the end or less starts it again. `toEnd` moves the view to the end, at
 * once or with a critically damped spring (no jump at the start, no move past the end). With reduced motion, the view
 * always goes to the end at once.
 */
export function followView(view: HTMLElement, following: { current: boolean }) {
  let pos = view.scrollTop;
  let vel = 0;
  let lastSet = view.scrollTop;
  let loop: number | undefined;
  let lastFrame = 0;

  const stop = () => {
    if (loop !== undefined) cancelAnimationFrame(loop);
    loop = undefined;
    vel = 0;
  };
  const place = (top: number) => {
    view.scrollTop = top;
    lastSet = view.scrollTop;
  };
  const step = (now: number) => {
    loop = undefined;
    const dt = lastFrame === 0 ? 1 / 60 : Math.min(now - lastFrame, 100) / 1000;
    lastFrame = now;
    if (!following.current) return stop();
    const target = Math.max(0, view.scrollHeight - view.clientHeight);
    if (target <= pos) {
      pos = target;
      vel = 0;
    } else {
      // The SmoothDamp form of a critically damped spring.
      const omega = 2 / (FOLLOW_MS / 1000);
      const x = omega * dt;
      const decay = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
      const change = pos - target;
      const temp = (vel + omega * change) * dt;
      vel = (vel - omega * temp) * decay;
      pos = Math.min(target, target + (change + temp) * decay);
      if (target - pos < 0.3 && Math.abs(vel) < 4) {
        pos = target;
        vel = 0;
      }
    }
    if (Math.abs(view.scrollTop - pos) >= 0.05) place(pos);
    if (pos !== target) loop = requestAnimationFrame(step);
    else lastFrame = 0;
  };
  // A place that the follow did not set is a move of the author or of the page.
  const scrolled = () => {
    const top = view.scrollTop;
    if (Math.abs(top - lastSet) < 1) return;
    const toEnd = view.scrollHeight - view.clientHeight - top;
    following.current = toEnd < (top < lastSet ? 2 : RESUME_PX);
    stop();
    pos = top;
    lastSet = top;
  };
  const wheel = (event: WheelEvent) => {
    if (event.deltaY < 0) {
      following.current = false;
      stop();
    }
  };
  view.addEventListener("scroll", scrolled, { passive: true });
  view.addEventListener("wheel", wheel, { passive: true });
  return {
    /** Moves the view to the end: with the spring when `smooth`, else at once. */
    toEnd(smooth: boolean) {
      if (!smooth || globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true) {
        stop();
        place(view.scrollHeight);
        pos = view.scrollTop;
        return;
      }
      if (loop === undefined) {
        pos = view.scrollTop;
        loop = requestAnimationFrame(step);
      }
    },
    dispose() {
      stop();
      view.removeEventListener("scroll", scrolled);
      view.removeEventListener("wheel", wheel);
    },
  };
}
