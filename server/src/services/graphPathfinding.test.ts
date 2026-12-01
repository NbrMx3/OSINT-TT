import assert from "node:assert/strict";
import test from "node:test";
import { findShortestPath, type PathEdge } from "./graphPathfinding";

const edges: PathEdge[] = [
  { id: "ab", fromEntityId: "a", toEntityId: "b", type: "resolves_to", confidence: 0.9, evidence: [{}] },
  { id: "bc", fromEntityId: "b", toEntityId: "c", type: "associated_with", confidence: 0.8, evidence: [{}] },
  { id: "ad", fromEntityId: "a", toEntityId: "d", type: "related_to", confidence: 0.4, evidence: [] },
  { id: "dc", fromEntityId: "d", toEntityId: "c", type: "related_to", confidence: 0.4, evidence: [] },
];

test("finds the shortest path treating relationship links as traversable in either direction", () => {
  assert.deepEqual(findShortestPath(edges, "a", "c")?.map((edge) => edge.id), ["ab", "bc"]);
  assert.equal(findShortestPath(edges, "a", "c", { minimumConfidence: 0, maxHops: 1 }), null);
});

test("applies relationship type, confidence, and evidence filters before pathfinding", () => {
  assert.deepEqual(findShortestPath(edges, "a", "c", {
    minimumConfidence: 0.7,
    relationshipTypes: new Set(["resolves_to", "associated_with"]),
    evidenceBackedOnly: true,
  })?.map((edge) => edge.id), ["ab", "bc"]);
  assert.equal(findShortestPath(edges, "a", "c", { minimumConfidence: 0.95 }), null);
});

test("returns an empty path for the same start and destination", () => {
  assert.deepEqual(findShortestPath(edges, "a", "a"), []);
});
