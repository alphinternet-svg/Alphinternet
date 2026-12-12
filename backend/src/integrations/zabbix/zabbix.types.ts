export type ZabbixHost = {
  hostid: string;
  host: string;
  name?: string;
  status?: number | string;
  available?: string | number;
  interfaces?: Array<{ ip?: string; dns?: string; port?: string | number; type?: string | number }>;
  type?: string;
};

export type ZabbixProblem = {
  eventid?: string;
  objectid?: string;
  name?: string;
  hostid?: string;
  severity?: string | number;
  status?: string | number;
  acknowledged?: string | number;
  lastchange?: string | number | null;
};

export type ZabbixEvent = {
  eventid: string;
  objectid?: string;
  name?: string;
  hostid?: string;
  severity?: string | number;
  status?: string | number;
  acknowledged?: string | number;
  lastchange?: string | number | null;
};

export type MonitoringHealth = {
  ok: boolean;
  source: "database" | "mock" | "live";
  configured: boolean;
  message: string;
};

export type MonitoringSyncSummary = {
  hostsProcessed: number;
  problemsProcessed: number;
  created: number;
  updated: number;
  resolved: number;
  failed: number;
};
