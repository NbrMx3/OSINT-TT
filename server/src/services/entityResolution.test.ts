import assert from "node:assert/strict";
import test from "node:test";
import { EntityType } from "@prisma/client";
import { buildResolutionMetadata, findResolutionCandidates, normalizeEntityValue } from "./entityResolution";

test("normalizes exact domain, email, username, IP, website, and organization identifiers", () => {
  assert.equal(normalizeEntityValue(EntityType.DOMAIN, "HTTPS://Example.COM./path"), "example.com");
  assert.equal(normalizeEntityValue(EntityType.EMAIL, " Analyst@Example.COM "), "analyst@example.com");
  assert.equal(normalizeEntityValue(EntityType.USERNAME, "@CaseUser"), "caseuser");
  assert.equal(normalizeEntityValue(EntityType.IP, "2001:0db8:0:0:0:0:0:1"), "2001:db8::1");
  assert.equal(normalizeEntityValue(EntityType.WEBSITE, "HTTPS://Example.com:443/path/"), "https://example.com/path");
  assert.equal(normalizeEntityValue(EntityType.ORGANIZATION, " Example   Org "), "example org");
});

test("records explainable exact identifier confidence and aliases", () => {
  const resolution = buildResolutionMetadata(EntityType.ORGANIZATION, "Example Org", ["Example Incorporated", "example org"]);
  assert.equal(resolution.confidence, 1);
  assert.equal(resolution.method, "normalized_exact_identifier");
  assert.deepEqual(resolution.aliases, ["example incorporated"]);
  assert.match(resolution.rationale, /not a person or ownership attribution/);
});

test("suggests shared aliases with explicit review confidence and rationale", () => {
  const candidates = findResolutionCandidates([
    { id: "one", type: EntityType.ORGANIZATION, value: "Example One", name: null, metadata: { aliases: ["Example Group"] } },
    { id: "two", type: EntityType.ORGANIZATION, value: "Example Two", name: null, metadata: { aliases: ["EXAMPLE GROUP"] } },
    { id: "three", type: EntityType.ORGANIZATION, value: "Another Org", name: null, metadata: null },
  ]);
  assert.equal(candidates.length, 1);
  assert.deepEqual(candidates[0].entityIds, ["one", "two"]);
  assert.equal(candidates[0].confidence, 0.95);
  assert.match(candidates[0].rationale, /review before merging/);
});

test("suggests alias-to-canonical matches without silently merging", () => {
  const candidates = findResolutionCandidates([
    { id: "one", type: EntityType.ORGANIZATION, value: "Example Incorporated", name: null, metadata: { aliases: ["Example Group"] } },
    { id: "two", type: EntityType.ORGANIZATION, value: "Example Group", name: null, metadata: null },
  ]);
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].method, "shared_alias");
  assert.deepEqual(candidates[0].entityIds, ["one", "two"]);
});

test("does not resolve people from name-only matches", () => {
  const resolution = buildResolutionMetadata(EntityType.PERSON, "Alex Example");
  assert.equal(resolution.confidence, 0);
  assert.equal(resolution.method, "name_only_not_resolved");
  assert.equal(findResolutionCandidates([
    { id: "one", type: EntityType.PERSON, value: "Alex Example", name: null, metadata: null },
    { id: "two", type: EntityType.PERSON, value: " alex   example ", name: null, metadata: null },
  ]).length, 0);
});
