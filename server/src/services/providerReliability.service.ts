import { prisma } from "../config/prisma";
import { calculateConfidenceScore, calculateFreshnessScore, calculateReliabilityScore, getCorroborationCounts, normalizeClaim } from "./providerReliabilityScoring";

type ProviderObservation = {
  key: string;
  name: string;
  status: "available" | "unavailable";
  observedAt: Date;
  original: Record<string, unknown>;
  claims: Set<string>;
};

export async function assessProviderSources<T>(tenantId: string, sources: T[], claimsBySource: Record<string, unknown[]> = {}): Promise<{
  sources: Array<T & { reliability: { score: number; attempts: number }; freshness: { score: number; observedAt: string | null }; confidenceScore: number; corroboratingSourceCount: number }>;
  assessment: { attemptedSources: number; availableSources: number; corroboratingSourceCount: number; confidenceScore: number };
}> {
  const parsed = sources.map((source) => toObservation(source, claimsBySource));
  const observations = new Map<string, ProviderObservation>();
  for (const observation of parsed) {
    if (!observation) continue;
    const existing = observations.get(observation.key);
    if (!existing) {
      observations.set(observation.key, observation);
    } else {
      observation.claims = new Set([...existing.claims, ...observation.claims]);
      if (existing.status !== "available" && observation.status === "available") observations.set(observation.key, observation);
      else observations.set(observation.key, existing);
    }
  }
  const eligible = [...observations.values()];
  const availableCount = eligible.filter((source) => source.status === "available").length;
  const corroborationByKey = getCorroborationCounts(eligible);
  const corroboratingPairs = [...corroborationByKey.values()].reduce((total, count) => total + count, 0) / 2;
  const now = new Date();
  const assessedByKey = new Map<string, T & {
    reliability: { score: number; attempts: number };
    freshness: { score: number; observedAt: string | null };
    confidenceScore: number;
    corroboratingSourceCount: number;
  }>();
  await prisma.$transaction(async (transaction) => {
    for (const observation of eligible) {
      const succeeded = observation.status === "available";
      const record = await transaction.providerReliability.upsert({
        where: { tenantId_providerKey: { tenantId, providerKey: observation.key } },
        create: {
          tenantId,
          providerKey: observation.key,
          providerName: observation.name,
          attemptCount: 1,
          successCount: succeeded ? 1 : 0,
          failureCount: succeeded ? 0 : 1,
          corroboratedCount: succeeded && (corroborationByKey.get(observation.key) ?? 0) > 0 ? 1 : 0,
          corroboratingSourceCount: succeeded ? corroborationByKey.get(observation.key) ?? 0 : 0,
          lastSuccessAt: succeeded ? observation.observedAt : null,
          lastFailureAt: succeeded ? null : observation.observedAt,
          lastObservedAt: observation.observedAt,
        },
        update: {
          providerName: observation.name,
          attemptCount: { increment: 1 },
          successCount: { increment: succeeded ? 1 : 0 },
          failureCount: { increment: succeeded ? 0 : 1 },
          corroboratedCount: { increment: succeeded && (corroborationByKey.get(observation.key) ?? 0) > 0 ? 1 : 0 },
          corroboratingSourceCount: { increment: succeeded ? corroborationByKey.get(observation.key) ?? 0 : 0 },
          ...(succeeded ? { lastSuccessAt: observation.observedAt } : { lastFailureAt: observation.observedAt }),
          lastObservedAt: observation.observedAt,
        },
      });

      const reliabilityScore = calculateReliabilityScore(record.successCount, record.attemptCount);
      const freshnessScore = calculateFreshnessScore(record.lastSuccessAt, now);
      const corroboratingSourceCount = succeeded ? corroborationByKey.get(observation.key) ?? 0 : 0;
      const confidenceScore = succeeded
        ? calculateConfidenceScore(reliabilityScore, freshnessScore, corroboratingSourceCount)
        : 0;
      assessedByKey.set(observation.key, {
        ...observation.original as T,
        reliability: { score: reliabilityScore, attempts: record.attemptCount },
        freshness: { score: freshnessScore, observedAt: record.lastSuccessAt?.toISOString() ?? observation.observedAt.toISOString() },
        confidenceScore,
        corroboratingSourceCount,
      });
    }
  });

  const assessedSources = sources.map((source) => {
    const observation = toObservation(source, claimsBySource);
    if (!observation) return {
      ...source as T,
      reliability: { score: 0, attempts: 0 },
      freshness: { score: 0, observedAt: null },
      confidenceScore: 0,
      corroboratingSourceCount: 0,
    };
    return assessedByKey.get(observation.key) ?? source as T & {
      reliability: { score: number; attempts: number };
      freshness: { score: number; observedAt: string | null };
      confidenceScore: number;
      corroboratingSourceCount: number;
    };
  });
  const assessed = [...assessedByKey.values()];
  const confidenceScore = assessed.length
    ? Math.round(assessed.reduce((total, source) => total + source.confidenceScore, 0) / assessed.length)
    : 0;

  return {
    sources: assessedSources,
    assessment: {
      attemptedSources: eligible.length,
      availableSources: availableCount,
      corroboratingSourceCount: corroboratingPairs,
      confidenceScore,
    },
  };
}

function toObservation(value: unknown, claimsBySource: Record<string, unknown[]>): ProviderObservation | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const source = value as Record<string, unknown>;
  const name = typeof source.provider === "string" ? source.provider : typeof source.name === "string" ? source.name : "";
  const status = source.status;
  if (!name || (status !== "available" && status !== "unavailable")) return undefined;
  const key = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  if (!key) return undefined;
  const timestamp = typeof source.collectedAt === "string"
    ? source.collectedAt
    : typeof source.lastChecked === "string"
      ? source.lastChecked
      : undefined;
  const parsedTimestamp = timestamp ? new Date(timestamp) : new Date();
  const observedAt = Number.isNaN(parsedTimestamp.getTime()) ? new Date() : parsedTimestamp;
  const claims = new Set((claimsBySource[key] ?? []).map(normalizeClaim).filter(Boolean));
  return { key, name: name.trim(), status, observedAt, original: source, claims };
}

export async function listProviderReliability(tenantId: string) {
  const records = await prisma.providerReliability.findMany({
    where: { tenantId },
    orderBy: [{ attemptCount: "desc" }, { providerName: "asc" }],
  });
  const now = new Date();
  return records.map((record) => {
    const reliabilityScore = calculateReliabilityScore(record.successCount, record.attemptCount);
    const freshnessScore = calculateFreshnessScore(record.lastSuccessAt, now);
    const corroborationRate = record.successCount ? Math.round((record.corroboratedCount / record.successCount) * 100) : 0;
    const averageCorroboratingSources = record.successCount
      ? Number((record.corroboratingSourceCount / record.successCount).toFixed(2))
      : 0;
    const confidenceScore = calculateConfidenceScore(reliabilityScore, freshnessScore, averageCorroboratingSources);
    return {
      id: record.id,
      providerKey: record.providerKey,
      name: record.providerName,
      attemptCount: record.attemptCount,
      successCount: record.successCount,
      failureCount: record.failureCount,
      reliabilityScore,
      freshnessScore,
      confidenceScore,
      corroborationRate,
      averageCorroboratingSources,
      lastSuccessAt: record.lastSuccessAt?.toISOString() ?? null,
      lastFailureAt: record.lastFailureAt?.toISOString() ?? null,
      lastObservedAt: record.lastObservedAt.toISOString(),
    };
  });
}
