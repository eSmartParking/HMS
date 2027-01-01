from datetime import datetime
from uuid import uuid4
from sqlalchemy import Boolean, Column, Date, DateTime, Float, ForeignKey, String, Text, UniqueConstraint
from .database import Base

def uid(): return str(uuid4())

class User(Base):
    __tablename__ = "users"
    id = Column(String, primary_key=True, default=uid)
    clinic_id = Column(String, ForeignKey("clinics.id"), nullable=True)
    username = Column(String, nullable=False)
    password_hash = Column(String, nullable=False)
    display_name = Column(String, nullable=False)
    role = Column(String, nullable=False)
    is_active = Column(Boolean, default=True)
    __table_args__ = (UniqueConstraint("clinic_id", "username", name="uq_user_clinic_username"),)

class StaffIdentity(Base):
    __tablename__ = "staff_identities"
    supabase_user_id = Column(String(36), primary_key=True)
    user_id = Column(String, ForeignKey("users.id"), nullable=False, unique=True)

class Patient(Base):
    __tablename__ = "patients"
    id = Column(String, primary_key=True, default=uid)
    clinic_id = Column(String, ForeignKey("clinics.id"), nullable=True)
    patient_number = Column(String, nullable=False)
    first_name = Column(String, nullable=False)
    last_name = Column(String, nullable=False)
    date_of_birth = Column(Date, nullable=False)
    sex = Column(String, nullable=False)
    phone = Column(String)
    address = Column(Text)
    guardian_name = Column(String)
    guardian_phone = Column(String)
    blood_group = Column(String)
    allergies = Column(Text)
    created_at = Column(DateTime, default=datetime.utcnow)
    __table_args__ = (UniqueConstraint("clinic_id", "patient_number", name="uq_patient_clinic_number"),)

class Department(Base):
    __tablename__ = "departments"
    id = Column(String, primary_key=True, default=uid)
    clinic_id = Column(String, ForeignKey("clinics.id"), nullable=True)
    code = Column(String, nullable=False)
    name = Column(String, nullable=False)
    is_active = Column(Boolean, default=True)
    __table_args__ = (UniqueConstraint("clinic_id", "code", name="uq_department_clinic_code"),)

class Practitioner(Base):
    __tablename__ = "practitioners"
    id = Column(String, primary_key=True, default=uid)
    clinic_id = Column(String, ForeignKey("clinics.id"), nullable=True)
    full_name = Column(String, nullable=False)
    qualification = Column(String)
    department_id = Column(String, ForeignKey("departments.id"))
    is_active = Column(Boolean, default=True)

class Appointment(Base):
    __tablename__ = "appointments"
    id = Column(String, primary_key=True, default=uid)
    clinic_id = Column(String, ForeignKey("clinics.id"), nullable=True)
    patient_id = Column(String, ForeignKey("patients.id"), nullable=False)
    practitioner_id = Column(String, ForeignKey("practitioners.id"))
    department_id = Column(String, ForeignKey("departments.id"), nullable=False)
    scheduled_start = Column(DateTime, nullable=False)
    status = Column(String, default="booked")
    reason = Column(Text)
    created_at = Column(DateTime, default=datetime.utcnow)
    visit_mode = Column(String, default="offline")

class Encounter(Base):
    __tablename__ = "encounters"
    id = Column(String, primary_key=True, default=uid)
    encounter_number = Column(String, unique=True, nullable=False)
    patient_id = Column(String, ForeignKey("patients.id"), nullable=False)
    practitioner_id = Column(String, ForeignKey("practitioners.id"), nullable=False)
    appointment_id = Column(String, ForeignKey("appointments.id"))
    chief_complaint = Column(Text)
    clinical_notes = Column(Text)
    status = Column(String, default="open")
    vitals = Column(Text)
    diagnoses = Column(Text)
    created_at = Column(DateTime, default=datetime.utcnow)
    clinic_id = Column(String, ForeignKey("clinics.id"), nullable=True)

class Prescription(Base):
    __tablename__ = "prescriptions"
    id = Column(String, primary_key=True, default=uid)
    encounter_id = Column(String, ForeignKey("encounters.id"), nullable=False)
    prescription_number = Column(String, unique=True, nullable=False)
    status = Column(String, default="draft")
    instructions = Column(Text)
    created_at = Column(DateTime, default=datetime.utcnow)
    clinic_id = Column(String, ForeignKey("clinics.id"), nullable=True)

class PrescriptionItem(Base):
    __tablename__ = "prescription_items"
    id = Column(String, primary_key=True, default=uid)
    prescription_id = Column(String, ForeignKey("prescriptions.id"), nullable=False)
    medicine_text = Column(String, nullable=False)
    dose = Column(String)
    frequency = Column(String)
    duration = Column(String)

class Medicine(Base):
    __tablename__ = "medicines"
    id = Column(String, primary_key=True, default=uid)
    sku = Column(String, nullable=False)
    __table_args__ = (UniqueConstraint("clinic_id", "sku", name="uq_medicine_clinic_sku"),)
    brand_name = Column(String, nullable=False)
    generic_name = Column(String)
    strength = Column(String)
    dosage_form = Column(String)
    mrp = Column(Float, default=0)
    selling_rate = Column(Float, default=0)
    stock_quantity = Column(Float, default=0)
    expiry_date = Column(Date)
    is_active = Column(Boolean, default=True)
    clinic_id = Column(String, ForeignKey("clinics.id"), nullable=True)

class Sale(Base):
    __tablename__ = "sales"
    id = Column(String, primary_key=True, default=uid)
    invoice_number = Column(String, unique=True, nullable=False)
    patient_id = Column(String, ForeignKey("patients.id"))
    prescription_id = Column(String, ForeignKey("prescriptions.id"))
    subtotal = Column(Float, default=0)
    discount = Column(Float, default=0)
    tax = Column(Float, default=0)
    grand_total = Column(Float, default=0)
    status = Column(String, default="draft")
    created_at = Column(DateTime, default=datetime.utcnow)
    clinic_id = Column(String, ForeignKey("clinics.id"), nullable=True)

class SaleItem(Base):
    __tablename__ = "sale_items"
    id = Column(String, primary_key=True, default=uid)
    sale_id = Column(String, ForeignKey("sales.id"), nullable=False)
    medicine_id = Column(String, ForeignKey("medicines.id"), nullable=False)
    quantity = Column(Float, nullable=False)
    unit_price = Column(Float, nullable=False)

class Invoice(Base):
    __tablename__ = "invoices"
    id = Column(String, primary_key=True, default=uid)
    invoice_number = Column(String, unique=True, nullable=False)
    patient_id = Column(String, ForeignKey("patients.id"))
    encounter_id = Column(String, ForeignKey("encounters.id"))
    invoice_type = Column(String, nullable=False)
    status = Column(String, default="draft")
    subtotal = Column(Float, default=0)
    tax = Column(Float, default=0)
    discount = Column(Float, default=0)
    grand_total = Column(Float, default=0)
    created_at = Column(DateTime, default=datetime.utcnow)
    clinic_id = Column(String, ForeignKey("clinics.id"), nullable=True)

class Payment(Base):
    __tablename__ = "payments"
    id = Column(String, primary_key=True, default=uid)
    invoice_id = Column(String, ForeignKey("invoices.id"))
    sale_id = Column(String, ForeignKey("sales.id"))
    amount = Column(Float, nullable=False)
    method = Column(String, nullable=False)
    reference_number = Column(String)
    received_at = Column(DateTime, default=datetime.utcnow)

class LabTest(Base):
    __tablename__ = "lab_tests"
    id = Column(String, primary_key=True, default=uid)
    test_code = Column(String, nullable=False)
    __table_args__ = (UniqueConstraint("clinic_id", "test_code", name="uq_labtest_clinic_code"),)
    test_name = Column(String, nullable=False)
    specimen_type = Column(String)
    price = Column(Float, default=0)
    clinic_id = Column(String, ForeignKey("clinics.id"), nullable=True)

class LabOrder(Base):
    __tablename__ = "lab_orders"
    id = Column(String, primary_key=True, default=uid)
    patient_id = Column(String, ForeignKey("patients.id"), nullable=False)
    encounter_id = Column(String, ForeignKey("encounters.id"))
    test_id = Column(String, ForeignKey("lab_tests.id"), nullable=False)
    status = Column(String, default="ordered")
    result_text = Column(Text)
    result_value = Column(String)
    reference_range = Column(String)
    ordered_at = Column(DateTime, default=datetime.utcnow)
    clinic_id = Column(String, ForeignKey("clinics.id"), nullable=True)

class AuditEvent(Base):
    __tablename__ = "audit_events"
    id = Column(String, primary_key=True, default=uid)
    actor = Column(String)
    event_type = Column(String, nullable=False)
    entity_type = Column(String, nullable=False)
    entity_id = Column(String)
    details = Column(Text)
    occurred_at = Column(DateTime, default=datetime.utcnow)
    clinic_id = Column(String, ForeignKey("clinics.id"), nullable=True)

class Clinic(Base):
    __tablename__ = "clinics"
    id = Column(String, primary_key=True, default=uid)
    code = Column(String, unique=True, nullable=False)
    name = Column(String, nullable=False)
    subdomain = Column(String, unique=True, nullable=False)
    is_active = Column(Boolean, default=True)

class Vaccination(Base):
    __tablename__ = "vaccinations"
    id = Column(String, primary_key=True, default=uid)
    clinic_id = Column(String, ForeignKey("clinics.id"), nullable=True)
    patient_id = Column(String, ForeignKey("patients.id"), nullable=False)
    vaccine_name = Column(String, nullable=False)
    due_date = Column(Date, nullable=False)
    status = Column(String, default="due")
    given_date = Column(Date)
    notes = Column(Text)
    reminded_at = Column(DateTime)
    created_at = Column(DateTime, default=datetime.utcnow)
