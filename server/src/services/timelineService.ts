import { prisma } from "../config/prisma";
import { describeDomainChange, summarizeDomainChange, type DomainSnapshot } from "./timelineScoring";

const sourceLimit = 500;
const eventLimit = 1500;

export type TimelineEventType = "activity" | "domain_change" | "ip_history" | "account_activity" | "evidence" | "collection" | "finding";
export interface TimelineEvent {
  id: string;
  type: TimelineEventType;
  occurredAt: string;
  title: string;
  description: string;
  investigation: { id: string; name: string } | null;
  target?: string;
  sourceUrl?: string;
}

interface TimelineWindow { from: Date; to: Date; type?: TimelineEventType; search?: string }

export async function getTimeline(tenantId: string, window: TimelineWindow) {
  const dateRange = { gte: window.from, lte: window.to };
  const investigationSelect = { select: { id: true, name: true } } as const;
  const [
    activities,
    domainResults,
    priorDomainResults,
    ipResults,
    emailResults,
    usernameResults,
    websiteResults,
    socialResults,
    threatResults,
    evidence,
    findings,
  ] = await Promise.all([
    prisma.activityLog.findMany({ where: { tenantId, createdAt: dateRange }, select: { id: true, action: true, entityType: true, metadata: true, createdAt: true, investigation: investigationSelect }, orderBy: { createdAt: "desc" }, take: sourceLimit }),
    prisma.domainIntelligenceResult.findMany({ where: { tenantId, collectedAt: dateRange }, select: { id: true, domain: true, data: true, collectedAt: true, investigation: investigationSelect }, orderBy: { collectedAt: "asc" }, take: sourceLimit }),
    prisma.domainIntelligenceResult.findMany({ where: { tenantId, collectedAt: { lt: window.from } }, select: { domain: true, data: true, collectedAt: true }, orderBy: { collectedAt: "desc" }, take: sourceLimit }),
    prisma.ipIntelligenceResult.findMany({ where: { tenantId, collectedAt: dateRange }, select: { id: true, ip: true, data: true, collectedAt: true, investigation: investigationSelect }, orderBy: { collectedAt: "desc" }, take: sourceLimit }),
    prisma.emailIntelligenceResult.findMany({ where: { tenantId, collectedAt: dateRange }, select: { id: true, email: true, collectedAt: true, investigation: investigationSelect }, orderBy: { collectedAt: "desc" }, take: sourceLimit }),
    prisma.usernameIntelligenceResult.findMany({ where: { tenantId, collectedAt: dateRange }, select: { id: true, username: true, data: true, collectedAt: true, investigation: investigationSelect }, orderBy: { collectedAt: "desc" }, take: sourceLimit }),
    prisma.websiteIntelligenceResult.findMany({ where: { tenantId, collectedAt: dateRange }, select: { id: true, url: true, collectedAt: true, investigation: investigationSelect }, orderBy: { collectedAt: "desc" }, take: sourceLimit }),
    prisma.socialIntelligenceResult.findMany({ where: { tenantId, collectedAt: dateRange }, select: { id: true, username: true, data: true, collectedAt: true, investigation: investigationSelect }, orderBy: { collectedAt: "desc" }, take: sourceLimit }),
    prisma.threatIntelligenceResult.findMany({ where: { tenantId, collectedAt: dateRange }, select: { id: true, indicator: true, indicatorType: true, collectedAt: true, investigation: investigationSelect }, orderBy: { collectedAt: "desc" }, take: sourceLimit }),
    prisma.evidence.findMany({ where: { tenantId, collectedAt: dateRange }, select: { id: true, title: true, sourceUrl: true, collectedAt: true, investigation: investigationSelect }, orderBy: { collectedAt: "desc" }, take: sourceLimit }),
    prisma.finding.findMany({ where: { tenantId, createdAt: dateRange }, select: { id: true, title: true, description: true, severity: true, createdAt: true, investigation: investigationSelect }, orderBy: { createdAt: "desc" }, take: sourceLimit }),
  ]);

  const events: TimelineEvent[] = [];
  const previousByDomain = new Map<string, DomainSnapshot>();
  for (const result of priorDomainResults) {
    const key = result.domain.toLowerCase();
    if (!previousByDomain.has(key)) previousByDomain.set(key, domainSnapshot(result.data));
  }
  for (const result of domainResults) {
    const current = domainSnapshot(result.data);
    const previous = previousByDomain.get(result.domain.toLowerCase());
    const changes = previous ? summarizeDomainChange(previous, current) : [];
    events.push({
      id: `domain:${result.id}`,
      type: changes.length ? "domain_change" : "collection",
      occurredAt: result.collectedAt.toISOString(),
      title: changes.length ? `Domain changed: ${result.domain}` : `Domain snapshot: ${result.domain}`,
      description: changes.length && previous ? describeDomainChange(previous, current) : domainSummary(current),
      investigation: result.investigation,
      target: result.domain,
    });
    previousByDomain.set(result.domain.toLowerCase(), current);
  }

  for (const result of ipResults) {
    const data = record(result.data);
    const associatedDomains = stringArray(data.associatedDomains);
    const reverseDns = record(data.reverseDns);
    const reverseDnsData = record(reverseDns.data);
    const hostnames = stringArray(reverseDnsData.hostnames);
    const location = record(record(data.geolocation).data);
    const details = [
      hostnames.length ? `Reverse DNS: ${hostnames.join(", ")}` : "",
      associatedDomains.length ? `Associated domains: ${associatedDomains.join(", ")}` : "",
      typeof location.country === "string" ? `Country: ${location.country}` : "",
    ].filter(Boolean);
    events.push({
      id: `ip:${result.id}`,
      type: "ip_history",
      occurredAt: result.collectedAt.toISOString(),
      title: `IP observation: ${result.ip}`,
      description: details.join(" · ") || "IP intelligence snapshot collected.",
      investigation: result.investigation,
      target: result.ip,
    });
  }

  for (const result of emailResults) {
    events.push({
      id: `email:${result.id}`,
      type: "collection",
      occurredAt: result.collectedAt.toISOString(),
      title: `Email intelligence: ${result.email}`,
      description: "Email and domain security observation collected.",
      investigation: result.investigation,
      target: result.email,
    });
  }

  for (const result of usernameResults) {
    const profiles = array(record(result.data).profiles);
    events.push({
      id: `username:${result.id}`,
      type: "account_activity",
      occurredAt: result.collectedAt.toISOString(),
      title: `Account lookup: @${result.username}`,
      description: profiles.length ? `${profiles.length} public profile observation${profiles.length === 1 ? "" : "s"} recorded.` : "No public profile match was recorded.",
      investigation: result.investigation,
      target: result.username,
    });
  }

  for (const result of socialResults) {
    const data = record(result.data);
    const references = array(data.contentReferences);
    events.push({
      id: `social:${result.id}`,
      type: "account_activity",
      occurredAt: result.collectedAt.toISOString(),
      title: `Account activity collected: @${result.username}`,
      description: `${references.length} public activity reference${references.length === 1 ? "" : "s"} recorded.`,
      investigation: result.investigation,
      target: result.username,
    });
    for (const [index, referenceValue] of references.entries()) {
      const reference = record(referenceValue);
      const publishedAt = parseDate(reference.publishedAt);
      events.push({
        id: `social-reference:${result.id}:${index}`,
        type: "account_activity",
        occurredAt: (publishedAt ?? result.collectedAt).toISOString(),
        title: text(reference.title) || `Public activity for @${result.username}`,
        description: text(reference.summary) || `Public ${text(reference.platform) || "account"} activity reference.`,
        investigation: result.investigation,
        target: result.username,
        ...(safeHttpUrl(reference.url) ? { sourceUrl: safeHttpUrl(reference.url) } : {}),
      });
    }
  }

  for (const result of websiteResults) events.push({
    id: `website:${result.id}`,
    type: "collection",
    occurredAt: result.collectedAt.toISOString(),
    title: `Website snapshot: ${result.url}`,
    description: "Website metadata and security posture snapshot collected.",
    investigation: result.investigation,
    target: result.url,
  });
  for (const result of threatResults) events.push({
    id: `threat:${result.id}`,
    type: "collection",
    occurredAt: result.collectedAt.toISOString(),
    title: `Threat indicator checked: ${result.indicator}`,
    description: `${result.indicatorType} intelligence observation collected.`,
    investigation: result.investigation,
    target: result.indicator,
  });
  for (const item of activities) {
    const metadata = record(item.metadata);
    const metadataDetail = text(metadata.title) || text(metadata.status) || text(metadata.attempt && `Attempt ${metadata.attempt}`);
    events.push({
      id: `activity:${item.id}`,
      type: "activity",
      occurredAt: item.createdAt.toISOString(),
      title: item.action.toLowerCase().replaceAll("_", " "),
      description: [item.entityType, metadataDetail].filter(Boolean).join(" · ") || "Investigation workspace activity.",
      investigation: item.investigation,
    });
  }
  for (const item of evidence) events.push({
    id: `evidence:${item.id}`,
    type: "evidence",
    occurredAt: item.collectedAt.toISOString(),
    title: item.title || "Evidence captured",
    description: item.sourceUrl ? `Evidence recorded from ${item.sourceUrl}` : "Evidence recorded in the investigation vault.",
    investigation: item.investigation,
    ...(safeHttpUrl(item.sourceUrl) ? { sourceUrl: safeHttpUrl(item.sourceUrl) } : {}),
  });
  for (const item of findings) events.push({
    id: `finding:${item.id}`,
    type: "finding",
    occurredAt: item.createdAt.toISOString(),
    title: item.title,
    description: `${item.severity.toLowerCase()} finding${item.description ? ` · ${item.description}` : ""}`,
    investigation: item.investigation,
  });

  const sourceTruncated = [activities, domainResults, priorDomainResults, ipResults, emailResults, usernameResults, websiteResults, socialResults, threatResults, evidence, findings]
    .some((items) => items.length === sourceLimit);
  const query = window.search?.trim().toLowerCase();
  const filtered = events
    .filter((event) => {
      const occurredAt = new Date(event.occurredAt);
      return occurredAt >= window.from && occurredAt <= window.to;
    })
    .filter((event) => !window.type || event.type === window.type)
    .filter((event) => !query || `${event.title} ${event.description} ${event.target ?? ""} ${event.investigation?.name ?? ""}`.toLowerCase().includes(query))
    .sort((left, right) => right.occurredAt.localeCompare(left.occurredAt));
  return {
    from: window.from.toISOString(),
    to: window.to.toISOString(),
    total: filtered.length,
    truncated: filtered.length > eventLimit || sourceTruncated,
    events: filtered.slice(0, eventLimit),
  };
}

function domainSnapshot(value: unknown): DomainSnapshot {
  const data = record(value);
  const overview = record(data.overview);
  const dns = record(data.dns);
  const nameservers = array(record(dns.ns).values).map(text).filter(Boolean);
  return {
    registrar: text(overview.registrar) || null,
    expirationDate: text(overview.expirationDate) || null,
    nameservers: nameservers.length ? nameservers : stringArray(overview.nameservers),
    associatedIps: stringArray(data.associatedIps),
  };
}

function domainSummary(snapshot: DomainSnapshot): string {
  const parts = [
    snapshot.registrar ? `Registrar: ${snapshot.registrar}` : "",
    snapshot.nameservers.length ? `${snapshot.nameservers.length} nameserver${snapshot.nameservers.length === 1 ? "" : "s"}` : "",
    snapshot.associatedIps.length ? `${snapshot.associatedIps.length} associated IP${snapshot.associatedIps.length === 1 ? "" : "s"}` : "",
  ].filter(Boolean);
  return parts.join(" · ") || "Domain registration and DNS snapshot collected.";
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function array(value: unknown): unknown[] { return Array.isArray(value) ? value : []; }
function text(value: unknown): string { return typeof value === "string" || typeof value === "number" ? String(value) : ""; }
function stringArray(value: unknown): string[] { return array(value).map(text).filter(Boolean); }
function parseDate(value: unknown): Date | null { if (typeof value !== "string") return null; const date = new Date(value); return Number.isNaN(date.getTime()) ? null : date; }
function safeHttpUrl(value: unknown): string | undefined { if (typeof value !== "string") return undefined; try { const url = new URL(value); return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : undefined; } catch { return undefined; } }
