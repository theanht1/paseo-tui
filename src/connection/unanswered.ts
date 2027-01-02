import { UnansweredError } from "./ports.js";

/**
 * The client does not export its connection errors. It marks a request it had already handed
 * to the lost connection with an unknown outcome; a timeout never says.
 */
function asUnanswered(error: unknown): unknown {
  if (!(error instanceof Error) || error.name !== "DaemonConnectionError")
    return error;
  const lost = "outcome" in error && error.outcome === "unknown";
  const late = "code" in error && error.code === "DAEMON_REQUEST_TIMEOUT";
  return lost || late
    ? new UnansweredError(error.message, { cause: error })
    : error;
}
/** Rejects with `UnansweredError` when the host may have acted on the request all the same. */
export async function answered<T>(request: Promise<T>): Promise<T> {
  try {
    return await request;
  } catch (error) {
    throw asUnanswered(error);
  }
}
