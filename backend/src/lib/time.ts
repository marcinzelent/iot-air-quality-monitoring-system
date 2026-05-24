export function isIsoTimestamp(value: string): boolean {
  return !Number.isNaN(Date.parse(value));
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function parseRange(from: string, to: string): { from: Date; to: Date } {
  const fromDate = new Date(from);
  const toDate = new Date(to);

  if (Number.isNaN(fromDate.getTime()) || Number.isNaN(toDate.getTime())) {
    throw new Error("Invalid date range");
  }

  if (fromDate >= toDate) {
    throw new Error("Invalid date range");
  }

  return { from: fromDate, to: toDate };
}