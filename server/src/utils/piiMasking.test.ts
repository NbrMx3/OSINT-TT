import assert from "node:assert/strict";
import test from "node:test";
import { maskPiiInData } from "./piiMasking";

test("masks email and phone values recursively in exported data", () => {
  const masked = maskPiiInData({
    owner: { name: "Analyst One", email: "analyst@example.org" },
    note: "Contact analyst@example.org at +1 (415) 555-2671",
    username: "public-handle",
  });
  assert.deepEqual(masked, {
    owner: { name: "[REDACTED]", email: "a***@example.org" },
    note: "Contact a***@example.org at ***71",
    username: "[REDACTED]",
  });
});

test("leaves non-PII text and date fields unchanged", () => {
  const date = new Date("2026-01-02T03:04:05.000Z");
  assert.deepEqual(maskPiiInData({ title: "Investigation 42", createdAt: date }), { title: "Investigation 42", createdAt: date });
});
