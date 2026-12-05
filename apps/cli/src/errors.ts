/** Bad invocation (exit code 2), as opposed to a failure while doing the work (exit 1). */
export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}
