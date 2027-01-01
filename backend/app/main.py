import base64
import calendar
import hashlib
import hmac
import json
import os
import secrets
import threading
import time
from datetime import date, datetime, timedelta
from typing import Optional

from fastapi import Depends, FastAPI, HTTPException, Header, Query, Request
from fastapi.exception_handlers import request_validation_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy import func
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from .database import Base, engine, get_db
from .clinic_identity import LEGACY_CODE, LEGACY_SUBDOMAIN, PRIMARY_CODE, PRIMARY_NAME, PRIMARY_SUBDOMAIN
from .models import (
    Appointment, AuditEvent, Department, Encounter, Invoice, LabOrder, LabTest,
    Medicine, Patient, Payment, Practitioner, Prescription, PrescriptionItem,
    Sale, SaleItem, User, Clinic, StaffIdentity, Vaccination,
)
from .supabase_auth import load_config, verified_identity, verified_subject

AUTH_MODE, SECRET, SUPABASE_URL, SUPABASE_ANON_KEY = load_config()
# Demo clinics, demo logins and sample patients are created only when HMS_DEMO_SEED=1.
DEMO_SEED = os.getenv("HMS_DEMO_SEED", "") == "1"
# New clinics wait for approval (manage_clinics.py approve <code>) unless HMS_REQUIRE_APPROVAL=0.
REQUIRE_APPROVAL = os.getenv("HMS_REQUIRE_APPROVAL", "1") != "0"

# Failed sign-ins are counted per username, in memory, for this server process only.
LOGIN_MAX_FAILURES = 5
LOGIN_WINDOW_SECONDS = 15 * 60
_login_failures: dict = {}
_login_lock = threading.Lock()


def login_blocked(key: str) -> bool:
    now = time.monotonic()
    with _login_lock:
        recent = [t for t in _login_failures.get(key, []) if now - t < LOGIN_WINDOW_SECONDS]
        if recent:
            _login_failures[key] = recent
        else:
            _login_failures.pop(key, None)
        return len(recent) >= LOGIN_MAX_FAILURES


def record_login_failure(key: str):
    now = time.monotonic()
    with _login_lock:
        if len(_login_failures) > 10000:
            for name in [k for k, v in _login_failures.items() if now - v[-1] >= LOGIN_WINDOW_SECONDS]:
                del _login_failures[name]
        _login_failures.setdefault(key, []).append(now)


def clear_login_failures(key: str):
    with _login_lock:
        _login_failures.pop(key, None)

Base.metadata.create_all(bind=engine)

app = FastAPI(title="Children's Clinic HMS", version="1.0.0")
# HMS_CORS_ORIGINS: comma-separated sites allowed to call this API, e.g. https://your-app.vercel.app
CORS_ORIGINS = [o.strip().rstrip("/") for o in os.getenv("HMS_CORS_ORIGINS", "*").split(",") if o.strip()] or ["*"]
app.add_middleware(CORSMiddleware, allow_origins=CORS_ORIGINS, allow_methods=["*"], allow_headers=["*"])


@app.exception_handler(RequestValidationError)
async def validation_error_handler(request: Request, exc: RequestValidationError):
    if request.url.path in ("/api/v1/auth/supabase", "/api/v1/auth/register-clinic", "/api/v1/auth/reset-password"):
        return JSONResponse(status_code=422, content={"detail": "Invalid authentication request"})
    return await request_validation_exception_handler(request, exc)


def password_hash(password: str) -> str:
    salt = secrets.token_hex(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), salt.encode(), 100_000).hex()
    return f"pbkdf2_sha256${salt}${digest}"


def verify_password(password: str, stored: str) -> bool:
    try:
        _, salt, digest = stored.split("$", 2)
        candidate = hashlib.pbkdf2_hmac("sha256", password.encode(), salt.encode(), 100_000).hex()
        return hmac.compare_digest(candidate, digest)
    except Exception:
        return False


def make_token(user_id: str, supabase_subject: Optional[str] = None) -> str:
    claims = {"sub": user_id, "exp": (datetime.utcnow() + timedelta(hours=8)).timestamp(), "auth_mode": AUTH_MODE}
    if supabase_subject is not None:
        claims["supabase_subject"] = supabase_subject
    payload = base64.urlsafe_b64encode(json.dumps(claims).encode()).decode().rstrip("=")
    signature = hmac.new(SECRET.encode(), payload.encode(), hashlib.sha256).hexdigest()
    return f"{payload}.{signature}"


def current_user(authorization: Optional[str] = Header(default=None), db: Session = Depends(get_db)) -> User:
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(401, "Authentication required")
    token = authorization.split(" ", 1)[1]
    try:
        payload, signature = token.split(".", 1)
        expected = hmac.new(SECRET.encode(), payload.encode(), hashlib.sha256).hexdigest()
        if not hmac.compare_digest(signature, expected):
            raise ValueError()
        padded = payload + "=" * (-len(payload) % 4)
        data = json.loads(base64.urlsafe_b64decode(padded).decode())
        if data["exp"] < datetime.utcnow().timestamp():
            raise ValueError()
        if AUTH_MODE == "supabase" and data.get("auth_mode") != "supabase":
            raise ValueError()
        user = db.get(User, data["sub"])
        if not user or not user.is_active:
            raise ValueError()
        clinic = db.get(Clinic, user.clinic_id) if user.clinic_id else None
        if not clinic or not clinic.is_active:
            raise ValueError()
        if AUTH_MODE == "supabase":
            subject = data.get("supabase_subject")
            identity = db.get(StaffIdentity, subject) if isinstance(subject, str) else None
            if not identity or identity.user_id != user.id:
                raise ValueError()
        return user
    except Exception:
        raise HTTPException(401, "Invalid or expired session")


def audit(db: Session, actor: str, event_type: str, entity_type: str, entity_id: str, details: str, clinic_id: str = None):
    db.add(AuditEvent(clinic_id=clinic_id, actor=actor, event_type=event_type, entity_type=entity_type, entity_id=entity_id, details=details))


def row_dict(row):
    result = {}
    for column in row.__table__.columns:
        if isinstance(row, User) and column.name == "password_hash":
            continue
        value = getattr(row, column.name)
        if isinstance(value, (datetime, date)):
            value = value.isoformat()
        result[column.name] = value
    return result


class Login(BaseModel):
    username: str
    password: str
    clinic_code: Optional[str] = None


class SupabaseLogin(BaseModel):
    model_config = {"extra": "forbid"}
    access_token: str = Field(min_length=1, max_length=16384)


class PasswordReset(BaseModel):
    model_config = {"extra": "forbid"}
    access_token: str = Field(min_length=1, max_length=16384)
    password: str = Field(max_length=128)


class ClinicRegistration(BaseModel):
    model_config = {"extra": "forbid"}
    access_token: str = Field(min_length=1, max_length=16384)
    clinic_name: str = Field(max_length=200)
    clinic_code: str = Field(max_length=30)
    password: str = Field(max_length=128)


class PatientIn(BaseModel):
    # Left empty by the app: the server then issues a unique number such as CH-034821.
    patient_number: Optional[str] = None
    first_name: str
    last_name: str
    date_of_birth: date
    sex: str = Field(pattern="^(female|male|intersex|unknown)$")
    phone: Optional[str] = None
    address: Optional[str] = None
    guardian_name: Optional[str] = None
    guardian_phone: Optional[str] = None
    blood_group: Optional[str] = None
    allergies: Optional[str] = None


class AppointmentIn(BaseModel):
    patient_id: str
    practitioner_id: Optional[str] = None
    department_id: str
    scheduled_start: datetime
    reason: Optional[str] = None
    visit_mode: str = Field(pattern="^(offline|online)$", default="offline")


class EncounterIn(BaseModel):
    patient_id: str
    practitioner_id: str
    appointment_id: Optional[str] = None
    chief_complaint: Optional[str] = None
    clinical_notes: Optional[str] = None
    vitals: Optional[str] = None
    diagnoses: Optional[str] = None


class PrescriptionIn(BaseModel):
    # Either an existing encounter, or a patient and doctor for a prescription without a consultation.
    encounter_id: Optional[str] = None
    patient_id: Optional[str] = None
    practitioner_id: Optional[str] = None
    instructions: Optional[str] = None
    items: list[dict]


class MedicineIn(BaseModel):
    sku: str
    brand_name: str
    generic_name: Optional[str] = None
    strength: Optional[str] = None
    dosage_form: Optional[str] = None
    mrp: float = 0
    selling_rate: float = 0
    stock_quantity: float = 0
    expiry_date: Optional[date] = None


class SaleIn(BaseModel):
    patient_id: Optional[str] = None
    prescription_id: Optional[str] = None
    items: list[dict]
    discount: float = 0


class LabOrderIn(BaseModel):
    patient_id: str
    encounter_id: Optional[str] = None
    test_id: str


class LabResultIn(BaseModel):
    status: str = Field(pattern="^(collected|processing|completed|cancelled)$")
    result_text: Optional[str] = None
    result_value: Optional[str] = None
    reference_range: Optional[str] = None


class PaymentIn(BaseModel):
    invoice_id: Optional[str] = None
    sale_id: Optional[str] = None
    amount: float = Field(gt=0)
    method: str = Field(pattern="^(cash|upi|card|bank_transfer|other)$")
    reference_number: Optional[str] = None


class InvoiceIn(BaseModel):
    patient_id: str
    encounter_id: Optional[str] = None
    amount: float = Field(gt=0)
    invoice_type: str = Field(pattern="^(consultation|lab|other)$")


class DepartmentIn(BaseModel):
    code: str = Field(min_length=1, max_length=20)
    name: str = Field(min_length=1, max_length=100)


class PractitionerIn(BaseModel):
    full_name: str = Field(min_length=1, max_length=100)
    qualification: Optional[str] = None
    department_id: str


class LabTestIn(BaseModel):
    test_code: str = Field(min_length=1, max_length=30)
    test_name: str = Field(min_length=1, max_length=120)
    specimen_type: Optional[str] = None
    price: float = Field(default=0, ge=0)


class PatientUpdate(BaseModel):
    first_name: str = Field(min_length=1, max_length=100)
    last_name: str = Field(min_length=1, max_length=100)
    date_of_birth: date
    sex: str = Field(pattern="^(female|male|intersex|unknown)$")
    phone: Optional[str] = None
    address: Optional[str] = None
    blood_group: Optional[str] = None
    allergies: Optional[str] = None


class MedicineUpdate(BaseModel):
    # Stock is not edited here; it changes only through sales and inventory adjustments.
    sku: str = Field(min_length=1, max_length=60)
    brand_name: str = Field(min_length=1, max_length=120)
    generic_name: Optional[str] = None
    strength: Optional[str] = None
    dosage_form: Optional[str] = None
    mrp: float = Field(default=0, ge=0)
    selling_rate: float = Field(default=0, ge=0)
    expiry_date: Optional[date] = None


class VaccinationUpdate(BaseModel):
    vaccine_name: str = Field(min_length=1, max_length=120)
    due_date: date
    notes: Optional[str] = None


class VaccinationIn(VaccinationUpdate):
    patient_id: str


class StockAdjustmentIn(BaseModel):
    quantity_delta: float
    reason: str = Field(min_length=3, max_length=300)


@app.get("/health")
def health():
    return {"status": "ok", "service": "children-clinic-hms"}


@app.post("/api/v1/auth/login")
def login(data: Login, db: Session = Depends(get_db)):
    if AUTH_MODE != "password":
        raise HTTPException(403, "Password login is disabled")
    key = data.username.strip().lower()[:200]
    if login_blocked(key):
        raise HTTPException(429, "Too many failed sign-in attempts. Try again in 15 minutes or use Forgot password.")
    # The clinic is found from the username; a clinic code is optional and never required.
    query = db.query(User).filter(User.username == data.username.strip().lower())
    if data.clinic_code:
        chosen = db.query(Clinic).filter(Clinic.code == data.clinic_code.lower()).first()
        users = query.filter(User.clinic_id == chosen.id).all() if chosen else []
    else:
        users = query.all()
    user = users[0] if len(users) == 1 else None
    clinic = db.get(Clinic, user.clinic_id) if user and user.clinic_id else None
    if not user or not user.is_active or not clinic or not verify_password(data.password, user.password_hash):
        record_login_failure(key)
        raise HTTPException(401, "Invalid username or password")
    clear_login_failures(key)
    if not clinic.is_active:
        raise HTTPException(403, "This clinic is not active. It is awaiting approval or has been deactivated.")
    return {"access_token": make_token(user.id), "token_type": "bearer", "user": row_dict(user), "clinic": row_dict(clinic)}


@app.post("/api/v1/auth/supabase")
def supabase_login(data: SupabaseLogin, db: Session = Depends(get_db)):
    if AUTH_MODE != "supabase":
        raise HTTPException(403, "Supabase login is disabled")
    subject = verified_subject(data.access_token, SUPABASE_URL, SUPABASE_ANON_KEY)
    identity = db.get(StaffIdentity, subject)
    user = db.get(User, identity.user_id) if identity else None
    clinic = db.get(Clinic, user.clinic_id) if user and user.clinic_id else None
    if not user or not user.is_active or not clinic or not clinic.is_active:
        raise HTTPException(403, "Staff account is not authorized")
    return {"access_token": make_token(user.id, subject), "token_type": "bearer", "user": row_dict(user), "clinic": row_dict(clinic)}


@app.post("/api/v1/auth/reset-password")
def reset_password(data: PasswordReset, db: Session = Depends(get_db)):
    """Set a new password after the clinic's registered email was confirmed by OTP."""
    if AUTH_MODE != "password" or not SUPABASE_URL or not SUPABASE_ANON_KEY:
        raise HTTPException(403, "Password reset is not enabled")
    if len(data.password) < 10:
        raise HTTPException(422, "Password must be at least 10 characters")
    subject, email = verified_identity(data.access_token, SUPABASE_URL, SUPABASE_ANON_KEY)
    identity = db.get(StaffIdentity, subject)
    user = db.get(User, identity.user_id) if identity else None
    clinic = db.get(Clinic, user.clinic_id) if user and user.clinic_id else None
    if not user or not user.is_active or not clinic or not clinic.is_active:
        raise HTTPException(403, "No clinic is registered with this email")
    user.password_hash = password_hash(data.password)
    audit(db, user.username, "update", "user", user.id, "Password reset by email code", clinic.id)
    db.commit()
    clear_login_failures(user.username)
    return {"access_token": make_token(user.id), "token_type": "bearer", "user": row_dict(user), "clinic": row_dict(clinic)}


@app.post("/api/v1/auth/register-clinic")
def register_clinic(data: ClinicRegistration, db: Session = Depends(get_db)):
    """Create a clinic and its single account after the email was confirmed by OTP."""
    if AUTH_MODE != "password" or not SUPABASE_URL or not SUPABASE_ANON_KEY:
        raise HTTPException(403, "Clinic registration is not enabled")
    name = data.clinic_name.strip()
    code = data.clinic_code.strip().lower()
    parts = code.split("-")
    if len(name) < 2:
        raise HTTPException(422, "Enter the clinic name")
    if (not 3 <= len(code) <= 30 or not code.isascii() or not all(part.isalnum() for part in parts)
            or code in (LEGACY_CODE, LEGACY_SUBDOMAIN)):
        raise HTTPException(422, "Clinic code must be 3-30 lowercase letters, numbers and hyphens")
    if len(data.password) < 10:
        raise HTTPException(422, "Password must be at least 10 characters")

    subject, email = verified_identity(data.access_token, SUPABASE_URL, SUPABASE_ANON_KEY)
    if db.get(StaffIdentity, subject) or db.query(User).filter(User.username == email).first():
        raise HTTPException(409, "This email has already registered a clinic. Sign in instead.")
    if db.query(Clinic).filter((func.lower(Clinic.code) == code) | (func.lower(Clinic.subdomain) == code)).first():
        raise HTTPException(409, "That clinic code is already in use")
    try:
        clinic = Clinic(code=code, name=name, subdomain=code, is_active=not REQUIRE_APPROVAL)
        db.add(clinic); db.flush()
        user = User(clinic_id=clinic.id, username=email, password_hash=password_hash(data.password), display_name=name, role="admin")
        db.add(user); db.flush()
        db.add(StaffIdentity(supabase_user_id=subject, user_id=user.id))
        audit(db, email, "create", "clinic", clinic.id, f"Clinic {name} registered", clinic.id)
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "That clinic code or email is already registered") from None
    if not clinic.is_active:
        return {"status": "pending_approval", "clinic": {"code": clinic.code, "name": clinic.name}}
    return {"access_token": make_token(user.id), "token_type": "bearer", "user": row_dict(user), "clinic": row_dict(clinic)}


@app.get("/api/v1/me")
def me(user: User = Depends(current_user)):
    return row_dict(user)


@app.post("/api/v1/seed")
def seed_demo(db: Session = Depends(get_db), user: User = Depends(current_user)):
    if AUTH_MODE != "password" or not DEMO_SEED:
        raise HTTPException(403, "Demo seeding is disabled")
    ensure_demo_users(db)
    if db.query(Patient).first():
        return {"status": "already_seeded", "users": ["admin", "doctor", "pharmacist", "lab"]}
    return seed_database(db)


@app.on_event("startup")
def startup_seed():
    if AUTH_MODE != "password" or not DEMO_SEED:
        return
    from .database import SessionLocal
    db = SessionLocal()
    try:
        ensure_demo_users(db)
        if not db.query(Patient).filter(Patient.clinic_id != None).first():
            seed_database(db)
    finally:
        db.close()


def ensure_primary_clinic(db: Session):
    """Create a fresh primary clinic only when no legacy identity is present."""
    candidates = db.query(Clinic).filter(
        (func.lower(Clinic.code).in_([LEGACY_CODE, PRIMARY_CODE])) |
        (func.lower(Clinic.subdomain).in_([LEGACY_SUBDOMAIN, PRIMARY_SUBDOMAIN]))
    ).all()
    if not candidates:
        clinic = Clinic(code=PRIMARY_CODE, name=PRIMARY_NAME, subdomain=PRIMARY_SUBDOMAIN)
        db.add(clinic); db.flush()
        return clinic
    if len(candidates) != 1 or (candidates[0].code, candidates[0].subdomain) != (PRIMARY_CODE, PRIMARY_SUBDOMAIN):
        raise RuntimeError("Primary clinic identity requires explicit migration or conflict resolution")
    return candidates[0]


def ensure_demo_users(db: Session):
    default_clinic = ensure_primary_clinic(db)

    demo_clinic = db.query(Clinic).filter(Clinic.code == "clinic2").first()
    if not demo_clinic:
        demo_clinic = Clinic(code="clinic2", name="Second Clinic", subdomain="clinic2")
        db.add(demo_clinic); db.flush()

    users = [
        (default_clinic.id, "admin", "Admin123!", "Clinic Administrator", "admin"),
        (default_clinic.id, "doctor", "Doctor123!", "Dr. Meera Rao", "doctor"),
        (default_clinic.id, "pharmacist", "Pharmacy123!", "Ravi Pharmacy", "pharmacist"),
        (default_clinic.id, "lab", "Lab123!", "Lab Technician", "lab"),
        (demo_clinic.id, "clinic2admin", "Clinic2123!", "Second Clinic Administrator", "admin"),
        (demo_clinic.id, "clinic2doctor", "Clinic2123!", "Second Clinic Doctor", "doctor"),
    ]
    changed = False
    for clinic_id, username, password, name, role in users:
        user = db.query(User).filter(User.clinic_id == clinic_id, User.username == username).first()
        if user:
            if not verify_password(password, user.password_hash):
                user.password_hash = password_hash(password); changed = True
            user.display_name = name; user.role = role; user.is_active = True
        else:
            db.add(User(clinic_id=clinic_id, username=username, password_hash=password_hash(password), display_name=name, role=role)); changed = True
    if changed:
        db.commit()


def seed_database(db: Session):
    ensure_demo_users(db)
    default_clinic = db.query(Clinic).filter(Clinic.code == PRIMARY_CODE).one()
    demo_clinic = db.query(Clinic).filter(Clinic.code == "clinic2").one()

    ped = db.query(Department).filter(Department.clinic_id == default_clinic.id, Department.code == "PED").first()
    if not ped:
        ped = Department(clinic_id=default_clinic.id, code="PED", name="Pediatrics")
        db.add(ped); db.flush()
    if not db.query(Practitioner).filter(Practitioner.clinic_id == default_clinic.id).first():
        db.add(Practitioner(clinic_id=default_clinic.id, full_name="Dr. Meera Rao", qualification="MD Pediatrics", department_id=ped.id))

    if not db.query(Patient).filter(Patient.clinic_id == default_clinic.id).first():
        db.add_all([
            Patient(clinic_id=default_clinic.id, patient_number="CH-0001", first_name="Aarav", last_name="Sharma", date_of_birth=date(2019, 4, 12), sex="male", phone="9876501001", address="Hyderabad", guardian_name="Priya Sharma", guardian_phone="9876501001", blood_group="B+", allergies="None"),
            Patient(clinic_id=default_clinic.id, patient_number="CH-0002", first_name="Anaya", last_name="Reddy", date_of_birth=date(2021, 8, 3), sex="female", phone="9876501002", address="Secunderabad", guardian_name="Kiran Reddy", guardian_phone="9876501002", blood_group="O+", allergies="Penicillin"),
            Patient(clinic_id=default_clinic.id, patient_number="CH-0003", first_name="Vihaan", last_name="Kumar", date_of_birth=date(2017, 11, 20), sex="male", phone="9876501003", address="Hyderabad", guardian_name="Neha Kumar", guardian_phone="9876501003", blood_group="A+", allergies="None"),
        ])

    if not db.query(Patient).filter(Patient.clinic_id == demo_clinic.id).first():
        db.add(Patient(clinic_id=demo_clinic.id, patient_number="C2-0001", first_name="ClinicTwo", last_name="Patient", date_of_birth=date(2020, 1, 1), sex="female", phone="9000000002", guardian_name="Demo Guardian", allergies="None"))

    if not db.query(Medicine).filter(Medicine.clinic_id == default_clinic.id).first():
        db.add_all([
            Medicine(clinic_id=default_clinic.id, sku="MED-001", brand_name="Paracetamol", generic_name="Acetaminophen", strength="250 mg", dosage_form="Syrup", mrp=45, selling_rate=42, stock_quantity=120, expiry_date=date(2027, 12, 31)),
            Medicine(clinic_id=default_clinic.id, sku="MED-002", brand_name="Amoxicillin", generic_name="Amoxicillin", strength="250 mg", dosage_form="Capsule", mrp=85, selling_rate=78, stock_quantity=80, expiry_date=date(2027, 8, 31)),
            Medicine(clinic_id=default_clinic.id, sku="MED-003", brand_name="Cetirizine", generic_name="Cetirizine", strength="5 mg", dosage_form="Syrup", mrp=55, selling_rate=50, stock_quantity=65, expiry_date=date(2027, 6, 30)),
            LabTest(clinic_id=default_clinic.id, test_code="CBC", test_name="Complete Blood Count", specimen_type="Blood", price=350),
            LabTest(clinic_id=default_clinic.id, test_code="CRP", test_name="C-Reactive Protein", specimen_type="Blood", price=500),
            LabTest(clinic_id=default_clinic.id, test_code="URC", test_name="Urine Routine", specimen_type="Urine", price=250),
        ])
    db.commit()
    audit(db, "system", "seed", "database", "demo", "Demo data created")
    db.commit()
    return {"status": "seeded", "users": ["admin", "doctor", "pharmacist", "lab"]}


@app.get("/api/v1/patients")
def patients(q: str = "", db: Session = Depends(get_db), user: User = Depends(current_user)):
    query = scoped(db, Patient, user)
    if q:
        term = f"%{q}%"
        query = query.filter(func.lower(Patient.first_name + " " + Patient.last_name).like(term.lower()) | Patient.patient_number.ilike(term) | Patient.phone.ilike(term))
    return [row_dict(r) for r in query.order_by(Patient.created_at.desc()).limit(200).all()]


@app.post("/api/v1/patients")
def create_patient(data: PatientIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    number = (data.patient_number or "").strip()
    if number:
        if scoped(db, Patient, user).filter(Patient.patient_number == number).first():
            raise HTTPException(409, "Patient number already exists")
    else:
        for _ in range(50):
            number = f"CH-{secrets.randbelow(1_000_000):06d}"
            if not scoped(db, Patient, user).filter(Patient.patient_number == number).first():
                break
        else:
            raise HTTPException(503, "Could not issue a patient number. Please try again.")
    patient = Patient(clinic_id=tenant_id(user), **{**data.model_dump(), "patient_number": number})
    db.add(patient); db.flush()
    audit(db, user.username, "create", "patient", patient.id, f"Patient {patient.patient_number} registered", tenant_id(user))
    db.commit(); db.refresh(patient)
    return row_dict(patient)


@app.put("/api/v1/patients/{patient_id}")
def update_patient(patient_id: str, data: PatientUpdate, db: Session = Depends(get_db), user: User = Depends(current_user)):
    patient = scoped(db, Patient, user).filter(Patient.id == patient_id).first()
    if not patient: raise HTTPException(404, "Patient not found")
    for key, value in data.model_dump().items():
        setattr(patient, key, value.strip() or None if isinstance(value, str) and key not in ("first_name", "last_name", "sex") else value)
    patient.first_name = data.first_name.strip(); patient.last_name = data.last_name.strip()
    audit(db, user.username, "update", "patient", patient.id, f"Patient {patient.patient_number} updated", tenant_id(user))
    db.commit(); db.refresh(patient)
    return row_dict(patient)


@app.get("/api/v1/practitioners")
def practitioners(db: Session = Depends(get_db), user: User = Depends(current_user)):
    return [row_dict(r) for r in scoped(db, Practitioner, user).all()]


@app.get("/api/v1/departments")
def departments(db: Session = Depends(get_db), user: User = Depends(current_user)):
    return [row_dict(r) for r in scoped(db, Department, user).all()]


def require_admin(user: User):
    if user.role != "admin":
        raise HTTPException(403, "Administrator role required")


@app.post("/api/v1/departments")
def create_department(data: DepartmentIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    require_admin(user)
    code = data.code.strip().upper()
    if scoped(db, Department, user).filter(Department.code == code).first():
        raise HTTPException(409, "Department code already exists")
    dept = Department(clinic_id=tenant_id(user), code=code, name=data.name.strip())
    db.add(dept); db.flush()
    audit(db, user.username, "create", "department", dept.id, f"Department {code} created", tenant_id(user))
    db.commit(); db.refresh(dept)
    return row_dict(dept)


@app.post("/api/v1/practitioners")
def create_practitioner(data: PractitionerIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    require_admin(user)
    if not scoped(db, Department, user).filter(Department.id == data.department_id).first():
        raise HTTPException(404, "Department not found")
    prac = Practitioner(clinic_id=tenant_id(user), full_name=data.full_name.strip(),
                        qualification=(data.qualification or "").strip() or None, department_id=data.department_id)
    db.add(prac); db.flush()
    audit(db, user.username, "create", "practitioner", prac.id, f"Practitioner {prac.full_name} created", tenant_id(user))
    db.commit(); db.refresh(prac)
    return row_dict(prac)


@app.post("/api/v1/lab/tests")
def create_lab_test(data: LabTestIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    require_admin(user)
    code = data.test_code.strip().upper()
    if scoped(db, LabTest, user).filter(LabTest.test_code == code).first():
        raise HTTPException(409, "Test code already exists")
    test = LabTest(clinic_id=tenant_id(user), test_code=code, test_name=data.test_name.strip(),
                   specimen_type=(data.specimen_type or "").strip() or None, price=data.price)
    db.add(test); db.flush()
    audit(db, user.username, "create", "lab_test", test.id, f"Lab test {code} created", tenant_id(user))
    db.commit(); db.refresh(test)
    return row_dict(test)


@app.put("/api/v1/departments/{department_id}")
def update_department(department_id: str, data: DepartmentIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    require_admin(user)
    dept = scoped(db, Department, user).filter(Department.id == department_id).first()
    if not dept: raise HTTPException(404, "Department not found")
    code = data.code.strip().upper()
    if scoped(db, Department, user).filter(Department.code == code, Department.id != dept.id).first():
        raise HTTPException(409, "Department code already exists")
    dept.code = code; dept.name = data.name.strip()
    audit(db, user.username, "update", "department", dept.id, f"Department {code} updated", tenant_id(user))
    db.commit(); db.refresh(dept)
    return row_dict(dept)


@app.put("/api/v1/practitioners/{practitioner_id}")
def update_practitioner(practitioner_id: str, data: PractitionerIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    require_admin(user)
    prac = scoped(db, Practitioner, user).filter(Practitioner.id == practitioner_id).first()
    if not prac: raise HTTPException(404, "Practitioner not found")
    if not scoped(db, Department, user).filter(Department.id == data.department_id).first():
        raise HTTPException(404, "Department not found")
    prac.full_name = data.full_name.strip()
    prac.qualification = (data.qualification or "").strip() or None
    prac.department_id = data.department_id
    audit(db, user.username, "update", "practitioner", prac.id, f"Practitioner {prac.full_name} updated", tenant_id(user))
    db.commit(); db.refresh(prac)
    return row_dict(prac)


@app.put("/api/v1/lab/tests/{test_id}")
def update_lab_test(test_id: str, data: LabTestIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    require_admin(user)
    test = scoped(db, LabTest, user).filter(LabTest.id == test_id).first()
    if not test: raise HTTPException(404, "Lab test not found")
    code = data.test_code.strip().upper()
    if scoped(db, LabTest, user).filter(LabTest.test_code == code, LabTest.id != test.id).first():
        raise HTTPException(409, "Test code already exists")
    test.test_code = code; test.test_name = data.test_name.strip()
    test.specimen_type = (data.specimen_type or "").strip() or None
    test.price = data.price
    audit(db, user.username, "update", "lab_test", test.id, f"Lab test {code} updated", tenant_id(user))
    db.commit(); db.refresh(test)
    return row_dict(test)


@app.get("/api/v1/appointments")
def appointments(db: Session = Depends(get_db), user: User = Depends(current_user)):
    return [row_dict(r) for r in scoped(db, Appointment, user).order_by(Appointment.scheduled_start.desc()).all()]


@app.post("/api/v1/appointments")
def create_appointment(data: AppointmentIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    if not scoped(db, Patient, user).filter(Patient.id == data.patient_id).first(): raise HTTPException(404, "Patient not found")
    if not scoped(db, Department, user).filter(Department.id == data.department_id).first(): raise HTTPException(404, "Department not found")
    if data.practitioner_id and not scoped(db, Practitioner, user).filter(Practitioner.id == data.practitioner_id).first(): raise HTTPException(404, "Practitioner not found")
    appt = Appointment(clinic_id=tenant_id(user), **data.model_dump())
    db.add(appt); db.flush()
    audit(db, user.username, "create", "appointment", appt.id, "Appointment booked", tenant_id(user))
    db.commit(); db.refresh(appt)
    return row_dict(appt)


@app.patch("/api/v1/appointments/{appointment_id}/status")
def appointment_status(appointment_id: str, status: str = Query(...), db: Session = Depends(get_db), user: User = Depends(current_user)):
    appt = scoped(db, Appointment, user).filter(Appointment.id == appointment_id).first()
    if not appt: raise HTTPException(404, "Appointment not found")
    if status not in {"booked", "arrived", "in_progress", "completed", "cancelled", "no_show"}: raise HTTPException(422, "Invalid status")
    appt.status = status
    audit(db, user.username, "update", "appointment", appt.id, f"Status changed to {status}", tenant_id(user))
    db.commit(); db.refresh(appt)
    return row_dict(appt)


@app.get("/api/v1/encounters")
def encounters(db: Session = Depends(get_db), user: User = Depends(current_user)):
    return [row_dict(r) for r in scoped(db, Encounter, user).order_by(Encounter.created_at.desc()).all()]


@app.post("/api/v1/encounters")
def create_encounter(data: EncounterIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    if not scoped(db, Patient, user).filter(Patient.id == data.patient_id).first(): raise HTTPException(404, "Patient not found")
    if not scoped(db, Practitioner, user).filter(Practitioner.id == data.practitioner_id).first(): raise HTTPException(404, "Practitioner not found")
    if data.appointment_id and not scoped(db, Appointment, user).filter(Appointment.id == data.appointment_id).first(): raise HTTPException(404, "Appointment not found")
    number = f"ENC-{datetime.utcnow().strftime('%Y%m%d%H%M%S')}-{secrets.token_hex(2).upper()}"
    encounter = Encounter(clinic_id=tenant_id(user), encounter_number=number, **data.model_dump())
    db.add(encounter); db.flush()
    audit(db, user.username, "create", "encounter", encounter.id, "Encounter opened", tenant_id(user))
    db.commit(); db.refresh(encounter)
    return row_dict(encounter)


@app.get("/api/v1/prescriptions")
def prescriptions(db: Session = Depends(get_db), user: User = Depends(current_user)):
    return [row_dict(r) for r in scoped(db, Prescription, user).order_by(Prescription.created_at.desc()).all()]


@app.post("/api/v1/prescriptions")
def create_prescription(data: PrescriptionIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    if not data.items:
        raise HTTPException(422, "Prescription requires at least one medicine")
    if data.encounter_id:
        encounter = scoped(db, Encounter, user).filter(Encounter.id == data.encounter_id).first()
        if not encounter: raise HTTPException(404, "Encounter not found")
    else:
        # No consultation was recorded: a minimal visit record is created so the prescription has a patient and doctor.
        if not data.patient_id or not data.practitioner_id:
            raise HTTPException(422, "Choose an encounter, or a patient and a doctor")
        if not scoped(db, Patient, user).filter(Patient.id == data.patient_id).first(): raise HTTPException(404, "Patient not found")
        if not scoped(db, Practitioner, user).filter(Practitioner.id == data.practitioner_id).first(): raise HTTPException(404, "Practitioner not found")
        encounter = Encounter(clinic_id=tenant_id(user), patient_id=data.patient_id, practitioner_id=data.practitioner_id,
                              encounter_number=f"ENC-{datetime.utcnow().strftime('%Y%m%d%H%M%S')}-{secrets.token_hex(2).upper()}",
                              chief_complaint="Direct prescription (no consultation)", status="completed")
        db.add(encounter); db.flush()
    number = f"RX-{datetime.utcnow().strftime('%Y%m%d%H%M%S')}-{secrets.token_hex(2).upper()}"
    prescription = Prescription(clinic_id=tenant_id(user), encounter_id=encounter.id, prescription_number=number, instructions=data.instructions, status="signed")
    db.add(prescription); db.flush()
    for item in data.items:
        if not item.get("medicine_text"):
            raise HTTPException(422, "Every prescription item requires medicine_text")
        db.add(PrescriptionItem(prescription_id=prescription.id, medicine_text=item["medicine_text"], dose=item.get("dose"), frequency=item.get("frequency"), duration=item.get("duration")))
    audit(db, user.username, "create", "prescription", prescription.id, "Prescription created", tenant_id(user))
    db.commit(); db.refresh(prescription)
    items = [row_dict(r) for r in db.query(PrescriptionItem).filter_by(prescription_id=prescription.id).all()]
    return {**row_dict(prescription), "items": items}


@app.get("/api/v1/prescriptions/{prescription_id}")
def prescription_detail(prescription_id: str, db: Session = Depends(get_db), user: User = Depends(current_user)):
    prescription = scoped(db, Prescription, user).filter(Prescription.id == prescription_id).first()
    if not prescription: raise HTTPException(404, "Prescription not found")
    items = [row_dict(r) for r in db.query(PrescriptionItem).filter_by(prescription_id=prescription_id).all()]
    encounter = db.get(Encounter, prescription.encounter_id)
    patient = db.get(Patient, encounter.patient_id) if encounter else None
    return {**row_dict(prescription), "items": items, "patient": row_dict(patient) if patient else None, "encounter": row_dict(encounter) if encounter else None}


@app.patch("/api/v1/prescriptions/{prescription_id}/sign")
def sign_prescription(prescription_id: str, db: Session = Depends(get_db), user: User = Depends(current_user)):
    prescription = scoped(db, Prescription, user).filter(Prescription.id == prescription_id).first()
    if not prescription: raise HTTPException(404, "Prescription not found")
    if not db.query(PrescriptionItem).filter_by(prescription_id=prescription_id).first(): raise HTTPException(422, "Cannot sign an empty prescription")
    prescription.status = "signed"
    audit(db, user.username, "sign", "prescription", prescription.id, "Prescription signed", tenant_id(user))
    db.commit(); db.refresh(prescription)
    return row_dict(prescription)


@app.get("/api/v1/medicines")
def medicines(q: str = "", db: Session = Depends(get_db), user: User = Depends(current_user)):
    query = scoped(db, Medicine, user)
    if q:
        term = f"%{q}%"
        query = query.filter(Medicine.brand_name.ilike(term) | Medicine.generic_name.ilike(term) | Medicine.sku.ilike(term))
    return [row_dict(r) for r in query.filter(Medicine.is_active == True).order_by(Medicine.brand_name).all()]


@app.post("/api/v1/medicines")
def create_medicine(data: MedicineIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    if scoped(db, Medicine, user).filter(Medicine.sku == data.sku).first(): raise HTTPException(409, "SKU already exists")
    medicine = Medicine(clinic_id=tenant_id(user), **data.model_dump())
    db.add(medicine); db.flush()
    audit(db, user.username, "create", "medicine", medicine.id, f"Medicine {medicine.brand_name} added", tenant_id(user))
    db.commit(); db.refresh(medicine)
    return row_dict(medicine)


@app.put("/api/v1/medicines/{medicine_id}")
def update_medicine(medicine_id: str, data: MedicineUpdate, db: Session = Depends(get_db), user: User = Depends(current_user)):
    medicine = scoped(db, Medicine, user).filter(Medicine.id == medicine_id).first()
    if not medicine: raise HTTPException(404, "Medicine not found")
    sku = data.sku.strip()
    if scoped(db, Medicine, user).filter(Medicine.sku == sku, Medicine.id != medicine.id).first():
        raise HTTPException(409, "SKU already exists")
    medicine.sku = sku; medicine.brand_name = data.brand_name.strip()
    medicine.generic_name = (data.generic_name or "").strip() or None
    medicine.strength = (data.strength or "").strip() or None
    medicine.dosage_form = (data.dosage_form or "").strip() or None
    medicine.mrp = data.mrp; medicine.selling_rate = data.selling_rate; medicine.expiry_date = data.expiry_date
    audit(db, user.username, "update", "medicine", medicine.id, f"Medicine {medicine.brand_name} updated", tenant_id(user))
    db.commit(); db.refresh(medicine)
    return row_dict(medicine)


@app.get("/api/v1/sales")
def sales(db: Session = Depends(get_db), user: User = Depends(current_user)):
    return [row_dict(r) for r in scoped(db, Sale, user).order_by(Sale.created_at.desc()).all()]


@app.post("/api/v1/sales")
def create_sale(data: SaleIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    if not data.items:
        raise HTTPException(422, "Sale requires at least one item")
    if data.patient_id and not scoped(db, Patient, user).filter(Patient.id == data.patient_id).first(): raise HTTPException(404, "Patient not found")
    if data.prescription_id and not scoped(db, Prescription, user).filter(Prescription.id == data.prescription_id).first(): raise HTTPException(404, "Prescription not found")
    subtotal = 0.0
    prepared = []
    for item in data.items:
        medicine = scoped(db, Medicine, user).filter(Medicine.id == item.get("medicine_id")).first()
        quantity = float(item.get("quantity", 0))
        if not medicine:
            raise HTTPException(404, "Medicine not found")
        if quantity <= 0:
            raise HTTPException(422, "Quantity must be positive")
        if medicine.stock_quantity < quantity:
            raise HTTPException(409, f"Insufficient stock for {medicine.brand_name}")
        if medicine.expiry_date and medicine.expiry_date <= date.today():
            raise HTTPException(422, f"Cannot dispense expired medicine {medicine.brand_name}")
        price = float(item.get("unit_price", medicine.selling_rate))
        subtotal += price * quantity
        prepared.append((medicine, quantity, price))
    discount = min(max(float(data.discount), 0), subtotal)
    tax = round(subtotal * 0.05, 2)
    grand = round(subtotal - discount + tax, 2)
    sale = Sale(clinic_id=tenant_id(user), invoice_number=f"POS-{datetime.utcnow().strftime('%Y%m%d%H%M%S')}-{secrets.token_hex(2).upper()}", patient_id=data.patient_id, prescription_id=data.prescription_id, subtotal=round(subtotal, 2), discount=discount, tax=tax, grand_total=grand)
    db.add(sale); db.flush()
    for medicine, quantity, price in prepared:
        medicine.stock_quantity -= quantity
        db.add(SaleItem(sale_id=sale.id, medicine_id=medicine.id, quantity=quantity, unit_price=price))
    audit(db, user.username, "create", "sale", sale.id, f"Sale created for {grand}", tenant_id(user))
    db.commit(); db.refresh(sale)
    items = [row_dict(r) for r in db.query(SaleItem).filter_by(sale_id=sale.id).all()]
    return {**row_dict(sale), "items": items}


@app.patch("/api/v1/sales/{sale_id}/post")
def post_sale(sale_id: str, db: Session = Depends(get_db), user: User = Depends(current_user)):
    sale = scoped(db, Sale, user).filter(Sale.id == sale_id).first()
    if not sale:
        raise HTTPException(404, "Sale not found")
    if sale.status == "posted":
        return row_dict(sale)
    sale.status = "posted"
    invoice = scoped(db, Invoice, user).filter(Invoice.invoice_type == "pharmacy", Invoice.patient_id == sale.patient_id, Invoice.grand_total == sale.grand_total).first()
    if not invoice:
        invoice = Invoice(clinic_id=tenant_id(user), invoice_number=f"INV-PH-{datetime.utcnow().strftime('%Y%m%d%H%M%S')}-{secrets.token_hex(2).upper()}", patient_id=sale.patient_id, encounter_id=None, invoice_type="pharmacy", subtotal=sale.subtotal, tax=sale.tax, discount=sale.discount, grand_total=sale.grand_total, status="draft")
        db.add(invoice); db.flush()
    audit(db, user.username, "post", "sale", sale.id, f"Sale posted and invoice {invoice.invoice_number} created", tenant_id(user))
    db.commit(); db.refresh(sale)
    return {**row_dict(sale), "invoice": row_dict(invoice)}


@app.get("/api/v1/sales/{sale_id}/receipt")
def sale_receipt(sale_id: str, db: Session = Depends(get_db), user: User = Depends(current_user)):
    sale = scoped(db, Sale, user).filter(Sale.id == sale_id).first()
    if not sale:
        raise HTTPException(404, "Sale not found")
    clinic = db.get(Clinic, sale.clinic_id)
    patient = db.get(Patient, sale.patient_id) if sale.patient_id else None
    item_rows = db.query(SaleItem).filter_by(sale_id=sale.id).all()
    items = []
    for item in item_rows:
        medicine = db.get(Medicine, item.medicine_id)
        items.append({**row_dict(item), "medicine": row_dict(medicine) if medicine else None})
    prescription = db.get(Prescription, sale.prescription_id) if sale.prescription_id else None
    paid = sum(p.amount for p in db.query(Payment).filter(Payment.sale_id == sale.id).all())
    return {"sale": row_dict(sale), "clinic": {"name": clinic.name} if clinic else None,
            "patient": row_dict(patient) if patient else None,
            "prescription": row_dict(prescription) if prescription else None, "items": items,
            "paid": round(paid, 2), "balance": round(max(sale.grand_total - paid, 0), 2)}


@app.get("/api/v1/lab/tests")
def lab_tests(db: Session = Depends(get_db), user: User = Depends(current_user)):
    return [row_dict(r) for r in scoped(db, LabTest, user).order_by(LabTest.test_name).all()]


@app.get("/api/v1/lab/orders")
def lab_orders(db: Session = Depends(get_db), user: User = Depends(current_user)):
    return [row_dict(r) for r in scoped(db, LabOrder, user).order_by(LabOrder.ordered_at.desc()).all()]


@app.post("/api/v1/lab/orders")
def create_lab_order(data: LabOrderIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    if not scoped(db, Patient, user).filter(Patient.id == data.patient_id).first(): raise HTTPException(404, "Patient not found")
    if not scoped(db, LabTest, user).filter(LabTest.id == data.test_id).first(): raise HTTPException(404, "Lab test not found")
    if data.encounter_id and not scoped(db, Encounter, user).filter(Encounter.id == data.encounter_id).first(): raise HTTPException(404, "Encounter not found")
    order = LabOrder(clinic_id=tenant_id(user), **data.model_dump())
    db.add(order); db.flush()
    audit(db, user.username, "create", "lab_order", order.id, "Lab order created", tenant_id(user))
    db.commit(); db.refresh(order)
    return row_dict(order)


@app.patch("/api/v1/lab/orders/{order_id}/result")
def lab_result(order_id: str, data: LabResultIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    order = scoped(db, LabOrder, user).filter(LabOrder.id == order_id).first()
    if not order: raise HTTPException(404, "Lab order not found")
    order.status = data.status
    order.result_text = data.result_text
    order.result_value = data.result_value
    order.reference_range = data.reference_range
    audit(db, user.username, "update", "lab_order", order.id, f"Lab status changed to {data.status}", tenant_id(user))
    db.commit(); db.refresh(order)
    return row_dict(order)


# India's National Immunization Schedule (Universal Immunization Programme), routine doses only.
# Not included: Japanese Encephalitis (endemic districts only), Vitamin A, and vaccines for pregnant women.
IMMUNIZATION_SCHEDULE = [
    ("At birth", "days", 0, ["BCG", "OPV-0", "Hepatitis B (birth dose)"]),
    ("6 weeks", "days", 42, ["OPV-1", "Pentavalent-1", "Rotavirus-1", "fIPV-1", "PCV-1"]),
    ("10 weeks", "days", 70, ["OPV-2", "Pentavalent-2", "Rotavirus-2"]),
    ("14 weeks", "days", 98, ["OPV-3", "Pentavalent-3", "Rotavirus-3", "fIPV-2", "PCV-2"]),
    ("9 months", "months", 9, ["Measles-Rubella-1", "PCV booster", "fIPV-3"]),
    ("16 months", "months", 16, ["Measles-Rubella-2", "DPT booster-1", "OPV booster"]),
    ("5 years", "months", 60, ["DPT booster-2"]),
    ("10 years", "months", 120, ["Td (10 years)"]),
    ("16 years", "months", 192, ["Td (16 years)"]),
]


def schedule_due_date(born: date, unit: str, amount: int) -> date:
    if unit == "days":
        return born + timedelta(days=amount)
    year = born.year + (born.month - 1 + amount) // 12
    month = (born.month - 1 + amount) % 12 + 1
    return date(year, month, min(born.day, calendar.monthrange(year, month)[1]))


@app.get("/api/v1/vaccinations/schedule")
def vaccination_schedule(user: User = Depends(current_user)):
    return [{"age": label, "vaccines": names} for label, _, _, names in IMMUNIZATION_SCHEDULE]


@app.post("/api/v1/vaccinations/schedule/{patient_id}")
def generate_vaccination_schedule(patient_id: str, db: Session = Depends(get_db), user: User = Depends(current_user)):
    """Add the patient's remaining scheduled doses. Doses already past or already listed are left out."""
    patient = scoped(db, Patient, user).filter(Patient.id == patient_id).first()
    if not patient: raise HTTPException(404, "Patient not found")
    listed = {v.vaccine_name for v in scoped(db, Vaccination, user).filter(Vaccination.patient_id == patient.id).all()}
    today = date.today()
    created = skipped = 0
    for _, unit, amount, names in IMMUNIZATION_SCHEDULE:
        due = schedule_due_date(patient.date_of_birth, unit, amount)
        for name in names:
            if due < today or name in listed:
                skipped += 1
                continue
            db.add(Vaccination(clinic_id=tenant_id(user), patient_id=patient.id, vaccine_name=name, due_date=due))
            created += 1
    if created:
        audit(db, user.username, "create", "vaccination", patient.id, f"{created} scheduled doses added for {patient.patient_number}", tenant_id(user))
    db.commit()
    return {"created": created, "skipped": skipped}


@app.get("/api/v1/vaccinations")
def vaccinations(db: Session = Depends(get_db), user: User = Depends(current_user)):
    return [row_dict(r) for r in scoped(db, Vaccination, user).order_by(Vaccination.due_date).all()]


@app.post("/api/v1/vaccinations")
def create_vaccination(data: VaccinationIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    if not scoped(db, Patient, user).filter(Patient.id == data.patient_id).first(): raise HTTPException(404, "Patient not found")
    row = Vaccination(clinic_id=tenant_id(user), patient_id=data.patient_id, vaccine_name=data.vaccine_name.strip(),
                      due_date=data.due_date, notes=(data.notes or "").strip() or None)
    db.add(row); db.flush()
    audit(db, user.username, "create", "vaccination", row.id, f"{row.vaccine_name} due {row.due_date}", tenant_id(user))
    db.commit(); db.refresh(row)
    return row_dict(row)


def own_vaccination(db: Session, user: User, vaccination_id: str) -> Vaccination:
    row = scoped(db, Vaccination, user).filter(Vaccination.id == vaccination_id).first()
    if not row: raise HTTPException(404, "Vaccination not found")
    return row


@app.put("/api/v1/vaccinations/{vaccination_id}")
def update_vaccination(vaccination_id: str, data: VaccinationUpdate, db: Session = Depends(get_db), user: User = Depends(current_user)):
    row = own_vaccination(db, user, vaccination_id)
    if row.due_date != data.due_date:
        row.reminded_at = None  # a reminder sent for the old date no longer counts
    row.vaccine_name = data.vaccine_name.strip(); row.due_date = data.due_date
    row.notes = (data.notes or "").strip() or None
    audit(db, user.username, "update", "vaccination", row.id, f"{row.vaccine_name} due {row.due_date}", tenant_id(user))
    db.commit(); db.refresh(row)
    return row_dict(row)


@app.patch("/api/v1/vaccinations/{vaccination_id}/status")
def vaccination_status(vaccination_id: str, status: str = Query(...), db: Session = Depends(get_db), user: User = Depends(current_user)):
    row = own_vaccination(db, user, vaccination_id)
    if status not in {"due", "given"}: raise HTTPException(422, "Invalid status")
    row.status = status
    row.given_date = date.today() if status == "given" else None
    audit(db, user.username, "update", "vaccination", row.id, f"{row.vaccine_name} marked {status}", tenant_id(user))
    db.commit(); db.refresh(row)
    return row_dict(row)


@app.patch("/api/v1/vaccinations/{vaccination_id}/reminded")
def vaccination_reminded(vaccination_id: str, db: Session = Depends(get_db), user: User = Depends(current_user)):
    """Records that staff opened a WhatsApp reminder; the message itself is sent from the clinic's own WhatsApp."""
    row = own_vaccination(db, user, vaccination_id)
    row.reminded_at = datetime.utcnow()
    audit(db, user.username, "remind", "vaccination", row.id, f"WhatsApp reminder opened for {row.vaccine_name}", tenant_id(user))
    db.commit(); db.refresh(row)
    return row_dict(row)


@app.get("/api/v1/invoices")
def invoices(db: Session = Depends(get_db), user: User = Depends(current_user)):
    return [row_dict(r) for r in scoped(db, Invoice, user).order_by(Invoice.created_at.desc()).all()]


@app.post("/api/v1/invoices")
def create_invoice(data: InvoiceIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    if not scoped(db, Patient, user).filter(Patient.id == data.patient_id).first(): raise HTTPException(404, "Patient not found")
    if data.encounter_id and not scoped(db, Encounter, user).filter(Encounter.id == data.encounter_id).first(): raise HTTPException(404, "Encounter not found")
    invoice = Invoice(clinic_id=tenant_id(user), invoice_number=f"INV-{datetime.utcnow().strftime('%Y%m%d%H%M%S')}-{secrets.token_hex(2).upper()}", patient_id=data.patient_id, encounter_id=data.encounter_id, invoice_type=data.invoice_type, subtotal=data.amount, tax=0, discount=0, grand_total=data.amount)
    db.add(invoice); db.flush()
    audit(db, user.username, "create", "invoice", invoice.id, f"Invoice created for {data.amount}", tenant_id(user))
    db.commit(); db.refresh(invoice)
    return row_dict(invoice)


@app.post("/api/v1/payments")
def create_payment(data: PaymentIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    if bool(data.invoice_id) == bool(data.sale_id): raise HTTPException(422, "Payment must target exactly one invoice or sale")
    if data.invoice_id:
        target = scoped(db, Invoice, user).filter(Invoice.id == data.invoice_id).first()
        if not target: raise HTTPException(404, "Invoice not found")
        max_amount = target.grand_total
    else:
        target = scoped(db, Sale, user).filter(Sale.id == data.sale_id).first()
        if not target: raise HTTPException(404, "Sale not found")
        max_amount = target.grand_total
    paid = sum(p.amount for p in db.query(Payment).filter((Payment.invoice_id == data.invoice_id) if data.invoice_id else (Payment.sale_id == data.sale_id)).all())
    if paid + data.amount > max_amount + 0.001: raise HTTPException(409, "Payment exceeds outstanding balance")
    payment = Payment(**data.model_dump())
    db.add(payment); db.flush()
    target.status = "posted" if paid + data.amount >= max_amount - 0.001 else "draft"
    audit(db, user.username, "create", "payment", payment.id, f"Payment {data.amount} received", tenant_id(user))
    db.commit(); db.refresh(payment)
    return row_dict(payment)


@app.get("/api/v1/reports/summary")
def report_summary(db: Session = Depends(get_db), user: User = Depends(current_user)):
    patient_count = scoped(db, Patient, user).count()
    appointment_count = scoped(db, Appointment, user).count()
    encounter_count = scoped(db, Encounter, user).count()
    sales_total = db.query(func.coalesce(func.sum(Sale.grand_total), 0)).filter(Sale.clinic_id == tenant_id(user)).scalar() or 0
    invoice_total = db.query(func.coalesce(func.sum(Invoice.grand_total), 0)).filter(Invoice.clinic_id == tenant_id(user)).scalar() or 0
    low_stock = scoped(db, Medicine, user).filter(Medicine.stock_quantity < 20).count()
    today = date.today()
    expired_count = scoped(db, Medicine, user).filter(Medicine.expiry_date < today).count()
    expiring_30_count = scoped(db, Medicine, user).filter(Medicine.expiry_date >= today, Medicine.expiry_date <= today + timedelta(days=30)).count()
    appointment_statuses = {status_name: scoped(db, Appointment, user).filter(Appointment.status == status_name).count() for status_name in ('booked','arrived','in_progress','completed','cancelled','no_show')}
    lab_statuses = {status_name: scoped(db, LabOrder, user).filter(LabOrder.status == status_name).count() for status_name in ('ordered','collected','processing','completed','cancelled')}
    sale_statuses = {'draft': scoped(db, Sale, user).filter(Sale.status == 'draft').count(), 'posted': scoped(db, Sale, user).filter(Sale.status == 'posted').count()}
    return {"patients": patient_count, "appointments": appointment_count, "encounters": encounter_count, "sales": round(sales_total, 2), "invoice_revenue": round(invoice_total, 2), "low_stock": low_stock, "expired_medicines": expired_count, "expiring_soon": expiring_30_count, "appointment_statuses": appointment_statuses, "lab_statuses": lab_statuses, "sale_statuses": sale_statuses}


@app.get("/api/v1/audit")
def audit_log(db: Session = Depends(get_db), user: User = Depends(current_user)):
    if user.role != "admin": raise HTTPException(403, "Administrator role required")
    return [row_dict(r) for r in scoped(db, AuditEvent, user).order_by(AuditEvent.occurred_at.desc()).all()]


@app.patch("/api/v1/medicines/{medicine_id}/stock")
def adjust_medicine_stock(medicine_id: str, data: StockAdjustmentIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    medicine = scoped(db, Medicine, user).filter(Medicine.id == medicine_id).first()
    if not medicine:
        raise HTTPException(404, "Medicine not found")
    if data.quantity_delta == 0:
        raise HTTPException(422, "Stock quantity change cannot be zero")
    new_quantity = medicine.stock_quantity + data.quantity_delta
    if new_quantity < 0:
        raise HTTPException(409, "Adjustment would make stock negative")
    medicine.stock_quantity = new_quantity
    audit(db, user.username, "stock_adjustment", "medicine", medicine.id,
          f"{data.quantity_delta:+g} units; {data.reason}", tenant_id(user))
    db.commit(); db.refresh(medicine)
    return row_dict(medicine)


@app.get("/api/v1/medicines/notifications/expiry")
def medicine_expiry_notifications(db: Session = Depends(get_db), user: User = Depends(current_user)):
    today = date.today()
    expired=[]; expiring_30=[]; expiring_90=[]; low_stock=[]
    for medicine in scoped(db, Medicine, user).filter(Medicine.is_active == True).all():
        row=row_dict(medicine)
        if medicine.expiry_date:
            days=(medicine.expiry_date-today).days
            if days < 0: expired.append(row)
            elif days <= 30: expiring_30.append(row)
            elif days <= 90: expiring_90.append(row)
        if medicine.stock_quantity < 20: low_stock.append(row)
    return {"expired": expired, "expiring_30_days": expiring_30, "expiring_90_days": expiring_90, "low_stock": low_stock}


def tenant_id(user: User) -> str:
    if not user.clinic_id:
        raise HTTPException(403, "User is not assigned to a clinic")
    return user.clinic_id


def scoped(db: Session, model, user: User):
    query = db.query(model)
    if hasattr(model, "clinic_id"):
        query = query.filter(model.clinic_id == tenant_id(user))
    return query
