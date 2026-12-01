import { isIPv4, isIPv6 } from "node:net";
import { EntityType } from "@prisma/client";

export interface ResolutionEntity {
  id: string;
  type: EntityType;
  value: string;
  name: string | null;
  metadata: unknown;
}

export interface ResolutionCandidate {
  entityIds: string[];
  type: EntityType;
  confidence: number;
  method: "normalized_identifier" | "shared_alias";
  rationale: string;
}

export function normalizeEntityValue(type: EntityType, input: string): string {
  const value = input.normalize("NFKC").trim();
  if (type === EntityType.DOMAIN) {
    try { return new URL(value.includes("://") ? value : `https://${value}`).hostname.toLowerCase().replace(/\.$/, ""); }
    catch { return value.toLowerCase().replace(/\.$/, ""); }
  }
  if (type === EntityType.EMAIL) {
    const separator = value.lastIndexOf("@");
    return separator > 0 ? `${value.slice(0, separator).toLowerCase()}@${value.slice(separator + 1).toLowerCase()}` : value.toLowerCase();
  }
  if (type === EntityType.USERNAME) return value.replace(/^@/, "").toLowerCase();
  if (type === EntityType.IP) return normalizeIp(value);
  if (type === EntityType.WEBSITE) return normalizeWebsite(value);
  if (type === EntityType.ORGANIZATION || type === EntityType.PERSON) return value.replace(/\s+/g, " ").toLowerCase();
  return value.replace(/\s+/g, " ").toLowerCase();
}

export function buildResolutionMetadata(type: EntityType, value: string, aliases: string[] = []) {
  const normalizedValue = normalizeEntityValue(type, value);
  return {
    confidence: type === EntityType.PERSON ? 0 : 1,
    method: type === EntityType.PERSON ? "name_only_not_resolved" : "normalized_exact_identifier",
    rationale: type === EntityType.PERSON
      ? "Name-only values are not automatically deduplicated because a name match does not establish identity."
      : `Exact ${type.toLowerCase()} identifier after type-specific normalization; this resolves a record, not a person or ownership attribution.`,
    normalizedValue,
    aliases: normalizeAliases(type, value, aliases),
  };
}

export function findResolutionCandidates(entities: ResolutionEntity[]): ResolutionCandidate[] {
  const candidates = new Map<string, ResolutionCandidate>();
  const byIdentifier = new Map<string, ResolutionEntity[]>();
  const byAlias = new Map<string, ResolutionEntity[]>();

  for (const entity of entities) {
    const normalized = normalizeEntityValue(entity.type, entity.value);
    if (entity.type !== EntityType.PERSON) addGroup(byIdentifier, `${entity.type}:${normalized}`, entity);
    for (const alias of aliasesFrom(entity.metadata)) {
      const normalizedAlias = normalizeEntityValue(entity.type, alias);
      if (normalizedAlias && normalizedAlias !== normalized) addGroup(byAlias, `${entity.type}:${normalizedAlias}`, entity);
    }
  }

  for (const [key, matches] of byIdentifier) {
    if (matches.length < 2) continue;
    candidates.set(key, {
      entityIds: matches.map((entity) => entity.id),
      type: matches[0].type,
      confidence: 1,
      method: "normalized_identifier",
      rationale: `All values normalize to "${normalizeEntityValue(matches[0].type, matches[0].value)}" using ${matches[0].type.toLowerCase()} comparison rules.`,
    });
  }
  for (const [key, matches] of byAlias) {
    const identifiers = byIdentifier.get(key) ?? [];
    if (identifiers.length > 1) continue;
    const unique = [...new Map([...matches, ...identifiers].map((entity) => [entity.id, entity])).values()];
    if (unique.length < 2) continue;
    candidates.set(`alias:${key}`, {
      entityIds: unique.map((entity) => entity.id),
      type: unique[0].type,
      confidence: 0.95,
      method: "shared_alias",
      rationale: `Distinct ${unique[0].type.toLowerCase()} records share the normalized value "${key.slice(key.indexOf(":") + 1)}" through an alias or primary value; review before merging.`,
    });
  }
  return [...candidates.values()];
}

export function normalizeAliases(type: EntityType, value: string, aliases: string[]): string[] {
  const primary = normalizeEntityValue(type, value);
  return [...new Set(aliases.map((alias) => normalizeEntityValue(type, alias)).filter((alias) => alias && alias !== primary))].slice(0, 50);
}

function normalizeIp(value: string): string {
  const unwrapped = value.replace(/^\[|\]$/g, "");
  if (isIPv4(unwrapped)) return unwrapped.split(".").map((part) => String(Number(part))).join(".");
  if (!isIPv6(unwrapped)) return unwrapped.toLowerCase();
  const expanded = expandIpv6(unwrapped);
  if (!expanded) return unwrapped.toLowerCase();
  const words = expanded.split(":").map((part) => Number.parseInt(part, 16));
  let bestStart = -1;
  let bestLength = 1;
  for (let index = 0; index < words.length;) {
    if (words[index] !== 0) { index += 1; continue; }
    let end = index;
    while (end < words.length && words[end] === 0) end += 1;
    if (end - index > bestLength) { bestStart = index; bestLength = end - index; }
    index = end;
  }
  if (bestStart < 0) return words.map((word) => word.toString(16)).join(":");
  const before = words.slice(0, bestStart).map((word) => word.toString(16)).join(":");
  const after = words.slice(bestStart + bestLength).map((word) => word.toString(16)).join(":");
  return `${before}::${after}`;
}

function expandIpv6(value: string): string | null {
  let input = value.toLowerCase();
  if (input.includes(".")) {
    const lastColon = input.lastIndexOf(":");
    const ipv4 = input.slice(lastColon + 1);
    if (!isIPv4(ipv4)) return null;
    const octets = ipv4.split(".").map(Number);
    const replacement = `${((octets[0] << 8) | octets[1]).toString(16)}:${((octets[2] << 8) | octets[3]).toString(16)}`;
    input = `${input.slice(0, lastColon + 1)}${replacement}`;
  }
  const halves = input.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - left.length - right.length;
  if ((halves.length === 1 && missing !== 0) || (halves.length === 2 && missing < 1)) return null;
  return [...left, ...Array(missing).fill("0"), ...right].map((word) => Number.parseInt(word, 16).toString(16)).join(":");
}

function normalizeWebsite(value: string): string {
  try {
    const url = new URL(value.includes("://") ? value : `https://${value}`);
    url.hostname = url.hostname.toLowerCase();
    url.hash = "";
    if ((url.protocol === "https:" && url.port === "443") || (url.protocol === "http:" && url.port === "80")) url.port = "";
    if (url.pathname !== "/") url.pathname = url.pathname.replace(/\/+$/, "") || "/";
    else url.pathname = "";
    return url.toString().replace(/\/$/, "");
  } catch {
    return value.toLowerCase().replace(/\/+$/, "");
  }
}

function aliasesFrom(value: unknown): string[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  const aliases = (value as Record<string, unknown>).aliases;
  return Array.isArray(aliases) ? aliases.filter((alias): alias is string => typeof alias === "string" && Boolean(alias.trim())) : [];
}

function addGroup(groups: Map<string, ResolutionEntity[]>, key: string, entity: ResolutionEntity) {
  const matches = groups.get(key);
  if (matches) matches.push(entity);
  else groups.set(key, [entity]);
}
