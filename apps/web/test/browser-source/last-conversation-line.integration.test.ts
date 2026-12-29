import { beforeEach, expect, it } from "vitest";
import "../support/short-poll.ts";
import { P, openWorkspace, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { messageField } from "./assistant-workspace.ts";
import { frames } from "./frames.ts";

// The line of an empty panel to the newest Conversation (issue 2639), in the page: its read comes after the reads of the
// open, and its look. `assistant-project-conversations.integration.test.ts` has its states.
useArrivalWorkspace();
beforeEach(async () => {
  const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/writing-workspace.css" });
  const loaded = new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; });
  document.head.append(styles);
  await loaded;
  return () => styles.remove();
});

const LIST = `GET ${P}/conversations`;
const conversation = (label: string) => ({ conversation_id: "018f0000-0000-7001-8000-000000000f01", label,
  first_run_created_at: "2026-11-16T09:00:00.000Z", newest_run_created_at: "2026-11-16T10:15:00.000Z",
  newest_run_status: "completed" as const });
const line = () => document.querySelector<HTMLElement>("[data-last-conversation]");

it.each(["manuscript/statistics", "assistance", "skills"])(
  "reads the list only after the read %s of the open, and the Chapter takes input before it", async (name) => {
    const { server, ready } = await openWorkspace((fake) => {
      fake.assistance = true;
      fake.conversations = [conversation("第三章的节奏")];
      fake.hold(`GET ${P}/${name}`);
    });
    await frames(5);
    const during = { listed: server.requests.includes(LIST), editable: ready().editable, line: line() };
    server.release(`GET ${P}/${name}`);
    await expect.poll(() => line()?.querySelector("button")?.textContent).toBe("第三章的节奏");

    expect({ during, lists: server.requests.filter((each) => each === LIST).length })
      .toEqual({ during: { listed: false, editable: true, line: null }, lists: 1 });
  });

it("cuts a long label and keeps the time, in one line at the top that moves the message field at no time", async () => {
  const { server } = await openWorkspace((fake) => {
    fake.assistance = true;
    fake.conversations = [conversation("把第一段和最后一段各改写成一句话，不用读别的章。".repeat(4))];
    fake.holdAnswer(LIST);
  });
  const field = () => messageField().getBoundingClientRect().toJSON();
  await expect.poll(() => server.isHeld(LIST)).toBe(true);
  const before = field();
  server.release(LIST);
  await expect.poll(line).not.toBeNull();
  await frames(2);
  const [words, label, time] = [...line()!.children] as [HTMLElement, HTMLElement, HTMLElement];
  const panel = line()!.parentElement!.getBoundingClientRect();
  const probe = document.body.appendChild(document.createElement("i"));
  const colour = (name: string) => {
    probe.style.color = `var(${name})`;
    return getComputedStyle(probe).color;
  };

  expect({ field: field(), focus: document.activeElement === document.body || document.activeElement?.closest(".agent-panel") === null,
    cut: label.scrollWidth > label.clientWidth, whole: time.scrollWidth <= Math.ceil(time.getBoundingClientRect().width),
    inside: time.getBoundingClientRect().right <= panel.right - 28 + 0.5, height: line()!.getBoundingClientRect().height,
    left: words.getBoundingClientRect().left - panel.left, top: line()!.getBoundingClientRect().top - panel.top,
    size: getComputedStyle(label).fontSize, underline: getComputedStyle(label).textDecorationLine,
    colours: [words, label, time].map((part) => getComputedStyle(part).color) }).toEqual({
    field: before, focus: true, cut: true, whole: true, inside: true, height: 33, left: 28, top: 0, size: "12px",
    underline: "underline", colours: [colour("--muted"), colour("--ink-soft"), colour("--faint")] });
});
