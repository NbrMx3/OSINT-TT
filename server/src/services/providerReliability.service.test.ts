import assert from "node:assert/strict";
import test from "node:test";
import { calculateConfidenceScore, calculateFreshnessScore, calculateReliabilityScore, getCorroborationCounts, normalizeClaim } from "./providerReliabilityScoring";

test("uses a smoothed provider success rate until observations accumulate", () => {
  assert.equal(calculateReliabilityScore(0, 0), 50);
  assert.equal(calculateReliabilityScore(9, 10), 83);
  assert.equal(calculateReliabilityScore(0, 10), 8);
});

test("decays successful source freshness with a seven-day half-life", () => {
  const now = new Date("2026-12-01T00:00:00.000Z");
  assert.equal(calculateFreshnessScore(new Date(now.getTime()), now), 100);
  assert.equal(calculateFreshnessScore(new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000), now), 50);
  assert.equal(calculateFreshnessScore(null, now), 0);
});

test("keeps heuristic confidence within its 0-100 score range", () => {
  assert.equal(calculateConfidenceScore(100, 100, 0), 50);
  assert.equal(calculateConfidenceScore(80, 50, 3), 40);
  assert.equal(calculateConfidenceScore(100, 100, 99), 100);
});

test("counts corroboration only when independent sources share an observed claim", () => {
  const counts = getCorroborationCounts([
    { key: "source-a", status: "available", claims: new Set([normalizeClaim("NS1.EXAMPLE.NET")]) },
    { key: "source-b", status: "available", claims: new Set([normalizeClaim("ns1.example.net")]) },
    { key: "source-c", status: "available", claims: new Set([normalizeClaim("different.example.net")]) },
    { key: "source-d", status: "unavailable", claims: new Set([normalizeClaim("ns1.example.net")]) },
  ]);
  assert.equal(counts.get("source-a"), 1);
  assert.equal(counts.get("source-b"), 1);
  assert.equal(counts.get("source-c"), 0);
  assert.equal(counts.has("source-d"), false);
});
