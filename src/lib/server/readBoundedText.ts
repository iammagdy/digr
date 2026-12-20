export type BoundedTextResult =
  | { ok: true; text: string }
  | { ok: false; reason: "too_large" };

/**
 * Reads a UTF-8 body up to `maxBytes` bytes without buffering unbounded chunks
 * or trusting forged/absent Content-Length headers.
 */
export async function readBoundedText(
  input: Pick<Response, "headers" | "body">,
  maxBytes: number
): Promise<BoundedTextResult> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
    throw new RangeError("maxBytes must be a positive safe integer");
  }

  const rawLength = input.headers.get("content-length")?.trim() ?? "";
  if (/^\d+$/.test(rawLength)) {
    if (BigInt(rawLength) > BigInt(maxBytes)) {
      if (input.body) {
        void input.body.cancel().catch(() => {});
      }
      return { ok: false, reason: "too_large" };
    }
  }

  if (!input.body) {
    return { ok: true, text: "" };
  }

  const reader = input.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: false });
  let totalBytes = 0;
  let text = "";

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      if (totalBytes + value.byteLength > maxBytes) {
        void reader.cancel().catch(() => {});
        return { ok: false, reason: "too_large" };
      }

      totalBytes += value.byteLength;
      text += decoder.decode(value, { stream: true });
    }

    text += decoder.decode();
    return { ok: true, text };
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* lock may already be released after cancel */
    }
  }
}
