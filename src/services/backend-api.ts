const API_BASE_URL =
  import.meta.env["VITE_API_BASE_URL"] ??
  (import.meta.env.PROD ? "/api/v1" : "http://localhost:4000/api/v1");

function getRequestBaseUrl() {
  if (typeof window === "undefined" && !import.meta.env["VITE_API_BASE_URL"]) {
    const backendApiOrigin =
      typeof process === "undefined" ? undefined : process.env["BACKEND_API_URL"];
    if (backendApiOrigin) return `${backendApiOrigin.replace(/\/$/, "")}/api/v1`;
  }
  return API_BASE_URL;
}

export type BackendEnvelope<T> = {
  data?: T;
  message?: string;
  error?: string;
  issues?: unknown;
  total?: number;
};

export class BackendApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
    readonly issues?: unknown,
  ) {
    super(message);
    this.name = "BackendApiError";
  }
}

export type OpticalSignalStatus =
  "HEALTHY" | "WARNING_HIGH_ATTENUATION" | "CRITICAL_LOS" | "DYING_GASP_POWER_OFF" | "UNREACHABLE";

export type NocOverviewMetrics = {
  activeMasterIncidents: number;
  criticalLosOnus: number;
  highAttenuationWarningOnus: number;
  dyingGaspOnus: number;
  unacknowledgedZabbixAlerts: number;
};

export type NocChildTicket = {
  id: string;
  ticketNumber: string;
  customerName: string;
  serviceId: string | null;
  onuSerial: string | null;
  status: string;
};

export type NocMasterIncident = {
  id: string;
  incidentNumber: string;
  title: string;
  severity: string;
  status: string;
  popId: string | null;
  popName: string | null;
  oltId: string | null;
  oltName: string | null;
  startedAt: string;
  updatedAt: string;
  slaDueAt: string | null;
  slaBreached: boolean;
  primaryTicketId: string | null;
  primaryTicketNumber: string | null;
  childTickets: NocChildTicket[];
};

export type NocIncidentStatus = "OPEN" | "INVESTIGATING" | "IDENTIFIED" | "MITIGATED";

export type NocTicketLinkResult = {
  incidentId: string;
  linkedTicketIds: string[];
  alreadyLinkedTicketIds: string[];
};

export type NocZabbixAlert = {
  id: string;
  eventId: string;
  triggerKey: string;
  triggerName: string;
  hostName: string;
  hostIp: string | null;
  severity: string;
  state: "PROBLEM" | "RESOLVED";
  acknowledged: boolean;
  processedAt: string;
  popId: string | null;
  popName: string | null;
  oltId: string | null;
  oltName: string | null;
  incidentId: string | null;
  incidentNumber: string | null;
  ticketId: string | null;
  ticketNumber: string | null;
};

export type NocZabbixAlertQuery = {
  severity?: "DISASTER" | "HIGH" | "AVERAGE" | "WARNING" | "INFO" | undefined;
  state?: "PROBLEM" | "RESOLVED" | undefined;
  limit?: number | undefined;
};

export type NocOpticalTelemetry = {
  id: string;
  onuBusinessId: string;
  onuSerial: string;
  customerId: string | null;
  customerName: string;
  serviceId: string | null;
  oltId: string | null;
  oltName: string;
  ponPortId: string | null;
  ponPortName: string;
  popId: string | null;
  popName: string | null;
  rxPowerDbm: number | null;
  txPowerDbm: number | null;
  status: OpticalSignalStatus;
  dyingGasp: boolean;
  lastPolledAt: string | null;
  ticketId: string | null;
  ticketNumber: string | null;
};

export type NocOpticalTelemetryQuery = {
  status?: OpticalSignalStatus | undefined;
  oltId?: string | undefined;
  popId?: string | undefined;
  search?: string | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
};

export type NocTicketOption = {
  id: string;
  businessId: string;
  title: string;
  status: string;
  customer: string;
  customerRecord: { id: string; name: string } | null;
  masterTicketId: string | null;
  childTicketIds: string[];
};

export type NocOpticalPollResult = {
  polled: number;
  unreachable: number;
  alertsCreated: number;
  recoveries: number;
};

export type IpamAddressFamily = "IPV4" | "IPV6";

export type IpamPrefixRole =
  | "ROOT_RIR_BLOCK"
  | "POP_AGGREGATE"
  | "DYNAMIC_POOL"
  | "STATIC_SUBSCRIBER"
  | "PD_DELEGATION"
  | "INFRA_LOOPBACK";

export type IpamPrefixStatus = "AVAILABLE" | "ALLOCATED" | "RESERVED" | "QUARANTINED";

export type IpamPrefixRecord = {
  id: string;
  business_id: string;
  parent_prefix_id: string | null;
  pop_id: string | null;
  customer_id: string | null;
  customer_service_id: string | null;
  family: IpamAddressFamily;
  cidr: string;
  prefix_length: number;
  network_start_hex: string;
  network_end_hex: string;
  role: IpamPrefixRole;
  status: IpamPrefixStatus;
  notes: string | null;
  quarantine_until: string | null;
  released_at: string | null;
  createdAt: string;
  updatedAt: string;
};

export type IpamPrefixTreeQuery = {
  family?: IpamAddressFamily | undefined;
  popId?: string | undefined;
  role?: IpamPrefixRole | undefined;
  status?: IpamPrefixStatus | undefined;
  search?: string | undefined;
};

export type IpamPrefixTreeResponse = BackendEnvelope<IpamPrefixRecord[]> & { total: number };

export type IpamPrefixUtilizationSummary = {
  prefixId: string;
  cidr: string;
  family: IpamAddressFamily;
  capacity: string;
  allocatedCapacity: string;
  quarantinedCapacity: string;
  remainingCapacity: string;
  allocationCount: number;
  allocationPercentage: number;
  slotPrefixLength: number;
  totalSlots: string;
  allocatedSlots: string;
  remainingSlots: string;
  isExhausted: boolean;
};

export type IpamPrefixCreatePayload = {
  parentPrefixId?: string | undefined;
  cidr: string;
  family: IpamAddressFamily;
  role: IpamPrefixRole;
  popId?: string | undefined;
  notes?: string | undefined;
};

export type IpamPrefixDelegationPayload = {
  parentPrefixId: string;
  targetPrefixLength: number;
  customerId: string;
  customerServiceId: string;
  role: "STATIC_SUBSCRIBER" | "PD_DELEGATION";
  notes?: string | undefined;
};

export type InvoiceItemView = {
  id: string;
  description: string;
  amount: number;
  taxableAmount: string;
  sdAmount: string;
  vatAmount: string;
  levyAmount: string;
  taxAmount: string;
  taxPricingMode: TaxPricingMode | null;
  taxSnapshot: Record<string, unknown> | null;
};

export type TaxPricingMode = "TAX_EXCLUSIVE" | "TAX_INCLUSIVE";

export type InvoiceCreditNoteView = {
  id: string;
  creditNoteNumber: string;
  fiscalYear: string;
  reason: string;
  adjustmentAmount: number;
  originalTaxInvoiceNumber: string;
  taxSnapshot: Record<string, unknown> | null;
  createdAt: string;
};

export type InvoicePaymentAllocationView = {
  id: string;
  paymentId: string;
  paymentBusinessId: string;
  amount: number;
  method: string | null;
  reference: string | null;
  gatewayProvider: string | null;
  gatewayTransactionId: string | null;
  gatewayVerifiedAt: string | null;
  paidAt: string | null;
};

export type InvoiceLifecycleEventView = {
  id: string;
  type: "STATUS" | "SUSPENSION" | "RECONNECTION";
  status: string | null;
  reason: string | null;
  createdAt: string;
};

export type TaxInvoice = {
  id: string;
  businessId: string;
  customerId: string;
  customerBusinessId: string | null;
  customerName: string | null;
  pppoeUsername: string | null;
  subscriptionId: string | null;
  packageName: string | null;
  period: string | null;
  amount: number;
  discount: number;
  tax: number;
  adjustment: number;
  taxableAmount: string;
  sdAmount: string;
  vatAmount: string;
  levyAmount: string;
  taxAmount: string;
  total: number;
  paidAmount: number;
  creditedAmount: number;
  netPayable: number;
  dueAmount: number;
  dueDate: string | null;
  status: string;
  effectiveStatus: string;
  gatewayTransactionId: string | null;
  taxProfileId: string | null;
  taxPricingMode: TaxPricingMode | null;
  fiscalYear: string | null;
  taxInvoiceNumber: string | null;
  taxIssuedAt: string | null;
  taxSnapshot: Record<string, unknown> | null;
  creditNotes: InvoiceCreditNoteView[];
  allocations: InvoicePaymentAllocationView[];
  lifecycleHistory: InvoiceLifecycleEventView[];
  createdAt: string;
  updatedAt: string;
  items: InvoiceItemView[];
};

export type TaxInvoiceListQuery = {
  status?: string | undefined;
  fiscalYear?: string | undefined;
  search?: string | undefined;
  page?: number | undefined;
  limit?: number | undefined;
};

export type ManualTaxInvoicePayload = {
  customerId?: string | undefined;
  customerBusinessId?: string | undefined;
  subscriptionId?: string | undefined;
  taxProfileId: string;
  taxPricingMode?: TaxPricingMode | undefined;
  period?: string | undefined;
  amount: number;
  discount?: number | undefined;
  adjustment?: number | undefined;
  dueDate?: string | undefined;
  description?: string | undefined;
};

export type InvoiceCreditNotePayload = {
  reason: string;
  adjustmentAmount: number;
};

export type TaxProfile = {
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

export type TaxProfilePayload = {
  businessId: string;
  name: string;
  legalName: string;
  registeredAddress: string;
  binNumber: string;
  vatRate: number;
  sdRate: number;
  levyRate: number;
  vatOnSd: boolean;
  invoicePrefix: string;
  active: boolean;
};

export type FiscalSequence = {
  id: string;
  taxProfileId: string;
  taxProfileName: string;
  fiscalYear: string;
  prefix: string;
  nextNumber: string;
  creditNoteNextNumber: string;
  updatedAt: string;
};

export type CustomerPortalService = {
  id: string;
  type: string;
  packageName: string | null;
  speed: string | null;
  billingCycle: string | null;
  status: string;
  startDate: string | null;
  endDate: string | null;
  expiresAt: string | null;
  originalExpiryAt: string | null;
  graceEndsAt: string | null;
  graceGrantedAt: string | null;
  suspendedAt: string | null;
  pppoeUsername: string | null;
  radiusUserStatus: string | null;
  lastAuthenticatedAt: string | null;
  ipv4Addresses: string[];
  ipv4Prefixes: string[];
  ipv6Prefixes: string[];
  radiusPoolName: string | null;
  entitlement: {
    state: string;
    effectiveFrom: string | null;
    effectiveUntil: string | null;
    framedIpAddress: string | null;
    framedIpv6Prefix: string | null;
    delegatedIpv6Prefix: string | null;
  } | null;
  connection: {
    status: "ONLINE" | "OFFLINE" | "UNKNOWN";
    sessionState: string | null;
    framedIp: string | null;
    startedAt: string | null;
    nasName: string | null;
    nasIdentifier: string | null;
  };
  onu: {
    serialNumber: string;
    status: string;
    provisioningState: string;
    opticalStatus: OpticalSignalStatus;
    lastRxDbm: number | null;
    lastTxDbm: number | null;
    lastPolledAt: string | null;
  } | null;
};

export type CustomerInvoice = {
  id: string;
  number: string;
  taxInvoiceNumber: string | null;
  period: string | null;
  packageName: string | null;
  pppoeUsername: string | null;
  amount: number;
  discount: number;
  adjustment: number;
  taxableAmount: string;
  sdAmount: string;
  vatAmount: string;
  levyAmount: string;
  taxAmount: string;
  total: number;
  paidAmount: number;
  creditedAmount: number;
  netPayable: number;
  dueAmount: number;
  dueDate: string | null;
  status: string;
  effectiveStatus: string;
  gatewayTransactionId: string | null;
  createdAt: string;
  items: InvoiceItemView[];
  allocations: Array<{
    id: string;
    paymentBusinessId: string;
    amount: number;
    method: string | null;
    gatewayProvider: string | null;
    gatewayTransactionId: string | null;
    gatewayVerifiedAt: string | null;
    paidAt: string | null;
  }>;
};

export type CustomerInvoiceStatusFilter =
  | "DUE"
  | "REMINDER"
  | "GRACE_PERIOD"
  | "SUSPENDED"
  | "PAID"
  | "FAILED"
  | "UNPAID"
  | "OVERDUE"
  | "CREDITED";

export type CustomerInvoiceListQuery = {
  status?: CustomerInvoiceStatusFilter | undefined;
  page?: number | undefined;
  limit?: number | undefined;
};

export type CustomerGatewayProvider = "BKASH" | "NAGAD" | "SSLCOMMERZ";

export type CustomerGatewayCheckout = {
  id: string;
  businessId: string;
  provider: CustomerGatewayProvider;
  status: "INITIATED" | "PENDING_GATEWAY" | "VERIFIED" | "FAILED" | "EXPIRED" | "REFUNDED";
  amount: string;
  currency: string;
  gatewayPaymentId: string | null;
  redirectUrl: string | null;
  duplicate: boolean;
};

export type CustomerPaymentIntent = {
  id: string;
  businessId: string;
  invoiceId: string | null;
  customerServiceId: string;
  provider: CustomerGatewayProvider;
  status: CustomerGatewayCheckout["status"];
  amount: number;
  currency: string;
  gatewayTransactionId: string | null;
  verifiedAt: string | null;
  createdAt: string;
  updatedAt: string;
  invoice: CustomerInvoice | null;
  service: CustomerPortalService;
  steps: {
    gatewayVerified: boolean;
    invoicePaid: boolean;
    pppoEReactivated: boolean;
  };
};

export type CustomerPortalUsage = {
  from: string;
  to: string;
  source: "radius_accounting";
  recordCount: number;
  sourceRecordCount: number;
  dailyTruncated: boolean;
  bytesIn: string;
  bytesOut: string;
  totalBytes: string;
  daily: Array<{ date: string; bytesIn: string; bytesOut: string; totalBytes: string }>;
};

export type CustomerPortalOutage = {
  id: string;
  number: string;
  title: string;
  severity: string;
  status: string;
  startedAt: string;
  restoredAt: string | null;
  pop: string | null;
  area: string | null;
};

export type CustomerPortalSnapshot = {
  customer: {
    id: string;
    name: string;
    type: string;
    email: string | null;
    mobile: string | null;
    status: string;
    address: {
      address_line_1: string;
      address_line_2: string | null;
      city: string | null;
      area: string | null;
      district: string | null;
      division: string | null;
      postal_code: string | null;
    } | null;
  };
  primaryServiceId: string | null;
  services: CustomerPortalService[];
  pendingPaymentIntent: {
    id: string;
    businessId: string;
    invoiceId: string | null;
    customerServiceId: string;
    provider: CustomerGatewayProvider;
    status: CustomerGatewayCheckout["status"];
    amount: number;
    currency: string;
    createdAt: string;
    updatedAt: string;
  } | null;
  subscriptions: Array<{
    id: string;
    packageName: string;
    billingCycle: string | null;
    status: string | null;
    startDate: string | null;
    createdAt: string;
  }>;
  billing: { totalOutstanding: number; overdueAmount: number; status: string };
  invoices: Array<{
    id: string;
    number: string;
    period: string | null;
    packageName: string | null;
    amount: number;
    discount: number;
    total: number;
    paidAmount: number;
    dueAmount: number;
    dueDate: string | null;
    status: string;
    creditedAmount: number;
    effectiveStatus: string;
    taxInvoiceNumber: string | null;
    createdAt: string;
    items: Array<{ id: string; description: string; amount: number }>;
  }>;
  payments: Array<{
    id: string;
    number: string;
    invoiceNumber: string | null;
    amount: number;
    method: string | null;
    status: string;
    paidAt: string | null;
    createdAt: string;
    allocations: Array<{ invoice: string; amount: number }>;
  }>;
  tickets: Array<{
    id: string;
    number: string;
    subject: string;
    category: string | null;
    issueType: string | null;
    priority: string | null;
    status: string;
    createdAt: string;
    updatedAt: string;
    messages: Array<{
      id: string;
      body: string;
      createdAt: string;
      sender: string;
    }>;
    latestConfirmation: {
      outcome: string | null;
      note: string | null;
      confirmedAt: string | null;
    } | null;
  }>;
  connectionMonitoring: { status: string; message: string };
};

export type ResellerTier = "MASTER_DISTRIBUTOR" | "ZONAL_RESELLER" | "SUB_RESELLER";
export type ResellerStatus = "ACTIVE" | "SUSPENDED" | "INACTIVE";
export type ResellerWalletEntryType =
  | "TOPUP_CREDIT"
  | "SUBCLIENT_ACTIVATION_DEBIT"
  | "SUBCLIENT_RENEWAL_DEBIT"
  | "COMMISSION_CREDIT"
  | "REFUND_CREDIT"
  | "MANUAL_ADJUSTMENT";
export type ResellerWalletReferenceType =
  "PAYMENT" | "CUSTOMER_SERVICE" | "SUB_RESELLER_TRANSFER" | "ADMIN_ADJUSTMENT";
export type ResellerLedgerFilter = "ALL" | "CREDIT" | "DEBIT" | "HOLD";

export type ResellerWalletSummary = {
  currency: string;
  available_balance: string;
  locked_balance: string;
  version: number;
};

export type ResellerRecord = {
  id: string;
  business_id: string;
  name: string;
  code: string;
  tier: ResellerTier;
  parent_reseller_id: string | null;
  parent_reseller: { id: string; name: string; code: string } | null;
  assigned_pop_id: string | null;
  assigned_pop: { id: string; name: string } | null;
  customer_id: string | null;
  customer: { id: string; business_id: string; name: string } | null;
  contact_phone: string | null;
  email: string | null;
  commission_rate: string;
  credit_limit: string;
  status: ResellerStatus;
  wallet: ResellerWalletSummary | null;
  created_at: string;
  updated_at: string;
};

export type ResellerWallet = {
  id: string;
  reseller_id: string;
  currency: string;
  available_balance: string;
  locked_balance: string;
  version: number;
  updated_at: string;
};

export type ResellerWalletTransaction = {
  id: string;
  wallet_id: string;
  reseller_id: string;
  idempotency_key: string;
  transaction_type: ResellerWalletEntryType;
  amount: string;
  balance_before: string;
  balance_after: string;
  reference_type: ResellerWalletReferenceType;
  reference_id: string | null;
  notes: string | null;
  created_by_id: string | null;
  created_at: string;
};

export type ResellerSubClientService = {
  id: string;
  customer_id: string;
  reseller_id: string | null;
  subscription_id: string | null;
  billing_policy_id: string | null;
  service_type: string;
  package_name: string | null;
  status: "PENDING_ACTIVATION" | "ACTIVE" | "GRACE_PERIOD" | "SUSPENDED" | "TERMINATED";
  start_date: string | null;
  end_date: string | null;
  original_expiry_at: string | null;
  effective_cutoff_at: string | null;
  grace_granted_at: string | null;
  suspended_at: string | null;
  last_billed_cycle_key: string | null;
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
  radius_entitlements: Array<{
    radius_user: { username: string } | null;
  }>;
};

export type ResellerSubClient = {
  id: string;
  business_id: string;
  type: "HOME" | "SME" | "CORPORATE" | "RESELLER";
  name: string;
  company_name: string | null;
  mobile: string | null;
  email: string | null;
  status: "ACTIVE" | "PENDING" | "SUSPENDED" | "DISCONNECTED" | "INACTIVE";
  parent_client_id: string | null;
  package_name: string | null;
  billing_status: string | null;
  reseller_id: string | null;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  services: ResellerSubClientService[];
};

export type ResellerPackageRate = {
  id: string;
  reseller_id: string;
  package_id: string;
  wholesale_price: string;
  retail_price: string;
  created_at: string;
  updated_at: string;
  package: {
    id: string;
    name: string;
    price: string | null;
    active: boolean;
  };
};

export type ResellerHierarchyQuery = {
  search?: string | undefined;
  tier?: ResellerTier | undefined;
  status?: ResellerStatus | undefined;
};

export type ResellerWalletLedgerQuery = {
  type?: ResellerLedgerFilter | undefined;
  startDate?: string | undefined;
  endDate?: string | undefined;
  page?: number | undefined;
  limit?: number | undefined;
};

export type ResellerSubClientQuery = {
  status?: string | undefined;
  search?: string | undefined;
  page?: number | undefined;
  limit?: number | undefined;
};

export type ResellerWalletTransferPayload = {
  fromResellerId?: string | undefined;
  toResellerId: string;
  amount: string;
  notes?: string | undefined;
  idempotencyKey: string;
};

export type ResellerWalletTopupResult = {
  transaction: ResellerWalletTransaction;
  alreadyProcessed: boolean;
};

export type ResellerWalletTransferResult = {
  debit: ResellerWalletTransaction;
  credit: ResellerWalletTransaction;
  alreadyProcessed: boolean;
};

export type ResellerSubClientActivationPayload = {
  resellerId: string;
  customerServiceId: string;
  packageId: string;
  billingMonths: number;
  idempotencyKey: string;
};

export type ResellerSubClientActivationResult = {
  service: {
    id: string;
    status: ResellerSubClientService["status"];
    original_expiry_at: string | null;
    effective_cutoff_at: string | null;
  };
  walletTransaction: ResellerWalletTransaction;
  provisioningTaskId: string | null;
  alreadyProcessed: boolean;
};

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${getRequestBaseUrl()}${path}`, {
    ...init,
    credentials: "include",
    headers: {
      Accept: "application/json",
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...init?.headers,
    },
  });

  if (
    response.status === 401 &&
    typeof window !== "undefined" &&
    window.location.pathname.startsWith("/admin")
  ) {
    const returnTo = `${window.location.pathname}${window.location.search}`;
    window.location.replace(`/employee-login?returnTo=${encodeURIComponent(returnTo)}`);
  }

  if (response.status === 204) {
    return null as T;
  }
  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch {
    throw new BackendApiError(
      response.ok
        ? "The backend returned an invalid JSON response."
        : "The backend request failed.",
      response.status,
    );
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new BackendApiError("The backend returned an invalid JSON response.", response.status);
  }
  const payload = parsed as BackendEnvelope<T>;

  if (!response.ok) {
    const issueMessage = Array.isArray(payload.issues)
      ? payload.issues
          .map((issue: unknown) => {
            if (!issue || typeof issue !== "object" || !("message" in issue)) return "";
            return typeof issue.message === "string" ? issue.message : "";
          })
          .filter(Boolean)
          .join("; ")
      : "";
    throw new BackendApiError(
      payload.message || issueMessage || payload.error || "The backend request failed.",
      response.status,
      payload.error,
      payload.issues,
    );
  }

  return payload as T;
}

async function downloadPdf(path: string, fallbackFilename: string): Promise<string> {
  const response = await fetch(`${getRequestBaseUrl()}${path}`, {
    credentials: "include",
    headers: { Accept: "application/pdf" },
  });

  if (
    response.status === 401 &&
    typeof window !== "undefined" &&
    window.location.pathname.startsWith("/admin")
  ) {
    const returnTo = `${window.location.pathname}${window.location.search}`;
    window.location.replace(`/employee-login?returnTo=${encodeURIComponent(returnTo)}`);
  }

  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as BackendEnvelope<unknown> | null;
    const issueMessage = Array.isArray(payload?.issues)
      ? payload.issues
          .map((issue: unknown) => {
            if (!issue || typeof issue !== "object" || !("message" in issue)) return "";
            return typeof issue.message === "string" ? issue.message : "";
          })
          .filter(Boolean)
          .join("; ")
      : "";
    throw new BackendApiError(
      payload?.message || issueMessage || payload?.error || "The PDF download failed.",
      response.status,
      payload?.error,
      payload?.issues,
    );
  }

  const blob = await response.blob();
  if (blob.size === 0) {
    throw new BackendApiError("The invoice PDF was empty.", response.status);
  }

  const disposition = response.headers.get("Content-Disposition") ?? "";
  const encodedMatch = disposition.match(/filename\*=UTF-8''([^;]+)/i);
  const plainMatch =
    disposition.match(/filename="([^"]+)"/i) ?? disposition.match(/filename=([^;]+)/i);
  let filename = fallbackFilename;
  if (encodedMatch?.[1] || plainMatch?.[1]) {
    try {
      filename = decodeURIComponent((encodedMatch?.[1] ?? plainMatch?.[1] ?? "").trim());
    } catch {
      filename = (encodedMatch?.[1] ?? plainMatch?.[1] ?? fallbackFilename).trim();
    }
  }
  filename =
    filename
      .split(/[\\/]/)
      .pop()
      ?.replace(/[\\/:*?"<>|]/g, "_") || fallbackFilename;
  if (!filename.toLowerCase().endsWith(".pdf")) filename += ".pdf";

  if (typeof document === "undefined") return filename;
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = "none";
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
  return filename;
}

function buildQueryString(
  params: Record<string, string | number | boolean | undefined | null>,
): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue;
    search.set(key, String(value));
  }
  const query = search.toString();
  return query ? `?${query}` : "";
}

export const backendApi = {
  // Canonical reseller endpoints return bounded snapshots; the workspace applies filters locally.
  fetchResellerHierarchy: (_query: ResellerHierarchyQuery = {}) =>
    request<BackendEnvelope<ResellerRecord[]>>("/resellers"),
  fetchResellerWalletLedger: (resellerId: string, _query: ResellerWalletLedgerQuery = {}) =>
    request<BackendEnvelope<ResellerWalletTransaction[]>>(
      `/resellers/${encodeURIComponent(resellerId)}/wallet/transactions`,
    ),
  transferResellerWalletFunds: (payload: ResellerWalletTransferPayload) => {
    if (payload.fromResellerId) {
      return request<BackendEnvelope<ResellerWalletTransferResult>>(
        `/resellers/${encodeURIComponent(payload.fromResellerId)}/transfers`,
        {
          method: "POST",
          body: JSON.stringify({
            toResellerId: payload.toResellerId,
            amount: payload.amount,
            idempotencyKey: payload.idempotencyKey,
          }),
        },
      );
    }
    return request<BackendEnvelope<ResellerWalletTopupResult>>(
      `/resellers/${encodeURIComponent(payload.toResellerId)}/wallet/topups`,
      {
        method: "POST",
        body: JSON.stringify({
          amount: payload.amount,
          idempotencyKey: payload.idempotencyKey,
          referenceType: "ADMIN_ADJUSTMENT",
          referenceId: payload.idempotencyKey,
          ...(payload.notes ? { notes: payload.notes } : {}),
        }),
      },
    );
  },
  fetchResellerSubClients: (resellerId: string, _query: ResellerSubClientQuery = {}) =>
    request<BackendEnvelope<ResellerSubClient[]>>(
      `/resellers/${encodeURIComponent(resellerId)}/sub-clients`,
    ),
  fetchResellerPackageRates: (resellerId: string) =>
    request<BackendEnvelope<ResellerPackageRate[]>>(
      `/resellers/${encodeURIComponent(resellerId)}/rates`,
    ),
  activateOrRenewSubClientPackage: async (payload: ResellerSubClientActivationPayload) => {
    const portfolio = await request<BackendEnvelope<ResellerSubClient[]>>(
      `/resellers/${encodeURIComponent(payload.resellerId)}/sub-clients`,
    );
    const customer = portfolio.data?.find((client) =>
      client.services.some((service) => service.id === payload.customerServiceId),
    );
    if (!customer) {
      throw new BackendApiError(
        "The customer service is outside this reseller's scope.",
        404,
        "sub_client_service_not_found",
      );
    }
    return request<BackendEnvelope<ResellerSubClientActivationResult>>(
      `/resellers/${encodeURIComponent(payload.resellerId)}/sub-clients/${encodeURIComponent(customer.id)}/services/${encodeURIComponent(payload.customerServiceId)}/renew`,
      {
        method: "POST",
        body: JSON.stringify({
          packageId: payload.packageId,
          durationDays: payload.billingMonths * 30,
          idempotencyKey: payload.idempotencyKey,
        }),
      },
    );
  },
  customerAuth: {
    login: (email: string, password: string) =>
      request<{
        data: { customer: { id: string; name: string; email: string }; expiresAt: string };
      }>("/customer-auth/login", { method: "POST", body: JSON.stringify({ email, password }) }),
    acceptInvitation: (token: string, password: string) =>
      request<{ data: { customer: { id: string; name: string; email: string } }; message: string }>(
        "/customer-auth/accept-invitation",
        { method: "POST", body: JSON.stringify({ token, password }) },
      ),
    me: () =>
      request<{
        data: {
          customer: { id: string; name: string; email: string };
          expiresAt: string;
        };
      }>("/customer-auth/me"),
    logout: () => request<void>("/customer-auth/logout", { method: "POST" }),
  },
  customerPortal: {
    dashboard: () => request<{ data: CustomerPortalSnapshot }>("/customer-portal"),
    usage: (query: { from?: string; to?: string } = {}) =>
      request<{ data: CustomerPortalUsage }>(`/customer-portal/usage${buildQueryString(query)}`),
    outages: () => request<BackendEnvelope<CustomerPortalOutage[]>>(`/customer-portal/outages`),
    requestServiceChange: (serviceId: string, payload: { packageId: string; note?: string }) =>
      request<{ data: { id: string; businessId: string; status: string } }>(
        `/customer-portal/services/${encodeURIComponent(serviceId)}/change-requests`,
        { method: "POST", body: JSON.stringify(payload) },
      ),
    service: (id: string) =>
      request<{ data: CustomerPortalSnapshot["services"][number] }>(
        `/customer-portal/services/${encodeURIComponent(id)}`,
      ),
    invoice: (id: string) =>
      request<{ data: CustomerPortalSnapshot["invoices"][number] }>(
        `/customer-portal/invoices/${encodeURIComponent(id)}`,
      ),
    payment: (id: string) =>
      request<{ data: CustomerPortalSnapshot["payments"][number] }>(
        `/customer-portal/payments/${encodeURIComponent(id)}`,
      ),
    ticket: (id: string) =>
      request<{ data: CustomerPortalSnapshot["tickets"][number] }>(
        `/customer-portal/tickets/${encodeURIComponent(id)}`,
      ),
    createTicket: (payload: { subject: string; message: string }) =>
      request<{ data: { id: string; business_id: string } }>("/customer-portal/tickets", {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    addTicketMessage: (id: string, message: string) =>
      request<{ data: { id: string; body: string; createdAt: string } }>(
        `/customer-portal/tickets/${encodeURIComponent(id)}/messages`,
        { method: "POST", body: JSON.stringify({ message }) },
      ),
    confirmTicket: (id: string, outcome: "CONFIRMED" | "NOT_CONFIRMED") =>
      request<{
        data: { ticketId: string; status: string; outcome: "CONFIRMED" | "NOT_CONFIRMED" };
      }>(`/customer-portal/tickets/${encodeURIComponent(id)}/confirmations`, {
        method: "POST",
        body: JSON.stringify({ outcome }),
      }),
  },
  subscriberSelfCare: {
    fetchMySubscriberProfileAndService: () =>
      request<{ data: CustomerPortalSnapshot }>("/customer-portal"),
    fetchMyInvoices: (query: CustomerInvoiceListQuery = {}) =>
      request<BackendEnvelope<CustomerInvoice[]> & { total?: number }>(
        `/customer-portal/invoices${buildQueryString(query)}`,
      ),
    initiateCustomerGatewayCheckout: (
      payload: { invoiceId: string; customerServiceId: string; provider: CustomerGatewayProvider },
      idempotencyKey: string,
    ) =>
      request<{ data: CustomerGatewayCheckout }>("/payments/checkout/initiate", {
        method: "POST",
        headers: { "Idempotency-Key": idempotencyKey },
        body: JSON.stringify(payload),
      }),
    fetchPaymentIntentStatus: (paymentIntentId: string) =>
      request<{ data: CustomerPaymentIntent }>(
        `/customer-portal/payment-intents/${encodeURIComponent(paymentIntentId)}`,
      ),
    downloadTaxInvoicePdf: (invoiceId: string) =>
      backendApi.billing.downloadTaxInvoicePdf(invoiceId),
  },
  websitePublic: {
    packages: () => request<BackendEnvelope<Array<{ id: string; name: string; speed: string | null; price: number | string | null }>>>("/website/public/packages"),
  },
  customers: {
    list: <T = unknown>(
      params: Record<string, string | number | boolean | undefined | null> = {},
    ) => request<T>(`/customers${buildQueryString(params)}`),
    get: <T = unknown>(id: string) => request<T>(`/customers/${encodeURIComponent(id)}`),
    create: (payload: Record<string, unknown>) =>
      request(`/customers`, { method: "POST", body: JSON.stringify(payload) }),
    update: (id: string, payload: Record<string, unknown>) =>
      request(`/customers/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: JSON.stringify(payload),
      }),
    deactivate: (id: string) =>
      request(`/customers/${encodeURIComponent(id)}`, { method: "DELETE" }),
  },
  leads: {
    list: (params: Record<string, string | number | boolean | undefined | null> = {}) =>
      request(`/leads${buildQueryString(params)}`),
    get: (id: string) => request(`/leads/${encodeURIComponent(id)}`),
    create: <T = unknown>(payload: Record<string, unknown>) =>
      request<T>(`/leads`, { method: "POST", body: JSON.stringify(payload) }),
    update: (id: string, payload: Record<string, unknown>) =>
      request(`/leads/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: JSON.stringify(payload),
      }),
    assign: (id: string, payload: Record<string, unknown>) =>
      request(`/leads/${encodeURIComponent(id)}/assign`, {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    updateStatus: (id: string, payload: Record<string, unknown>) =>
      request(`/leads/${encodeURIComponent(id)}/status`, {
        method: "PATCH",
        body: JSON.stringify(payload),
      }),
    convert: (id: string) =>
      request(`/leads/${encodeURIComponent(id)}/convert`, { method: "POST" }),
  },
  connectionRequests: {
    submit: <T = unknown>(payload: Record<string, unknown>) =>
      request<T>("/connection-requests", {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    list: <T = unknown>() => request<T>("/connection-requests"),
    update: <T = unknown>(id: string, payload: Record<string, unknown>) =>
      request<T>(`/connection-requests/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: JSON.stringify(payload),
      }),
  },
  tickets: {
    list: <T = unknown>(
      params: Record<string, string | number | boolean | undefined | null> = {},
    ) => request<T>(`/tickets${buildQueryString(params)}`),
    slaPolicies: () => request("/tickets/sla-policies"),
    slaTeams: () => request("/tickets/sla-policies/teams"),
    createSlaPolicy: (payload: Record<string, unknown>) =>
      request("/tickets/sla-policies", { method: "POST", body: JSON.stringify(payload) }),
    updateSlaPolicy: (id: string, payload: Record<string, unknown>) =>
      request(`/tickets/sla-policies/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: JSON.stringify(payload),
      }),
    get: (id: string) => request(`/tickets/${encodeURIComponent(id)}`),
    create: (payload: Record<string, unknown>) =>
      request(`/tickets`, { method: "POST", body: JSON.stringify(payload) }),
    update: (id: string, payload: Record<string, unknown>) =>
      request(`/tickets/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: JSON.stringify(payload),
      }),
    assign: (id: string, payload: Record<string, unknown>) =>
      request(`/tickets/${encodeURIComponent(id)}/assignments`, {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    updateStatus: (id: string, payload: Record<string, unknown>) =>
      request(`/tickets/${encodeURIComponent(id)}/status`, {
        method: "PATCH",
        body: JSON.stringify(payload),
      }),
    escalate: (id: string, payload: Record<string, unknown>) =>
      request(`/tickets/${encodeURIComponent(id)}/escalations`, {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    addRemark: (id: string, payload: Record<string, unknown>) =>
      request(`/tickets/${encodeURIComponent(id)}/remarks`, {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    addMessage: (id: string, payload: { body: string; customerVisible?: boolean }) =>
      request(`/tickets/${encodeURIComponent(id)}/messages`, {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    createFieldJob: (id: string, payload: Record<string, unknown>) =>
      request(`/tickets/${encodeURIComponent(id)}/field-jobs`, {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    createMaterialRequest: (id: string, payload: Record<string, unknown>) =>
      request(`/tickets/${encodeURIComponent(id)}/material-requests`, {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    confirm: (id: string, payload: Record<string, unknown>) =>
      request(`/tickets/${encodeURIComponent(id)}/confirmations`, {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    linkChild: (id: string, childTicketId: string) =>
      request(`/tickets/${encodeURIComponent(id)}/children`, {
        method: "POST",
        body: JSON.stringify({ childTicketId }),
      }),
    unlinkChild: (id: string, childTicketId: string) =>
      request(`/tickets/${encodeURIComponent(id)}/children/${encodeURIComponent(childTicketId)}`, {
        method: "DELETE",
      }),
  },
  fieldJobs: {
    list: <T = unknown>(
      params: Record<string, string | number | boolean | undefined | null> = {},
    ) => request<T>(`/field-jobs${buildQueryString(params)}`),
    options: <T = unknown>() => request<T>("/field-jobs/options"),
    get: <T = unknown>(id: string) => request<T>(`/field-jobs/${encodeURIComponent(id)}`),
    action: <T = unknown>(id: string, payload: Record<string, unknown>) =>
      request<T>(`/field-jobs/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: JSON.stringify(payload),
      }),
  },
  communicationLogs: {
    list: (params: Record<string, string | number | boolean | undefined | null> = {}) =>
      request(`/communication-logs${buildQueryString(params)}`),
    get: (id: string) => request(`/communication-logs/${encodeURIComponent(id)}`),
    create: <T = unknown>(payload: Record<string, unknown>) =>
      request<T>(`/communication-logs`, { method: "POST", body: JSON.stringify(payload) }),
  },
  inventory: {
    summary: <T = unknown>() => request<T>(`/inventory/summary`),
    lowStock: <T = unknown>(
      params: Record<string, string | number | boolean | undefined | null> = {},
    ) => request<T>(`/inventory/low-stock${buildQueryString(params)}`),
    listMaterials: <T = unknown>(
      params: Record<string, string | number | boolean | undefined | null> = {},
    ) => request<T>(`/inventory/materials${buildQueryString(params)}`),
    getMaterial: <T = unknown>(id: string) =>
      request<T>(`/inventory/materials/${encodeURIComponent(id)}`),
    createMaterial: <T = unknown>(payload: Record<string, unknown>) =>
      request<T>(`/inventory/materials`, { method: "POST", body: JSON.stringify(payload) }),
    updateMaterial: <T = unknown>(id: string, payload: Record<string, unknown>) =>
      request<T>(`/inventory/materials/${encodeURIComponent(id)}`, {
        method: "PUT",
        body: JSON.stringify(payload),
      }),
    listCategories: <T = unknown>() => request<T>(`/inventory/categories`),
    listLocations: <T = unknown>() => request<T>(`/inventory/locations`),
    createLocation: <T = unknown>(payload: Record<string, unknown>) =>
      request<T>(`/inventory/locations`, { method: "POST", body: JSON.stringify(payload) }),
    listStock: <T = unknown>(
      params: Record<string, string | number | boolean | undefined | null> = {},
    ) => request<T>(`/inventory/stock${buildQueryString(params)}`),
    listMovements: <T = unknown>(
      params: Record<string, string | number | boolean | undefined | null> = {},
    ) => request<T>(`/inventory/movements${buildQueryString(params)}`),
    listTransfers: <T = unknown>(
      params: Record<string, string | number | boolean | undefined | null> = {},
    ) => request<T>(`/inventory/transfers${buildQueryString(params)}`),
    receiveStock: <T = unknown>(payload: Record<string, unknown>) =>
      request<T>(`/inventory/stock/receive`, { method: "POST", body: JSON.stringify(payload) }),
    adjustStock: <T = unknown>(payload: Record<string, unknown>) =>
      request<T>(`/inventory/stock/adjust`, { method: "POST", body: JSON.stringify(payload) }),
    transferStock: <T = unknown>(payload: Record<string, unknown>) =>
      request<T>(`/inventory/stock/transfer`, { method: "POST", body: JSON.stringify(payload) }),
    listRequests: <T = unknown>(
      params: Record<string, string | number | boolean | undefined | null> = {},
    ) => request<T>(`/inventory/requests${buildQueryString(params)}`),
    getRequest: <T = unknown>(id: string) =>
      request<T>(`/inventory/requests/${encodeURIComponent(id)}`),
    createRequest: <T = unknown>(payload: Record<string, unknown>) =>
      request<T>(`/inventory/requests`, { method: "POST", body: JSON.stringify(payload) }),
    approveRequest: <T = unknown>(id: string) =>
      request<T>(`/inventory/requests/${encodeURIComponent(id)}/approve`, { method: "POST" }),
    rejectRequest: <T = unknown>(id: string, payload: Record<string, unknown> = {}) =>
      request<T>(`/inventory/requests/${encodeURIComponent(id)}/reject`, {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    cancelRequest: <T = unknown>(id: string, payload: Record<string, unknown> = {}) =>
      request<T>(`/inventory/requests/${encodeURIComponent(id)}/cancel`, {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    reserveRequest: <T = unknown>(id: string) =>
      request<T>(`/inventory/requests/${encodeURIComponent(id)}/reserve`, { method: "POST" }),
    issueRequest: <T = unknown>(id: string, payload: Record<string, unknown> = {}) =>
      request<T>(`/inventory/requests/${encodeURIComponent(id)}/issue`, {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    consumeRequest: <T = unknown>(id: string) =>
      request<T>(`/inventory/requests/${encodeURIComponent(id)}/consume`, { method: "POST" }),
    returnRequest: <T = unknown>(id: string, payload: Record<string, unknown> = {}) =>
      request<T>(`/inventory/requests/${encodeURIComponent(id)}/return`, {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    releaseReservation: <T = unknown>(id: string) =>
      request<T>(`/inventory/reservations/${encodeURIComponent(id)}/release`, { method: "POST" }),
  },
  procurement: {
    suppliers: <T = unknown>() => request<T>("/inventory/procurement/suppliers"),
    createSupplier: <T = unknown>(payload: Record<string, unknown>) =>
      request<T>("/inventory/procurement/suppliers", { method: "POST", body: JSON.stringify(payload) }),
    purchaseOrders: <T = unknown>() => request<T>("/inventory/procurement/purchase-orders"),
    createPurchaseOrder: <T = unknown>(payload: Record<string, unknown>) =>
      request<T>("/inventory/procurement/purchase-orders", { method: "POST", body: JSON.stringify(payload) }),
    submitPurchaseOrder: <T = unknown>(id: string) =>
      request<T>(`/inventory/procurement/purchase-orders/${encodeURIComponent(id)}/submit`, { method: "POST" }),
    approvePurchaseOrder: <T = unknown>(id: string) =>
      request<T>(`/inventory/procurement/purchase-orders/${encodeURIComponent(id)}/approve`, { method: "POST" }),
    receivePurchaseOrder: <T = unknown>(id: string, lines: Array<{ lineId: string; quantity: number }>) =>
      request<T>(`/inventory/procurement/purchase-orders/${encodeURIComponent(id)}/receive`, { method: "POST", body: JSON.stringify({ lines }) }),
  },
  employees: {
    list: (params: Record<string, string | number | boolean | undefined | null> = {}) =>
      request(`/employees${buildQueryString(params)}`),
    get: (id: string) => request(`/employees/${encodeURIComponent(id)}`),
    create: (payload: Record<string, unknown>) =>
      request(`/employees`, { method: "POST", body: JSON.stringify(payload) }),
    update: (id: string, payload: Record<string, unknown>) =>
      request(`/employees/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: JSON.stringify(payload),
      }),
    deactivate: (id: string, payload: Record<string, unknown> = {}) =>
      request(`/employees/${encodeURIComponent(id)}/deactivate`, {
        method: "PATCH",
        body: JSON.stringify(payload),
      }),
    terminate: (id: string, payload: Record<string, unknown> = {}) =>
      request(`/employees/${encodeURIComponent(id)}/terminate`, {
        method: "PATCH",
        body: JSON.stringify(payload),
      }),
    activate: (id: string, payload: Record<string, unknown> = {}) =>
      request(`/employees/${encodeURIComponent(id)}/activate`, {
        method: "PATCH",
        body: JSON.stringify(payload),
      }),
    departments: () => request("/employees/departments"),
    organization: (
      kind: "departments" | "teams" | "designations" | "levels",
      params: Record<string, string | number | boolean | undefined | null> = {},
    ) => request(`/employees/${kind}${buildQueryString(params)}`),
    saveOrganization: (
      kind: "departments" | "teams" | "designations" | "levels",
      payload: Record<string, unknown>,
      id?: string,
    ) =>
      request(`/employees/${kind}${id ? `/${encodeURIComponent(id)}` : ""}`, {
        method: id ? "PATCH" : "POST",
        body: JSON.stringify(payload),
      }),
    teams: (params: Record<string, string | number | boolean | undefined | null> = {}) =>
      request(`/employees/teams${buildQueryString(params)}`),
    designations: (params: Record<string, string | number | boolean | undefined | null> = {}) =>
      request(`/employees/designations${buildQueryString(params)}`),
    levels: () => request("/employees/levels"),
    roles: () => request("/employees/roles"),
    role: (id: string) => request(`/employees/roles/${encodeURIComponent(id)}`),
    saveRole: (payload: Record<string, unknown>, id?: string) =>
      request(`/employees/roles${id ? `/${encodeURIComponent(id)}` : ""}`, {
        method: id ? "PATCH" : "POST",
        body: JSON.stringify(payload),
      }),
    changeRolePermissions: (id: string, payload: Record<string, unknown>, add: boolean) =>
      request(`/employees/roles/${encodeURIComponent(id)}/permissions`, {
        method: add ? "POST" : "DELETE",
        body: JSON.stringify(payload),
      }),
    permissions: () => request("/employees/permissions"),
    savePermission: (payload: Record<string, unknown>, id?: string) =>
      request(`/employees/permissions${id ? `/${encodeURIComponent(id)}` : ""}`, {
        method: id ? "PATCH" : "POST",
        body: JSON.stringify(payload),
      }),
    assignRoles: (id: string, payload: Record<string, unknown>) =>
      request(`/employees/${encodeURIComponent(id)}/roles`, {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    replaceRoles: (id: string, payload: Record<string, unknown>) =>
      request(`/employees/${encodeURIComponent(id)}/roles`, {
        method: "PUT",
        body: JSON.stringify(payload),
      }),
    removeRole: (id: string, roleId: string, payload: Record<string, unknown> = {}) =>
      request(`/employees/${encodeURIComponent(id)}/roles/${encodeURIComponent(roleId)}`, {
        method: "DELETE",
        body: JSON.stringify(payload),
      }),
    grantPermissions: (id: string, payload: Record<string, unknown>) =>
      request(`/employees/${encodeURIComponent(id)}/permissions`, {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    removePermission: (id: string, permissionId: string, payload: Record<string, unknown> = {}) =>
      request(
        `/employees/${encodeURIComponent(id)}/permissions/${encodeURIComponent(permissionId)}`,
        { method: "DELETE", body: JSON.stringify(payload) },
      ),
    effectivePermissions: (id: string) =>
      request(`/employees/${encodeURIComponent(id)}/permissions/effective`),
    promote: (id: string, payload: Record<string, unknown>) =>
      request(`/employees/${encodeURIComponent(id)}/promotions`, {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    transfer: (id: string, payload: Record<string, unknown>) =>
      request(`/employees/${encodeURIComponent(id)}/transfers`, {
        method: "POST",
        body: JSON.stringify(payload),
      }),
  },
  employeeRosters: {
    departments: () => request("/employee-rosters/departments"),
    employees: (departmentId: string) =>
      request(`/employee-rosters/departments/${encodeURIComponent(departmentId)}/employees`),
    list: (params: Record<string, string | number | boolean | undefined | null> = {}) =>
      request(`/employee-rosters${buildQueryString(params)}`),
    create: (payload: Record<string, unknown>) =>
      request("/employee-rosters", { method: "POST", body: JSON.stringify(payload) }),
    update: (id: string, payload: Record<string, unknown>) =>
      request(`/employee-rosters/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: JSON.stringify(payload),
      }),
    delete: (id: string, reason?: string) =>
      request(`/employee-rosters/${encodeURIComponent(id)}`, {
        method: "DELETE",
        body: JSON.stringify({ reason }),
      }),
  },
  hrms: {
    attendance: <T = unknown>(
      params: Record<string, string | number | boolean | undefined | null> = {},
    ) => request<T>(`/hrms/attendance${buildQueryString(params)}`),
    checkIn: <T = unknown>(payload: Record<string, unknown> = {}) =>
      request<T>("/hrms/attendance/check-in", { method: "POST", body: JSON.stringify(payload) }),
    checkOut: <T = unknown>() =>
      request<T>("/hrms/attendance/check-out", { method: "POST", body: JSON.stringify({}) }),
    leaveRequests: <T = unknown>(
      params: Record<string, string | number | boolean | undefined | null> = {},
    ) => request<T>(`/hrms/leave-requests${buildQueryString(params)}`),
    createLeaveRequest: <T = unknown>(payload: Record<string, unknown>) =>
      request<T>("/hrms/leave-requests", { method: "POST", body: JSON.stringify(payload) }),
    decideLeaveRequest: <T = unknown>(id: string, payload: Record<string, unknown>) =>
      request<T>(`/hrms/leave-requests/${encodeURIComponent(id)}/decision`, {
        method: "PATCH",
        body: JSON.stringify(payload),
      }),
    payroll: <T = unknown>(
      params: Record<string, string | number | boolean | undefined | null> = {},
    ) => request<T>(`/hrms/payroll${buildQueryString(params)}`),
    payrollPolicy: <T = unknown>() => request<T>("/hrms/payroll/policy"),
    updatePayrollPolicy: <T = unknown>(payload: Record<string, unknown>) =>
      request<T>("/hrms/payroll/policy", { method: "PATCH", body: JSON.stringify(payload) }),
    payrollCompensations: <T = unknown>() => request<T>("/hrms/payroll/compensations"),
    createPayrollCompensation: <T = unknown>(payload: Record<string, unknown>) =>
      request<T>("/hrms/payroll/compensations", {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    createPayroll: <T = unknown>(payload: Record<string, unknown>) =>
      request<T>("/hrms/payroll", { method: "POST", body: JSON.stringify(payload) }),
    markPayrollPaid: <T = unknown>(id: string) =>
      request<T>(`/hrms/payroll/${encodeURIComponent(id)}/paid`, {
        method: "PATCH",
        body: JSON.stringify({}),
      }),
    assets: <T = unknown>() => request<T>("/hrms/assets"),
    createAsset: <T = unknown>(payload: Record<string, unknown>) =>
      request<T>("/hrms/assets", { method: "POST", body: JSON.stringify(payload) }),
    returnAsset: <T = unknown>(id: string) =>
      request<T>(`/hrms/assets/${encodeURIComponent(id)}/return`, {
        method: "PATCH",
        body: JSON.stringify({}),
      }),
  },
  resellers: {
    accounts: <T = unknown>() => request<T>("/resellers/accounts"),
    createAccount: <T = unknown>(payload: Record<string, unknown>) =>
      request<T>("/resellers/accounts", { method: "POST", body: JSON.stringify(payload) }),
    wallet: <T = unknown>(id: string) =>
      request<T>(`/resellers/accounts/${encodeURIComponent(id)}/wallet`),
    createWalletTransaction: <T = unknown>(id: string, payload: Record<string, unknown>) =>
      request<T>(`/resellers/accounts/${encodeURIComponent(id)}/wallet/transactions`, {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    clients: <T = unknown>(id: string) =>
      request<T>(`/resellers/accounts/${encodeURIComponent(id)}/clients`),
    createClient: <T = unknown>(id: string, payload: Record<string, unknown>) =>
      request<T>(`/resellers/accounts/${encodeURIComponent(id)}/clients`, {
        method: "POST",
        body: JSON.stringify(payload),
      }),
  },
  billing: {
    subscriptions: (params: Record<string, string | number | boolean | undefined | null> = {}) =>
      request(`/billing/subscriptions${buildQueryString(params)}`),
    getSubscription: (id: string) => request(`/billing/subscriptions/${encodeURIComponent(id)}`),
    createSubscription: (payload: Record<string, unknown>) =>
      request(`/billing/subscriptions`, { method: "POST", body: JSON.stringify(payload) }),
    updateSubscription: (id: string, payload: Record<string, unknown>) =>
      request(`/billing/subscriptions/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: JSON.stringify(payload),
      }),
    invoices: (params: Record<string, string | number | boolean | undefined | null> = {}) =>
      request(`/billing/invoices${buildQueryString(params)}`),
    getInvoice: (id: string) =>
      request<BackendEnvelope<TaxInvoice>>(`/billing/invoices/${encodeURIComponent(id)}`),
    createInvoice: (payload: Record<string, unknown>) =>
      request(`/billing/invoices`, { method: "POST", body: JSON.stringify(payload) }),
    updateInvoice: (id: string, payload: Record<string, unknown>) =>
      request(`/billing/invoices/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: JSON.stringify(payload),
      }),
    fetchTaxInvoices: (params: TaxInvoiceListQuery = {}) =>
      request<BackendEnvelope<TaxInvoice[]>>(`/billing/invoices${buildQueryString(params)}`),
    issueManualTaxInvoice: (payload: ManualTaxInvoicePayload) =>
      request<BackendEnvelope<TaxInvoice>>("/billing/invoices", {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    createInvoiceCreditNote: (invoiceId: string, payload: InvoiceCreditNotePayload) =>
      request<BackendEnvelope<InvoiceCreditNoteView>>(
        `/billing/invoices/${encodeURIComponent(invoiceId)}/credit-note`,
        { method: "POST", body: JSON.stringify(payload) },
      ),
    downloadTaxInvoicePdf: (invoiceId: string) =>
      downloadPdf(
        `/billing/invoices/${encodeURIComponent(invoiceId)}/pdf`,
        `tax-invoice-${invoiceId}.pdf`,
      ),
    fetchTaxProfiles: () => request<BackendEnvelope<TaxProfile[]>>("/billing/tax-profiles"),
    upsertTaxProfile: (payload: TaxProfilePayload) =>
      request<BackendEnvelope<TaxProfile>>("/billing/tax-profiles", {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    fetchFiscalSequences: () =>
      request<BackendEnvelope<FiscalSequence[]>>("/billing/fiscal-sequences"),
    payments: (params: Record<string, string | number | boolean | undefined | null> = {}) =>
      request(`/billing/payments${buildQueryString(params)}`),
    getPayment: (id: string) => request(`/billing/payments/${encodeURIComponent(id)}`),
    createPayment: (payload: Record<string, unknown>) =>
      request(`/billing/payments`, { method: "POST", body: JSON.stringify(payload) }),
    customerSummary: (customerId: string) =>
      request(`/billing/customers/${encodeURIComponent(customerId)}/billing-summary`),
    summary: () => request("/billing/summary"),
  },
  website: {
    campaigns: () => request<BackendEnvelope<Array<Record<string, unknown>>>>("/website/campaigns"),
    createCampaign: (payload: Record<string, unknown>) =>
      request<BackendEnvelope<Record<string, unknown>>>("/website/campaigns", {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    updateCampaign: (id: string, payload: Record<string, unknown>) =>
      request<BackendEnvelope<Record<string, unknown>>>(`/website/campaigns/${encodeURIComponent(id)}`, {
        method: "PATCH", body: JSON.stringify(payload),
      }),
    offers: () => request<BackendEnvelope<Array<Record<string, unknown>>>>("/website/offers"),
    createOffer: (payload: Record<string, unknown>) =>
      request<BackendEnvelope<Record<string, unknown>>>("/website/offers", {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    updateOffer: (id: string, payload: Record<string, unknown>) =>
      request<BackendEnvelope<Record<string, unknown>>>(`/website/offers/${encodeURIComponent(id)}`, {
        method: "PATCH", body: JSON.stringify(payload),
      }),
  },
  monitoring: {
    health: () => request("/monitoring/health"),
    listHosts: () => request("/monitoring/hosts"),
    getHost: (id: string) => request(`/monitoring/hosts/${encodeURIComponent(id)}`),
    listProblems: () => request("/monitoring/problems"),
    listEvents: () => request("/monitoring/events"),
    sync: () => request("/monitoring/sync", { method: "POST" }),
    mapPop: (id: string, popId: string) =>
      request(`/monitoring/hosts/${encodeURIComponent(id)}/map-pop`, {
        method: "POST",
        body: JSON.stringify({ popId }),
      }),
    fetchNocOverviewMetrics: () =>
      request<BackendEnvelope<NocOverviewMetrics>>("/monitoring/noc/overview"),
    fetchMasterIncidents: () => request<BackendEnvelope<NocMasterIncident[]>>("/incidents/masters"),
    linkChildTicketsToIncident: (incidentId: string, ticketIds: string[]) =>
      request<BackendEnvelope<NocTicketLinkResult>>(
        `/incidents/${encodeURIComponent(incidentId)}/ticket-links`,
        { method: "POST", body: JSON.stringify({ ticketIds }) },
      ),
    updateIncidentStatus: (incidentId: string, status: NocIncidentStatus) =>
      request<BackendEnvelope<NocMasterIncident>>(
        `/incidents/${encodeURIComponent(incidentId)}/status`,
        { method: "PATCH", body: JSON.stringify({ status }) },
      ),
    fetchZabbixAlertFeed: (params: NocZabbixAlertQuery = {}) =>
      request<BackendEnvelope<NocZabbixAlert[]>>(`/monitoring/alerts${buildQueryString(params)}`),
    fetchOnuOpticalTelemetry: (params: NocOpticalTelemetryQuery = {}) =>
      request<
        BackendEnvelope<NocOpticalTelemetry[]> & { total: number; limit: number; offset: number }
      >(`/ftth/optical-telemetry${buildQueryString(params)}`),
    triggerManualOpticalPoll: (oltId?: string) =>
      request<BackendEnvelope<NocOpticalPollResult>>("/ftth/telemetry/poll", {
        method: "POST",
        body: JSON.stringify(oltId ? { oltId } : {}),
      }),
  },
  radius: {
    listProfiles: <T = unknown>(
      params: Record<string, string | number | boolean | undefined | null> = {},
    ) => request<{ data: T[]; total: number }>(`/radius/profiles${buildQueryString(params)}`),
    getProfile: <T = unknown>(id: string) =>
      request<T>(`/radius/profiles/${encodeURIComponent(id)}`),
    createProfile: <T = unknown>(payload: Record<string, unknown>) =>
      request<T>(`/radius/profiles`, { method: "POST", body: JSON.stringify(payload) }),
    updateProfile: <T = unknown>(id: string, payload: Record<string, unknown>) =>
      request<T>(`/radius/profiles/${encodeURIComponent(id)}`, {
        method: "PUT",
        body: JSON.stringify(payload),
      }),
    deleteProfile: (id: string) =>
      request(`/radius/profiles/${encodeURIComponent(id)}`, { method: "DELETE" }),

    listUsers: <T = unknown>(
      params: Record<string, string | number | boolean | undefined | null> = {},
    ) => request<{ data: T[]; total: number }>(`/radius/users${buildQueryString(params)}`),
    getUser: <T = unknown>(id: string) => request<T>(`/radius/users/${encodeURIComponent(id)}`),
    createUser: <T = unknown>(payload: Record<string, unknown>) =>
      request<T>(`/radius/users`, { method: "POST", body: JSON.stringify(payload) }),
    updateUser: <T = unknown>(id: string, payload: Record<string, unknown>) =>
      request<T>(`/radius/users/${encodeURIComponent(id)}`, {
        method: "PUT",
        body: JSON.stringify(payload),
      }),
    deleteUser: (id: string) =>
      request(`/radius/users/${encodeURIComponent(id)}`, { method: "DELETE" }),

    listNasDevices: <T = unknown>(
      params: Record<string, string | number | boolean | undefined | null> = {},
    ) => request<{ data: T[]; total: number }>(`/radius/nas-devices${buildQueryString(params)}`),
    getNasDevice: <T = unknown>(id: string) =>
      request<T>(`/radius/nas-devices/${encodeURIComponent(id)}`),
    createNasDevice: <T = unknown>(payload: Record<string, unknown>) =>
      request<T>(`/radius/nas-devices`, { method: "POST", body: JSON.stringify(payload) }),
    updateNasDevice: <T = unknown>(id: string, payload: Record<string, unknown>) =>
      request<T>(`/radius/nas-devices/${encodeURIComponent(id)}`, {
        method: "PUT",
        body: JSON.stringify(payload),
      }),
    deleteNasDevice: (id: string) =>
      request(`/radius/nas-devices/${encodeURIComponent(id)}`, { method: "DELETE" }),

    listEntitlements: <T = unknown>(
      params: Record<string, string | number | boolean | undefined | null> = {},
    ) => request<{ data: T[]; total: number }>(`/radius/entitlements${buildQueryString(params)}`),
    getEntitlement: <T = unknown>(id: string) =>
      request<T>(`/radius/entitlements/${encodeURIComponent(id)}`),
    createEntitlement: <T = unknown>(payload: Record<string, unknown>) =>
      request<T>(`/radius/entitlements`, { method: "POST", body: JSON.stringify(payload) }),
    updateEntitlement: <T = unknown>(id: string, payload: Record<string, unknown>) =>
      request<T>(`/radius/entitlements/${encodeURIComponent(id)}`, {
        method: "PUT",
        body: JSON.stringify(payload),
      }),
    deleteEntitlement: (id: string) =>
      request(`/radius/entitlements/${encodeURIComponent(id)}`, { method: "DELETE" }),

    listSessions: <T = unknown>(
      params: Record<string, string | number | boolean | undefined | null> = {},
    ) => request<{ data: T[]; total: number }>(`/radius/sessions${buildQueryString(params)}`),
    getSession: <T = unknown>(id: string) =>
      request<T>(`/radius/sessions/${encodeURIComponent(id)}`),

    listAccounting: <T = unknown>(
      params: Record<string, string | number | boolean | undefined | null> = {},
    ) => request<{ data: T[]; total: number }>(`/radius/accounting${buildQueryString(params)}`),
    getAccountingRecord: <T = unknown>(id: string) =>
      request<T>(`/radius/accounting/${encodeURIComponent(id)}`),

    authenticate: <T = unknown>(payload: Record<string, unknown>) =>
      request<T>(`/radius/authenticate`, { method: "POST", body: JSON.stringify(payload) }),
    authorize: <T = unknown>(payload: Record<string, unknown>) =>
      request<T>(`/radius/authorize`, { method: "POST", body: JSON.stringify(payload) }),

    integrationHealth: <T = unknown>() => request<T>(`/radius/integration/health`),
    sendCoa: <T = unknown>(payload: Record<string, unknown>) =>
      request<T>(`/radius/coa`, { method: "POST", body: JSON.stringify(payload) }),
    sendDisconnect: <T = unknown>(payload: Record<string, unknown>) =>
      request<T>(`/radius/disconnect`, { method: "POST", body: JSON.stringify(payload) }),
  },
  ipam: {
    fetchIpamPrefixTree: async (
      params: IpamPrefixTreeQuery = {},
    ): Promise<IpamPrefixTreeResponse> => {
      const pageSize = 200;
      const first = await request<IpamPrefixTreeResponse>(
        `/ipam/prefixes${buildQueryString({ ...params, page: 1, limit: pageSize })}`,
      );
      const rows = [...(first.data ?? [])];
      const total = first.total;
      let page = 2;
      while (rows.length < total) {
        const next = await request<IpamPrefixTreeResponse>(
          `/ipam/prefixes${buildQueryString({ ...params, page, limit: pageSize })}`,
        );
        if ((next.data ?? []).length === 0) break;
        rows.push(...(next.data ?? []));
        page += 1;
      }
      const popId = params.popId?.trim();
      const search = params.search?.trim().toLowerCase();
      const filtered = rows.filter((prefix) => {
        if (popId && prefix.pop_id !== popId) return false;
        if (!search) return true;
        return [
          prefix.cidr,
          prefix.business_id,
          prefix.customer_id,
          prefix.customer_service_id,
        ].some((value) => value?.toLowerCase().includes(search));
      });
      return { data: filtered, total: filtered.length };
    },
    fetchPrefixUtilizationSummary: (prefixId: string) =>
      request<BackendEnvelope<IpamPrefixUtilizationSummary>>(
        `/ipam/prefixes/${encodeURIComponent(prefixId)}/utilization`,
      ),
    createRootOrChildPrefix: (payload: IpamPrefixCreatePayload) =>
      request<BackendEnvelope<IpamPrefixRecord>>("/ipam/prefixes", {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    delegateSubscriberPrefix: (payload: IpamPrefixDelegationPayload) =>
      request<BackendEnvelope<IpamPrefixRecord>>(
        `/ipam/prefixes/${encodeURIComponent(payload.parentPrefixId)}/delegate`,
        {
          method: "POST",
          body: JSON.stringify({
            targetPrefixLength: payload.targetPrefixLength,
            customerId: payload.customerId,
            customerServiceId: payload.customerServiceId,
            role: payload.role,
            ...(payload.notes ? { notes: payload.notes } : {}),
          }),
        },
      ),
    releasePrefixAllocation: (prefixId: string, payload: { reason?: string } = {}) =>
      request<BackendEnvelope<IpamPrefixRecord>>(
        `/ipam/prefixes/${encodeURIComponent(prefixId)}/release`,
        { method: "POST", body: JSON.stringify(payload) },
      ),
    listPools: <T = unknown>() => request<T>(`/ipam/pools`),
    createPool: <T = unknown>(payload: Record<string, unknown>) =>
      request<T>(`/ipam/pools`, { method: "POST", body: JSON.stringify(payload) }),
    getPool: <T = unknown>(id: string) => request<T>(`/ipam/pools/${encodeURIComponent(id)}`),
    getPoolUtilization: <T = unknown>(id: string) =>
      request<T>(`/ipam/pools/${encodeURIComponent(id)}/utilization`),
    listAddresses: <T = unknown>(
      id: string,
      params: Record<string, string | number | boolean | undefined | null> = {},
    ) => request<T>(`/ipam/pools/${encodeURIComponent(id)}/addresses${buildQueryString(params)}`),
    allocateAddress: <T = unknown>(id: string, payload: Record<string, unknown> = {}) =>
      request<T>(`/ipam/pools/${encodeURIComponent(id)}/allocate`, {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    reserveAddress: <T = unknown>(id: string, payload: Record<string, unknown> = {}) =>
      request<T>(`/ipam/pools/${encodeURIComponent(id)}/reserve`, {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    reassignAddress: <T = unknown>(id: string, payload: Record<string, unknown>) =>
      request<T>(`/ipam/addresses/${encodeURIComponent(id)}/reassign`, {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    releaseAddress: <T = unknown>(id: string, payload: Record<string, unknown> = {}) =>
      request<T>(`/ipam/addresses/${encodeURIComponent(id)}/release`, {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    listAssignments: <T = unknown>(
      params: Record<string, string | number | boolean | undefined | null> = {},
    ) => request<T>(`/ipam/assignments${buildQueryString(params)}`),
  },
  ftth: {
    fiberRoutes: <T = unknown>() => request<T>("/ftth/plant/routes"),
    fiberPops: <T = unknown>() => request<T>("/ftth/plant/pops"),
    createFiberRoute: <T = unknown>(payload: Record<string, unknown>) =>
      request<T>("/ftth/plant/routes", { method: "POST", body: JSON.stringify(payload) }),
    updateFiberRoute: <T = unknown>(id: string, payload: Record<string, unknown>) =>
      request<T>(`/ftth/plant/routes/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(payload) }),
    listOlts: <T = unknown>(
      params: Record<string, string | number | boolean | undefined | null> = {},
    ) => request<T>(`/ftth/olts${buildQueryString(params)}`),
    createOlt: <T = unknown>(payload: Record<string, unknown>) =>
      request<T>(`/ftth/olts`, { method: "POST", body: JSON.stringify(payload) }),
    getOlt: <T = unknown>(id: string) => request<T>(`/ftth/olts/${encodeURIComponent(id)}`),
    updateOlt: <T = unknown>(id: string, payload: Record<string, unknown>) =>
      request<T>(`/ftth/olts/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: JSON.stringify(payload),
      }),
    listOltPonPorts: <T = unknown>(id: string) =>
      request<T>(`/ftth/olts/${encodeURIComponent(id)}/pon-ports`),
    createPonPort: <T = unknown>(payload: Record<string, unknown>) =>
      request<T>(`/ftth/pon-ports`, { method: "POST", body: JSON.stringify(payload) }),
    listSplitters: <T = unknown>(
      params: Record<string, string | number | boolean | undefined | null> = {},
    ) => request<T>(`/ftth/splitters${buildQueryString(params)}`),
    createSplitter: <T = unknown>(payload: Record<string, unknown>) =>
      request<T>(`/ftth/splitters`, { method: "POST", body: JSON.stringify(payload) }),
    listOnus: <T = unknown>(
      params: Record<string, string | number | boolean | undefined | null> = {},
    ) => request<T>(`/ftth/onus${buildQueryString(params)}`),
    createOnu: <T = unknown>(payload: Record<string, unknown>) =>
      request<T>(`/ftth/onus`, { method: "POST", body: JSON.stringify(payload) }),
    getOnu: <T = unknown>(id: string) => request<T>(`/ftth/onus/${encodeURIComponent(id)}`),
    assignOnu: <T = unknown>(id: string, payload: Record<string, unknown>) =>
      request<T>(`/ftth/onus/${encodeURIComponent(id)}/assign`, {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    replaceOnu: <T = unknown>(id: string, payload: Record<string, unknown>) =>
      request<T>(`/ftth/onus/${encodeURIComponent(id)}/replace`, {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    releaseOnu: <T = unknown>(id: string, payload: Record<string, unknown> = {}) =>
      request<T>(`/ftth/onus/${encodeURIComponent(id)}/release`, {
        method: "POST",
        body: JSON.stringify(payload),
      }),
  },
  provisioning: {
    activate: <T = unknown>(payload: Record<string, unknown>) =>
      request<T>(`/provisioning/activate`, { method: "POST", body: JSON.stringify(payload) }),
    suspend: <T = unknown>(payload: Record<string, unknown>) =>
      request<T>(`/provisioning/suspend`, { method: "POST", body: JSON.stringify(payload) }),
    reactivate: <T = unknown>(payload: Record<string, unknown>) =>
      request<T>(`/provisioning/reactivate`, { method: "POST", body: JSON.stringify(payload) }),
    changePackage: <T = unknown>(payload: Record<string, unknown>) =>
      request<T>(`/provisioning/change-package`, { method: "POST", body: JSON.stringify(payload) }),
    listInconsistencies: <T = unknown>(
      params: Record<string, string | number | boolean | undefined | null> = {},
    ) => request<T>(`/provisioning/inconsistencies${buildQueryString(params)}`),
    reconcile: <T = unknown>(customerId: string, payload: Record<string, unknown> = {}) =>
      request<T>(`/provisioning/reconcile/${encodeURIComponent(customerId)}`, {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    listTasks: <T = unknown>(
      params: Record<string, string | number | boolean | undefined | null> = {},
    ) => request<T>(`/provisioning/tasks${buildQueryString(params)}`),
    retryTask: <T = unknown>(id: string) =>
      request<T>(`/provisioning/tasks/${encodeURIComponent(id)}/retry`, { method: "POST" }),
  },
  incidents: {
    list: <T = unknown>(
      params: Record<string, string | number | boolean | undefined | null> = {},
    ) => request<T>(`/incidents${buildQueryString(params)}`),
    create: <T = unknown>(payload: Record<string, unknown>) =>
      request<T>(`/incidents`, { method: "POST", body: JSON.stringify(payload) }),
    get: <T = unknown>(id: string) => request<T>(`/incidents/${encodeURIComponent(id)}`),
    linkChild: <T = unknown>(id: string, childIncidentId: string) =>
      request<T>(`/incidents/${encodeURIComponent(id)}/children`, {
        method: "POST",
        body: JSON.stringify({ childIncidentId }),
      }),
    unlinkChild: <T = unknown>(id: string, childId: string) =>
      request<T>(`/incidents/${encodeURIComponent(id)}/children/${encodeURIComponent(childId)}`, {
        method: "DELETE",
      }),
    acknowledge: <T = unknown>(id: string, payload: Record<string, unknown> = {}) =>
      request<T>(`/incidents/${encodeURIComponent(id)}/acknowledge`, {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    resolve: <T = unknown>(id: string, payload: Record<string, unknown> = {}) =>
      request<T>(`/incidents/${encodeURIComponent(id)}/resolve`, {
        method: "POST",
        body: JSON.stringify(payload),
      }),
  },
};

export function backendRequest<T>(path: string, init?: RequestInit): Promise<T> {
  return request<T>(path, init);
}

export function getApiBaseUrl() {
  return getRequestBaseUrl();
}
