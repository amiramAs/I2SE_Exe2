const crypto = require('node:crypto');

class AttendanceService {
  constructor(dbManager) {
    this.db = dbManager.getDb();
  }

  createCourse(lecturerId, code, name, description = '') {
    if (!code || !name) {
      throw new Error('Course code and name are required');
    }
    const res = this.db
      .prepare('INSERT INTO courses (code, name, description, lecturer_id) VALUES (?, ?, ?, ?)')
      .run(code.trim(), name.trim(), description.trim(), lecturerId);
    return this.getCourseById(Number(res.lastInsertRowid));
  }

  getCourseById(courseId) {
    return this.db.prepare('SELECT * FROM courses WHERE id = ?').get(courseId);
  }

  /**
   * Returns all courses for ADMIN (Lecturer), or enrolled courses for STUDENT
   */
  getCoursesForUser(userId, role) {
    if (role === 'ADMIN') {
      return this.db
        .prepare(`
          SELECT c.*,
            (SELECT COUNT(*) FROM enrollments e WHERE e.course_id = c.id) AS enrolled_count,
            (SELECT id FROM sessions s WHERE s.course_id = c.id AND s.is_active = 1 ORDER BY id DESC LIMIT 1) AS active_session_id
          FROM courses c
          ORDER BY c.id ASC
        `)
        .all();
    }
    return this.db
      .prepare(`
        SELECT c.*, e.enrolled_at,
          (SELECT id FROM sessions s WHERE s.course_id = c.id AND s.is_active = 1 ORDER BY id DESC LIMIT 1) AS active_session_id
        FROM courses c
        INNER JOIN enrollments e ON e.course_id = c.id
        WHERE e.student_id = ?
        ORDER BY c.id ASC
      `)
      .all(userId);
  }

  getAllCoursesWithActiveSession() {
    return this.db
      .prepare(`
        SELECT c.*,
          (SELECT COUNT(*) FROM enrollments e WHERE e.course_id = c.id) AS enrolled_count,
          (SELECT id FROM sessions s WHERE s.course_id = c.id AND s.is_active = 1 ORDER BY id DESC LIMIT 1) AS active_session_id,
          (SELECT qr_token FROM sessions s WHERE s.course_id = c.id AND s.is_active = 1 ORDER BY id DESC LIMIT 1) AS active_qr_token
        FROM courses c
        ORDER BY c.id ASC
      `)
      .all();
  }

  /**
   * Normalizes a scanned QR input (supports raw token "SES-1-XXXX", "Token: SES-1-XXXX", or full URL "http://.../?qr=SES-1-XXXX&courseId=1")
   */
  extractQrToken(rawInput) {
    if (!rawInput) return '';
    let str = String(rawInput).trim();
    if (/^token:\s*/i.test(str)) {
      str = str.replace(/^token:\s*/i, '').trim();
    }
    if (str.includes('qr=')) {
      try {
        const qIndex = str.indexOf('?');
        const queryStr = qIndex >= 0 ? str.slice(qIndex) : str;
        const params = new URLSearchParams(queryStr);
        const extracted = params.get('qr');
        if (extracted) return extracted.trim();
      } catch {
        /* fall through */
      }
      const match = str.match(/[?&]qr=([^&#\s]+)/i);
      if (match && match[1]) {
        return decodeURIComponent(match[1]).trim();
      }
    }
    return str;
  }

  /**
   * Auto-enrolls a student in the course (triggered on first-lecture QR scan)
   */
  enrollStudent(courseId, studentId) {
    const insertRes = this.db
      .prepare('INSERT OR IGNORE INTO enrollments (course_id, student_id) VALUES (?, ?)')
      .run(courseId, studentId);
    const enrollment = this.db
      .prepare('SELECT * FROM enrollments WHERE course_id = ? AND student_id = ?')
      .get(courseId, studentId);
    if (enrollment) {
      Object.defineProperty(enrollment, 'newlyEnrolled', {
        value: insertRes.changes > 0,
        enumerable: false
      });
    }
    return enrollment;
  }

  /**
   * Immediately enrolls a student in the course associated with a scanned session QR token
   * (even before or independent of GPS proximity check-in).
   */
  enrollStudentByQrToken(qrToken, studentId) {
    if (!studentId) {
      throw new Error('Valid studentId is required to enroll via QR code.');
    }
    const session = this.getSessionByToken(qrToken);
    if (!session) {
      throw new Error('No matching lecture session found for this QR code.');
    }
    const enrollment = this.enrollStudent(session.course_id, studentId);
    const newlyEnrolled = Boolean(enrollment && enrollment.newlyEnrolled);
    const course = this.getCourseById(session.course_id);
    const updatedSession = this.getSessionWithStats(session.id);
    return {
      enrolled: true,
      newlyEnrolled,
      alreadyEnrolled: !newlyEnrolled,
      enrollment,
      course,
      session: updatedSession
    };
  }

  startSession(courseId, title, lecturerLat = 32.1045, lecturerLng = 35.2075, maxDistanceMeters = 50, gpsRequired = true) {
    // Deactivate prior active sessions for this course
    this.db.prepare('UPDATE sessions SET is_active = 0 WHERE course_id = ?').run(courseId);

    const qrToken = `SES-${courseId}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    const safeLat = Number.isFinite(Number(lecturerLat)) ? Number(lecturerLat) : 32.1045;
    const safeLng = Number.isFinite(Number(lecturerLng)) ? Number(lecturerLng) : 35.2075;
    const safeRadius = Math.max(10, Math.min(5000, Number(maxDistanceMeters) || 50));
    const gpsReqFlag = gpsRequired === false || gpsRequired === 0 ? 0 : 1;

    const res = this.db
      .prepare(`
        INSERT INTO sessions (course_id, title, qr_token, lecturer_lat, lecturer_lng, max_distance_meters, gps_required, lecturer_auto_centered, is_active)
        VALUES (?, ?, ?, ?, ?, ?, ?, 0, 1)
      `)
      .run(courseId, title || `Live Lecture (${new Date().toLocaleDateString()})`, qrToken, safeLat, safeLng, safeRadius, gpsReqFlag);

    return this.getSessionWithStats(Number(res.lastInsertRowid));
  }

  /**
   * Re-evaluates all non-manually-overridden attendance records for a session
   * whenever lecturer GPS coordinates, max_distance_meters, or gps_required changes.
   */
  recalculateSessionAttendance(sessionId) {
    const session = this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(sessionId);
    if (!session) return null;

    const gpsRequired = session.gps_required !== 0;
    const records = this.db.prepare('SELECT * FROM attendance WHERE session_id = ?').all(sessionId);

    const updateStmt = this.db.prepare(`
      UPDATE attendance
      SET distance_meters = ?, status = ?
      WHERE id = ?
    `);

    for (const rec of records) {
      if (rec.manual_override) continue;

      const hasCoords =
        rec.student_lat !== null &&
        rec.student_lat !== undefined &&
        rec.student_lng !== null &&
        rec.student_lng !== undefined &&
        Number.isFinite(Number(rec.student_lat)) &&
        Number.isFinite(Number(rec.student_lng));

      const dist = hasCoords
        ? this.calculateHaversineDistance(
            session.lecturer_lat,
            session.lecturer_lng,
            Number(rec.student_lat),
            Number(rec.student_lng)
          )
        : 0;

      if (!gpsRequired) {
        updateStmt.run(dist, 'PRESENT', rec.id);
      } else if (hasCoords) {
        const status = dist <= session.max_distance_meters ? 'PRESENT' : 'OUT_OF_RANGE';
        updateStmt.run(dist, status, rec.id);
      }
    }

    return this.getSessionWithStats(sessionId);
  }

  /**
   * Allows changing the allowed GPS deviation radius (max_distance_meters) on an active session
   */
  updateSessionMaxDistance(sessionId, maxDistanceMeters) {
    const radius = Math.max(10, Math.min(5000, Number(maxDistanceMeters) || 50));
    this.db.prepare('UPDATE sessions SET max_distance_meters = ? WHERE id = ?').run(radius, sessionId);
    return this.recalculateSessionAttendance(sessionId);
  }

  /**
   * Allows the lecturer to toggle GPS location verification ON or OFF (e.g. during GPS jamming or in a shelter),
   * falling back to QR + Classroom Photo Audit only.
   */
  setSessionGpsRequired(sessionId, gpsRequired) {
    const flag = gpsRequired ? 1 : 0;
    this.db.prepare('UPDATE sessions SET gps_required = ? WHERE id = ?').run(flag, sessionId);
    return this.recalculateSessionAttendance(sessionId);
  }

  /**
   * Automatic Lecturer PC GPS Calibration from Student Phone Cluster:
   * Desktop/laptop browsers often resolve coarse Wi-Fi/ISP geolocation far from the actual classroom,
   * whereas students' smartphones have accurate GPS.
   * If at least 5 students have checked in with valid GPS coordinates, ALL checked-in students are clustered
   * together within a tight area (<= 50m radius from their centroid), and the lecturer's recorded location is
   * far from that cluster (> 50m), automatically snap the lecturer's location to the center of the students' cluster
   * and re-verify all students in that cluster!
   */
  tryAutoCenterLecturerOnStudentCluster(sessionId, clusterRadiusMeters = 50, minStudentsForCluster = 5) {
    const session = this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(sessionId);
    if (!session) return { centered: false };

    const records = this.db
      .prepare(`
        SELECT * FROM attendance
        WHERE session_id = ?
          AND student_lat IS NOT NULL
          AND student_lng IS NOT NULL
      `)
      .all(sessionId)
      .filter((r) => Number.isFinite(Number(r.student_lat)) && Number.isFinite(Number(r.student_lng)));

    if (records.length < minStudentsForCluster) {
      return { centered: false, reason: `Need at least ${minStudentsForCluster} student GPS check-ins to form a cluster.` };
    }

    const centroidLat =
      records.reduce((sum, r) => sum + Number(r.student_lat), 0) / records.length;
    const centroidLng =
      records.reduce((sum, r) => sum + Number(r.student_lng), 0) / records.length;

    let maxStudentDistFromCentroid = 0;
    for (const r of records) {
      const d = this.calculateHaversineDistance(
        centroidLat,
        centroidLng,
        Number(r.student_lat),
        Number(r.student_lng)
      );
      if (d > maxStudentDistFromCentroid) maxStudentDistFromCentroid = d;
    }

    // All students must be within clusterRadiusMeters (50m) of the cluster center
    if (maxStudentDistFromCentroid > clusterRadiusMeters) {
      return {
        centered: false,
        reason: `Students are spread across ${maxStudentDistFromCentroid}m (exceeds ${clusterRadiusMeters}m cluster threshold).`
      };
    }

    const lecturerDistFromCentroid = this.calculateHaversineDistance(
      session.lecturer_lat,
      session.lecturer_lng,
      centroidLat,
      centroidLng
    );

    // Only relocate if the lecturer's PC location is far from the students (> clusterRadiusMeters, or > max_distance_meters)
    const farThreshold = Math.min(clusterRadiusMeters, session.max_distance_meters || clusterRadiusMeters);
    if (lecturerDistFromCentroid <= farThreshold) {
      return {
        centered: false,
        reason: 'Lecturer location is already close to the student cluster.'
      };
    }

    this.db
      .prepare('UPDATE sessions SET lecturer_lat = ?, lecturer_lng = ?, lecturer_auto_centered = 1 WHERE id = ?')
      .run(centroidLat, centroidLng, sessionId);

    this.recalculateSessionAttendance(sessionId);

    return {
      centered: true,
      centroidLat,
      centroidLng,
      previousLecturerDistanceMeters: lecturerDistFromCentroid,
      maxStudentClusterRadiusMeters: maxStudentDistFromCentroid,
      studentCount: records.length
    };
  }

  /**
   * Manual / On-demand trigger for centering lecturer location on the students' GPS centroid
   */
  centerLecturerOnStudents(sessionId) {
    const session = this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(sessionId);
    if (!session) throw new Error('Session not found');

    const records = this.db
      .prepare(`
        SELECT * FROM attendance
        WHERE session_id = ?
          AND student_lat IS NOT NULL
          AND student_lng IS NOT NULL
      `)
      .all(sessionId)
      .filter((r) => Number.isFinite(Number(r.student_lat)) && Number.isFinite(Number(r.student_lng)));

    if (records.length === 0) {
      throw new Error('No student GPS coordinates available yet to compute a center point.');
    }

    const centroidLat =
      records.reduce((sum, r) => sum + Number(r.student_lat), 0) / records.length;
    const centroidLng =
      records.reduce((sum, r) => sum + Number(r.student_lng), 0) / records.length;

    this.db
      .prepare('UPDATE sessions SET lecturer_lat = ?, lecturer_lng = ?, lecturer_auto_centered = 1 WHERE id = ?')
      .run(centroidLat, centroidLng, sessionId);

    return this.recalculateSessionAttendance(sessionId);
  }

  endSession(sessionId) {
    this.db.prepare('UPDATE sessions SET is_active = 0 WHERE id = ?').run(sessionId);
    return this.getSessionWithStats(sessionId);
  }

  getSessionByToken(qrToken) {
    const cleanToken = this.extractQrToken(qrToken);
    if (!cleanToken) return null;
    return this.db.prepare('SELECT * FROM sessions WHERE qr_token = ?').get(cleanToken);
  }

  getSessionWithStats(sessionId) {
    const session = this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(sessionId);
    if (!session) return null;

    const records = this.db
      .prepare(`
        SELECT a.*, u.name AS student_name, u.email AS student_email, u.picture AS student_picture
        FROM attendance a
        INNER JOIN users u ON u.id = a.student_id
        WHERE a.session_id = ?
        ORDER BY a.checked_in_at DESC
      `)
      .all(sessionId);

    const enrolledStudents = this.db
      .prepare(`
        SELECT u.id, u.name, u.email, u.picture
        FROM users u
        INNER JOIN enrollments e ON e.student_id = u.id
        WHERE e.course_id = ? AND u.role = 'STUDENT'
        ORDER BY u.name ASC
      `)
      .all(session.course_id);

    const presentCount = records.filter((r) => r.status === 'PRESENT').length;
    const fraudAlert =
      session.photo_headcount !== null &&
      session.photo_headcount !== undefined &&
      presentCount > session.photo_headcount;

    return {
      ...session,
      present_count: presentCount,
      total_enrolled: enrolledStudents.length,
      fraud_alert: fraudAlert,
      discrepancy_count: fraudAlert ? presentCount - session.photo_headcount : 0,
      attendance_records: records,
      enrolled_students: enrolledStudents
    };
  }

  /**
   * Computes great-circle distance in meters between two GPS coordinates using the Haversine formula
   */
  calculateHaversineDistance(lat1, lon1, lat2, lon2) {
    const toRad = (deg) => (deg * Math.PI) / 180;
    const R = 6371000; // Earth radius in meters
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return Math.round(R * c * 10) / 10;
  }

  /**
   * Checks in a student either via First-Lecture QR Scan (which auto-enrolls them)
   * or from the Course Page in Lecture 2+ while a session is active.
   */
  checkInStudent({ sessionId, qrToken, courseId, studentId, studentLat, studentLng }) {
    let session = null;
    if (qrToken) {
      session = this.getSessionByToken(qrToken);
    } else if (sessionId) {
      session = this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(sessionId);
    } else if (courseId) {
      session = this.db
        .prepare('SELECT * FROM sessions WHERE course_id = ? AND is_active = 1 ORDER BY id DESC LIMIT 1')
        .get(courseId);
    }

    if (!session) {
      throw new Error('No matching lecture session found.');
    }

    // Auto-enroll the student in the course immediately upon scanning a valid session QR code
    const enrollment = this.enrollStudent(session.course_id, studentId);
    const newlyEnrolled = Boolean(enrollment && enrollment.newlyEnrolled);

    if (!session.is_active) {
      throw new Error('This lecture session is closed and no longer accepting live check-ins.');
    }

    const gpsRequired = session.gps_required !== 0;
    const rawLat = studentLat !== undefined && studentLat !== null && studentLat !== '' ? Number(studentLat) : null;
    const rawLng = studentLng !== undefined && studentLng !== null && studentLng !== '' ? Number(studentLng) : null;
    const hasValidGps = rawLat !== null && rawLng !== null && Number.isFinite(rawLat) && Number.isFinite(rawLng);

    if (gpsRequired && !hasValidGps) {
      throw new Error('Valid device GPS coordinates are required to verify attendance.');
    }

    const lat = hasValidGps ? rawLat : null;
    const lng = hasValidGps ? rawLng : null;

    let distanceMeters = hasValidGps
      ? this.calculateHaversineDistance(
          session.lecturer_lat,
          session.lecturer_lng,
          lat,
          lng
        )
      : 0;

    let isWithinRange = !gpsRequired || distanceMeters <= session.max_distance_meters;
    let status = isWithinRange ? 'PRESENT' : 'OUT_OF_RANGE';

    this.db
      .prepare(`
        INSERT INTO attendance (session_id, student_id, student_lat, student_lng, distance_meters, status, manual_override, checked_in_at)
        VALUES (?, ?, ?, ?, ?, ?, 0, datetime('now'))
        ON CONFLICT(session_id, student_id) DO UPDATE SET
          student_lat = COALESCE(excluded.student_lat, attendance.student_lat),
          student_lng = COALESCE(excluded.student_lng, attendance.student_lng),
          distance_meters = excluded.distance_meters,
          status = excluded.status,
          checked_in_at = datetime('now')
      `)
      .run(session.id, studentId, lat, lng, distanceMeters, status);

    // Requirement C: If all checked-in students are clustered within a 50m radius and the lecturer's PC GPS is far away,
    // automatically relocate the lecturer's coordinates to the center of the students' cluster and re-verify!
    let autoCenterInfo = { centered: false };
    if (hasValidGps) {
      autoCenterInfo = this.tryAutoCenterLecturerOnStudentCluster(session.id, 50);
    }

    const updatedSession = this.getSessionWithStats(session.id);
    const updatedRecord = (updatedSession.attendance_records || []).find((r) => r.student_id === Number(studentId));
    if (updatedRecord) {
      distanceMeters = updatedRecord.distance_meters;
      status = updatedRecord.status;
      isWithinRange = status === 'PRESENT';
    }

    return {
      session: updatedSession,
      checkIn: {
        session_id: session.id,
        course_id: session.course_id,
        student_id: studentId,
        newly_enrolled: newlyEnrolled,
        distance_meters: distanceMeters,
        max_distance_meters: updatedSession.max_distance_meters,
        gps_required: Boolean(updatedSession.gps_required !== 0),
        lecturer_auto_centered: Boolean(updatedSession.lecturer_auto_centered),
        auto_center_triggered: Boolean(autoCenterInfo.centered),
        status,
        verified: isWithinRange
      }
    };
  }

  /**
   * Updates the AI classroom photo headcount (sent from Lecturer's Mobile Admin Camera or PC)
   * and evaluates whether Registered Students > Photo Headcount.
   */
  updatePhotoHeadcount(sessionId, count, photoDataUrl = null) {
    this.db
      .prepare('UPDATE sessions SET photo_headcount = ?, photo_data_url = COALESCE(?, photo_data_url) WHERE id = ?')
      .run(Number(count), photoDataUrl, sessionId);
    return this.getSessionWithStats(sessionId);
  }

  /**
   * Allows the lecturer to manually mark/unmark any student as PRESENT or ABSENT
   */
  toggleManualAttendance(sessionId, studentId, status) {
    if (!['PRESENT', 'ABSENT', 'OUT_OF_RANGE'].includes(status)) {
      throw new Error('Invalid attendance status');
    }
    const session = this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(sessionId);
    if (!session) throw new Error('Session not found');

    this.enrollStudent(session.course_id, studentId);

    this.db
      .prepare(`
        INSERT INTO attendance (session_id, student_id, student_lat, student_lng, distance_meters, status, manual_override, checked_in_at)
        VALUES (?, ?, ?, ?, 0, ?, 1, datetime('now'))
        ON CONFLICT(session_id, student_id) DO UPDATE SET
          status = excluded.status,
          manual_override = 1
      `)
      .run(sessionId, studentId, session.lecturer_lat, session.lecturer_lng, status);

    return this.getSessionWithStats(sessionId);
  }

  /**
   * Returns complete attendance history for a course, with optional filtering by a specific student across all lectures!
   */
  getCourseAttendanceHistory(courseId, filterStudentId = null) {
    const sessions = this.db
      .prepare('SELECT * FROM sessions WHERE course_id = ? ORDER BY created_at ASC, id ASC')
      .all(courseId);

    let studentsQuery = `
      SELECT u.id, u.name, u.email, u.picture
      FROM users u
      INNER JOIN enrollments e ON e.student_id = u.id
      WHERE e.course_id = ? AND u.role = 'STUDENT'
    `;
    const params = [courseId];
    if (filterStudentId) {
      studentsQuery += ' AND u.id = ?';
      params.push(Number(filterStudentId));
    }
    studentsQuery += ' ORDER BY u.name ASC';
    const students = this.db.prepare(studentsQuery).all(...params);

    const allAttendance = this.db
      .prepare(`
        SELECT a.*
        FROM attendance a
        INNER JOIN sessions s ON s.id = a.session_id
        WHERE s.course_id = ?
      `)
      .all(courseId);

    const attMap = new Map();
    for (const rec of allAttendance) {
      attMap.set(`${rec.session_id}_${rec.student_id}`, rec);
    }

    const studentRows = students.map((stu) => {
      let presentSessions = 0;
      const sessionStatuses = sessions.map((ses) => {
        const rec = attMap.get(`${ses.id}_${stu.id}`);
        const status = rec ? rec.status : 'ABSENT';
        if (status === 'PRESENT') presentSessions++;
        return {
          session_id: ses.id,
          session_title: ses.title,
          session_date: ses.created_at,
          status,
          distance_meters: rec ? rec.distance_meters : null,
          manual_override: rec ? Boolean(rec.manual_override) : false,
          checked_in_at: rec ? rec.checked_in_at : null
        };
      });

      const attendanceRate =
        sessions.length > 0 ? Math.round((presentSessions / sessions.length) * 100) : 0;

      return {
        student: stu,
        present_sessions: presentSessions,
        total_sessions: sessions.length,
        attendance_rate: attendanceRate,
        sessions: sessionStatuses
      };
    });

    return {
      course_id: Number(courseId),
      filter_student_id: filterStudentId ? Number(filterStudentId) : null,
      sessions,
      students: studentRows
    };
  }

  /**
   * Generates an Excel-compatible UTF-8 BOM CSV spreadsheet of course/session attendance (without Student ID numbers per Q&A #6)
   */
  exportAttendanceCSV(courseId, filterStudentId = null) {
    const history = this.getCourseAttendanceHistory(courseId, filterStudentId);
    const sessionHeaders = history.sessions.map((s) => `"${s.title.replace(/"/g, '""')}"`);
    const headerRow = [
      '"Student Name"',
      '"Email"',
      '"Attended Lectures"',
      '"Total Lectures"',
      '"Attendance Rate (%)"',
      ...sessionHeaders
    ].join(',');

    const rows = [headerRow];
    for (const row of history.students) {
      const cols = [
        `"${row.student.name.replace(/"/g, '""')}"`,
        `"${row.student.email}"`,
        row.present_sessions,
        row.total_sessions,
        `${row.attendance_rate}%`,
        ...row.sessions.map((s) => {
          if (s.status === 'PRESENT') {
            return `"PRESENT (${s.distance_meters ?? 0}m${s.manual_override ? ' Manual' : ''})"`;
          }
          return `"${s.status}"`;
        })
      ];
      rows.push(cols.join(','));
    }

    return '\uFEFF' + rows.join('\r\n');
  }
}

module.exports = AttendanceService;
