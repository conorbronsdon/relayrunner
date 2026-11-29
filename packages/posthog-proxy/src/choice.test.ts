import { describe, expect, test } from "vitest";
import { analyticsTurnedOff, sharedDomain } from "./choice.ts";

describe("analytics choice", () => {
  test("shares the choice between the site and the dashboard", () => {
    expect(sharedDomain("relayrunner.dev")).toBe("relayrunner.dev");
    expect(sharedDomain("app.relayrunner.dev")).toBe("relayrunner.dev");
    expect(sharedDomain("app.relayrunner.app")).toBe("relayrunner.app");
  });

  test("reads the opt-out cookie among others", () => {
    expect(analyticsTurnedOff("")).toBe(false);
    expect(analyticsTurnedOff("rr_signed_in=1")).toBe(false);
    expect(analyticsTurnedOff("rr_signed_in=1; rr_analytics=off")).toBe(true);
    expect(analyticsTurnedOff("rr_analytics=")).toBe(false);
    expect(analyticsTurnedOff("xrr_analytics=off")).toBe(false);
  });
});
