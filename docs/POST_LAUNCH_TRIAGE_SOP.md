# Alpha Network ISP — Post-Launch Triage SOP

**Platform:** Ubuntu 24.04 LTS · **Use:** production on-call · **Priority:** preserve subscriber service and payment evidence.

## First response and safety

1. Acknowledge the alert, record UTC time, incident owner, affected POP/services and customer impact. Open or update the incident ticket.
2. Run the read-only health report from the repository root on the application host:

   ```bash
   npx tsx backend/scripts/live-incident-triage.ts
   npx tsx backend/scripts/live-incident-triage.ts --json
   ```

   Exit status is `0` (HEALTHY), `1` (DEGRADED), or `2` (CRITICAL). The JSON report has `schemaVersion`, `generatedAt`, `overall`, and `checks`. The Zabbix age is the latest ingested alert event, not a webhook heartbeat. Never paste secrets or customer data into tickets or chat.
3. Use read-only checks first. Do not restart shared services, replay a payment callback, change a RADIUS secret, acknowledge/resolve alerts, or run a CoA/PoD until the incident lead has confirmed scope and approved the action. Preserve logs, provider transaction IDs and timestamps for finance.

## Hypercare cadence (first 24 hours)

| Window | Cadence | Required checks / evidence |
| --- | --- | --- |
| T+0–4h | Every 15 minutes; continuous alert monitoring | Run the CLI, verify API/worker/FreeRADIUS/PostgreSQL/Redis status, queue age, active incidents, payment reconciliation count, optical LOS, and a small set of approved subscriber sessions. Record report output and anomalies. |
| T+4–12h | Every 30 minutes; continuous alert monitoring | Repeat health and payment/queue checks; compare latency, stale leases, session counts, unacknowledged alarms, and MFS settlement records against the previous check. Confirm on-call and escalation coverage at each handover. |
| T+12–24h | Hourly; continuous alert monitoring | Run the CLI hourly and after any incident or deployment. Reconcile unresolved payment intents and incidents with named owners; verify no trigger, queue, NAS-secret, or webhook-recency regressions. Complete a written 24-hour handover and obtain the incident lead's sign-off. |

Any CRITICAL result, subscriber-wide outage, suspected duplicate/incorrect financial allocation, disabled tax trigger, or unexplained payment capture is a SEV-1 escalation regardless of cadence.

## Ubuntu 24.04 service checks

Run commands on the service host with an account authorized for the relevant logs. Do not restart a service solely because it reports degraded.

```bash
date -u
hostnamectl
uptime
df -h
free -h
sudo systemctl --no-pager --full status postgresql redis-server freeradius
sudo journalctl -u postgresql --since "15 minutes ago" --no-pager
sudo journalctl -u redis-server --since "15 minutes ago" --no-pager
sudo journalctl -u freeradius --since "15 minutes ago" --no-pager
```

For PM2-managed API and worker processes:

```bash
pm2 status
pm2 logs alpha-network-api --lines 100 --nostream
pm2 logs alpha-network-worker --lines 100 --nostream
pm2 describe alpha-network-api
```

Use the actual configured PM2 process names if they differ. Check the deployment's standard log destination if PM2 names are unknown. Avoid dumping `.env` or process environments into terminal recordings.

Database lock/activity snapshot:

```bash
sudo -u postgres psql -X -c "SELECT datname, state, count(*) FROM pg_stat_activity GROUP BY datname, state ORDER BY datname, state;"
sudo -u postgres psql -X -c "SELECT datname, pid, now() - query_start AS age, wait_event_type, wait_event, left(query, 160) AS query FROM pg_stat_activity WHERE state = 'active' AND query_start < now() - interval '5 seconds' ORDER BY query_start;"
```

Redis queue/cache snapshot (for a local Redis instance):

```bash
redis-cli PING
redis-cli INFO memory
redis-cli INFO stats
```

Do not flush Redis or delete keys as an incident response shortcut.

## Severity playbooks

### SEV-1 — broad outage, financial integrity risk, or critical safety guard failure

**Examples:** multiple POPs offline; database unavailable; tax immutability trigger missing/disabled; payment captured but unresolved; duplicate invoice/wallet allocation; active CRITICAL/DISASTER incident with broad impact.

1. Page the incident commander, NOC lead, backend/on-call engineer and Billing/Finance. Stop risky rollout or payment retry activity through the approved change/incident procedure.
2. Capture report and core service evidence:

   ```bash
   npx tsx backend/scripts/live-incident-triage.ts --json
   pm2 status
   sudo systemctl --no-pager --full status postgresql redis-server freeradius
   sudo journalctl -u postgresql -u redis-server -u freeradius --since "30 minutes ago" --no-pager
   ```

3. If a NAS/session disconnect is required to contain an approved incident, confirm the exact subscriber and NAS first. Send only from an authorized management host; use a read prompt to avoid shell-history exposure. `radclient` necessarily receives its shared secret as an argument, so run on a trusted host and avoid terminal/process auditing that would expose it:

   ```bash
   read -r -p "NAS management IP: " NAS_MGMT_IP
   read -r -p "RADIUS username: " RADIUS_USER
   read -r -p "Accounting session ID: " RADIUS_SESSION_ID
   read -r -s -p "NAS RADIUS shared secret: " RADIUS_SECRET; printf '\n'
   printf 'User-Name = "%s"\nAcct-Session-Id = "%s"\n' "$RADIUS_USER" "$RADIUS_SESSION_ID" \
     | radclient -x -r 1 -t 3 "$NAS_MGMT_IP:3799" disconnect "$RADIUS_SECRET"
   unset RADIUS_SECRET
   ```

   A Disconnect/PoD is disruptive. Require incident-lead approval, use the device-specific secret, and record the result. Never use a global or guessed secret.
4. Do not manually mark payment intents paid/refunded or disable immutability triggers. Preserve provider references and escalate reconciliation to Billing/Finance plus the payment integration owner.

### SEV-2 — material but contained degradation

**Examples:** one POP or service cohort degraded; provisioning backlog or stale leases; Redis evictions; repeated NAS CoA failures; MFS reconciliation queue growing without confirmed duplicate allocation.

1. NOC identifies the affected POP/NAS/subscriber cohort; backend engineer checks API and worker separately; Support communicates only confirmed customer impact.
2. Run:

   ```bash
   npx tsx backend/scripts/live-incident-triage.ts
   pm2 logs alpha-network-api --lines 100 --nostream
   pm2 logs alpha-network-worker --lines 100 --nostream
   sudo journalctl -u freeradius --since "30 minutes ago" --no-pager
   ```

3. For an approved single-session CoA rate refresh, verify NAS IP, username and device secret, then issue only the authorized attribute update:

   ```bash
   read -r -p "NAS management IP: " NAS_MGMT_IP
   read -r -p "RADIUS username: " RADIUS_USER
   read -r -p "MikroTik rate limit (for example 20M/20M): " RATE_LIMIT
   read -r -s -p "NAS RADIUS shared secret: " RADIUS_SECRET; printf '\n'
   printf 'User-Name = "%s"\nMikrotik-Rate-Limit = "%s"\n' "$RADIUS_USER" "$RATE_LIMIT" \
     | radclient -x -r 1 -t 3 "$NAS_MGMT_IP:3799" coa "$RADIUS_SECRET"
   unset RADIUS_SECRET
   ```

   `radclient` may require the MikroTik dictionary to be installed/configured. If the device rejects CoA, stop and use the standard provisioning workflow; do not retry blindly.
4. Re-run the CLI after the approved remediation and record before/after counts, owner, and next update time.

### SEV-3 — isolated fault or investigation

**Examples:** single subscriber authentication issue; one stale/noncritical alert; intermittent telemetry gap with service still available.

1. Support verifies subscriber identity using approved internal tools; NOC checks the related NAS/OLT/POP and current alarms.
2. Gather targeted, time-bounded evidence:

   ```bash
   npx tsx backend/scripts/live-incident-triage.ts
   sudo journalctl -u freeradius --since "10 minutes ago" --no-pager
   pm2 logs alpha-network-api --lines 50 --nostream
   ```

3. Do not issue CoA/PoD unless the standard workflow or incident lead approves it. Create a ticket with impact, timestamps, checks performed and next owner; avoid logging passwords, full BIN/TIN, payment credentials, or unnecessary personal data.

## RADIUS operational notes

- FreeRADIUS config validation (read-only):

  ```bash
  sudo freeradius -XC
  ```

- Check service and listener status before investigating a NAS:

  ```bash
  sudo systemctl is-active freeradius
  sudo ss -lunp | grep -E ':(1812|1813|3799)\b'
  ```

- Authentication/accounting use UDP 1812/1813; MikroTik CoA/Disconnect commonly uses UDP 3799. Confirm the configured ports and firewall rules for this deployment. `radclient` is an active packet operation; never use it as a generic health probe.
- Never print RADIUS secrets, decrypt database secret columns for display, or bypass per-device secret lookup.

## Daily handover checklists

### NOC Engineers

- [ ] Active CRITICAL/DISASTER incidents, affected POPs, service impact and named incident owner.
- [ ] Current optical LOS / approximately -32 dBm alarms and acknowledgment/ticket status.
- [ ] Zabbix last-ingested event time and whether there is an independent heartbeat monitor.
- [ ] OLT/NAS reachability and WireGuard management-path anomalies; do not include credentials.
- [ ] Provisioning pending/stale/failed/blocked counts and any approved CoA/PoD action with outcome.
- [ ] Next checks, escalation trigger and next update time.

### Support Agents

- [ ] Subscriber-impact summary, affected services and confirmed customer communications.
- [ ] Open tickets linked to incidents; avoid promising restoration times not confirmed by NOC.
- [ ] Authentication/session issues grouped by POP/NAS for NOC escalation.
- [ ] Sensitive customer/payment information kept in approved systems only.

### Billing / Finance

- [ ] `NEEDS_RECONCILIATION` and `REFUND_PENDING` payment intents with provider reference, age, amount and assigned owner.
- [ ] Provider settlement/webhook discrepancies; verify with provider records before any resolution.
- [ ] Invoice sequence/credit-note or immutability-trigger anomalies escalated immediately.
- [ ] Confirm no payment funds both an invoice and reseller wallet; record reconciliations and approvals.

### Reseller Admins

- [ ] Reseller wallet balance and approved top-ups/transfers reconciled to source payment references.
- [ ] Customer activation/suspension and package changes checked per service, not by customer-wide assumptions.
- [ ] Open reseller-raised outages or payment disputes linked to Support/NOC ticket IDs.
- [ ] No manual balance edits, duplicate payment retries, or sharing of NAS/payment credentials.

## Closeout

Before handing over or closing an incident, record the UTC timeline, customer and POP impact, evidence location, verified root cause (or state that it remains unknown), approved changes, payment/provider reconciliation status, follow-up owner, and next review time. Confirm service recovery from independent signals; a green single health report alone is not proof of end-to-end subscriber recovery.
