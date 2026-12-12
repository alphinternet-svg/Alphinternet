const MONTHS_PER_CYCLE: Record<string, number> = {
  MONTH: 1,
  MONTHLY: 1,
  "1M": 1,
  BIMONTHLY: 2,
  "2 MONTHS": 2,
  QUARTERLY: 3,
  "3 MONTHS": 3,
  "3M": 3,
  SEMIANNUAL: 6,
  "6 MONTHS": 6,
  "6M": 6,
  ANNUAL: 12,
  YEARLY: 12,
  "12 MONTHS": 12,
  "12M": 12,
};

function utcDate(value: Date): Date {
  return new Date(Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate()));
}

export function billingCycleMonths(value: string): number | null {
  const normalized = value.trim().toUpperCase().replace(/[_-]/g, " ").replace(/\s+/g, " ");
  const direct = MONTHS_PER_CYCLE[normalized];
  if (direct) return direct;
  const match = /^(\d+)\s*MONTHS?$/.exec(normalized);
  if (!match) return null;
  const months = Number(match[1]);
  return Number.isInteger(months) && months >= 1 && months <= 24 ? months : null;
}

export function addBillingMonths(anchor: Date, months: number): Date {
  if (!Number.isInteger(months) || months < 1 || months > 120) {
    throw new RangeError("Billing cycle months must be an integer between 1 and 120.");
  }
  const year = anchor.getUTCFullYear();
  const month = anchor.getUTCMonth() + months;
  const targetMonthStart = new Date(Date.UTC(year, month, 1));
  const lastDay = new Date(
    Date.UTC(targetMonthStart.getUTCFullYear(), targetMonthStart.getUTCMonth() + 1, 0),
  ).getUTCDate();
  return new Date(
    Date.UTC(
      targetMonthStart.getUTCFullYear(),
      targetMonthStart.getUTCMonth(),
      Math.min(anchor.getUTCDate(), lastDay),
    ),
  );
}

export function nextAnchoredExpiry(
  originalExpiry: Date,
  intervalMonths: number,
  paidAt: Date,
): Date {
  const anchor = utcDate(originalExpiry);
  const paidDate = utcDate(paidAt);
  let cycles = Math.max(
    1,
    Math.floor(
      ((paidDate.getUTCFullYear() - anchor.getUTCFullYear()) * 12 +
        paidDate.getUTCMonth() -
        anchor.getUTCMonth()) /
        intervalMonths,
    ),
  );
  let expiry = addBillingMonths(anchor, cycles * intervalMonths);
  while (expiry <= paidDate) {
    cycles += 1;
    expiry = addBillingMonths(anchor, cycles * intervalMonths);
  }
  return expiry;
}

export type PrepaidStatus = "ACTIVE" | "GRACE_PERIOD" | "SUSPENDED";

export function prepaidStatusForDate(
  expiryDate: Date,
  graceDays: number,
  currentDate: Date,
): PrepaidStatus {
  if (!Number.isInteger(graceDays) || graceDays < 0 || graceDays > 30) {
    throw new RangeError("Grace period days must be an integer between 0 and 30.");
  }
  const expiry = utcDate(expiryDate);
  const today = utcDate(currentDate);
  if (today < expiry) return "ACTIVE";
  if (graceDays === 0) return "SUSPENDED";
  const graceEnd = new Date(expiry);
  graceEnd.setUTCDate(graceEnd.getUTCDate() + graceDays);
  return today < graceEnd ? "GRACE_PERIOD" : "SUSPENDED";
}
