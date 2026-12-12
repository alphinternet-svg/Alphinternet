import assert from "node:assert/strict";
import test from "node:test";

import { prisma } from "../src/database/prisma.js";
import { incidentService } from "../src/modules/incident.service.js";

test("Incident management: creation, SLA policy association, and metrics", async () => {
  // Ensure an SLA policy exists
  const policy = await prisma.slaPolicy.upsert({
    where: { id: "sla-crit-test" },
    update: {},
    create: {
      id: "sla-crit-test",
      name: "Critical Network Outage Policy",
      priority: "CRITICAL",
      response_time: "30m",
      resolution_time: "4h",
      active: true,
    },
  });

  const pop = await prisma.pop.create({
    data: {
      business_id: `POP-INC-${Date.now()}`,
      name: "Gulshan POP",
      area: "Gulshan",
    },
  });

  const incident = await incidentService.createIncident({
    title: "Core Switch Fiber Cut",
    severity: "CRITICAL",
    popId: pop.id,
    slaPolicyId: policy.id,
  });

  assert.ok(incident.id);
  assert.equal(incident.status, "OPEN");
  assert.ok(incident.business_id.startsWith("INC-"));

  // Check metrics on detail
  const detail = await incidentService.getIncident(incident.id);
  assert.equal(detail.slaStatus.hasPolicy, true);
  assert.equal(detail.slaStatus.targetResponseMins, 30);
  assert.equal(detail.slaStatus.targetResolutionMins, 240);

  // Acknowledge
  const ack = await incidentService.acknowledgeIncident({ incidentId: incident.id });
  assert.equal(ack.status, "INVESTIGATING");
  assert.ok(ack.acknowledged_at);

  // Resolve
  const res = await incidentService.resolveIncident({
    incidentId: incident.id,
    rootCause: "Physical fiber cut caused by road excavation",
    resolutionSummary: "Splice team repaired fiber bundle and normalized link optical power",
  });
  assert.equal(res.status, "RESOLVED");
  assert.equal(res.sla_breached, false); // Resolved immediately, so well within 4h SLA

  // Cleanup
  await prisma.incident.delete({ where: { id: incident.id } });
  await prisma.pop.delete({ where: { id: pop.id } });
});

test("Incident management: monitoring event deduplication and ticket linkage", async () => {
  const pop = await prisma.pop.create({
    data: {
      business_id: `POP-DEDUP-${Date.now()}`,
      name: "Dhanmondi POP",
      area: "Dhanmondi",
    },
  });

  test("Incident management: master-child outage links are controlled and repeat-safe", async () => {
    const suffix = Date.now();
    const master = await incidentService.createIncident({
      title: `Master fiber outage ${suffix}`,
      severity: "CRITICAL",
    });
    const child = await incidentService.createIncident({
      title: `Affected customer outage ${suffix}`,
      severity: "HIGH",
    });

    try {
      const linked = await incidentService.linkChildIncident(master.id, child.id);
      assert.equal(linked.master_incident_id, master.id);
      assert.equal((await incidentService.linkChildIncident(master.id, child.id)).id, child.id);
      const masterDetails = await incidentService.getIncident(master.id);
      assert.equal(masterDetails.child_incidents.length, 1);
      assert.equal(masterDetails.child_incidents[0]?.id, child.id);
      await assert.rejects(
        incidentService.linkChildIncident(child.id, master.id),
        (error: unknown) =>
          error instanceof Error && error.message.includes("cannot be used as a master"),
      );
      await assert.rejects(
        incidentService.linkChildIncident(master.id, master.id),
        (error: unknown) => error instanceof Error && error.message.includes("own master"),
      );
      const unlinked = await incidentService.unlinkChildIncident(master.id, child.id);
      assert.equal(unlinked.master_incident_id, null);
      assert.equal((await incidentService.getIncident(master.id)).child_incidents.length, 0);
    } finally {
      await prisma.incident.deleteMany({ where: { id: { in: [child.id, master.id] } } });
    }
  });

  const ticket = await prisma.ticket.create({
    data: {
      business_id: `TCK-INC-${Date.now()}`,
      customer_name: "NOC Alert",
      issue: "Area Wide Outage",
      priority: "CRITICAL",
      status: "OPEN",
    },
  });

  // 1. First event: creates a new incident
  const event1 = await incidentService.deduplicateAndLinkMonitoringEvent({
    popId: pop.id,
    severity: "DISASTER",
    problemName: "BGP Session Down",
  });

  assert.equal(event1.deduplicated, false);
  assert.ok(event1.incidentId);

  // 2. Second event for the same POP while first incident is active: must deduplicate
  const event2 = await incidentService.deduplicateAndLinkMonitoringEvent({
    popId: pop.id,
    severity: "HIGH",
    problemName: "High Packet Loss on Trunk Link",
  });

  assert.equal(event2.deduplicated, true);
  assert.equal(
    event2.incidentId,
    event1.incidentId,
    "Second alert must link to the existing active incident",
  );

  // Link ticket to incident
  await prisma.incident.update({
    where: { id: event1.incidentId },
    data: { ticket_id: ticket.id },
  });

  // Resolve incident
  await incidentService.resolveIncident({
    incidentId: event1.incidentId,
    resolutionSummary: "Transit link rerouted and BGP session restored",
  });

  // Verify ticket was automatically updated to RESOLVED via incident resolution
  const updatedTicket = await prisma.ticket.findUnique({ where: { id: ticket.id } });
  assert.equal(updatedTicket?.status, "RESOLVED");

  // Cleanup
  await prisma.incident.delete({ where: { id: event1.incidentId } });
  await prisma.ticket.delete({ where: { id: ticket.id } });
  await prisma.pop.delete({ where: { id: pop.id } });
});
