import { describe, expect, it } from "vitest";
import { parseSse } from "../src/lib/sse";

const encoder = new TextEncoder();

function streamFrom(chunks: string[]): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

async function collect(body: ReadableStream<Uint8Array>): Promise<string[]> {
  const events: string[] = [];
  for await (const data of parseSse(body)) events.push(data);
  return events;
}

describe("parseSse", () => {
  it("parses events split across arbitrary chunks", async () => {
    const events = await collect(streamFrom(['data: {"a"', ':1}\n\ndata: {"b":2}\n', "\n"]));
    expect(events).toEqual(['{"a":1}', '{"b":2}']);
  });

  it("handles CRLF boundaries split between chunks", async () => {
    const events = await collect(streamFrom(["data: one\r", "\n\r", "\ndata: two\r\n\r\n"]));
    expect(events).toEqual(["one", "two"]);
  });

  it("joins multi-line data and ignores comments and other fields", async () => {
    const events = await collect(
      streamFrom([": keep-alive\nevent: message\ndata: line1\ndata: line2\n\ndata: x\n\n"]),
    );
    expect(events).toEqual(["line1\nline2", "x"]);
  });

  it("skips the [DONE] sentinel", async () => {
    const events = await collect(streamFrom(["data: a\n\ndata: [DONE]\n\ndata: b\n\n"]));
    expect(events).toEqual(["a", "b"]);
  });

  it("flushes a trailing event without a blank line", async () => {
    const events = await collect(streamFrom(["data: last"]));
    expect(events).toEqual(["last"]);
  });

  it("decodes multi-byte characters split across chunks", async () => {
    const bytes = encoder.encode("data: żółć\n\n");
    const split = Math.floor(bytes.length / 2);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, split));
        controller.enqueue(bytes.slice(split));
        controller.close();
      },
    });
    expect(await collect(stream)).toEqual(["żółć"]);
  });
});
