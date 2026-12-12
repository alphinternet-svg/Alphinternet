import { AuditAction, InvoiceStatus, Prisma, type TaxProfile } from "@prisma/client";

import { env } from "../config/env.js";
import { prisma } from "../database/prisma.js";

export type TaxPricingMode = "TAX_EXCLUSIVE" | "TAX_INCLUSIVE";
export type TaxDecimalInput = Prisma.Decimal | string | number;

export class TaxInvoiceError extends Error {
  constructor(
    message: string,
    readonly statusCode = 400,
    readonly code = "tax_invoice_error",
  ) {
    super(message);
    this.name = "TaxInvoiceError";
  }
}

export type TaxLineCalculation = {
  amount: Prisma.Decimal;
  discount: Prisma.Decimal;
  taxableAmount: Prisma.Decimal;
  sdAmount: Prisma.Decimal;
  vatAmount: Prisma.Decimal;
  levyAmount: Prisma.Decimal;
  taxAmount: Prisma.Decimal;
  total: Prisma.Decimal;
  snapshot: Record<string, unknown>;
};

const ZERO = new Prisma.Decimal(0);
const ONE = new Prisma.Decimal(1);
const MONEY_SCALE = 2;
const MAX_SERIALIZATION_RETRIES = 12;

function decimal(value: TaxDecimalInput): Prisma.Decimal {
  let result: Prisma.Decimal;
  try {
    result = value instanceof Prisma.Decimal ? value : new Prisma.Decimal(String(value));
  } catch {
    throw new TaxInvoiceError("A valid decimal value is required.", 400, "invalid_tax_decimal");
  }
  if (!result.isFinite()) {
    throw new TaxInvoiceError("A finite decimal value is required.", 400, "invalid_tax_decimal");
  }
  return result;
}

function money(value: TaxDecimalInput): Prisma.Decimal {
  return decimal(value).toDecimalPlaces(MONEY_SCALE, Prisma.Decimal.ROUND_HALF_UP);
}

function moneyString(value: Prisma.Decimal): string {
  return value.toFixed(MONEY_SCALE);
}

function percentage(value: TaxDecimalInput, code: string): Prisma.Decimal {
  const rate = decimal(value);
  if (rate.lt(0) || rate.gt(100)) {
    throw new TaxInvoiceError(`${code} must be between 0 and 100.`, 400, "invalid_tax_rate");
  }
  return rate.div(100);
}

export function parseTaxPricingMode(value: string | null | undefined): TaxPricingMode {
  const mode = value ?? "TAX_EXCLUSIVE";
  if (mode !== "TAX_EXCLUSIVE" && mode !== "TAX_INCLUSIVE") {
    throw new TaxInvoiceError("Unsupported tax pricing mode.", 400, "invalid_tax_pricing_mode");
  }
  return mode;
}

export function calculateTaxLine(input: {
  amount: TaxDecimalInput;
  discount?: TaxDecimalInput;
  adjustment?: TaxDecimalInput;
  vatRate: TaxDecimalInput;
  sdRate: TaxDecimalInput;
  levyRate: TaxDecimalInput;
  vatOnSd: boolean;
  pricingMode: TaxPricingMode | string;
}): TaxLineCalculation {
  const amount = money(input.amount);
  const discount = money(input.discount ?? 0);
  const adjustment = money(input.adjustment ?? 0);
  if (amount.lt(0) || discount.lt(0) || discount.gt(amount)) {
    throw new TaxInvoiceError(
      "Line amount and discount must be nonnegative and discount cannot exceed amount.",
      400,
      "invalid_tax_line_amount",
    );
  }
  const vatRate = percentage(input.vatRate, "VAT rate");
  const sdRate = percentage(input.sdRate, "SD rate");
  const levyRate = percentage(input.levyRate, "Levy rate");
  const pricingMode = parseTaxPricingMode(input.pricingMode);
  const gross = money(amount.minus(discount));

  let taxableAmount: Prisma.Decimal;
  let sdAmount: Prisma.Decimal;
  let vatAmount: Prisma.Decimal;
  let levyAmount: Prisma.Decimal;
  let unroundedTaxableAmount: Prisma.Decimal;
  let inclusiveRoundingAdjustment = ZERO;

  if (pricingMode === "TAX_INCLUSIVE") {
    const vatMultiplier = input.vatOnSd ? ONE.plus(sdRate) : ONE;
    const divisor = ONE.plus(sdRate).plus(levyRate).plus(vatRate.times(vatMultiplier));
    if (divisor.lte(0)) {
      throw new TaxInvoiceError(
        "Tax rates produce an invalid inclusive divisor.",
        400,
        "invalid_tax_rate",
      );
    }
    unroundedTaxableAmount = gross.div(divisor);
    sdAmount = money(unroundedTaxableAmount.times(sdRate));
    levyAmount = money(unroundedTaxableAmount.times(levyRate));
    vatAmount = money(unroundedTaxableAmount.plus(input.vatOnSd ? sdAmount : ZERO).times(vatRate));
    taxableAmount = money(gross.minus(sdAmount).minus(levyAmount).minus(vatAmount));
    inclusiveRoundingAdjustment = taxableAmount.minus(money(unroundedTaxableAmount));
  } else {
    taxableAmount = gross;
    unroundedTaxableAmount = taxableAmount;
    sdAmount = money(taxableAmount.times(sdRate));
    levyAmount = money(taxableAmount.times(levyRate));
    vatAmount = money(taxableAmount.plus(input.vatOnSd ? sdAmount : ZERO).times(vatRate));
  }

  if (taxableAmount.lt(0)) {
    throw new TaxInvoiceError(
      "Tax rates exceed the inclusive line amount.",
      400,
      "invalid_tax_rate",
    );
  }
  const taxAmount = money(sdAmount.plus(vatAmount).plus(levyAmount));
  const total = money(taxableAmount.plus(taxAmount).plus(adjustment));

  return {
    amount,
    discount,
    taxableAmount,
    sdAmount,
    vatAmount,
    levyAmount,
    taxAmount,
    total,
    snapshot: {
      version: 1,
      pricingMode,
      enteredAmount: moneyString(amount),
      discount: moneyString(discount),
      adjustment: moneyString(adjustment),
      vatRate:
        input.vatRate instanceof Prisma.Decimal ? input.vatRate.toString() : String(input.vatRate),
      sdRate:
        input.sdRate instanceof Prisma.Decimal ? input.sdRate.toString() : String(input.sdRate),
      levyRate:
        input.levyRate instanceof Prisma.Decimal
          ? input.levyRate.toString()
          : String(input.levyRate),
      vatOnSd: input.vatOnSd,
      roundingMode: "ROUND_HALF_UP",
      moneyScale: MONEY_SCALE,
      unroundedTaxableAmount: unroundedTaxableAmount.toString(),
      inclusiveRoundingAdjustment: moneyString(inclusiveRoundingAdjustment),
      taxableAmount: moneyString(taxableAmount),
      sdAmount: moneyString(sdAmount),
      vatAmount: moneyString(vatAmount),
      levyAmount: moneyString(levyAmount),
      taxAmount: moneyString(taxAmount),
      total: moneyString(total),
    },
  };
}

export function fiscalYearFor(
  date: Date,
  startMonth = env.BILLING_FISCAL_YEAR_START_MONTH,
): string {
  if (!Number.isFinite(date.getTime())) {
    throw new TaxInvoiceError("A valid tax issue date is required.", 400, "invalid_tax_issue_date");
  }
  if (!Number.isInteger(startMonth) || startMonth < 1 || startMonth > 12) {
    throw new TaxInvoiceError(
      "The fiscal year start month must be between 1 and 12.",
      400,
      "invalid_fiscal_year",
    );
  }
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() + 1;
  if (startMonth === 1) return String(year);
  const startYear = month >= startMonth ? year : year - 1;
  return `${startYear}-${String((startYear + 1) % 100).padStart(2, "0")}`;
}

function sumDecimals(values: Prisma.Decimal[]): Prisma.Decimal {
  return values.reduce((total, value) => total.plus(value), ZERO);
}

function allocateDiscount(
  items: Array<{ id: string; amount: Prisma.Decimal }>,
  discount: Prisma.Decimal,
) {
  const total = sumDecimals(items.map(({ amount }) => amount));
  if (discount.eq(0)) return items.map(() => ZERO);
  if (total.lte(0) || discount.gt(total)) {
    throw new TaxInvoiceError(
      "Invoice discount cannot exceed the line amount total.",
      400,
      "invalid_tax_discount",
    );
  }
  const allocations: Prisma.Decimal[] = [];
  let cumulativeAmount = ZERO;
  let previousAllocation = ZERO;
  for (let index = 0; index < items.length; index += 1) {
    cumulativeAmount = cumulativeAmount.plus(items[index].amount);
    const cumulativeAllocation =
      index === items.length - 1 ? discount : money(discount.times(cumulativeAmount).div(total));
    allocations.push(cumulativeAllocation.minus(previousAllocation));
    previousAllocation = cumulativeAllocation;
  }
  return allocations;
}

export async function recalculateDraftInvoice(
  transaction: Prisma.TransactionClient,
  invoiceId: string,
  changes: {
    amount?: Prisma.Decimal;
    discount?: Prisma.Decimal;
    tax?: Prisma.Decimal;
    adjustment?: Prisma.Decimal;
    lineItems?: Array<{ description: string; amount: Prisma.Decimal }>;
  },
): Promise<void> {
  await transaction.$queryRaw(Prisma.sql`
    SELECT "id" FROM "Invoice" WHERE "id" = ${invoiceId} FOR UPDATE
  `);
  let invoice = await transaction.invoice.findUniqueOrThrow({
    where: { id: invoiceId },
    include: { items: { orderBy: { createdAt: "asc" } }, tax_profile: true },
  });
  if (invoice.status !== InvoiceStatus.DRAFT) {
    throw new TaxInvoiceError(
      "Only a draft invoice can be recalculated.",
      409,
      "invoice_not_draft",
    );
  }
  if (invoice.tax_issued_at || invoice.tax_invoice_number) {
    throw new TaxInvoiceError(
      "Issued tax invoice financial fields cannot be changed.",
      409,
      "issued_tax_invoice_immutable",
    );
  }
  if (invoice.items.length === 0) {
    throw new TaxInvoiceError(
      "A draft invoice requires at least one line item.",
      409,
      "tax_invoice_items_required",
    );
  }
  const requestedItems = changes.lineItems?.map((item) => ({
    description: item.description.trim(),
    amount: money(item.amount),
  }));
  if (requestedItems?.some((item) => !item.description || item.amount.lt(0))) {
    throw new TaxInvoiceError("Draft line items are invalid.", 400, "invalid_invoice_line_items");
  }
  const amount = money(
    changes.amount ??
      (requestedItems ? sumDecimals(requestedItems.map((item) => item.amount)) : invoice.amount),
  );
  const discount = money(changes.discount ?? invoice.discount ?? ZERO);
  const adjustment = money(changes.adjustment ?? invoice.adjustment);
  if (amount.lt(0) || discount.lt(0) || discount.gt(amount) || adjustment.lt(0)) {
    throw new TaxInvoiceError(
      "Draft amount, discount, and adjustment are invalid.",
      400,
      "invalid_tax_discount",
    );
  }
  if (changes.amount && !requestedItems && invoice.items.length !== 1) {
    throw new TaxInvoiceError(
      "Change line items individually before changing the total invoice amount.",
      409,
      "draft_invoice_line_edit_required",
    );
  }

  const lineAmounts = requestedItems
    ? requestedItems.map((item) => item.amount)
    : changes.amount
      ? [amount]
      : invoice.items.map((item) => money(item.amount));
  if (requestedItems && requestedItems.length === 0) {
    throw new TaxInvoiceError(
      "A draft invoice requires at least one line item.",
      400,
      "tax_invoice_items_required",
    );
  }
  if (!sumDecimals(lineAmounts).eq(amount)) {
    throw new TaxInvoiceError(
      "Invoice amount must equal the sum of its line items.",
      409,
      "tax_invoice_draft_mismatch",
    );
  }
  if (invoice.tax_profile && changes.tax !== undefined) {
    throw new TaxInvoiceError(
      "Tax-profile pricing cannot be combined with a manually supplied tax amount.",
      400,
      "invalid_tax_input",
    );
  }

  if (requestedItems) {
    await transaction.invoiceItem.deleteMany({ where: { invoice_id: invoice.id } });
    await transaction.invoiceItem.createMany({
      data: requestedItems.map((item) => ({
        invoice_id: invoice.id,
        description: item.description,
        amount: item.amount,
      })),
    });
    invoice = await transaction.invoice.findUniqueOrThrow({
      where: { id: invoice.id },
      include: { items: { orderBy: { createdAt: "asc" } }, tax_profile: true },
    });
  }

  const manualTax = money(changes.tax ?? invoice.tax_amount);
  if (manualTax.lt(0)) {
    throw new TaxInvoiceError("Tax amount cannot be negative.", 400, "invalid_tax_amount");
  }
  const allocations = allocateDiscount(
    invoice.items.map((item, index) => ({ id: item.id, amount: lineAmounts[index] })),
    discount,
  );
  let taxableAmount = money(amount.minus(discount));
  let sdAmount = ZERO;
  let vatAmount = ZERO;
  let levyAmount = ZERO;
  let taxAmount = manualTax;
  let total = money(taxableAmount.plus(taxAmount).plus(adjustment));

  if (invoice.tax_profile) {
    if (!invoice.tax_profile.active) {
      throw new TaxInvoiceError(
        "An active tax profile is required.",
        409,
        "tax_profile_unavailable",
      );
    }
    validateTaxProfileRates(invoice.tax_profile);
    const pricingMode = parseTaxPricingMode(invoice.tax_pricing_mode);
    const calculations = lineAmounts.map((lineAmount, index) =>
      calculateTaxLine({
        amount: lineAmount,
        discount: allocations[index],
        vatRate: invoice.tax_profile!.vat_rate,
        sdRate: invoice.tax_profile!.sd_rate,
        levyRate: invoice.tax_profile!.levy_rate,
        vatOnSd: invoice.tax_profile!.vat_on_sd,
        pricingMode,
      }),
    );
    taxableAmount = money(sumDecimals(calculations.map((entry) => entry.taxableAmount)));
    sdAmount = money(sumDecimals(calculations.map((entry) => entry.sdAmount)));
    vatAmount = money(sumDecimals(calculations.map((entry) => entry.vatAmount)));
    levyAmount = money(sumDecimals(calculations.map((entry) => entry.levyAmount)));
    taxAmount = money(sdAmount.plus(vatAmount).plus(levyAmount));
    total = money(sumDecimals(calculations.map((entry) => entry.total)).plus(adjustment));
    for (let index = 0; index < invoice.items.length; index += 1) {
      const calculation = calculations[index];
      await transaction.invoiceItem.update({
        where: { id: invoice.items[index].id },
        data: {
          amount: lineAmounts[index],
          taxable_amount: calculation.taxableAmount,
          sd_amount: calculation.sdAmount,
          vat_amount: calculation.vatAmount,
          levy_amount: calculation.levyAmount,
          tax_amount: calculation.taxAmount,
          tax_pricing_mode: pricingMode,
        },
      });
    }
  } else {
    for (let index = 0; index < invoice.items.length; index += 1) {
      await transaction.invoiceItem.update({
        where: { id: invoice.items[index].id },
        data: {
          amount: lineAmounts[index],
          taxable_amount: money(lineAmounts[index].minus(allocations[index])),
          sd_amount: ZERO,
          vat_amount: ZERO,
          levy_amount: ZERO,
          tax_amount: index === invoice.items.length - 1 ? taxAmount : ZERO,
        },
      });
    }
  }

  if (total.lt(0)) {
    throw new TaxInvoiceError("Invoice total cannot be negative.", 400, "invalid_tax_total");
  }
  await transaction.invoice.update({
    where: { id: invoice.id },
    data: {
      amount,
      discount,
      adjustment,
      taxable_amount: taxableAmount,
      sd_amount: sdAmount,
      vat_amount: vatAmount,
      levy_amount: levyAmount,
      tax_amount: taxAmount,
      total,
    },
  });
}

const taxInvoiceInclude = {
  customer: {
    include: {
      addresses: {
        where: { deletedAt: null },
        orderBy: [{ is_primary: "desc" }, { createdAt: "asc" }],
        take: 1,
      },
    },
  },
  subscription: true,
  tax_profile: true,
  items: true,
} satisfies Prisma.InvoiceInclude;

export type TaxInvoiceRecord = Prisma.InvoiceGetPayload<{ include: typeof taxInvoiceInclude }>;

export type IssueTaxInvoiceOptions = {
  taxProfileId?: string;
  pricingMode?: TaxPricingMode | string;
  referenceDate?: Date;
};

function isSerializationFailure(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return false;
  if (error.code === "P2034") return true;
  if (error.code !== "P2010") return false;
  const metaCode = typeof error.meta?.code === "string" ? error.meta.code : null;
  const metaMessage = typeof error.meta?.message === "string" ? error.meta.message : "";
  const message = `${error.message} ${metaMessage}`;
  return (
    metaCode === "40001" ||
    metaCode === "40P01" ||
    /\b(?:40001|40P01)\b/.test(message) ||
    /could not serialize access/i.test(message) ||
    /deadlock detected/i.test(message)
  );
}

export async function runSerializableTaxTransaction<T>(
  operation: (transaction: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await prisma.$transaction(operation, {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      });
    } catch (error) {
      if (!isSerializationFailure(error) || attempt >= MAX_SERIALIZATION_RETRIES) throw error;
      const delayMs = Math.min(250, 5 * 2 ** attempt) + Math.floor(Math.random() * 10);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

export async function issueTaxInvoice(
  transaction: Prisma.TransactionClient,
  invoiceId: string,
  options: IssueTaxInvoiceOptions = {},
): Promise<TaxInvoiceRecord> {
  const referenceDate = options.referenceDate ?? new Date();
  const locked = await transaction.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT "id" FROM "Invoice" WHERE "id" = ${invoiceId} FOR UPDATE
  `);
  if (locked.length !== 1) {
    throw new TaxInvoiceError("Tax invoice not found.", 404, "tax_invoice_not_found");
  }
  const invoice = await transaction.invoice.findUniqueOrThrow({
    where: { id: invoiceId },
    include: taxInvoiceInclude,
  });

  if (invoice.tax_issued_at || invoice.tax_invoice_number) {
    if (!invoice.tax_issued_at || !invoice.tax_invoice_number) {
      throw new TaxInvoiceError(
        "The tax invoice issuance state is incomplete.",
        409,
        "tax_invoice_state_invalid",
      );
    }
    if (options.taxProfileId && options.taxProfileId !== invoice.tax_profile_id) {
      throw new TaxInvoiceError(
        "The issued tax invoice uses a different tax profile.",
        409,
        "tax_profile_mismatch",
      );
    }
    if (
      options.pricingMode &&
      parseTaxPricingMode(options.pricingMode) !== invoice.tax_pricing_mode
    ) {
      throw new TaxInvoiceError(
        "The issued tax invoice uses a different pricing mode.",
        409,
        "tax_pricing_mode_mismatch",
      );
    }
    return invoice;
  }

  const taxProfileId = options.taxProfileId ?? invoice.tax_profile_id;
  if (!taxProfileId) {
    throw new TaxInvoiceError("A tax profile is required.", 400, "tax_profile_required");
  }
  if (invoice.tax_profile_id && invoice.tax_profile_id !== taxProfileId) {
    throw new TaxInvoiceError(
      "The invoice is assigned to a different tax profile.",
      409,
      "tax_profile_mismatch",
    );
  }
  const pricingMode = parseTaxPricingMode(options.pricingMode ?? invoice.tax_pricing_mode);
  if (invoice.tax_pricing_mode && invoice.tax_pricing_mode !== pricingMode) {
    throw new TaxInvoiceError(
      "The invoice uses a different pricing mode.",
      409,
      "tax_pricing_mode_mismatch",
    );
  }
  const profile = await transaction.taxProfile.findUnique({ where: { id: taxProfileId } });
  if (!profile || !profile.active) {
    throw new TaxInvoiceError("An active tax profile is required.", 404, "tax_profile_unavailable");
  }
  validateTaxProfileRates(profile);
  if (invoice.items.length === 0) {
    throw new TaxInvoiceError(
      "A tax invoice requires at least one line item.",
      400,
      "tax_invoice_items_required",
    );
  }

  const lineAmounts = invoice.items.map((item) => money(item.amount));
  const invoiceAmount = money(invoice.amount);
  const lineAmountTotal = sumDecimals(lineAmounts);
  if (!invoiceAmount.eq(lineAmountTotal)) {
    throw new TaxInvoiceError(
      "Invoice amount must equal the sum of its line items before tax issuance.",
      409,
      "tax_invoice_draft_mismatch",
    );
  }
  const discount = money(invoice.discount ?? 0);
  const adjustment = money(invoice.adjustment ?? 0);
  const discountAllocations = allocateDiscount(
    invoice.items.map((item, index) => ({ id: item.id, amount: lineAmounts[index] })),
    discount,
  );
  const calculations = invoice.items.map((item, index) =>
    calculateTaxLine({
      amount: lineAmounts[index],
      discount: discountAllocations[index],
      vatRate: profile.vat_rate,
      sdRate: profile.sd_rate,
      levyRate: profile.levy_rate,
      vatOnSd: profile.vat_on_sd,
      pricingMode,
    }),
  );
  const taxableAmount = money(sumDecimals(calculations.map(({ taxableAmount: value }) => value)));
  const sdAmount = money(sumDecimals(calculations.map(({ sdAmount: value }) => value)));
  const vatAmount = money(sumDecimals(calculations.map(({ vatAmount: value }) => value)));
  const levyAmount = money(sumDecimals(calculations.map(({ levyAmount: value }) => value)));
  const taxAmount = money(sdAmount.plus(vatAmount).plus(levyAmount));
  const total = money(sumDecimals(calculations.map(({ total: value }) => value)).plus(adjustment));
  if (total.lt(0)) {
    throw new TaxInvoiceError(
      "The tax invoice total cannot be negative.",
      400,
      "invalid_tax_total",
    );
  }

  const fiscalYear = fiscalYearFor(referenceDate);
  await transaction.fiscalInvoiceSequence.upsert({
    where: { tax_profile_id_fiscal_year: { tax_profile_id: profile.id, fiscal_year: fiscalYear } },
    create: {
      tax_profile_id: profile.id,
      fiscal_year: fiscalYear,
      prefix: profile.invoice_prefix,
      next_number: 1n,
    },
    update: {},
  });
  const sequences = await transaction.$queryRaw<
    Array<{ id: string; prefix: string; next_number: bigint }>
  >(Prisma.sql`
    SELECT "id", "prefix", "next_number"
    FROM "FiscalInvoiceSequence"
    WHERE "tax_profile_id" = ${profile.id} AND "fiscal_year" = ${fiscalYear}
    FOR UPDATE
  `);
  const sequence = sequences[0];
  if (!sequence || sequence.next_number < 1n) {
    throw new TaxInvoiceError(
      "The fiscal invoice sequence is invalid.",
      409,
      "tax_sequence_invalid",
    );
  }
  const invoiceNumber = `${sequence.prefix}-${fiscalYear}-${sequence.next_number.toString().padStart(6, "0")}`;
  const incremented = await transaction.fiscalInvoiceSequence.updateMany({
    where: { id: sequence.id, next_number: sequence.next_number },
    data: { next_number: sequence.next_number + 1n },
  });
  if (incremented.count !== 1) {
    throw new TaxInvoiceError(
      "The fiscal invoice sequence changed concurrently.",
      409,
      "tax_sequence_conflict",
    );
  }

  const lineSnapshots = calculations.map((calculation, index) => ({
    ...calculation.snapshot,
    itemId: invoice.items[index].id,
    description: invoice.items[index].description,
  }));
  for (let index = 0; index < invoice.items.length; index += 1) {
    const calculation = calculations[index];
    await transaction.invoiceItem.update({
      where: { id: invoice.items[index].id },
      data: {
        taxable_amount: calculation.taxableAmount,
        sd_amount: calculation.sdAmount,
        vat_amount: calculation.vatAmount,
        levy_amount: calculation.levyAmount,
        tax_amount: calculation.taxAmount,
        tax_pricing_mode: pricingMode,
        tax_snapshot: lineSnapshots[index] as Prisma.InputJsonValue,
      },
    });
  }

  const buyerAddress = invoice.customer.addresses[0]
    ? [
        invoice.customer.addresses[0].address_line_1,
        invoice.customer.addresses[0].address_line_2,
        invoice.customer.addresses[0].area,
        invoice.customer.addresses[0].city,
        invoice.customer.addresses[0].district,
        invoice.customer.addresses[0].division,
        invoice.customer.addresses[0].postal_code,
      ]
        .filter((part): part is string => Boolean(part?.trim()))
        .join(", ")
    : null;
  const serviceSnapshot = {
    packageName: invoice.subscription?.package_name ?? invoice.customer.package_name,
    billingCycle: invoice.subscription?.billing_cycle ?? null,
    descriptions: invoice.items.map(({ description }) => description),
  };
  const invoiceSnapshot = {
    version: 1,
    issuedAt: referenceDate.toISOString(),
    fiscalYear,
    taxInvoiceNumber: invoiceNumber,
    pricingMode,
    roundingMode: "ROUND_HALF_UP",
    moneyScale: MONEY_SCALE,
    rateUnit: "percent",
    vatFormula: profile.vat_on_sd
      ? "VAT = (taxable base + SD) * VAT rate"
      : "VAT = taxable base * VAT rate",
    taxProfile: {
      id: profile.id,
      businessId: profile.business_id,
      name: profile.name,
      legalName: profile.legal_name,
      registeredAddress: profile.registered_address,
      binNumber: profile.bin_number,
      vatRate: profile.vat_rate.toString(),
      sdRate: profile.sd_rate.toString(),
      levyRate: profile.levy_rate.toString(),
      vatOnSd: profile.vat_on_sd,
      invoicePrefix: profile.invoice_prefix,
    },
    sequencePrefix: sequence.prefix,
    invoice: {
      id: invoice.id,
      businessId: invoice.business_id,
      customerId: invoice.customer_id,
      customerBusinessId: invoice.customer.business_id,
      buyer: {
        name: invoice.customer.name,
        businessId: invoice.customer.business_id,
        tin: invoice.customer.tin_number,
        bin: invoice.customer.bin_number,
        address: buyerAddress,
      },
      subscriptionId: invoice.subscription_id,
      period: invoice.period,
      service: serviceSnapshot,
    },
    totals: {
      amount: moneyString(invoiceAmount),
      discount: moneyString(discount),
      adjustment: moneyString(adjustment),
      taxableAmount: moneyString(taxableAmount),
      sdAmount: moneyString(sdAmount),
      vatAmount: moneyString(vatAmount),
      levyAmount: moneyString(levyAmount),
      taxAmount: moneyString(taxAmount),
      total: moneyString(total),
    },
    lines: lineSnapshots,
  };

  await transaction.invoice.update({
    where: { id: invoice.id },
    data: {
      amount: invoiceAmount,
      discount,
      adjustment,
      taxable_amount: taxableAmount,
      sd_amount: sdAmount,
      vat_amount: vatAmount,
      levy_amount: levyAmount,
      tax_amount: taxAmount,
      total,
      tax_profile_id: profile.id,
      tax_pricing_mode: pricingMode,
      fiscal_year: fiscalYear,
      tax_invoice_number: invoiceNumber,
      tax_snapshot: invoiceSnapshot as Prisma.InputJsonValue,
      tax_issued_at: referenceDate,
      ...(invoice.status === InvoiceStatus.DRAFT ? { status: InvoiceStatus.DUE } : {}),
      buyer_name: invoice.customer.name,
      buyer_tin: invoice.customer.tin_number,
      buyer_bin: invoice.customer.bin_number,
      buyer_address: buyerAddress,
      billing_period_snapshot: invoice.period,
      service_snapshot: serviceSnapshot as Prisma.InputJsonValue,
    },
  });
  if (invoice.status === InvoiceStatus.DRAFT) {
    await transaction.invoiceStatusHistory.create({
      data: {
        invoice_id: invoice.id,
        status: InvoiceStatus.DUE,
        reason: "Draft tax invoice issued",
      },
    });
  }

  return transaction.invoice.findUniqueOrThrow({
    where: { id: invoice.id },
    include: taxInvoiceInclude,
  });
}

function validateTaxProfileRates(profile: TaxProfile): void {
  percentage(profile.vat_rate, "VAT rate");
  percentage(profile.sd_rate, "SD rate");
  percentage(profile.levy_rate, "Levy rate");
  if (!profile.invoice_prefix.trim()) {
    throw new TaxInvoiceError("The tax invoice prefix cannot be empty.", 400, "invalid_tax_prefix");
  }
}

export async function issueTaxInvoiceWithRetry(
  invoiceId: string,
  options: IssueTaxInvoiceOptions = {},
): Promise<TaxInvoiceRecord> {
  return runSerializableTaxTransaction((transaction) =>
    issueTaxInvoice(transaction, invoiceId, options),
  );
}

export type IssueCreditNoteInput = {
  reason: string;
  adjustmentAmount: TaxDecimalInput;
  actorEmployeeId?: string;
};

export async function issueCreditNoteWithRetry(invoiceId: string, input: IssueCreditNoteInput) {
  return runSerializableTaxTransaction((transaction) =>
    issueCreditNote(transaction, invoiceId, input),
  );
}

async function issueCreditNote(
  transaction: Prisma.TransactionClient,
  invoiceId: string,
  input: IssueCreditNoteInput,
) {
  const reason = input.reason.trim();
  if (reason.length < 5) {
    throw new TaxInvoiceError(
      "A credit note reason of at least five characters is required.",
      400,
      "invalid_credit_note_reason",
    );
  }
  const adjustmentAmount = money(input.adjustmentAmount);
  if (adjustmentAmount.lte(0)) {
    throw new TaxInvoiceError(
      "The credit note amount must be greater than zero.",
      400,
      "invalid_credit_note_amount",
    );
  }

  const locked = await transaction.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT "id" FROM "Invoice" WHERE "id" = ${invoiceId} FOR UPDATE
  `);
  if (locked.length !== 1) {
    throw new TaxInvoiceError("Tax invoice not found.", 404, "tax_invoice_not_found");
  }
  const invoice = await transaction.invoice.findUniqueOrThrow({
    where: { id: invoiceId },
    include: { tax_profile: true },
  });
  if (
    !invoice.tax_issued_at ||
    !invoice.tax_invoice_number ||
    !invoice.fiscal_year ||
    !invoice.tax_profile
  ) {
    throw new TaxInvoiceError(
      "Only an issued tax invoice can receive a credit note.",
      409,
      "tax_invoice_not_issued",
    );
  }

  const previousCredits = await transaction.creditNote.aggregate({
    where: { invoice_id: invoice.id },
    _sum: { adjustment_amount: true },
  });
  const creditedAmount = previousCredits._sum.adjustment_amount ?? ZERO;
  const remainingCreditable = money(invoice.total.minus(creditedAmount));
  if (adjustmentAmount.gt(remainingCreditable)) {
    throw new TaxInvoiceError(
      "The credit note exceeds the remaining creditable invoice amount.",
      409,
      "credit_note_exceeds_invoice",
    );
  }

  const profile = invoice.tax_profile;
  const fiscalYear = invoice.fiscal_year;
  await transaction.fiscalInvoiceSequence.upsert({
    where: {
      tax_profile_id_fiscal_year: { tax_profile_id: profile.id, fiscal_year: fiscalYear },
    },
    create: {
      tax_profile_id: profile.id,
      fiscal_year: fiscalYear,
      prefix: profile.invoice_prefix,
      next_number: 1n,
      credit_note_next_number: 1n,
    },
    update: {},
  });
  const sequences = await transaction.$queryRaw<
    Array<{ id: string; credit_note_next_number: bigint }>
  >(Prisma.sql`
    SELECT "id", "credit_note_next_number"
    FROM "FiscalInvoiceSequence"
    WHERE "tax_profile_id" = ${profile.id} AND "fiscal_year" = ${fiscalYear}
    FOR UPDATE
  `);
  const sequence = sequences[0];
  if (!sequence || sequence.credit_note_next_number < 1n) {
    throw new TaxInvoiceError(
      "The fiscal credit note sequence is invalid.",
      409,
      "credit_note_sequence_invalid",
    );
  }
  const creditNoteNumber = `CN-${profile.invoice_prefix.trim().toUpperCase()}-${fiscalYear}-${sequence.credit_note_next_number
    .toString()
    .padStart(6, "0")}`;
  const incremented = await transaction.fiscalInvoiceSequence.updateMany({
    where: {
      id: sequence.id,
      credit_note_next_number: sequence.credit_note_next_number,
    },
    data: { credit_note_next_number: sequence.credit_note_next_number + 1n },
  });
  if (incremented.count !== 1) {
    throw new TaxInvoiceError(
      "The fiscal credit note sequence changed concurrently.",
      409,
      "credit_note_sequence_conflict",
    );
  }

  const snapshot = {
    version: 1,
    issuedAt: new Date().toISOString(),
    originalTaxInvoiceNumber: invoice.tax_invoice_number,
    fiscalYear,
    adjustmentAmount: moneyString(adjustmentAmount),
    originalTotal: moneyString(invoice.total),
    previouslyCreditedAmount: moneyString(creditedAmount),
    remainingCreditableBefore: moneyString(remainingCreditable),
    remainingCreditableAfter: moneyString(remainingCreditable.minus(adjustmentAmount)),
    taxProfile: {
      id: profile.id,
      vatRate: profile.vat_rate.toString(),
      sdRate: profile.sd_rate.toString(),
      levyRate: profile.levy_rate.toString(),
    },
  };
  const creditNote = await transaction.creditNote.create({
    data: {
      invoice_id: invoice.id,
      credit_note_number: creditNoteNumber,
      fiscal_year: fiscalYear,
      reason,
      adjustment_amount: adjustmentAmount,
      original_tax_invoice_number: invoice.tax_invoice_number,
      tax_snapshot: snapshot as Prisma.InputJsonValue,
      created_by_employee_id: input.actorEmployeeId ?? null,
    },
  });
  await transaction.auditLog.create({
    data: {
      actor_id: input.actorEmployeeId ?? null,
      action: AuditAction.CREATE,
      module: "billing",
      entity_type: "CreditNote",
      entity_id: creditNote.id,
      reason,
      new_value: {
        creditNoteNumber,
        originalTaxInvoiceNumber: invoice.tax_invoice_number,
        adjustmentAmount: moneyString(adjustmentAmount),
      },
    },
  });
  return creditNote;
}

export type TaxProfileInput = {
  businessId: string;
  name: string;
  legalName: string;
  registeredAddress: string;
  binNumber: string;
  vatRate: TaxDecimalInput;
  sdRate: TaxDecimalInput;
  levyRate?: TaxDecimalInput;
  vatOnSd?: boolean;
  invoicePrefix?: string;
  active?: boolean;
};

export type TaxProfileView = {
  id: string;
  businessId: string;
  name: string;
  legalName: string | null;
  registeredAddress: string | null;
  binNumber: string | null;
  vatRate: string;
  sdRate: string;
  levyRate: string;
  vatOnSd: boolean;
  invoicePrefix: string;
  active: boolean;
  createdAt: string;
  updatedAt: string;
};

function serializeTaxProfile(profile: TaxProfile): TaxProfileView {
  return {
    id: profile.id,
    businessId: profile.business_id,
    name: profile.name,
    legalName: profile.legal_name,
    registeredAddress: profile.registered_address,
    binNumber: profile.bin_number,
    vatRate: profile.vat_rate.toString(),
    sdRate: profile.sd_rate.toString(),
    levyRate: profile.levy_rate.toString(),
    vatOnSd: profile.vat_on_sd,
    invoicePrefix: profile.invoice_prefix,
    active: profile.active,
    createdAt: profile.createdAt.toISOString(),
    updatedAt: profile.updatedAt.toISOString(),
  };
}

export async function listTaxProfiles(): Promise<TaxProfileView[]> {
  const profiles = await prisma.taxProfile.findMany({
    orderBy: [{ active: "desc" }, { updatedAt: "desc" }],
    take: 200,
  });
  return profiles.map(serializeTaxProfile);
}

export async function createTaxProfile(
  input: TaxProfileInput,
  actorEmployeeId?: string,
): Promise<TaxProfileView> {
  const businessId = input.businessId.trim();
  const name = input.name.trim();
  const legalName = input.legalName.trim();
  const registeredAddress = input.registeredAddress.trim();
  const binNumber = input.binNumber.trim();
  const invoicePrefix = (input.invoicePrefix ?? "INV").trim().toUpperCase();
  if (!businessId || !name || !legalName || !registeredAddress || !binNumber) {
    throw new TaxInvoiceError(
      "Business ID, profile name, legal name, registered address, and BIN are required.",
      400,
      "invalid_tax_profile",
    );
  }
  if (!/^[A-Z0-9-]{2,20}$/.test(invoicePrefix)) {
    throw new TaxInvoiceError(
      "The invoice prefix must be 2–20 uppercase letters, numbers, or hyphens.",
      400,
      "invalid_tax_prefix",
    );
  }
  const vatRate = decimal(input.vatRate);
  const sdRate = decimal(input.sdRate);
  const levyRate = decimal(input.levyRate ?? 0);
  percentage(vatRate, "VAT rate");
  percentage(sdRate, "SD rate");
  percentage(levyRate, "Levy rate");
  const active = input.active ?? true;

  const profile = await prisma.$transaction(async (transaction) => {
    if (active) {
      await transaction.taxProfile.updateMany({
        where: { active: true },
        data: { active: false },
      });
    }
    const created = await transaction.taxProfile.create({
      data: {
        business_id: businessId,
        name,
        legal_name: legalName,
        registered_address: registeredAddress,
        bin_number: binNumber,
        vat_rate: vatRate,
        sd_rate: sdRate,
        levy_rate: levyRate,
        vat_on_sd: input.vatOnSd ?? true,
        invoice_prefix: invoicePrefix,
        active,
      },
    });
    await transaction.auditLog.create({
      data: {
        actor_id: actorEmployeeId ?? null,
        action: AuditAction.CREATE,
        module: "billing",
        entity_type: "TaxProfile",
        entity_id: created.id,
        new_value: {
          businessId,
          name,
          legalName,
          registeredAddress,
          binNumber,
          vatRate: vatRate.toString(),
          sdRate: sdRate.toString(),
          levyRate: levyRate.toString(),
          vatOnSd: input.vatOnSd ?? true,
          invoicePrefix,
          active,
        },
      },
    });
    return created;
  });
  return serializeTaxProfile(profile);
}

export type FiscalSequenceView = {
  id: string;
  taxProfileId: string;
  taxProfileName: string;
  fiscalYear: string;
  prefix: string;
  nextNumber: string;
  creditNoteNextNumber: string;
  updatedAt: string;
};

export async function listFiscalSequences(): Promise<FiscalSequenceView[]> {
  const sequences = await prisma.fiscalInvoiceSequence.findMany({
    include: { tax_profile: { select: { name: true } } },
    orderBy: [{ fiscal_year: "desc" }, { prefix: "asc" }],
    take: 500,
  });
  return sequences.map((sequence) => ({
    id: sequence.id,
    taxProfileId: sequence.tax_profile_id,
    taxProfileName: sequence.tax_profile.name,
    fiscalYear: sequence.fiscal_year,
    prefix: sequence.prefix,
    nextNumber: sequence.next_number.toString(),
    creditNoteNextNumber: sequence.credit_note_next_number.toString(),
    updatedAt: sequence.updatedAt.toISOString(),
  }));
}
