# Software Requirements Specification (SRS) — Task 5

**Project:** LiveClass AI — Web-Based Teaching Tool  
**Standard:** IEEE 830 / ISO/IEC/IEEE 29148 Adapted  

---

## 1. Introduction

### 1.1 Purpose
This Software Requirements Specification (SRS) defines the functional and non-functional requirements for **LiveClass AI**, an end-to-end web-based classroom management and learning enhancement platform designed for lecturers and students.

### 1.2 Product Vision & Core Classroom Workflow
When a user enters the web platform via the **general root URL (`/`)** and signs in (Google or email/password), they land on the **Course Directory (`📚 All Courses`) screen** displaying a grid of their courses (with live session badges, course codes, descriptions, and enrolled counts), from which they select a course to enter (or create a new course / scan a course QR code). When entering via a **specific deep link** (`?qr=...`, `?courseId=...`, or `?pollId=...`), the user is routed directly into that course's workspace.

At the beginning of a lecture, the lecturer (`ADMIN` role) selects or creates a course from the Course Directory, opens a live session, and projects the session QR code on the classroom projector. Students sign in (Google account or email/password — self-registration is supported) and scan the QR code using their smartphones:
- On the **first lecture of the course**, scanning the QR code automatically **enrolls** the student in the course and records their GPS-verified attendance.
- From the **second lecture onward**, the course permanently appears on the student's **Course Directory** and **"My Courses"** dashboard; students can either scan the session QR code or select the course from the Course Directory on the general website link to mark attendance (which still verifies an active session + GPS proximity).
- Users can return to the full Course Directory at any time by clicking **`📚 All Courses`** in the sidebar.
- Through the same unified course/session view, students can ask **live or post-lecture questions (with optional anonymity)**, vote in **on-the-spot multiple-choice polls**, view **published AI lecture summaries**, and view/download the lecturer's **assignment guideline files/links** to submit **homework (any file, link/URL, or written response) before an optional due date and request on-demand, rubric-based critical LLM grading and peer comparisons across any academic discipline**.

---

## 2. Overall Description

### 2.1 User Classes and Characteristics
1. **Lecturer (`ADMIN`)**:
   - Connects their laptop to the classroom projector and optionally connects their smartphone as an `ADMIN` mobile companion (e.g., to snap a live classroom photo that syncs to the laptop screen).
   - Manages multiple courses, opens live sessions, audits attendance (including manual overrides, per-student attendance history filtering across all lectures, and CSV/Excel export), answers live/offline questions, launches multiple-choice polls, records/uploads lectures, edits and publishes AI summaries, and configures homework assignments.
2. **Student (`STUDENT`)**:
   - Uses a smartphone or laptop browser with zero installation (KISS).
   - Signs in via Google OAuth or email/password (or self-registers), enrolls via first QR scan, marks GPS-verified attendance, asks questions (named or anonymous, live or offline), votes in multiple-choice polls, reads published lecture summaries, and submits homework with on-demand LLM peer comparison.

---

## 3. Functional Requirements (FR)

### 3.1 Authentication, Role Resolution & Multi-Course Enrollment
- **FR-01 (Sign-In)**: The system shall authenticate users via Google OAuth 2.0 (server-verified Google Identity Services ID tokens) or via email + password, including self-registration without a Gmail account.
- **FR-02 (Per-User Roles)**: Each user has a fixed role stored in the database. New users default to `STUDENT`; lecturers (seeded accounts or verified Google emails in the `ADMIN_EMAILS` whitelist) are `ADMIN`. Users cannot change their own role.
- **FR-03 (Multi-Course Management & First-Scan Auto-Enrollment)**: Lecturers (`ADMIN`) shall be able to create and manage multiple courses. When a student scans a course session QR code in the first lecture, the system shall automatically enroll the student in that course (`enrollments` table) so it appears on their **Course Directory** and **"My Courses"** dashboard on every future login.
- **FR-03b (General Link Course Directory Landing Screen)**: When a user accesses the site via the general root link (`/`, without `?qr=`, `?courseId=`, or `?pollId=` query parameters), the system shall display a dedicated **Course Directory (`#coursesScreen`)** listing all relevant courses as interactive cards showing the course code, name, description, live session status (`🟢 Live Class Active` / `⚪ Offline`), and enrolled student count, with actions to enter a course, create a new course (`ADMIN`), or scan a course QR code (`STUDENT`). Users shall also be able to return to this screen at any time via the **`📚 All Courses`** button in the navigation sidebar.
- **FR-04 (Subsequent Lecture Check-In)**: Enrolled students shall be able to mark attendance in subsequent lectures either by scanning the session QR code OR by selecting the course from the **Course Directory / "My Courses"** dashboard while a live session is active, subject to the same GPS proximity check.

### 3.2 Feature 1: Dual-Factor Attendance, Phone-to-PC Photo Audit & History Filter
- **FR-05 (Live Session & Real GPS Geofence)**: Starting a live session shall query the lecturer's real device GPS coordinates via `navigator.geolocation.getCurrentPosition({ enableHighAccuracy: true, maximumAge: 0 })` and generate a session QR code and link. If GPS access is blocked or denied on the lecturer's device, session creation is blocked and a clear error banner is displayed.
- **FR-06 (Real Device GPS & Haversine Verification)**: When a student checks in, the client shall query the device's real GPS coordinates (`navigator.geolocation`) without hardcoded demo offsets. If GPS permission is blocked, unavailable, or denied, the client shall display an explicit error alert. Both `/api/sessions/start` and `AttendanceService.checkInStudent()` enforce finite numeric coordinates and calculate the Haversine distance between the student's GPS coordinates and the lecturer's classroom coordinates. Check-ins within the fixed 50m classroom radius are marked `PRESENT` (`verified: true`); check-ins beyond the 50m radius are marked `OUT_OF_RANGE`.
- **FR-07 (Phone-to-Desktop AI Classroom Photo Headcount & On-Demand Preview Toggle)**: The lecturer (logged in as `ADMIN` on their smartphone or PC) shall be able to capture a real photo of the classroom using the camera or upload an existing image file (with no synthetic demo photo option). The image is preserved at high resolution (up to `1600px` maintaining native aspect ratio) and analyzed by **Google Gemini Vision** (`detectPeopleInClassroomPhoto`, with automatic fallback to client-side multi-scale Face-API `SSD MobileNetV1` + `COCO-SSD` upper-body fusion) to detect each student's head/face bounding box, apply a **+10% headcount compensation factor** ($N_{\text{photo}} = \text{round}(N_{\text{detected}} \times 1.10)$) for occluded students, and **synchronize in real time via WebSockets to the lecturer's PC dashboard**. To prevent visual clutter on the projector, the annotated image shall remain collapsed by default and be viewable on demand via a **"🖼️ Show Photo / 🙈 Hide Photo"** toggle button.
- **FR-08 (Over-Registration Fraud Alert & Manual Override)**: If the number of digitally checked-in students ($N_{\text{digital}}$) exceeds the AI photo headcount ($N_{\text{photo}}$), the lecturer's dashboard shall display a prominent discrepancy alert (`Registered: X > Counted in Photo: Y`). The lecturer shall be able to manually toggle/edit any student's attendance status (`Present` / `Absent`) directly in the table.
- **FR-09 (Attendance History, Per-Student Filtering & CSV Export)**: The lecturer shall have an **Online Attendance History Spreadsheet** view supporting:
  - Filtering by a **specific student** across all lectures of the course (showing attendance rate and per-session status).
  - Filtering by **lecture session**.
  - 1-click **Offline Spreadsheet Export (`.csv` / Excel)**.

### 3.3 Feature 2: Projector-First Live & Offline Q&A (Anonymity, Threaded Replies, Bidirectional OS Push & Lecturer History)
- **FR-10 (Named or Anonymous Question Submission)**: Students shall be able to submit questions via the session/course link and toggle whether their question is displayed with their name or **Anonymously**.
- **FR-11 (Lecturer OS Push Notification Outside Browser & Projector Popup)**: Whenever a student submits a question (live or offline, across any course), the lecturer's client shall immediately:
  - Play an audible notification chime (via Web Audio API).
  - Trigger a native **OS Push Notification** (`new Notification` + Service Worker `public/sw.js` with `requireInteraction: true`) visible even when the lecturer is outside the website (e.g., presenting PowerPoint/PDF slides or in another window). Clicking the OS push notification focuses the browser and switches to the course's Questions tab.
  - Display an in-app floating push toast and a projector popup modal where the lecturer can either type an immediate written reply or answer verbally and click **"Answered Verbally / Dismiss"**.
- **FR-12 (In-Site Threaded Replies & OS Push Notification to the Asking Student)**: Lecturers and students shall be able to post written replies and follow-up comments on questions directly inside the site (`question_replies` table). When a question receives a reply (`question:replied`), the system shall immediately send an **OS Push Notification**, audio chime, floating toast banner, and unread tab badge to the specific student who asked the question (`target_student_id`), even if that student is outside the browser window.
- **FR-12b (Lecturer Question History Filtering & CSV Export)**: The lecturer shall be able to view and search the full Question History in a clean interface supporting filters by scope (`Current Course` / `All My Courses`), session/lecture (`All Lectures`, `Live Only`, `Offline Only`, or a specific lecture session), status (`Pending`, `Answered in Writing`, `Answered Verbally`), author (`All Students`, `Anonymous Only`, or a specific student), free-text search, and 1-click `.csv` export (`GET /api/questions/history-export.csv`).

### 3.4 Feature 3: On-the-Spot Multiple-Choice (KISS) Polls (Single & Multi-Select)
- **FR-13 (Instant Poll Creation with Per-Option Inputs & Multi-Select Toggle)**: The lecturer shall be able to create a live poll by typing a question, adding or removing individual option input fields (`+ Add Option` button, minimum 2 options), and optionally enabling **"Allow students to select multiple options"** (`allow_multiple = true`).
- **FR-14 (Session Link & Direct QR Voting — Single or Multiple Selection)**: The active poll shall pop up automatically on the smartphones of students already inside the session link AND provide a direct QR code for immediate scanning. In single-choice polls (`allow_multiple = false`), tapping an option casts the vote immediately; in multi-select polls (`allow_multiple = true`), students can check multiple options and submit/update their combined selection.
- **FR-15 (Projector-Only Live Results)**: Once a student submits their vote(s), their phone displays a clean confirmation (*"Vote Recorded"*), while the live bar-chart distribution updates in real time **exclusively on the lecturer's projected screen**.

### 3.5 Feature 4: Live Recording / Upload & ML Summary with Approval Workflow
- **FR-16 (Live Recording or File Upload)**: The lecturer shall be able to click **"Start Recording"** (capturing live lecture speech/audio in the browser) OR upload a recorded lecture file/transcript.
- **FR-17 (LLM Summary Incorporating Live Q&A)**: The LLM service shall generate a structured summary of the lecture (Executive Overview, Core Concepts, Action Items) and automatically integrate a section summarizing the **Questions Asked During the Lecture**.
- **FR-18 (Lecturer Edit & Publish to Course)**: The generated summary is initially saved as a **Draft** for the lecturer to review/edit. Once the lecturer clicks **"Publish to Course"**, all enrolled students can view the summary organized by lecture date on their course page.

### 3.6 Feature 5: Configurable Multi-Disciplinary Homework, Guideline Files/Links, Optional Deadlines & Rigorous LLM Peer Comparison
- **FR-19 (Lecturer Guideline File/Link, Optional Due Date & Configurable Submission Format)**: When opening a new homework assignment (across any academic discipline), the lecturer shall be able to:
  - Upload an **Instruction / Guideline File** (questions sheet, project instructions, PDF, document, image, or text stored in `reference_file_name`, `reference_file_content`, `reference_file_data_url`, `reference_file_mime`) and/or attach an **Instruction / Reference Link** (`reference_url`) that is displayed and downloadable on every student's assignment card.
  - Set an **optional submission deadline (`due_date`)** (`datetime-local` or date). If left empty, the assignment has no deadline (`📅 No Deadline`). If set, the system displays the deadline badge (`📅 Submit By: ...`) and automatically disables and blocks student submissions once the deadline passes (`isAssignmentPastDue()`).
  - Specify the allowed student submission format: `BOTH` (File Upload, Link / URL, or Written Text), `FILE_OR_TEXT` (File Upload or Written Text Only), or `GITHUB_ONLY` / `LINK_ONLY` (Any Link / URL Only, such as Google Docs, Drive, Canva, website, or Git repository).
- **FR-20 (On-Demand Rigorous LLM Grading Anchored to Lecturer Guidelines & Anonymous Cohort Comparison)**: After uploading a solution file (`file_name`, `file_data_url`, `file_mime`), providing a link (`repo_url`), or writing their answers (`content`), a student can click **"Get AI Grade & Review"** at any time. The system extracts text from any public URL (both the lecturer's instruction link and the student's submitted link via `fetchUrlReferenceSummary()`), attaches any PDF/image files inline, and invokes `LLMService.reviewAndCompareHomework()` using token-optimized English system prompts (responding in the assignment's language). The LLM evaluates the submission in a **strict, critical, yet fair mode** strictly against the lecturer's guideline file/link/questions — providing an explicit itemized point-deduction breakdown (`0–100` realistic score scale without grade inflation) and an anonymous comparison against all peer submissions received up to that moment.
- **FR-21 (Lecturer Submission, LLM Review Inspector & Assignment Grades CSV Export)**: The lecturer shall view the assignment's attached guideline file/link and deadline status, inspect the full list of students who submitted the assignment, open/download their uploaded files or links, inspect (or re-trigger) the LLM review and peer comparison generated for each student, and export a 1-click **Grades Table CSV (`.csv` / Excel)** (`GET /api/assignments/:id/grades-export.csv`) containing all students who submitted that assignment along with their scores, grading status, submission timestamps, links/files, and AI evaluation summaries.

---

## 4. Non-Functional Requirements (NFR)
- **NFR-01 (KISS Mobile Experience)**: Zero native app installation; responsive mobile-first web UI.
- **NFR-02 (Real-Time Synchronization)**: Sub-500ms WebSocket synchronization across student phones, lecturer mobile admin camera, and lecturer desktop projector view.
- **NFR-03 (Privacy Compliance)**: No government ID numbers (ת.ז.) are stored or exported (per Assignment Q&A #6); peer homework comparisons are strictly anonymized when shown to students.
