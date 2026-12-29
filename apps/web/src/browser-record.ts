/** The storage of this tab, or of each tab of this browser. */
type Storage = "sessionStorage" | "localStorage";

// The records that the storage refused, or had no room for: for this page only. They are later than the stored ones.
const memory = new Map<string, string>();

/** The JSON object with the name `key`, or `undefined` for none, for another value, and for a storage that refuses. */
export function readRecord(storage: Storage, key: string): Partial<Record<string, unknown>> | undefined {
  try {
    const value: unknown = JSON.parse(memory.get(key) ?? globalThis[storage]?.getItem(key) ?? "null");
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

export function writeRecord(storage: Storage, key: string, record: object): void {
  const value = JSON.stringify(record);
  try {
    globalThis[storage].setItem(key, value);
    memory.delete(key);
  } catch {
    memory.set(key, value);
  }
}

/** The page ends: its memory goes. */
export const forgetRecords = (): void => { memory.clear(); };

export const isRecord = (value: unknown): value is Partial<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
