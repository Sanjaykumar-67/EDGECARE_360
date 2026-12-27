# EdgeCare 360 — Final Demo Guide

Open `http://localhost:5173` in a browser. Use synthetic accounts only.

## Repeatable End-to-End Demo Script

1. **Cloud Control Plane (`super-admin@edgecare.test`)**:
   - Select **Cloud platform** on login.
   - Review **Infrastructure** (all 4 services `ok` / `connected`).
   - Open **Hospitals** and **Edge registry** to show Hospitals A, B, and C.
   - Open **Analytics & alerts** to show aggregated non-PHI metrics, `asOf` completeness badge, CSV export, notifications, and immutable audit logs.
2. **Hospital A Edge (`admin@hospital-a.test`)**:
   - Sign out and select **Hospital edge → Hospital A (Northstar General)**.
   - Open **Departments** / **Staff accounts** to show hospital-scoped configuration.
   - Open **Patients & EHR**: register a synthetic patient, add an encounter, create a **multi-item prescription** (use `+ Add medication`), upload a PDF/TXT lab report (stored in persistent Docker volume `hospital-a-labs`), download it, and verify the chronological timeline.
   - Open **Appointments**: configure doctor availability, book an appointment using available slots, advance status (`CONFIRMED → CHECKED_IN → IN_PROGRESS → COMPLETED`), and inspect history.
   - Open **HospitalFlow ER**: register an emergency case (known or unidentified), assign urgency & doctor, create/view a ward & bed, admit the patient (row-locked), transfer, and discharge.
3. **MedSync Cross-Hospital Exchange (Hospital A → Hospital B)**:
   - At Hospital A, open **MedSync exchange → Consent management**, grant consent for Hospital B (`continuity_of_care`, `demographics` + `encounters`).
   - Open **Edge & sync** and click **Sync now** (verify event moves from `Local · Pending sync` to `Cloud-confirmed`).
   - Switch to **Hospital B**, open **MedSync exchange → Cross-hospital exchange**, search the patient identifier in the MPI, and click **Request record** to retrieve authorized records.
   - Revoke the consent at Hospital A and verify Hospital B is immediately denied (`403`).
4. **Offline Mode & Recovery Demo**:
   - Run `docker compose stop cloud-api`.
   - Within seconds, Hospital A's topbar badge switches to **OFFLINE** and displays the global offline banner.
   - Register a new patient at Hospital A → succeeds locally (`201`), queued as `PENDING` in **Edge & sync**.
   - Attempt a cross-hospital record request at Hospital B → fails closed (`503`).
   - Run `docker compose start cloud-api` → Hospital A detects **ONLINE**, syncs pending events to `SYNCED`, and Cloud Analytics updates.
