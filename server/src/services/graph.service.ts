import { EntityType, Prisma } from "@prisma/client";
import { prisma } from "../config/prisma";
import { AppError } from "../utils/appError";
import { buildResolutionMetadata, findResolutionCandidates, normalizeAliases, normalizeEntityValue } from "./entityResolution";
import { findShortestPath } from "./graphPathfinding";

type EntityInput = { type: EntityType; value: string; name?: string; metadata?: Record<string, unknown>; investigationId?: string };
type RelationshipInput = { fromEntityId: string; toEntityId: string; type: string; confidence: number; sourceReferences?: unknown[]; evidenceQuality?: number; corroborationScore?: number; freshnessScore?: number; metadata?: Record<string, unknown> };

export async function listGraph(tenantId: string, investigationId?: string, type?: EntityType) {
  const relatedEntityIds = investigationId
    ? await prisma.relationship.findMany({
      where: { tenantId, investigationId },
      select: { fromEntityId: true, toEntityId: true },
    }).then((items) => [...new Set(items.flatMap((item) => [item.fromEntityId, item.toEntityId]))])
    : [];
  const entities = await prisma.entity.findMany({
    where: {
      tenantId,
      ...(investigationId ? { OR: [{ investigationId }, { id: { in: relatedEntityIds } }] } : {}),
      ...(type ? { type } : {}),
    },
    include: { findings: { select: { id: true, title: true, severity: true } }, relationshipsFrom: { include: { toEntity: true, evidence: true } }, relationshipsTo: { include: { fromEntity: true, evidence: true } } },
    orderBy: { updatedAt: "desc" }, take: 1000,
  });
  const entityIds = new Set(entities.map((entity) => entity.id));
  const relationships = await prisma.relationship.findMany({
    where: { tenantId, ...(investigationId ? { investigationId } : {}), fromEntityId: { in: [...entityIds] }, toEntityId: { in: [...entityIds] } },
    include: { fromEntity: true, toEntity: true, evidence: { select: { id: true, sourceUrl: true, title: true, contentHash: true, collectedAt: true } } },
    orderBy: { confidence: "desc" }, take: 2000,
  });
  return { entities, relationships, resolutionCandidates: findResolutionCandidates(entities) };
}

export async function createEntity(tenantId: string, input: EntityInput) {
  const value = normalizeEntityValue(input.type, input.value);
  if (!value || value.length > 2048) throw new AppError(400, "Entity value is required and must be 2048 characters or fewer", "INVALID_ENTITY");
  const existing = input.type === EntityType.PERSON
    ? null
    : await prisma.entity.findFirst({ where: { tenantId, type: input.type, value: { equals: value, mode: "insensitive" } }, orderBy: { createdAt: "asc" } });
  const inputMetadata = input.metadata ?? {};
  const aliases = normalizeAliases(input.type, value, [
    ...(Array.isArray(inputMetadata.aliases) ? inputMetadata.aliases.filter((alias): alias is string => typeof alias === "string") : []),
    ...(input.value.trim() !== value ? [input.value.trim()] : []),
  ]);
  const resolution = buildResolutionMetadata(input.type, value, aliases);
  if (existing) {
    const existingMetadata = record(existing.metadata);
    const existingAliases = Array.isArray(existingMetadata.aliases) ? existingMetadata.aliases.filter((alias): alias is string => typeof alias === "string") : [];
    const mergedAliases = normalizeAliases(input.type, value, [...existingAliases, ...aliases]);
    const investigationIds = [...new Set([
      ...(Array.isArray(existingMetadata.investigationIds) ? existingMetadata.investigationIds.filter((id): id is string => typeof id === "string") : []),
      ...(existing.investigationId ? [existing.investigationId] : []),
      ...(input.investigationId ? [input.investigationId] : []),
    ])];
    return prisma.entity.update({ where: { id: existing.id }, data: {
      name: input.name ?? existing.name,
      metadata: {
        ...existingMetadata,
        ...inputMetadata,
        aliases: mergedAliases,
        investigationIds,
        resolution: buildResolutionMetadata(input.type, value, mergedAliases),
      } as Prisma.InputJsonValue,
      ...(!existing.investigationId && input.investigationId ? { investigationId: input.investigationId } : {}),
    } });
  }
  return prisma.entity.create({ data: {
    tenantId, type: input.type, value, name: input.name,
    metadata: { ...inputMetadata, aliases, resolution } as Prisma.InputJsonValue,
    investigationId: input.investigationId,
  } });
}

export async function createRelationship(tenantId: string, investigationId: string | undefined, input: RelationshipInput) {
  if (input.fromEntityId === input.toEntityId) throw new AppError(400, "An entity cannot be related to itself", "INVALID_RELATIONSHIP");
  const entities = await prisma.entity.findMany({ where: { tenantId, id: { in: [input.fromEntityId, input.toEntityId] } }, select: { id: true } });
  if (entities.length !== 2) throw new AppError(404, "Both relationship entities must belong to this tenant", "ENTITY_NOT_FOUND");
  const confidence = clamp(input.confidence);
  const existing = await prisma.relationship.findFirst({ where: { tenantId, fromEntityId: input.fromEntityId, toEntityId: input.toEntityId, type: input.type } });
  if (existing) return prisma.relationship.update({ where: { id: existing.id }, data: relationshipData(input, confidence) });
  return prisma.relationship.create({ data: { tenantId, investigationId, ...relationshipData(input, confidence), evidence: { create: evidenceData(tenantId, input) } } });
}

export async function saveLayout(tenantId: string, input: { name: string; investigationId?: string; nodes: unknown; edges: unknown }) {
  if (!input.name.trim() || !Array.isArray(input.nodes) || !Array.isArray(input.edges)) throw new AppError(400, "A layout name, nodes array, and edges array are required", "INVALID_GRAPH_LAYOUT");
  return prisma.graphLayout.create({ data: { tenantId, name: input.name.trim().slice(0, 120), investigationId: input.investigationId, nodes: input.nodes as Prisma.InputJsonValue, edges: input.edges as Prisma.InputJsonValue } });
}

export async function listLayouts(tenantId: string, investigationId?: string) {
  return prisma.graphLayout.findMany({ where: { tenantId, ...(investigationId ? { investigationId } : {}) }, orderBy: { updatedAt: "desc" }, take: 50 });
}

export async function createGraphSnapshot(tenantId: string, name: string, investigationId?: string) {
  if (investigationId) {
    const investigation = await prisma.investigation.findFirst({ where: { id: investigationId, tenantId }, select: { id: true } });
    if (!investigation) throw new AppError(404, "Investigation not found", "INVESTIGATION_NOT_FOUND");
  }
  const graph = await listGraph(tenantId, investigationId);
  return prisma.graphSnapshot.create({
    data: {
      tenantId,
      name: name.trim().slice(0, 120),
      investigationId,
      entityCount: graph.entities.length,
      relationshipCount: graph.relationships.length,
      entities: graph.entities as unknown as Prisma.InputJsonArray,
      relationships: graph.relationships as unknown as Prisma.InputJsonArray,
      resolutionCandidates: graph.resolutionCandidates as unknown as Prisma.InputJsonArray,
    },
    select: { id: true, name: true, investigationId: true, entityCount: true, relationshipCount: true, capturedAt: true },
  });
}

export async function listGraphSnapshots(tenantId: string, investigationId?: string) {
  return prisma.graphSnapshot.findMany({
    where: { tenantId, ...(investigationId ? { investigationId } : {}) },
    select: { id: true, name: true, investigationId: true, entityCount: true, relationshipCount: true, capturedAt: true },
    orderBy: { capturedAt: "desc" },
    take: 50,
  });
}

export async function getGraphSnapshot(tenantId: string, id: string) {
  const snapshot = await prisma.graphSnapshot.findFirst({ where: { id, tenantId } });
  if (!snapshot) throw new AppError(404, "Graph snapshot not found", "GRAPH_SNAPSHOT_NOT_FOUND");
  return snapshot;
}

export async function findGraphPath(tenantId: string, input: {
  fromEntityId: string;
  toEntityId: string;
  minimumConfidence: number;
  relationshipTypes?: string[];
  evidenceBackedOnly: boolean;
  maxHops: number;
}) {
  const entityIds = [input.fromEntityId, input.toEntityId];
  const entities = await prisma.entity.findMany({
    where: { tenantId, id: { in: entityIds } },
    select: { id: true, type: true, value: true, name: true, metadata: true },
  });
  if (entities.length !== new Set(entityIds).size) throw new AppError(404, "Path endpoint entity not found", "ENTITY_NOT_FOUND");
  if (input.fromEntityId === input.toEntityId) return { entities, relationships: [], found: true };
  const relationships = await prisma.relationship.findMany({
    where: {
      tenantId,
      confidence: { gte: input.minimumConfidence },
      ...(input.relationshipTypes?.length ? { type: { in: input.relationshipTypes } } : {}),
      ...(input.evidenceBackedOnly ? { evidence: { some: {} } } : {}),
    },
    include: {
      fromEntity: { select: { id: true, type: true, value: true, name: true, metadata: true } },
      toEntity: { select: { id: true, type: true, value: true, name: true, metadata: true } },
      evidence: { select: { id: true, sourceUrl: true, title: true, contentHash: true, collectedAt: true } },
    },
    orderBy: [{ confidence: "desc" }, { createdAt: "desc" }],
    take: 5000,
  });
  const path = findShortestPath(relationships, input.fromEntityId, input.toEntityId, {
    minimumConfidence: input.minimumConfidence,
    relationshipTypes: input.relationshipTypes?.length ? new Set(input.relationshipTypes) : undefined,
    evidenceBackedOnly: input.evidenceBackedOnly,
    maxHops: input.maxHops,
  });
  if (!path) return { entities: [], relationships: [], found: false };
  const pathEntities = new Map(entities.map((entity) => [entity.id, entity]));
  for (const relationship of path) {
    pathEntities.set(relationship.fromEntity.id, relationship.fromEntity);
    pathEntities.set(relationship.toEntity.id, relationship.toEntity);
  }
  return { entities: [...pathEntities.values()], relationships: path, found: true };
}

export async function correlateInvestigation(tenantId: string, investigationId?: string) {
  const scope = investigationId ? { investigationId } : {};
  const created: { entities: number; relationships: number } = { entities: 0, relationships: 0 };
  const entityCache = new Map<string, string>();
  const ensure = async (type: EntityType, value: string, metadata: Record<string, unknown>, source: string) => {
    const key = `${type}:${normalizeEntityValue(type, value)}`;
    const cached = entityCache.get(key);
    if (cached) return cached;
    const entity = await createEntity(tenantId, { type, value, metadata, investigationId });
    entityCache.set(key, entity.id);
    if (entity.createdAt.getTime() === entity.updatedAt.getTime()) created.entities += 1;
    return entity.id;
  };
  const link = async (from: string, to: string, type: string, source: string, evidenceQuality = 0.7, freshnessScore = 0.8, explanation: Record<string, unknown> = {}) => {
    const corroborationScore = 0;
    const confidence = confidenceScore(0.9, evidenceQuality, corroborationScore, freshnessScore);
    const relationship = await createRelationship(tenantId, investigationId, {
      fromEntityId: from, toEntityId: to, type, confidence,
      sourceReferences: [{ source, collectedAt: new Date().toISOString() }],
      evidenceQuality, corroborationScore, freshnessScore,
      metadata: {
        attribution: source,
        confidenceFactors: { sourceReliability: 0.9, evidenceQuality, corroboration: corroborationScore, freshness: freshnessScore, weights: { sourceReliability: 0.35, evidenceQuality: 0.3, corroboration: 0.2, freshness: 0.15 } },
        rationale: `Confidence ${confidence} combines recorded source reliability, evidence quality, corroboration, and freshness.`,
        identityWarning: "This relationship does not establish that entities belong to the same person or organisation.",
        ...explanation,
      },
    });
    if (relationship.createdAt) created.relationships += 1;
  };

  const domains = await prisma.domainIntelligenceResult.findMany({ where: { tenantId, ...scope }, select: { domain: true, data: true, sourceReferences: true, investigationId: true } });
  for (const result of domains) {
    const domainId = await ensure(EntityType.DOMAIN, result.domain, {}, "Domain Intelligence");
    const data = record(result.data);
    for (const ip of strings(data.associatedIps)) {
      const ipId = await ensure(EntityType.IP, ip, {}, "Domain Intelligence");
      await link(domainId, ipId, "resolves_to", "Domain Intelligence");
    }
  }
  const ips = await prisma.ipIntelligenceResult.findMany({ where: { tenantId, ...scope }, select: { ip: true, data: true, investigationId: true } });
  for (const result of ips) {
    const ipId = await ensure(EntityType.IP, result.ip, {}, "IP Intelligence");
    const data = record(result.data);
    for (const domain of strings(data.associatedDomains)) {
      const domainId = await ensure(EntityType.DOMAIN, domain, {}, "IP Intelligence");
      await link(ipId, domainId, "associated_with", "IP Intelligence");
    }
    const asn = record(record(data.geolocation).data).asn;
    if (asn !== null && asn !== undefined) {
      const asnId = await ensure(EntityType.ASN, String(asn), {}, "IP Geolocation");
      await link(ipId, asnId, "announced_by", "IP Geolocation");
    }
    const organization = text(record(record(data.geolocation).data).organisation);
    if (organization) {
      const organizationId = await ensure(EntityType.ORGANIZATION, organization, {}, "IP Geolocation");
      await link(ipId, organizationId, "network_associated_with_organization", "IP Geolocation", 0.6, 0.7, {
        matchMethod: "network_registration_organization",
        rationale: "The geolocation provider associates this network with the organization; this does not establish end-user ownership.",
        identityWarning: "Network organization data usually identifies an ISP or network operator, not an IP address user.",
      });
    }
  }
  const emails = await prisma.emailIntelligenceResult.findMany({ where: { tenantId, ...scope }, select: { email: true, data: true } });
  for (const result of emails) {
    const emailId = await ensure(EntityType.EMAIL, result.email, {}, "Email Intelligence");
    const domain = result.email.split("@")[1];
    if (domain) await link(emailId, await ensure(EntityType.DOMAIN, domain, {}, "Email Intelligence"), "uses_domain", "Email Intelligence");
  }
  const usernames = await prisma.usernameIntelligenceResult.findMany({ where: { tenantId, ...scope }, select: { username: true, data: true } });
  for (const result of usernames) {
    const usernameId = await ensure(EntityType.USERNAME, result.username, {}, "Username Intelligence");
    for (const profile of records(record(result.data).profiles)) {
      const url = typeof profile.profileUrl === "string" ? profile.profileUrl : null;
      if (url) await link(usernameId, await ensure(EntityType.PUBLIC_PROFILE, url, { platform: profile.platform ?? null }, "Username Intelligence"), "matches_public_profile", "Username Intelligence");
      const company = text(record(profile.metadata).company);
      if (company) {
        const organizationId = await ensure(EntityType.ORGANIZATION, company, {}, "Username Intelligence");
        await link(usernameId, organizationId, "profile_claims_organization", "Username Intelligence", 0.6, 0.7, {
          matchMethod: "profile_company_claim",
          rationale: "Organization name was self-reported in public profile metadata; the association is unverified.",
          identityWarning: "A profile's company field does not prove employment or organizational affiliation.",
        });
      }
    }
  }
  const social = await prisma.socialIntelligenceResult.findMany({ where: { tenantId, ...scope }, select: { username: true, data: true } });
  for (const result of social) {
    const usernameId = await ensure(EntityType.USERNAME, result.username, {}, "Social Intelligence");
    for (const profile of records(record(result.data).profiles)) {
      const url = typeof profile.profileUrl === "string" ? profile.profileUrl : null;
      if (url) await link(usernameId, await ensure(EntityType.PUBLIC_PROFILE, url, { platform: profile.platform ?? null }, "Social Intelligence"), "matches_public_profile", "Social Intelligence");
      const company = text(record(profile.metadata).company);
      if (company) {
        const organizationId = await ensure(EntityType.ORGANIZATION, company, {}, "Social Intelligence");
        await link(usernameId, organizationId, "profile_claims_organization", "Social Intelligence", 0.6, 0.7, {
          matchMethod: "profile_company_claim",
          rationale: "Organization name was self-reported in public profile metadata; the association is unverified.",
          identityWarning: "A profile's company field does not prove employment or organizational affiliation.",
        });
      }
    }
  }
  const websites = await prisma.websiteIntelligenceResult.findMany({ where: { tenantId, ...scope }, select: { url: true, data: true } });
  for (const result of websites) {
    const websiteId = await ensure(EntityType.WEBSITE, result.url, {}, "Website Intelligence");
    try { await link(websiteId, await ensure(EntityType.DOMAIN, new URL(result.url).hostname, {}, "Website Intelligence"), "hosted_on", "Website Intelligence"); } catch { /* Stored website URLs were validated by the website collector. */ }
  }
  const threats = await prisma.threatIntelligenceResult.findMany({ where: { tenantId, ...scope }, select: { indicator: true, indicatorType: true } });
  for (const result of threats) {
    const threatId = await ensure(EntityType.THREAT_INDICATOR, result.indicator, { indicatorType: result.indicatorType }, "Threat Intelligence");
    const matching = await prisma.entity.findMany({ where: { tenantId, investigationId, value: result.indicator }, select: { id: true, type: true } });
    for (const entity of matching.filter((item) => item.id !== threatId)) await link(threatId, entity.id, "threatens_or_matches", "Threat Intelligence", 0.8, 0.8);
  }
  return { ...created, graph: await listGraph(tenantId, investigationId) };
}

function relationshipData(input: RelationshipInput, confidence: number) {
  return { fromEntityId: input.fromEntityId, toEntityId: input.toEntityId, type: input.type, confidence, sourceReferences: input.sourceReferences as Prisma.InputJsonValue | undefined, evidenceQuality: clamp(input.evidenceQuality ?? 0), corroborationScore: clamp(input.corroborationScore ?? 0), freshnessScore: clamp(input.freshnessScore ?? 0), metadata: input.metadata as Prisma.InputJsonValue | undefined };
}
function evidenceData(tenantId: string, input: RelationshipInput) {
  return (input.sourceReferences ?? []).flatMap((reference) => {
    const source = record(reference);
    const sourceUrl = typeof source.url === "string" ? source.url : typeof source.sourceUrl === "string" ? source.sourceUrl : null;
    const title = typeof source.title === "string" ? source.title : `Source for ${input.type}`;
    return [{ tenant: { connect: { id: tenantId } }, sourceUrl, title, metadata: { relationshipType: input.type, source, collectedAt: typeof source.collectedAt === "string" ? source.collectedAt : new Date().toISOString() } as Prisma.InputJsonValue }];
  });
}
function confidenceScore(sourceReliability: number, evidenceQuality: number, corroboration: number, freshness: number) { return Number((sourceReliability * 0.35 + evidenceQuality * 0.3 + corroboration * 0.2 + freshness * 0.15).toFixed(3)); }
function clamp(value: number) { return Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0)); }
function record(value: unknown): Record<string, unknown> { return typeof value === "object" && value !== null ? value as Record<string, unknown> : {}; }
function strings(value: unknown): string[] { return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []; }
function records(value: unknown): Array<Record<string, unknown>> { return Array.isArray(value) ? value.map(record) : []; }
function text(value: unknown): string { return typeof value === "string" ? value.trim() : ""; }
