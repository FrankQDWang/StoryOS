import { expect, it } from "vitest";

import { relativeTime } from "../../src/relative-time.ts";

it("gives the time of a Conversation as the author reads it", () => {
  const now = new Date(2026, 11, 18, 10, 30);
  const at = (month: number, day: number, hour: number, minute: number, second = 0, year = 2026) =>
    relativeTime(new Date(year, month, day, hour, minute, second), now);

  expect([at(11, 18, 10, 31), at(11, 18, 10, 29, 40), at(11, 18, 10, 27), at(11, 18, 9, 31), at(11, 18, 9, 30),
    at(11, 18, 0, 0), at(11, 17, 23, 59), at(11, 17, 0, 0), at(11, 16, 12, 0), at(11, 12, 12, 0), at(11, 11, 23, 59),
    at(1, 3, 8, 0), at(11, 31, 8, 0, 0, 2025)]).toEqual(["刚刚", "刚刚", "3 分钟前", "59 分钟前", "1 小时前",
    "10 小时前", "昨天", "昨天", "2 天前", "6 天前", "12月11日", "2月3日", "2025年12月31日"]);
});
