import { prisma } from "../config/prisma";
import { decryptSecret } from "../utils/secretCrypto";

export async function getProviderConfiguration(tenantId: string, provider: string): Promise<Record<string, unknown> | undefined> {
  const configuration = await prisma.apiConfiguration.findFirst({
    where: { tenantId, isActive: true, provider: { equals: provider, mode: "insensitive" } },
    select: { encryptedConfig: true },
    orderBy: { updatedAt: "desc" },
  });
  if (!configuration) return undefined;

  const value: unknown = JSON.parse(decryptSecret(configuration.encryptedConfig));
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`Stored ${provider} configuration is invalid`);
  }
  return value as Record<string, unknown>;
}

export function getProviderSecret(configuration: Record<string, unknown> | undefined, field: string): string | undefined {
  const value = configuration?.[field];
  return typeof value === "string" && value.trim() ? value : undefined;
}
