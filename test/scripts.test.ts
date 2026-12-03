// @vitest-environment node
import { describe, expect, it } from "vitest";
import calibrate from "../scripts/calibrate.sh?raw";
import rollback from "../scripts/rollback.sh?raw";
import smoke from "../scripts/smoke.sh?raw";

describe("operator scripts", () => {
  it("keeps the calibration and rollback guards", () => {
    expect(calibrate).toContain("TYPESAFE_API_KEY");
    expect(calibrate).toContain("TOPIC_CALIBRATE=1");
    expect(smoke).toContain("SKIP_INDEXNOW_CHECK");
    expect(rollback).toContain("SKIP_INDEXNOW_CHECK=1");
  });
});
