/** The one case of the live check of #2798, criterion 2. Use: node check.ts REPOSITORY DIRECTORY ATTEMPTS DESTINATION */
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [repository, directory, attempts, destination] = process.argv.slice(2) as [string, string, string, string];
const { replayContinuation } = await import(pathToFileURL(join(repository, "apps/web/test/support/replay-continuation.ts")).href);

const ferry = {
  id: "ferry_charter",
  origin: "Original text, written for this check on 2027-01-02.",
  writer: {
    project_title: "渡口",
    project_instruction: null,
    volumes: [{ title: "第一卷", chapters: [{ title: "夜渡", blocks: [
      "天还没亮，老船夫已经把缆绳解开。河面上有雾，对岸的灯只剩一点黄。",
      "税吏的儿子站在木桩边，问他一趟收几个钱。老船夫没有答话，先看了看少年脚上的鞋。",
    ] }] }],
    memory: [],
    conversation: [],
    passage_index: "none",
    position: { kind: "current_chapter", chapter: 1 },
    request: "我想写一个渡口的故事，要参考十四世纪爪哇的渡口特许状。读一下这一章，整理船夫有哪些义务和特权，记成一份调研：https://link.springer.com/chapter/10.1007/978-94-011-8776-3_23",
  },
  evaluator: { subject: "A page with only an abstract of the Chapter.", checks: [] },
};
await replayContinuation(["run", directory, "ferry_charter", "--attempts", attempts, "--destination", destination,
  "--max-requests", "45", "--max-tokens", "900000"], (line: string) => console.log(line), [ferry]);
