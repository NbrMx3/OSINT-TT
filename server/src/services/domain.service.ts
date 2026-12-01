import crypto from "node:crypto";
import { InvestigationCategory, InvestigationStatus, Prisma, TargetType } from "@prisma/client";
import { prisma } from "../config/prisma";
import { decryptSecret } from "../utils/secretCrypto";
import { AppError } from "../utils/appError";
import { collectCertificates } from "./certificate.service";
import { collectDnsRecords } from "./dns.service";
import { collectRdap } from "./rdap.service";
import type { DomainCollectionResult, DomainSourceReference } from "../types/domain";
import { fetchPublicUrl } from "../utils/publicFetch";
import { assessProviderSources } from "./providerReliability.service";

export function normalizeDomain(value: string): string { const domain = value.trim().toLowerCase().replace(/^https?:\/\//, "").split("/")[0].replace(/\.$/, ""); if (!isValidDomain(domain)) throw new AppError(400, "Enter a valid public domain name", "INVALID_DOMAIN"); return domain; }
export function isValidDomain(domain: string): boolean { return domain.length <= 253 && /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(domain); }

export async function investigateDomain(input: { domain: string; tenantId: string; userId: string; investigationId?: string }) {
  const domain = normalizeDomain(input.domain);
  const investigation = input.investigationId ? await prisma.investigation.findFirst({ where: { id: input.investigationId, tenantId: input.tenantId } }) : await prisma.investigation.create({ data: { tenantId: input.tenantId, ownerId: input.userId, name: `Domain intelligence · ${domain}`, description: `Public domain intelligence collection for ${domain}`, category: InvestigationCategory.DOMAIN, selectedModules: ["RDAP", "DNS", "Certificate Transparency", "Website Metadata", "Reputation"], status: InvestigationStatus.PENDING, targets: { create: { type: TargetType.DOMAIN, value: domain } }, activityLogs: { create: { tenantId: input.tenantId, userId: input.userId, action: "DOMAIN_INVESTIGATION_CREATED", entityType: "Investigation" } } } });
  if (!investigation) throw new AppError(404, "Investigation not found", "INVESTIGATION_NOT_FOUND");
  if (investigation.category !== InvestigationCategory.DOMAIN) throw new AppError(400, "Investigation is not a domain investigation", "INVALID_INVESTIGATION_CATEGORY");
  await prisma.investigation.update({ where: { id: investigation.id }, data: { status: InvestigationStatus.RUNNING, progress: 10, startedAt: new Date(), failureReason: null } });
  try {
    const [rdap, dns, certificates, website, reputation] = await Promise.all([collectRdap(domain), collectDnsRecords(domain), collectCertificates(domain), collectWebsiteMetadata(domain), collectDomainReputation(domain, input.tenantId)]);
    const rawSources = [rdap.source, dns.source, certificates.source, website.source, reputation.source];
    const sourceAssessment = await assessProviderSources(input.tenantId, rawSources, {
      rdap: Array.isArray(rdap.data?.nameservers) ? rdap.data.nameservers : [],
      "public-dns-resolver": [...dns.ns.values, ...dns.associatedIps],
    });
    const sources = sourceAssessment.sources;
    const data: DomainCollectionResult = { domain, overview: { status: "collected", collectedAt: new Date().toISOString(), registrationDate: rdap.data?.registrationDate ?? null, expirationDate: rdap.data?.expirationDate ?? null, registrar: rdap.data?.registrar ?? null, nameservers: rdap.data?.nameservers ?? dns.ns.values }, rdap: { ...rdap, source: undefined }, dns: { ...dns }, certificates: { available: certificates.available, records: certificates.records, error: certificates.error ?? null }, website: { ...website, source: undefined }, reputation: { ...reputation, source: undefined }, associatedIps: dns.associatedIps, sources };
    const persistedData = { ...data, sourceAssessment: sourceAssessment.assessment };
    const result = await prisma.$transaction(async (transaction) => {
      const evidence = sources.filter((source) => source.status === "available").map((source) => ({ tenantId: input.tenantId, sourceUrl: source.url, title: `${source.name} result for ${domain}`, contentHash: hashContent(persistedData), metadata: { source: source.name, collectedAt: source.collectedAt } }));
      const saved = await transaction.domainIntelligenceResult.create({ data: { tenantId: input.tenantId, investigationId: investigation.id, domain, status: "COMPLETED", data: persistedData as unknown as Prisma.InputJsonValue, sourceReferences: sources as unknown as Prisma.InputJsonValue, evidence: { create: evidence } } });
      await transaction.investigation.update({ where: { id: investigation.id }, data: { status: InvestigationStatus.COMPLETED, progress: 100, completedAt: new Date(), results: { domainResultId: saved.id, findingsCreated: 0, message: "Domain intelligence collected without generating findings." } } });
      await transaction.activityLog.create({ data: { tenantId: input.tenantId, userId: input.userId, investigationId: investigation.id, action: "DOMAIN_INTELLIGENCE_COMPLETED", entityType: "DomainIntelligenceResult", entityId: saved.id, metadata: { domain, sourceCount: sources.length } } });
      return saved;
    });
    return { investigationId: investigation.id, result };
  } catch (error) { await prisma.investigation.update({ where: { id: investigation.id }, data: { status: InvestigationStatus.FAILED, failureReason: error instanceof Error ? error.message : "Domain intelligence collection failed" } }).catch(() => undefined); throw error; }
}

export async function getDomainResult(id: string, tenantId: string) { const result = await prisma.domainIntelligenceResult.findFirst({ where: { id, tenantId }, include: { investigation: { select: { id: true, name: true, status: true } }, evidence: { select: { id: true, sourceUrl: true, title: true, contentHash: true, collectedAt: true } } } }); if (!result) throw new AppError(404, "Domain intelligence result not found", "DOMAIN_RESULT_NOT_FOUND"); return result; }
export async function listDomainHistory(tenantId: string, domain?: string) { return prisma.domainIntelligenceResult.findMany({ where: { tenantId, ...(domain ? { domain: normalizeDomain(domain) } : {}) }, select: { id: true, domain: true, status: true, collectedAt: true, investigation: { select: { id: true, name: true, status: true } } }, orderBy: { collectedAt: "desc" }, take: 50 }); }

async function collectWebsiteMetadata(domain: string) { const attemptedUrls = [`https://${domain}/`, `http://${domain}/`]; let lastError = "Website metadata unavailable"; for (const url of attemptedUrls) { try { const response = await fetchPublicUrl(url, { signal: AbortSignal.timeout(8000), headers: { "user-agent": "OSINT-X public metadata collector/1.0" } }); const html = (await response.text()).slice(0, 200_000); const data = { available: true, finalUrl: response.url, status: response.status, contentType: response.headers.get("content-type"), server: response.headers.get("server"), title: matchTag(html, "title"), description: matchMeta(html, "description"), generator: matchMeta(html, "generator"), canonical: matchCanonical(html) }; return { ...data, source: { name: "Public website metadata", url: response.url, status: "available" as const, collectedAt: new Date().toISOString() } }; } catch (error) { lastError = error instanceof Error ? error.message : lastError; } } return { available: false, error: lastError, source: { name: "Public website metadata", url: attemptedUrls[0], status: "unavailable" as const, collectedAt: new Date().toISOString() } }; }

async function collectDomainReputation(domain: string, tenantId: string) { const configurations = await prisma.apiConfiguration.findMany({ where: { tenantId, isActive: true }, select: { provider: true, encryptedConfig: true } }); const sources: DomainSourceReference[] = []; const providers: Record<string, unknown>[] = []; for (const configuration of configurations) { try { const config = JSON.parse(decryptSecret(configuration.encryptedConfig)) as { apiKey?: string }; if (configuration.provider.toLowerCase() !== "virustotal" || !config.apiKey) continue; const url = `https://www.virustotal.com/api/v3/domains/${encodeURIComponent(domain)}`; const response = await fetch(url, { headers: { "x-apikey": config.apiKey, accept: "application/json" }, signal: AbortSignal.timeout(8000) }); if (!response.ok) throw new Error(`VirusTotal returned HTTP ${response.status}`); const payload = await response.json() as { data?: { attributes?: Record<string, unknown> } }; providers.push({ provider: "VirusTotal", available: true, reputation: payload.data?.attributes?.reputation ?? null, lastAnalysisStats: payload.data?.attributes?.last_analysis_stats ?? null }); sources.push({ name: "VirusTotal", url, status: "available", collectedAt: new Date().toISOString() }); } catch (error) { providers.push({ provider: configuration.provider, available: false, error: error instanceof Error ? error.message : "Provider unavailable" }); sources.push({ name: configuration.provider, url: "", status: "unavailable", collectedAt: new Date().toISOString() }); } } if (!configurations.length || !providers.length) return { available: false, providers: [], error: "No configured threat intelligence provider is available for domain reputation.", source: { name: "Configured threat intelligence providers", url: "", status: "unavailable" as const, collectedAt: new Date().toISOString() } }; return { available: providers.some((provider) => provider.available === true), providers, source: sources[0] ?? { name: "Configured threat intelligence providers", url: "", status: "unavailable" as const, collectedAt: new Date().toISOString() } }; }

function matchTag(html: string, tag: string): string | null { const match = html.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i")); return match?.[1]?.replace(/<[^>]+>/g, "").trim().slice(0, 500) ?? null; }
function matchMeta(html: string, name: string): string | null { const match = html.match(new RegExp(`<meta[^>]+name=["']${name}["'][^>]+content=["']([^"']*)["']`, "i")) ?? html.match(new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+name=["']${name}["']`, "i")); return match?.[1]?.trim().slice(0, 500) ?? null; }
function matchCanonical(html: string): string | null { return html.match(/<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["']/i)?.[1] ?? null; }
function hashContent(value: unknown): string { return crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex"); }

export { collectDomainReputation };
