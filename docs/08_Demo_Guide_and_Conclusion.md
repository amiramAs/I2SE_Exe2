# 10-Minute Live Classroom Demo Guide & Conclusion — Tasks 11 & 12

**Project:** LiveClass AI — Web-Based Teaching Tool  

---

## 1. Live Classroom Demo Script (10 Minutes — Task 11)

This step-by-step script is designed for presenting **LiveClass AI** live in class with the lecturer's computer connected to the projector and smartphones interacting in real time.

### Preparation (Before Demo Starts)
1. Run `npm start` on the laptop connected to the classroom projector.
2. Open `http://localhost:3000` (or your LAN IP / tunnel URL shown in the terminal header so students/your phone on Wi-Fi can scan the QR codes directly!).

---

### Minute 0:00 – 1:30 | Sign-In, Course Directory Landing Screen & Multi-Course Dashboard
1. Open the general site link (`http://localhost:3000/`) and sign in on the laptop as the lecturer — with **Google** (`1234amiram@gmail.com`) or with email/password (`admin@test.com` / `1234`).
2. Point out that entering via the **general link (`/`)** opens the **Course Directory (`📚 Course Directory`) screen**, displaying all courses with their live session status, description, enrolled student count, and a **`+ New Course`** button (on a fresh database, click **`+ New Course`** to create e.g. `CS-204 — Software Engineering & Deep Design` live in seconds!). Users can return to this directory at any time via **`📚 All Courses`** in the sidebar, while scanning a session/poll QR code jumps directly into that course.
3. Click **`Enter Course →`** on a course card (or use the sidebar **Active Course Switcher**). Use `admin@test.com` (lecturer) on the laptop and `test1@test.com` / `test2@test.com` / `test3@test.com` (students) on other devices — password `1234`. Optionally open **`👥 6. Users`** and upload the class `student list.csv` (`first name,last name,email`) to bulk-import and enroll the entire class roster in one click with default password **`1234`**.
4. Set the desired **GPS Deviation Radius (`📏 Radius (m)`, e.g., `60m`)** and click **"▶ Start Class"** -> the system captures the classroom GPS coordinates and projects a large **Session QR Code** on the projector. Point out the resilient location controls in the session header:
   - **`📏 Radius (m)`**: Can be changed even during an active session to immediately recalculate student proximity.
   - **`🛰️ Disable Location (Photo Only)`**: Allows the lecturer to bypass GPS checks if the class is in a bomb shelter or experiencing GPS jamming, leaving verification on the Classroom Photo Headcount.
   - **Automatic 5-Student Cluster Calibration (`🎯 Center on Students`)**: If the lecturer's laptop resolved inaccurate Wi-Fi coordinates while at least 5 students check in on their smartphones within a 50m radius of each other, the lecturer's coordinates automatically snap to the center of the 5-student cluster!

### Minute 1:30 – 4:00 | Feature 1: Dual-Factor Attendance, Phone Admin Camera & History Filter
1. **First-Lecture QR Scan & Immediate Auto-Enrollment**: Open the student view on a smartphone (or a second browser window), scan/click the session QR link (`/?qr=...`) or click **`📷 Scan Course QR`** (which automatically suggests the active session QR token of an unenrolled course or accepts any token / full QR URL).
   - Point out that **the instant the QR code is scanned**, the student is **automatically enrolled in the course** (`POST /api/attendance/enroll-qr`), the student's screen immediately switches into that course workspace (and adds it permanently under **"My Courses"**), the lecturer's attendance table updates live via Socket.IO, and the student's **GPS distance** (e.g., `12m from lecturer`) is verified via the Haversine formula!
2. **Phone-to-PC AI Classroom Photo Audit**:
   - On your smartphone or laptop (signed in as an `ADMIN` account), tap **"📷 Take / Upload Class Photo"** (or **"🎥 Camera"**) and upload/capture a real classroom photo.
   - Gemini Vision detects every person's head/face in the high-resolution image, applies the **+10% occlusion compensation balancer**, and updates the **Lecturer's Laptop Screen (Projector)** live via Socket.IO with a **Red Discrepancy Alert** when `Registered Students > Counted in Photo`!
   - Click the **"🖼️ Show Photo"** toggle button to reveal or hide the compact annotated classroom photo with numbered green bounding boxes (`#1`, `#2`, ...) without cluttering the screen.
3. **Manual Edit, Student History Filter & CSV Export**:
   - Manually toggle a student's attendance status in the live table.
   - Switch to the **"Attendance History & Filter"** view, filter by a single student across all lectures of the semester, and click **"Export CSV (Excel)"**.

### Minute 4:00 – 5:30 | Feature 2: Q&A with Bidirectional OS Push Notifications, In-Site Replies & Lecturer Question History
1. From the student phone, type a question, check **"Ask Anonymously"**, and hit Send.
2. Immediately on the lecturer's machine (even when minimized or behind PowerPoint slides):
   - An **audible chime** plays + a native **OS Push Notification** pops up over PowerPoint + a **Large Projector Question Modal** appears with an inline reply input box.
3. Type a reply directly in the modal (or in the Questions tab) and click **"💬 Send Reply"** (or click **"✅ Answered Verbally / Dismiss"**).
4. Immediately on the **asking student's device**, an **OS Push Notification**, chime, and floating toast pop up with the reply! Show that students and lecturers can also add follow-up replies in the thread inside the site.
5. Open the lecturer's **`💬 2. Questions`** tab to demonstrate **Lecturer Question History**: filter questions by course, lecture session (`Live` / `Offline` / specific lecture), answer status, or student/anonymous author, search by keyword, and export the history to CSV (`📥 Export History CSV`).

### Minute 5:30 – 7:00 | Feature 3: On-the-Spot Multiple-Choice KISS Poll (Single & Multi-Select)
1. On the lecturer dashboard, type a quick question (e.g., *"Which design patterns did we use today?"*), add/edit individual option boxes using **`+ Add Option`** (*Strategy*, *Observer*, *Singleton*, *Factory*), optionally check **"Allow students to select multiple options"**, and click **"Open Poll"**.
2. Show that students can vote either **directly inside their open session screen** or via the **dedicated Poll QR Code**.
3. Vote from the student phone (selecting one or multiple options): notice that the student's phone only shows **"Vote Recorded"** (no chart spoilers!), while the **Live Bar Chart** animates in real time on the lecturer's projector screen.

### Minute 7:00 – 8:30 | Feature 4: Live Recording / Audio-Video Upload & Multimodal ML Summary with Approval
1. Click **"⏺ Start Recording"** on the lecturer dashboard and speak a couple of sentences (or upload an audio/video lecture recording or transcript file).
2. Click **"✨ Summarize Lecture"** -> show how the multimodal LLM produces a structured Markdown & LaTeX summary draft rendered cleanly with `Marked.js` + `KaTeX`.
3. Edit a line in the draft and click **"Publish to Course"** -> on a student device (e.g. `test1@test.com`) show the published summary listed under the course's Lecture Summaries tab by date.

### Minute 8:30 – 10:00 | Feature 5: Multi-Disciplinary Homework, Guideline File/Link, Optional Deadline & Rigorous LLM Peer Comparison
1. Show the Lecturer Assignment creation panel where the lecturer opens an assignment for **any academic subject**, uploads an **Instruction / Questions File** and/or **Instruction Link**, optionally sets a **Submission Due Date / Deadline** (or leaves it empty for no deadline), and selects the allowed submission format: **File Upload, Link / URL, or Text**, **File / Text Only**, or **Link / URL Only**.
2. In the Student view, show how the student can view/download the lecturer's attached instruction file or link and see the deadline badge (`📅 Submit By: ...` or `📅 No Deadline`). Submit a solution (any link such as Google Docs/Drive/Git, any uploaded file such as PDF/Word/Image/Code, or written answer) and click **"🤖 Get AI Grade & Review"**.
3. Show the generated **critical, rubric-based score (`0–100`) and itemized point-deduction review** anchored directly to the lecturer's guideline file/link, plus the **anonymous comparison against all peers who submitted so far**. Then switch back to the lecturer laptop to show how the lecturer can inspect/download all student submissions, view their LLM reviews, and click **"📥 Export Grades CSV"** to download a complete grades table.

---

## 2. Assignment Conclusion & Results Summary (Task 12)

### What We Achieved
1. **End-to-End Requirement Traceability**: Every single feature from the lecturer's assignment specification was formally specified (Tools Report, SoW, SRS, Use Cases, Architecture, UML Class & Sequence Diagrams, Testing Strategy) and implemented in a cohesive full-stack web application.
2. **Effective Anti-Spoofing Without Hurtful Friction (KISS)**: Combining a single start-of-class QR scan (which also auto-enrolls students on Lecture 1) with Haversine GPS proximity verification and a live **Phone-to-PC AI Classroom Photo Counter** gives the lecturer immediate situational awareness of attendance fraud while retaining full manual control and per-student historical filtering.
3. **Projector-Aware Classroom Ergonomics**: Designing Live Q&A (with Web Audio + OS notifications + projector popups) and KISS Polls (student phone confirmation + projector-only live charts) around the reality that the lecturer's laptop is connected to the classroom projector eliminates awkward context switching.
4. **Pedagogical AI Integration**: Rather than generic video summaries or isolated grading, LiveClass AI turns live or uploaded lecture recordings into structured Markdown & LaTeX summaries (with lecturer approval before publishing) and empowers students to request on-demand LLM homework feedback benchmarked anonymously against their classmates.
