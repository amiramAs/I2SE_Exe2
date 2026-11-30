# Main Use Cases & Client Stories — Task 6

**Project:** LiveClass AI — Web-Based Teaching Tool  

---

## 1. Use Case Diagram

```mermaid
flowchart LR
    subgraph Actors
        L["👨‍🏫 Lecturer (ADMIN - PC & Mobile)"]
        S["📱 Student (Mobile Web)"]
        AI["🤖 AI Services (Gemini LLM & CV Counter)"]
    end

    subgraph LiveClass_AI["LiveClass AI Platform"]
        UC1["UC-01: Sign-In, Browse Course Directory & First-Scan Course Enrollment"]
        UC2["UC-02: Dual-Factor Attendance (QR + GPS)"]
        UC3["UC-03: Mobile Admin Classroom Photo Count & Fraud Alert"]
        UC4["UC-04: View/Edit Attendance History & Filter by Student"]
        UC5["UC-05: Ask Anonymous/Named Question (OS Push to Lecturer Outside Site)"]
        UC6["UC-06: Reply to Question in Site (OS Push to Asking Student) & Browse Question History"]
        UC7["UC-07: Launch & Vote in Multiple-Choice KISS Poll"]
        UC8["UC-08: Record/Upload Lecture, Edit & Publish ML Summary"]
        UC9["UC-09: Submit Homework & Request On-Demand LLM Peer Comparison"]
    end

    L --> UC1
    S --> UC1
    S --> UC2
    L --> UC3
    UC3 --> AI
    L --> UC4
    S --> UC5
    UC5 --> L
    S --> UC6
    L --> UC6
    L --> UC7
    S --> UC7
    L --> UC8
    UC8 --> AI
    S --> UC8
    L --> UC9
    S --> UC9
    UC9 --> AI
```

---

## 2. Agile Client Stories (User Stories)

| ID | Actor | User Story | Acceptance Criteria |
| :--- | :--- | :--- | :--- |
| **US-01** | Student & Lecturer | *As a user entering the site via the general link (`/`), I want to land on a Course Directory screen showing all my courses (with live session status and student counts) so I can pick which course to enter, while a first-lecture QR scan takes me directly into that course and auto-enrolls me; and as a lecturer, I want to bulk-import a class student list CSV (`first name,last name,email`) with default password `1234`.* | General link (`/`) opens the Course Directory (`📚 All Courses`); lecturers can upload a CSV roster (`POST /api/admin/users/import-csv`) creating `STUDENT` accounts with default password `1234` and optionally enrolling them in a selected course; scanning a session QR link (`/?qr=...`) or using `📷 Scan Course QR` immediately invokes `POST /api/attendance/enroll-qr` (`enrollStudentByQrToken`) to enroll the student in the course and switch directly into its workspace; enrolled courses appear permanently in the directory from Lecture #2 onward. |
| **US-02** | Student & Lecturer | *As an enrolled student in Lecture #2+, I want to mark attendance via QR or the course page; and as a lecturer, I want to adjust the GPS deviation radius, disable GPS checks in a shelter/jamming situation (relying on photo audit only), or have my inaccurate PC location automatically snap to the center of the students' cluster once 5 students check in within a 50m radius.* | Server validates active session + configurable Haversine radius $R_{\text{max}}$, supports `gps_required = 0` photo-only mode, and auto-centers lecturer coordinates when $\ge 5$ students cluster within $\le 50\text{m}$. |
| **US-03** | Lecturer | *As a lecturer, I want to snap a photo of the classroom from my phone (connected as Admin) and have the AI headcount appear live on my laptop screen.* | Photo uploads to server, counts people, updates PC via Socket.IO, and alerts if `Registered > Photo Count`. |
| **US-04** | Lecturer | *As a lecturer, I want to manually edit attendance and filter the attendance history by a specific student across all lectures.* | Online table filters by student or session and exports to Excel/CSV. |
| **US-05** | Student | *As a student who is shy to interrupt, I want to send an anonymous question from my phone that triggers an OS Push Notification and chime on the lecturer's computer even when the lecturer is outside the website (presenting PowerPoint).* | Chime plays, OS push notification fires over PowerPoint (`requireInteraction: true`), and projector modal lets the lecturer reply in writing or dismiss after answering verbally. |
| **US-06** | Student & Lecturer | *As a lecturer or student, I want to reply to questions inside the website so the student who asked immediately receives an OS Push Notification, and as a lecturer I want to filter and export the full question history.* | Replying emits `question:replied` and triggers an OS push notification on the asking student's device; lecturer filters question history by course, session, status, student/anonymous, or search query, and exports CSV. |
| **US-07** | Lecturer | *As a lecturer, I want to launch a quick poll on the spot—adding options with a `+` button and choosing whether students can select one or multiple answers—and show the live bar chart only on my projector screen.* | Dynamic option inputs (`+ Add Option`), single/multi-select toggle (`allow_multiple`); students vote via session link or poll QR; phone shows confirmation only; projector shows live chart. |
| **US-08** | Lecturer | *As a lecturer, I want to click "Start Recording" (or upload an audio/video recording or transcript), review the AI-generated Markdown & LaTeX summary, and publish it to the course page.* | Draft summary is generated from the recording/transcript and editable by the lecturer; once published, all enrolled students see it rendered with Markdown/LaTeX by lecture date. |
| **US-09** | Student & Lecturer | *As a lecturer, I want to upload an instruction file or link (visible to students) and optionally set a submission due date for an assignment in any academic subject; as a student, I want to view the instructions, upload any file or link before the deadline, and click "Get AI Grade & Review" to receive a critical, rubric-based score and peer comparison; and as a lecturer I want to download a grades CSV table.* | Students can view/download the lecturer's instruction file/link; late submissions after an optional `due_date` are blocked; LLM grades critically with itemized point deductions strictly based on the lecturer's guideline file/link and compares anonymously to peers; lecturer can download all submitted files and export grades CSV. |

---

## 3. Detailed Use Case Specifications

### UC-02 & UC-03: Dual-Factor Attendance & Mobile Admin Photo Verification
- **Primary Actors**: Student (`STUDENT`), Lecturer (`ADMIN` on Laptop & Smartphone).
- **Preconditions**: Lecturer has signed in (Google or email/password) with an `ADMIN` account and started a live session for Course $C$.
- **Main Success Scenario**:
  1. Lecturer's laptop captures classroom GPS coordinates $(\text{lat}_L, \text{lng}_L)$ and displays the Session QR code on the projector.
  2. Student scans QR (via camera link `/?qr=...` or `📷 Scan Course QR` with token/URL) or selects Course $C$ from "My Courses". If scanning a QR code for a course the student is not yet enrolled in, the client immediately calls `POST /api/attendance/enroll-qr` (`AttendanceService.enrollStudentByQrToken()`), which normalizes the QR token (`extractQrToken()`), inserts the student into `enrollments`, switches the student's active workspace to Course $C$, and notifies the lecturer's live roster via Socket.IO (`attendance:updated`).
  3. Student's browser captures GPS coordinates $(\text{lat}_S, \text{lng}_S)$ and sends check-in request.
  4. Server computes Haversine distance $d$. Since $d \le R_{\text{max}}$, student is marked `PRESENT (VERIFIED)` and the lecturer's live roster increments $N_{\text{digital}}$.
  5. Lecturer opens LiveClass AI on their smartphone (logged in as `ADMIN`), taps **"Snap Classroom Photo"**, and photographs the lecture hall.
  6. Server/AI detects $N_{\text{photo}}$ persons and pushes the annotated result to the lecturer's laptop via Socket.IO.
- **Extensions (Alternative Flows)**:
  - **1a. Configurable Deviation Radius**: Lecturer adjusts the `📏 Radius (m)` input before or during an active session; `AttendanceService.updateSessionMaxDistance()` updates `max_distance_meters` and immediately re-evaluates all checked-in students.
  - **1b / 3a. GPS Jamming / Bomb Shelter Mode (`Disable Location — Photo Only`)**: If GPS signals are unavailable or jammed, the lecturer clicks **`🛰️ Disable Location (Photo Only)`** (or **`Start Class Without Location`** if the lecturer's PC also has no GPS). The session sets `gps_required = 0`, allowing students to check in via QR without GPS coordinates while attendance verification relies on the Classroom Photo Headcount.
  - **3b. Automatic Lecturer PC Centroid Calibration from 5-Student Cluster**: If the lecturer's laptop resolved inaccurate Wi-Fi/ISP coordinates far from the classroom, as soon as **5 students** check in with valid smartphone GPS coordinates that are all clustered within a **50m radius** of their mutual center, `AttendanceService.tryAutoCenterLecturerOnStudentCluster()` automatically relocates the lecturer's session coordinates to the center of the students' cluster (`lecturer_auto_centered = 1`) and marks all clustered students `PRESENT`.
  - **3c. Remote Spoofing Attempt ($d > R_{\text{max}}$)**: When `gps_required = 1` and a student checks in outside the allowed radius, the server flags status as `OUT_OF_RANGE` (`verified: false`) and displays the exact measured distance in meters and GPS coordinates.
  - **6a. Headcount Discrepancy ($N_{\text{digital}} > N_{\text{photo}}$)**: Dashboard displays a red fraud alert banner (`Warning: 24 students registered digitally, but only 19 people detected in classroom photo!`). Lecturer inspects the live table and manually unchecks absent students.

### UC-05 & UC-06: Live & Offline Q&A, Threaded Replies, Bidirectional OS Push & Question History
- **Primary Actors**: Student, Lecturer.
- **Main Success Scenario (Asking a Question & Lecturer OS Push)**:
  1. Student types a question in the course/session view, optionally checks **"Ask Anonymously"**, and taps Send (which also ensures OS notification permission is active on the student's browser).
  2. Server saves the question and emits `question:new` via Socket.IO.
  3. Lecturer's machine (even if the browser window is minimized or behind PowerPoint slides) plays the Web Audio chime, displays a native **OS Push Notification** (`new Notification` + Service Worker `sw.js`), shows a floating toast, and opens the projector popup modal.
  4. Lecturer either types an instant written reply inside the popup modal (`💬 Send Reply`) or answers verbally to the class and clicks **"Answered Verbally / Dismiss"**.
- **Replying to Questions in the Site & Student OS Push**:
  1. From the projector modal, the Lecturer Question History tab, or the Student Q&A feed, a user posts a reply to a question (`PATCH /api/questions/:id/reply` or `POST /api/questions/:id/replies`).
  2. Server persists the reply in `question_replies` (and updates `lecturer_reply` / `replied_at` on `questions`) and emits `question:replied` with `target_student_id: question.student_id`.
  3. The device of the student who asked the question receives an immediate **OS Push Notification** (even if they are outside the website), an audio chime, a floating visual toast, and an unread badge on their `💬 2. Ask Question` tab.
- **Lecturer Question History Flow**:
  1. Lecturer opens the **`💬 2. Questions`** tab and filters the complete question history by scope (`Current Course` / `All My Courses`), lecture session (`All`, `Live Only`, `Offline Only`, or specific session), status (`Pending`, `Answered in Writing`, `Answered Verbally`), student/anonymous author, or free-text search, and can export the filtered archive to CSV (`📥 Export History CSV`).

### UC-09: Multi-Disciplinary Homework with Lecturer Guideline File/Link, Optional Deadline & Rigorous LLM Peer Comparison
- **Primary Actors**: Lecturer, Student, Gemini LLM Engine.
- **Main Success Scenario**:
  1. Lecturer creates an assignment for any course/subject, optionally uploads an **Instruction File** (questions/rubric document) and/or **Instruction Link**, optionally sets a **Submission Due Date (`due_date`)**, and selects the allowed submission format (`BOTH`, `FILE_OR_TEXT`, or `GITHUB_ONLY` / Link Only).
  2. Student opens the Homework tab, views/downloads the lecturer's instruction file or opens the instruction link, and sees the deadline badge (`📅 Submit By: ...` or `📅 No Deadline`).
  3. Student submits their solution (any link/URL such as Google Docs/Drive/Canva/Git, any uploaded file such as PDF/Word/Image/Code, and/or written text). The server verifies that the optional `due_date` has not passed.
  4. Student clicks **"Get AI Grade & Review (Based on Guidelines & Peers)"**.
  5. Server retrieves the lecturer's guideline file/link content and the student's submission content (fetching text from external URLs via `fetchUrlReferenceSummary` and attaching binary files/PDFs inline) plus all other peer submissions currently stored for that assignment.
  6. `LLMService.reviewAndCompareHomework()` evaluates the submission in a **strict, critical, yet fair grading mode** anchored directly to the lecturer's guidelines, producing an itemized point-deduction review, a realistic score (`0–100`), and an anonymized comparison against peers who submitted up to that point.
  7. Both the student (on their submission card) and the lecturer (in the assignment submissions inspector) can view the detailed markdown feedback and download attached files.
  8. Lecturer selects an assignment in the Homework pane and clicks **`📥 Export Grades CSV`** (`GET /api/assignments/:id/grades-export.csv`) to download an Excel-compatible grades table containing all students who submitted that assignment.
- **Extensions (Alternative Flows)**:
  - **3a. Submission After Optional Deadline (`Date.now() > due_date`)**: The student UI disables the submission form with a `⛔ Submission Closed (Past Due Date)` banner, and `HomeworkService.submitHomework()` rejects late submissions with an explicit deadline error.
