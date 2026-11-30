# Main Software Components & Architecture — Task 7

**Project:** LiveClass AI — Web-Based Teaching Tool  

---

## 1. Architectural Pattern

LiveClass AI employs a **Layered Service-Oriented Architecture (SOA)** combined with an **Event-Driven Real-Time WebSocket Bus (Socket.IO)**:

1. **Presentation Layer (`public/`)**:
   - Responsive Single-Page Application (SPA) serving a unified **Course Directory Landing Screen (`#coursesScreen`)** when accessed via the general link (`/`) and three synchronized classroom workspace views:
     - **Course Directory (`📚 All Courses` Landing Screen)**: Grid of course cards with live status badges (`🟢 Live Class Active` / `⚪ Offline`), enrolled student counts, `+ New Course` creation (`ADMIN`), and `📷 Scan Course QR` (`STUDENT`). Direct deep links (`?qr=...`, `?courseId=...`, `?pollId=...`) bypass the directory and open the target course directly.
     - **Lecturer Desktop Dashboard (`ADMIN` Projector View)**
     - **Lecturer Mobile Companion (`ADMIN` Smartphone Camera & Remote Control)**
     - **Student Mobile Web App (`STUDENT` View)**
   - Client-side UI, AI & Media modules: Persisted Light/Dark Mode theme switcher (`data-theme` + `localStorage`), SPA History API URL routing (`/` $\leftrightarrow$ `/?courseId=<id>` with `popstate` and async sequence guards), high-resolution canvas pipeline with on-demand photo preview toggle, dual-model local fallback detector (`@vladmandic/face-api` SSD MobileNetV1 + TensorFlow.js `coco-ssd`), Web Audio chime synthesizer, Web Notifications + Service Worker (`sw.js`) bridge, HTML5 Geolocation, `MediaRecorder` + Web Speech API + `OfflineAudioContext` WAV compressor, and `Marked.js` + `KaTeX` Markdown/LaTeX renderer.
2. **Controller & Real-Time Transport Layer (`src/server.js`)**:
   - Express REST API controllers + Socket.IO real-time event broadcaster (`io.emit(...)`).
3. **Domain Service Layer (`src/services/`)**:
   - Encapsulated OOP business logic classes: `AuthService`, `AttendanceService`, `QAService`, `PollService`, `LLMService`, `HomeworkService`, and `UserManagementService`.
4. **Data Access & Persistence Layer (`src/db/database.js`)**:
   - Relational SQLite database managed via Node.js v22 native `node:sqlite` (`DatabaseSync`).

---

## 2. Component Diagram

```mermaid
flowchart TB
    subgraph Client_Tier["Presentation Tier (Browser / Mobile Web)"]
        LP["🖥️ Lecturer Projector UI"]
        LM["📱 Lecturer Mobile Camera UI"]
        SM["📱 Student Mobile UI"]
        TF["👁️ Face-API + COCO-SSD, Marked/KaTeX, Audio & OS Push Engine"]
    end

    subgraph Application_Tier["Application Tier (Node.js / Express / Socket.IO)"]
        API["REST API Router & Socket.IO Hub (server.js)"]
        AUTH["AuthService\n(Google OAuth, Email/Password)"]
        ATT["AttendanceService\n(QR, Haversine GPS, Photo Audit, History Filter, CSV)"]
        QA["QAService\n(Live Anonymous/Named Q&A, Threads, History CSV)"]
        POLL["PollService\n(Single & Multi-Select Polls, Projector Results)"]
        LLM["LLMService\n(Lecture Summarizer, Vision Counter, Peer Homework Comparator)"]
        HW["HomeworkService\n(Guideline Files/Links, Submissions, Grades CSV)"]
        UM["UserManagementService\n(Roles, Enrollments, User Activity Profiles)"]
    end

    subgraph Data_Tier["Data & External Services Tier"]
        SQL[("SQLite Database\n(database.sqlite)")]
        GAPI["Google OAuth & Gemini API"]
        GH["External URLs & GitHub REST API\n(Guideline & Link Fetcher)"]
    end

    LP <--> API
    LM <--> API
    SM <--> API
    LM --> TF
    LP --> TF

    API --> AUTH
    API --> ATT
    API --> QA
    API --> POLL
    API --> LLM
    API --> HW
    API --> UM

    AUTH --> SQL
    ATT --> SQL
    QA --> SQL
    POLL --> SQL
    LLM --> SQL
    HW --> SQL
    UM --> SQL

    AUTH --> GAPI
    LLM --> GAPI
    HW --> LLM
    HW --> GH
```

---

## 3. Software Component Responsibilities

| Component Class | File Location | Core Responsibilities |
| :--- | :--- | :--- |
| **`DatabaseManager`** | `src/db/database.js` | Initializes the 12-table SQLite schema and column migrations, executes parameterized queries, and idempotently seeds the built-in lecturer & demo accounts (`1234amiram@gmail.com`, `admin@test.com`, `test1..3@test.com`) while keeping courses, sessions, polls, and assignments clean for live demos. |
| **`AuthService`** | `src/services/AuthService.js` | Verifies Google OAuth tokens, registers/authenticates email+password users (scrypt hashes), resolves per-user `STUDENT`/`ADMIN` roles, and issues signed session tokens. |
| **`AttendanceService`** | `src/services/AttendanceService.js` | Manages immediate multi-course auto-enrollment on session QR scan (`extractQrToken`, `enrollStudentByQrToken`, `enrollStudent`), creates live sessions, computes Haversine GPS distance with a configurable deviation radius (`updateSessionMaxDistance`), supports GPS bypass mode for shelters/jamming (`setSessionGpsRequired`), automatically calibrates inaccurate lecturer PC coordinates to the centroid of the student cluster when $\ge 5$ students check in within a 50m radius (`tryAutoCenterLecturerOnStudentCluster` / `centerLecturerOnStudents`), processes mobile-to-PC classroom photo headcounts, flags over-registration alerts, supports manual attendance toggling, filters attendance history by student across all lectures, and generates CSV/Excel exports. |
| **`QAService`** | `src/services/QAService.js` | Handles live and offline student questions (with optional anonymity and projector dismissal), multi-reply threads (`question_replies`), lecturer/student replies that trigger real-time `question:replied` OS push notifications to the student who asked, multi-filter Lecturer Question History (`getQuestionHistory`), and CSV history export (`exportQuestionsCSV`). |
| **`PollService`** | `src/services/PollService.js` | Creates single-choice or multi-select (`allow_multiple`) polls with dynamic options, generates direct poll QR codes, records single or multi-option (`option_indices_json`) ballots per student, and aggregates vote counts and voter percentages exclusively for the lecturer's display. |
| **`LLMService`** | `src/services/LLMService.js` | Interfaces with Google Gemini API (using token-optimized English system prompts that output in the course/assignment language, plus deterministic analytical fallback) for: (1) Lecture recording/transcript summarization with draft/publish workflow, (2) Server-side classroom photo head/face bounding-box detection (`detectPeopleInClassroomPhoto`) with deduplication and +10% occlusion compensation (`countPeopleInClassroomPhoto`), and (3) Strict, critical, rubric-based student homework grading & anonymous cohort comparison (`reviewAndCompareHomework`) anchored directly to the lecturer's guideline file/link across any academic discipline. |
| **`HomeworkService`** | `src/services/HomeworkService.js` | Creates assignments with lecturer guideline files (`reference_file_name`, `reference_file_content`, `reference_file_data_url`, `reference_file_mime`), reference links (`reference_url`), optional submission deadlines (`due_date`, enforced via `isAssignmentPastDue()`), and configurable submission modes (`BOTH`, `FILE_OR_TEXT`, `GITHUB_ONLY` / Link Only); extracts text from any public URL (`fetchUrlReferenceSummary`), stores student files/links/answers, triggers `LLMService` rubric reviews & peer comparisons, and exports a CSV grades table (`exportAssignmentGradesCSV`). |
| **`UserManagementService`** | `src/services/UserManagementService.js` | Admin-only user directory, CSV bulk student importer, and profile inspector: lists users with activity counts, bulk-imports student rosters from CSV (`first name,last name,email`, creating `STUDENT` accounts with default password `1234` and optionally enrolling them in a target course via `importStudentsFromCsv()`), updates user roles (`STUDENT`/`ADMIN`) with safety guards, manages course enrollments, and aggregates a user's attendance, questions, poll votes, and homework submissions. |

---

## 4. Entity-Relationship Diagram (Database Schema)

```mermaid
erDiagram
    USERS ||--o{ COURSES : "teaches (ADMIN)"
    USERS ||--o{ ENROLLMENTS : "enrolls in"
    COURSES ||--o{ ENROLLMENTS : "has"
    COURSES ||--o{ SESSIONS : "hosts"
    SESSIONS ||--o{ ATTENDANCE : "records"
    USERS ||--o{ ATTENDANCE : "checks into"
    COURSES ||--o{ QUESTIONS : "receives"
    SESSIONS ||--o{ QUESTIONS : "context for"
    QUESTIONS ||--o{ QUESTION_REPLIES : "has thread"
    USERS ||--o{ QUESTION_REPLIES : "authors"
    SESSIONS ||--o{ POLLS : "launches"
    POLLS ||--o{ POLL_VOTES : "collects"
    SESSIONS ||--o{ LECTURE_SUMMARIES : "summarizes"
    COURSES ||--o{ ASSIGNMENTS : "defines"
    ASSIGNMENTS ||--o{ SUBMISSIONS : "collects"
    USERS ||--o{ SUBMISSIONS : "submits"

    USERS {
        int id PK
        string email UK
        string name
        string role "ADMIN | STUDENT"
        string password_hash "scrypt, nullable (Google-only users)"
    }
    COURSES {
        int id PK
        string code
        string name
        int lecturer_id FK
    }
    SESSIONS {
        int id PK
        int course_id FK
        string title
        string qr_token
        float lecturer_lat
        float lecturer_lng
        int max_distance_meters
        int gps_required "1 = GPS Required | 0 = Photo-Only Mode"
        int lecturer_auto_centered "1 = Auto-Centered on 5-Student Cluster"
        int photo_headcount
        string photo_data_url
        int is_active
    }
    ATTENDANCE {
        int id PK
        int session_id FK
        int student_id FK
        float student_lat
        float student_lng
        float distance_meters
        string status "PRESENT | ABSENT | OUT_OF_RANGE"
        int manual_override
    }
    QUESTIONS {
        int id PK
        int course_id FK
        int session_id FK
        int student_id FK
        int is_anonymous
        string content
        int is_live
        int is_dismissed
        string lecturer_reply
        string replied_at
    }
    QUESTION_REPLIES {
        int id PK
        int question_id FK
        int user_id FK
        string author_name
        string author_role "ADMIN | STUDENT"
        string content
        string created_at
    }
    POLLS {
        int id PK
        int course_id FK
        int session_id FK
        string question
        string options_json
        int allow_multiple "0 = Single | 1 = Multi-Select"
        int is_active
    }
    POLL_VOTES {
        int id PK
        int poll_id FK
        int student_id FK
        int option_index
        string option_indices_json "JSON array for multi-select"
    }
    LECTURE_SUMMARIES {
        int id PK
        int course_id FK
        int session_id FK
        string title
        string raw_transcript
        string summary_markdown
        int is_published
    }
    ASSIGNMENTS {
        int id PK
        int course_id FK
        string title
        string description
        string submission_type "BOTH | FILE_OR_TEXT | GITHUB_ONLY"
        string due_date "Nullable optional deadline"
        string reference_url "Lecturer instruction link"
        string reference_file_name "Lecturer instruction file"
        string reference_file_content "Extracted guideline text"
        string reference_file_data_url "Downloadable file data URL"
        string reference_file_mime
    }
    SUBMISSIONS {
        int id PK
        int assignment_id FK
        int student_id FK
        string repo_url "Any submitted link/URL"
        string file_name "Uploaded solution file"
        string content "Written answer / extracted text"
        string file_data_url "Downloadable solution file"
        string file_mime
        string llm_review "Critical rubric review & deductions"
        string llm_comparison "Anonymous peer comparison"
        int score "0-100 based on lecturer guidelines"
    }
```
