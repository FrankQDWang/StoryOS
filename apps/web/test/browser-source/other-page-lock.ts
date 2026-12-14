import { editorSessionLock } from "../../src/editor-session-lock.ts";

/**
 * Holds the lock of `editorSessionId` in another page (an iframe). Mode `exclusive` is an open tab that has that
 * Session. It gives the end of the lock.
 */
export async function holdInOtherPage(editorSessionId: string, mode: LockMode = "exclusive"): Promise<() => void> {
  const frame = document.createElement("iframe");
  document.body.append(frame);
  let release!: () => void;
  await new Promise<void>((held) => {
    void frame.contentWindow!.navigator.locks.request(editorSessionLock(editorSessionId), { mode }, () => {
      held();
      return new Promise<void>((done) => { release = done; });
    });
  });
  return () => {
    release();
    frame.remove();
  };
}
