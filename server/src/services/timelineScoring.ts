export interface DomainSnapshot {
  registrar: string | null;
  expirationDate: string | null;
  nameservers: string[];
  associatedIps: string[];
}

export function summarizeDomainChange(previous: DomainSnapshot, current: DomainSnapshot): string[] {
  const changes: string[] = [];
  if (previous.registrar && current.registrar && previous.registrar !== current.registrar) changes.push("Registrar");
  if (previous.expirationDate && current.expirationDate && previous.expirationDate !== current.expirationDate) changes.push("Expiration date");
  if (previous.nameservers.length && current.nameservers.length && !sameValues(previous.nameservers, current.nameservers)) changes.push("Nameservers");
  if (previous.associatedIps.length && current.associatedIps.length && !sameValues(previous.associatedIps, current.associatedIps)) changes.push("Associated IP addresses");
  return changes;
}

export function describeDomainChange(previous: DomainSnapshot, current: DomainSnapshot): string {
  const changes: string[] = [];
  if (previous.registrar && current.registrar && previous.registrar !== current.registrar) changes.push(`Registrar: ${previous.registrar} → ${current.registrar}`);
  if (previous.expirationDate && current.expirationDate && previous.expirationDate !== current.expirationDate) changes.push(`Expiration date: ${previous.expirationDate} → ${current.expirationDate}`);
  if (previous.nameservers.length && current.nameservers.length && !sameValues(previous.nameservers, current.nameservers)) changes.push(`Nameservers: ${formatValues(previous.nameservers)} → ${formatValues(current.nameservers)}`);
  if (previous.associatedIps.length && current.associatedIps.length && !sameValues(previous.associatedIps, current.associatedIps)) changes.push(`Associated IP addresses: ${formatValues(previous.associatedIps)} → ${formatValues(current.associatedIps)}`);
  return changes.join(" · ");
}

function sameValues(left: string[], right: string[]): boolean {
  return left.length === right.length && [...left].sort().every((value, index) => value === [...right].sort()[index]);
}

function formatValues(values: string[]): string {
  const visible = [...values].sort().slice(0, 5);
  return `${visible.join(", ")}${values.length > visible.length ? ` (+${values.length - visible.length} more)` : ""}`;
}
