const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** The start of the day of `time` in the time zone of the page. */
const dayOf = (time: Date) => new Date(time.getFullYear(), time.getMonth(), time.getDate()).getTime();

/**
 * The time of `time` as the author reads it at `now`: 刚刚, N 分钟前, N 小时前 on the same day, 昨天, N 天前 for at
 * most 6 days, then the date, with the year only for an earlier year. A time after `now` is 刚刚.
 */
export function relativeTime(time: Date, now: Date): string {
  const since = now.getTime() - time.getTime();
  if (since < MINUTE) return "刚刚";
  if (since < HOUR) return `${Math.floor(since / MINUTE)} 分钟前`;
  const days = Math.round((dayOf(now) - dayOf(time)) / (24 * HOUR));
  if (days === 0) return `${Math.floor(since / HOUR)} 小时前`;
  if (days === 1) return "昨天";
  if (days <= 6) return `${days} 天前`;
  const date = `${time.getMonth() + 1}月${time.getDate()}日`;
  return time.getFullYear() === now.getFullYear() ? date : `${time.getFullYear()}年${date}`;
}
