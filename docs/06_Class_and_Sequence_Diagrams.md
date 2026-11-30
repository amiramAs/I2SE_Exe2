# Low-Level Class Diagrams & Sequence Diagrams — Task 8

**Project:** LiveClass AI — Web-Based Teaching Tool  

---

## 1. Low-Level UML Class Diagram

The following UML class diagram details the object-oriented classes, attributes, method signatures, and associations implemented in `src/db/` and `src/services/`.

```mermaid
classDiagram
    class DatabaseManager {
        -DatabaseSync db
        -string dbPath
        +constructor(dbPath: string)
        +initSchema() void
        +seedInitialData() void
        +getDb() DatabaseSync
        +close() void
    }

    class AuthService {
        -DatabaseManager dbManager
        -OAuth2Client googleClient
        -Set~string~ adminEmails
        +constructor(dbManager: DatabaseManager)
        +authenticateGoogleUser(payload: Object) User
        +loginWithGoogleCredential(credential: string) User
        +registerWithPassword(name, email, password) User
        +loginWithPassword(email, password) User
        +issueSessionToken(user: User) string
        +getUserFromSessionToken(token: string) User
        +getUserById(userId: number) User
        +getAllUsers() User[]
    }

    class AttendanceService {
        -DatabaseManager dbManager
        +constructor(dbManager: DatabaseManager)
        +createCourse(lecturerId: number, code: string, name: string, description: string) Course
        +getCoursesForUser(userId: number, role: string) Course[]
        +getAllCoursesWithActiveSession() Course[]
        +extractQrToken(rawInput: string) string
        +enrollStudent(courseId: number, studentId: number) Enrollment
        +enrollStudentByQrToken(qrToken: string, studentId: number) QRAutoEnrollResult
        +startSession(courseId: number, title: string, lat: number, lng: number, maxDist: number, gpsRequired: boolean) Session
        +endSession(sessionId: number) Session
        +calculateHaversineDistance(lat1: number, lon1: number, lat2: number, lon2: number) number
        +recalculateSessionAttendance(sessionId: number) Session
        +updateSessionMaxDistance(sessionId: number, maxDistanceMeters: number) Session
        +setSessionGpsRequired(sessionId: number, gpsRequired: boolean) Session
        +tryAutoCenterLecturerOnStudentCluster(sessionId: number, clusterRadiusMeters: number, minStudents: number) AutoCenterResult
        +centerLecturerOnStudents(sessionId: number) Session
        +checkInStudent(params: CheckInRequest) AttendanceRecord
        +updatePhotoHeadcount(sessionId: number, count: number, photoDataUrl: string) PhotoAuditResult
        +toggleManualAttendance(sessionId: number, studentId: number, status: string) AttendanceRecord
        +getCourseAttendanceHistory(courseId: number, filterStudentId: number) AttendanceHistoryReport
        +exportAttendanceCSV(courseId: number, filterStudentId: number) string
    }

    class QAService {
        -DatabaseManager dbManager
        +constructor(dbManager: DatabaseManager)
        +askQuestion(courseId: number, sessionId: number, studentId: number, content: string, isAnonymous: boolean) Question
        +getQuestionById(questionId: number) Question
        +dismissLiveQuestion(questionId: number) Question
        +replyToQuestion(questionId: number, replyText: string, authorUser: Object) Question
        +getQuestionsByCourse(courseId: number) Question[]
        +getQuestionHistory(filters: Object) QuestionHistoryReport
        +exportQuestionsCSV(filters: Object) string
    }

    class PollService {
        -DatabaseManager dbManager
        +constructor(dbManager: DatabaseManager)
        +createPoll(courseId: number, sessionId: number, question: string, options: string[], allowMultiple: boolean) Poll
        +closePoll(pollId: number) Poll
        +castVote(pollId: number, studentId: number, optionSelection: number|number[]) VoteConfirmation
        +getActivePollForStudent(courseId: number, studentId: number) StudentPollView
        +getPollForLecturer(pollId: number) PollResults
        +getActivePollForLecturerByCourse(courseId: number) PollResults
    }

    class LLMService {
        -DatabaseSync db
        -string apiKey
        -string lastProvider
        +constructor(dbManager: DatabaseManager, apiKey: string)
        +generateLectureSummary(params: SummaryRequest) LectureSummary
        +getSummaryById(summaryId: number) LectureSummary
        +publishLectureSummary(summaryId: number, updatedMarkdown: string, updatedTitle: string) LectureSummary
        +getSummariesForCourse(courseId: number, role: string) LectureSummary[]
        +detectPeopleInClassroomPhoto(imageBase64: string, clientDetectedCount: number) PhotoDetectionResult
        +countPeopleInClassroomPhoto(imageBase64: string, clientDetectedCount: number) number
        +reviewAndCompareHomework(targetSubmission: Submission, peerSubmissions: Submission[], assignment: Assignment) HomeworkLLMFeedback
    }

    class HomeworkService {
        -DatabaseManager dbManager
        -LLMService llmService
        +constructor(dbManager: DatabaseManager, llmService: LLMService)
        +createAssignment(courseId: number, title: string, description: string, submissionType: string, dueDate: string, referenceOptions: Object) Assignment
        +isAssignmentPastDue(assignment: Assignment) boolean
        +submitHomework(params: SubmissionRequest) Submission
        +fetchUrlReferenceSummary(targetUrl: string) string
        +fetchGitHubRepoSummary(repoUrl: string) string
        +generateOnDemandReview(submissionId: number) Submission
        +getAssignmentSubmissions(assignmentId: number) Submission[]
        +exportAssignmentGradesCSV(assignmentId: number) string
    }

    class UserManagementService {
        -DatabaseManager dbManager
        +constructor(dbManager: DatabaseManager)
        +listUsers() UserSummary[]
        +listAllCourses() CourseSummary[]
        +getUserProfile(userId: number) UserActivityProfile
        +setUserRole(actorId: number, userId: number, role: string) User
        +enrollUser(userId: number, courseId: number) UserActivityProfile
        +unenrollUser(userId: number, courseId: number) UserActivityProfile
        +importStudentsFromCsv(csvText: string, options: Object) CsvImportResult
    }

    AuthService --> DatabaseManager : uses
    AttendanceService --> DatabaseManager : uses
    QAService --> DatabaseManager : uses
    PollService --> DatabaseManager : uses
    LLMService --> DatabaseManager : uses
    HomeworkService --> DatabaseManager : uses
    HomeworkService --> LLMService : delegates AI analysis
    UserManagementService --> DatabaseManager : uses
```

---

## 2. Sequence Diagrams for Core Features

### 2.1 Dual-Factor Attendance + Lecturer Phone-to-PC Classroom Photo Audit

```mermaid
sequenceDiagram
    actor Student as 📱 Student (Phone)
    actor LecturerPhone as 📱 Lecturer (Phone Admin)
    participant Server as ⚙️ Express + Socket.IO
    participant AttSvc as 🛡️ AttendanceService
    participant LLM as 🤖 CV / LLMService
    actor LecturerPC as 🖥️ Lecturer PC (Projector)

    LecturerPC->>Server: POST /api/sessions/start (startSession with GPS lat/lng, maxDistanceMeters, gpsRequired)
    Server->>AttSvc: startSession(courseId, title, lat, lng, maxDistanceMeters, gpsRequired)
    AttSvc-->>LecturerPC: Returns Session + QR Code DataURL

    Student->>Server: 1. Scans QR Link / Enters QR Token (POST /api/attendance/enroll-qr)
    Server->>AttSvc: enrollStudentByQrToken(qrToken, studentId) [extractQrToken + enrollStudent]
    AttSvc-->>Student: 200 OK {enrolled: true, newlyEnrolled, alreadyEnrolled, course, session} (Switches UI directly to Course)
    Server-->>LecturerPC: Socket.IO emit("attendance:updated" & "user:updated")

    Student->>Server: 2. Confirms Attendance with Device GPS (POST /api/attendance/checkin)
    Server->>AttSvc: enrollStudent(courseId, studentId) [Idempotent safety check]
    Server->>AttSvc: calculateHaversineDistance(lecturerGPS, studentGPS)
    Server->>AttSvc: tryAutoCenterLecturerOnStudentCluster(sessionId, 50m, 5 students)
    Note over AttSvc: If >=5 students are clustered within <=50m radius and lecturer PC is far,<br/>relocates lecturer GPS to student cluster centroid & re-verifies!
    AttSvc-->>Server: Status: PRESENT (within max_distance_meters or gps_required=0)
    Server-->>Student: 200 OK (Checked In & Enrolled)
    Server-->>LecturerPC: Socket.IO emit("attendance:updated", {registeredCount: 25})

    opt Lecturer adjusts radius, toggles GPS requirement (shelter/jamming), or centers on students
        LecturerPC->>Server: PATCH /api/sessions/:id/location-settings {maxDistanceMeters, gpsRequired, centerOnStudents}
        Server->>AttSvc: updateSessionMaxDistance / setSessionGpsRequired / centerLecturerOnStudents
        AttSvc-->>LecturerPC: Socket.IO emit("session:updated" & "attendance:updated")
    end

    Note over LecturerPhone,LecturerPC: Lecturer snaps/uploads real classroom photo (high-res, hidden behind "Show Photo" toggle)
    LecturerPhone->>Server: POST /api/sessions/:id/photo-audit {rawPhotoDataUrl}
    Server->>LLM: detectPeopleInClassroomPhoto(rawPhotoDataUrl)
    LLM-->>Server: {boxes: [[ymin,xmin,ymax,xmax], ...], rawCount: 36, count: 40 (+10% balancer)}
    Server->>AttSvc: updatePhotoHeadcount(sessionId, 40, annotatedPhotoDataUrl)
    AttSvc-->>Server: {registeredCount: 45, photoHeadcount: 40, fraudAlert: true}
    Server-->>LecturerPC: Socket.IO emit("photo:audited", {alert: "45 Registered vs 40 in Photo!"})
    LecturerPC->>Server: PATCH /api/attendance/manual (Lecturer manually edits roster)
```

### 2.2 Live & Offline Q&A (OS Push to Lecturer Outside Site), In-Site Threaded Replies (OS Push to Asking Student) & Lecturer Question History

```mermaid
sequenceDiagram
    actor Student as 📱 Student
    participant Server as ⚙️ Express + Socket.IO
    participant QASvc as 💬 QAService
    actor LecturerPC as 🖥️ Lecturer PC (Projector / Outside Browser)

    rect rgb(235, 245, 255)
        Note over Student,LecturerPC: Scenario A: Student Asks Question -> OS Push to Lecturer (Even Outside Site)
        Student->>Server: POST /api/questions {courseId, sessionId, studentId, content, isAnonymous}
        Server->>QASvc: askQuestion(courseId, sessionId, studentId, content, isAnonymous)
        QASvc-->>Server: Question (enriched with course_code, session_title, status="PENDING")
        Server-->>LecturerPC: Socket.IO emit("question:new", question)
        Note over LecturerPC: Plays Web Audio Chime + Native OS Push Notification (new Notification / sw.js)<br/>+ Floating Toast + Projector Popup Modal (with inline reply input)
        alt Lecturer answers verbally
            LecturerPC->>Server: PATCH /api/questions/:id/dismiss
        else Lecturer replies in writing (from Modal or Question History tab)
            LecturerPC->>Server: PATCH /api/questions/:id/reply {replyText, userId, authorName, authorRole}
            Server->>QASvc: replyToQuestion(questionId, replyText, authorUser)
            QASvc-->>Server: Updated Question + question_replies thread
            Server-->>Student: Socket.IO emit("question:replied", {question, reply, target_student_id})
            Note over Student: Asking Student receives Native OS Push Notification + Audio Chime + Toast + Tab Badge!
        end
    end

    rect rgb(245, 255, 240)
        Note over Student,LecturerPC: Scenario B: Lecturer Browses & Exports Filtered Question History
        LecturerPC->>Server: GET /api/questions/history?courseId=&sessionId=&status=&studentId=&search=
        Server->>QASvc: getQuestionHistory(filters)
        QASvc-->>LecturerPC: {questions, sessions, students, stats}
        LecturerPC->>Server: GET /api/questions/history-export.csv
        Server->>QASvc: exportQuestionsCSV(filters)
        QASvc-->>LecturerPC: UTF-8 CSV Spreadsheet Download
    end
```

### 2.3 On-the-Spot Multiple-Choice (KISS) Poll (Single / Multi-Select & Projector-Only Results)

```mermaid
sequenceDiagram
    actor LecturerPC as 🖥️ Lecturer PC (Projector)
    participant Server as ⚙️ Express + Socket.IO
    participant PollSvc as 📊 PollService
    actor Student as 📱 Student Phone

    LecturerPC->>Server: POST /api/polls {courseId, sessionId, question, options: ["A","B","C","D"], allowMultiple}
    Server->>PollSvc: createPoll(courseId, sessionId, question, options, allowMultiple)
    PollSvc-->>Server: Poll + Direct Poll QR Code
    Server-->>Student: Socket.IO emit("poll:started", {id, question, options, allow_multiple})
    Server-->>LecturerPC: Displays Poll QR & Live 0% Bar Chart on Projector

    Student->>Server: POST /api/polls/:id/vote {optionIndex OR optionIndices: [0, 1]}
    Server->>PollSvc: castVote(pollId, studentId, selection)
    PollSvc-->>Student: {voted: true, selected_option_indices, message: "Your vote has been recorded!"}
    Note over Student: Phone shows confirmation only (no chart spoilers)
    Server->>PollSvc: getPollForLecturer(pollId)
    Server-->>LecturerPC: Socket.IO emit("poll:results_updated", tallies)
```

### 2.4 Live Lecture Recording / Audio-Video Upload -> LLM Draft Summary -> Lecturer Publish

```mermaid
sequenceDiagram
    actor LecturerPC as 🖥️ Lecturer PC
    participant Server as ⚙️ Express + Socket.IO
    participant LLM as 🤖 LLMService
    actor Student as 📱 Enrolled Students

    LecturerPC->>LecturerPC: Clicks "Start Recording" (MediaRecorder + Web Speech) or Uploads Audio/Video/Transcript
    Note over LecturerPC: Large audio/video files are compressed client-side to compact WAV via OfflineAudioContext
    LecturerPC->>Server: POST /api/summaries/generate {courseId, title, transcript, mediaBase64, mediaMimeType}
    Server->>LLM: generateLectureSummary({courseId, title, transcript, mediaBase64, mediaMimeType})
    LLM-->>Server: Structured Markdown & LaTeX Summary (Draft, is_published = 0)
    Server-->>LecturerPC: Returns Draft Summary for Lecturer Review/Editing (rendered with Marked.js + KaTeX)
    LecturerPC->>Server: PATCH /api/summaries/:id/publish {summaryMarkdown, title}
    Server-->>Student: Socket.IO emit("summary:published") — Appears on Course Page by Date
```

### 2.5 Multi-Disciplinary Homework with Lecturer Guideline File/Link, Optional Deadline & Rigorous LLM Peer Comparison

```mermaid
sequenceDiagram
    actor LecturerPC as 🖥️ Lecturer
    actor Student as 📱 Student
    participant Server as ⚙️ Express Server
    participant HWSvc as 📂 HomeworkService
    participant LLM as 🤖 LLMService

    LecturerPC->>Server: POST /api/assignments {title, description, submissionType, dueDate (optional), referenceUrl, referenceFile*}
    Server->>HWSvc: createAssignment(courseId, title, description, submissionType, dueDate, referenceOptions)
    HWSvc-->>Student: Assignment + Downloadable Guideline File/Link + Optional Due Date Badge Visible

    Student->>Server: POST /api/submissions {assignmentId, repoUrl/linkUrl, fileName, fileDataUrl, content}
    Server->>HWSvc: submitHomework(...) [Checks isAssignmentPastDue(assignment)]
    HWSvc-->>Student: Submission Saved (or Rejected if Past Due Date)

    Note over Student: Student clicks "Get AI Grade & Review" whenever ready
    Student->>Server: POST /api/submissions/:id/analyze
    Server->>HWSvc: generateOnDemandReview(submissionId)
    HWSvc->>HWSvc: fetchUrlReferenceSummary(assignment.reference_url & target.repo_url)
    HWSvc->>HWSvc: Load all peer submissions submitted so far for this assignment
    HWSvc->>LLM: reviewAndCompareHomework(targetSubmission, peerSubmissions, enrichedAssignment)
    LLM-->>HWSvc: {llm_review (critical itemized deductions vs guidelines), llm_comparison, score (0-100)}
    HWSvc-->>Student: Displays Rigorous Guideline-Based Score + Review + Anonymous Peer Comparison
    HWSvc-->>LecturerPC: Lecturer inspects/downloads all submissions & their LLM reviews
    LecturerPC->>Server: GET /api/assignments/:id/grades-export.csv
    Server->>HWSvc: exportAssignmentGradesCSV(assignmentId)
    HWSvc-->>LecturerPC: UTF-8 CSV Grades Spreadsheet Download (All Submitting Students)
```
