const READ_ATTEMPTS = 3;

/** Does the read again after a failure, at most two more times, with a wait of 500 ms and then of 1000 ms. */
export async function readAgainAfterFailure<Value>(read: () => Promise<Value>): Promise<Value> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await read();
    } catch (error: unknown) {
      if (attempt === READ_ATTEMPTS) throw error;
      await new Promise((resolve) => setTimeout(resolve, attempt * 500));
    }
  }
}
