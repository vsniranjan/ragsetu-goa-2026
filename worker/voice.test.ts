import { describe, expect, it } from "vitest";
import { toAudioArrayBuffer } from "./voice";

describe("toAudioArrayBuffer", () => {
  it("copies only the addressed bytes from a binary view", async () => {
    const source = new Uint8Array([1, 2, 3, 4]);
    const result = await toAudioArrayBuffer(source.subarray(1, 3));
    expect([...new Uint8Array(result)]).toEqual([2, 3]);
  });

  it("accepts Blob frames", async () => {
    const result = await toAudioArrayBuffer(new Blob([new Uint8Array([5, 6])]));
    expect([...new Uint8Array(result)]).toEqual([5, 6]);
  });

  it("rejects non-binary frames", async () => {
    await expect(toAudioArrayBuffer("audio")).rejects.toMatchObject({ code: "BAD_INPUT" });
  });
});
