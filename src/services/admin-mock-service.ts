import { adminSeeds, type AdminRecord } from "@/data/mock-admin";

export type AdminCollections = Record<string, AdminRecord[]>;
export const ADMIN_MOCK_STORAGE_KEY = "alphinternet-admin-mock-v1";

function assertMockStorageAllowed(): void {
  if (import.meta.env.PROD) {
    throw new Error("Local admin mock storage is disabled in production.");
  }
}

export function createInitialAdminCollections(): AdminCollections {
  return Object.fromEntries(
    Object.entries(adminSeeds).map(([collection, rows]) => [
      collection,
      rows.map((record) => ({ ...record })),
    ]),
  );
}

export function mergeAdminCollections(records: AdminCollections): AdminCollections {
  return { ...createInitialAdminCollections(), ...records };
}

export function createMockRecord(
  rows: AdminRecord[],
  values: Omit<AdminRecord, "id">,
  id: string,
): { record: AdminRecord; rows: AdminRecord[] } {
  const record: AdminRecord = { id, ...values };
  return { record, rows: [record, ...rows] };
}

export function updateMockRecord(
  rows: AdminRecord[],
  id: string,
  changes: Partial<AdminRecord>,
): AdminRecord[] {
  return rows.map((record) => (record.id === id ? { ...record, ...changes } : record));
}

export function archiveMockRecord(rows: AdminRecord[], id: string): AdminRecord[] {
  return rows.filter((record) => record.id !== id);
}

export function isAdminCollections(value: unknown): value is AdminCollections {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return Object.values(value).every(
    (rows) =>
      Array.isArray(rows) &&
      rows.every((row) => {
        if (!row || typeof row !== "object" || Array.isArray(row) || !("id" in row)) return false;
        return (
          typeof row.id === "string" &&
          Object.values(row).every(
            (field) =>
              typeof field === "string" ||
              typeof field === "number" ||
              typeof field === "boolean" ||
              field === undefined,
          )
        );
      }),
  );
}

export function readPersistedAdminCollections(): AdminCollections | undefined {
  assertMockStorageAllowed();
  if (typeof window === "undefined") return undefined;
  const serialized = window.localStorage.getItem(ADMIN_MOCK_STORAGE_KEY);
  if (!serialized) return undefined;
  const parsed: unknown = JSON.parse(serialized);
  if (
    !parsed ||
    typeof parsed !== "object" ||
    !("records" in parsed) ||
    !isAdminCollections(parsed.records)
  ) {
    throw new Error("Saved ALPHINTERNET mock records have an invalid format.");
  }
  return mergeAdminCollections(parsed.records);
}

export function savePersistedAdminCollections(records: AdminCollections): void {
  assertMockStorageAllowed();
  if (typeof window === "undefined") {
    throw new Error("Mock records can only be saved in a browser.");
  }
  window.localStorage.setItem(ADMIN_MOCK_STORAGE_KEY, JSON.stringify({ records }));
  window.dispatchEvent(new CustomEvent("alphinternet-admin-mock-updated"));
}

export function addPublicConnectionLead(values: Omit<AdminRecord, "id">): string {
  const records = readPersistedAdminCollections() ?? createInitialAdminCollections();
  const id = `LEAD-${Date.now()}`;
  const { rows } = createMockRecord(records["leads"] ?? [], values, id);
  savePersistedAdminCollections({
    ...records,
    leads: rows,
    audit: [
      {
        id: `AUD-${Date.now()}`,
        title: "Website connection request received",
        detail: `leads · ${id} · ${String(values["name"] ?? "")}`,
        employee: "Public website",
        time: new Date().toLocaleString(),
        status: "RECORDED",
      },
      ...(records["audit"] ?? []),
    ],
  });
  return id;
}

export function createPersistedMockRecord(
  collection: string,
  values: Omit<AdminRecord, "id">,
  prefix = "MOCK",
): AdminRecord {
  const records = readPersistedAdminCollections() ?? createInitialAdminCollections();
  const id = `${prefix}-${Date.now()}`;
  const { record, rows } = createMockRecord(records[collection] ?? [], values, id);
  savePersistedAdminCollections({
    ...records,
    [collection]: rows,
    audit: [
      {
        id: `AUD-${Date.now()}`,
        title: "Mock record created",
        detail: `${collection} · ${id}`,
        employee: "Customer Portal",
        time: new Date().toLocaleString(),
        status: "RECORDED",
      },
      ...(records["audit"] ?? []),
    ],
  });
  return record;
}

export function updatePersistedMockRecord(
  collection: string,
  id: string,
  changes: Partial<AdminRecord>,
): AdminRecord {
  const records = readPersistedAdminCollections() ?? createInitialAdminCollections();
  const current = (records[collection] ?? []).find((record) => record.id === id);
  if (!current) throw new Error(`Mock ${collection} record ${id} was not found.`);
  const updated = { ...current, ...changes };
  savePersistedAdminCollections({
    ...records,
    [collection]: updateMockRecord(records[collection] ?? [], id, changes),
    audit: [
      {
        id: `AUD-${Date.now()}`,
        title: "Customer portal profile update",
        detail: `${id} · ${Object.keys(changes).join(", ")}`,
        employee: id,
        time: new Date().toLocaleString(),
        status: "RECORDED",
      },
      ...(records["audit"] ?? []),
    ],
  });
  return updated;
}
