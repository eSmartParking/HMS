import json
import os
import random
import urllib.error
import urllib.request

# Needs a backend started with HMS_DEMO_SEED=1. Set HMS_TEST_API to test another address.
BASE = os.getenv("HMS_TEST_API", "http://127.0.0.1:8000/api/v1")


def request(method, path, body=None, token=None):
    data = json.dumps(body).encode() if body is not None else None
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    req = urllib.request.Request(BASE + path, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req) as response:
            return response.status, json.loads(response.read().decode())
    except urllib.error.HTTPError as exc:
        payload = json.loads(exc.read().decode())
        return exc.code, payload


status, login = request("POST", "/auth/login", {"username": "admin", "password": "Admin123!"})
assert status == 200
token = login["access_token"]
suffix = random.randint(10000, 99999)

status, patient = request("POST", "/patients", {
    "patient_number": f"TEST-{suffix}", "first_name": "Random", "last_name": f"Child{suffix}",
    "date_of_birth": "2021-08-12", "sex": "male", "phone": f"9{suffix}",
    "guardian_name": "Test Guardian", "guardian_phone": f"9{suffix}", "allergies": "None"
}, token)
assert status == 200

_, departments = request("GET", "/departments", token=token)
_, practitioners = request("GET", "/practitioners", token=token)
_, medicines = request("GET", "/medicines", token=token)
_, tests = request("GET", "/lab/tests", token=token)

status, appointment = request("POST", "/appointments", {
    "patient_id": patient["id"], "practitioner_id": practitioners[0]["id"],
    "department_id": departments[0]["id"], "scheduled_start": "2026-12-14T10:30:00",
    "reason": "Randomized end-to-end test"
}, token)
assert status == 200

status, encounter = request("POST", "/encounters", {
    "patient_id": patient["id"], "practitioner_id": practitioners[0]["id"],
    "appointment_id": appointment["id"], "chief_complaint": "Fever", "vitals": "Temp 37.8 C",
    "clinical_notes": "End-to-end test", "diagnoses": "Viral fever"
}, token)
assert status == 200

status, prescription = request("POST", "/prescriptions", {
    "encounter_id": encounter["id"], "instructions": "Take after food",
    "items": [{"medicine_text": "Paracetamol 250 mg", "dose": "5 ml", "frequency": "Every 8 hours", "duration": "3 days"}]
}, token)
assert status == 200
status, prescription = request("PATCH", f"/prescriptions/{prescription['id']}/sign", token=token)
assert status == 200 and prescription["status"] == "signed"

status, sale = request("POST", "/sales", {
    "patient_id": patient["id"], "prescription_id": prescription["id"], "discount": 5,
    "items": [{"medicine_id": medicines[0]["id"], "quantity": 1, "unit_price": medicines[0]["selling_rate"]}]
}, token)
assert status == 200
status, sale = request("PATCH", f"/sales/{sale['id']}/post", token=token)
assert status == 200 and sale["status"] == "posted"

status, lab_order = request("POST", "/lab/orders", {
    "patient_id": patient["id"], "encounter_id": encounter["id"], "test_id": tests[0]["id"]
}, token)
assert status == 200
status, lab_order = request("PATCH", f"/lab/orders/{lab_order['id']}/result", {
    "status": "completed", "result_text": "Normal", "result_value": "Normal", "reference_range": "Normal"
}, token)
assert status == 200 and lab_order["status"] == "completed"

status, invoice = request("POST", "/invoices", {
    "patient_id": patient["id"], "encounter_id": encounter["id"], "amount": 350, "invoice_type": "consultation"
}, token)
assert status == 200
status, payment = request("POST", "/payments", {
    "invoice_id": invoice["id"], "amount": 350, "method": "upi", "reference_number": f"UPI-{suffix}"
}, token)
assert status == 200

status, duplicate = request("POST", "/patients", {
    "patient_number": patient["patient_number"], "first_name": "Duplicate", "last_name": "Patient",
    "date_of_birth": "2020-01-01", "sex": "female"
}, token)
assert status == 409

status, summary = request("GET", "/reports/summary", token=token)
assert status == 200
print(json.dumps({"patient": patient["patient_number"], "appointment": appointment["status"],
                  "encounter": encounter["status"], "prescription": prescription["status"],
                  "sale": sale["status"], "lab": lab_order["status"], "payment": payment["amount"],
                  "summary": summary}, indent=2))
