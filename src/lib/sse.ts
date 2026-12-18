/**
 * Parses a text/event-stream body into the `data:` payload of each event.
 * Handles events split across network chunks and both LF and CRLF line endings.
 */
export async function* parseSse(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let boundary = findBoundary(buffer);
      while (boundary) {
        const chunk = buffer.slice(0, boundary.index);
        buffer = buffer.slice(boundary.index + boundary.length);
        const data = dataFromEvent(chunk);
        if (data !== null) yield data;
        boundary = findBoundary(buffer);
      }
    }

    buffer += decoder.decode();
    for (const chunk of buffer.split(/\r?\n\r?\n/)) {
      const data = dataFromEvent(chunk);
      if (data !== null) yield data;
    }
  } finally {
    reader.releaseLock();
  }
}

function findBoundary(buffer: string): { index: number; length: number } | null {
  const match = /\r?\n\r?\n/.exec(buffer);
  return match && match.index !== undefined
    ? { index: match.index, length: match[0].length }
    : null;
}

function dataFromEvent(chunk: string): string | null {
  const data: string[] = [];
  for (const line of chunk.split(/\r?\n/)) {
    if (!line.startsWith("data:")) continue;
    data.push(line.slice(5).replace(/^ /, ""));
  }
  if (data.length === 0) return null;
  const payload = data.join("\n");
  return payload === "[DONE]" ? null : payload;
}
