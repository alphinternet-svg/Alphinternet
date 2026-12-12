# Alpha Network ISP — Role-Wise Operations Handover

## Purpose and shift handover record

Use this checklist at every morning/evening shift change and whenever an incident changes owner. Complete the English and Bangla items together; record only verified facts and approved next steps.

প্রতিটি সকাল/সন্ধ্যার শিফট পরিবর্তনে এবং কোনো ঘটনার দায়িত্ব বদলালে এই চেকলিস্ট পূরণ করুন। ইংরেজি ও বাংলা নির্দেশনা একসঙ্গে অনুসরণ করুন; কেবল যাচাইকৃত তথ্য এবং অনুমোদিত পরবর্তী পদক্ষেপ লিখুন।

- [ ] **EN:** Record date/time with timezone, outgoing/incoming owner, current incident/ticket IDs, severity, affected POP/services/customers, last verified state, next action, and due time.
  **বাংলা:** তারিখ/সময় ও টাইমজোন, বিদায়ী/নতুন দায়িত্বপ্রাপ্ত ব্যক্তি, incident/ticket ID, severity, প্রভাবিত POP/service/customer, সর্বশেষ যাচাইকৃত অবস্থা, পরবর্তী কাজ এবং সময়সীমা লিখুন।
- [ ] **EN:** Confirm the incoming owner has accepted each open task and knows the escalation contact. Keep credentials, shared secrets, payment credentials, and full customer identity data out of handover notes.
  **বাংলা:** নতুন দায়িত্বপ্রাপ্ত ব্যক্তি প্রতিটি খোলা কাজ গ্রহণ করেছেন এবং escalation contact জানেন—নিশ্চিত করুন। handover note-এ credential, shared secret, payment credential বা সম্পূর্ণ customer identity তথ্য লিখবেন না।

## 1. NOC Engineer — Network Operations Center

### Morning and evening checks

- [ ] **EN:** Check every production WireGuard POP tunnel: expected interface/peer is present, latest handshake is current, allowed route is correct, and the tunnel is not flapping. Record affected POPs and the last successful handshake time.
  **বাংলা:** প্রতিটি production WireGuard POP tunnel পরীক্ষা করুন: নির্ধারিত interface/peer আছে কি না, সর্বশেষ handshake সাম্প্রতিক কি না, route সঠিক কি না এবং tunnel বারবার disconnect হচ্ছে কি না। প্রভাবিত POP এবং সর্বশেষ সফল handshake-এর সময় লিখুন।
- [ ] **EN:** Check each MikroTik NAS online/reachable state and its approved WireGuard management path. Compare against the expected device inventory; investigate missing, duplicate, or unexpected NAS devices.
  **বাংলা:** প্রতিটি MikroTik NAS online/reachable কি না এবং অনুমোদিত WireGuard management path দিয়ে পৌঁছানো যায় কি না পরীক্ষা করুন। নির্ধারিত device inventory-এর সঙ্গে মিলিয়ে missing, duplicate বা অচেনা NAS তদন্ত করুন।
- [ ] **EN:** Review fresh OLT/ONU optical readings and their timestamps. Treat RX power at or below **-27 dBm** as a warning; at or below **-32 dBm** as LOS/critical and escalate immediately. Confirm the affected ONU and topology before dispatch.
  **বাংলা:** সাম্প্রতিক OLT/ONU optical reading এবং timestamp দেখুন। RX power **-27 dBm বা তার কম** হলে warning; **-32 dBm বা তার কম** হলে LOS/critical ধরে সঙ্গে সঙ্গে escalate করুন। Field dispatch-এর আগে ONU এবং topology নিশ্চিত করুন।
- [ ] **EN:** Review `ProvisioningTask` counts for `PENDING`, stale `RUNNING` leases/heartbeats, `FAILED`, and `BLOCKED`. Identify oldest task, POP/service impact, and owner; do not replay a task manually.
  **বাংলা:** `ProvisioningTask`-এর `PENDING`, stale `RUNNING` lease/heartbeat, `FAILED` এবং `BLOCKED` সংখ্যা দেখুন। সবচেয়ে পুরোনো task, POP/service-এর প্রভাব এবং দায়িত্বপ্রাপ্ত ব্যক্তি চিহ্নিত করুন; হাতে task replay করবেন না।
- [ ] **EN:** Handover open incidents with scope, customer impact, observed evidence, actions already approved, and next update time. Recheck after any maintenance or remediation.
  **বাংলা:** খোলা incident-এর scope, customer impact, পর্যবেক্ষিত evidence, ইতিমধ্যে অনুমোদিত কাজ এবং পরবর্তী update-এর সময় handover করুন। maintenance বা remediation-এর পরে আবার যাচাই করুন।

### NOC hard rules

- [ ] **EN:** Use only approved WireGuard management IPv4 CIDRs (the authorized `10.255.x.x` management ranges). Do not connect to a public/unapproved OLT address or widen an allowlist to make a connection work.
  **বাংলা:** কেবল অনুমোদিত WireGuard management IPv4 CIDR (`10.255.x.x`-এর অনুমোদিত management range) ব্যবহার করুন। public/unapproved OLT address-এ সংযোগ করবেন না বা সংযোগ চালু করতে allowlist বড় করবেন না।
- [ ] **EN:** Verify the OLT's configured **SHA256 host-key pin** before SSH access. A changed/missing pin is a security incident: stop, preserve evidence, and escalate; never disable host-key verification.
  **বাংলা:** SSH করার আগে OLT-এর configured **SHA256 host-key pin** যাচাই করুন। pin পরিবর্তিত/অনুপস্থিত হলে security incident হিসেবে কাজ থামান, evidence সংরক্ষণ করুন এবং escalate করুন; host-key verification বন্ধ করবেন না।
- [ ] **EN:** Package changes must target the exact service/subscriber and write subscriber-scoped RADIUS attributes. Never mutate a shared `RadiusProfile` row for an individual package change.
  **বাংলা:** Package change অবশ্যই নির্দিষ্ট service/subscriber-এ করতে হবে এবং subscriber-scoped RADIUS attribute ব্যবহার করতে হবে। একজন subscriber-এর package বদলাতে shared `RadiusProfile` row পরিবর্তন করবেন না।
- [ ] **EN:** CoA/PoD refresh must target the resolved NAS device and use that device's configured secret. Confirm subscriber/session identity and approval first; never use a global, blank, guessed, or different NAS secret.
  **বাংলা:** CoA/PoD refresh-এ নির্দিষ্ট NAS device resolve করে সেই device-এর configured secret ব্যবহার করুন। আগে subscriber/session পরিচয় এবং approval নিশ্চিত করুন; global, blank, অনুমান করা বা অন্য NAS-এর secret ব্যবহার করবেন না।

## 2. Support Agent and Field Coordination

### Ticket triage and dispatch

- [ ] **EN:** Confirm the caller/account, exact `CustomerService` record, lifecycle status, package, POP, and recent billing/payment state. Check whether service is active, in grace, suspended, or terminated in the system; do not infer status from a payment screenshot.
  **বাংলা:** গ্রাহক/account, নির্দিষ্ট `CustomerService` record, lifecycle status, package, POP এবং সাম্প্রতিক billing/payment অবস্থা নিশ্চিত করুন। সিস্টেমে service active, grace, suspended বা terminated কি না দেখুন; payment screenshot দেখে status ধরে নেবেন না।
- [ ] **EN:** For FTTH tickets, check the latest live ONU optical power and reading time, then confirm the ONU serial, OLT, PON port, and topology against the service record.
  **বাংলা:** FTTH ticket হলে সর্বশেষ live ONU optical power ও reading time দেখুন; service record-এর সঙ্গে ONU serial, OLT, PON port এবং topology মিলিয়ে নিন।
- [ ] **EN:** Verify the active PPPoE session in the approved RADIUS/session view or support tool. Record whether the session exists and its NAS/session reference; do not expose credentials in the ticket.
  **বাংলা:** অনুমোদিত RADIUS/session view বা support tool-এ active PPPoE session যাচাই করুন। session আছে কি না এবং NAS/session reference লিখুন; ticket-এ credential প্রকাশ করবেন না।
- [ ] **EN:** Create and assign `FieldJob` against the specific ticket, service, location, and fault scope. Include safe access instructions, required skill, and a customer contact window.
  **বাংলা:** নির্দিষ্ট ticket, service, location এবং fault scope অনুযায়ী `FieldJob` তৈরি ও assign করুন। নিরাপদ access instruction, প্রয়োজনীয় skill এবং customer contact window দিন।
- [ ] **EN:** Create `MaterialRequest` for the named technician and job, with item, quantity, and reason. Confirm approval and stock availability before promising materials or dispatch.
  **বাংলা:** নির্দিষ্ট technician ও job-এর জন্য item, quantity এবং কারণসহ `MaterialRequest` তৈরি করুন। materials বা dispatch নিশ্চিত করার আগে approval ও stock availability যাচাই করুন।
- [ ] **EN:** On completion, capture test result, work performed, used/returned materials, customer confirmation, and any follow-up owner in the ticket.
  **বাংলা:** কাজ শেষে test result, করা কাজ, ব্যবহৃত/ফেরত materials, customer confirmation এবং follow-up owner ticket-এ লিখুন।

### Support and field hard rules

- [ ] **EN:** On multi-service accounts, select and repeat-confirm the exact `customerServiceId` before package, payment, suspension, or troubleshooting actions. Do not apply a customer-wide change when one service is affected.
  **বাংলা:** একাধিক service-যুক্ত account-এ package, payment, suspension বা troubleshooting-এর আগে সঠিক `customerServiceId` নির্বাচন করে আবার নিশ্চিত করুন। একটি service আক্রান্ত হলে পুরো customer account-এ change দেবেন না।
- [ ] **EN:** Before irreversible ONU deprovisioning/replacement, independently match the ONU serial and immutable task target (OLT, PON port, ONU index) to the live customer/service. Stop if serial, owner, or topology differs.
  **বাংলা:** ONU deprovisioning/replacement-এর মতো অপরিবর্তনীয় কাজের আগে ONU serial এবং immutable task target (OLT, PON port, ONU index) live customer/service-এর সঙ্গে আলাদাভাবে মিলিয়ে নিন। serial, owner বা topology না মিললে কাজ থামান।
- [ ] **EN:** Do not promise restoration or credit until the owning team confirms the technical state and the authorized billing decision.
  **বাংলা:** দায়িত্বপ্রাপ্ত team technical অবস্থা এবং অনুমোদিত billing সিদ্ধান্ত নিশ্চিত না করা পর্যন্ত restoration বা credit-এর প্রতিশ্রুতি দেবেন না।

## 3. Billing and Finance Team

### Daily billing and payment review

- [ ] **EN:** Review each `DRAFT` invoice before issuance: customer/buyer snapshot, TIN/BIN and address, service and billing period, line items, discount, tax calculation, payable total, and due date. Resolve discrepancies while still draft.
  **বাংলা:** `DRAFT` invoice issue করার আগে customer/buyer snapshot, TIN/BIN ও ঠিকানা, service ও billing period, line item, discount, tax calculation, payable total এবং due date যাচাই করুন। discrepancy থাকলে draft অবস্থাতেই ঠিক করুন।
- [ ] **EN:** Review `NEEDS_RECONCILIATION` and `REFUND_PENDING` payment intents by age, provider, amount, gateway transaction/payment reference, invoice, and assigned owner.
  **বাংলা:** `NEEDS_RECONCILIATION` ও `REFUND_PENDING` payment intent বয়স, provider, amount, gateway transaction/payment reference, invoice এবং দায়িত্বপ্রাপ্ত ব্যক্তি অনুযায়ী পর্যালোচনা করুন।
- [ ] **EN:** Verify bKash, Nagad, or SSLCommerz outcomes server-to-server using the approved provider verification/reconciliation path. Match provider status, amount, currency, transaction ID, and intended invoice before an authorized resolution.
  **বাংলা:** অনুমোদিত provider verification/reconciliation পথ দিয়ে bKash, Nagad বা SSLCommerz-এর ফলাফল server-to-server যাচাই করুন। অনুমোদিত resolution-এর আগে provider status, amount, currency, transaction ID এবং সংশ্লিষ্ট invoice মিলিয়ে নিন।
- [ ] **EN:** Review upcoming grace-period cutoffs and suspension/reconnection work. Confirm the underlying invoice balance and settled payment evidence before customer-impacting action; escalate an unexpected suspension or reactivation.
  **বাংলা:** আসন্ন grace-period cutoff এবং suspension/reconnection কাজ দেখুন। customer-impacting action-এর আগে invoice balance ও settled payment evidence নিশ্চিত করুন; অপ্রত্যাশিত suspension বা reactivation হলে escalate করুন।
- [ ] **EN:** Handover each unresolved payment with provider reference, last verified time, evidence location, action already taken, and next owner/deadline. Never put full payment credentials in the handover.
  **বাংলা:** প্রতিটি unresolved payment-এর provider reference, সর্বশেষ যাচাইয়ের সময়, evidence-এর অবস্থান, নেওয়া পদক্ষেপ এবং পরবর্তী owner/deadline handover করুন। handover-এ সম্পূর্ণ payment credential দেবেন না।

### Billing and finance hard rules

- [ ] **EN:** Issued Mushak-6.3 invoices are immutable. Correct an issued invoice only through the authorized Credit Note and re-issuance workflow; never edit the issued invoice or bypass its database trigger.
  **বাংলা:** issue করা Mushak-6.3 invoice অপরিবর্তনীয়। authorized Credit Note ও re-issuance workflow দিয়েই সংশোধন করুন; issued invoice edit করবেন না বা database trigger এড়িয়ে যাবেন না।
- [ ] **EN:** Never manually override a `PaymentIntent` status in the database or mark an intent paid/refunded based on a screenshot, customer claim, or client-supplied callback. Use the authorized server-to-server verification and reconciliation process.
  **বাংলা:** database-এ `PaymentIntent` status হাতে override করবেন না বা screenshot, customer claim কিংবা client-supplied callback দেখে paid/refunded করবেন না। অনুমোদিত server-to-server verification ও reconciliation প্রক্রিয়া ব্যবহার করুন।
- [ ] **EN:** Preserve provider evidence and audit trail for every resolution or refund. Escalate suspected duplicate capture, mismatch, or missing provider confirmation immediately.
  **বাংলা:** প্রতিটি resolution বা refund-এর provider evidence ও audit trail সংরক্ষণ করুন। duplicate capture, mismatch বা provider confirmation না থাকলে সঙ্গে সঙ্গে escalate করুন।

## 4. Reseller Admin — Partner Portal

### Wallet and subscriber service checks

- [ ] **EN:** Before wallet-funded activity, confirm the source payment is settled by the provider, belongs to the correct reseller/customer, and has not already been allocated. Match the wallet ledger entry, amount, reference, and resulting balance.
  **বাংলা:** wallet-funded কাজের আগে provider payment settled কি না, সঠিক reseller/customer-এর কি না এবং আগে allocate হয়েছে কি না নিশ্চিত করুন। wallet ledger entry, amount, reference এবং পরবর্তী balance মিলিয়ে নিন।
- [ ] **EN:** For subscriber activation/renewal, verify the selected customer service and package, server-calculated cycle/price, and prorated wholesale cost. Confirm expiry is anchored to `max(now, oldExpiry)` so an expired service receives no retroactive free days.
  **বাংলা:** subscriber activation/renewal-এ নির্বাচিত customer service ও package, server-calculated cycle/price এবং prorated wholesale cost যাচাই করুন। expiry `max(now, oldExpiry)` থেকে গণনা হচ্ছে কি না নিশ্চিত করুন, যাতে মেয়াদোত্তীর্ণ service-এ অতীতের জন্য বিনামূল্যের দিন যোগ না হয়।
- [ ] **EN:** Review sub-reseller ledger transfers, fees/credits, available balance, references, and approvals. Resolve differences with Finance; do not make an informal balance adjustment.
  **বাংলা:** sub-reseller ledger transfer, fee/credit, available balance, reference এবং approval পর্যালোচনা করুন। পার্থক্য Finance-এর সঙ্গে সমাধান করুন; অনানুষ্ঠানিক balance adjustment করবেন না।
- [ ] **EN:** For paid-but-not-active subscribers, hand the exact service and payment reference to Billing/Finance and NOC/Provisioning; track one owner and a next-update time.
  **বাংলা:** payment সম্পন্ন হলেও subscriber active না হলে সঠিক service ও payment reference Billing/Finance এবং NOC/Provisioning-কে দিন; একজন owner ও পরবর্তী update-এর সময় নির্ধারণ করুন।

### Reseller hard rules

- [ ] **EN:** A payment has one purpose. A payment settled/allocated to an invoice cannot also credit a reseller wallet. Verify the payment reference and ledger before retrying or funding.
  **বাংলা:** একটি payment-এর একটিই উদ্দেশ্য। invoice-এ settled/allocated payment দিয়ে reseller wallet-এ আবার credit করা যাবে না। retry বা funding-এর আগে payment reference ও ledger যাচাই করুন।
- [ ] **EN:** Do not ask staff to bypass allocation checks, create duplicate top-ups, or change balances outside the approved wallet workflow.
  **বাংলা:** allocation check এড়িয়ে যেতে, duplicate top-up করতে বা অনুমোদিত wallet workflow-এর বাইরে balance বদলাতে staff-কে বলবেন না।

## 5. Cross-Team Escalation Matrix

| Area / ঘটনা | Primary owner / প্রাথমিক দায়িত্ব | Escalation path / escalation ধাপ | Handover evidence / প্রয়োজনীয় তথ্য |
| --- | --- | --- | --- |
| **Area outage / LOS** — POP outage or ONU RX at/below -32 dBm | **NOC Engineer / NOC Lead** | Page NOC Lead and Network/OLT on-call; involve Field Coordination for verified site work and Support for customer updates. Multi-POP impact or safety/security concern: incident commander immediately. | Affected POP/OLT/PON, ONU serial, reading/time, tunnel/NAS status, incident ID, customer scope. |
| **Paid-but-Offline CoA** — payment confirmed, service still offline | **NOC/RADIUS on-call** with Billing verification | Billing/Finance confirms settled provider payment and invoice; NOC verifies exact service/session and dispatches device-bound CoA/PoD if approved; escalate failed dispatch to RADIUS/Backend owner. | `customerServiceId`, provider transaction reference, NAS/session identity, CoA result, provisioning task state. |
| **Mushak-6.3 invoice error** | **Billing/Finance Lead** | Stop further issuance for the affected case; escalate tax treatment/sequence issue to Tax owner and Backend Billing owner. Issued document correction only through authorized Credit Note workflow. | Invoice number/profile/fiscal year, affected totals, draft vs issued state, evidence and approval; no buyer secrets. |
| **Reseller Wallet Activation Failure** | **Reseller Operations/Admin** | Billing/Finance verifies source payment and single-purpose allocation; Backend Reseller/Wallet owner investigates ledger conflict; NOC/Provisioning joins if entitlement/task is pending after settlement. | Reseller and service reference, payment reference, wallet ledger entry/balance, task status, timestamps and current owner. |

### Escalation handoff rules

- [ ] **EN:** Page the primary owner first and include incident/ticket ID, impact, verified evidence, severity, action requested, and next update time. For a broad outage, financial-integrity risk, or suspected security event, notify the incident commander immediately.
  **বাংলা:** প্রথমে primary owner-কে page করুন এবং incident/ticket ID, impact, যাচাইকৃত evidence, severity, requested action ও পরবর্তী update-এর সময় দিন। বড় outage, financial-integrity ঝুঁকি বা security event সন্দেহ হলে সঙ্গে সঙ্গে incident commander-কে জানান।
- [ ] **EN:** If the primary owner does not acknowledge within the incident SLA, escalate to the role lead/on-call manager; preserve the original owner and timeline in the record.
  **বাংলা:** incident SLA-এর মধ্যে primary owner সাড়া না দিলে role lead/on-call manager-কে escalate করুন; record-এ প্রথম owner এবং timeline সংরক্ষণ করুন।
- [ ] **EN:** Link role handovers to the detailed [Post-Launch Triage SOP](./POST_LAUNCH_TRIAGE_SOP.md) and [Disaster Recovery Runbook](./DISASTER_RECOVERY_RUNBOOK.md) where applicable. Do not copy secrets into either handover or incident channels.
  **বাংলা:** প্রযোজ্য ক্ষেত্রে বিস্তারিত [Post-Launch Triage SOP](./POST_LAUNCH_TRIAGE_SOP.md) এবং [Disaster Recovery Runbook](./DISASTER_RECOVERY_RUNBOOK.md)-এর সঙ্গে handover যুক্ত করুন। handover বা incident channel-এ secret কপি করবেন না।
