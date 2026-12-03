import { describe, expect, it } from "vitest";
import { renderClaimPage } from "../src/worker/inbox";

describe("claim page", () => {
  it("uses the claim shell rather than the inbox shell", () => {
    const html = renderClaimPage({});
    expect(html).toContain("<title>Claim username | Hack and Chat</title>");
  });
});
