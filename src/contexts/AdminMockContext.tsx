import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type { AdminRecord } from "@/data/mock-admin";
import {
  archiveMockRecord,
  createInitialAdminCollections,
  createMockRecord,
  readPersistedAdminCollections,
  savePersistedAdminCollections,
  updateMockRecord,
} from "@/services/admin-mock-service";

type Records = ReturnType<typeof createInitialAdminCollections>;
type Activity = { id: string; title: string; detail: string; time: string; tone: string };
type AdminMockContextValue = {
  records: Records;
  activity: Activity[];
  search: string;
  setSearch: (value: string) => void;
  createRecord: (collection: string, values: Omit<AdminRecord, "id">) => AdminRecord;
  updateRecord: (collection: string, id: string, changes: Partial<AdminRecord>) => void;
  deleteRecord: (collection: string, id: string) => void;
  notify: (message: string) => void;
  toast: string;
};

const AdminMockContext = createContext<AdminMockContextValue | null>(null);
let nextId = 9000;

function auditEntry(title: string, detail: string): AdminRecord {
  return {
    id: `AUD-${Date.now()}-${nextId++}`,
    title,
    detail,
    employee: "Nusrat Jahan",
    time: new Date().toLocaleString(),
    status: "RECORDED",
  };
}

export function AdminMockProvider({ children }: { children: ReactNode }) {
  const [records, setRecords] = useState<Records>(createInitialAdminCollections);
  const [activity, setActivity] = useState<Activity[]>([]);
  const [search, setSearch] = useState("");
  const [toast, setToast] = useState("");
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    if (import.meta.env.PROD) {
      setHydrated(true);
      return;
    }
    try {
      const restored = readPersistedAdminCollections();
      if (restored) setRecords(restored);
    } catch (error) {
      console.error("Unable to restore the local admin demo state.", error);
    } finally {
      setHydrated(true);
    }
  }, []);

  useEffect(() => {
    if (!hydrated || import.meta.env.PROD) return;
    try {
      savePersistedAdminCollections(records);
    } catch (error) {
      console.error("Unable to save the local admin demo state.", error);
    }
  }, [hydrated, records]);

  const notify = useCallback((message: string) => {
    setToast(message);
    window.setTimeout(() => setToast(""), 3200);
  }, []);

  const addActivity = useCallback((title: string, detail: string) => {
    setActivity((previous) => [
      {
        id: `ACT-${nextId++}`,
        title,
        detail,
        time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
        tone: "accent",
      },
      ...previous,
    ]);
  }, []);

  const createRecord = useCallback(
    (collection: string, values: Omit<AdminRecord, "id">) => {
      const record = { id: `MOCK-${nextId++}`, ...values };
      setRecords((previous) => {
        const { rows } = createMockRecord(previous[collection] ?? [], values, record.id);
        return {
          ...previous,
          [collection]: rows,
          audit: [
            auditEntry("Mock record created", `${collection} · ${record.id}`),
            ...(previous["audit"] ?? []),
          ],
        };
      });
      addActivity(
        "Mock record created",
        `${record.id} · ${String(values["name"] ?? values["customer"] ?? collection)}`,
      );
      notify(`Created ${record.id}`);
      return record;
    },
    [addActivity, notify],
  );

  const updateRecord = useCallback(
    (collection: string, id: string, changes: Partial<AdminRecord>) => {
      setRecords((previous) => {
        const current = (previous[collection] ?? []).find((record) => record.id === id);
        const changedFields = Object.entries(changes)
          .map(([key, value]) => `${key}: ${String(current?.[key] ?? "—")} → ${String(value)}`)
          .join("; ");
        return {
          ...previous,
          [collection]: updateMockRecord(previous[collection] ?? [], id, changes),
          audit: [
            auditEntry(
              collection === "permissions" ? "Permission changed" : "Mock record updated",
              `${collection} · ${id}${changedFields ? ` · ${changedFields}` : ""}`,
            ),
            ...(previous["audit"] ?? []),
          ],
        };
      });
      const change = Object.entries(changes)[0];
      addActivity("Mock record updated", `${id}${change ? ` · ${change[0]} changed` : ""}`);
      notify(`Updated ${id}`);
    },
    [addActivity, notify],
  );

  const deleteRecord = useCallback(
    (collection: string, id: string) => {
      if (collection === "employees") {
        updateRecord(collection, id, {
          status: "INACTIVE",
          access: "REVOKED",
          sessions: "Marked revoked",
        });
        notify(`Employee ${id} was deactivated. Employee records are retained.`);
        return;
      }
      setRecords((previous) => ({
        ...previous,
        [collection]: archiveMockRecord(previous[collection] ?? [], id),
        audit: [
          auditEntry("Mock record archived", `${collection} · ${id}`),
          ...(previous["audit"] ?? []),
        ],
      }));
      addActivity("Mock record archived", id);
      notify(`Archived ${id}`);
    },
    [addActivity, notify, updateRecord],
  );

  const value = useMemo(
    () => ({
      records,
      activity,
      search,
      setSearch,
      createRecord,
      updateRecord,
      deleteRecord,
      notify,
      toast,
    }),
    [records, activity, search, createRecord, updateRecord, deleteRecord, notify, toast],
  );

  return <AdminMockContext.Provider value={value}>{children}</AdminMockContext.Provider>;
}

export function useAdminMock() {
  const value = useContext(AdminMockContext);
  if (!value) throw new Error("useAdminMock must be used within AdminMockProvider.");
  return value;
}
