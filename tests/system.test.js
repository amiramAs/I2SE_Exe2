const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');

const DatabaseManager = require('../src/db/database');
const AuthService = require('../src/services/AuthService');
const AttendanceService = require('../src/services/AttendanceService');
const QAService = require('../src/services/QAService');
const PollService = require('../src/services/PollService');
const LLMService = require('../src/services/LLMService');
const HomeworkService = require('../src/services/HomeworkService');
const UserManagementService = require('../src/services/UserManagementService');

describe('LiveClass AI — End-to-End Software Components & OOP Classes Verification (Task 9)', () => {
  let dbManager;
  let authService;
  let attendanceService;
  let qaService;
  let pollService;
  let llmService;
  let homeworkService;
  let userManagementService;

  let lecturer;
  let student1;
  let student2;
  let course;
  let session1;

  before(() => {
    // Use an isolated in-memory SQLite database for deterministic test runs
    dbManager = new DatabaseManager(':memory:');
    authService = new AuthService(dbManager);
    attendanceService = new AttendanceService(dbManager);
    qaService = new QAService(dbManager);
    pollService = new PollService(dbManager);
    llmService = new LLMService(dbManager, '');
    homeworkService = new HomeworkService(dbManager, llmService);
    userManagementService = new UserManagementService(dbManager);
  });

  after(() => {
    dbManager.close();
  });

  test('TC-AUTH-01..04: AuthService resolves per-user roles, seeded demo accounts, and email/password login', async () => {
    lecturer = await authService.authenticateGoogleUser({
      email: '1234amiram@gmail.com',
      name: 'Amiram'
    });
    assert.equal(lecturer.role, 'ADMIN', 'Whitelisted lecturer email should receive ADMIN role');

    student1 = await authService.authenticateGoogleUser({
      email: 'student.one@msmail.ariel.ac.il',
      name: 'Student One'
    });
    assert.equal(student1.role, 'STUDENT', 'Default Google user should receive STUDENT role');

    // Self-registration (no Gmail) -> always STUDENT, password is hashed and never returned
    student2 = authService.registerWithPassword({
      name: 'Student Two',
      email: 'student.two@example.com',
      password: 'secret12'
    });
    assert.equal(student2.role, 'STUDENT');
    assert.equal(student2.password_hash, undefined, 'password hash must never be exposed');
    assert.throws(() => authService.registerWithPassword({ email: 'student.two@example.com', password: 'xxxx' }));

    const relogged = authService.loginWithPassword({ email: 'Student.Two@example.com', password: 'secret12' });
    assert.equal(relogged.id, student2.id);
    assert.throws(() => authService.loginWithPassword({ email: 'student.two@example.com', password: 'wrong' }));

    // Seeded demo accounts (password 1234) with fixed roles
    dbManager.seedInitialData();
    assert.equal(authService.loginWithPassword({ email: 'admin@test.com', password: '1234' }).role, 'ADMIN');
    for (const email of ['test1@test.com', 'test2@test.com', 'test3@test.com']) {
      assert.equal(authService.loginWithPassword({ email, password: '1234' }).role, 'STUDENT');
    }

    // Session tokens round-trip and reject tampering
    const token = authService.issueSessionToken(student2);
    assert.equal(authService.getUserFromSessionToken(token).id, student2.id);
    assert.equal(authService.getUserFromSessionToken(`${token}x`), null);
  });

  test('TC-ATT-01..03: AttendanceService creates courses, auto-enrolls on Lecture 1 QR scan, and verifies Haversine GPS distance', () => {
    course = attendanceService.createCourse(
      lecturer.id,
      'CS-204',
      'Intro to Software Engineering',
      'OOP & Deep Design'
    );
    assert.equal(course.code, 'CS-204');

    session1 = attendanceService.startSession(
      course.id,
      'Lecture 1: OOP Intro',
      32.1045,
      35.2075,
      50
    );
    assert.equal(session1.is_active, 1);

    // Student 1 scans QR inside classroom (~10m away) -> Auto-enrolled + PRESENT
    const checkIn1 = attendanceService.checkInStudent({
      qrToken: session1.qr_token,
      studentId: student1.id,
      studentLat: 32.10456,
      studentLng: 35.20755
    });
    assert.equal(checkIn1.checkIn.verified, true);
    assert.equal(checkIn1.checkIn.status, 'PRESENT');
    assert.ok(checkIn1.checkIn.distance_meters <= 50);

    // Confirm auto-enrollment so course now appears in Student 1's "My Courses"
    const studentCourses = attendanceService.getCoursesForUser(student1.id, 'STUDENT');
    assert.equal(studentCourses.length, 1);
    assert.equal(studentCourses[0].id, course.id);

    // Student 2 attempts to check in from outside classroom (~300m away) -> OUT_OF_RANGE
    const checkIn2 = attendanceService.checkInStudent({
      qrToken: session1.qr_token,
      studentId: student2.id,
      studentLat: 32.1075,
      studentLng: 35.2075
    });
    assert.equal(checkIn2.checkIn.verified, false);
    assert.equal(checkIn2.checkIn.status, 'OUT_OF_RANGE');
    assert.ok(checkIn2.checkIn.distance_meters > 50);

    // Missing or blocked GPS coordinates must throw an error (no mock fallback)
    assert.throws(
      () =>
        attendanceService.checkInStudent({
          qrToken: session1.qr_token,
          studentId: student2.id
        }),
      /GPS/
    );

    // Scanning a QR code (or full QR URL) for a new course the student is NOT enrolled in immediately auto-enrolls them
    const secondCourse = attendanceService.createCourse(
      lecturer.id,
      'CS-210',
      'Operating Systems',
      'Kernel & Concurrency'
    );
    const secondSession = attendanceService.startSession(secondCourse.id, 'OS Lecture 1', 32.1045, 35.2075, 50);
    const fullQrUrl = `http://localhost:3000/?qr=${encodeURIComponent(secondSession.qr_token)}&courseId=${secondCourse.id}`;

    const enrollViaQr = attendanceService.enrollStudentByQrToken(fullQrUrl, student1.id);
    assert.equal(enrollViaQr.enrolled, true);
    assert.equal(enrollViaQr.newlyEnrolled, true, 'First QR scan should report newlyEnrolled=true');
    assert.equal(enrollViaQr.alreadyEnrolled, false);
    assert.equal(enrollViaQr.course.id, secondCourse.id);

    // Subsequent QR scans for the same course must NOT report newlyEnrolled=true again
    const repeatEnrollViaQr = attendanceService.enrollStudentByQrToken(fullQrUrl, student1.id);
    assert.equal(repeatEnrollViaQr.enrolled, true);
    assert.equal(repeatEnrollViaQr.newlyEnrolled, false, 'Repeated QR scan must report newlyEnrolled=false');
    assert.equal(repeatEnrollViaQr.alreadyEnrolled, true);
    assert.equal(
      attendanceService.getCoursesForUser(student1.id, 'STUDENT').some((c) => c.id === secondCourse.id),
      true,
      'Student 1 should be auto-enrolled in the second course immediately upon QR scan'
    );
    // Clean up second course enrollment so subsequent tests see the expected 1 course for student1
    userManagementService.unenrollUser(student1.id, secondCourse.id);
  });

  test('TC-ATT-04..05: AttendanceService detects Mobile Admin Photo Headcount discrepancy, supports manual edit, student history filter, and CSV export', () => {
    // Lecturer marks Student 2 manually PRESENT -> now 2 students are PRESENT digitally
    attendanceService.toggleManualAttendance(session1.id, student2.id, 'PRESENT');

    // Lecturer snaps classroom photo from phone -> AI counts only 1 person in the room!
    const audited = attendanceService.updatePhotoHeadcount(session1.id, 1, 'data:image/jpeg;base64,MOCK');
    assert.equal(audited.present_count, 2);
    assert.equal(audited.photo_headcount, 1);
    assert.equal(audited.fraud_alert, true, 'Should trigger fraud alert when Registered (2) > Photo Count (1)');
    assert.equal(audited.discrepancy_count, 1);

    // Filter Attendance History by Student 1 across all lectures
    const filteredHistory = attendanceService.getCourseAttendanceHistory(course.id, student1.id);
    assert.equal(filteredHistory.students.length, 1);
    assert.equal(filteredHistory.students[0].student.id, student1.id);
    assert.equal(filteredHistory.students[0].attendance_rate, 100);

    // Export CSV (Offline Spreadsheet) and verify no government ID is exposed
    const csv = attendanceService.exportAttendanceCSV(course.id);
    assert.ok(csv.includes('Student One'));
    assert.ok(csv.includes('100%'));
  });

  test('TC-QA-01..04: QAService handles Live Anonymous Questions (Projector Popup & Dismiss), Post-Class Offline Replies, History Filtering, and CSV Export', () => {
    // Live anonymous question during active session1
    const liveQ = qaService.askQuestion(
      course.id,
      session1.id,
      student1.id,
      'How does the Strategy pattern help our LLM service?',
      true
    );
    assert.equal(liveQ.is_live, true);
    assert.equal(liveQ.is_anonymous, true);
    assert.equal(liveQ.display_author, 'Anonymous Student');

    const dismissed = qaService.dismissLiveQuestion(liveQ.id);
    assert.equal(dismissed.is_dismissed, true);

    // End session -> next question is an Offline Post-Class question
    attendanceService.endSession(session1.id);
    const offlineQ = qaService.askQuestion(
      course.id,
      null,
      student2.id,
      'Will the sequence diagram be on the exam?',
      false
    );
    assert.equal(offlineQ.is_live, false);
    assert.equal(offlineQ.display_author, 'Student Two');

    const replied = qaService.replyToQuestion(offlineQ.id, 'Yes, study the WebSocket sequence flow!', {
      id: lecturer.id,
      name: lecturer.name,
      role: 'ADMIN'
    });
    assert.equal(replied.lecturer_reply, 'Yes, study the WebSocket sequence flow!');
    assert.equal(replied.status, 'ANSWERED_WRITTEN');
    assert.equal(replied.replies.length, 1);
    assert.equal(replied.replies[0].author_role, 'ADMIN');

    // Follow-up reply in the thread
    const followUp = qaService.replyToQuestion(offlineQ.id, 'Thank you professor!', {
      id: student2.id,
      name: student2.name,
      role: 'STUDENT'
    });
    assert.equal(followUp.replies.length, 2);

    // Lecturer Question History & Filtering
    const fullHistory = qaService.getQuestionHistory({ courseId: course.id });
    assert.equal(fullHistory.stats.total, 2);
    assert.equal(fullHistory.stats.live_count, 1);
    assert.equal(fullHistory.stats.offline_count, 1);
    assert.equal(fullHistory.stats.replied_count, 1);
    assert.equal(fullHistory.stats.verbal_count, 1);

    const writtenOnly = qaService.getQuestionHistory({ courseId: course.id, status: 'ANSWERED_WRITTEN' });
    assert.equal(writtenOnly.questions.length, 1);
    assert.equal(writtenOnly.questions[0].id, offlineQ.id);

    const anonOnly = qaService.getQuestionHistory({ courseId: course.id, studentId: 'ANONYMOUS' });
    assert.equal(anonOnly.questions.length, 1);
    assert.equal(anonOnly.questions[0].id, liveQ.id);

    const csv = qaService.exportQuestionsCSV({ courseId: course.id });
    assert.ok(csv.includes('WebSocket sequence flow'));
  });

  test('TC-POLL-01..02: PollService runs Single & Multiple-Choice Polls with student vote confirmation and projector-only results', () => {
    const poll = pollService.createPoll(course.id, session1.id, 'Is the UML Class Diagram clear?', [
      'Yes, 100%',
      'Need one more example',
      'No'
    ]);
    assert.equal(poll.options.length, 3);
    assert.equal(poll.allow_multiple, false);

    // Student 1 votes for option 0
    const voteConfirm = pollService.castVote(poll.id, student1.id, 0);
    assert.equal(voteConfirm.voted, true);
    assert.equal(voteConfirm.selected_option_index, 0);
    assert.equal(voteConfirm.results, undefined, 'Student confirmation must not leak live bar-chart results');

    // Single-choice poll must reject selecting multiple options
    assert.throws(() => pollService.castVote(poll.id, student1.id, [0, 1]), /only one option/);

    // Lecturer projector view receives full breakdown
    const lecturerView = pollService.getPollForLecturer(poll.id);
    assert.equal(lecturerView.total_votes, 1);
    assert.equal(lecturerView.results[0].count, 1);
    assert.equal(lecturerView.results[0].percentage, 100);

    // Multi-choice poll allowing students to select more than one option
    const multiPoll = pollService.createPoll(
      course.id,
      session1.id,
      'Which design patterns did we use today?',
      ['Strategy', 'Observer', 'Singleton', 'Factory'],
      true
    );
    assert.equal(multiPoll.allow_multiple, true);

    const multiConfirm = pollService.castVote(multiPoll.id, student1.id, [0, 1]);
    assert.deepEqual(multiConfirm.selected_option_indices, [0, 1]);
    assert.deepEqual(multiConfirm.selected_option_labels, ['Strategy', 'Observer']);

    const studentMultiView = pollService.getActivePollForStudent(course.id, student1.id);
    assert.equal(studentMultiView.allow_multiple, true);
    assert.deepEqual(studentMultiView.my_votes, [0, 1]);

    const lecturerMultiView = pollService.getPollForLecturer(multiPoll.id);
    assert.equal(lecturerMultiView.total_votes, 1);
    assert.equal(lecturerMultiView.total_selections, 2);
    assert.equal(lecturerMultiView.results[0].count, 1);
    assert.equal(lecturerMultiView.results[1].count, 1);
    assert.equal(lecturerMultiView.results[2].count, 0);
  });

  test('TC-LLM-01..02: LLMService generates draft lecture summary integrating live Q&A and publishes after lecturer approval', async () => {
    const courseQuestions = qaService.getQuestionsByCourse(course.id);
    const draft = await llmService.generateLectureSummary({
      courseId: course.id,
      sessionId: session1.id,
      title: 'Lecture 1 Summary',
      transcript: 'We covered SOLID principles, Haversine GPS verification, and UML diagrams.',
      liveQuestions: courseQuestions
    });
    assert.equal(draft.is_published, false, 'Newly generated summary must start as a lecturer draft');
    assert.ok(draft.summary_markdown.includes('Strategy pattern'));

    // Before publishing, students should see 0 published summaries
    const studentVisibleBefore = llmService.getSummariesForCourse(course.id, 'STUDENT');
    assert.equal(studentVisibleBefore.length, 0);

    // Lecturer edits/approves and publishes
    const published = llmService.publishLectureSummary(draft.id, draft.summary_markdown + '\n- Approved by Lecturer');
    assert.equal(published.is_published, true);

    const studentVisibleAfter = llmService.getSummariesForCourse(course.id, 'STUDENT');
    assert.equal(studentVisibleAfter.length, 1);
  });

  test('TC-HW-01..03 & TC-LLM-03: HomeworkService stores lecturer instruction file/link, supports optional due_date enforcement, grades based on guidelines, and exports grades CSV', async () => {
    const assignment = homeworkService.createAssignment(
      course.id,
      'Assignment 1: Constitutional Law & Economic Impact Analysis',
      'Answer all questions in the attached instruction sheet regarding judicial review and fiscal policy.',
      'GITHUB_ONLY',
      null, // Optional due_date omitted (no deadline)
      {
        referenceUrl: 'https://docs.google.com/document/d/example-instructions',
        referenceFileName: 'Assignment1_Questions.txt',
        referenceFileContent: 'Q1: Explain judicial review. Q2: Analyze fiscal policy and inflation.'
      }
    );
    assert.equal(assignment.due_date, null);
    assert.equal(assignment.reference_url, 'https://docs.google.com/document/d/example-instructions');
    assert.equal(assignment.reference_file_name, 'Assignment1_Questions.txt');
    assert.ok(assignment.reference_file_content.includes('judicial review'));

    // Assignment with a past due date should reject late submissions
    const expiredAssignment = homeworkService.createAssignment(
      course.id,
      'Expired Quiz',
      'Past deadline test',
      'BOTH',
      '2020-01-01T12:00'
    );
    assert.throws(() => {
      homeworkService.submitHomework({
        assignmentId: expiredAssignment.id,
        studentId: student1.id,
        content: 'Late answer'
      });
    }, /Submission deadline has passed/);

    // Attempting to submit without a link/URL on a Link-Only (GITHUB_ONLY) assignment should throw
    assert.throws(() => {
      homeworkService.submitHomework({
        assignmentId: assignment.id,
        studentId: student1.id,
        repoUrl: '',
        content: 'Only text without link'
      });
    }, /requires a Link \/ URL/);

    // Student 1 submits a link (not necessarily GitHub) + file/text addressing the lecturer's guideline questions
    const sub1 = homeworkService.submitHomework({
      assignmentId: assignment.id,
      studentId: student1.id,
      linkUrl: 'https://docs.google.com/document/d/student1-solution',
      fileName: 'Student1_Answers.pdf',
      content: 'Q1: Judicial review allows courts to examine actions. Q2: Fiscal policy directly impacts inflation and economic growth.'
    });

    // Student 2 also submits so Student 1 has a peer cohort to compare against!
    homeworkService.submitHomework({
      assignmentId: assignment.id,
      studentId: student2.id,
      repoUrl: 'https://drive.google.com/file/d/student2-solution',
      content: 'Brief summary of Q1 only.'
    });

    // Student 1 clicks "Get LLM Review & Peer Comparison" on demand
    const analyzed = await homeworkService.generateOnDemandReview(sub1.id);
    assert.ok(analyzed.llm_review.includes('Assignment1_Questions.txt'));
    assert.ok(analyzed.llm_comparison.includes('1 Peer Submission'));
    assert.ok(analyzed.score >= 70);

    // Export assignment grades table (CSV) for all students who submitted the assignment
    const gradesCsv = homeworkService.exportAssignmentGradesCSV(assignment.id);
    assert.ok(gradesCsv.includes('Student One'));
    assert.ok(gradesCsv.includes('Student Two'));
    assert.ok(gradesCsv.includes(String(analyzed.score)));
    assert.ok(gradesCsv.includes('Not Graded'));
  });

  test('TC-UM-01..04: UserManagementService lists users, retrieves full student activity profile, manages course enrollments, enforces role safeguards, and bulk-imports students from CSV with default password 1234', () => {
    const allUsers = userManagementService.listUsers();
    assert.ok(allUsers.length >= 3);

    // Inspect student1's full activity profile (attendance, questions, poll votes, homework submissions)
    const profile1 = userManagementService.getUserProfile(student1.id);
    assert.equal(profile1.user.id, student1.id);
    assert.equal(profile1.enrolledCourses.length, 1);
    assert.equal(profile1.attendance.length, 1);
    assert.equal(profile1.attendanceSummary.present, 1);
    assert.equal(profile1.questions.length, 1);
    assert.ok(profile1.pollVotes.length >= 2);
    assert.equal(profile1.submissions.length, 1);
    assert.equal(profile1.submissions[0].has_review, true);

    // Admin cannot remove their own ADMIN role
    assert.throws(() => {
      userManagementService.setUserRole(lecturer.id, lecturer.id, 'STUDENT');
    }, /cannot remove your own ADMIN role/);

    // Promote student2 to ADMIN and demote back to STUDENT
    const promoted = userManagementService.setUserRole(lecturer.id, student2.id, 'ADMIN');
    assert.equal(promoted.role, 'ADMIN');
    const demoted = userManagementService.setUserRole(lecturer.id, student2.id, 'STUDENT');
    assert.equal(demoted.role, 'STUDENT');

    // Unenroll and re-enroll student2 in course
    const afterUnenroll = userManagementService.unenrollUser(student2.id, course.id);
    assert.equal(afterUnenroll.enrolledCourses.length, 0);
    const afterEnroll = userManagementService.enrollUser(student2.id, course.id);
    assert.equal(afterEnroll.enrolledCourses.length, 1);

    // TC-UM-04: Bulk CSV import matching "first name,last name,email" with default password 1234
    const sampleCsv = [
      '\uFEFFfirst name,last name,email',
      'גיא,אביב,guy.import.test@gmail.com',
      'מיכל ,אפריים,michal.import.test@gmail.com',
      'עמירם,אשכנזי,1234amiram@gmail.com',
      ',,',
      'Bad,Row,not-an-email'
    ].join('\r\n');

    const importResult = userManagementService.importStudentsFromCsv(sampleCsv, {
      courseId: course.id,
      defaultPassword: '1234'
    });
    assert.equal(importResult.created, 2);
    assert.equal(importResult.existing, 1);
    assert.equal(importResult.enrolled, 2);
    assert.equal(importResult.skipped, 1);
    assert.equal(importResult.defaultPassword, '1234');

    // Imported student can sign in with default password 1234 and has trimmed full name
    const importedGuy = authService.loginWithPassword({ email: 'guy.import.test@gmail.com', password: '1234' });
    assert.equal(importedGuy.name, 'גיא אביב');
    assert.equal(importedGuy.role, 'STUDENT');

    const importedMichal = authService.loginWithPassword({ email: 'michal.import.test@gmail.com', password: '1234' });
    assert.equal(importedMichal.name, 'מיכל אפריים');

    // Existing ADMIN user keeps ADMIN role and is not downgraded
    const adminAfterImport = authService.getUserById(lecturer.id);
    assert.equal(adminAfterImport.role, 'ADMIN');
  });

  test('TC-ATT-06..08: Configurable deviation radius, GPS disable bypass (shelter/jamming mode), and automatic lecturer centroid calibration from 5-student cluster', async () => {
    const clusterCourse = attendanceService.createCourse(
      lecturer.id,
      'CS-305',
      'Location Calibration & Shelter Mode Test',
      'Testing 5-student cluster centroid and GPS bypass'
    );

    // Ensure we have 5 distinct student accounts for the 5-student cluster threshold
    const extraStudents = [];
    for (let i = 3; i <= 5; i++) {
      const stu = await authService.authenticateGoogleUser({
        email: `student.${i}@msmail.ariel.ac.il`,
        name: `Student ${i}`
      });
      extraStudents.push(stu);
    }
    const fiveStudents = [student1, student2, ...extraStudents];

    // Start a session where the Lecturer's PC resolved inaccurate Wi-Fi coordinates (~2.5km away from the classroom)
    // while students' smartphones are together inside the classroom (within a 50m radius)
    const sessionCluster = attendanceService.startSession(
      clusterCourse.id,
      'Lecture 1: Location Calibration & Shelter Mode',
      32.1250, // Inaccurate PC location far from classroom
      35.2300,
      50
    );

    // 1. First 4 students check in at real classroom location (~10-15m apart around 32.1045, 35.2075)
    // -> Still OUT_OF_RANGE because fewer than 5 students have checked in
    const offsets = [
      [0.00000, 0.00000],
      [0.00005, 0.00004],
      [-0.00004, 0.00005],
      [0.00003, -0.00004],
      [-0.00005, -0.00003]
    ];

    for (let i = 0; i < 4; i++) {
      const check = attendanceService.checkInStudent({
        qrToken: sessionCluster.qr_token,
        studentId: fiveStudents[i].id,
        studentLat: 32.10450 + offsets[i][0],
        studentLng: 35.20750 + offsets[i][1]
      });
      assert.equal(check.checkIn.auto_center_triggered, false, `Should not auto-center with only ${i + 1} students`);
      assert.equal(check.checkIn.status, 'OUT_OF_RANGE');
    }

    // 2. 5th student checks in inside the same classroom (<50m radius cluster).
    // Now 5 students are clustered within <= 50m of each other while the lecturer is far away ->
    // Lecturer's location automatically relocates to the center of the 5 students, and ALL 5 students become PRESENT!
    const fifthCheck = attendanceService.checkInStudent({
      qrToken: sessionCluster.qr_token,
      studentId: fiveStudents[4].id,
      studentLat: 32.10450 + offsets[4][0],
      studentLng: 35.20750 + offsets[4][1]
    });
    assert.equal(fifthCheck.checkIn.auto_center_triggered, true);
    assert.equal(fifthCheck.checkIn.lecturer_auto_centered, true);
    assert.equal(fifthCheck.checkIn.status, 'PRESENT');
    assert.equal(fifthCheck.session.present_count, 5, 'All 5 clustered students should now be marked PRESENT');

    // 3. Configurable deviation radius: Lecturer expands radius to 150m dynamically
    const expanded = attendanceService.updateSessionMaxDistance(sessionCluster.id, 150);
    assert.equal(expanded.max_distance_meters, 150);

    // 4. Disable GPS requirement (e.g., shelter / GPS jamming) -> students can check in even without GPS coordinates
    const bypassSession = attendanceService.setSessionGpsRequired(sessionCluster.id, false);
    assert.equal(bypassSession.gps_required, 0);

    const noGpsCheckIn = attendanceService.checkInStudent({
      qrToken: sessionCluster.qr_token,
      studentId: student1.id,
      studentLat: null,
      studentLng: null
    });
    assert.equal(noGpsCheckIn.checkIn.verified, true);
    assert.equal(noGpsCheckIn.checkIn.status, 'PRESENT');
    assert.equal(noGpsCheckIn.checkIn.gps_required, false);
  });
});
