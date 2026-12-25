import { vi } from "vitest";

/** The next write of a metadata row that `matches` fails with its transaction: the same key goes in a second time. */
export function failWrite(matches: (row: { key: string; value?: { by?: string } }) => boolean) {
  const put = Object.getOwnPropertyDescriptor(IDBObjectStore.prototype, "put")!.value as IDBObjectStore["put"];
  const spy = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (this: IDBObjectStore, value: unknown, key) {
    const request = key === undefined ? put.call(this, value) : put.call(this, value, key);
    if (this.name === "metadata" && matches(value as { key: string })) {
      spy.mockRestore();
      this.add(value);
    }
    return request;
  });
}
