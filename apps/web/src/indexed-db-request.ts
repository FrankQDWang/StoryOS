/** Gives the result of an IndexedDB request. */
export function requestResult<Result>(request: IDBRequest<Result>): Promise<Result> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

/** Resolves when an IndexedDB transaction commits. */
export function transactionResult(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(
      transaction.error ?? new Error("IndexedDB transaction aborted"),
    );
    // The transaction has the error of a failed request only later, at its abort.
    transaction.onerror = (event) => reject(
      (event.target as IDBRequest).error ?? new Error("IndexedDB transaction failed"),
    );
  });
}
