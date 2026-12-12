import { describe, expect, it } from "vitest";
import { GET, POST } from "./route";

describe("App Router tRPC endpoint", () => {
  it("rejects unknown initial fields with a sanitized response", async () => {
    const response = await GET(
      new Request(
        `http://localhost/api/trpc/initial?input=${encodeURIComponent(JSON.stringify({ limit: 1, password: "private-value" }))}`,
      ),
    );
    expect(response.status).toBe(400);
    const text = await response.text();
    expect(text).toContain("Read failed: validation");
    expect(text).not.toMatch(/private-value|password|stack|cause/);
  });
  it("exposes no write procedure or echoed path", async () => {
    const response = await POST(
      new Request("http://localhost/api/trpc/private-value", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      }),
    );
    expect(response.status).toBe(404);
    const text = await response.text();
    expect(text).toContain("Request failed");
    expect(text).not.toMatch(/private-value|stack|cause/);
  });
});
