# Alumni registry

A public, searchable directory of Arobisca alumni with verifiable digital credentials.
API routes live in `routes/registry.js`, mounted at `/arobisca-sms/registry`.

## Pages (client)

| Path | Who | Purpose |
|---|---|---|
| `/alumni` | Public | Search by name or job title, qualification, county and town |
| `/alumni/:profileNumber` | Public | Alumnus profile with verified qualifications |
| `/verify`, `/verify/:credentialId` | Public | Check a certificate by its credential ID; shows a QR code |
| `/alumni/portal/login`, `/alumni/portal` | Alumni | Activate with a one-time code, then edit contact, employment, location and privacy |
| `/admin-dashboard/alumni` | Admins | Alumni list: manage profiles and qualifications, verify or revoke, certificate designs, issue access codes |

## Data and privacy

- `AlumniProfile`: one per person. Alumni may edit only phone, email, about,
  location, employment and visibility. Names and qualifications are admin-only.
- `Credential`: one per qualification, with exams (name, date, result). Only
  `verified` credentials appear publicly. `pending` and `revoked` still resolve
  on the verify page with that status, and revoked ones show the reason.
- National ID is never public. Email and phone are hidden by default. They appear on the
  public profile page (never in search results) only when the alumnus turns on
  `visibility.showContact`.
- Alumni can hide themselves from search; their credentials still verify by ID.
  Hiding location also removes them from location searches.

## Certificates

### When a certificate is issued (live mode)

1. **Results pass.** Once every exam of a current student has a passing score (at least half
   its weight, with 0 counting as not entered), `utils/registryStudents.js` issues a
   **verified** credential (`sourceStudentId`, verified by "Exam results"). It runs after every
   results save (`PUT /students/:id/grades`, exam submission, tutor marking) and when the student
   opens their dashboard (`GET /students/:admissionNumber/certificate`). The student downloads the
   PDF from Exams on their dashboard, and the QR or verify page works straight away. Their profile
   is `enrolled: true`: it is kept out of the public directory, alumni sign-in and the admin
   Alumni list. Admins can see these students with the "Current students with a certificate"
   filter. If results are later lowered below the pass mark, the credential is revoked
   automatically, and it is reinstated if they pass again.
2. **Graduation.** The graduation sync links that same credential to the new alumni record
   instead of creating a second one, and clears `enrolled`, so the graduate appears in the
   public registry.

Opening the admin Alumni page also sweeps all students (at most every 5 minutes), to issue
certificates for results entered before this existed.

Certificates are only ever generated from **certificate designs** (`CertificateTemplate`, in
`models/certificateTemplate.js`). There is no upload for individual qualifications. An admin
uploads a blank certificate as PNG or JPG once, under **Certificate designs** on the admin screen.
They place text lines and a QR code on it, and choose which qualifications it covers, or tick
"every qualification without its own design". Every verified qualification that a design covers
gets its PDF drawn on demand in `utils/certificates.js`, so no per-person files are stored.

Text lines use placeholders such as `{fullName}`, `{qualification}`, `{awardedOn}` and
`{credentialId}`. A line is left off when one of its placeholders is empty. Positions are stored
as fractions of the design and sizes as a percentage of its width, so a sharper copy of the same
design can replace it without breaking the layout. The QR code links to the credential's verify
page.

The public `/verify/:credentialId/certificate` serves verified credentials only. Admins can
preview any credential: pending ones are stamped "PREVIEW - NOT VERIFIED" and revoked ones
"REVOKED". **Start from the Arobisca sample design** uses
`assets/certificates/arobisca-sample-background.jpg`. The script font is Great Vibes (OFL, licence
alongside it). Demo resets add the sample design as the default when demo mode has none.

## Modes

`AROBISCA_SMS_REGISTRY_MODE` (default `demo`):

- **demo**: registry collections live in a separate database
  (`AROBISCA_SMS_REGISTRY_DEMO_DB_NAME`, default `<AROBISCA_SMS_DB_NAME>_registry_demo`) filled
  with fictional alumni. Activation codes are shown on screen instead of emailed.
  Seeded alumni marked activated sign in with `Demo@2026`. Reset from the admin
  screen or with `node scripts/registry.cjs seed-demo`.
- **live**: registry collections live in the school database. Graduating a student
  (`POST /students/:id/graduate`) publishes them straight away (`utils/registryGraduates.js`).
  Their qualification is created as **verified**, because graduating is Arobisca's sign-off.
  Opening the admin Alumni page re-runs the same sync at most every 5 minutes, to catch any
  graduation whose registry step failed. `node scripts/registry.cjs sync-live` does the same
  by hand. The sync groups each person's alumni records into one profile and can be re-run
  safely. Qualifications added by hand on a profile still start as awaiting verification.

The admin **Alumni** page (`/admin-dashboard/alumni`) is the registry admin. It replaced the
old Alumni list, and each profile shows the school records behind it (fees, exam scores,
tutor). The `alumnis` collection is still the school's record, used by
reports, the newsletter and feedback.

## Going live checklist

1. Set `AROBISCA_SMS_REGISTRY_MODE=live` in the multi-tenant server's root `.env` and run `pm2 restart multi-tenant-server`.
2. Configure `AROBISCA_SMS_EMAIL` / `AROBISCA_SMS_EMAIL_PASSWORD` so alumni receive activation
   codes. Until then, admins issue codes with **Generate access code**.
3. Graduates appear automatically. Past alumni records are picked up by the first sync.
4. Add a certificate design covering the qualifications (or the sample design as the default).

Certificate design images (in `templates/`) are stored on the server disk, not in Git
or Cloudinary, under `AROBISCA_SMS_REGISTRY_UPLOAD_DIR` (default `~/arobisca-sms-registry-uploads/<mode>/`).
Include that folder in backups.
