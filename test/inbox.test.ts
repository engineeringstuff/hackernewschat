import { describe, expect, it } from "vitest";
import { renderClaimPage } from "../src/worker/inbox";

describe("claim page", () => {
  it("uses the claim shell rather than the inbox shell", () => {
    const html = renderClaimPage({});
    expect(html).toContain("<title>Link username | Hack and Chat</title>");
  });

  it("explains the benefits of creating an account", () => {
    const html = renderClaimPage({});
    expect(html).toContain("What you get");
    expect(html).toContain("Reply inbox");
    expect(html).toContain("Replies to your comments in one private place.");
    expect(html).toContain("Story watches");
    expect(html).not.toContain("Topic follows");
  });

  it("hides the account benefits after a username is linked", () => {
    expect(renderClaimPage({ username: "alice" })).not.toContain("What you get");
  });
});
