// ADR 0145.
const FOLLOW_MS = 220;
const RESUME_PX = 24;

/**
 * The follow of the end of `view`, which sets `following`: a move of the author up stops it, and a move down to 24 px
 * from the end or less starts it again. `toEnd` moves the view to the end with a critically damped spring, or at once.
 * `moved` runs when a move of the spring starts and when it ends.
 */
export function followView(view: HTMLElement, following: { current: boolean }, moved: () => void = () => {}) {
  let pos = view.scrollTop;
  let vel = 0;
  let lastSet = view.scrollTop;
  let loop: number | undefined;
  let lastFrame = 0;

  const stop = () => {
    vel = 0;
    // The next move starts with the time of its first frame, not with the time since this move.
    lastFrame = 0;
    if (loop === undefined) return;
    cancelAnimationFrame(loop);
    loop = undefined;
    moved();
  };
  const place = (top: number) => {
    view.scrollTop = top;
    lastSet = view.scrollTop;
  };
  const step = (now: number) => {
    loop = undefined;
    const dt = lastFrame === 0 ? 1 / 60 : Math.min(now - lastFrame, 100) / 1000;
    lastFrame = now;
    if (!following.current) {
      vel = 0;
      lastFrame = 0;
      return moved();
    }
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
    else {
      lastFrame = 0;
      moved();
    }
  };
  // A place that the follow did not set is a move of the author or of the page.
  const scrolled = () => {
    const top = view.scrollTop;
    if (Math.abs(top - lastSet) < 1) return;
    const toEnd = view.scrollHeight - view.clientHeight - top;
    if (top < lastSet) following.current = toEnd < 2;
    else if (toEnd <= RESUME_PX) following.current = true;
    if (!following.current) stop();
    pos = top;
    lastSet = top;
  };
  const wheel = (event: WheelEvent) => {
    if (event.deltaY < 0 && view.scrollTop > 0) {
      following.current = false;
      stop();
    }
  };
  view.addEventListener("scroll", scrolled, { passive: true });
  view.addEventListener("wheel", wheel, { passive: true });
  return {
    /** Moves the view to the end: with the spring when `smooth`, else at once. */
    toEnd(smooth: boolean) {
      const reduced = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
      // A spring that moves comes to its end by itself.
      if (!smooth && loop !== undefined && !reduced) return;
      if (!smooth || reduced) {
        stop();
        place(view.scrollHeight);
        pos = view.scrollTop;
        return;
      }
      if (loop === undefined) {
        pos = view.scrollTop;
        loop = requestAnimationFrame(step);
        moved();
      }
    },
    /** True while a move of the spring to the end runs. */
    moving: () => loop !== undefined,
    /** Moves the view to `top` for the page: the follow goes on only when the view is then at the end. */
    moveTo(top: number) {
      stop();
      place(top);
      pos = view.scrollTop;
      following.current = view.scrollHeight - view.scrollTop - view.clientHeight < 2;
    },
    dispose() {
      stop();
      view.removeEventListener("scroll", scrolled);
      view.removeEventListener("wheel", wheel);
    },
  };
}
