const DIGITS = "零一二三四五六七八九";
const UNITS = ["", "十", "百", "千", "万"];

/** `value`, of five digits at most, in its usual Chinese form. */
function inChinese(value: number): string {
  const digits = [...String(value)].map(Number);
  return digits.map((digit, index) => digit === 0 ? "零" : `${DIGITS[digit]}${UNITS[digits.length - 1 - index]}`)
    .join("").replace(/零+/g, "零").replace(/(?!^)零$/, "").replace(/^一十/, "十");
}

/** The value of `text`, or undefined when it is not the usual form of a number, for example 一二三. */
function fromChinese(text: string): number | undefined {
  let [value, digit] = [0, 0];
  for (const letter of text) {
    const unit = UNITS.indexOf(letter);
    if (unit < 0) digit = DIGITS.indexOf(letter);
    else {
      value += (digit || 1) * 10 ** unit;
      digit = 0;
    }
  }
  value += digit;
  return inChinese(value) === text ? value : undefined;
}

/** The number that starts the title of a Chapter, as 第3章 or 第十二回. */
function numberOf(title = "") {
  const [whole, arabic, chinese, unit] = /^第(?:(\d+)|([零一二三四五六七八九十百千万]+))([章回节])/.exec(title) ?? [];
  const value = arabic === undefined ? fromChinese(chinese ?? "") : Number(arabic);
  return value === undefined ? undefined
    : { value, alone: whole === title, write: (next: number) => `第${arabic === undefined ? inChinese(next) : String(next).padStart(arabic.length, "0")}${unit}` };
}

/** True for a title with a number and no name, as 第1章. */
export const isOnlyNumber = (title: string): boolean => numberOf(title)?.alone === true;

/** The start of the title of a new Chapter between the titles `before` and `after`: the next number and one space, or nothing. */
export function nextNumber(before: string | undefined, after: string | undefined): string {
  const last = numberOf(before);
  if (last === undefined || numberOf(after)?.value === last.value + 1) return "";
  return `${last.write(last.value + 1)} `;
}
