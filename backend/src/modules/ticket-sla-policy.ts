export class TicketSlaPolicyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TicketSlaPolicyError";
  }
}

export function parseSlaDurationMinutes(value: string): number {
  const normalized = value.trim().toLowerCase();
  const parts = [...normalized.matchAll(/(\d+)\s*(hours?|hrs?|h|minutes?|mins?|m)/g)];
  if (
    !parts.length ||
    parts
      .map((part) => part[0])
      .join("")
      .replace(/\s/g, "") !== normalized.replace(/\s/g, "")
  ) {
    throw new TicketSlaPolicyError(
      `Invalid SLA duration "${value}". Use a duration such as 30m or 2h.`,
    );
  }
  const minutes = parts.reduce((total, part) => {
    const amount = Number(part[1]);
    const unit = part[2];
    return total + amount * (unit.startsWith("h") ? 60 : 1);
  }, 0);
  if (!Number.isSafeInteger(minutes) || minutes < 1) {
    throw new TicketSlaPolicyError(`Invalid SLA duration "${value}".`);
  }
  return minutes;
}
