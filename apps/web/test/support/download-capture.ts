/** One file that the page downloaded: its name, its bytes, and the SHA-256 of the bytes in hex. */
export type CapturedDownload = { name: string; bytes: Uint8Array; sha256: string };

/**
 * Records each download of a Blob URL in `realm` that is not revoked at the click of its anchor. The click of a Blob
 * download does not reach the browser, so no file goes to the disk. `stop` puts back the functions of the realm.
 */
export function captureDownloads(realm: Window & typeof globalThis) {
  const blobs = new Map<string, Blob>();
  const downloads: Promise<CapturedDownload>[] = [];
  const create = realm.URL.createObjectURL;
  const revoke = realm.URL.revokeObjectURL;
  const click = realm.HTMLAnchorElement.prototype.click;
  realm.URL.createObjectURL = (object) => {
    const url = create.call(realm.URL, object);
    if (object instanceof realm.Blob) blobs.set(url, object);
    return url;
  };
  realm.URL.revokeObjectURL = (url) => {
    blobs.delete(url);
    revoke.call(realm.URL, url);
  };
  realm.HTMLAnchorElement.prototype.click = function captured(this: HTMLAnchorElement) {
    if (this.download === "" || !this.href.startsWith("blob:")) {
      click.call(this);
      return;
    }
    // A revoked URL gives no file.
    const blob = blobs.get(this.href);
    if (blob === undefined) return;
    const name = this.download;
    downloads.push(blob.arrayBuffer().then(async (buffer) => ({
      name,
      bytes: new Uint8Array(buffer),
      sha256: [...new Uint8Array(await crypto.subtle.digest("SHA-256", buffer))]
        .map((byte) => byte.toString(16).padStart(2, "0")).join(""),
    })));
  };
  return {
    count: () => downloads.length,
    downloads: () => Promise.all(downloads),
    stop: () => {
      realm.URL.createObjectURL = create;
      realm.URL.revokeObjectURL = revoke;
      realm.HTMLAnchorElement.prototype.click = click;
    },
  };
}
