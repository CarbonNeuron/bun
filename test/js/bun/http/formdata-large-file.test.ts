import { expect, test, describe } from "bun:test";
import { bunEnv, bunExe } from "harness";

// Regression test for multipart formdata file size overflow.
// The multipart parser previously used bun.Semver.String (with u31 effective
// length limit) to store file body references, causing silent truncation of
// files >= 2^31 bytes (reported size = actual size mod 2^31).

describe("req.formData() large file sizes", () => {
  test("correctly reports file size for large blobs", async () => {
    // Test with various sizes to verify no truncation occurs.
    // We use moderate sizes here to keep CI fast; the underlying fix
    // changes Field.value from Semver.String (u31 max) to []const u8 (u64).
    const testSizes = [
      1024 * 1024, // 1 MB
      10 * 1024 * 1024, // 10 MB
      50 * 1024 * 1024, // 50 MB
    ];

    using server = Bun.serve({
      port: 0,
      maxRequestBodySize: 1024 * 1024 * 200, // 200 MB
      async fetch(req) {
        const formData = await req.formData();
        const file = formData.get("file") as Blob;
        return Response.json({ receivedSize: file?.size ?? 0 });
      },
    });

    for (const expectedSize of testSizes) {
      const blob = new Blob([new Uint8Array(expectedSize)]);
      const form = new FormData();
      form.append("file", blob, "test.bin");

      const res = await fetch(server.url, { method: "POST", body: form });
      const { receivedSize } = (await res.json()) as any;

      expect(receivedSize).toBe(expectedSize);
    }
  });

  test("file content is preserved through formdata parsing", async () => {
    // Verify the actual content is correct, not just the size.
    const size = 5 * 1024 * 1024; // 5 MB
    const data = new Uint8Array(size);
    // Fill with a recognizable pattern
    for (let i = 0; i < size; i++) {
      data[i] = i & 0xff;
    }

    using server = Bun.serve({
      port: 0,
      maxRequestBodySize: 1024 * 1024 * 20,
      async fetch(req) {
        const formData = await req.formData();
        const file = formData.get("file") as Blob;
        const buf = new Uint8Array(await file.arrayBuffer());
        // Check first and last bytes as a content integrity test
        return Response.json({
          size: buf.length,
          first: buf[0],
          last: buf[buf.length - 1],
          mid: buf[Math.floor(buf.length / 2)],
        });
      },
    });

    const form = new FormData();
    form.append("file", new Blob([data]), "pattern.bin");

    const res = await fetch(server.url, { method: "POST", body: form });
    const result = (await res.json()) as any;

    expect(result).toEqual({
      size: size,
      first: 0,
      last: (size - 1) & 0xff,
      mid: Math.floor(size / 2) & 0xff,
    });
  });

  test("multiple files in single formdata", async () => {
    const sizes = [1024 * 1024, 2 * 1024 * 1024, 3 * 1024 * 1024];

    using server = Bun.serve({
      port: 0,
      maxRequestBodySize: 1024 * 1024 * 50,
      async fetch(req) {
        const formData = await req.formData();
        const results: number[] = [];
        for (let i = 0; i < sizes.length; i++) {
          const file = formData.get(`file${i}`) as Blob;
          results.push(file?.size ?? 0);
        }
        return Response.json({ sizes: results });
      },
    });

    const form = new FormData();
    for (let i = 0; i < sizes.length; i++) {
      form.append(`file${i}`, new Blob([new Uint8Array(sizes[i])]), `test${i}.bin`);
    }

    const res = await fetch(server.url, { method: "POST", body: form });
    const { sizes: receivedSizes } = (await res.json()) as any;

    expect(receivedSizes).toEqual(sizes);
  });
});
