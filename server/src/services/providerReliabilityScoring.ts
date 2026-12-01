const freshnessHalfLifeMs = 7 * 24 * 60 * 60 * 1000;
const freshnessHorizonMs = freshnessHalfLifeMs * 10;

export type SourceObservation = { key: string; status: "available" | "unavailable"; claims: Set<string> };

export function calculateReliabilityScore(successCount: number, attemptCount: number): number {
  return Math.round(((successCount + 1) / (attemptCount + 2)) * 100);
}

export function calculateFreshnessScore(lastSuccessAt: Date | null, now = new Date()): number {
  if (!lastSuccessAt) return 0;
  const ageMs = Math.max(0, now.getTime() - lastSuccessAt.getTime());
  if (ageMs >= freshnessHorizonMs) return 0;
  return Math.round(100 * 2 ** (-ageMs / freshnessHalfLifeMs));
}

export function calculateConfidenceScore(reliabilityScore: number, freshnessScore: number, corroboratingSourceCount: number): number {
  const corroborationFactor = 0.5 + 0.5 * Math.min(corroboratingSourceCount, 3) / 3;
  return Math.round(reliabilityScore * freshnessScore / 100 * corroborationFactor);
}

export function corroboratingSourceCounts(sources: Array<{ name: string; status: "available" | "unavailable"; claims: string[] }>): Map<string, number> {
  const normalized = sources
    .filter((source) => source.status === "available")
    .map((source) => ({ key: source.name.toLowerCase(), status: source.status, claims: new Set(source.claims.map(normalizeClaim).filter(Boolean)) }));
  return getCorroborationCounts(normalized);
}

export function getCorroborationCounts(sources: SourceObservation[]): Map<string, number> {
  const available = sources.filter((source) => source.status === "available");
  return new Map(available.map((source) => [
    source.key,
    available.filter((other) => other.key !== source.key && hasClaimOverlap(source.claims, other.claims)).length,
  ]));
}

export function normalizeClaim(value: unknown): string {
  if (typeof value !== "string" && typeof value !== "number") return "";
  const normalized = String(value).trim().toLowerCase().replace(/\.$/, "");
  return normalized.length >= 3 && normalized.length <= 512 ? normalized : "";
}

function hasClaimOverlap(left: Set<string>, right: Set<string>): boolean {
  for (const claim of left) if (right.has(claim)) return true;
  return false;
}
