# Architecture decisions

## Deployment topology
A dedicated local server hosts the web application, API and PostgreSQL. Doctor and pharmacy desktops connect over wired Gigabit Ethernet using a browser. The router/switch provides LAN connectivity; internet access is optional and is not on the critical path for consultations, prescriptions, dispensing or billing.

## Application shape
Use a modular monolith. Keep domain boundaries in the backend (`identity`, `patients`, `clinical`, `pharmacy`, `billing`, `inventory`, `laboratory`, `reporting`, `audit`). This is simpler to deploy and maintain for 2–3 users than microservices while preserving future expansion paths.

## Data ownership
- Patient identity is separate from encounters. A patient can have many encounters over time.
- Encounter records are tied to a department and attending practitioner, allowing future specialties.
- Prescriptions are clinical orders; pharmacy dispensing is a separate operational event and must not silently change the signed prescription.
- Pharmacy stock is batch-based. Every receipt, sale, return, adjustment or expiry write-off creates a stock movement.
- Invoices and posted financial transactions are not hard-deleted; corrections use void/reversal records with audit trails.
- Clinical and financial changes record actor, timestamp and reason where appropriate.

## Offline-first constraints
- Bundle frontend assets locally; no CDN fonts/scripts.
- Install container images and dependencies before taking the server offline.
- Use local DNS or a fixed server IP. A local hostname is optional.
- No cloud-only authentication, license check, messaging or API dependency in the core workflow.
- Backups are encrypted and copied to removable media. Optional off-site backup can run only when internet is available.

## Security baseline
TLS on the LAN, unique accounts, least-privilege roles, strong password hashing, session expiry, CSRF protection where cookie auth is used, audit events, encrypted backups, firewall rules and tested restore procedures. Do not store passwords, access tokens or encryption keys in source control.

## Clinical safety
Dosage calculations are decision-support only. The treating clinician must review and approve every prescription. Store units explicitly; validate weight, age, dose limits, route, frequency and allergy warnings against clinician-approved rules. Never infer a dose from an unverified formula.
