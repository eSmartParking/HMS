r"""List, approve or deactivate clinics. Run from the backend folder:

    ..\.venv\Scripts\python.exe manage_clinics.py list
    ..\.venv\Scripts\python.exe manage_clinics.py approve <clinic-code>
    ..\.venv\Scripts\python.exe manage_clinics.py deactivate <clinic-code>

Uses DATABASE_URL when set, otherwise the local SQLite database.
"""

import argparse
import sys

from app.database import SessionLocal
from app.models import AuditEvent, Clinic, User


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("action", choices=["list", "approve", "deactivate"])
    parser.add_argument("code", nargs="?", help="Clinic code (for approve and deactivate)")
    args = parser.parse_args()

    db = SessionLocal()
    try:
        if args.action == "list":
            for clinic in db.query(Clinic).order_by(Clinic.code).all():
                logins = ", ".join(u.username for u in db.query(User).filter(User.clinic_id == clinic.id).all())
                print(f"{'ACTIVE ' if clinic.is_active else 'PENDING'}  {clinic.code}  |  {clinic.name}  |  {logins}")
            return
        if not args.code:
            sys.exit("Refused: a clinic code is required")
        clinic = db.query(Clinic).filter(Clinic.code == args.code.strip().lower()).first()
        if not clinic:
            sys.exit("Refused: clinic not found")
        active = args.action == "approve"
        if clinic.is_active == active:
            print(f"{clinic.code} is already {'active' if active else 'inactive'}.")
            return
        clinic.is_active = active
        db.add(AuditEvent(clinic_id=clinic.id, actor="platform", event_type="update", entity_type="clinic",
                          entity_id=clinic.id, details="Clinic approved" if active else "Clinic deactivated"))
        db.commit()
        print(f"{clinic.code} is now {'active' if active else 'inactive'}.")
    finally:
        db.close()


if __name__ == "__main__":
    main()
