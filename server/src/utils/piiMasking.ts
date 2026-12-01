const redactedFields = /^(?:name|fullName|firstName|lastName|displayName|personName|username)$/i;
const emailField = /^email$/i;
const phoneField = /^(?:phone|mobile|telephone|phoneNumber)$/i;
const emailPattern = /\b([A-Z0-9._%+-])[A-Z0-9._%+-]*@([A-Z0-9.-]+\.[A-Z]{2,})\b/gi;
const phonePattern = /\+?\d[\d ()-]{7,}\d/g;

export function maskPiiInData(value: unknown, fieldName?: string): unknown {
  if (typeof value === "string") {
    if (emailField.test(fieldName ?? "")) return maskEmail(value);
    if (phoneField.test(fieldName ?? "")) return maskPhone(value);
    if (redactedFields.test(fieldName ?? "")) return "[REDACTED]";
    return maskText(value);
  }
  if (Array.isArray(value)) return value.map((item) => maskPiiInData(item));
  if (value && typeof value === "object" && !(value instanceof Date)) {
    const record = value as Record<string, unknown>;
    const category = record.category;
    return Object.fromEntries(Object.entries(record).map(([key, item]) => {
      if (key === "indicator" && (category === "Username" || category === "Social")) return [key, "[REDACTED]"];
      if (key === "value" && (record.type === "EMAIL" || record.type === "USERNAME")) return [key, maskPiiInData(item, record.type === "EMAIL" ? "email" : "username")];
      return [key, maskPiiInData(item, key)];
    }));
  }
  return value;
}

function maskText(value: string): string {
  return value
    .replace(emailPattern, (_match, first: string, domain: string) => `${first}***@${domain}`)
    .replace(phonePattern, (match) => {
      const digits = match.replace(/\D/g, "");
      if (digits.length < 10 || digits.length > 15 || !/[ +()-]/.test(match)) return match;
      return `***${digits.slice(-2)}`;
    });
}

function maskEmail(value: string): string {
  const match = /^([^@]+)@([^@]+)$/.exec(value);
  return match ? `${match[1][0] ?? ""}***@${match[2]}` : "[REDACTED]";
}

function maskPhone(value: string): string {
  const digits = value.replace(/\D/g, "");
  return digits.length >= 7 ? `***${digits.slice(-2)}` : "[REDACTED]";
}
