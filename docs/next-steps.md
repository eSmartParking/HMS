# Next implementation steps

1. Confirm clinic identity, doctor/practitioner details, appointment workflow and invoice formats.
2. Add Alembic migrations and SQLAlchemy models matching the schema.
3. Implement secure local login, password hashing, session management and permission checks.
4. Implement patient registration and guardian linking, then appointment and encounter workflows.
5. Implement vitals with explicit units, clinical notes, diagnoses and clinician-signed prescriptions.
6. Implement pharmacy purchase posting, batch stock ledger, FEFO batch suggestion, dispensing and returns.
7. Add invoice numbering, payment allocation, receipt printing and reconciliation.
8. Add pediatric growth-chart reference data and vaccination schedules after clinician review.
9. Add encrypted backup automation and perform restore drills.
10. Run clinical, pharmacy, privacy, security and user acceptance reviews before real patient data is entered.

The SQL initialization script runs only when PostgreSQL creates a fresh data volume. For subsequent schema changes, use versioned Alembic migrations; do not edit the original initialization script after live data exists.
