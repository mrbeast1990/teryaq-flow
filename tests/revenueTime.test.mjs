import test from "node:test";
import assert from "node:assert/strict";
import { formatMovementTime } from "../src/lib/revenueTime.ts";

test("list and invoice preserve the same local clock across client time zones", () => {
  const original = process.env.TZ;
  try {
    for (const zone of ["Africa/Tripoli", "UTC", "America/New_York"]) {
      process.env.TZ = zone;
      for (const [time, expected] of [["18:31:18", "6:31 م"], ["08:05:12", "8:05 ص"]]) {
        assert.equal(formatMovementTime("2026-12-27 " + time), expected);
        assert.equal(formatMovementTime("2026-12-27T" + time + ".000Z"), expected);
      }
    }
  } finally {
    if (original === undefined) delete process.env.TZ;
    else process.env.TZ = original;
  }
});

test("no invented time for date-only, midnight sentinel or missing values", () => {
  for (const value of [null, undefined, "2026-12-27", "2026-12-27 00:00:00", "invalid"])
    assert.equal(formatMovementTime(value), null);
});
