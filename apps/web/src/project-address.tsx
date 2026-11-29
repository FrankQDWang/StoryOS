import { useEffect } from "react";

// The address, the tab title, and the way back of the writing workspace (ADR 0108, section 3).

/** The tab title of the pages with no Project, the same as the title of `index.html`. */
export const HOME_TAB_TITLE = "StoryOS";

/** The address of the writing workspace of a Project (`app.ts` opens it). */
export const projectPath = (projectId: string) => `/projects/${projectId}`;

/** The tab title of the workspace: `<Chapter title> · <Project title>`, or the Project title with no shown Chapter. */
export function workspaceTabTitle(projectTitle: string, chapterTitle: string | undefined): string {
  return chapterTitle === undefined ? projectTitle : `${chapterTitle} · ${projectTitle}`;
}

/** Shows `title` as the tab title while the component is on the page, and the home title after it. */
export function useTabTitle(title: string): void {
  useEffect(() => { document.title = title; }, [title]);
  useEffect(() => () => { document.title = HOME_TAB_TITLE; }, []);
}

/** The link of the workspace to the list of Projects. It opens the home page with an ordinary page load. */
export function ProjectListLink() {
  return <a className="project-list-link" href="/" aria-label="项目列表" data-project-list-link="">‹</a>;
}
