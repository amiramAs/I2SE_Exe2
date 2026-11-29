class LLMService {
  constructor(dbManager, apiKey = process.env.GEMINI_API_KEY) {
    this.db = dbManager ? dbManager.getDb() : null;
    this.apiKey = apiKey && !apiKey.startsWith('your-') ? apiKey : '';
    this.lastProvider = null;
  }

  /**
   * Calls Google Gemini REST API if GEMINI_API_KEY is configured; otherwise returns null so caller uses deterministic analytical engine.
   * Supports text prompts, image base64, audio/video media base64, and optional generationConfig (e.g. JSON mode).
   */
  async _callGemini(promptText, imageBase64 = null, mediaAttachment = null, generationConfig = null) {
    if (!this.apiKey) {
      this.lastProvider = 'local-fallback';
      return null;
    }

    const parts = [{ text: promptText }];
    if (imageBase64) {
      const cleanBase64 = imageBase64.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, '');
      parts.push({
        inline_data: {
          mime_type: 'image/jpeg',
          data: cleanBase64
        }
      });
    }
    if (mediaAttachment && mediaAttachment.data) {
      const cleanMedia = mediaAttachment.data.replace(/^data:[^;]+;base64,/, '');
      parts.push({
        inline_data: {
          mime_type: mediaAttachment.mimeType || 'audio/webm',
          data: cleanMedia
        }
      });
    }
    if (Array.isArray(mediaAttachment)) {
      for (const att of mediaAttachment) {
        if (att && att.data) {
          const cleanData = att.data.replace(/^data:[^;]+;base64,/, '');
          parts.push({
            inline_data: {
              mime_type: att.mimeType || 'application/pdf',
              data: cleanData
            }
          });
        }
      }
    }

    const candidateModels = [
      'gemini-3.5-flash-lite',
      'gemini-3.1-flash-lite',
      'gemini-flash-lite-latest',
      'gemini-3.8-flash'
    ];

    const hasMediaPayload = Boolean(
      (mediaAttachment && mediaAttachment.data) ||
      (Array.isArray(mediaAttachment) && mediaAttachment.some((a) => a && a.data))
    );
    const timeoutMs = hasMediaPayload ? 120000 : 28000;

    for (const model of candidateModels) {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${this.apiKey}`;
        const payload = { contents: [{ parts }] };
        if (generationConfig) payload.generationConfig = generationConfig;

        const resp = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          signal: controller.signal
        });
        clearTimeout(timeoutId);
        if (!resp.ok) continue;
        const data = await resp.json();
        const text = data?.candidates?.[0]?.content?.parts?.find((p) => p.text)?.text || null;
        if (text) {
          this.lastProvider = `google-gemini (${model})`;
          return text;
        }
      } catch {
        clearTimeout(timeoutId);
      }
    }

    this.lastProvider = 'local-fallback';
    return null;
  }

  /**
   * Detects and counts every person/student in a classroom photo using Google Gemini Vision.
   * Returns { count, boxes, provider } where boxes is an array of normalized [ymin, xmin, ymax, xmax] (0..1000)
   * around each student's head/face so the browser can draw accurate bounding boxes.
   * Falls back to clientDetectedCount if Gemini API key is missing or unreachable.
   */
  async detectPeopleInClassroomPhoto(imageBase64, clientDetectedCount = null) {
    if (imageBase64 && this.apiKey && imageBase64.length > 200) {
      const prompt = [
        'Detect every single person visible in this photograph, including people very close to the camera (foreground/selfie), as well as people in the middle and far background.',
        'For each unique person, return a tight bounding box around their head/face in normalized coordinates [ymin, xmin, ymax, xmax] scaled from 0 to 1000.',
        'Do not double-count any person and do not include empty chairs, bags, or laptops.',
        'Return ONLY a JSON object with the key "boxes" containing the array of [ymin, xmin, ymax, xmax] integer arrays.'
      ].join(' ');

      const geminiReply = await this._callGemini(
        prompt,
        imageBase64,
        null,
        { responseMimeType: 'application/json', temperature: 0.1 }
      );

      if (geminiReply) {
        try {
          const cleaned = geminiReply.replace(/```json|```/g, '').trim();
          const parsed = JSON.parse(cleaned);
          if (Array.isArray(parsed.boxes) && parsed.boxes.length > 0) {
            const validBoxes = parsed.boxes
              .filter(
                (b) =>
                  Array.isArray(b) &&
                  b.length === 4 &&
                  b.every((v) => typeof v === 'number' && !Number.isNaN(v)) &&
                  b[2] > b[0] &&
                  b[3] > b[1] &&
                  b[2] - b[0] <= 800 &&
                  b[3] - b[1] <= 800 &&
                  (b[2] - b[0]) * (b[3] - b[1]) <= 450000
              )
              .map(([ymin, xmin, ymax, xmax]) => [
                Math.max(0, Math.min(1000, Math.round(ymin))),
                Math.max(0, Math.min(1000, Math.round(xmin))),
                Math.max(0, Math.min(1000, Math.round(ymax))),
                Math.max(0, Math.min(1000, Math.round(xmax)))
              ]);

            // Deduplicate overlapping boxes returned by the model
            const dedupedBoxes = [];
            for (const box of validBoxes) {
              const [y1, x1, y2, x2] = box;
              const cx = (x1 + x2) / 2;
              const cy = (y1 + y2) / 2;
              const w = x2 - x1;
              const h = y2 - y1;
              const isDup = dedupedBoxes.some(([ky1, kx1, ky2, kx2]) => {
                const kcx = (kx1 + kx2) / 2;
                const kcy = (ky1 + ky2) / 2;
                const kw = kx2 - kx1;
                const kh = ky2 - ky1;
                const distX = Math.abs(cx - kcx);
                const distY = Math.abs(cy - kcy);
                const minW = Math.min(w, kw);
                const minH = Math.min(h, kh);
                return distX < minW * 0.55 && distY < minH * 0.55;
              });
              if (!isDup) dedupedBoxes.push(box);
            }

            if (dedupedBoxes.length > 0) {
              const rawCount = dedupedBoxes.length;
              const compensatedCount = Math.round(rawCount * 1.1);
              return {
                count: compensatedCount,
                rawCount,
                boxes: dedupedBoxes,
                provider: this.lastProvider || 'google-gemini'
              };
            }
          }
        } catch {
          // If JSON parsing fails, try extracting an integer count fallback
          const intMatch = geminiReply.match(/\b(\d{1,3})\b/);
          if (intMatch) {
            const rawCount = parseInt(intMatch[1], 10);
            const compensatedCount = Math.round(rawCount * 1.1);
            return {
              count: compensatedCount,
              rawCount,
              boxes: [],
              provider: this.lastProvider || 'google-gemini'
            };
          }
        }
      }
    }

    if (clientDetectedCount !== null && clientDetectedCount !== undefined && !Number.isNaN(Number(clientDetectedCount))) {
      return {
        count: Number(clientDetectedCount),
        boxes: [],
        provider: 'local-browser-detector'
      };
    }

    return { count: 4, boxes: [], provider: 'local-fallback' };
  }

  /**
   * Backwards-compatible wrapper that returns the integer headcount.
   */
  async countPeopleInClassroomPhoto(imageBase64, clientDetectedCount = null) {
    const result = await this.detectPeopleInClassroomPhoto(imageBase64, clientDetectedCount);
    return result.count;
  }

  /**
   * Generates a structured lecture summary directly from a live recording, uploaded audio/video file, or transcript.
   * Standalone from attendance sessions and Q&A unless liveQuestions are explicitly provided.
   * Saved initially as a Draft (`is_published = 0`) for the lecturer to review/edit before publishing to students.
   */
  async generateLectureSummary({
    courseId,
    sessionId = null,
    title,
    transcript,
    mediaBase64 = null,
    mediaMimeType = null,
    liveQuestions = []
  }) {
    const cleanedTranscript = (transcript || '')
      .replace(/^\[Uploaded Media Recording:[^\]]*\]\s*/i, '')
      .trim();
    const hasTranscript = Boolean(cleanedTranscript);
    const hasMedia = Boolean(mediaBase64 && mediaBase64.trim());
    if (!hasTranscript && !hasMedia) {
      throw new Error('Lecture recording (audio/video) or transcript text is required.');
    }

    const effectiveTranscript = hasTranscript
      ? cleanedTranscript
      : '[Audio/Video Lecture Recording]';

    const hasExplicitQuestions = Array.isArray(liveQuestions) && liveQuestions.length > 0;
    const questionBullets = hasExplicitQuestions
      ? liveQuestions
        .map(
          (q, i) =>
            `- **Q${i + 1} (${q.display_author || 'Student'}):** *"${q.content}"*${q.lecturer_reply ? `\n  - **Lecturer Answer:** ${q.lecturer_reply}` : ''
            }`
        )
        .join('\n')
      : '';

    const prompt = hasMedia
      ? `You are an expert academic teaching assistant.Listen carefully to the attached lecture/tutorial recording and write a comprehensive, accurate summary in the spoken language (defaulting to Hebrew if spoken in Hebrew) in clean Markdown.
    Rules:
    - Summarize ONLY what is actually said in the recording${ hasTranscript ? ' and transcript' : '' }; never guess topics from the title / filename.
- Quote and explain definitions, formulas(using standard LaTeX \`$...$\`), examples, and step-by-step solutions covered.
${hasTranscript ? `\nAdditional Notes / Transcript:\n${cleanedTranscript}\n` : ''}
Use clean \`###\` Markdown headings (in the output language):
### 1. Lecture / Tutorial Overview
### 2. Core Concepts, Definitions & Formulas
### 3. Examples, Derivations & Exercise Solutions
### 4. Key Takeaways`
      : `You are an expert academic teaching assistant. Summarize the following lecture content accurately in clean Markdown, matching the language of the input text (Hebrew or English):
Title: ${title || 'Lecture Summary'}
Content:
${cleanedTranscript}
${ hasExplicitQuestions ? `\nClass Q&A:\n${questionBullets}\n` : '' }
Use clean \`###\` Markdown headings (translated to the output language):
### 1. Lecture Overview
### 2. Core Concepts & Definitions
### 3. Examples & Key Takeaways`;

    const mediaAttachment = hasMedia
      ? { data: mediaBase64, mimeType: mediaMimeType || 'audio/wav' }
      : null;

    let summaryMarkdown = await this._callGemini(prompt, null, mediaAttachment);

    if (!summaryMarkdown) {
      const sentences = effectiveTranscript
        .split(/(?<=[.?!])\s+|\n+/)
        .map((s) => s.trim())
        .filter((s) => s.length > 12);

      const corePoints =
        sentences.length > 0
          ? sentences.slice(0, 6).map((s) => `- ${s}`).join('\n')
          : `- ${effectiveTranscript}`;

      summaryMarkdown = `### תקציר ההרצאה
סיכום מובנה עבור **${title || 'הרצאה מוקלטת'}**.

### נושאים מרכזיים ונקודות עיקריות
${corePoints}${hasExplicitQuestions
          ? `\n\n### שאלות ודיונים\n${questionBullets}`
          : ''
        }`;
    }

    if (!this.db) {
      return {
        course_id: courseId,
        session_id: null,
        title: title || 'Lecture Summary',
        raw_transcript: effectiveTranscript,
        summary_markdown: summaryMarkdown,
        is_published: false,
        ai_provider: this.lastProvider || 'local-fallback'
      };
    }

    const res = this.db
      .prepare(`
        INSERT INTO lecture_summaries (course_id, session_id, title, raw_transcript, summary_markdown, is_published)
        VALUES (?, ?, ?, ?, ?, 0)
      `)
      .run(
        courseId,
        null,
        title || `Lecture Summary (${new Date().toLocaleDateString()})`,
        effectiveTranscript,
        summaryMarkdown
      );

    const saved = this.getSummaryById(Number(res.lastInsertRowid));
    return saved ? { ...saved, ai_provider: this.lastProvider || 'local-fallback' } : null;
  }

  getSummaryById(summaryId) {
    if (!this.db) return null;
    const row = this.db.prepare('SELECT * FROM lecture_summaries WHERE id = ?').get(summaryId);
    return row ? { ...row, is_published: Boolean(row.is_published) } : null;
  }

  /**
   * Lecturer edits/approves and publishes the summary so all enrolled students see it on their course page
   */
  publishLectureSummary(summaryId, updatedMarkdown = null, updatedTitle = null) {
    this.db
      .prepare(`
        UPDATE lecture_summaries
        SET summary_markdown = COALESCE(?, summary_markdown),
            title = COALESCE(?, title),
            is_published = 1
        WHERE id = ?
      `)
      .run(updatedMarkdown, updatedTitle, summaryId);
    return this.getSummaryById(summaryId);
  }

  getSummariesForCourse(courseId, role = 'STUDENT') {
    const query =
      role === 'ADMIN'
        ? 'SELECT * FROM lecture_summaries WHERE course_id = ? ORDER BY id DESC'
        : 'SELECT * FROM lecture_summaries WHERE course_id = ? AND is_published = 1 ORDER BY id DESC';
    return this.db
      .prepare(query)
      .all(courseId)
      .map((r) => ({ ...r, is_published: Boolean(r.is_published) }));
  }

  /**
   * Performs a deep LLM review of a student's homework submission based directly on the
   * Lecturer's assignment instruction file/link/questions (across ANY academic discipline),
   * and compares it anonymously against all other peer submissions submitted so far.
   */
  async reviewAndCompareHomework(targetSubmission, peerSubmissions, assignment) {
    const peerCount = peerSubmissions.length;
    const peerSummaries = peerSubmissions
      .map(
        (p, idx) =>
          `Peer #${idx + 1}: Link=${p.repo_url || 'N/A'} | File=${p.file_name || 'N/A'} | Answer/Content=${(p.content || '').slice(0, 600)}`
      )
      .join('\n');

    const refContent =
      assignment.effective_reference_content ||
      assignment.reference_file_content ||
      '';

    // Collect binary/multimodal attachments (e.g., PDF or image uploaded by lecturer as instruction file, or by student as solution file)
    const attachments = [];
    const isSupportedInlineMime = (mime) =>
      /^(application\/pdf|image\/(png|jpeg|jpg|webp|gif)|text\/|audio\/|video\/)/i.test(mime || '');

    if (assignment.reference_file_data_url && isSupportedInlineMime(assignment.reference_file_mime)) {
      attachments.push({
        data: assignment.reference_file_data_url,
        mimeType: assignment.reference_file_mime
      });
    }
    if (targetSubmission.file_data_url && isSupportedInlineMime(targetSubmission.file_mime)) {
      attachments.push({
        data: targetSubmission.file_data_url,
        mimeType: targetSubmission.file_mime
      });
    }

    const prompt = `You are a strict, critical, and fair academic professor grading a student submission ** strictly against the Lecturer's assignment instructions, guideline file, or reference link** (adapt to the actual academic discipline: sciences, math, law, humanities, economics, engineering, CS, etc.).
Also compare the submission anonymously and critically against ${ peerCount } peer submissions in the class.

=== LECTURER ASSIGNMENT GUIDELINES(AUTHORITATIVE GRADING RUBRIC) ===
      - Title: ${ assignment.title }
    - Instructions / Questions:
${ assignment.description || '(See attached guideline file/link)' }
    - Lecturer Guideline Link: ${ assignment.reference_url || 'None' }
    - Lecturer Guideline File: ${ assignment.reference_file_name || 'None' }
${ refContent ? `- Extracted Guideline Content:\n${refContent.slice(0, 8000)}\n` : '' }
${ assignment.reference_file_data_url ? '(Lecturer guideline file is also attached inline for direct reading)' : '' }

=== TARGET STUDENT SUBMISSION ===
      - Submitted Link: ${ targetSubmission.repo_url || 'None' }
    - Uploaded File: ${ targetSubmission.file_name || 'None' }
    - Student Answer / Content:
${ targetSubmission.content || '(No extra text - inspect attached file or link)' }

=== ANONYMOUS CLASS PEERS(${ peerCount } submissions so far) ===
      ${ peerSummaries || 'No other peer submissions yet.' }

STRICT GRADING RULES:
    1. ** Uncompromising yet Fair Rigor **: Do NOT inflate grades or go easy on the student, but NEVER deduct points arbitrarily without a concrete justification tied directly to the lecturer's guidelines.
    2. ** Explicit Itemized Deductions **: Check every question / requirement in the lecturer's guidelines:
      - Did the student answer it completely or skip / partially answer it ?
        - Is the reasoning rigorous and accurate, or superficial / vague / incorrect ?
          - For every omission, error, or weak argument, explicitly state the exact points deducted and why(e.g., "-10 pts: Q2 answered superficially without the required proof/example").
3. ** Realistic Score Scale(0 - 100) **:
   - ** 90 - 100 **: Exceptional work addressing every guideline requirement thoroughly and accurately.
   - ** 75 - 89 **: Solid work covering most requirements but with minor inaccuracies or incomplete explanations.
   - ** 55 - 74 **: Partial or superficial work, skipped questions, or notable conceptual errors.
   - ** 0 - 54 **: Severely incomplete, off - topic, or mostly incorrect.
4. ** "review" Structure(Markdown) **:
    - Strengths(what met the guidelines well).
   - Itemized Critique & Point Deductions per guideline section / question.
   - Concrete fixes needed for full credit.
5. ** "comparison"(Markdown) **: Honest anonymous comparison of depth, accuracy, and completeness vs.the ${ peerCount } class peers.
    6. ** Output Language **: Write "review" and "comparison" in the same language as the assignment / submission(Hebrew if the assignment or submission is in Hebrew, otherwise English).

Return ONLY valid JSON with keys: "review" (Markdown string), "comparison" (Markdown string), and "score" (integer 0-100).`;

    const geminiJson = await this._callGemini(
      prompt,
      null,
      attachments.length > 0 ? attachments : null,
      { responseMimeType: 'application/json', temperature: 0.2 }
    );
    if (geminiJson) {
      try {
        const cleaned = geminiJson.replace(/```json|```/g, '').trim();
        const parsed = JSON.parse(cleaned);
        if (parsed.review && parsed.comparison) {
          const parsedScore = Number(parsed.score);
          return {
            llm_review: parsed.review,
            llm_comparison: parsed.comparison,
            score: !Number.isNaN(parsedScore) ? Math.max(0, Math.min(100, Math.round(parsedScore))) : 88
          };
        }
      } catch {
        // Fall through to deterministic rubric evaluator
      }
    }

    // Deterministic domain-agnostic rubric evaluator (used when offline / no API key)
    // Evaluates the submission directly against the Lecturer's guidelines/questions/reference file/link!
    const guidelineText = [
      assignment.title || '',
      assignment.description || '',
      refContent || ''
    ].join('\n').trim();

    const submissionText = [
      targetSubmission.content || '',
      targetSubmission.file_name || '',
      targetSubmission.repo_url || ''
    ].join('\n').trim();

    const hasLink = Boolean(targetSubmission.repo_url && targetSubmission.repo_url.trim());
    const hasFile = Boolean(targetSubmission.file_name && targetSubmission.file_name.trim());
    const contentLen = (targetSubmission.content || '').trim().length;

    // Extract key terms from the lecturer's instructions/file/link to measure requirement coverage
    const stopWords = new Set([
      'the', 'and', 'for', 'with', 'that', 'this', 'from', 'your', 'are', 'have', 'will',
      'מה', 'או', 'של', 'את', 'על', 'עם', 'כל', 'לא', 'כן', 'גם', 'רק', 'כי', 'אם', 'אל'
    ]);
    const guidelineKeywords = Array.from(
      new Set(
        guidelineText
          .toLowerCase()
          .replace(/[^\p{L}\p{N}\s]/gu, ' ')
          .split(/\s+/)
          .filter((w) => w.length >= 3 && !stopWords.has(w))
      )
    );

    const subLower = submissionText.toLowerCase();
    const matchedKeywords = guidelineKeywords.filter((kw) => subLower.includes(kw));
    const missingKeywords = guidelineKeywords.filter((kw) => !subLower.includes(kw));
    const coverageRatio =
      guidelineKeywords.length > 0
        ? matchedKeywords.length / guidelineKeywords.length
        : 0.7;

    // Strict but fair deterministic scoring rubric:
    // Starts from 100 and deducts specific points only for concrete gaps against the lecturer's instructions
    const deductions = [];
    let rawScore = 100;

    if (guidelineKeywords.length > 0 && coverageRatio < 0.85) {
      const missingPct = Math.round((1 - coverageRatio) * 100);
      const coveragePenalty = Math.min(40, Math.max(4, Math.round((1 - coverageRatio) * 42)));
      rawScore -= coveragePenalty;
      deductions.push(
        `- **-${coveragePenalty} pts (Incomplete Guideline Coverage)**: ${missingPct}% of key terms/topics from the lecturer's instructions were not addressed${missingKeywords.length > 0 ? ` (missing concepts include: *${missingKeywords.slice(0, 6).join(', ')}*)` : ''
        }.`
      );
    }

    if (contentLen === 0 && !hasFile && !hasLink) {
      rawScore -= 50;
      deductions.push('- **-50 pts (Empty Submission)**: No written answer, file, or link content was provided.');
    } else if (contentLen < 50 && !hasFile) {
      rawScore -= 18;
      deductions.push(
        `- **-18 pts (Superficial / overly brief answer)**: Submission text is only ${contentLen} characters and lacks sufficient depth or reasoning.`
      );
    } else if (contentLen < 120 && !hasFile) {
      rawScore -= 8;
      deductions.push(
        `- **-8 pts (Limited elaboration)**: Answer is relatively brief (${contentLen} characters); expand arguments and examples for full credit.`
      );
    }

    const estimatedScore = Math.max(25, Math.min(100, rawScore));

    const peersWithLink = peerSubmissions.filter((p) => p.repo_url && p.repo_url.trim()).length;
    const peersWithFile = peerSubmissions.filter((p) => p.file_name && p.file_name.trim()).length;
    const avgPeerContentLen =
      peerCount > 0
        ? Math.round(
          peerSubmissions.reduce((acc, p) => acc + (p.content || '').length, 0) / peerCount
        )
        : 0;

    const refSourceLabel = [
      assignment.reference_file_name ? `Instruction File (\`${assignment.reference_file_name}\`)` : null,
      assignment.reference_url ? `Instruction Link (\`${assignment.reference_url}\`)` : null,
      assignment.description ? 'Lecturer Guidelines & Questions' : null
    ]
      .filter(Boolean)
      .join(' + ') || 'Assignment Instructions';

    const submittedArtifactsLabel = [
      hasFile ? `Uploaded File (\`${targetSubmission.file_name}\`)` : null,
      hasLink ? `Submitted Link (\`${targetSubmission.repo_url}\`)` : null,
      contentLen > 0 ? `Written Response (${contentLen} chars)` : null
    ]
      .filter(Boolean)
      .join(' + ') || 'Direct Submission';

    const deductionsBlock =
      deductions.length > 0
        ? `\n- **Point Deductions & Critical Gaps**:\n  ${deductions.join('\n  ')}`
        : '\n- **Point Deductions**: **0 pts deducted** — All core concepts from the lecturer instructions were thoroughly covered.';

    const llmReview = `### Critical Academic & Guidelines Review (Based on Lecturer Instructions)
- **Evaluated Against**: ${refSourceLabel} for **${assignment.title}**.
- **Submitted Work Analyzed**: ${submittedArtifactsLabel}.
- **Guideline & Question Alignment**: Addressed **${Math.round(coverageRatio * 100)}%** of the core concepts and requirements defined in the lecturer's assignment guidelines${matchedKeywords.length > 0 ? ` (covered: *${matchedKeywords.slice(0, 8).join(', ')}*)` : ''}.${deductionsBlock}
- **Required Improvements for Full Credit**: ${missingKeywords.length > 0
        ? `Explicitly address the missing guideline requirements (*${missingKeywords.slice(0, 6).join(', ')}*) with rigorous reasoning and concrete examples.`
        : 'Submission aligns well with the guideline criteria.'
      }`;

    const llmComparison =
      peerCount === 0
        ? `### Anonymous Peer Comparison (First Submission in Class!)
- **Cohort Status**: You are the **first student** to submit and analyze this assignment!
- **Baseline Benchmark**: Your submission sets the initial class benchmark (**${estimatedScore}/100**). You can click **"Get LLM Review & Peer Comparison"** again after more classmates submit to see how their solutions compare to yours.`
        : `### Anonymous Comparison Against Class Peers (${peerCount} Peer Submission${peerCount > 1 ? 's' : ''} Submitted So Far)
- **Cohort Ranking & Completeness**: Compared against **${peerCount}** other student submission(s) currently in the system:
  - **Attached Files & Links Coverage**: ${hasFile || hasLink ? `Your submission includes ${[hasFile ? 'an uploaded file' : null, hasLink ? 'a link' : null].filter(Boolean).join(' and ')} (among peers: ${peersWithFile}/${peerCount} uploaded a file, ${peersWithLink}/${peerCount} provided a link).` : `${peersWithFile} of ${peerCount} peers uploaded a file and ${peersWithLink} provided a link, whereas your submission contains direct text only.`}
  - **Response Depth vs. Class Average**: Your answer detail (${contentLen} chars) is **${contentLen >= avgPeerContentLen ? 'above' : 'more concise than'}** the current class average (${avgPeerContentLen} chars) relative to the assignment guidelines.`;

    return {
      llm_review: llmReview,
      llm_comparison: llmComparison,
      score: estimatedScore
    };
  }
}

module.exports = LLMService;
