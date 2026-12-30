# Initial schema notes

The initial migration covers facilities/departments, identity and roles, practitioners, patients/guardians/allergies, appointments, encounters, observations, diagnoses, clinical documents, medicine catalog, suppliers, batch-level inventory, purchases, prescriptions, pharmacy sales, stock movements, service billing, payments, lab orders/results, audit events and backup runs.

Before production:
1. Add and test migration tooling (Alembic) and split this baseline into versioned migrations.
2. Add database constraints/triggers or carefully tested application transaction logic to prevent negative stock and prevent posting expired batches.
3. Implement immutable posted invoices and reversal workflows.
4. Add consent records, vaccination schedules, growth chart reference datasets and pediatric clinical validation.
5. Add row-level facility scoping before any multi-facility deployment.
6. Review GST invoice rules, drug sale records and applicable pharmacy requirements with qualified local professionals.
7. Test concurrency, backup restoration, audit completeness and data export.
