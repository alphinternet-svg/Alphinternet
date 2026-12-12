import PDFKit from "pdfkit";
import { Prisma } from "@prisma/client";

import { prisma } from "../database/prisma.js";
import { TaxInvoiceError } from "./tax-invoice.service.js";

type PdfDocument = InstanceType<typeof PDFKit>;

const taxInvoicePdfInclude = {
  customer: {
    include: {
      addresses: {
        where: { deletedAt: null },
        orderBy: [{ is_primary: "desc" }, { createdAt: "desc" }],
        take: 5,
      },
      radius_users: {
        where: { deletedAt: null },
        select: { username: true },
        orderBy: { updatedAt: "desc" },
        take: 10,
      },
    },
  },
  subscription: {
    include: {
      radius_entitlements: {
        orderBy: { updatedAt: "desc" },
        take: 10,
        include: { radius_user: { select: { username: true } } },
      },
    },
  },
  tax_profile: true,
  items: { orderBy: { createdAt: "asc" } },
  payment_allocations: {
    orderBy: { createdAt: "asc" },
    include: {
      payment: {
        include: {
          payment_intent: {
            select: {
              provider: true,
              gateway_transaction_id: true,
              verified_at: true,
              status: true,
            },
          },
        },
      },
    },
  },
  credit_notes: { orderBy: { created_at: "asc" } },
  status_history: { orderBy: { createdAt: "asc" } },
  suspension_events: { orderBy: { createdAt: "asc" } },
  reconnection_events: { orderBy: { createdAt: "asc" } },
} satisfies Prisma.InvoiceInclude;

type TaxInvoicePdfRecord = Prisma.InvoiceGetPayload<{ include: typeof taxInvoicePdfInclude }>;

export type TaxInvoicePdf = {
  buffer: Buffer;
  filename: string;
  invoiceNumber: string;
};

const SMALL_NUMBERS = [
  "Zero",
  "One",
  "Two",
  "Three",
  "Four",
  "Five",
  "Six",
  "Seven",
  "Eight",
  "Nine",
  "Ten",
  "Eleven",
  "Twelve",
  "Thirteen",
  "Fourteen",
  "Fifteen",
  "Sixteen",
  "Seventeen",
  "Eighteen",
  "Nineteen",
];
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];

function belowOneThousand(value: number): string {
  const parts: string[] = [];
  if (value >= 100) {
    parts.push(`${SMALL_NUMBERS[Math.floor(value / 100)]} Hundred`);
    value %= 100;
  }
  if (value >= 20) {
    parts.push(TENS[Math.floor(value / 10)]);
    if (value % 10 > 0) parts.push(SMALL_NUMBERS[value % 10]);
  } else if (value > 0) {
    parts.push(SMALL_NUMBERS[value]);
  }
  return parts.join(" ");
}

function belowTenThousand(value: number): string {
  if (value < 1000) return belowOneThousand(value);
  const thousands = belowOneThousand(Math.floor(value / 1000));
  const remainder = belowOneThousand(value % 1000);
  return remainder ? `${thousands} Thousand ${remainder}` : `${thousands} Thousand`;
}

function integerToWords(value: bigint): string {
  if (value === 0n) return "Zero";
  const groups: Array<{ value: bigint; label: string }> = [
    { value: value / 10_000_000_000_000n, label: "Kharab" },
    { value: (value / 100_000_000_000n) % 100n, label: "Arab" },
    { value: (value / 10_000_000n) % 10_000n, label: "Crore" },
    { value: (value / 100_000n) % 100n, label: "Lakh" },
    { value: (value / 1_000n) % 100n, label: "Thousand" },
    { value: value % 1_000n, label: "" },
  ];
  return groups
    .filter(({ value: groupValue }) => groupValue > 0n)
    .map(({ value: groupValue, label }) => {
      const words = belowTenThousand(Number(groupValue));
      return label ? `${words} ${label}` : words;
    })
    .join(" ");
}

export function amountInWordsBDT(value: Prisma.Decimal | string | number): string {
  const amount = new Prisma.Decimal(value).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
  const absolute = amount.abs();
  const [whole, fraction] = absolute.toFixed(2).split(".");
  const paisa = Number(fraction);
  const words = integerToWords(BigInt(whole));
  const sign = amount.lt(0) ? "Minus " : "";
  return `${sign}${words} Taka${paisa > 0 ? ` and ${belowOneThousand(paisa)} Paisa` : ""} Only`;
}

function money(value: Prisma.Decimal | string | number | null | undefined): string {
  return new Prisma.Decimal(value ?? 0).toFixed(2);
}

function numberValue(value: Prisma.Decimal | string | number | null | undefined): number {
  return Number(value ?? 0);
}

function formatDate(value: Date | string | null | undefined): string {
  if (!value) return "Not specified";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Not specified";
  return new Intl.DateTimeFormat("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(date);
}

function formatDateTime(value: Date | string | null | undefined): string {
  if (!value) return "Not recorded";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Not recorded";
  return `${formatDate(date)} ${new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "UTC",
  }).format(date)} UTC`;
}

function jsonObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function textValue(value: unknown, fallback = ""): string {
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

function addressText(
  address: TaxInvoicePdfRecord["customer"]["addresses"][number] | undefined,
): string {
  if (!address) return "Service address not recorded";
  return [
    address.address_line_1,
    address.address_line_2,
    address.area,
    address.city,
    address.district,
    address.division,
    address.postal_code,
  ]
    .filter((part): part is string => Boolean(part?.trim()))
    .join(", ");
}

function paymentEvidence(invoice: TaxInvoicePdfRecord) {
  return invoice.payment_allocations.map((allocation) => {
    const payment = allocation.payment;
    const intent = payment.payment_intent;
    const prefixedReference = payment.reference?.match(/^[^:]+:(.+)$/);
    return {
      id: payment.id,
      businessId: payment.business_id,
      amount: allocation.amount,
      method: payment.method,
      reference:
        intent?.gateway_transaction_id ??
        prefixedReference?.[1] ??
        payment.reference ??
        payment.business_id,
      paidAt: payment.paid_at,
      provider: intent?.provider ?? payment.method ?? "MANUAL",
      verifiedAt: intent?.verified_at,
      gatewayStatus: intent?.status ?? null,
    };
  });
}

function effectiveStatus(invoice: TaxInvoicePdfRecord, dueAmount: number): string {
  const credited = invoice.credit_notes.reduce(
    (sum, note) => sum + numberValue(note.adjustment_amount),
    0,
  );
  if (credited > 0) return "CREDITED";
  if (dueAmount <= 0) return "PAID";
  if (invoice.due_date && new Date(invoice.due_date).getTime() < Date.now()) return "OVERDUE";
  return "UNPAID";
}

function drawFooter(document: PdfDocument, page: number): void {
  const y = document.page.height - 34;
  document.lineWidth(0.5);
  document
    .strokeColor("#CBD5E1")
    .moveTo(36, y - 8)
    .lineTo(document.page.width - 36, y - 8)
    .stroke();
  document.font("Helvetica", 7).fillColor("#64748B");
  document.text(
    "System-generated document. Amounts and tax snapshots are immutable after issuance.",
    36,
    y,
    { width: 430 },
  );
  document.text(`Page ${page}`, document.page.width - 82, y, { width: 46, align: "right" });
}

function drawTableHeader(document: PdfDocument, y: number): number {
  const widths = [170, 58, 48, 65, 55, 50, 77];
  const labels = ["Description", "Base", "SD", "Taxable", "VAT", "Levy", "Total"];
  document.rect(36, y, 523, 25).fill("#0F172A");
  document.font("Helvetica-Bold", 7.5).fillColor("#FFFFFF");
  let x = 36;
  labels.forEach((label, index) => {
    document.text(label, x + 4, y + 8, {
      width: widths[index] - 8,
      align: index === 0 ? "left" : "right",
    });
    x += widths[index];
  });
  return y + 25;
}

function drawSummaryRow(
  document: PdfDocument,
  label: string,
  value: string,
  y: number,
  strong = false,
): number {
  document.font(strong ? "Helvetica-Bold" : "Helvetica", strong ? 9 : 8);
  document.fillColor(strong ? "#0F172A" : "#334155");
  document.text(label, 337, y, { width: 126 });
  document.text(value, 463, y, { width: 96, align: "right" });
  return y + (strong ? 17 : 15);
}

export async function generateTaxInvoicePdf(
  identifier: string,
  customerId?: string,
): Promise<TaxInvoicePdf> {
  const invoice = await prisma.invoice.findFirst({
    where: {
      AND: [
        {
          OR: [{ id: identifier }, { business_id: identifier }, { tax_invoice_number: identifier }],
        },
        ...(customerId ? [{ customer_id: customerId }] : []),
      ],
    },
    include: taxInvoicePdfInclude,
  });
  if (!invoice) {
    throw new TaxInvoiceError("Tax invoice not found.", 404, "tax_invoice_not_found");
  }
  if (!invoice.tax_issued_at || !invoice.tax_invoice_number || !invoice.fiscal_year) {
    throw new TaxInvoiceError(
      "Only an issued tax invoice can be downloaded.",
      409,
      "tax_invoice_not_issued",
    );
  }

  const snapshot = jsonObject(invoice.tax_snapshot);
  const snapshotInvoice = jsonObject(snapshot?.invoice);
  const buyerSnapshot = jsonObject(snapshotInvoice?.buyer);
  const serviceSnapshot = jsonObject(snapshotInvoice?.service);
  const snapshotProfile = jsonObject(
    snapshot && typeof snapshot.taxProfile === "object"
      ? (snapshot.taxProfile as Prisma.JsonValue)
      : null,
  );
  const seller = {
    legalName:
      textValue(snapshotProfile?.legalName) ||
      invoice.tax_profile?.legal_name ||
      invoice.tax_profile?.name ||
      "Alpha Network",
    address:
      textValue(snapshotProfile?.registeredAddress) ||
      invoice.tax_profile?.registered_address ||
      "Registered address not recorded",
    bin: textValue(snapshotProfile?.binNumber) || invoice.tax_profile?.bin_number || "Not recorded",
  };
  const paidAmount = invoice.payment_allocations.reduce(
    (sum, allocation) => sum + numberValue(allocation.amount),
    0,
  );
  const creditedAmount = invoice.credit_notes.reduce(
    (sum, note) => sum + numberValue(note.adjustment_amount),
    0,
  );
  const netAfterCredits = Math.max(0, numberValue(invoice.total) - creditedAmount);
  const dueAmount = Math.max(0, netAfterCredits - paidAmount);
  const status = effectiveStatus(invoice, dueAmount);
  const buyerName = textValue(buyerSnapshot?.name) || invoice.customer.name;
  const buyerBusinessId =
    textValue(buyerSnapshot?.businessId) || invoice.customer.business_id;
  const buyerTin = textValue(buyerSnapshot?.tin);
  const buyerBin = textValue(buyerSnapshot?.bin);
  const buyerAddress =
    textValue(buyerSnapshot?.address) || addressText(invoice.customer.addresses[0]);
  const servicePackage =
    textValue(serviceSnapshot?.packageName) ||
    invoice.subscription?.package_name ||
    invoice.customer.package_name ||
    "Not recorded";
  const serviceBillingCycle =
    textValue(serviceSnapshot?.billingCycle) || invoice.subscription?.billing_cycle || "Not recorded";
  const evidence = paymentEvidence(invoice);

  const document = new PDFKit({
    size: "A4",
    margin: 36,
    info: {
      Title: `Mushak-6.3 Tax Invoice ${invoice.tax_invoice_number}`,
      Author: seller.legalName,
      Subject: `Fiscal year ${invoice.fiscal_year}`,
    },
  });
  const chunks: Buffer[] = [];
  document.on("data", (chunk: Buffer) => chunks.push(chunk));
  const completed = new Promise<Buffer>((resolve, reject) => {
    document.on("end", () => resolve(Buffer.concat(chunks)));
    document.on("error", reject);
  });

  let page = 1;
  document.rect(0, 0, document.page.width, 8).fill("#0EA5E9");
  document.font("Helvetica-Bold", 19).fillColor("#0F172A").text(seller.legalName, 36, 28, {
    width: 350,
  });
  document.font("Helvetica", 8.5).fillColor("#475569").text(seller.address, 36, 55, { width: 350 });
  document.font("Helvetica-Bold", 8).fillColor("#0F172A").text(`BIN / VAT: ${seller.bin}`, 36, 84, {
    width: 350,
  });
  document.font("Helvetica-Bold", 17).fillColor("#0F172A").text("Mushak-6.3 Tax Invoice", 365, 30, {
    width: 194,
    align: "right",
  });
  document.font("Helvetica", 8).fillColor("#475569").text("Bangladesh Telecom Billing", 365, 55, {
    width: 194,
    align: "right",
  });

  document.save();
  document.translate(470, 112);
  document.rotate(-14);
  const stampColor =
    status === "PAID"
      ? "#047857"
      : status === "OVERDUE"
        ? "#BE123C"
        : status === "CREDITED"
          ? "#475569"
          : "#B45309";
  document
    .font("Helvetica-Bold", 17)
    .fillColor(stampColor)
    .text(status, -60, 0, { width: 120, align: "center" });
  document.lineWidth(1.2).strokeColor(stampColor).roundedRect(-66, -7, 132, 29, 4).stroke();
  document.restore();

  let y = 112;
  document.fillColor("#F1F5F9").roundedRect(36, y, 523, 72, 5).fill();
  document.font("Helvetica-Bold", 7).fillColor("#64748B");
  document.text("TAX INVOICE NUMBER", 48, y + 10);
  document.text("FISCAL YEAR", 280, y + 10);
  document.text("ISSUE DATE", 400, y + 10);
  document.text("DUE DATE", 493, y + 10);
  document.font("Helvetica-Bold", 9).fillColor("#0F172A");
  document.text(invoice.tax_invoice_number, 48, y + 24, { width: 220 });
  document.text(invoice.fiscal_year, 280, y + 24);
  document.text(formatDate(invoice.tax_issued_at), 400, y + 24, { width: 88 });
  document.text(formatDate(invoice.due_date), 493, y + 24, { width: 58 });
  document.font("Helvetica", 7.5).fillColor("#475569");
  document.text(
    `Billing cycle: ${textValue(snapshotInvoice?.period) || invoice.period || "Not specified"}`,
    48,
    y + 48,
    { width: 240 },
  );
  document.text(`Pricing: ${invoice.tax_pricing_mode ?? "TAX_EXCLUSIVE"}`, 310, y + 48, {
    width: 237,
  });

  y += 88;
  document.font("Helvetica-Bold", 9).fillColor("#0F172A").text("BILLED TO", 36, y);
  document.font("Helvetica-Bold", 10).text(buyerName, 36, y + 16, { width: 250 });
  document.font("Helvetica", 8).fillColor("#475569");
  document.text(`Subscriber ID: ${buyerBusinessId}`, 36, y + 34, { width: 250 });
  document.text(
    `TIN / BIN: ${buyerTin ?? "Not recorded"} / ${buyerBin ?? "Not recorded"}`,
    36,
    y + 49,
    { width: 250 },
  );
  document.text(buyerAddress, 36, y + 64, { width: 250 });
  document.font("Helvetica-Bold", 9).fillColor("#0F172A").text("SERVICE DETAILS", 310, y);
  document.font("Helvetica", 8).fillColor("#475569");
  document.text(
    `Package: ${servicePackage}`,
    310,
    y + 16,
    { width: 249 },
  );
  document.text(
    `Billing cycle: ${serviceBillingCycle}`,
    310,
    y + 34,
    { width: 249 },
  );
  document.text(`Subscription: ${invoice.subscription_id ?? "Not linked"}`, 310, y + 49, {
    width: 249,
  });
  document.text(`Mobile: ${invoice.customer.mobile ?? "Not recorded"}`, 310, y + 64, {
    width: 249,
  });

  y += 90;
  y = drawTableHeader(document, y);
  for (const item of invoice.items) {
    const description = item.description || "Service billing";
    const descriptionHeight = Math.max(
      20,
      document.font("Helvetica", 7.5).heightOfString(description, { width: 162 }),
    );
    if (y + descriptionHeight > 700) {
      drawFooter(document, page);
      document.addPage();
      page += 1;
      document.rect(0, 0, document.page.width, 8).fill("#0EA5E9");
      document
        .font("Helvetica-Bold", 11)
        .fillColor("#0F172A")
        .text(`Mushak-6.3 Tax Invoice - ${invoice.tax_invoice_number}`, 36, 28);
      y = drawTableHeader(document, 52);
    }
    if (page % 2 === 0) document.rect(36, y, 523, descriptionHeight).fill("#F8FAFC");
    const values = [
      description,
      money(item.amount),
      money(item.sd_amount),
      money(item.taxable_amount),
      money(item.vat_amount),
      money(item.levy_amount),
      money(numberValue(item.taxable_amount) + numberValue(item.tax_amount)),
    ];
    const widths = [170, 58, 48, 65, 55, 50, 77];
    let x = 36;
    document.font("Helvetica", 7.5).fillColor("#0F172A");
    values.forEach((value, index) => {
      document.text(value, x + 4, y + 6, {
        width: widths[index] - 8,
        align: index === 0 ? "left" : "right",
      });
      x += widths[index];
    });
    document
      .lineWidth(0.35)
      .strokeColor("#E2E8F0")
      .moveTo(36, y + descriptionHeight)
      .lineTo(559, y + descriptionHeight)
      .stroke();
    y += descriptionHeight;
  }

  if (y + 150 > 720) {
    drawFooter(document, page);
    document.addPage();
    page += 1;
    document.rect(0, 0, document.page.width, 8).fill("#0EA5E9");
    document
      .font("Helvetica-Bold", 11)
      .fillColor("#0F172A")
      .text(`Mushak-6.3 Tax Invoice - ${invoice.tax_invoice_number}`, 36, 28);
    y = 58;
  }

  let summaryY = y + 12;
  document.font("Helvetica-Bold", 9).fillColor("#0F172A").text("INVOICE SUMMARY", 36, summaryY);
  summaryY += 18;
  summaryY = drawSummaryRow(document, "Base fee", `BDT ${money(invoice.amount)}`, summaryY);
  summaryY = drawSummaryRow(document, "Discount", `- BDT ${money(invoice.discount)}`, summaryY);
  summaryY = drawSummaryRow(
    document,
    "Taxable value",
    `BDT ${money(invoice.taxable_amount)}`,
    summaryY,
  );
  summaryY = drawSummaryRow(
    document,
    "Supplementary duty (SD)",
    `BDT ${money(invoice.sd_amount)}`,
    summaryY,
  );
  summaryY = drawSummaryRow(document, "Telecom VAT", `BDT ${money(invoice.vat_amount)}`, summaryY);
  summaryY = drawSummaryRow(document, "Levy", `BDT ${money(invoice.levy_amount)}`, summaryY);
  summaryY = drawSummaryRow(
    document,
    "Previous dues / adjustments",
    `BDT ${money(invoice.adjustment)}`,
    summaryY,
  );
  summaryY = drawSummaryRow(
    document,
    "Gross invoice total",
    `BDT ${money(invoice.total)}`,
    summaryY,
    true,
  );
  summaryY = drawSummaryRow(
    document,
    "Credit notes applied",
    `- BDT ${money(creditedAmount)}`,
    summaryY,
  );
  summaryY = drawSummaryRow(document, "Payments received", `- BDT ${money(paidAmount)}`, summaryY);
  document
    .fillColor("#E0F2FE")
    .roundedRect(331, summaryY - 2, 228, 25, 4)
    .fill();
  summaryY = drawSummaryRow(
    document,
    "TOTAL PAYABLE",
    `BDT ${money(dueAmount)}`,
    summaryY + 5,
    true,
  );

  document
    .font("Helvetica-Bold", 7.5)
    .fillColor("#64748B")
    .text("AMOUNT IN WORDS", 36, y + 30);
  document
    .font("Helvetica", 8)
    .fillColor("#0F172A")
    .text(amountInWordsBDT(dueAmount), 36, y + 44, {
      width: 275,
    });

  if (invoice.credit_notes.length > 0) {
    y = Math.max(summaryY + 18, y + 82);
    document.font("Helvetica-Bold", 9).fillColor("#0F172A").text("LINKED CREDIT NOTES", 36, y);
    y += 16;
    for (const note of invoice.credit_notes) {
      if (y + 30 > 720) {
        drawFooter(document, page);
        document.addPage();
        page += 1;
        y = 36;
      }
      document
        .font("Helvetica-Bold", 7.5)
        .fillColor("#334155")
        .text(note.credit_note_number, 36, y);
      document.font("Helvetica", 7.5).text(note.reason, 166, y, { width: 280 });
      document.text(`- BDT ${money(note.adjustment_amount)}`, 446, y, {
        width: 113,
        align: "right",
      });
      y += 16;
      document
        .font("Helvetica", 6.5)
        .fillColor("#64748B")
        .text(
          `Issued ${formatDateTime(note.created_at)} against ${note.original_tax_invoice_number}`,
          36,
          y,
        );
      y += 18;
    }
  }

  y = Math.max(summaryY + 18, y + 12);
  if (y + 72 > 720) {
    drawFooter(document, page);
    document.addPage();
    page += 1;
    y = 36;
  }
  document.font("Helvetica-Bold", 9).fillColor("#0F172A").text("PAYMENT EVIDENCE", 36, y);
  y += 16;
  if (evidence.length === 0) {
    document
      .font("Helvetica", 7.5)
      .fillColor("#64748B")
      .text("No allocated payment has been recorded.", 36, y);
  } else {
    for (const entry of evidence) {
      document
        .font("Helvetica-Bold", 7.5)
        .fillColor("#334155")
        .text(`${entry.provider} / ${entry.reference}`, 36, y, { width: 340 });
      document.text(`BDT ${money(entry.amount)}`, 430, y, { width: 129, align: "right" });
      y += 12;
      document
        .font("Helvetica", 6.8)
        .fillColor("#64748B")
        .text(
          `Paid ${formatDateTime(entry.paidAt)} | ${entry.verifiedAt ? `Provider-verified ${formatDateTime(entry.verifiedAt)}` : "Provider verification timestamp not attached"}`,
          36,
          y,
          { width: 523 },
        );
      y += 17;
      if (y + 32 > 720) break;
    }
  }

  if (y + 55 > 720) {
    drawFooter(document, page);
    document.addPage();
    page += 1;
    y = 36;
  }
  document.fillColor("#F8FAFC").roundedRect(36, y, 523, 48, 4).fill();
  document
    .font("Helvetica-Bold", 7.5)
    .fillColor("#334155")
    .text("VERIFICATION NOTICE", 46, y + 9);
  document
    .font("Helvetica", 7)
    .fillColor("#64748B")
    .text(
      evidence.some((entry) => entry.verifiedAt)
        ? "Gateway transaction evidence was server-verified before payment allocation. This tax invoice is not a substitute for the provider payment receipt."
        : "Payment references are recorded by the billing system. No gateway verification timestamp is attached to this invoice.",
      46,
      y + 23,
      { width: 503 },
    );

  drawFooter(document, page);
  document.end();
  const buffer = await completed;
  const filename = `${invoice.tax_invoice_number.replace(/[^A-Za-z0-9._-]/g, "_")}.pdf`;
  return { buffer, filename, invoiceNumber: invoice.tax_invoice_number };
}
