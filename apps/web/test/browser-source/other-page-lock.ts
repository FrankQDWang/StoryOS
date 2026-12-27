import { projectEditLock } from "../../src/project-edit-lock.ts";

/** Another tab (an iframe) takes the edit of the Project, as after a click on 在这里编辑. It gives the end of that tab. */
export async function editInOtherTab(projectId: string): Promise<() => void> {
  const frame = document.createElement("iframe");
  // Outside the body, which the open of a page in a test replaces.
  document.documentElement.append(frame);
  await new Promise<void>((held) => {
    frame.contentWindow!.navigator.locks.request(projectEditLock(projectId), { steal: true }, () => {
      held();
      return new Promise<never>(() => {});
    }).catch(() => {});
  });
  return () => { frame.remove(); };
}
