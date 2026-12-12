import { Prisma } from "@prisma/client";

export type InvoiceBalanceInput = {
  total: Prisma.Decimal | string | number;
  paidAmount: Prisma.Decimal | string | number;
  creditedAmount: Prisma.Decimal | string | number;
};

function decimal(value: InvoiceBalanceInput["total"]): Prisma.Decimal {
  return new Prisma.Decimal(value).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
}

export function calculateInvoiceBalance(input: InvoiceBalanceInput): {
  total: Prisma.Decimal;
  paidAmount: Prisma.Decimal;
  creditedAmount: Prisma.Decimal;
  netPayable: Prisma.Decimal;
  dueAmount: Prisma.Decimal;
} {
  const total = decimal(input.total);
  const paidAmount = decimal(input.paidAmount);
  const creditedAmount = decimal(input.creditedAmount);
  const netPayable = Prisma.Decimal.max(0, total.minus(creditedAmount));
  const dueAmount = Prisma.Decimal.max(0, netPayable.minus(paidAmount));
  return { total, paidAmount, creditedAmount, netPayable, dueAmount };
}
