class HomeworkService {
  constructor(dbManager, llmService) {
    this.db = dbManager.getDb();
    this.llmService = llmService;
  }

  /**
   * Lecturer opens an assignment with optional instruction/guideline file and/or link
   * that students can view/download, and defines the allowed submission format.
   * Backwards-compatible with positional arguments or an options object.
   */
  createAssignment(
    courseId,
    title,
    description = '',
    submissionType = 'BOTH',
    dueDate = null,
    referenceOptions = {}
  ) {
    // Allow calling createAssignment({ courseId, title, ... }) as an object too
    if (typeof courseId === 'object' && courseId !== null) {
      const opts = courseId;
      return this.createAssignment(
        opts.courseId,
        opts.title,
        opts.description,
        opts.submissionType || 'BOTH',
        opts.dueDate || null,
        opts
      );
    }

    if (!title || !String(title).trim()) {
      throw new Error('Assignment title is required.');
    }

    const normalizedType = this._normalizeSubmissionType(submissionType);
    const normalizedDueDate = dueDate && String(dueDate).trim() ? String(dueDate).trim() : null;
    const refUrl = (referenceOptions?.referenceUrl || '').trim() || null;
    const refFileName = (referenceOptions?.referenceFileName || '').trim() || null;
    const refFileContent = (referenceOptions?.referenceFileContent || '').trim() || null;
    const refFileDataUrl = (referenceOptions?.referenceFileDataUrl || '').trim() || null;
    const refFileMime = (referenceOptions?.referenceFileMime || '').trim() || null;

    const res = this.db
      .prepare(`
        INSERT INTO assignments (
          course_id,
          title,
          description,
          submission_type,
          due_date,
          reference_url,
          reference_file_name,
          reference_file_content,
          reference_file_data_url,
          reference_file_mime
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        Number(courseId),
        String(title).trim(),
        String(description || '').trim(),
        normalizedType,
        normalizedDueDate,
        refUrl,
        refFileName,
        refFileContent,
        refFileDataUrl,
        refFileMime
      );

    return this.getAssignmentById(Number(res.lastInsertRowid));
  }

  _normalizeSubmissionType(submissionType) {
    const type = String(submissionType || 'BOTH').trim().toUpperCase();
    // Map LINK_ONLY -> GITHUB_ONLY and FILE_OR_LINK -> BOTH if old DB CHECK constraint is present,
    // while keeping semantic validation flexible for any URL or file.
    if (type === 'LINK_ONLY') return 'GITHUB_ONLY';
    if (type === 'FILE_OR_LINK') return 'BOTH';
    if (!['GITHUB_ONLY', 'FILE_OR_TEXT', 'BOTH'].includes(type)) {
      throw new Error('Invalid submission_type. Must be GITHUB_ONLY (Link Only), FILE_OR_TEXT (File/Text Only), or BOTH.');
    }
    return type;
  }

  getAssignmentById(assignmentId) {
    return this.db.prepare('SELECT * FROM assignments WHERE id = ?').get(assignmentId);
  }

  getAssignmentsByCourse(courseId) {
    return this.db
      .prepare(`
        SELECT a.*,
          (SELECT COUNT(*) FROM submissions s WHERE s.assignment_id = a.id) AS submission_count
        FROM assignments a
        WHERE a.course_id = ?
        ORDER BY a.id DESC
      `)
      .all(courseId);
  }

  isAssignmentPastDue(assignment) {
    if (!assignment || !assignment.due_date || !String(assignment.due_date).trim()) {
      return false;
    }
    const raw = String(assignment.due_date).trim();
    // If only a date YYYY-MM-DD is given, allow until 23:59:59 of that day
    const normalizedIso = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? `${raw}T23:59:59` : raw;
    const dueTime = new Date(normalizedIso).getTime();
    if (Number.isNaN(dueTime)) return false;
    return Date.now() > dueTime;
  }

  /**
   * Student submits or updates their homework for an assignment.
   * Supports any link (Google Docs, Drive, GitHub, Canva, website, etc.), uploaded file (PDF, image, doc, code, text), or text answer.
   */
  submitHomework({
    assignmentId,
    studentId,
    repoUrl = '',
    linkUrl = '',
    content = '',
    fileName = '',
    fileDataUrl = '',
    fileMime = ''
  }) {
    const assignment = this.getAssignmentById(assignmentId);
    if (!assignment) {
      throw new Error('Assignment not found.');
    }

    if (this.isAssignmentPastDue(assignment)) {
      throw new Error(`Submission deadline has passed (Due date was: ${assignment.due_date.replace('T', ' ')}).`);
    }

    const cleanUrl = (linkUrl || repoUrl || '').trim();
    const cleanContent = (content || '').trim();
    const cleanFile = (fileName || '').trim();
    const cleanDataUrl = (fileDataUrl || '').trim();
    const cleanMime = (fileMime || '').trim();
    const hasFileOrText = Boolean(cleanContent || cleanFile || cleanDataUrl);

    if (assignment.submission_type === 'GITHUB_ONLY' && !cleanUrl) {
      throw new Error('This assignment requires a Link / URL (or GitHub Repository URL).');
    }
    if (assignment.submission_type === 'FILE_OR_TEXT' && !hasFileOrText) {
      throw new Error('This assignment requires an uploaded file or text answer.');
    }
    if (assignment.submission_type === 'BOTH' && !cleanUrl && !hasFileOrText) {
      throw new Error('Please provide a link/URL, upload a file, or write your answer.');
    }

    this.db
      .prepare(`
        INSERT INTO submissions (
          assignment_id,
          student_id,
          repo_url,
          file_name,
          content,
          file_data_url,
          file_mime,
          submitted_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))
        ON CONFLICT(assignment_id, student_id) DO UPDATE SET
          repo_url = excluded.repo_url,
          file_name = COALESCE(NULLIF(excluded.file_name, ''), submissions.file_name),
          content = excluded.content,
          file_data_url = COALESCE(NULLIF(excluded.file_data_url, ''), submissions.file_data_url),
          file_mime = COALESCE(NULLIF(excluded.file_mime, ''), submissions.file_mime),
          submitted_at = datetime('now')
      `)
      .run(
        assignmentId,
        studentId,
        cleanUrl || null,
        cleanFile || null,
        cleanContent || null,
        cleanDataUrl || null,
        cleanMime || null
      );

    return this.getStudentSubmission(assignmentId, studentId);
  }

  getStudentSubmission(assignmentId, studentId) {
    return this.db
      .prepare(`
        SELECT s.*, u.name AS student_name, u.email AS student_email
        FROM submissions s
        INNER JOIN users u ON u.id = s.student_id
        WHERE s.assignment_id = ? AND s.student_id = ?
      `)
      .get(assignmentId, studentId);
  }

  getSubmissionById(submissionId) {
    return this.db
      .prepare(`
        SELECT s.*, u.name AS student_name, u.email AS student_email
        FROM submissions s
        INNER JOIN users u ON u.id = s.student_id
        WHERE s.id = ?
      `)
      .get(submissionId);
  }

  /**
   * Best-effort fetch of text content from any public URL (e.g., GitHub repo, Google Docs public link, article, or web page)
   * Used both for the Lecturer's instruction link and the Student's submitted link!
   */
  async fetchUrlReferenceSummary(targetUrl) {
    if (!targetUrl || typeof targetUrl !== 'string') return '';
    const trimmed = targetUrl.trim();
    if (!/^https?:\/\//i.test(trimmed)) return '';

    // 1. Special handling if it happens to be a GitHub repository URL
    const ghMatch = trimmed.match(/github\.com\/([^/]+)\/([^/#?]+)/i);
    if (ghMatch && !trimmed.includes('/blob/') && !trimmed.includes('/raw/')) {
      const owner = ghMatch[1];
      const repo = ghMatch[2].replace(/\.git$/i, '');
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 3000);
        const resp = await fetch(`https://api.github.com/repos/${owner}/${repo}/readme`, {
          headers: { Accept: 'application/vnd.github.v3.raw', 'User-Agent': 'LiveClass-AI' },
          signal: controller.signal
        });
        clearTimeout(timer);
        if (resp.ok) {
          const text = await resp.text();
          return text.slice(0, 3500);
        }
      } catch {
        // Fall through to generic URL fetch
      }
    }

    // 2. General HTTP/HTTPS URL text extraction (HTML / Markdown / Plain text)
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3500);
      const resp = await fetch(trimmed, {
        headers: { 'User-Agent': 'LiveClass-AI/1.0' },
        signal: controller.signal
      });
      clearTimeout(timer);
      if (!resp.ok) return '';
      const contentType = (resp.headers.get('content-type') || '').toLowerCase();
      if (
        contentType.includes('text/') ||
        contentType.includes('application/json') ||
        contentType.includes('application/xml')
      ) {
        const raw = await resp.text();
        // Strip HTML tags if it's an HTML page
        const plain = raw
          .replace(/<script[\s\S]*?<\/script>/gi, ' ')
          .replace(/<style[\s\S]*?<\/style>/gi, ' ')
          .replace(/<[^>]+>/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();
        return plain.slice(0, 3500);
      }
    } catch {
      // Offline or unreachable URL; proceed gracefully
    }
    return '';
  }

  /**
   * Backwards-compatible alias
   */
  async fetchGitHubRepoSummary(repoUrl) {
    return this.fetchUrlReferenceSummary(repoUrl);
  }

  /**
   * Triggered on-demand when the student or lecturer clicks "Get LLM Review & Peer Comparison".
   * Evaluates the student's submission directly against the Lecturer's instruction file/link/questions,
   * and compares it anonymously against all other students who have submitted up to this moment.
   */
  async generateOnDemandReview(submissionId) {
    const target = this.getSubmissionById(submissionId);
    if (!target) {
      throw new Error('Submission not found.');
    }

    const assignment = this.getAssignmentById(target.assignment_id);
    const peerSubmissions = this.db
      .prepare('SELECT * FROM submissions WHERE assignment_id = ? AND student_id != ? ORDER BY id ASC')
      .all(target.assignment_id, target.student_id);

    // Enrich student submission content if they provided a link
    let enrichedStudentContent = target.content || '';
    if (target.repo_url) {
      const fetchedLinkText = await this.fetchUrlReferenceSummary(target.repo_url);
      if (fetchedLinkText) {
        enrichedStudentContent = `${enrichedStudentContent}\n\n[Extracted Content from Student Link (${target.repo_url})]:\n${fetchedLinkText}`.trim();
      }
    }

    // Enrich lecturer assignment instructions if the lecturer provided an instruction link
    let enrichedReferenceContent = assignment.reference_file_content || '';
    if (assignment.reference_url) {
      const fetchedRefLinkText = await this.fetchUrlReferenceSummary(assignment.reference_url);
      if (fetchedRefLinkText) {
        enrichedReferenceContent = `${enrichedReferenceContent}\n\n[Extracted Content from Lecturer Instruction Link (${assignment.reference_url})]:\n${fetchedRefLinkText}`.trim();
      }
    }

    const enrichedAssignment = {
      ...assignment,
      effective_reference_content: enrichedReferenceContent
    };

    const feedback = await this.llmService.reviewAndCompareHomework(
      { ...target, content: enrichedStudentContent },
      peerSubmissions,
      enrichedAssignment
    );

    this.db
      .prepare('UPDATE submissions SET llm_review = ?, llm_comparison = ?, score = ? WHERE id = ?')
      .run(feedback.llm_review, feedback.llm_comparison, feedback.score, submissionId);

    return this.getSubmissionById(submissionId);
  }

  /**
   * Returns all student submissions for an assignment so the Lecturer can inspect/download work and view LLM reviews
   */
  getAssignmentSubmissions(assignmentId) {
    return this.db
      .prepare(`
        SELECT s.*, u.name AS student_name, u.email AS student_email, u.picture AS student_picture
        FROM submissions s
        INNER JOIN users u ON u.id = s.student_id
        WHERE s.assignment_id = ?
        ORDER BY s.submitted_at DESC
      `)
      .all(assignmentId);
  }

  /**
   * Exports a CSV grades table for a specific assignment containing all students who submitted it.
   */
  exportAssignmentGradesCSV(assignmentId) {
    const assignment = this.getAssignmentById(Number(assignmentId));
    if (!assignment) {
      throw new Error('Assignment not found.');
    }

    const submissions = this.getAssignmentSubmissions(Number(assignmentId));
    const escapeCsv = (val) => `"${String(val ?? '').replace(/"/g, '""')}"`;

    const headers = [
      'Assignment Title',
      'Student Name',
      'Student Email',
      'Score',
      'Grading Status',
      'Submitted At',
      'Submitted Link',
      'Uploaded File',
      'AI Evaluation Summary'
    ];

    const rows = [headers.map(escapeCsv).join(',')];

    for (const s of submissions) {
      const hasScore = s.score !== null && s.score !== undefined && s.score !== '';
      const cleanReview = s.llm_review ? String(s.llm_review).replace(/\r?\n+/g, ' ').trim() : '';
      rows.push(
        [
          assignment.title,
          s.student_name || '',
          s.student_email || '',
          hasScore ? s.score : 'Not Graded',
          hasScore ? 'Graded' : 'Pending Evaluation',
          s.submitted_at || '',
          s.repo_url || '',
          s.file_name || '',
          cleanReview
        ]
          .map(escapeCsv)
          .join(',')
      );
    }

    return '\uFEFF' + rows.join('\r\n');
  }
}

module.exports = HomeworkService;
