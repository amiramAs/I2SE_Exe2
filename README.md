# LiveClass AI — End-to-End Web-Based Teaching Tool (`I2SE_Exe2`)

> **Course:** Introduction to Software Engineering (OOP & OOD) — Exercise 2: *Vibe Coding & Deep Designing*  
> **Goal:** Design, specify, and implement a simple, anti-spoofing, and LLM-ready web application for live classroom teaching.

---

## 🎬 Official Product Promo & Live Demo Video (1080p, 30fps)

[![Watch LiveClass AI Promo & Demo Video](demo-video/output/LiveClassAI_Demo.mp4)](demo-video/output/LiveClassAI_Demo.mp4)

- **📹 Direct Video File (`1920x1080`, `30fps`, `83.6s` with AI Voiceover & Split-Screen Lecturer + Student Walkthrough):** [`demo-video/output/LiveClassAI_Demo.mp4`](demo-video/output/LiveClassAI_Demo.mp4)
- **What's Shown in the Video:**
  1. **Course Workspace Directory (`CS-204`)**: Multi-course management with live session status indicators.
  2. **Dual-Factor Attendance (QR + Haversine GPS) & AI Vision Headcount**: 1-click session launch, student QR auto-enrollment & real-time GPS proximity verification (`~14.6m`), and classroom photo upload with numbered green AI bounding boxes (`#1..#38`) verifying physical presence against digital check-ins.
  3. **Live Anonymous Q&A & Bidirectional Push Alerts**: Student asks anonymously from their smartphone; the lecturer receives an instant Projector Popup Modal + push toast, replies in seconds, and pushes the answer right back to the student's phone.
  4. **On-the-Spot Live KISS Polls**: Zero game PINs — students vote on their phones while the live bar chart animates exclusively on the lecturer's projector screen.
  5. **AI Lecture Summary (Markdown & LaTeX Math)**: Transforms lecture recordings/transcripts into structured Markdown and KaTeX math formulas (`$O(1)$`, Haversine geodesic distance) with 1-click lecturer approval and course feed publishing.
  6. **AI Homework Grading & Anonymous Peer Benchmark**: Rubric-based `0–100` AI evaluation with itemized point deductions, anonymous cohort comparison against classmates, and 1-click **Export Grades CSV**.

---

## 1. Problem Definition & Scope (Task 1)

### The Problem
Current online and classroom teaching tools fail to provide a seamless, trustworthy in-class experience:
1. **Attendance Spoofing & Administrative Friction**: Paper sheets waste class time, while simple digital forms or static QR codes are immediately forwarded to absent students via WhatsApp. Furthermore, lecturers lack a unified way to filter attendance history by student across all lectures or export spreadsheets effortlessly.
2. **Disconnected Live & Post-Class Q&A**: Students hesitate to interrupt lectures verbally, and chat messages go unnoticed when the lecturer's screen is focused on presentation slides.
3. **High-Friction Polling**: Existing polling apps (Kahoot, Mentimeter) require separate game PINs and pull students out of the lesson context.
4. **Shallow Video Summaries**: Automatic meeting summaries (e.g., standard Zoom summaries) fail to structure key pedagogical takeaways or incorporate the actual live questions raised in class.
5. **Isolated Homework Evaluation**: Students receive delayed grades without deep architectural feedback or any benchmark showing how their solution compares to their classmates' approaches.

### Our Solution & Project Scope: **LiveClass AI**
**LiveClass AI** is a full-stack, mobile-first web application (requiring zero native app installation — **KISS**) built around a single classroom projector + smartphone workflow:
- **Sign-In (Google or Email/Password), General Link Course Directory, Light/Dark Mode & First-Lecture Auto-Enrollment**: Users sign in with Google **or** with email + password (self-registration, no Gmail required), with a persisted **Light / Dark Mode** theme toggle (`localStorage`). Each user has a fixed role stored in the DB (default `STUDENT`; lecturers are `ADMIN`). Built-in demo accounts: `admin@test.com` (ADMIN), `test1@test.com`, `test2@test.com`, `test3@test.com` (STUDENT) — password `1234`. When a user enters the site via the **general root link (`/`)**, they arrive at a dedicated **Course Directory (`📚 All Courses`) screen** displaying all their courses (with live session status, course code, description, and student count) to choose which course workspace to enter; navigation synchronizes the browser URL (`/` $\leftrightarrow$ `/?courseId=<id>`) with full Back/Forward (`popstate`) support. Conversely, entering via a **direct session QR or poll link (`?qr=...`, `?courseId=...`, `?pollId=...`)** or clicking **`📷 Scan Course QR`** (with a session token or full QR URL) immediately auto-enrolls the student in that course (`POST /api/attendance/enroll-qr` / `enrollStudentByQrToken`, idempotently reporting `newlyEnrolled` / `alreadyEnrolled` so repeated scans do not re-trigger first-time enrollment notices) and routes directly into that course workspace while updating the lecturer's roster in real time via Socket.IO. From Lecture #2 onward, the course appears permanently in the Course Directory and sidebar Active Course switcher, allowing check-in either via QR scan or directly from the course page (with active session & GPS verification). Users can return to the Course Directory at any time via the **`📚 All Courses`** button in the sidebar.
- **Feature 1 — Dual-Factor Attendance, Configurable Deviation Radius, GPS Bypass Mode (Shelter/Jamming), 5-Student Cluster Auto-Centering & Mobile Admin Classroom Photo Counter**:
  - Combines **Session QR Scan** + **Real-Device Haversine GPS Proximity Check** with **three resilient location adaptations** tested in real classroom conditions:
    1. **Configurable Deviation Radius (`📏 Radius (m)`)**: The lecturer can configure the allowed GPS radius (`max_distance_meters`, `60m` UI default / `50m` API & DB default, range `10m–5000m`) both before starting a session and dynamically during an active session (which immediately recalculates the `PRESENT` / `OUT_OF_RANGE` status of all checked-in students).
    2. **GPS Disable / Shelter & Jamming Bypass (`🛰️ Disable Location (Photo Only)`)**: If GPS is unavailable or jammed for the class (e.g., in a bomb shelter or during regional GPS disruptions), the lecturer can click a single button to disable the GPS requirement (`gps_required = 0`) — or start the session without GPS — so attendance relies on **QR + Classroom Photo Headcount verification only**.
    3. **Automatic Lecturer PC Centroid Calibration from 5-Student Cluster (`tryAutoCenterLecturerOnStudentCluster`)**: Because laptop/desktop browsers often resolve inaccurate IP/Wi-Fi geolocation far from the classroom while smartphones have accurate GPS, if at least **5 students** check in with valid GPS and **all checked-in students are clustered within a 50-meter radius** of their mutual center while the lecturer's computer is far away, the system automatically relocates the lecturer's coordinates to the **center (centroid) of the students' cluster** and marks all students in the cluster `PRESENT` (plus a manual **`🎯 Center on Students`** button for 1-click calibration).
  - **Phone-to-PC AI Classroom Photo Audit**: The lecturer can log in as `ADMIN` on their smartphone or PC, snap a live photo of the classroom or upload their own image (preserving high resolution up to `1600px`), and send it to the server. **Google Gemini Vision** (`detectPeopleInClassroomPhoto`, with automatic fallback to a multi-scale dual-model browser detector combining `@vladmandic/face-api` SSD MobileNetV1 Face Detection + TensorFlow.js `coco-ssd` upper-body detection) detects every person/face in the room, draws numbered bounding boxes (`#1`, `#2`, ...), applies a **+10% headcount compensation factor** to account for occluded students in large halls, and updates the **Lecturer's Laptop Screen live via Socket.IO** — raising a prominent alert if `Digitally Registered Students > People Counted in Photo`. To keep the projector UI clean, the annotated photo is hidden by default behind a toggleable **"🖼️ Show Photo / 🙈 Hide Photo"** button (with no synthetic demo photo placeholder).
  - **Manual Editing, Per-Student History Filter & CSV Export**: The lecturer can manually edit attendance in the live roster, view the full course attendance history filtered by a specific student across all lectures (or by session), and export an Excel-compatible `.csv` spreadsheet.
- **Feature 2 — Projector-First Live & Offline Q&A (With Anonymity, Bidirectional OS Push & Lecturer Question History)**:
  - Students can ask questions by name or **Anonymously** through the same session link.
  - **OS Push Notifications to Lecturer (Even Outside the Browser)**: Whenever a student asks a question (live or offline, across any course), the lecturer receives an **audible chime (Web Audio API)** + a native **OS Push Notification (`new Notification` + Service Worker `sw.js` with `requireInteraction: true`)** visible even when the lecturer is outside the browser window (e.g., presenting PowerPoint slides) + an in-app floating push toast + a **Projector Popup Modal** where the lecturer can either type an instant written reply or answer verbally and click *"Answered Verbally / Dismiss"*. Clicking the OS notification focuses the window and opens the Questions tab.
  - **In-Site Threaded Replies & OS Push to the Student Who Asked**: Lecturers and students can reply to questions directly inside the website (`question_replies` thread). As soon as a question receives a reply (`question:replied`), the **student who asked the question receives an OS Push Notification** (even if outside the website), an audible chime, a floating toast banner, and an unread reply badge on their Q&A tab.
  - **Lecturer Question History & CSV Export**: Lecturers can browse and filter the complete history of questions across the current course or all their courses—filtering by lecture/session (`Live`, `Offline`, or specific lecture), answer status (`Pending`, `Answered in Writing`, `Answered Verbally`), student/anonymous author, and free-text search—and export the history to an Excel-compatible `.csv` spreadsheet.
- **Feature 3 — On-the-Spot Multiple-Choice (KISS) Polls (Single & Multi-Select)**:
  - Lecturers create instant polls on the spot using dynamic per-option input boxes (`+ Add Option` / `×` remove) and can toggle **"Allow students to select multiple options"** (`allow_multiple`) for multi-select polls. Students vote either directly inside their open session screen or via a dedicated Poll QR code.
  - Student phones show a clean vote confirmation, while the **live bar chart updates exclusively on the lecturer's projected screen**.
- **Feature 4 — Live Lecture Recording / Audio-Video Upload & Multimodal ML Summary with Lecturer Approval**:
  - Lecturers click **"Start Recording"** (live browser microphone audio via `MediaRecorder` + Web Speech API) or upload an audio/video recording or transcript (large media files are automatically compressed client-side to compact WAV via `OfflineAudioContext`).
  - The multimodal LLM generates a structured draft summary directly from the recording/transcript (standalone from attendance sessions and Q&A by default, with optional `liveQuestions` support in `LLMService`) rendered with **Markdown & LaTeX math (`Marked.js` + `KaTeX`)**. The lecturer can edit/approve the draft and click **"Publish to Course"**, making it visible to all enrolled students by lecture date.
- **Feature 5 — Configurable Homework (Any Academic Discipline), Lecturer Guideline File/Link, Optional Deadline, Rigorous LLM Grading & Peer Comparison + Grades CSV Export**:
  - Lecturers open assignments for **any academic discipline** (not just software projects), optionally attach an **Instruction / Guideline File** (questions sheet, PDF, document, image, or text) and/or an **Instruction Link** (Google Docs, Drive, article, or Git) visible and downloadable by students, set an **optional submission deadline (`due_date`)** (enforced automatically when the deadline passes), and define allowed submission formats: **File Upload, Link / URL, or Written Text** (`BOTH`), **File / Text Only** (`FILE_OR_TEXT`), or **Link / URL Only** (`GITHUB_ONLY`).
  - Students can submit any link (Google Docs, Drive, Canva, website, or Git repo), upload any solution file (PDF, document, image, presentation, or code), or write their answers directly.
  - Whenever a student wants, they click **"Get AI Grade & Review"** on their submission to receive a **strict, critical, yet fair LLM evaluation and score (`0–100`)** with explicit itemized point deductions based directly on the **lecturer's attached guideline file/link/questions**, alongside an **anonymized comparison against all classmates who have submitted up to that point** (using token-optimized English system prompts that output in the assignment's language). Lecturers can inspect/download all student submissions and their LLM reviews, and download a **CSV grades table (`📥 Export Grades CSV`)** for any selected assignment containing all students who submitted it.
- **Admin User Management Dashboard & Bulk Student CSV Import (`👥 6. Users` Tab)**:
  - Lecturers (`ADMIN`) can view and search all registered users, bulk-import a class student list CSV (`first name,last name,email`, creating `STUDENT` accounts with default password `1234` and optionally enrolling them directly into a selected course via `POST /api/admin/users/import-csv`), promote/demote roles (`STUDENT` $\leftrightarrow$ `ADMIN` with self-demotion and last-admin protection), manage course enrollments, and inspect any student's full activity profile (attendance history, questions asked, poll votes, and homework submissions).

---

## 2. Software Engineering Documentation Index (Tasks 1–9, 11–12)

All formal engineering deliverables required by the assignment are organized in the `docs/` folder:

| Assignment Task | Document Link | Description |
| :--- | :--- | :--- |
| **Task 1** | `README.md` (This File) | Repository overview, problem definition, project scope, and conclusion. |
| **Task 3** | [`docs/01_Technical_Tools_Report.md`](docs/01_Technical_Tools_Report.md) | Real-life evaluation & testing report of GPS Haversine, QR, TensorFlow.js `coco-ssd` + Gemini Vision, Socket.IO, Web Audio/Notifications, and Gemini LLM. |
| **Task 4** | [`docs/02_Statement_of_Work_SoW.md`](docs/02_Statement_of_Work_SoW.md) | Statement of Work (SoW): milestones, deliverables, scope boundaries, and risk mitigation. |
| **Task 5** | [`docs/03_SRS_Document.md`](docs/03_SRS_Document.md) | Software Requirements Specification (SRS): functional (`FR-01`..`FR-21`) and non-functional requirements. |
| **Task 6** | [`docs/04_Use_Cases_Client_Stories.md`](docs/04_Use_Cases_Client_Stories.md) | Use Case diagram, Agile User Stories, and detailed scenario flows. |
| **Task 7** | [`docs/05_Software_Components_Architecture.md`](docs/05_Software_Components_Architecture.md) | Layered system architecture, component responsibilities, and SQLite ER Diagram. |
| **Task 8** | [`docs/06_Class_and_Sequence_Diagrams.md`](docs/06_Class_and_Sequence_Diagrams.md) | Low-level OOP UML Class Diagram and Sequence Diagrams for all 5 features. |
| **Task 9** | [`docs/07_Testing_Strategy.md`](docs/07_Testing_Strategy.md) | Class-level testing strategy and traceability matrix mapped to Tasks 7 & 8. |
| **Tasks 11 & 12** | [`docs/08_Demo_Guide_and_Conclusion.md`](docs/08_Demo_Guide_and_Conclusion.md) | 10-minute live classroom presentation script and project conclusion. |
| **Promo & Demo Video** | [`demo-video/output/LiveClassAI_Demo.mp4`](demo-video/output/LiveClassAI_Demo.mp4) | 84-second 1080p 30fps English promo & split-screen live demo video (Lecturer Desktop + Student Phone). |

---

## 3. Quick Start — Running the Web Application & Tests (Task 10)

### Prerequisites
- **Node.js v22+** (uses Node's built-in `node:sqlite` and native `node --test` runner).

### 1. Install Dependencies
```bash
npm install
```

### 2. Configure Optional API Keys (`.env`)
The application works **100% out-of-the-box** with zero configuration (email/password login with built-in demo accounts, client-side Face-API + TensorFlow.js person counting, and smart analytical LLM fallbacks). To enable real Google Sign-In and Google Gemini API calls (`gemini-3.5-flash-lite` -> `gemini-3.1-flash-lite` -> `gemini-flash-lite-latest` -> `gemini-3.8-flash` fallback chain), copy `.env.example` to `.env` and add your keys (`GOOGLE_CLIENT_ID`, `GEMINI_API_KEY`, `ADMIN_EMAILS`, `JWT_SECRET`):
```bash
cp .env.example .env
```

> **Cloud Deployment:** A ready-to-use [`render.yaml`](render.yaml) blueprint is included for deploying LiveClass AI on Render (Node.js 22.14, Frankfurt region).

### 3. Run the Automated Test Suite
```bash
npm test
```

### 4. Start the Full-Stack Server
```bash
npm start
```
Then open **`http://localhost:3000`** in your browser (or scan the displayed LAN QR code from your smartphone on the same Wi-Fi/hotspot network!).

### 5. Authentication & Demo Accounts
Users can **sign in with Google** or with **email + password**, and anyone can **create an account** without a Gmail address. Each user has a **fixed role stored in the database** — there is no role switcher.

| Account | Role | Sign-in |
| :--- | :--- | :--- |
| `1234amiram@gmail.com` | `ADMIN` (lecturer) | Google |
| `admin@test.com` | `ADMIN` (lecturer) | password `1234` |
| `test1@test.com`, `test2@test.com`, `test3@test.com` | `STUDENT` | password `1234` |

- These accounts are (re)created automatically on every server start (`DatabaseManager.seedInitialData()`).
- **Bulk Student CSV Import (`👥 6. Users`)**: Lecturers can upload a class roster CSV (`first name,last name,email`) to create `STUDENT` accounts in bulk with default password **`1234`** (preserving existing users/roles and optionally enrolling imported students directly in a selected course).
- **Self-registered accounts are always `STUDENT`.** `ADMIN` is granted only by the seed or by a *verified* Google sign-in of an email listed in `ADMIN_EMAILS` — nobody can claim a lecturer address by registering with it.
- Passwords are stored as salted `scrypt` hashes and never returned by the API. After login the server issues an HMAC-signed session token (7 days) stored in the browser.
- **Google Sign-In** only works on origins registered in Google Cloud Console (e.g. `http://localhost:3000`). Phones opening the LAN IP (`http://192.168.x.x:3000`) should use email/password, or expose the app over a public HTTPS tunnel and register that origin.

**Auth API:** `POST /api/auth/google` (`{ credential }`), `POST /api/auth/register` (`{ name, email, password }`), `POST /api/auth/login` (`{ email, password }`), `GET /api/auth/me` (`Authorization: Bearer <token>`).

---

## 4. Conclusion & Summary of Results (Task 12)

By approaching classroom management as a **Deep Design** challenge first and a **Vibe Coding** composition second, **LiveClass AI** demonstrates that:
- **Dual-Factor Attendance (QR + GPS) + Mobile-to-PC AI Photo Counting** solves proxy attendance fraud without requiring intrusive biometric hardware or manual roll calls.
- **Projector-Aware UX** (cross-window audio/desktop notifications for live anonymous questions, and projector-only live bar charts for multiple-choice polls) aligns naturally with how lecturers actually teach in university halls.
- **Contextual LLM Workflows** (transforming live/uploaded lecture recordings into structured Markdown & LaTeX summaries with lecturer approval before publishing, and giving students on-demand homework reviews benchmarked anonymously against their classmates) transform passive AI wrappers into high-value educational tools.
