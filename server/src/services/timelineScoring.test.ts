import assert from "node:assert/strict";
import test from "node:test";
import { describeDomainChange, summarizeDomainChange, type DomainSnapshot } from "./timelineScoring";

const original: DomainSnapshot = {
  registrar: "Example Registrar",
  expirationDate: "2027-01-01",
  nameservers: ["ns1.example.net", "ns2.example.net"],
  associatedIps: ["192.0.2.1"],
};

test("detects domain registration, nameserver, and address changes", () => {
  const current: DomainSnapshot = {
    registrar: "New Registrar",
    expirationDate: "2028-01-01",
    nameservers: ["ns3.example.net"],
    associatedIps: ["192.0.2.2"],
  };
  assert.deepEqual(summarizeDomainChange(original, current), ["Registrar", "Expiration date", "Nameservers", "Associated IP addresses"]);
  assert.match(describeDomainChange(original, current), /Example Registrar → New Registrar/);
  assert.match(describeDomainChange(original, current), /192\.0\.2\.1 → 192\.0\.2\.2/);
});

test("ignores ordering differences in DNS and address observations", () => {
  assert.deepEqual(summarizeDomainChange(original, {
    ...original,
    nameservers: [...original.nameservers].reverse(),
    associatedIps: [...original.associatedIps],
  }), []);
});

test("does not interpret missing observations as confirmed domain changes", () => {
  assert.deepEqual(summarizeDomainChange(original, {
    registrar: null,
    expirationDate: null,
    nameservers: [],
    associatedIps: [],
  }), []);
});
