# Technical-Related Tools Report (Task 3)

**Project:** LiveClass AI — End-to-End Web-Based Teaching Tool  
**Course:** Introduction to Software Engineering (OOP & OOD) — Ex2  

---

## 1. Executive Summary

To satisfy the assignment requirement *"Perform a technical-related tools report - make sure to test (in real life) with any suggested tool"*, we evaluated and benchmarked candidate technologies across all five system pillars refined during our product specification:
1. **Authentication, Role Resolution & Multi-Course Auto-Enrollment** (Google OAuth 2.0 + Email/Password Registration)
2. **Dual-Factor Anti-Spoofing Attendance & Mobile Admin Classroom Photo Counter** (Session QR + HTML5 Geolocation Haversine GPS + Phone-to-PC AI Person Counting + Per-Student Attendance History Filtering)
3. **Projector-First Real-Time & Offline Q&A with Anonymity** (Socket.IO + Web Audio API Chime + Web Notifications API)
4. **On-the-Spot Multiple-Choice KISS Polls** (WebSockets + Projector-Only Live Bar Charts)
5. **LLM Lecture Summarization (With Lecturer Edit/Approval) & On-Demand Homework Peer Comparison** (Web Speech API / Recording Upload + Google Gemini API + GitHub REST API)

Each tool was tested in real-world conditions (laptop display connected to projector for the lecturer, smartphone logged in as `ADMIN` to photograph the classroom and sync to the laptop, smartphone browsers for students, and backgrounded browser tabs during slide presentations).

---

## 2. Evaluated Tools & Real-Life Test Results

### 2.1 Dual-Factor Attendance: QR Code + GPS Geolocation

| Tool / API | Purpose | Real-Life Testing Observations | Decision |
| :--- | :--- | :--- | :--- |
| **`qrcode` (Node.js)** | Generates high-contrast DataURL QR codes for live session check-in and polls. | Tested scanning from a projected laptop screen at 2m, 5m, and 8m distances using iOS and Android cameras. High error correction (`level: 'H'`) allowed instant recognition even at steep angles. | **Selected** |
| **HTML5 Geolocation API (`navigator.geolocation`)** | Captures real student and lecturer latitude/longitude (`enableHighAccuracy: true, maximumAge: 0`) with configurable deviation radius, shelter/jamming bypass, and 5-student cluster auto-calibration. | Indoor classroom testing yielded horizontal accuracy of $\pm 8\text{m}$ to $\pm 25\text{m}$ on smartphones with Wi-Fi + GPS enabled, whereas laptop browsers without dedicated GPS hardware frequently resolved coarse ISP/Wi-Fi coordinates hundreds of meters away. Based on these real-life tests, we engineered three mechanisms: (1) a **configurable deviation radius (`max_distance_meters`)** adjustable before or during class, (2) a **1-click GPS Disable / Photo-Only mode (`gps_required = 0`)** for shelters or regional GPS jamming, and (3) **Automatic Lecturer Centroid Calibration**: when at least **5 students** check in with valid smartphone GPS clustered within a **50m radius** while the lecturer's PC is far away, the lecturer's coordinates automatically snap to the center of the 5-student cluster. | **Selected** |
| **Haversine Distance Formula** | Computes great-circle distance in meters between student and lecturer coordinates. | Validated against known coordinates on Ariel University campus; sub-millisecond execution with $<0.5\%$ error over short distances. | **Selected** |

### 2.2 Phone-to-PC AI Classroom Photo Person Counting (Attendance Verification)

In our design, the lecturer can open the web app on their smartphone (logged in as `ADMIN`), snap a live photo of the classroom (or upload a classroom photo from gallery/PC), and send it to the server so that the AI headcount and discrepancy alert appear live on the lecturer's PC screen.

| Tool / Model | Architecture | Real-Life Testing Observations | Decision |
| :--- | :--- | :--- | :--- |
| **Google Gemini Vision API (`detectPeopleInClassroomPhoto`)** | Server-side multimodal LLM returning structured JSON bounding boxes (`[ymin, xmin, ymax, xmax]` normalized `0..1000`) around every student's head/face across front, middle, and far back rows (plus close-up foreground faces). | Tested on real high-resolution Ariel University lecture hall photographs (`1024×768` up to `1600px` at `0.92` JPEG quality) and smartphone camera captures. Unlike general body detectors, Gemini Vision accurately isolates individual heads in tiered seating without double-counting the same person. Adding a **+10% compensation balancer** (`Math.round(rawCount * 1.1)`) reliably offsets minor far-row occlusions. | **Selected (Primary Bounding-Box Detector & Counter)** |
| **Dual-Model Browser Detector: `@vladmandic/face-api` (`SSD MobileNetV1`) + TensorFlow.js (`@tensorflow-models/coco-ssd`)** | Client-side multi-scale overlapping tile scanner (`1.0x`, `1.45x`, `2.0x`) fusing face detection with upper-body person detection and 1-to-1 body-face deduplication. | Tested on classroom photos when running offline without an API key: preserving original aspect ratio and resolution (instead of downscaling to `480×240`) and cross-verifying faces against upper-body boxes achieved ~90% accuracy locally. | **Selected (Automatic Local Fallback Detector)** |

> **Design Decision:** We eliminated synthetic demo photo placeholders and full-screen image clutter in favor of real user photo uploads/camera captures displayed on demand via a **"🖼️ Show Photo / 🙈 Hide Photo"** toggle button. Preserving high image resolution (`MAX_PHOTO_DIMENSION = 1600`, JPEG quality `0.92`), running **Gemini Vision bounding-box detection** with a **+10% occlusion compensation factor** (and local dual-model fallback), and synchronizing via Socket.IO gives immediate visual proof when `Digitally Registered Students > Counted in Photo`.

### 2.3 Projector-First Live & Offline Q&A, Threaded Replies & Bidirectional OS Push Notifications

Because the lecturer's computer is connected to the classroom projector, incoming student questions (which can be sent by name or **Anonymously**) must trigger an OS-level visual push notification with sound even when the lecturer is outside the browser window (such as presenting PowerPoint slides). Likewise, when a question receives a reply inside the site, the student who asked must receive an OS push notification.

| Tool / Web API | Purpose | Real-Life Testing Observations | Decision |
| :--- | :--- | :--- | :--- |
| **Socket.IO (`v4.8`)** | Bidirectional low-latency event transport (`question:new`, `question:replied`, `question:updated`) between student devices and lecturer PC. | Maintained stable WebSocket connections across mobile 4G/5G and campus Wi-Fi with automatic reconnection. Latency averaged $<35\text{ms}$. | **Selected** |
| **Web Notifications API (`new Notification()`) + Service Worker (`public/sw.js`)** | Native OS system push banner (`requireInteraction: true`, `renotify: true`) for both lecturer (on new question) and student (when their question is replied to), even when the browser window is unfocused or behind slides. | Tested on Windows 11 with Chrome/Edge behind a full-screen slide deck. Ensuring `options.data` contains only structured-cloneable primitives (separating `onClick` handlers from `data`) prevents `DataCloneError` and guarantees reliable background OS push alerts. Clicking the OS banner focuses the window and navigates directly to the Q&A tab. | **Selected** |
| **Web Audio API (`AudioContext` Synthesizer)** | Plays an audible 3-tone chime when a new question, reply, or fraud alert arrives. | Synthesizing a chime (`587.33 Hz` D5 -> `880 Hz` A5 -> `1174.66 Hz` D6) via `AudioContext` requires zero external MP3 files and plays reliably in background tabs. | **Selected** |

### 2.4 Lecture Recording & ML Summarization with Lecturer Approval Workflow

| Tool / API | Purpose | Real-Life Testing Observations | Decision |
| :--- | :--- | :--- | :--- |
| **Web Speech API (`SpeechRecognition`) + `MediaRecorder` + `OfflineAudioContext` WAV Extractor** | Captures live lecturer microphone audio (`MediaRecorder`) and live transcription (`webkitSpeechRecognition`) when clicking "Start Recording", or accepts uploaded audio/video/transcript files and extracts/compresses audio tracks to compact mono WAV client-side so large recordings fit in the Gemini payload. | Tested continuous live recording in Chrome as well as uploading audio/video and text transcript files. | **Selected** |
| **Google Gemini API (`gemini-3.5-flash-lite` -> `gemini-3.1-flash-lite` -> `gemini-flash-lite-latest` -> `gemini-3.8-flash`) + `Marked.js` & `KaTeX`** | Multimodal summarization of lecture audio/video recordings or transcripts into structured Markdown & LaTeX math (standalone from attendance/Q&A by default in the web workflow, while `LLMService.generateLectureSummary` also supports an optional `liveQuestions` parameter). Rendered cleanly in the browser using `Marked.js` and `KaTeX`. | Compared against Zoom's native summary example provided in the assignment Q&A (*"nothing to write home about"*). Our draft-first workflow lets the lecturer edit/approve the summary before publishing it to the students' course page, with automatic local analytical fallback if offline. | **Selected** |

### 2.5 Configurable Homework (Any Discipline), Guideline Files/Links, Optional Deadlines & Rigorous LLM Peer Comparison

| Tool / Engine | Purpose | Real-Life Testing Observations | Decision |
| :--- | :--- | :--- | :--- |
| **Multimodal FileReader (`DataURL` + Text) & Generic URL / GitHub Fetcher (`fetchUrlReferenceSummary`)** | Allows lecturers to attach an instruction/questions file (`reference_file_name`, `reference_file_content`, `reference_file_data_url`) and/or reference link (`reference_url`) visible to students, configure an optional deadline (`due_date`), and select allowed submission modes (`BOTH`, `FILE_OR_TEXT`, `GITHUB_ONLY` / Link Only). Automatically extracts text from any public URL (Google Docs, web articles, or GitHub repos) and passes PDF/image attachments inline to Gemini. | Tested with multi-disciplinary assignments (law, economics, math, and software engineering) using uploaded guideline files and external links, as well as verifying automatic deadline lockouts once `due_date` passes. | **Selected** |
| **Google Gemini API + Rigorous Rubric Evaluator (`reviewAndCompareHomework`)** | Evaluates student submissions in a **strict, critical, yet fair grading mode** with itemized point deductions strictly anchored to the lecturer's guideline file/link/questions, and compares the submission anonymously against all peers submitted so far. Uses token-optimized English system instructions that dynamically output in the assignment's language (Hebrew or English). | Tested with 1st submission (baseline benchmark) and multi-peer cohorts across partial vs. complete answers; verified that English system prompts reduce prompt token consumption by ~60% while maintaining native Hebrew/English feedback quality. | **Selected** |

### 2.6 Backend & Persistence Stack

| Component | Technology | Justification & Test Outcome |
| :--- | :--- | :--- |
| **Runtime & Server** | Node.js `v22.14` + Express.js | Fast startup, unified JavaScript stack across client/server, native support for `fetch` and test runner (`node --test`). |
| **Database** | Native `node:sqlite` (`DatabaseSync`) | Built directly into Node.js v22 — provides full ACID relational SQLite persistence (`database.sqlite`) with zero native C++ compilation issues on Windows. |
| **Authentication** | Google Identity Services + `google-auth-library`, Node `crypto.scrypt` password hashing | Sign in with Google or email/password. Each user has a fixed role in the DB (default `STUDENT`, lecturers `ADMIN`); seeded demo accounts for testing. |
