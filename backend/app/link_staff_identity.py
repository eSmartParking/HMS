"""Link one existing staff user to a Supabase Auth user so email OTP login is accepted.

Usage (from the backend folder):
    python link_staff_identity.py --clinic samsitha-clinic --username admin --supabase-user-id <UUID>

The UUID is the "User UID" shown in Supabase > Authentication > Users.
Uses DATABASE_URL when set, otherwise the local SQLite database.
"""

import argparse
import sys
from uuid import UUID

from app.database import Base, SessionLocal, engine
from app.models import Clinic, StaffIdentity, User


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--clinic", required=True, help="Clinic code, e.g. samsitha-clinic")
    parser.add_argument("--username", required=True, help="Existing staff username in that clinic")
    parser.add_argument("--supabase-user-id", required=True, help="Supabase Auth user UUID")
    args = parser.parse_args()

    try:
        subject = str(UUID(args.supabase_user_id))
    except ValueError:
        sys.exit("Refused: --supabase-user-id is not a valid UUID")

    Base.metadata.create_all(bind=engine, tables=[StaffIdentity.__table__])
    db = SessionLocal()
    try:
        clinic = db.query(Clinic).filter(Clinic.code == args.clinic.lower(), Clinic.is_active == True).first()
        if not clinic:
            sys.exit("Refused: active clinic not found")
        user = db.query(User).filter(User.clinic_id == clinic.id, User.username == args.username.lower()).first()
        if not user or not user.is_active:
            sys.exit("Refused: active staff user not found in that clinic")
        by_subject = db.get(StaffIdentity, subject)
        by_user = db.query(StaffIdentity).filter(StaffIdentity.user_id == user.id).first()
        if by_subject and by_subject.user_id == user.id:
            print("Already linked.")
            return
        if by_subject or by_user:
            sys.exit("Refused: this Supabase user or staff user is already linked to another account")
        db.add(StaffIdentity(supabase_user_id=subject, user_id=user.id))
        db.commit()
        print(f"Linked {clinic.code}/{user.username} ({user.role}) to Supabase user {subject}.")
    finally:
        db.close()


if __name__ == "__main__":
    main()
