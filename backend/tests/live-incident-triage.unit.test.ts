import assert from "node:assert/strict";
import test from "node:test";

import {
  classifySeverity,
  classifyThreshold,
  createTriageReport,
  renderTriageReport,
  type TriageCheck,
} from "../scripts/live-incident-triage.js";

const healthy: TriageCheck = {
  id: "postgres",
  name: "PostgreSQL and immutability",
  severity: "HEALTHY",
  summary: "Database probes passed.",
  details: { queryLatencyMs: 12, triggersEnabled: 4 },
};

test("classifies overall triage severity by the most severe check", () => {
  assert.equal(classifySeverity([healthy]), "HEALTHY");
  assert.equal(classifySeverity([healthy, { ...healthy, severity: "DEGRADED" }]), "DEGRADED");
  assert.equal(classifySeverity([
    { ...healthy, severity: "DEGRADED" },
    { ...healthy, severity: "CRITICAL" },
  ]), "CRITICAL");
});

test("applies healthy, degraded and critical metric thresholds", () => {
  assert.equal(classifyThreshold(0.89, 0.9, 0.98), "HEALTHY");
  assert.equal(classifyThreshold(0.9, 0.9, 0.98), "DEGRADED");
  assert.equal(classifyThreshold(0.98, 0.9, 0.98), "CRITICAL");
});

test("formats a concise human-readable report", () => {
  const report = createTriageReport([healthy], new Date("2026-01-02T03:04:05.000Z"));
  const output = renderTriageReport(report);
  assert.match(output, /^Alpha Network live incident triage: HEALTHY/);
  assert.match(output, /\[HEALTHY\] PostgreSQL and immutability: Database probes passed\./);
  assert.match(output, /"triggersEnabled":4/);
});

test("emits the versioned JSON report schema from pure report data", () => {
  const report = createTriageReport([
    healthy,
    {
      id: "billing_payments",
      name: "Billing and payment integrity",
      severity: "DEGRADED",
      summary: "One payment needs reconciliation.",
      details: { needsReconciliationOrRefundPending: 1 },
    },
  ], new Date("2026-01-02T03:04:05.000Z"));
  const parsed: unknown = JSON.parse(renderTriageReport(report, true));

  assert.deepEqual(parsed, {
    schemaVersion: 1,
    generatedAt: "2026-01-02T03:04:05.000Z",
    overall: "DEGRADED",
    checks: [
      healthy,
      {
        id: "billing_payments",
        name: "Billing and payment integrity",
        severity: "DEGRADED",
        summary: "One payment needs reconciliation.",
        details: { needsReconciliationOrRefundPending: 1 },
      },
    ],
  });
});
