/** A shown title with no number of its Chapter, for a test that is not about the number. */
export const withoutNumber = <T extends string | null | undefined>(shown: T): T => shown?.replace(/^第\d+章 ?/, "") as T;
