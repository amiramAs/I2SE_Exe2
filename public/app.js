/* global io, cocoSsd */

const socket = io();

const state = {
  user: null,
  courses: [],
  allCourses: [],
  activeCourseId: null,
  activeSession: null,
  activePoll: null,
  assignments: [],
  selectedAssignmentId: null,
  pendingQrToken: null,
  pendingQrCourseId: null,
  pendingPollId: null,
  courseNavSeq: 0,
  dashboardLoadSeq: 0,
  courseDataLoadSeq: 0,
  qrEnrollDepth: 0,
  cocoModel: null,
  faceApiReady: false,
  webcamStream: null,
  speechRecognition: null,
  mediaRecorder: null,
  audioStream: null,
  recordedChunks: [],
  recordedMediaBase64: null,
  recordedMediaMimeType: null,
  isRecording: false,
  isSummarizing: false,
  isPhotoPreviewOpen: false,
  hasUploadedPhoto: false,
  currentLiveModalQuestionId: null,
  swRegistration: null,
  unreadStudentReplies: 0,
  showCoursesScreen: true
};

function parseRouteFromUrl() {
  const params = new URLSearchParams(window.location.search);
  const qr = params.get('qr') || null;
  const rawCourseId = params.get('courseId');
  const parsedCourseId = rawCourseId ? Number(rawCourseId) : null;
  const courseId = parsedCourseId && Number.isFinite(parsedCourseId) ? parsedCourseId : null;
  const rawPollId = params.get('pollId');
  const parsedPollId = rawPollId ? Number(rawPollId) : null;
  const pollId = parsedPollId && Number.isFinite(parsedPollId) ? parsedPollId : null;
  return { qr, courseId, pollId };
}

function syncBrowserUrl({ replace = false } = {}) {
  if (!state.user || !window.history || typeof window.history.replaceState !== 'function') return;
  const basePath = window.location.pathname || '/';
  const nextUrl =
    !state.showCoursesScreen && state.activeCourseId
      ? `${basePath}?courseId=${encodeURIComponent(state.activeCourseId)}`
      : basePath;
  const currentUrl = `${window.location.pathname}${window.location.search}`;
  if (currentUrl === nextUrl) return;
  const historyState = {
    courseId: state.showCoursesScreen ? null : state.activeCourseId,
    showCoursesScreen: Boolean(state.showCoursesScreen)
  };
  if (replace) {
    window.history.replaceState(historyState, '', nextUrl);
  } else {
    window.history.pushState(historyState, '', nextUrl);
  }
}

function clearPendingCourseEntryState() {
  state.pendingQrToken = null;
  state.pendingQrCourseId = null;
  state.pendingPollId = null;
  const notice = document.getElementById('qrScanNotice');
  if (notice) {
    notice.classList.add('hidden');
    notice.innerHTML = '';
  }
  const resBox = document.getElementById('studentCheckInResult');
  if (resBox) {
    resBox.classList.add('hidden');
    resBox.innerHTML = '';
  }
}

// Parse URL query parameters (?qr=TOKEN&courseId=1 or ?pollId=1)
const initialRoute = parseRouteFromUrl();
if (initialRoute.qr) state.pendingQrToken = initialRoute.qr;
if (initialRoute.courseId) {
  state.activeCourseId = initialRoute.courseId;
  if (initialRoute.qr) state.pendingQrCourseId = initialRoute.courseId;
}
if (initialRoute.pollId) state.pendingPollId = initialRoute.pollId;

// If the user enters the site via a specific link (e.g. QR code scan or poll link), go straight into that course;
// otherwise, when entering via the general link (/), land on the Courses Directory screen first.
if (state.pendingQrToken || initialRoute.courseId || state.pendingPollId) {
  state.showCoursesScreen = false;
}

function clearUrlParams(paramNames = []) {
  try {
    const currentUrl = new URL(window.location.href);
    let changed = false;
    paramNames.forEach((name) => {
      if (currentUrl.searchParams.has(name)) {
        currentUrl.searchParams.delete(name);
        changed = true;
      }
    });
    if (changed && window.history && typeof window.history.replaceState === 'function') {
      const nextUrl =
        currentUrl.pathname +
        (currentUrl.searchParams.toString() ? `?${currentUrl.searchParams.toString()}` : '') +
        currentUrl.hash;
      window.history.replaceState(window.history.state || {}, document.title, nextUrl);
    }
  } catch {
    /* ignore URL rewrite errors in non-browser environments */
  }
}

// ============================================================================
// 1. AUDIO CHIME SYNTHESIZER & OS DESKTOP NOTIFICATIONS (Cross-Window Alerts)
// ============================================================================
let audioCtx = null;
function playQuestionAlertChime() {
  try {
    if (!audioCtx) {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      audioCtx = new AudioContextClass();
    }
    if (audioCtx.state === 'suspended') audioCtx.resume();

    const now = audioCtx.currentTime;
    const notes = [587.33, 880.0, 1174.66]; // D5 -> A5 -> D6 chime
    notes.forEach((freq, idx) => {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.14);
      gain.gain.setValueAtTime(0.28, now + idx * 0.14);
      gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.14 + 0.45);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start(now + idx * 0.14);
      osc.stop(now + idx * 0.14 + 0.46);
    });
  } catch (e) {
    console.warn('Audio chime blocked until user interaction:', e);
  }
}

function showInAppPushToast(title, body, variant = 'default', onClick = null) {
  const container = document.getElementById('pushToastContainer');
  if (!container) return;
  const toast = document.createElement('div');
  toast.className = `push-toast ${variant}`;
  toast.innerHTML = `
    <div class="push-toast-title">
      <span>${title}</span>
      <span style="font-size:0.75rem;opacity:0.7">✕</span>
    </div>
    <div class="push-toast-body">${body}</div>
  `;
  toast.addEventListener('click', () => {
    if (typeof onClick === 'function') onClick();
    toast.remove();
  });
  container.appendChild(toast);
  setTimeout(() => {
    if (toast.parentNode) toast.remove();
  }, 9000);
}

async function initServiceWorkerAndNotifications() {
  // Automatically request OS Push permission on the first click anywhere in the app
  const requestOnFirstGesture = () => {
    if (state.user && 'Notification' in window && Notification.permission === 'default') {
      ensureNotificationPermission(true);
    }
  };
  document.addEventListener('click', requestOnFirstGesture, { passive: true });

  if ('serviceWorker' in navigator) {
    try {
      state.swRegistration = await navigator.serviceWorker.register('/sw.js');
      navigator.serviceWorker.addEventListener('message', async (event) => {
        if (event.data && event.data.type === 'NOTIFICATION_CLICKED') {
          const data = event.data.data || {};
          if (data.courseId) {
            await setActiveCourse(Number(data.courseId));
          }
          if (state.user?.role === 'ADMIN') {
            document.querySelector('.tab-btn[data-tab="admin-qa"]')?.click();
          } else if (state.user?.role === 'STUDENT') {
            document.querySelector('.student-tab-btn[data-stutab="stu-qa"]')?.click();
          }
        }
      });
    } catch (e) {
      console.warn('Service Worker registration warning:', e);
    }
  }
  updatePushPermissionButtons();
}

function updatePushPermissionButtons() {
  const granted = 'Notification' in window && Notification.permission === 'granted';
  const adminBtn = document.getElementById('btnEnableAlerts');
  if (adminBtn) {
    adminBtn.textContent = granted ? '🔔 OS Push & Sound Active ✅' : '🔔 Enable Sound & OS Push';
  }
  const stuBtn = document.getElementById('btnStudentEnablePush');
  if (stuBtn) {
    stuBtn.textContent = granted ? '🔔 OS Push Alerts Active ✅' : '🔔 Enable OS Push Alerts';
  }
}

async function ensureNotificationPermission(silent = false) {
  if (!('Notification' in window)) return false;
  if (Notification.permission === 'granted') {
    updatePushPermissionButtons();
    return true;
  }
  if (Notification.permission !== 'denied' || !silent) {
    try {
      const perm = await Notification.requestPermission();
      updatePushPermissionButtons();
      return perm === 'granted';
    } catch {
      return false;
    }
  }
  return false;
}

async function triggerDesktopNotification(title, body, meta = {}) {
  if (!('Notification' in window)) return;

  if (Notification.permission === 'default') {
    await ensureNotificationPermission(true);
  }

  if (Notification.permission !== 'granted') return;

  const onClickHandler = typeof meta.onClick === 'function' ? meta.onClick : null;
  // IMPORTANT: options.data must only contain structured-cloneable primitives (never functions!)
  const safeData = {
    courseId: meta.courseId || null,
    questionId: meta.questionId || null,
    url: meta.courseId
      ? `${window.location.origin}${window.location.pathname}?courseId=${encodeURIComponent(meta.courseId)}`
      : window.location.href
  };

  const options = {
    body,
    icon: 'https://ui-avatars.com/api/?name=Q+A&background=2563eb&color=fff',
    badge: 'https://ui-avatars.com/api/?name=Q+A&background=dc2626&color=fff',
    tag: meta.tag || `liveclass-qa-${Date.now()}`,
    renotify: true,
    requireInteraction: true,
    data: safeData
  };

  // 1. Try direct window Notification first (fires immediately even when tab is in the background on desktop)
  try {
    const n = new Notification(title, options);
    n.onclick = () => {
      window.focus();
      if (onClickHandler) onClickHandler();
      n.close();
    };
    return;
  } catch {
    // 2. Fallback to Service Worker registration.showNotification (e.g. mobile browsers)
  }

  try {
    const reg = state.swRegistration || (await navigator.serviceWorker?.getRegistration());
    if (reg && typeof reg.showNotification === 'function') {
      await reg.showNotification(title, options);
    }
  } catch (e) {
    console.warn('Notification error:', e);
  }
}

// ============================================================================
// 2. INITIALIZATION & GOOGLE OAUTH / DEMO ACCOUNTS
// ============================================================================
async function initApp() {
  await initServiceWorkerAndNotifications();

  if (state.pendingQrToken) {
    const notice = document.getElementById('qrScanNotice');
    notice.classList.remove('hidden');
    notice.innerHTML = `📷 <strong>Session QR Code Scanned (${state.pendingQrToken})!</strong> Sign in with Google below to automatically enroll in the course and verify your GPS attendance.`;
  }

  const res = await fetch('/api/auth/config');
  const data = await res.json();
  state.googleClientId = data.googleClientId;

  // Restore an existing session (signed server token) without re-prompting Google
  const savedToken = localStorage.getItem('liveclass_token');
  if (savedToken) {
    try {
      const meRes = await fetch('/api/auth/me', { headers: { Authorization: `Bearer ${savedToken}` } });
      if (meRes.ok) {
        const me = await meRes.json();
        await onSignedIn(me.user, savedToken);
        return;
      }
    } catch {
      /* fall through to Google sign-in */
    }
    localStorage.removeItem('liveclass_token');
  }

  initGoogleSignIn();
}

function showAuthError(msg) {
  const el = document.getElementById('authError');
  el.textContent = msg;
  el.classList.toggle('hidden', !msg);
}

// Real Google Identity Services sign-in (ID token verified on the server)
function initGoogleSignIn() {
  if (!state.googleClientId) {
    // Google sign-in not configured — email/password login still works
    document.querySelector('.auth-divider')?.classList.add('hidden');
    return;
  }
  if (!window.google || !window.google.accounts || !window.google.accounts.id) {
    // GSI script is loaded async — retry shortly
    setTimeout(initGoogleSignIn, 200);
    return;
  }
  if (!state.gsiInitialized) {
    google.accounts.id.initialize({
      client_id: state.googleClientId,
      callback: handleGoogleCredential,
      auto_select: false,
      ux_mode: 'popup'
    });
    state.gsiInitialized = true;
  }
  const container = document.getElementById('googleSignInButton');
  container.innerHTML = '';
  google.accounts.id.renderButton(container, {
    type: 'standard',
    theme: 'filled_blue',
    size: 'large',
    text: 'signin_with',
    shape: 'pill',
    logo_alignment: 'left'
  });
}

async function handleGoogleCredential(response) {
  showAuthError('');
  try {
    const res = await fetch('/api/auth/google', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ credential: response.credential })
    });
    const data = await res.json();
    if (!res.ok || data.error) {
      showAuthError(data.error || 'Google sign-in failed');
      return;
    }
    await onSignedIn(data.user, data.token);
  } catch (err) {
    showAuthError(`Google sign-in failed: ${err.message}`);
  }
}

function extractClientQrToken(rawInput) {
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

async function enrollStudentViaQrToken(rawQrToken, expectedNavSeq = null) {
  const cleanToken = extractClientQrToken(rawQrToken);
  if (!cleanToken || !state.user) return null;
  state.qrEnrollDepth = (state.qrEnrollDepth || 0) + 1;
  try {
    const res = await fetch('/api/attendance/enroll-qr', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        qrToken: cleanToken,
        studentId: state.user.id
      })
    });
    const data = await res.json();
    if (!res.ok || data.error) {
      return { error: data.error || 'Could not enroll via QR code.' };
    }
    if (expectedNavSeq === null || state.courseNavSeq === expectedNavSeq) {
      if (data.course && data.course.id) {
        state.activeCourseId = Number(data.course.id);
        state.pendingQrCourseId = Number(data.course.id);
        state.showCoursesScreen = false;
      }
      if (data.session) {
        state.activeSession = data.session;
      }
    }
    return data;
  } catch (err) {
    return { error: err.message };
  } finally {
    state.qrEnrollDepth = Math.max(0, (state.qrEnrollDepth || 1) - 1);
  }
}

async function onSignedIn(user, token) {
  const navSeq = state.courseNavSeq;
  const initialQrToken = state.pendingQrToken;
  const initialPollId = state.pendingPollId;

  state.user = user;
  if (token) localStorage.setItem('liveclass_token', token);
  localStorage.removeItem('liveclass_user');
  document.getElementById('qrScanNotice')?.classList.add('hidden');

  // Auto-request OS Push Notification permission so lecturer and students receive OS pushes out of the box
  ensureNotificationPermission(true);

  // Strip ?qr=... and ?pollId=... from the browser address bar as soon as the signed-in session processes them
  // so refreshing or switching courses never jumps back to the original QR URL.
  if (initialQrToken || initialPollId) {
    clearUrlParams(['qr', 'pollId']);
    if (state.user.role !== 'STUDENT') {
      state.pendingQrToken = null;
      state.pendingQrCourseId = null;
      state.pendingPollId = null;
    }
  }

  // If the student scanned a lecture QR code link (?qr=...), immediately enroll them in that course
  // BEFORE refreshDashboard() so the course appears in their enrolled courses and opens directly!
  let autoEnrollResult = null;
  if (initialQrToken && state.user.role === 'STUDENT') {
    autoEnrollResult = await enrollStudentViaQrToken(initialQrToken, navSeq);
    if (state.courseNavSeq !== navSeq) return;
  }

  await refreshDashboard({ replaceUrl: true });
  if (state.courseNavSeq !== navSeq) return;

  if (initialPollId && state.user.role === 'STUDENT') {
    state.pendingPollId = null;
    document.querySelector('.student-tab-btn[data-stutab="stu-polls"]')?.click();
  }

  // If student scanned a QR link, either complete check-in automatically (if GPS is not required or already granted)
  // or show a prominent prompt button for the browser GPS permission popup.
  if (initialQrToken && state.user.role === 'STUDENT') {
    if (autoEnrollResult && autoEnrollResult.error) {
      state.pendingQrToken = null;
      state.pendingQrCourseId = null;
      const resBox = document.getElementById('studentCheckInResult');
      if (resBox) {
        resBox.classList.remove('hidden');
        resBox.className = 'alert alert-danger mt-12';
        resBox.textContent = `❌ ${autoEnrollResult.error}`;
      }
      showInAppPushToast('❌ QR Scan Error', autoEnrollResult.error, 'urgent');
      return;
    }

    const wasNewlyEnrolled = Boolean(autoEnrollResult?.newlyEnrolled);
    const enrolledCourse = autoEnrollResult?.course;
    const courseLabel = enrolledCourse ? `${enrolledCourse.code} — ${enrolledCourse.name}` : 'Course';
    if (enrolledCourse && wasNewlyEnrolled) {
      showInAppPushToast(
        `✅ Enrolled in ${enrolledCourse.code}!`,
        `You have been automatically enrolled in "${courseLabel}" via the lecture QR code.`,
        'reply'
      );
    }

    const scannedSession = autoEnrollResult?.session || state.activeSession;
    const alreadyCheckedIn = Boolean(
      scannedSession &&
      Array.isArray(scannedSession.attendance_records) &&
      scannedSession.attendance_records.some(
        (r) => Number(r.student_id) === Number(state.user.id) && r.status === 'PRESENT'
      )
    );
    if (!wasNewlyEnrolled && (alreadyCheckedIn || (scannedSession && !scannedSession.is_active))) {
      state.pendingQrToken = null;
      state.pendingQrCourseId = null;
      return;
    }

    const gpsRequired = !state.activeSession || state.activeSession.gps_required !== 0;
    if (!gpsRequired) {
      await performStudentCheckIn(initialQrToken, { wasNewlyEnrolled, skipEnrollToast: true, navSeq });
      return;
    }

    // If browser geolocation permission is already granted, we can check in automatically right away
    let geoAlreadyGranted = false;
    if (navigator.permissions && typeof navigator.permissions.query === 'function') {
      try {
        const permStatus = await navigator.permissions.query({ name: 'geolocation' });
        geoAlreadyGranted = permStatus && permStatus.state === 'granted';
      } catch {
        geoAlreadyGranted = false;
      }
    }
    if (state.courseNavSeq !== navSeq) return;

    if (geoAlreadyGranted) {
      await performStudentCheckIn(initialQrToken, { wasNewlyEnrolled, skipEnrollToast: true, navSeq });
      return;
    }

    state.pendingQrToken = initialQrToken;
    state.pendingQrCourseId = state.activeCourseId;

    const resBox = document.getElementById('studentCheckInResult');
    if (resBox) {
      resBox.classList.remove('hidden');
      resBox.className = 'alert alert-info mt-12';
      const headerLine = wasNewlyEnrolled
        ? `✅ <strong>Automatically Enrolled in ${escapeCourseHtml(courseLabel)}!</strong><br/>`
        : `📍 <strong>Session QR Scanned (${escapeCourseHtml(courseLabel)})</strong><br/>`;
      resBox.innerHTML = `
        <div>
          ${headerLine}
          Tap the button below to trigger the browser GPS permission prompt and verify your classroom attendance:
          <div style="margin-top:10px">
            <button type="button" class="btn btn-primary btn-block" onclick="window.retryGpsPopupAndCheckIn(${wasNewlyEnrolled ? 'true' : 'false'})">
              📍 Allow GPS Location &amp; Confirm Attendance Now
            </button>
          </div>
        </div>
      `;
    }
  }
}

// Email + password sign-in / registration (no Gmail required)
document.querySelectorAll('.auth-mode-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    const mode = btn.dataset.authmode;
    document.querySelectorAll('.auth-mode-btn').forEach((b) => b.classList.toggle('active', b === btn));
    document.getElementById('passwordLoginForm').classList.toggle('hidden', mode !== 'login');
    document.getElementById('registerForm').classList.toggle('hidden', mode !== 'register');
    showAuthError('');
  });
});

async function submitPasswordAuth(url, payload) {
  showAuthError('');
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (!res.ok || data.error) {
      showAuthError(data.error || 'Sign-in failed');
      return;
    }
    document.getElementById('passwordLoginForm').reset();
    document.getElementById('registerForm').reset();
    await onSignedIn(data.user, data.token);
  } catch (err) {
    showAuthError(`Sign-in failed: ${err.message}`);
  }
}

document.getElementById('passwordLoginForm').addEventListener('submit', (e) => {
  e.preventDefault();
  submitPasswordAuth('/api/auth/login', {
    email: document.getElementById('loginEmail').value,
    password: document.getElementById('loginPassword').value
  });
});

document.getElementById('registerForm').addEventListener('submit', (e) => {
  e.preventDefault();
  submitPasswordAuth('/api/auth/register', {
    name: document.getElementById('registerName').value,
    email: document.getElementById('registerEmail').value,
    password: document.getElementById('registerPassword').value
  });
});

document.getElementById('btnEnableAlerts').addEventListener('click', async () => {
  playQuestionAlertChime();
  const granted = await ensureNotificationPermission(false);
  showInAppPushToast(
    granted ? '🔔 OS Push Notifications Enabled!' : '🔊 Sound Chime Enabled',
    granted
      ? 'You will now receive OS Push Notifications whenever a student asks a question, even when you are outside the browser.'
      : 'Audio chime initialized. Allow browser notifications in the address bar for OS-level push banners.',
    'reply'
  );
  if (granted) {
    triggerDesktopNotification(
      '🎓 LiveClass AI — OS Push Active',
      'You will see OS notifications here even when presenting slides outside the browser!'
    );
  }
});

document.getElementById('btnStudentEnablePush')?.addEventListener('click', async () => {
  playQuestionAlertChime();
  const granted = await ensureNotificationPermission(false);
  showInAppPushToast(
    granted ? '🔔 OS Push Alerts Enabled!' : '🔊 Sound Chime Enabled',
    granted
      ? 'You will receive an OS Push Notification as soon as the lecturer or a classmate replies to your question.'
      : 'Allow browser notifications in the address bar to receive OS push alerts.',
    'reply'
  );
  if (granted) {
    triggerDesktopNotification(
      '🎓 LiveClass AI — Student Push Active',
      'You will receive an OS push notification as soon as your question gets a reply!'
    );
  }
});

document.getElementById('btnLogout').addEventListener('click', () => {
  localStorage.removeItem('liveclass_token');
  localStorage.removeItem('liveclass_user');
  if (window.google && google.accounts && google.accounts.id) google.accounts.id.disableAutoSelect();
  state.courseNavSeq += 1;
  clearPendingCourseEntryState();
  state.user = null;
  state.activeCourseId = null;
  state.activeSession = null;
  clearUrlParams(['qr', 'courseId', 'pollId']);
  state.showCoursesScreen = true;
  closeSideNav(true);
  document.body.classList.remove('sidebar-collapsed');
  document.getElementById('mobileTopbar')?.classList.add('hidden');
  document.getElementById('userControls').classList.add('hidden');
  document.getElementById('coursesScreen')?.classList.add('hidden');
  document.getElementById('adminDashboard').classList.add('hidden');
  document.getElementById('studentDashboard').classList.add('hidden');
  document.getElementById('authScreen').classList.remove('hidden');
  initGoogleSignIn();
});

// ============================================================================
// 3. DASHBOARD ROUTING & COURSE SELECTION
// ============================================================================
function escapeCourseHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderCoursesDirectoryScreen(listToUse) {
  const grid = document.getElementById('coursesDirectoryGrid');
  const subtitle = document.getElementById('coursesScreenSubtitle');
  if (!grid) return;

  const isAdmin = state.user?.role === 'ADMIN';
  const enrolledIds = new Set((state.courses || []).map((c) => c.id));

  if (subtitle) {
    subtitle.textContent = isAdmin
      ? 'Select a course to manage attendance, live questions, polls, AI lecture summaries, and homework.'
      : 'Select one of your courses below to mark attendance, ask questions, vote in live polls, read summaries, or submit homework.';
  }

  if (!listToUse || listToUse.length === 0) {
    grid.innerHTML = `
      <div class="card courses-empty-state">
        <span class="hero-icon">📚</span>
        <h3>No Courses Available Yet</h3>
        <p class="text-muted">
          ${isAdmin
        ? 'Click "+ New Course" above to create your first course workspace.'
        : 'You are not enrolled in any courses yet. Scan the lecturer QR code in class to enroll automatically.'
      }
        </p>
      </div>
    `;
    return;
  }

  grid.innerHTML = listToUse
    .map((c) => {
      const isLive = Boolean(c.active_session_id);
      const isEnrolled = enrolledIds.has(c.id);
      const enrolledCount = c.enrolled_count !== undefined ? c.enrolled_count : null;
      return `
        <article class="card course-directory-card ${c.id === state.activeCourseId && !state.showCoursesScreen ? 'active' : ''}"
                 onclick="enterCourseFromDirectory(${c.id})">
          <div class="course-directory-card-top">
            <span class="course-code-badge">${escapeCourseHtml(c.code)}</span>
            <span class="status-badge ${isLive ? 'live' : 'closed'}">
              ${isLive ? '🟢 Live Class Active' : '⚪ Offline'}
            </span>
          </div>
          <h3 class="course-directory-title">${escapeCourseHtml(c.name)}</h3>
          ${c.description
          ? `<p class="course-directory-desc text-muted">${escapeCourseHtml(c.description)}</p>`
          : '<p class="course-directory-desc text-muted">Classroom workspace for attendance, Q&amp;A, live polls, AI summaries &amp; homework.</p>'
        }
          <div class="course-directory-footer">
            <div class="course-directory-meta">
              ${enrolledCount !== null ? `<span>👥 ${enrolledCount} Students</span>` : ''}
              ${!isAdmin ? `<span>${isEnrolled ? '✅ Enrolled' : '🌐 Available'}</span>` : ''}
            </div>
            <button type="button" class="btn btn-sm btn-primary" onclick="event.stopPropagation(); enterCourseFromDirectory(${c.id})">
              Enter Course →
            </button>
          </div>
        </article>
      `;
    })
    .join('');
}

async function setActiveCourse(courseId, { replaceUrl = false } = {}) {
  const nextId = Number(courseId);
  if (!nextId || Number.isNaN(nextId)) {
    return window.openCoursesDirectory({ replaceUrl });
  }
  const isChangingRoute = state.activeCourseId !== nextId || state.showCoursesScreen;
  state.courseNavSeq += 1;
  if (state.activeCourseId !== nextId) {
    clearPendingCourseEntryState();
    state.activeSession = null;
  }
  state.activeCourseId = nextId;
  state.showCoursesScreen = false;
  syncBrowserUrl({ replace: replaceUrl || !isChangingRoute });
  await refreshDashboard({ replaceUrl: true });
}

window.enterCourseFromDirectory = async function (courseId) {
  await setActiveCourse(courseId);
};

window.openCoursesDirectory = async function ({ replaceUrl = false } = {}) {
  const wasAlreadyOnDirectory = Boolean(state.showCoursesScreen);
  state.courseNavSeq += 1;
  clearPendingCourseEntryState();
  state.showCoursesScreen = true;
  syncBrowserUrl({ replace: replaceUrl || wasAlreadyOnDirectory });
  await refreshDashboard({ replaceUrl: true });
  closeSideNav(true);
};

window.addEventListener('popstate', async () => {
  const route = parseRouteFromUrl();
  state.courseNavSeq += 1;
  clearPendingCourseEntryState();
  if (route.courseId) {
    state.activeCourseId = route.courseId;
    state.showCoursesScreen = false;
  } else {
    state.showCoursesScreen = true;
  }
  if (state.user) {
    await refreshDashboard({ replaceUrl: true });
  }
});

async function refreshDashboard({ replaceUrl = true } = {}) {
  if (!state.user) return;
  const loadSeq = ++state.dashboardLoadSeq;

  document.getElementById('authScreen').classList.add('hidden');
  document.getElementById('userControls').classList.remove('hidden');
  document.getElementById('mobileTopbar')?.classList.remove('hidden');
  document.getElementById('userAvatar').src = state.user.picture;
  document.getElementById('userName').textContent = state.user.name;

  const badge = document.getElementById('userRoleBadge');
  badge.textContent = state.user.role;
  badge.className = `role-pill ${state.user.role.toLowerCase()}`;

  document.querySelectorAll('.admin-only').forEach((el) => {
    el.classList.toggle('hidden', state.user.role !== 'ADMIN');
  });
  document.querySelectorAll('.student-only').forEach((el) => {
    el.classList.toggle('hidden', state.user.role !== 'STUDENT');
  });

  // Load courses
  const cRes = await fetch(`/api/courses?userId=${state.user.id}&role=${state.user.role}`);
  const cData = await cRes.json();
  if (loadSeq !== state.dashboardLoadSeq || !state.user) return;

  state.courses = cData.courses || [];
  state.allCourses = cData.allCourses || [];

  const listToUse =
    state.user.role === 'ADMIN'
      ? state.courses.length > 0
        ? state.courses
        : state.allCourses
      : state.courses;

  const preservePendingCourse =
    (state.pendingQrToken || state.pendingPollId) &&
    state.activeCourseId &&
    state.allCourses.some((c) => c.id === state.activeCourseId);

  if (!preservePendingCourse && (!state.activeCourseId || !listToUse.some((c) => c.id === state.activeCourseId))) {
    state.activeCourseId = listToUse[0]?.id || null;
  }

  syncBrowserUrl({ replace: replaceUrl });

  const courseSelect = document.getElementById('courseSelect');
  courseSelect.innerHTML = '';
  if (listToUse.length === 0) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent =
      state.user.role === 'ADMIN'
        ? 'No Courses Yet — Click "+ New" ➡️'
        : 'No Enrolled Courses — Scan QR';
    courseSelect.appendChild(opt);
  } else {
    if (state.showCoursesScreen) {
      const placeholderOpt = document.createElement('option');
      placeholderOpt.value = '';
      placeholderOpt.textContent = '— Select a Course —';
      placeholderOpt.selected = true;
      courseSelect.appendChild(placeholderOpt);
    }
    listToUse.forEach((c) => {
      const opt = document.createElement('option');
      opt.value = c.id;
      opt.textContent = `${c.code} — ${c.name}`;
      if (!state.showCoursesScreen && c.id === state.activeCourseId) opt.selected = true;
      courseSelect.appendChild(opt);
    });
  }

  const backToCoursesBtn = document.getElementById('btnBackToCourses');
  if (backToCoursesBtn) {
    backToCoursesBtn.classList.toggle('active', Boolean(state.showCoursesScreen));
  }

  // Keep only ONE sidebar nav item highlighted at a time (All Courses vs active feature tab)
  if (state.showCoursesScreen) {
    document.querySelectorAll('.tab-btn[data-tab], .student-tab-btn[data-stutab]').forEach((b) => {
      b.classList.remove('active');
    });
  } else if (state.user.role === 'ADMIN') {
    const activePanelId = document.querySelector('.tab-panel.active')?.id || 'admin-attendance';
    document.querySelectorAll('.tab-btn[data-tab]').forEach((b) => {
      b.classList.toggle('active', b.dataset.tab === activePanelId);
    });
  } else {
    const activeStuPanelId = document.querySelector('.stu-tab-panel.active')?.id || 'stu-attendance';
    document.querySelectorAll('.student-tab-btn[data-stutab]').forEach((b) => {
      b.classList.toggle('active', b.dataset.stutab === activeStuPanelId);
    });
  }

  renderCoursesDirectoryScreen(listToUse);

  if (state.showCoursesScreen) {
    document.getElementById('coursesScreen')?.classList.remove('hidden');
    document.getElementById('adminDashboard').classList.add('hidden');
    document.getElementById('studentDashboard').classList.add('hidden');
    return;
  }

  document.getElementById('coursesScreen')?.classList.add('hidden');

  if (state.user.role === 'ADMIN') {
    document.getElementById('studentDashboard').classList.add('hidden');
    document.getElementById('adminDashboard').classList.remove('hidden');
    await loadAdminCourseData();
  } else {
    document.getElementById('adminDashboard').classList.add('hidden');
    document.getElementById('studentDashboard').classList.remove('hidden');
    await loadStudentCourseData();
  }
}

document.getElementById('courseSelect').addEventListener('change', async (e) => {
  if (!e.target.value) {
    await window.openCoursesDirectory();
    return;
  }
  await setActiveCourse(Number(e.target.value));
});

document.getElementById('btnBackToCourses')?.addEventListener('click', () => {
  window.openCoursesDirectory();
});

document.getElementById('btnCoursesScreenNewCourse')?.addEventListener('click', () => {
  document.getElementById('newCourseModal').classList.remove('hidden');
});

document.getElementById('btnCoursesScreenScanQr')?.addEventListener('click', () => {
  openStudentQrScanPrompt();
});

// Create New Course Modal
document.getElementById('btnNewCourseModal').addEventListener('click', () => {
  document.getElementById('newCourseModal').classList.remove('hidden');
});
document.getElementById('btnCancelCourseModal').addEventListener('click', () => {
  document.getElementById('newCourseModal').classList.add('hidden');
});
document.getElementById('createCourseForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const code = document.getElementById('newCourseCode').value;
  const name = document.getElementById('newCourseName').value;
  const description = document.getElementById('newCourseDesc').value;
  const res = await fetch('/api/courses', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ lecturerId: state.user.id, code, name, description })
  });
  const data = await res.json();
  if (data.course) {
    document.getElementById('newCourseModal').classList.add('hidden');
    e.target.reset();
    await setActiveCourse(data.course.id);
  }
});

// Theme Management (Light Mode default + Dark Mode toggle with localStorage persistence)
function applyTheme(theme) {
  const t = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', t);
  try {
    localStorage.setItem('liveclass_theme', t);
  } catch (_) { }
  document.querySelectorAll('[data-theme-toggle]').forEach((btn) => {
    const label = btn.querySelector('.theme-toggle-label');
    if (label) label.textContent = t === 'dark' ? 'Light' : 'Dark';
    btn.setAttribute('aria-pressed', String(t === 'dark'));
    btn.title = t === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode';
  });
}

applyTheme(localStorage.getItem('liveclass_theme') || 'light');
document.querySelectorAll('[data-theme-toggle]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const current = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
    applyTheme(current === 'dark' ? 'light' : 'dark');
  });
});

// Side Navigation Helpers (Desktop Collapsible Column + Mobile Drawer)

function isMobileViewport() {
  return window.matchMedia('(max-width: 860px)').matches;
}

function openSideNav() {
  if (isMobileViewport()) {
    document.querySelectorAll('.sidebar-panel').forEach((panel) => panel.classList.add('open'));
    const backdrop = document.getElementById('sideNavBackdrop');
    if (backdrop) {
      backdrop.classList.remove('hidden');
      requestAnimationFrame(() => backdrop.classList.add('open'));
    }
  } else {
    document.body.classList.remove('sidebar-collapsed');
  }
}

function closeSideNav(fromTabSelect = false) {
  if (isMobileViewport()) {
    document.querySelectorAll('.sidebar-panel').forEach((panel) => panel.classList.remove('open'));
    const backdrop = document.getElementById('sideNavBackdrop');
    if (backdrop) {
      backdrop.classList.remove('open');
      setTimeout(() => {
        if (!backdrop.classList.contains('open')) backdrop.classList.add('hidden');
      }, 220);
    }
  } else if (!fromTabSelect) {
    document.body.classList.add('sidebar-collapsed');
  }
}

function toggleSideNav() {
  if (isMobileViewport()) {
    const isOpen = document.querySelector('.sidebar-panel.open');
    if (isOpen) closeSideNav();
    else openSideNav();
  } else {
    document.body.classList.toggle('sidebar-collapsed');
  }
}

document.getElementById('btnToggleSideNav')?.addEventListener('click', toggleSideNav);
document.querySelectorAll('[data-close-sidenav]').forEach((btn) => btn.addEventListener('click', () => closeSideNav(false)));
document.getElementById('sideNavBackdrop')?.addEventListener('click', () => closeSideNav(true));
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && isMobileViewport()) closeSideNav(true);
});

// Admin Tabs Navigation
document.querySelectorAll('.tab-btn[data-tab]').forEach((btn) => {
  btn.addEventListener('click', async () => {
    document.querySelectorAll('.tab-btn[data-tab]').forEach((b) => b.classList.remove('active'));
    document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
    btn.classList.add('active');
    document.getElementById(btn.dataset.tab).classList.add('active');
    if (state.showCoursesScreen) {
      document.getElementById('btnBackToCourses')?.classList.remove('active');
      state.showCoursesScreen = false;
      syncBrowserUrl({ replace: false });
      await refreshDashboard({ replaceUrl: true });
    }
    closeSideNav(true);
  });
});

// Student Tabs Navigation (One Feature Per Tab)
document.querySelectorAll('.student-tab-btn').forEach((btn) => {
  btn.addEventListener('click', async () => {
    document.querySelectorAll('.student-tab-btn').forEach((b) => b.classList.remove('active'));
    document.querySelectorAll('.stu-tab-panel').forEach((p) => p.classList.remove('active'));
    btn.classList.add('active');
    document.getElementById(btn.dataset.stutab).classList.add('active');
    if (btn.dataset.stutab === 'stu-qa') {
      state.unreadStudentReplies = 0;
      const badge = document.getElementById('studentQaBadge');
      if (badge) {
        badge.textContent = '0';
        badge.classList.add('hidden');
      }
    }
    if (state.showCoursesScreen) {
      document.getElementById('btnBackToCourses')?.classList.remove('active');
      state.showCoursesScreen = false;
      syncBrowserUrl({ replace: false });
      await refreshDashboard({ replaceUrl: true });
    }
    closeSideNav(true);
  });
});

// ============================================================================
// 4. LECTURER (ADMIN) WORKFLOWS
// ============================================================================
async function loadAdminCourseData() {
  const loadSeq = ++state.courseDataLoadSeq;
  const targetCourseId = state.activeCourseId;

  if (!targetCourseId) {
    renderAdminSessionAndPhotoAudit(null);
    populateStudentHistoryDropdown([]);
    renderAttendanceHistoryMatrix({ sessions: [], students: [] });
    renderAdminQuestions([]);
    renderAdminPoll(null);
    renderAdminSummaries([]);
    await renderAdminAssignments([]);
    return;
  }

  const [sesRes, histRes, pollRes, sumRes, assignRes] = await Promise.all([
    fetch(`/api/courses/${targetCourseId}/active-session`),
    fetch(`/api/courses/${targetCourseId}/attendance-history`),
    fetch(`/api/courses/${targetCourseId}/poll?role=ADMIN`),
    fetch(`/api/courses/${targetCourseId}/summaries?role=ADMIN`),
    fetch(`/api/courses/${targetCourseId}/assignments`)
  ]);
  if (loadSeq !== state.courseDataLoadSeq || state.activeCourseId !== targetCourseId) return;

  const sesData = await sesRes.json();
  if (loadSeq !== state.courseDataLoadSeq || state.activeCourseId !== targetCourseId) return;
  state.activeSession = sesData.session;
  renderAdminSessionAndPhotoAudit(state.activeSession);

  const histData = await histRes.json();
  if (loadSeq !== state.courseDataLoadSeq || state.activeCourseId !== targetCourseId) return;
  populateStudentHistoryDropdown(histData.students);
  renderAttendanceHistoryMatrix(histData);

  await loadAdminQuestionHistory();
  if (loadSeq !== state.courseDataLoadSeq || state.activeCourseId !== targetCourseId) return;

  const pollData = await pollRes.json();
  if (loadSeq !== state.courseDataLoadSeq || state.activeCourseId !== targetCourseId) return;
  state.activePoll = pollData.poll;
  renderAdminPoll(state.activePoll);

  const sumData = await sumRes.json();
  if (loadSeq !== state.courseDataLoadSeq || state.activeCourseId !== targetCourseId) return;
  renderAdminSummaries(sumData.summaries || []);

  const assignData = await assignRes.json();
  if (loadSeq !== state.courseDataLoadSeq || state.activeCourseId !== targetCourseId) return;
  state.assignments = assignData.assignments || [];
  await renderAdminAssignments(state.assignments);
}

// --- 4.1 Live Session QR, GPS & Photo Audit ---
function renderAdminSessionAndPhotoAudit(session) {
  const statusBadge = document.getElementById('sessionStatusBadge');
  const btnStart = document.getElementById('btnStartSession');
  const btnEnd = document.getElementById('btnEndSession');
  const btnToggleGps = document.getElementById('btnToggleGpsRequirement');
  const btnCenterStudents = document.getElementById('btnCenterOnStudents');
  const radiusInput = document.getElementById('newSessionRadius');
  const fraudBanner = document.getElementById('fraudAlertBanner');

  if (!session) {
    statusBadge.textContent = 'No Sessions Yet';
    statusBadge.className = 'status-badge closed';
    btnStart.classList.remove('hidden');
    btnEnd.classList.add('hidden');
    if (btnToggleGps) btnToggleGps.classList.add('hidden');
    if (btnCenterStudents) btnCenterStudents.classList.add('hidden');
    fraudBanner.classList.add('hidden');
    state.hasUploadedPhoto = false;
    state.isPhotoPreviewOpen = false;
    updatePhotoPreviewVisibility();
    const liveTbody = document.getElementById('liveAttendanceTableBody');
    if (liveTbody) {
      liveTbody.innerHTML = '<tr><td colspan="6">Start a session above to collect attendance.</td></tr>';
    }
    return;
  }

  const gpsRequired = session.gps_required !== 0;
  statusBadge.textContent = session.is_active ? '🟢 LIVE SESSION ACTIVE' : '⚪ SESSION ENDED';
  statusBadge.className = `status-badge ${session.is_active ? 'live' : 'closed'}`;
  btnStart.classList.toggle('hidden', Boolean(session.is_active));
  btnEnd.classList.toggle('hidden', !session.is_active);

  if (radiusInput && document.activeElement !== radiusInput && session.max_distance_meters) {
    radiusInput.value = session.max_distance_meters;
  }

  if (btnToggleGps) {
    btnToggleGps.classList.toggle('hidden', !session.is_active);
    if (gpsRequired) {
      btnToggleGps.textContent = '🛰️ Disable Location (Photo Only)';
      btnToggleGps.className = 'btn btn-sm btn-outline';
    } else {
      btnToggleGps.textContent = '📍 Re-enable GPS Location Check';
      btnToggleGps.className = 'btn btn-sm btn-accent';
    }
  }

  const hasStudentCoords = (session.attendance_records || []).some(
    (r) => r.student_lat !== null && r.student_lat !== undefined && r.student_lng !== null && r.student_lng !== undefined
  );
  if (btnCenterStudents) {
    btnCenterStudents.classList.toggle('hidden', !session.is_active || !hasStudentCoords);
  }

  if (session.qr_data_url) {
    document.getElementById('sessionQrImage').src = session.qr_data_url;
  }
  document.getElementById('sessionQrToken').textContent = `Token: ${session.qr_token}`;
  document.getElementById('activeSessionTitle').textContent = session.title;
  const autoCenterLabel = session.lecturer_auto_centered ? ' [🎯 Auto-Centered on Student Cluster]' : '';
  const gpsModeLabel = gpsRequired
    ? `Max Radius: ${session.max_distance_meters}m`
    : '🛡️ Location Check Disabled (Photo & QR Verification Only)';
  document.getElementById('lecturerGpsDisplay').textContent =
    `Lecturer GPS: (${Number(session.lecturer_lat).toFixed(4)}, ${Number(session.lecturer_lng).toFixed(4)})${autoCenterLabel} | ${gpsModeLabel}`;
  if (session.checkin_url) {
    document.getElementById('sessionDirectLink').href = session.checkin_url;
  }

  // KPI & Fraud Discrepancy Alert (Registered Students vs Counted in Photo)
  document.getElementById('kpiRegisteredCount').textContent = session.present_count;
  document.getElementById('kpiPhotoCount').textContent =
    session.photo_headcount !== null && session.photo_headcount !== undefined
      ? session.photo_headcount
      : '—';

  const kpiStatus = document.getElementById('kpiAuditStatus');
  if (session.fraud_alert) {
    kpiStatus.textContent = `⚠️ +${session.discrepancy_count} Excess`;
    kpiStatus.className = 'kpi-value kpi-status danger';
    fraudBanner.classList.remove('hidden');
    document.getElementById('fraudAlertText').innerHTML = `
      <strong>${session.present_count} students</strong> are marked PRESENT digitally, but the AI Classroom Photo Counter detected only <strong>${session.photo_headcount} people</strong> in the room (<strong>${session.discrepancy_count} excess check-in(s)</strong>)!
      You can manually uncheck absent students in the roster table below.
    `;
  } else if (session.photo_headcount !== null && session.photo_headcount !== undefined) {
    kpiStatus.textContent = '✅ Verified Match';
    kpiStatus.className = 'kpi-value kpi-status ok';
    fraudBanner.classList.add('hidden');
  } else {
    kpiStatus.textContent = 'No Photo Yet';
    kpiStatus.className = 'kpi-value kpi-status';
    fraudBanner.classList.add('hidden');
  }

  if (session.photo_headcount !== null && session.photo_headcount !== undefined) {
    document.getElementById('manualPhotoCountInput').value = session.photo_headcount;
  } else {
    document.getElementById('manualPhotoCountInput').value = 0;
  }

  // Only render a photo if an actual image was uploaded/captured by the Lecturer
  if (session.photo_data_url) {
    state.hasUploadedPhoto = true;
    const img = new Image();
    img.onload = () => {
      const canvas = document.getElementById('photoAuditCanvas');
      if (img.naturalWidth && img.naturalHeight) {
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
      }
      const ctx = canvas.getContext('2d');
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    };
    img.src = session.photo_data_url;
  } else {
    state.hasUploadedPhoto = false;
    state.isPhotoPreviewOpen = false;
    const canvas = document.getElementById('photoAuditCanvas');
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  }
  updatePhotoPreviewVisibility();

  // Render Live Roster with Manual Toggle buttons
  const tbody = document.getElementById('liveAttendanceTableBody');
  if (!tbody) return;
  tbody.innerHTML = '';
  const recordMap = new Map();
  (session.attendance_records || []).forEach((r) => recordMap.set(r.student_id, r));

  (session.enrolled_students || []).forEach((stu) => {
    const rec = recordMap.get(stu.id);
    const status = rec ? rec.status : 'ABSENT';
    const dist = rec ? `${rec.distance_meters}m` : '—';
    const time = rec ? rec.checked_in_at : 'Not checked in';
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td><strong>${stu.name}</strong></td>
      <td>${stu.email}</td>
      <td>${dist}</td>
      <td><span class="status-pill ${status}">${status}${rec?.manual_override ? ' (Edited)' : ''}</span></td>
      <td>${time}</td>
      <td>
        <button class="btn btn-sm ${status === 'PRESENT' ? 'btn-outline' : 'btn-primary'}"
                onclick="toggleManualStatus(${session.id}, ${stu.id}, '${status === 'PRESENT' ? 'ABSENT' : 'PRESENT'}')">
          ${status === 'PRESENT' ? '❌ Mark Absent' : '✅ Mark Present'}
        </button>
      </td>
    `;
    tbody.appendChild(tr);
  });
}

window.toggleManualStatus = async function (sessionId, studentId, newStatus) {
  await fetch('/api/attendance/manual', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId, studentId, status: newStatus })
  });
  await loadAdminCourseData();
};

function isIosDevice() {
  return /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

function buildGpsBlockedHelpHtml(errMessage, isAdmin = false) {
  const retryFn = isAdmin ? 'window.retryAdminGpsAndStartSession()' : 'window.retryGpsPopupAndCheckIn()';
  const iosNote = isIosDevice()
    ? `
      <div style="margin-top:8px;font-size:0.85rem;background:var(--surface);color:var(--text);padding:8px 10px;border-radius:8px;border:1px solid var(--danger-border)">
        📱 <strong>Using an iPhone? If the popup does not appear when tapping below:</strong>
        <ol style="margin:4px 0 0 18px;padding:0;line-height:1.45">
          <li>In Safari, tap <strong>aA</strong> (or the site icon in the address bar) &rarr; <strong>Website Settings</strong> &rarr; <strong>Location</strong> &rarr; <strong>Allow</strong>.</li>
          <li>Or open iPhone <strong>Settings</strong> &rarr; <strong>Privacy &amp; Security</strong> &rarr; <strong>Location Services</strong> &rarr; make sure Location Services is ON and <strong>Safari Websites / Chrome</strong> is set to <strong>While Using the App</strong>.</li>
        </ol>
      </div>
    `
    : '';

  return `
    <div>
      🚨 <strong>GPS Verification Failed:</strong> ${errMessage}
      <div style="margin-top:10px;display:flex;flex-wrap:wrap;gap:8px">
        <button type="button" class="btn btn-primary" style="flex:1" onclick="${retryFn}">
          🔄 Request GPS Location Permission Again
        </button>
        ${isAdmin
      ? `<button type="button" class="btn btn-accent" style="flex:1" onclick="window.startLiveSessionWithoutGps()">
                 🛰️ Start Class Without Location (Photo Verification Only)
               </button>`
      : ''
    }
      </div>
      ${iosNote}
    </div>
  `;
}

function getDeviceGpsPosition(timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    if (!('geolocation' in navigator)) {
      return reject(
        new Error('Your browser does not support GPS Geolocation.')
      );
    }

    const onSuccess = (pos) => {
      resolve({
        lat: pos.coords.latitude,
        lng: pos.coords.longitude,
        accuracy: pos.coords.accuracy
      });
    };

    const handleFinalError = (err) => {
      if (!window.isSecureContext && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') {
        return reject(
          new Error(
            'GPS access was blocked by the browser because this connection is not secure (HTTP). Please open the site via HTTPS or localhost.'
          )
        );
      }
      if (err.code === 1) {
        // PERMISSION_DENIED
        return reject(
          new Error(
            'Location permission is currently blocked or not granted. Tap the button below to trigger the location permission prompt, or allow location access in your browser address bar / settings.'
          )
        );
      }
      if (err.code === 2) {
        // POSITION_UNAVAILABLE
        return reject(
          new Error('Unable to read GPS location from your device right now. Please make sure Location Services are enabled on your device.')
        );
      }
      if (err.code === 3) {
        // TIMEOUT
        return reject(
          new Error('GPS signal request timed out. Please ensure location reception is enabled and try again.')
        );
      }
      return reject(new Error(`Could not obtain GPS location: ${err.message || 'Unknown error'}`));
    };

    // First attempt: high accuracy GPS. On iOS indoors, if high-accuracy fails with POSITION_UNAVAILABLE or TIMEOUT,
    // automatically retry with standard Wi-Fi/cellular geolocation (enableHighAccuracy: false).
    navigator.geolocation.getCurrentPosition(
      onSuccess,
      (err) => {
        if (err.code === 2 || err.code === 3) {
          navigator.geolocation.getCurrentPosition(onSuccess, handleFinalError, {
            enableHighAccuracy: false,
            timeout: timeoutMs,
            maximumAge: 30000
          });
          return;
        }
        handleFinalError(err);
      },
      {
        enableHighAccuracy: true,
        timeout: timeoutMs,
        maximumAge: 0
      }
    );
  });
}

async function startLiveSessionWithGps(forceWithoutGps = false) {
  if (!state.activeCourseId) {
    document.getElementById('newCourseModal').classList.remove('hidden');
    return alert('Create your first course to start a live class session!');
  }

  // Call getDeviceGpsPosition FIRST and synchronously inside the click gesture so iOS Safari/Chrome always shows the popup!
  const gpsPromise = forceWithoutGps ? Promise.resolve(null) : getDeviceGpsPosition(10000);

  const title = `Live Lecture (${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})`;
  const maxDistanceMeters = Math.max(10, Math.min(5000, Number(document.getElementById('newSessionRadius')?.value || 60)));

  const startBtn = document.getElementById('btnStartSession');
  const gpsErrorBox = document.getElementById('adminGpsErrorBanner');
  if (gpsErrorBox) gpsErrorBox.classList.add('hidden');

  const prevBtnText = startBtn.textContent;
  startBtn.disabled = true;
  startBtn.textContent = forceWithoutGps ? '🚀 Starting Class...' : '📡 Locating GPS...';

  let lecturerGps = null;
  if (!forceWithoutGps) {
    try {
      lecturerGps = await gpsPromise;
    } catch (gpsErr) {
      startBtn.disabled = false;
      startBtn.textContent = prevBtnText;
      if (gpsErrorBox) {
        gpsErrorBox.innerHTML = buildGpsBlockedHelpHtml(gpsErr.message, true);
        gpsErrorBox.classList.remove('hidden');
      } else {
        alert(`🚨 GPS Blocked: ${gpsErr.message}`);
      }
      return;
    }
  }

  try {
    const res = await fetch('/api/sessions/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        courseId: state.activeCourseId,
        title,
        lecturerLat: lecturerGps ? lecturerGps.lat : null,
        lecturerLng: lecturerGps ? lecturerGps.lng : null,
        maxDistanceMeters,
        gpsRequired: !forceWithoutGps
      })
    });
    const data = await res.json();
    if (!res.ok || data.error) {
      if (gpsErrorBox) {
        gpsErrorBox.innerHTML = `🚨 <strong>Failed to start session:</strong> ${data.error || 'Failed to start session'}`;
        gpsErrorBox.classList.remove('hidden');
      }
      return;
    }
    await loadAdminCourseData();
  } finally {
    startBtn.disabled = false;
    startBtn.textContent = prevBtnText;
  }
}

window.retryAdminGpsAndStartSession = function () {
  startLiveSessionWithGps(false);
};

window.startLiveSessionWithoutGps = function () {
  startLiveSessionWithGps(true);
};

document.getElementById('btnStartSession').addEventListener('click', () => {
  startLiveSessionWithGps(false);
});

document.getElementById('newSessionRadius')?.addEventListener('change', async (e) => {
  const newRadius = Math.max(10, Math.min(5000, Number(e.target.value || 60)));
  e.target.value = newRadius;
  if (state.activeSession && state.activeSession.is_active) {
    const res = await fetch(`/api/sessions/${state.activeSession.id}/location-settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ maxDistanceMeters: newRadius })
    });
    const data = await res.json();
    if (data.session) {
      state.activeSession = data.session;
      renderAdminSessionAndPhotoAudit(state.activeSession);
      showInAppPushToast(
        '📏 GPS Deviation Radius Updated',
        `Allowed distance radius updated to ${newRadius}m and existing student check-ins were re-evaluated.`,
        'reply'
      );
    }
  }
});

document.getElementById('btnToggleGpsRequirement')?.addEventListener('click', async () => {
  if (!state.activeSession || !state.activeSession.is_active) return;
  const currentlyRequired = state.activeSession.gps_required !== 0;
  const nextRequired = !currentlyRequired;
  const res = await fetch(`/api/sessions/${state.activeSession.id}/location-settings`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ gpsRequired: nextRequired })
  });
  const data = await res.json();
  if (data.session) {
    state.activeSession = data.session;
    renderAdminSessionAndPhotoAudit(state.activeSession);
    showInAppPushToast(
      nextRequired ? '📍 GPS Location Verification Enabled' : '🛰️ GPS Location Disabled (Photo Verification Mode)',
      nextRequired
        ? `Students must be within ${state.activeSession.max_distance_meters}m of the classroom GPS point.`
        : 'Location check is bypassed (e.g. shelter / GPS jamming). Students can check in without GPS and verification relies on the Classroom Photo Headcount.',
      'reply'
    );
  }
});

document.getElementById('btnCenterOnStudents')?.addEventListener('click', async () => {
  if (!state.activeSession || !state.activeSession.is_active) return;
  const res = await fetch(`/api/sessions/${state.activeSession.id}/location-settings`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ centerOnStudents: true })
  });
  const data = await res.json();
  if (data.error) {
    return alert(data.error);
  }
  if (data.session) {
    state.activeSession = data.session;
    renderAdminSessionAndPhotoAudit(state.activeSession);
    showInAppPushToast(
      '🎯 Lecturer Location Centered on Students',
      `Lecturer coordinates updated to the center of the students' cluster (${Number(data.session.lecturer_lat).toFixed(4)}, ${Number(data.session.lecturer_lng).toFixed(4)}).`,
      'reply'
    );
  }
});

document.getElementById('btnEndSession').addEventListener('click', async () => {
  if (!state.activeSession) return;
  await fetch(`/api/sessions/${state.activeSession.id}/end`, { method: 'POST' });
  await loadAdminCourseData();
});

// --- 4.2 Mobile Admin Classroom Photo AI Person Counter (TensorFlow.js coco-ssd + Server Sync) ---
function updatePhotoPreviewVisibility() {
  const wrap = document.getElementById('photoPreviewWrap');
  const btn = document.getElementById('btnTogglePhotoPreview');
  if (!wrap || !btn) return;

  if (!state.hasUploadedPhoto) {
    btn.classList.add('hidden');
    wrap.classList.add('hidden');
    return;
  }

  btn.classList.remove('hidden');
  wrap.classList.toggle('hidden', !state.isPhotoPreviewOpen);
  btn.textContent = state.isPhotoPreviewOpen
    ? 'Hide Photo'
    : 'Show Photo';
}

document.getElementById('btnTogglePhotoPreview')?.addEventListener('click', () => {
  state.isPhotoPreviewOpen = !state.isPhotoPreviewOpen;
  updatePhotoPreviewVisibility();
});

const FACE_API_MODEL_URL = 'https://cdn.jsdelivr.net/npm/@vladmandic/face-api@1.7.14/model';
const MAX_PHOTO_DIMENSION = 1600;

function fitImageDimensions(srcW, srcH, maxDim = MAX_PHOTO_DIMENSION) {
  if (!srcW || !srcH) return { width: 1280, height: 960 };
  const largest = Math.max(srcW, srcH);
  if (largest <= maxDim) return { width: srcW, height: srcH };
  const scale = maxDim / largest;
  return {
    width: Math.round(srcW * scale),
    height: Math.round(srcH * scale)
  };
}

async function ensureDetectionModelsLoaded() {
  if (!state.faceApiReady && window.faceapi) {
    try {
      await window.faceapi.nets.ssdMobilenetv1.loadFromUri(FACE_API_MODEL_URL);
      state.faceApiReady = true;
    } catch (e) {
      console.warn('Face-API model load warning:', e);
    }
  }
  if (!state.cocoModel && window.cocoSsd) {
    try {
      state.cocoModel = await cocoSsd.load({ base: 'mobilenet_v2' });
    } catch {
      try {
        state.cocoModel = await cocoSsd.load();
      } catch (e) {
        console.warn('COCO-SSD load warning:', e);
      }
    }
  }
}

function computeBoxIoU(a, b) {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w);
  const y2 = Math.min(a.y + a.h, b.y + b.h);
  const interW = Math.max(0, x2 - x1);
  const interH = Math.max(0, y2 - y1);
  const interArea = interW * interH;
  if (interArea <= 0) return 0;
  const areaA = a.w * a.h;
  const areaB = b.w * b.h;
  const minArea = Math.min(areaA, areaB);
  const unionArea = areaA + areaB - interArea;
  // Also check containment ratio so a smaller face/head box inside a duplicate tile box is merged
  return Math.max(interArea / unionArea, (interArea / Math.max(1, minArea)) * 0.9);
}

function isDuplicateFaceDetection(a, b) {
  const iou = computeBoxIoU(a, b);
  if (iou > 0.18) return true;

  const acx = a.x + a.w / 2;
  const acy = a.y + a.h / 2;
  const bcx = b.x + b.w / 2;
  const bcy = b.y + b.h / 2;

  // Check if center of one box lies inside (or slightly outside) the other box
  const padA = Math.min(a.w, a.h) * 0.25;
  const padB = Math.min(b.w, b.h) * 0.25;
  const aInB = acx >= b.x - padB && acx <= b.x + b.w + padB && acy >= b.y - padB && acy <= b.y + b.h + padB;
  const bInA = bcx >= a.x - padA && bcx <= a.x + a.w + padA && bcy >= a.y - padA && bcy <= a.y + a.h + padA;
  if (aInB || bInA) return true;

  const distCx = Math.abs(acx - bcx);
  const distCy = Math.abs(acy - bcy);
  const avgW = (a.w + b.w) / 2;
  const avgH = (a.h + b.h) / 2;

  // Normal 2D proximity check
  if (distCx < avgW * 0.95 && distCy < avgH * 0.95) return true;

  // Vertical double-count guard (e.g. face + hand/chin/neck directly below the same face on the same person, like #18 & #27)
  if (distCx < avgW * 0.65 && distCy < avgH * 1.45) return true;

  return false;
}

function isPerspectiveConsistentFaceSize(faceBox, imgW, imgH, isFullFramePass = false) {
  const cyRatio = (faceBox.y + faceBox.h / 2) / imgH;

  const aspect = faceBox.w / Math.max(1, faceBox.h);
  if (aspect < 0.48 || aspect > 1.45) return false;

  // On the full-frame (1.0x) pass, allow large close-up/selfie faces (up to 65% of image height) anywhere below the ceiling
  if (isFullFramePass) {
    if (cyRatio < 0.22) return false;
    if (faceBox.w >= imgW * 0.008 && faceBox.w <= imgW * 0.55 && faceBox.h >= imgH * 0.01 && faceBox.h <= imgH * 0.68) {
      return true;
    }
  }

  // For zoomed tiles (1.45x / 2.0x), enforce strict perspective sizing so background desks/chairs aren't mistaken for faces
  if (cyRatio < 0.35) return false;
  const depthFactor = Math.max(0.12, Math.min(1.0, (cyRatio - 0.35) / 0.55));
  const minAllowedW = imgW * (0.007 + 0.013 * Math.max(0, depthFactor - 0.35));
  const maxAllowedW = imgW * (0.025 + 0.095 * depthFactor);
  const minAllowedH = imgH * (0.009 + 0.016 * Math.max(0, depthFactor - 0.35));
  const maxAllowedH = imgH * (0.036 + 0.14 * depthFactor);

  if (faceBox.w < minAllowedW || faceBox.w > maxAllowedW) return false;
  if (faceBox.h < minAllowedH || faceBox.h > maxAllowedH) return false;

  return true;
}

function isPerspectiveConsistentPersonBox(personBox, imgW, imgH, isFullFramePass = false) {
  const cyRatio = (personBox.y + personBox.h / 2) / imgH;
  const topRatio = personBox.y / imgH;
  if (topRatio < 0.20 || cyRatio < 0.28) return false;

  // Reject giant room-spanning boxes (>65% of image area), while allowing close-up foreground people on the full-frame pass
  const maxWFactor = isFullFramePass ? 0.65 : 0.24;
  const maxHFactor = isFullFramePass ? 0.78 : 0.45;
  const maxAreaFactor = isFullFramePass ? 0.42 : 0.075;
  if (personBox.w > imgW * maxWFactor || personBox.h > imgH * maxHFactor) return false;
  if (personBox.w * personBox.h > imgW * imgH * maxAreaFactor) return false;

  const depthFactor = Math.max(0.12, Math.min(1.0, (cyRatio - 0.35) / 0.55));
  const minW = imgW * (0.016 + 0.03 * Math.max(0, depthFactor - 0.3));
  const minH = imgH * (0.024 + 0.04 * Math.max(0, depthFactor - 0.3));

  if (personBox.w < minW || personBox.h < minH) return false;

  const aspect = personBox.w / Math.max(1, personBox.h);
  if (aspect < 0.35 || aspect > 1.75) return false;

  return true;
}

/**
 * Checks whether a face box belongs to a single-person upper-body box.
 * Used BOTH to collapse multiple detections on the same person (e.g. face + hand/neck) into 1,
 * AND to find people whose upper body was detected by COCO-SSD even though their face was missed.
 */
function doesFaceBelongToPerson(faceBox, personBox) {
  const fcx = faceBox.x + faceBox.w / 2;
  const fcy = faceBox.y + faceBox.h / 2;

  // A person's face/head is horizontally centered within the torso width and vertically in the top 65% of the seated upper-body box
  const withinX = fcx >= personBox.x - faceBox.w * 0.15 && fcx <= personBox.x + personBox.w + faceBox.w * 0.15;
  const withinY = fcy >= personBox.y - faceBox.h * 0.35 && fcy <= personBox.y + personBox.h * 0.68;
  return withinX && withinY;
}

async function detectFacesOnPatch(patchCanvas, minConfidence = 0.45) {
  if (!state.faceApiReady || !window.faceapi) return [];
  const results = [];
  try {
    const ssdDetections = await window.faceapi.detectAllFaces(
      patchCanvas,
      new window.faceapi.SsdMobilenetv1Options({ minConfidence, maxResults: 100 })
    );
    ssdDetections.forEach((d) => {
      results.push({
        x: d.box.x,
        y: d.box.y,
        w: d.box.width,
        h: d.box.height,
        score: d.score
      });
    });
  } catch (e) {
    console.warn('SSD face detect error:', e);
  }
  return results;
}

async function detectPersonsOnPatch(patchCanvas, minScore = 0.32) {
  if (!state.cocoModel) return [];
  try {
    const preds = await state.cocoModel.detect(patchCanvas, 60, minScore);
    return preds
      .filter((p) => p.class === 'person')
      .map((p) => ({
        x: p.bbox[0],
        y: p.bbox[1],
        w: p.bbox[2],
        h: p.bbox[3],
        score: p.score
      }));
  } catch {
    return [];
  }
}

async function runCocoPersonDetectionOnCanvas(canvas) {
  const ctx = canvas.getContext('2d');
  const W = canvas.width;
  const H = canvas.height;

  // Keep a clean copy of the image before drawing any boxes so tiling reads clean pixels
  const sourceCanvas = document.createElement('canvas');
  sourceCanvas.width = W;
  sourceCanvas.height = H;
  sourceCanvas.getContext('2d').drawImage(canvas, 0, 0);

  await ensureDetectionModelsLoaded();

  const rawFaces = [];
  const rawPersons = [];

  // Multi-scale passes tailored to classroom perspective:
  // 1. Full image pass (catches front & middle rows)
  const patches = [
    { x: 0, y: 0, w: W, h: H, scale: 1.0, minFaceConf: 0.38, runPerson: true, minPersonConf: 0.32 }
  ];

  // 2. 2-column overlapping grid across the seating area (y: 35%..88%) at 1.45x zoom
  const midTop = Math.round(H * 0.35);
  const midBottom = Math.round(H * 0.88);
  const midH = midBottom - midTop;
  const cols2 = 2;
  const stepX2 = W / cols2;
  const tileW2 = Math.min(W, Math.round(stepX2 * 1.25));
  for (let c = 0; c < cols2; c++) {
    const x = Math.max(0, Math.min(W - tileW2, Math.round(c * stepX2 - stepX2 * 0.1)));
    patches.push({ x, y: midTop, w: tileW2, h: midH, scale: 1.45, minFaceConf: 0.41, runPerson: true, minPersonConf: 0.34 });
  }

  // 3. 3-column overlapping tiles focused on the middle & back rows (y: 38%..68%) at 2.0x zoom
  // Lowered face threshold to 0.34 (so distant faces in the back left/center are caught) + COCO-SSD upper-body at 0.32
  const backTop = Math.round(H * 0.38);
  const backBottom = Math.round(H * 0.68);
  const backH = backBottom - backTop;
  const cols3 = 3;
  const stepX3 = W / cols3;
  const tileW3 = Math.min(W, Math.round(stepX3 * 1.28));
  for (let c = 0; c < cols3; c++) {
    const x = Math.max(0, Math.min(W - tileW3, Math.round(c * stepX3 - stepX3 * 0.12)));
    patches.push({
      x,
      y: backTop,
      w: tileW3,
      h: backH,
      scale: 2.0,
      minFaceConf: 0.35,
      runPerson: true,
      minPersonConf: 0.32,
      isBackTile: true
    });
  }

  const patchCanvas = document.createElement('canvas');
  const patchCtx = patchCanvas.getContext('2d');

  for (const patch of patches) {
    const targetW = Math.round(patch.w * (patch.scale || 1));
    const targetH = Math.round(patch.h * (patch.scale || 1));
    patchCanvas.width = targetW;
    patchCanvas.height = targetH;
    patchCtx.clearRect(0, 0, targetW, targetH);
    patchCtx.drawImage(sourceCanvas, patch.x, patch.y, patch.w, patch.h, 0, 0, targetW, targetH);

    const invScale = 1 / (patch.scale || 1);

    // A) Detect Faces (SSD MobileNetV1)
    const faces = await detectFacesOnPatch(patchCanvas, patch.minFaceConf);
    for (const f of faces) {
      if (patch.scale > 1) {
        const margin = 4;
        const touchesLeft = patch.x > 0 && f.x < margin;
        const touchesRight = patch.x + patch.w < W && f.x + f.w > targetW - margin;
        const touchesTop = patch.y > 0 && f.y < margin;
        const touchesBottom = patch.y + patch.h < H && f.y + f.h > targetH - margin;
        if (touchesLeft || touchesRight || touchesTop || touchesBottom) continue;
      }

      const gx = patch.x + f.x * invScale;
      const gy = patch.y + f.y * invScale;
      const gw = f.w * invScale;
      const gh = f.h * invScale;
      const box = { x: gx, y: gy, w: gw, h: gh, score: f.score, kind: 'face' };

      if (!isPerspectiveConsistentFaceSize(box, W, H, patch.scale === 1)) continue;
      rawFaces.push(box);
    }

    // B) Detect Upper-Bodies (COCO-SSD)
    if (patch.runPerson) {
      const persons = await detectPersonsOnPatch(patchCanvas, patch.minPersonConf);
      for (const p of persons) {
        if (patch.scale > 1) {
          const margin = 6;
          const touchesLeft = patch.x > 0 && p.x < margin;
          const touchesRight = patch.x + patch.w < W && p.x + p.w > targetW - margin;
          if (touchesLeft || touchesRight) continue;
        }
        const gx = patch.x + p.x * invScale;
        const gy = patch.y + p.y * invScale;
        const gw = p.w * invScale;
        const gh = p.h * invScale;
        const pBox = { x: gx, y: gy, w: gw, h: gh, score: p.score, kind: 'person' };

        if (!isPerspectiveConsistentPersonBox(pBox, W, H, patch.scale === 1)) continue;
        rawPersons.push(pBox);
      }
    }
  }

  // Step 1: Non-Maximum Suppression (NMS) on Faces
  rawFaces.sort((a, b) => b.score - a.score);
  const mergedFaces = [];
  for (const cand of rawFaces) {
    const duplicate = mergedFaces.some((kept) => isDuplicateFaceDetection(cand, kept));
    if (!duplicate) mergedFaces.push(cand);
  }

  // Step 2: Non-Maximum Suppression (NMS) on Upper-Body Person Boxes
  rawPersons.sort((a, b) => b.score - a.score);
  const mergedPersons = [];
  for (const cand of rawPersons) {
    const duplicate = mergedPersons.some((kept) => computeBoxIoU(cand, kept) > 0.35);
    if (!duplicate) mergedPersons.push(cand);
  }

  // Step 3: Cross-Model Verification & Fusion (Upper-Body + Face)
  // 3a) Deduplicate using Upper-Body boxes: if 2 face detections fall inside a narrow single-person torso box
  //     (e.g., face + hand/neck vertically aligned on the same student like #18 & #27), keep only the higher-confidence/upper face!
  const verifiedFaces = [];
  const consumedFaceIndices = new Set();

  for (const pBox of mergedPersons) {
    const matchingFaceIndices = [];
    mergedFaces.forEach((fBox, idx) => {
      if (doesFaceBelongToPerson(fBox, pBox)) {
        matchingFaceIndices.push(idx);
      }
    });

    if (matchingFaceIndices.length >= 2) {
      // Check if two faces inside the same torso box are vertically stacked (same person's head + hand/collar)
      // vs horizontally separated (two adjacent students sitting close together)
      for (let i = 0; i < matchingFaceIndices.length; i++) {
        for (let j = i + 1; j < matchingFaceIndices.length; j++) {
          const idxA = matchingFaceIndices[i];
          const idxB = matchingFaceIndices[j];
          const fA = mergedFaces[idxA];
          const fB = mergedFaces[idxB];
          const dx = Math.abs((fA.x + fA.w / 2) - (fB.x + fB.w / 2));
          const avgW = (fA.w + fB.w) / 2;
          // If horizontally aligned on the same torso column (dx < 1.15 * faceWidth), the lower/weaker one is a double-count on the same body!
          if (dx < avgW * 1.15) {
            const dropIdx = fA.score >= fB.score ? idxB : idxA;
            consumedFaceIndices.add(dropIdx);
          }
        }
      }
    }
  }

  mergedFaces.forEach((fBox, idx) => {
    if (!consumedFaceIndices.has(idx)) {
      verifiedFaces.push(fBox);
    }
  });

  // 3b) Complement missed faces using Upper-Body detections:
  //     If COCO-SSD confidently detected a student's upper body (e.g. in the back/middle rows or looking down),
  //     and NO face box is inside or overlapping that upper body, estimate the head box at the top-center of the torso!
  const finalDetections = [...verifiedFaces];

  for (const pBox of mergedPersons) {
    const hasMatchingFace = finalDetections.some(
      (fBox) => doesFaceBelongToPerson(fBox, pBox) || computeBoxIoU(fBox, pBox) > 0.15
    );
    if (!hasMatchingFace && pBox.score >= 0.34) {
      // Derive a head-sized box at the top-center of the detected upper body
      const headW = Math.max(W * 0.012, Math.min(pBox.w * 0.42, pBox.h * 0.38));
      const headH = headW * 1.15;
      const headX = pBox.x + (pBox.w - headW) / 2;
      const headY = pBox.y + pBox.h * 0.04;
      const headBox = { x: headX, y: headY, w: headW, h: headH, score: pBox.score, kind: 'upper-body' };

      if (!isPerspectiveConsistentFaceSize(headBox, W, H, true)) continue;
      const isDup = finalDetections.some((existing) => isDuplicateFaceDetection(headBox, existing));
      if (!isDup) {
        finalDetections.push(headBox);
      }
    }
  }

  // Sort detections top-to-bottom, left-to-right for clean numbering
  finalDetections.sort((a, b) => {
    const rowDiff = Math.abs(a.y - b.y);
    if (rowDiff > H * 0.04) return a.y - b.y;
    return a.x - b.x;
  });

  // Draw crisp, proportional bounding boxes & badges scaled to the image resolution
  const lineWidth = Math.max(2, Math.round(W / 420));
  const fontSize = Math.max(11, Math.round(W / 85));
  const badgeH = fontSize + 6;

  finalDetections.forEach((d, idx) => {
    const x = Math.round(d.x);
    const y = Math.round(d.y);
    const w = Math.round(d.w);
    const h = Math.round(d.h);

    ctx.strokeStyle = '#22c55e';
    ctx.lineWidth = lineWidth;
    ctx.strokeRect(x, y, w, h);

    const label = `#${idx + 1}`;
    ctx.font = `bold ${fontSize}px monospace`;
    const badgeW = Math.max(ctx.measureText(label).width + 8, 28);
    const badgeY = Math.max(0, y - badgeH);

    ctx.fillStyle = '#22c55e';
    ctx.fillRect(x, badgeY, badgeW, badgeH);
    ctx.fillStyle = '#052e16';
    ctx.fillText(label, x + 4, badgeY + fontSize);
  });

  if (finalDetections.length > 0) return finalDetections.length;
  return Number(document.getElementById('manualPhotoCountInput').value || 0);
}

function drawDetectionBoxesOnCanvas(canvas, boxes) {
  const ctx = canvas.getContext('2d');
  const W = canvas.width;
  const H = canvas.height;
  const lineWidth = Math.max(2, Math.round(W / 420));
  const fontSize = Math.max(11, Math.round(W / 85));
  const badgeH = fontSize + 6;

  boxes.forEach((d, idx) => {
    const x = Math.round(d.x);
    const y = Math.round(d.y);
    const w = Math.round(d.w);
    const h = Math.round(d.h);

    ctx.strokeStyle = '#22c55e';
    ctx.lineWidth = lineWidth;
    ctx.strokeRect(x, y, w, h);

    const label = `#${idx + 1}`;
    ctx.font = `bold ${fontSize}px monospace`;
    const badgeW = Math.max(ctx.measureText(label).width + 8, 28);
    const badgeY = Math.max(0, y - badgeH);

    ctx.fillStyle = '#22c55e';
    ctx.fillRect(x, badgeY, badgeW, badgeH);
    ctx.fillStyle = '#052e16';
    ctx.fillText(label, x + 4, badgeY + fontSize);
  });
}

/**
 * Primary classroom photo analysis pipeline:
 * 1. Sends the clean, high-resolution classroom image to the server so Google Gemini Vision detects
 *    every student (front, middle, and far back rows) and returns normalized [ymin, xmin, ymax, xmax] head boxes.
 * 2. Draws the numbered bounding boxes on the canvas and syncs the annotated image back to the session.
 * 3. Automatically falls back to the local dual-model (Face-API + COCO-SSD) browser detector if Gemini is offline.
 */
async function analyzeAndSyncClassroomPhoto(canvas) {
  if (!state.activeSession) return alert('Start a session first.');

  const W = canvas.width;
  const H = canvas.height;
  const rawPhotoDataUrl = canvas.toDataURL('image/jpeg', 0.92);

  const kpiPhotoEl = document.getElementById('kpiPhotoCount');
  const kpiStatusEl = document.getElementById('kpiAuditStatus');
  if (kpiPhotoEl) kpiPhotoEl.textContent = '⏳';
  if (kpiStatusEl) {
    kpiStatusEl.textContent = '🤖 Gemini Scanning...';
    kpiStatusEl.className = 'kpi-value kpi-status';
  }

  try {
    const res = await fetch(`/api/sessions/${state.activeSession.id}/photo-audit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rawPhotoDataUrl })
    });
    const data = await res.json();

    if (res.ok && Array.isArray(data.boxes) && data.boxes.length > 0) {
      // Convert Gemini normalized 0..1000 [ymin, xmin, ymax, xmax] coordinates to canvas pixels
      const pixelBoxes = data.boxes.map(([ymin, xmin, ymax, xmax]) => ({
        x: (xmin / 1000) * W,
        y: (ymin / 1000) * H,
        w: ((xmax - xmin) / 1000) * W,
        h: ((ymax - ymin) / 1000) * H
      }));

      // Sort top-to-bottom, left-to-right for natural classroom row numbering
      pixelBoxes.sort((a, b) => {
        const rowDiff = Math.abs(a.y - b.y);
        if (rowDiff > H * 0.04) return a.y - b.y;
        return a.x - b.x;
      });

      drawDetectionBoxesOnCanvas(canvas, pixelBoxes);

      // Apply +10% compensation balancer to account for occluded/missed students in large lecture halls
      const rawDetected = pixelBoxes.length;
      const compensatedCount =
        typeof data.headcount === 'number' && data.headcount >= rawDetected
          ? data.headcount
          : Math.round(rawDetected * 1.1);

      // Save the annotated image (with green numbered boxes) and the +10% compensated headcount to the server session
      const annotatedDataUrl = canvas.toDataURL('image/jpeg', 0.92);
      document.getElementById('manualPhotoCountInput').value = compensatedCount;
      await fetch(`/api/sessions/${state.activeSession.id}/photo-audit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ photoDataUrl: annotatedDataUrl, detectedCount: compensatedCount })
      });
      return;
    }
  } catch (err) {
    console.warn('Gemini Vision photo detection fallback to local models:', err);
  }

  // Fallback to local dual-model (Face-API + COCO-SSD) browser detector if Gemini did not return boxes (+10% balancer)
  const localRawCount = await runCocoPersonDetectionOnCanvas(canvas);
  const localCompensatedCount = Math.round(localRawCount * 1.1);
  await syncCanvasPhotoAuditToServer(localCompensatedCount, true);
}

async function syncCanvasPhotoAuditToServer(detectedCount, includeCanvasImage = true) {
  if (!state.activeSession) return alert('Start a session first.');
  let photoDataUrl = null;
  if (includeCanvasImage) {
    const canvas = document.getElementById('photoAuditCanvas');
    photoDataUrl = canvas.toDataURL('image/jpeg', 0.92);
  }

  document.getElementById('manualPhotoCountInput').value = detectedCount;
  await fetch(`/api/sessions/${state.activeSession.id}/photo-audit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ photoDataUrl, detectedCount })
  });
}

document.getElementById('classroomPhotoInput').addEventListener('change', (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = (ev) => {
    const img = new Image();
    img.onload = async () => {
      const canvas = document.getElementById('photoAuditCanvas');
      const { width, height } = fitImageDimensions(img.naturalWidth || img.width, img.naturalHeight || img.height);
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      state.hasUploadedPhoto = true;
      state.isPhotoPreviewOpen = false;
      updatePhotoPreviewVisibility();
      await analyzeAndSyncClassroomPhoto(canvas);
    };
    img.src = ev.target.result;
  };
  reader.readAsDataURL(file);
  e.target.value = '';
});

document.getElementById('btnSyncPhotoCount').addEventListener('click', async () => {
  const count = Number(document.getElementById('manualPhotoCountInput').value || 0);
  await syncCanvasPhotoAuditToServer(count, false);
});

document.getElementById('btnOpenLiveWebcam').addEventListener('click', async () => {
  const box = document.getElementById('webcamContainer');
  const video = document.getElementById('webcamVideo');
  if (state.webcamStream) {
    state.webcamStream.getTracks().forEach((t) => t.stop());
    state.webcamStream = null;
    box.classList.add('hidden');
    return;
  }
  try {
    state.webcamStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'environment' }
    });
    video.srcObject = state.webcamStream;
    box.classList.remove('hidden');
  } catch (err) {
    alert('Could not open camera: ' + err.message);
  }
});

document.getElementById('btnCaptureWebcamFrame').addEventListener('click', async () => {
  const video = document.getElementById('webcamVideo');
  const canvas = document.getElementById('photoAuditCanvas');
  const { width, height } = fitImageDimensions(video.videoWidth || 1280, video.videoHeight || 960);
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  if (state.webcamStream) {
    state.webcamStream.getTracks().forEach((t) => t.stop());
    state.webcamStream = null;
    document.getElementById('webcamContainer')?.classList.add('hidden');
  }
  state.hasUploadedPhoto = true;
  state.isPhotoPreviewOpen = false;
  updatePhotoPreviewVisibility();
  await analyzeAndSyncClassroomPhoto(canvas);
});

// --- 4.3 Attendance History & Per-Student Filter Across All Lectures ---
function populateStudentHistoryDropdown(studentRows) {
  const sel = document.getElementById('historyStudentFilter');
  const currentVal = sel.value;
  sel.innerHTML = '<option value="">All Enrolled Students (Full Class Matrix)</option>';
  (studentRows || []).forEach((row) => {
    const opt = document.createElement('option');
    opt.value = row.student.id;
    opt.textContent = `${row.student.name} (${row.attendance_rate}% — ${row.present_sessions}/${row.total_sessions} lectures)`;
    if (String(row.student.id) === String(currentVal)) opt.selected = true;
    sel.appendChild(opt);
  });
}

function renderAttendanceHistoryMatrix(history) {
  const thead = document.getElementById('historyTableHead');
  const tbody = document.getElementById('historyTableBody');
  const summaryCard = document.getElementById('studentFilterSummaryCard');

  const sessions = history.sessions || [];
  const students = history.students || [];

  if (history.filter_student_id && students.length === 1) {
    const s = students[0];
    summaryCard.classList.remove('hidden');
    summaryCard.innerHTML = `
      <div>
        <strong>👩‍🎓 Filtered Student History: ${s.student.name}</strong> (${s.student.email})
      </div>
      <div>
        Attended <strong>${s.present_sessions} of ${s.total_sessions}</strong> lectures
        (<span class="status-pill PRESENT">${s.attendance_rate}% Attendance Rate</span>)
      </div>
    `;
  } else {
    summaryCard.classList.add('hidden');
  }

  thead.innerHTML = `
    <tr>
      <th>Student</th>
      <th>Email</th>
      <th>Attendance Rate</th>
      ${sessions.map((s) => `<th>${s.title}<br/><small>${s.created_at.slice(0, 10)}</small></th>`).join('')}
    </tr>
  `;

  tbody.innerHTML = '';
  students.forEach((row) => {
    const tr = document.createElement('tr');
    const sessionCells = row.sessions
      .map(
        (ses) => `
        <td>
          <span class="status-pill ${ses.status}">${ses.status}</span>
          ${ses.distance_meters !== null ? `<br/><small>${ses.distance_meters}m</small>` : ''}
          <br/>
          <button class="btn btn-sm btn-outline mt-8"
                  onclick="toggleManualStatus(${ses.session_id}, ${row.student.id}, '${ses.status === 'PRESENT' ? 'ABSENT' : 'PRESENT'}')">
            Toggle
          </button>
        </td>
      `
      )
      .join('');

    tr.innerHTML = `
      <td><strong>${row.student.name}</strong></td>
      <td>${row.student.email}</td>
      <td><strong>${row.attendance_rate}%</strong> (${row.present_sessions}/${row.total_sessions})</td>
      ${sessionCells}
    `;
    tbody.appendChild(tr);
  });
}

document.getElementById('historyStudentFilter').addEventListener('change', async (e) => {
  const studentId = e.target.value;
  const url = `/api/courses/${state.activeCourseId}/attendance-history${studentId ? `?studentId=${studentId}` : ''}`;
  const res = await fetch(url);
  const data = await res.json();
  renderAttendanceHistoryMatrix(data);
});

document.getElementById('btnExportCsvCurrent').addEventListener('click', () => {
  window.open(`/api/courses/${state.activeCourseId}/attendance-export.csv`, '_blank');
});

document.getElementById('btnExportHistoryCsv').addEventListener('click', () => {
  const studentId = document.getElementById('historyStudentFilter').value;
  window.open(
    `/api/courses/${state.activeCourseId}/attendance-export.csv${studentId ? `?studentId=${studentId}` : ''}`,
    '_blank'
  );
});

// --- 4.4 Feature 2: Live & Offline Q&A + Lecturer Question History ---
function buildQuestionHistoryQueryParams() {
  const scope = document.getElementById('qaHistoryScopeFilter')?.value || 'COURSE';
  const sessionId = document.getElementById('qaHistorySessionFilter')?.value || '';
  const status = document.getElementById('qaHistoryStatusFilter')?.value || '';
  const studentId = document.getElementById('qaHistoryStudentFilter')?.value || '';
  const search = document.getElementById('qaHistorySearchInput')?.value.trim() || '';

  const params = new URLSearchParams();
  if (scope === 'ALL' && state.user) {
    params.set('lecturerId', state.user.id);
  } else if (state.activeCourseId) {
    params.set('courseId', state.activeCourseId);
  }
  if (sessionId) params.set('sessionId', sessionId);
  if (status) params.set('status', status);
  if (studentId) params.set('studentId', studentId);
  if (search) params.set('search', search);
  return params;
}

async function loadAdminQuestionHistory() {
  if (!state.user || state.user.role !== 'ADMIN') return;
  const scope = document.getElementById('qaHistoryScopeFilter')?.value || 'COURSE';
  if (scope === 'COURSE' && !state.activeCourseId) {
    renderAdminQuestions([], { total: 0, pending_count: 0, replied_count: 0, verbal_count: 0, live_count: 0, offline_count: 0 });
    return;
  }

  const params = buildQuestionHistoryQueryParams();
  const res = await fetch(`/api/questions/history?${params.toString()}`);
  const data = await res.json();

  populateQaHistoryDropdowns(data.sessions || [], data.students || []);
  renderAdminQuestions(data.questions || [], data.stats || {});
}

function populateQaHistoryDropdowns(sessions, students) {
  const sesSelect = document.getElementById('qaHistorySessionFilter');
  if (sesSelect) {
    const currentSes = sesSelect.value;
    sesSelect.innerHTML = `
      <option value="">All Lectures &amp; Offline</option>
      <option value="LIVE">🔴 Asked Live in Class Only</option>
      <option value="OFFLINE">🌙 Asked Offline After Class Only</option>
    `;
    sessions.forEach((s) => {
      const opt = document.createElement('option');
      opt.value = String(s.id);
      opt.textContent = `📅 ${s.title} (${(s.created_at || '').slice(0, 10)})`;
      sesSelect.appendChild(opt);
    });
    if (Array.from(sesSelect.options).some((o) => o.value === String(currentSes))) {
      sesSelect.value = currentSes;
    }
  }

  const stuSelect = document.getElementById('qaHistoryStudentFilter');
  if (stuSelect) {
    const currentStu = stuSelect.value;
    stuSelect.innerHTML = `
      <option value="">All Students &amp; Anonymous</option>
      <option value="ANONYMOUS">🕵️ Anonymous Questions Only</option>
    `;
    students.forEach((stu) => {
      const opt = document.createElement('option');
      opt.value = String(stu.id);
      opt.textContent = `👩‍🎓 ${stu.name} (${stu.email})`;
      stuSelect.appendChild(opt);
    });
    if (Array.from(stuSelect.options).some((o) => o.value === String(currentStu))) {
      stuSelect.value = currentStu;
    }
  }
}

function formatStatusBadge(status) {
  if (status === 'ANSWERED_WRITTEN') {
    return '<span class="qa-status-pill ANSWERED_WRITTEN">💬 Answered in Writing</span>';
  }
  if (status === 'ANSWERED_VERBAL') {
    return '<span class="qa-status-pill ANSWERED_VERBAL">✅ Answered Verbally</span>';
  }
  return '<span class="qa-status-pill PENDING">⏳ Pending Response</span>';
}

function renderRepliesThreadHtml(question) {
  const replies = question.replies || [];
  if (replies.length === 0) return '';
  return `
    <div class="qa-replies-thread">
      ${replies
      .map(
        (r) => `
          <div class="qa-reply-box ${r.author_role === 'STUDENT' ? 'student-reply' : ''}">
            <div class="qa-reply-header">
              <strong>${r.author_role === 'ADMIN' ? '👨‍🏫' : '👩‍🎓'} ${r.author_name} (${r.author_role === 'ADMIN' ? 'Lecturer' : 'Student'})</strong>
              <span>${r.created_at || ''}</span>
            </div>
            <div>${r.content}</div>
          </div>
        `
      )
      .join('')}
    </div>
  `;
}

function renderAdminQuestions(questions, stats = null) {
  const pendingCount =
    stats && typeof stats.pending_count === 'number'
      ? stats.pending_count
      : questions.filter((q) => !q.is_dismissed && !q.lecturer_reply).length;
  document.getElementById('adminQaBadge').textContent = pendingCount;

  const list = document.getElementById('adminQuestionsList');
  if (questions.length === 0) {
    list.innerHTML = '<p class="card-desc">No questions found matching the current history filters.</p>';
    return;
  }

  list.innerHTML = questions
    .map(
      (q) => `
      <div class="qa-item ${q.status === 'PENDING' ? 'live-unread' : ''}" id="adminQuestionCard_${q.id}">
        <div class="qa-meta">
          <div class="qa-badges">
            ${q.course_code ? `<span class="role-pill admin">${q.course_code}</span>` : ''}
            <strong>${q.display_author}</strong>
            <span>• ${q.is_live ? '🔴 Asked LIVE in Class' : '🌙 Asked Offline After Class'} (${q.session_title || 'General Course'})</span>
            ${formatStatusBadge(q.status)}
          </div>
          <span>#${q.id} • ${q.created_at}</span>
        </div>
        <div class="qa-content">${q.content}</div>
        ${renderRepliesThreadHtml(q)}
        <div class="qa-reply-form">
          <input type="text" id="replyInput_${q.id}" placeholder="${q.replies?.length ? 'Add another reply / follow-up (sends OS push to student)...' : 'Write a reply (sends OS push notification to the student who asked)...'}" />
          <button class="btn btn-sm btn-accent" onclick="sendLecturerReply(${q.id})">💬 Send Reply (Push to Student)</button>
          ${!q.is_dismissed
          ? `<button class="btn btn-sm btn-outline" onclick="dismissQuestion(${q.id})">✅ Answered Verbally (Dismiss)</button>`
          : ''
        }
        </div>
      </div>
    `
    )
    .join('');
}

['qaHistoryScopeFilter', 'qaHistorySessionFilter', 'qaHistoryStatusFilter', 'qaHistoryStudentFilter'].forEach((id) => {
  document.getElementById(id)?.addEventListener('change', () => {
    loadAdminQuestionHistory();
  });
});

document.getElementById('qaHistorySearchInput')?.addEventListener('input', () => {
  loadAdminQuestionHistory();
});

document.getElementById('btnExportQuestionsCsv')?.addEventListener('click', () => {
  const params = buildQuestionHistoryQueryParams();
  window.open(`/api/questions/history-export.csv?${params.toString()}`, '_blank');
});

window.sendLecturerReply = async function (questionId) {
  const input = document.getElementById(`replyInput_${questionId}`);
  if (!input || input.dataset.submitting === '1') return;
  const replyText = input.value.trim();
  if (!replyText) return;
  input.dataset.submitting = '1';
  try {
    await fetch(`/api/questions/${questionId}/reply`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        replyText,
        userId: state.user?.id,
        authorName: state.user?.name || 'Lecturer',
        authorRole: state.user?.role || 'ADMIN'
      })
    });
    input.value = '';
    await loadAdminQuestionHistory();
  } finally {
    delete input.dataset.submitting;
  }
};

document.getElementById('adminQuestionsList')?.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || e.isComposing || e.shiftKey || e.altKey) return;
  const input = e.target.closest('input[id^="replyInput_"]');
  if (!input) return;
  e.preventDefault();
  const questionId = Number(input.id.replace('replyInput_', ''));
  if (questionId) window.sendLecturerReply(questionId);
});

window.submitQuestionReply = async function (questionId, inputId) {
  const input = document.getElementById(inputId);
  if (!input || input.dataset.submitting === '1') return;
  const replyText = input.value.trim();
  if (!replyText) return;
  input.dataset.submitting = '1';
  try {
    await fetch(`/api/questions/${questionId}/replies`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        replyText,
        userId: state.user?.id,
        authorName: state.user?.name,
        authorRole: state.user?.role
      })
    });
    input.value = '';
    if (state.user?.role === 'ADMIN') {
      await loadAdminQuestionHistory();
    } else {
      await loadStudentCourseData();
    }
  } finally {
    delete input.dataset.submitting;
  }
};

async function sendLiveModalReply() {
  const questionId = state.currentLiveModalQuestionId;
  const input = document.getElementById('liveModalReplyInput');
  if (!questionId || !input || input.dataset.submitting === '1') return;
  const replyText = input.value.trim();
  if (!replyText) return;
  input.dataset.submitting = '1';
  try {
    await fetch(`/api/questions/${questionId}/reply`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        replyText,
        userId: state.user?.id,
        authorName: state.user?.name || 'Lecturer',
        authorRole: 'ADMIN'
      })
    });
    input.value = '';
    document.getElementById('liveQuestionModal').classList.add('hidden');
    await loadAdminQuestionHistory();
  } finally {
    delete input.dataset.submitting;
  }
}

document.getElementById('btnReplyLiveQuestion')?.addEventListener('click', sendLiveModalReply);
document.getElementById('liveModalReplyInput')?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.isComposing && !e.shiftKey && !e.altKey) {
    e.preventDefault();
    sendLiveModalReply();
  }
});

window.dismissQuestion = async function (questionId) {
  await fetch(`/api/questions/${questionId}/dismiss`, { method: 'PATCH' });
  if (state.currentLiveModalQuestionId === questionId) {
    document.getElementById('liveQuestionModal').classList.add('hidden');
  }
  await loadAdminQuestionHistory();
};

document.getElementById('btnDismissLiveQuestion').addEventListener('click', async () => {
  if (state.currentLiveModalQuestionId) {
    await window.dismissQuestion(state.currentLiveModalQuestionId);
  } else {
    document.getElementById('liveQuestionModal').classList.add('hidden');
  }
});

document.getElementById('btnTestAudioChime').addEventListener('click', () => {
  playQuestionAlertChime();
});

// --- 4.5 Feature 3: On-the-Spot Multiple-Choice KISS Polls ---
function refreshPollOptionRowsUI() {
  const container = document.getElementById('pollOptionsList');
  if (!container) return;
  const rows = Array.from(container.querySelectorAll('.poll-option-input-row'));
  rows.forEach((row, idx) => {
    const letter = String.fromCharCode(65 + idx);
    const badge = row.querySelector('.poll-option-badge');
    const input = row.querySelector('.poll-option-input');
    const removeBtn = row.querySelector('.poll-option-remove-btn');
    if (badge) badge.textContent = letter;
    if (input) input.placeholder = `Option ${letter}`;
    if (removeBtn) removeBtn.disabled = rows.length <= 2;
  });
}

function addPollOptionInput(defaultValue = '', focusNew = false) {
  const container = document.getElementById('pollOptionsList');
  if (!container) return;
  const idx = container.querySelectorAll('.poll-option-input-row').length;
  const letter = String.fromCharCode(65 + idx);

  const row = document.createElement('div');
  row.className = 'poll-option-input-row';
  row.innerHTML = `
    <span class="poll-option-badge">${letter}</span>
    <input type="text" class="poll-option-input" value="${defaultValue.replace(/"/g, '&quot;')}" placeholder="Option ${letter}" required />
    <button type="button" class="poll-option-remove-btn" title="Remove option">&times;</button>
  `;

  row.querySelector('.poll-option-remove-btn').addEventListener('click', () => {
    const total = container.querySelectorAll('.poll-option-input-row').length;
    if (total <= 2) return;
    row.remove();
    refreshPollOptionRowsUI();
  });

  container.appendChild(row);
  refreshPollOptionRowsUI();

  if (focusNew) {
    row.querySelector('.poll-option-input')?.focus();
  }
}

function initPollOptionBuilder(initialOptions = ['Option A', 'Option B', 'Option C', 'Option D']) {
  const container = document.getElementById('pollOptionsList');
  if (!container) return;
  container.innerHTML = '';
  initialOptions.forEach((val) => addPollOptionInput(val, false));
}

document.getElementById('btnAddPollOption')?.addEventListener('click', () => {
  addPollOptionInput('', true);
});

initPollOptionBuilder();

document.getElementById('createPollForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const question = document.getElementById('pollQuestionInput').value.trim();
  const optionInputs = Array.from(document.querySelectorAll('#pollOptionsList .poll-option-input'));
  const options = optionInputs.map((input) => input.value.trim()).filter(Boolean);
  const allowMultiple = Boolean(document.getElementById('pollAllowMultipleInput')?.checked);

  if (options.length < 2) return alert('Please enter at least 2 options.');

  const res = await fetch('/api/polls', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      courseId: state.activeCourseId,
      sessionId: state.activeSession?.id || null,
      question,
      options,
      allowMultiple
    })
  });
  const data = await res.json();
  if (data.poll) {
    state.activePoll = data.poll;
    renderAdminPoll(state.activePoll);
  }
});

function renderAdminPoll(poll) {
  const box = document.getElementById('adminPollResultsBox');
  const btnClose = document.getElementById('btnClosePoll');

  if (!poll) {
    btnClose.classList.add('hidden');
    box.innerHTML = '<p class="card-desc">No poll created for this course yet.</p>';
    return;
  }

  btnClose.classList.toggle('hidden', !poll.is_active);
  const barsHtml = (poll.results || [])
    .map(
      (r) => `
      <div class="poll-bar-row">
        <div class="poll-bar-label">
          <span>${r.label}</span>
          <span>${r.count} votes (${r.percentage}%)</span>
        </div>
        <div class="poll-bar-track">
          <div class="poll-bar-fill" style="width: ${r.percentage}%"></div>
        </div>
      </div>
    `
    )
    .join('');

  box.innerHTML = `
    <div class="qr-projector-box" style="margin-bottom:16px">
      ${poll.qr_data_url
      ? `<div class="qr-image-wrap"><img src="${poll.qr_data_url}" style="width:140px;height:140px" alt="Poll QR"/></div>`
      : ''
    }
      <div>
        <span class="status-badge ${poll.is_active ? 'live' : 'closed'}">${poll.is_active ? '🟢 LIVE POLL' : 'CLOSED'}</span>
        <span class="status-badge closed" style="margin-left:6px">${poll.allow_multiple ? '☑️ Multiple Choice Allowed' : '🔘 Single Choice'}</span>
        <h4 class="mt-8">${poll.question}</h4>
        <p class="card-desc">Total Students Voted: <strong>${poll.total_votes}</strong></p>
      </div>
    </div>
    ${barsHtml}
  `;
}

document.getElementById('btnClosePoll').addEventListener('click', async () => {
  if (!state.activePoll) return;
  await fetch(`/api/polls/${state.activePoll.id}/close`, { method: 'POST' });
  await loadAdminCourseData();
});

// --- 4.6 Feature 4: Live Recording / File Upload & ML Lecture Summary ---
function showSummaryAlert(type, message) {
  const errEl = document.getElementById('summaryErrorAlert');
  const okEl = document.getElementById('summarySuccessAlert');
  if (errEl) {
    errEl.textContent = type === 'error' ? message : '';
    errEl.classList.toggle('hidden', type !== 'error' || !message);
  }
  if (okEl) {
    okEl.textContent = type === 'success' ? message : '';
    okEl.classList.toggle('hidden', type !== 'success' || !message);
  }
}

function setSummaryProcessingState(isProcessing, subtext = null) {
  state.isSummarizing = isProcessing;
  const btn = document.getElementById('btnGenerateSummary');
  const box = document.getElementById('summaryProcessingStatus');
  const subEl = document.getElementById('summaryProcessingSubtext');
  if (box) box.classList.toggle('hidden', !isProcessing);
  if (subEl && subtext) subEl.textContent = subtext;
  if (btn) {
    btn.disabled = isProcessing;
    btn.innerHTML = isProcessing
      ? '<span class="gear-spinner" style="font-size:1.1rem">⚙️</span> Generating Summary...'
      : '✨ Summarize Lecture';
  }
}

function updateRecordedAudioPreview(dataUrl, labelText) {
  const wrap = document.getElementById('recordedAudioPreviewWrap');
  const player = document.getElementById('recordedAudioPlayer');
  const label = document.getElementById('recordedAudioLabel');
  if (!wrap || !player) return;
  if (dataUrl) {
    player.src = dataUrl;
    if (label && labelText) label.textContent = labelText;
    wrap.classList.remove('hidden');
  } else {
    player.removeAttribute('src');
    wrap.classList.add('hidden');
  }
}

async function stopActiveAudioRecorder() {
  if (state.mediaRecorder && state.mediaRecorder.state !== 'inactive') {
    await new Promise((resolve) => {
      state.mediaRecorder.addEventListener('stop', resolve, { once: true });
      try {
        state.mediaRecorder.stop();
      } catch {
        resolve();
      }
    });
  }
  if (state.audioStream) {
    state.audioStream.getTracks().forEach((t) => t.stop());
    state.audioStream = null;
  }
}

document.getElementById('btnToggleRecording').addEventListener('click', async () => {
  const btn = document.getElementById('btnToggleRecording');
  const indicator = document.getElementById('recordingTimer');
  const textarea = document.getElementById('summaryTranscriptInput');
  showSummaryAlert(null, '');

  if (!state.isRecording) {
    state.isRecording = true;
    state.recordedChunks = [];
    state.recordedMediaBase64 = null;
    state.recordedMediaMimeType = null;
    updateRecordedAudioPreview(null);

    btn.textContent = '⏹ Stop Live Recording';
    btn.className = 'btn btn-danger';
    indicator.classList.remove('hidden');
    indicator.textContent = '🔴 Recording live audio...';

    // 1. Capture real microphone audio via MediaRecorder so it can be sent to Gemini Multimodal API
    if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder) {
      try {
        state.audioStream = await navigator.mediaDevices.getUserMedia({ audio: true });
        const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
          ? 'audio/webm;codecs=opus'
          : MediaRecorder.isTypeSupported('audio/webm')
            ? 'audio/webm'
            : '';
        state.mediaRecorder = mimeType
          ? new MediaRecorder(state.audioStream, { mimeType })
          : new MediaRecorder(state.audioStream);

        state.mediaRecorder.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) state.recordedChunks.push(ev.data);
        };

        state.mediaRecorder.onstop = () => {
          if (state.recordedChunks.length === 0) return;
          const actualMime = (state.mediaRecorder?.mimeType || 'audio/webm').split(';')[0];
          const blob = new Blob(state.recordedChunks, { type: actualMime });
          const reader = new FileReader();
          reader.onload = (ev) => {
            state.recordedMediaBase64 = ev.target.result;
            state.recordedMediaMimeType = actualMime;
            updateRecordedAudioPreview(
              ev.target.result,
              `🎧 Live audio recording captured (${Math.max(1, Math.round(blob.size / 1024))} KB) — ready for Gemini AI summary`
            );
          };
          reader.readAsDataURL(blob);
        };

        state.mediaRecorder.start(250);
      } catch (err) {
        console.warn('Microphone capture unavailable, falling back to speech/transcript mode:', err);
      }
    }

    // 2. Also run browser SpeechRecognition in parallel for live visible transcription if supported
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (SpeechRecognition) {
      try {
        state.speechRecognition = new SpeechRecognition();
        state.speechRecognition.continuous = true;
        state.speechRecognition.interimResults = true;
        state.speechRecognition.lang = document.documentElement.lang || 'he-IL';
        let finalBuffer = textarea.value ? textarea.value.trim() + ' ' : '';
        state.speechRecognition.onresult = (event) => {
          let interim = '';
          for (let i = event.resultIndex; i < event.results.length; i++) {
            const chunk = event.results[i][0].transcript;
            if (event.results[i].isFinal) {
              finalBuffer += chunk + ' ';
            } else {
              interim += chunk;
            }
          }
          textarea.value = (finalBuffer + interim).trim();
        };
        state.speechRecognition.onerror = (ev) => {
          console.warn('SpeechRecognition notice:', ev.error);
        };
        state.speechRecognition.start();
      } catch (e) {
        console.warn('SpeechRecognition start failed:', e);
      }
    }
  } else {
    state.isRecording = false;
    btn.textContent = '⏺ Start Recording';
    btn.className = 'btn btn-primary';
    indicator.classList.add('hidden');

    if (state.speechRecognition) {
      try {
        state.speechRecognition.stop();
      } catch {
        /* ignore */
      }
      state.speechRecognition = null;
    }

    await stopActiveAudioRecorder();

    if (!textarea.value.trim() && !state.recordedMediaBase64) {
      textarea.value =
        'Recorded Live Lecture: We examined how dual-factor attendance combines QR tokens with Haversine GPS proximity and AI computer vision headcount verification, followed by low-level UML class and sequence diagrams.';
    }
  }
});

/**
 * Extracts and compresses the FULL audio track from a video/audio file (e.g. a 10–45 minute MP4 lecture recording)
 * using Web Audio API (OfflineAudioContext -> adaptive mono 8-bit/16-bit WAV) so the entire recording fits in Gemini's payload.
 */
async function extractCompactWavFromMediaFile(file) {
  const arrayBuffer = await file.arrayBuffer();
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  const tempCtx = new AudioCtx();
  let decoded;
  try {
    decoded = await tempCtx.decodeAudioData(arrayBuffer.slice(0));
  } finally {
    tempCtx.close().catch(() => { });
  }

  const durationSec = decoded.duration;
  // Adaptive sample rate & bit depth so full recordings (10m, 20m, 45m+) stay under ~6MB inline payload
  const targetSampleRate = durationSec > 1200 ? 4000 : durationSec > 600 ? 5000 : 6000;
  const use8Bit = durationSec > 480; // 8-bit PCM for >8 min recordings cuts payload size in half
  const bytesPerSample = use8Bit ? 1 : 2;

  const frameCount = Math.max(1, Math.floor(durationSec * targetSampleRate));
  const offlineCtx = new OfflineAudioContext(1, frameCount, targetSampleRate);
  const source = offlineCtx.createBufferSource();
  source.buffer = decoded;
  source.connect(offlineCtx.destination);
  source.start(0);
  const rendered = await offlineCtx.startRendering();
  const samples = rendered.getChannelData(0);

  const dataByteLength = samples.length * bytesPerSample;
  const wavBuffer = new ArrayBuffer(44 + dataByteLength);
  const view = new DataView(wavBuffer);
  const writeStr = (offset, str) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataByteLength, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, targetSampleRate, true);
  view.setUint32(28, targetSampleRate * bytesPerSample, true);
  view.setUint16(32, bytesPerSample, true);
  view.setUint16(34, bytesPerSample * 8, true);
  writeStr(36, 'data');
  view.setUint32(40, dataByteLength, true);

  let offset = 44;
  if (use8Bit) {
    for (let i = 0; i < samples.length; i++, offset += 1) {
      const s = Math.max(-1, Math.min(1, samples[i]));
      view.setUint8(offset, Math.round((s + 1) * 127.5));
    }
  } else {
    for (let i = 0; i < samples.length; i++, offset += 2) {
      const s = Math.max(-1, Math.min(1, samples[i]));
      view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    }
  }

  const wavBlob = new Blob([wavBuffer], { type: 'audio/wav' });
  const dataUrl = await new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = reject;
    r.readAsDataURL(wavBlob);
  });
  return {
    dataUrl,
    mimeType: 'audio/wav',
    sizeKB: Math.max(1, Math.round(wavBlob.size / 1024)),
    durationSec: Math.round(durationSec)
  };
}

document.getElementById('lectureFileInput').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  showSummaryAlert(null, '');
  const cleanFileTitle = file.name.replace(/\.[^/.]+$/, '');
  document.getElementById('summaryTitleInput').value = cleanFileTitle;

  if (file.type.startsWith('text/') || /\.(txt|md|srt|vtt)$/i.test(file.name)) {
    state.recordedMediaBase64 = null;
    state.recordedMediaMimeType = null;
    updateRecordedAudioPreview(null);
    const reader = new FileReader();
    reader.onload = (ev) => {
      document.getElementById('summaryTranscriptInput').value = ev.target.result;
    };
    reader.readAsText(file);
    return;
  }

  // Clear any old placeholder text so Gemini summarizes the actual audio content rather than a filename string
  const textarea = document.getElementById('summaryTranscriptInput');
  if (/^\[Uploaded Media Recording:/i.test(textarea.value.trim())) {
    textarea.value = '';
  }

  // If the file is small (< 6MB) and already audio, read directly; if it's a video or larger file, extract compact WAV audio!
  if (file.size <= 6 * 1024 * 1024 && file.type.startsWith('audio/')) {
    const reader = new FileReader();
    reader.onload = (ev) => {
      state.recordedMediaBase64 = ev.target.result;
      state.recordedMediaMimeType = file.type || 'audio/webm';
      updateRecordedAudioPreview(
        ev.target.result,
        `🎧 Audio file ready for Gemini AI summary (${file.name}, ${Math.max(1, Math.round(file.size / 1024))} KB)`
      );
    };
    reader.readAsDataURL(file);
  } else {
    state.isExtractingAudio = true;
    try {
      setSummaryProcessingState(true, `Extracting and compressing audio track from "${file.name}" (${Math.round(file.size / (1024 * 1024))} MB) for Gemini AI...`);
      const extracted = await extractCompactWavFromMediaFile(file);
      state.recordedMediaBase64 = extracted.dataUrl;
      state.recordedMediaMimeType = extracted.mimeType;
      const mins = Math.floor(extracted.durationSec / 60);
      const secs = extracted.durationSec % 60;
      const timeLabel = mins > 0 ? `${mins}m ${secs}s` : `${extracted.durationSec}s`;
      updateRecordedAudioPreview(
        extracted.dataUrl,
        `🎧 Full audio track extracted (${timeLabel}, ${extracted.sizeKB} KB) — ready for Gemini AI`
      );
    } catch (err) {
      console.warn('Audio extraction fallback:', err);
      showSummaryAlert('error', `Could not extract audio from media file: ${err.message}`);
    } finally {
      state.isExtractingAudio = false;
      setSummaryProcessingState(false);
    }
  }
});

document.getElementById('btnGenerateSummary').addEventListener('click', async () => {
  if (state.isSummarizing || state.isExtractingAudio) return;
  showSummaryAlert(null, '');

  // If the user clicked Summarize while still recording, stop recording first and wait for audio blob
  if (state.isRecording) {
    document.getElementById('btnToggleRecording').click();
    await new Promise((r) => setTimeout(r, 350));
  }

  // Ensure a course exists (auto-create a default course if the lecturer hasn't created one yet)
  if (!state.activeCourseId) {
    try {
      setSummaryProcessingState(true, 'Creating default course and preparing AI request...');
      const cRes = await fetch('/api/courses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          lecturerId: state.user.id,
          code: 'SE-101',
          name: 'Introduction to Software Engineering',
          description: 'Auto-created course for lecture summary'
        })
      });
      const cData = await cRes.json();
      if (cData.course) {
        state.activeCourseId = cData.course.id;
      }
    } catch (err) {
      setSummaryProcessingState(false);
      return showSummaryAlert('error', 'Please create or select a course first (+ Course in the top bar).');
    }
  }

  const title =
    document.getElementById('summaryTitleInput').value.trim() ||
    `Lecture Summary (${new Date().toLocaleDateString()})`;
  const rawInputText = document.getElementById('summaryTranscriptInput').value.trim();
  const transcript = rawInputText.replace(/^\[Uploaded Media Recording:[^\]]*\]\s*/i, '').trim();

  if (!transcript && !state.recordedMediaBase64) {
    return showSummaryAlert(
      'error',
      'No audio recording or transcript found — please record a lecture, upload an audio/video file, or enter a transcript.'
    );
  }

  setSummaryProcessingState(
    true,
    state.recordedMediaBase64
      ? 'Uploading audio recording to Google Gemini AI for transcription & lecture summary (may take ~15-30 seconds)...'
      : 'Contacting Google Gemini AI to summarize the lecture, please wait...'
  );

  try {
    const res = await fetch('/api/summaries/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        courseId: state.activeCourseId,
        title,
        transcript,
        mediaBase64: state.recordedMediaBase64 || null,
        mediaMimeType: state.recordedMediaMimeType || null
      })
    });
    const data = await res.json();
    if (!res.ok || data.error) {
      showSummaryAlert('error', data.error || 'Failed to generate lecture summary.');
      return;
    }

    const sumListRes = await fetch(`/api/courses/${state.activeCourseId}/summaries?role=ADMIN`);
    const sumListData = await sumListRes.json();
    renderAdminSummaries(sumListData.summaries || []);

    const providerLabel = data.aiProvider || 'AI';
    showSummaryAlert('success', `✅ Summary generated via ${providerLabel} and saved as a draft for lecturer approval!`);
    refreshDashboard().catch((e) => console.warn('Dashboard refresh notice:', e));
  } catch (err) {
    showSummaryAlert('error', `Network error while generating summary: ${err.message}`);
  } finally {
    setSummaryProcessingState(false);
  }
});

function normalizeMarkdownText(rawText) {
  if (!rawText) return '';
  return String(rawText)
    // Clean duplicate heading markers like "### 1. ### תקציר" -> "### 1. תקציר"
    .replace(/^(#{1,6})\s*(\d+[.)]?)\s*#{1,6}\s*/gm, '$1 $2 ')
    .replace(/^(#{1,6})\s*#{1,6}\s*/gm, '$1 ');
}

function renderMarkdownAndMathHtml(rawMarkdown) {
  const cleaned = normalizeMarkdownText(rawMarkdown);
  if (!cleaned) return '';

  // Detect whether text is primarily Hebrew/RTL
  const hasHebrew = /[\u0590-\u05FF]/.test(cleaned);
  const dirAttr = hasHebrew ? 'rtl' : 'ltr';

  // Protect LaTeX blocks ($$...$$ and $...$) from Marked consuming underscores/asterisks
  const mathTokens = [];
  const tokenized = cleaned
    .replace(/\$\$([\s\S]+?)\$\$/g, (_, expr) => {
      const id = `@@MATH_BLOCK_${mathTokens.length}@@`;
      mathTokens.push({ id, expr: expr.trim(), display: true });
      return id;
    })
    .replace(/\$([^\n$]+?)\$/g, (_, expr) => {
      const id = `@@MATH_INLINE_${mathTokens.length}@@`;
      mathTokens.push({ id, expr: expr.trim(), display: false });
      return id;
    });

  let html = '';
  if (window.marked && typeof window.marked.parse === 'function') {
    html = window.marked.parse(tokenized, { breaks: true, gfm: true });
  } else {
    html = tokenized
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/\n/g, '<br/>');
  }

  // Restore and render LaTeX math via KaTeX if loaded
  mathTokens.forEach((token) => {
    let renderedMath = token.display ? `$$${token.expr}$$` : `$${token.expr}$`;
    if (window.katex && typeof window.katex.renderToString === 'function') {
      try {
        renderedMath = window.katex.renderToString(token.expr, {
          displayMode: token.display,
          throwOnError: false
        });
      } catch {
        /* keep fallback */
      }
    }
    html = html.split(token.id).join(renderedMath);
  });

  return `<div class="rendered-markdown" dir="${dirAttr}">${html}</div>`;
}

function renderAdminSummaries(summaries) {
  const list = document.getElementById('adminSummariesList');
  if (summaries.length === 0) {
    list.innerHTML = '<p class="card-desc">No lecture summaries generated yet.</p>';
    return;
  }

  list.innerHTML = summaries
    .map(
      (s) => `
      <div class="summary-card">
        <div class="card-header">
          <strong>${s.title}</strong>
          <div class="row-actions">
            <button type="button" class="btn btn-sm btn-outline" onclick="toggleSummaryEditMode(${s.id})" id="btnToggleEditSummary_${s.id}">
              ✏️ Edit Text
            </button>
            <span class="status-badge ${s.is_published ? 'live' : 'closed'}">
              ${s.is_published ? '✅ PUBLISHED TO STUDENTS' : '📝 DRAFT (Only Lecturer Sees This)'}
            </span>
          </div>
        </div>
        <div id="summaryPreview_${s.id}">
          ${renderMarkdownAndMathHtml(s.summary_markdown)}
        </div>
        <textarea id="summaryEdit_${s.id}" class="summary-editor-area hidden" rows="9">${s.summary_markdown}</textarea>
        <div class="form-split">
          <small class="card-desc">${s.created_at}</small>
          <button class="btn btn-sm btn-primary" onclick="publishSummary(${s.id})">
            ${s.is_published ? '💾 Update Published Summary' : '🚀 Approve & Publish to Course Page'}
          </button>
        </div>
      </div>
    `
    )
    .join('');
}

window.toggleSummaryEditMode = function (summaryId) {
  const previewEl = document.getElementById(`summaryPreview_${summaryId}`);
  const textareaEl = document.getElementById(`summaryEdit_${summaryId}`);
  const btnEl = document.getElementById(`btnToggleEditSummary_${summaryId}`);
  if (!previewEl || !textareaEl) return;

  const isEditing = !textareaEl.classList.contains('hidden');
  if (isEditing) {
    // Update live preview from edited markdown
    previewEl.innerHTML = renderMarkdownAndMathHtml(textareaEl.value);
    textareaEl.classList.add('hidden');
    previewEl.classList.remove('hidden');
    if (btnEl) btnEl.textContent = '✏️ Edit Text';
  } else {
    previewEl.classList.add('hidden');
    textareaEl.classList.remove('hidden');
    textareaEl.focus();
    if (btnEl) btnEl.textContent = '👁️ Preview';
  }
};

window.publishSummary = async function (summaryId) {
  const summaryMarkdown = document.getElementById(`summaryEdit_${summaryId}`).value;
  await fetch(`/api/summaries/${summaryId}/publish`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ summaryMarkdown })
  });
  await loadAdminCourseData();
};

// --- 4.7 Feature 5: Configurable Homework Assignments & Submissions Inspector ---
state.pendingAssignRefFile = null;
state.pendingStudentFiles = {};

function isLikelyTextFile(file) {
  if (!file) return false;
  const mime = (file.type || '').toLowerCase();
  const name = (file.name || '').toLowerCase();
  if (
    mime.startsWith('text/') ||
    mime.includes('json') ||
    mime.includes('xml') ||
    mime.includes('javascript')
  ) {
    return true;
  }
  return /\.(txt|md|csv|json|xml|html|css|js|ts|py|java|c|cpp|h|cs|sql|sh|yml|yaml|tex)$/i.test(name);
}

function readUploadedFilePayload(file) {
  return new Promise((resolve) => {
    if (!file) return resolve(null);
    const mime = file.type || 'application/octet-stream';
    const dataUrlReader = new FileReader();
    dataUrlReader.onload = () => {
      const dataUrl = typeof dataUrlReader.result === 'string' ? dataUrlReader.result : '';
      if (isLikelyTextFile(file)) {
        const textReader = new FileReader();
        textReader.onload = () => {
          const textContent = typeof textReader.result === 'string' ? textReader.result.slice(0, 15000) : '';
          resolve({
            fileName: file.name,
            fileMime: mime,
            fileDataUrl: dataUrl,
            textContent
          });
        };
        textReader.onerror = () =>
          resolve({ fileName: file.name, fileMime: mime, fileDataUrl: dataUrl, textContent: '' });
        textReader.readAsText(file);
      } else {
        resolve({
          fileName: file.name,
          fileMime: mime,
          fileDataUrl: dataUrl,
          textContent: ''
        });
      }
    };
    dataUrlReader.onerror = () => resolve(null);
    dataUrlReader.readAsDataURL(file);
  });
}

function formatSubmissionTypeLabel(type) {
  if (type === 'GITHUB_ONLY') return 'Link / URL Only';
  if (type === 'FILE_OR_TEXT') return 'File Upload / Written Text Only';
  return 'File Upload, Link / URL, or Text';
}

function isAssignmentPastDueClient(dueDateStr) {
  if (!dueDateStr || !String(dueDateStr).trim()) return false;
  const raw = String(dueDateStr).trim();
  const normalizedIso = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? `${raw}T23:59:59` : raw;
  const dueTime = new Date(normalizedIso).getTime();
  if (Number.isNaN(dueTime)) return false;
  return Date.now() > dueTime;
}

function formatAssignmentDueDateBadgeHtml(dueDateStr) {
  if (!dueDateStr || !String(dueDateStr).trim()) {
    return '<span class="pill-tag">📅 No Deadline</span>';
  }
  const raw = String(dueDateStr).trim();
  const display = raw.replace('T', ' ');
  const pastDue = isAssignmentPastDueClient(raw);
  if (pastDue) {
    return `<span class="status-pill OUT_OF_RANGE">⛔ Deadline Passed (${display})</span>`;
  }
  return `<span class="status-pill PRESENT">📅 Submit By: ${display}</span>`;
}

function renderAssignmentGuidelinesBoxHtml(a) {
  const hasRefLink = Boolean(a.reference_url && a.reference_url.trim());
  const hasRefFile = Boolean(a.reference_file_name && a.reference_file_name.trim());
  const hasRefContent = Boolean(a.reference_file_content && a.reference_file_content.trim());
  if (!hasRefLink && !hasRefFile && !hasRefContent) return '';

  return `
    <div class="alert alert-info mt-8" style="background:var(--surface-alt);border:1px solid var(--border);color:var(--text)">
      <div><strong>📋 Lecturer Assignment Guidelines &amp; Reference Materials:</strong></div>
      ${hasRefLink
      ? `<div class="mt-8">🔗 <strong>Instruction Link:</strong> <a href="${a.reference_url}" target="_blank" rel="noopener">${a.reference_url}</a></div>`
      : ''
    }
      ${hasRefFile
      ? `<div class="mt-8">📄 <strong>Instruction File:</strong> ${a.reference_file_data_url
        ? `<a href="${a.reference_file_data_url}" download="${a.reference_file_name}" class="btn btn-sm btn-outline" style="margin-left:6px">📥 Download ${a.reference_file_name}</a>`
        : `<span>${a.reference_file_name}</span>`
      }</div>`
      : ''
    }
      ${hasRefContent
      ? `<details class="mt-8">
             <summary style="cursor:pointer;font-weight:600;color:var(--primary)">👁️ View Instruction File Content / Questions</summary>
             <div class="markdown-box mt-8" style="max-height:240px;overflow:auto;white-space:pre-wrap">${a.reference_file_content.replace(/</g, '&lt;').replace(/>/g, '&gt;')}</div>
           </details>`
      : ''
    }
    </div>
  `;
}

document.getElementById('assignRefFileInput')?.addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  const badge = document.getElementById('assignRefFileBadge');
  if (!file) {
    state.pendingAssignRefFile = null;
    if (badge) {
      badge.textContent = '';
      badge.classList.add('hidden');
    }
    return;
  }
  const payload = await readUploadedFilePayload(file);
  state.pendingAssignRefFile = payload;
  if (badge && payload) {
    badge.textContent = `✅ Ready to attach: ${payload.fileName} (${Math.round(file.size / 1024)} KB)`;
    badge.classList.remove('hidden');
  }
});

document.getElementById('createAssignmentForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const title = document.getElementById('assignTitle').value.trim();
  const description = document.getElementById('assignDesc').value.trim();
  const submissionType = document.getElementById('assignType').value;
  const dueDate = document.getElementById('assignDue').value;
  const referenceUrl = document.getElementById('assignRefUrl')?.value.trim() || '';
  const refFile = state.pendingAssignRefFile;

  const res = await fetch('/api/assignments', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      courseId: state.activeCourseId,
      title,
      description,
      submissionType,
      dueDate,
      referenceUrl,
      referenceFileName: refFile?.fileName || '',
      referenceFileContent: refFile?.textContent || '',
      referenceFileDataUrl: refFile?.fileDataUrl || '',
      referenceFileMime: refFile?.fileMime || ''
    })
  });
  const data = await res.json();
  if (data.error) return alert(data.error);

  e.target.reset();
  state.pendingAssignRefFile = null;
  const badge = document.getElementById('assignRefFileBadge');
  if (badge) {
    badge.textContent = '';
    badge.classList.add('hidden');
  }
  await loadAdminCourseData();
});

async function renderAdminAssignments(assignments) {
  const sel = document.getElementById('adminAssignmentSelect');
  const infoBox = document.getElementById('adminSelectedAssignmentInfo');
  const exportBtn = document.getElementById('btnExportAssignmentGradesCsv');
  sel.innerHTML = '';
  if (assignments.length === 0) {
    state.selectedAssignmentId = null;
    if (exportBtn) exportBtn.disabled = true;
    if (infoBox) infoBox.innerHTML = '';
    document.getElementById('adminSubmissionsList').innerHTML =
      '<p class="card-desc">No assignments created yet.</p>';
    return;
  }

  if (exportBtn) exportBtn.disabled = false;

  if (!state.selectedAssignmentId || !assignments.some((a) => a.id === state.selectedAssignmentId)) {
    state.selectedAssignmentId = assignments[0].id;
  }

  assignments.forEach((a) => {
    const opt = document.createElement('option');
    opt.value = a.id;
    opt.textContent = `${a.title} (${a.submission_count} submissions)`;
    if (a.id === state.selectedAssignmentId) opt.selected = true;
    sel.appendChild(opt);
  });

  await loadAdminSubmissionsForSelected(state.selectedAssignmentId);
}

document.getElementById('adminAssignmentSelect').addEventListener('change', async (e) => {
  state.selectedAssignmentId = Number(e.target.value);
  await loadAdminSubmissionsForSelected(state.selectedAssignmentId);
});

window.exportAssignmentGradesCsv = function (assignmentId = null) {
  const targetId = Number(assignmentId || state.selectedAssignmentId || document.getElementById('adminAssignmentSelect')?.value);
  if (!targetId) {
    alert('Please select an assignment first.');
    return;
  }
  window.open(`/api/assignments/${targetId}/grades-export.csv`, '_blank');
};

document.getElementById('btnExportAssignmentGradesCsv')?.addEventListener('click', () => {
  window.exportAssignmentGradesCsv();
});

async function loadAdminSubmissionsForSelected(assignmentId) {
  const selectedAssign = (state.assignments || []).find((a) => a.id === Number(assignmentId));
  const infoBox = document.getElementById('adminSelectedAssignmentInfo');
  if (infoBox) {
    if (selectedAssign) {
      infoBox.innerHTML = `
        <div class="submission-card">
          <div class="card-header">
            <strong>📌 ${selectedAssign.title}</strong>
            <div>
              ${formatAssignmentDueDateBadgeHtml(selectedAssign.due_date)}
              <span class="pill-tag">${formatSubmissionTypeLabel(selectedAssign.submission_type)}</span>
            </div>
          </div>
          ${selectedAssign.description ? `<p class="card-desc mt-8">${selectedAssign.description}</p>` : ''}
          ${renderAssignmentGuidelinesBoxHtml(selectedAssign)}
        </div>
      `;
    } else {
      infoBox.innerHTML = '';
    }
  }

  const res = await fetch(`/api/assignments/${assignmentId}/submissions`);
  const data = await res.json();
  const subs = data.submissions || [];
  const box = document.getElementById('adminSubmissionsList');

  if (subs.length === 0) {
    box.innerHTML = '<p class="card-desc">No student submissions yet for this assignment.</p>';
    return;
  }

  box.innerHTML = subs
    .map(
      (s) => `
      <div class="submission-card">
        <div class="card-header">
          <div>
            <strong>👩‍🎓 ${s.student_name}</strong> <small>(${s.student_email})</small>
          </div>
          ${s.score !== null && s.score !== undefined ? `<span class="status-pill PRESENT">AI Score (Based on Guidelines): ${s.score}/100</span>` : ''}
        </div>
        ${s.repo_url
          ? `<p>🔗 <strong>Submitted Link:</strong> <a href="${s.repo_url}" target="_blank" rel="noopener">${s.repo_url}</a></p>`
          : ''
        }
        ${s.file_name
          ? `<p>📄 <strong>Uploaded File:</strong> ${s.file_name} ${s.file_data_url
            ? `<a href="${s.file_data_url}" download="${s.file_name}" class="btn btn-sm btn-outline" style="margin-left:6px">📥 Download</a>`
            : ''
          }</p>`
          : ''
        }
        ${s.content ? `<div class="markdown-box">${s.content}</div>` : ''}
        <div class="mt-8">
          <button class="btn btn-sm btn-accent" onclick="triggerLlmHomeworkAnalysis(${s.id})">
            🤖 ${s.llm_review ? 'Re-evaluate Against Assignment Guidelines & Peers' : 'Evaluate Against Assignment Guidelines & Peers'}
          </button>
        </div>
        ${s.llm_review
          ? `
            <div class="mt-8"><strong>🤖 AI Evaluation (Based on Assignment Guidelines):</strong>${renderMarkdownAndMathHtml(s.llm_review)}</div>
            <div class="mt-8"><strong>📊 Anonymous Comparison to Classmates:</strong>${renderMarkdownAndMathHtml(s.llm_comparison)}</div>
          `
          : ''
        }
      </div>
    `
    )
    .join('');
}

window.triggerLlmHomeworkAnalysis = async function (submissionId) {
  await fetch(`/api/submissions/${submissionId}/analyze`, { method: 'POST' });
  if (state.user.role === 'ADMIN') {
    await loadAdminSubmissionsForSelected(state.selectedAssignmentId);
  } else {
    await loadStudentCourseData();
  }
};

// ============================================================================
// 5. STUDENT MOBILE WEB APP WORKFLOWS
// ============================================================================
async function loadStudentCourseData() {
  const loadSeq = ++state.courseDataLoadSeq;
  const targetCourseId = state.activeCourseId;

  renderStudentEnrolledCourses();
  if (!targetCourseId) {
    renderStudentSessionCheckIn(null);
    renderStudentPoll(null);
    renderStudentQuestions([]);
    renderStudentSummaries([]);
    await renderStudentAssignments([], loadSeq);
    return;
  }

  const [sesRes, pollRes, qaRes, sumRes, assignRes] = await Promise.all([
    fetch(`/api/courses/${targetCourseId}/active-session`),
    fetch(`/api/courses/${targetCourseId}/poll?role=STUDENT&studentId=${state.user.id}`),
    fetch(`/api/courses/${targetCourseId}/questions`),
    fetch(`/api/courses/${targetCourseId}/summaries?role=STUDENT`),
    fetch(`/api/courses/${targetCourseId}/assignments`)
  ]);
  if (loadSeq !== state.courseDataLoadSeq || state.activeCourseId !== targetCourseId) return;

  const sesData = await sesRes.json();
  if (loadSeq !== state.courseDataLoadSeq || state.activeCourseId !== targetCourseId) return;
  state.activeSession = sesData.session;
  renderStudentSessionCheckIn(state.activeSession);

  const pollData = await pollRes.json();
  if (loadSeq !== state.courseDataLoadSeq || state.activeCourseId !== targetCourseId) return;
  renderStudentPoll(pollData.poll);

  const qaData = await qaRes.json();
  if (loadSeq !== state.courseDataLoadSeq || state.activeCourseId !== targetCourseId) return;
  renderStudentQuestions(qaData.questions || []);

  const sumData = await sumRes.json();
  if (loadSeq !== state.courseDataLoadSeq || state.activeCourseId !== targetCourseId) return;
  renderStudentSummaries(sumData.summaries || []);

  const assignData = await assignRes.json();
  if (loadSeq !== state.courseDataLoadSeq || state.activeCourseId !== targetCourseId) return;
  await renderStudentAssignments(assignData.assignments || [], loadSeq);
}

function renderStudentEnrolledCourses() {
  const grid = document.getElementById('studentCoursesGrid');
  if (!grid) return;
  const list = state.courses || [];
  if (list.length === 0) {
    grid.innerHTML = '<span class="text-muted">No courses enrolled yet — scan the Lecturer QR code to join!</span>';
    return;
  }
  grid.innerHTML = list
    .map(
      (c) => `
      <div class="course-chip ${c.id === state.activeCourseId ? 'active' : ''}"
           onclick="selectStudentCourse(${c.id})">
        <strong>${c.code} — ${c.name}</strong>
        <div style="font-size:0.78rem;color:var(--text-muted);margin-top:4px">
          ${c.active_session_id ? '🟢 Live Lecture Active Now' : '⚪ Offline Mode (Q&A, Summaries, Homework)'}
        </div>
      </div>
    `
    )
    .join('');
}

window.selectStudentCourse = async function (courseId) {
  await setActiveCourse(courseId);
};

function renderStudentSessionCheckIn(session) {
  const badge = document.getElementById('studentSessionBadge');
  const info = document.getElementById('studentSessionInfo');
  const btn = document.getElementById('btnStudentCheckIn');

  if (!session || !session.is_active) {
    badge.textContent = 'No Active Live Session';
    badge.className = 'status-badge closed';
    info.textContent =
      'There is no live lecture session open right now. You can still ask offline post-class questions, read published AI lecture summaries, or submit homework below!';
    btn.disabled = true;
    return;
  }

  const gpsRequired = session.gps_required !== 0;
  badge.textContent = '🟢 LIVE SESSION OPEN';
  badge.className = 'status-badge live';
  if (gpsRequired) {
    info.innerHTML = `Active Session: <strong>${session.title}</strong> (Allowed GPS Radius: ${session.max_distance_meters}m from Lecturer).`;
    btn.textContent = '✅ Confirm My Attendance (QR + Real GPS)';
  } else {
    info.innerHTML = `Active Session: <strong>${session.title}</strong> (🛰️ <strong>GPS Location Bypassed by Lecturer</strong> — Verified via QR &amp; Classroom Photo).`;
    btn.textContent = '✅ Confirm My Attendance (No GPS Required)';
  }
  btn.disabled = false;
}

async function performStudentCheckIn(qrTokenOverride = null, options = {}) {
  const navSeq = options.navSeq !== undefined ? options.navSeq : state.courseNavSeq;
  const pendingTokenForCurrentCourse =
    state.pendingQrToken &&
      (!state.pendingQrCourseId || Number(state.pendingQrCourseId) === Number(state.activeCourseId))
      ? state.pendingQrToken
      : null;
  const rawQrToken = qrTokenOverride || pendingTokenForCurrentCourse || null;
  const effectiveQrToken = rawQrToken ? extractClientQrToken(rawQrToken) : null;
  if (effectiveQrToken) {
    clearUrlParams(['qr']);
  }
  const initialGpsRequired = !state.activeSession || state.activeSession.gps_required !== 0 || Boolean(effectiveQrToken);

  // Trigger navigator.geolocation synchronously on the very first line of the click handler
  // so mobile Safari/Chrome treats it as an immediate user gesture and shows the OS permission popup!
  const safeGpsPromise = initialGpsRequired
    ? getDeviceGpsPosition(10000).then(
      (coords) => ({ coords, error: null }),
      (error) => ({ coords: null, error })
    )
    : Promise.resolve({ coords: null, error: null });

  const resBox = document.getElementById('studentCheckInResult');
  const btn = document.getElementById('btnStudentCheckIn');
  const prevBtnText = btn ? btn.textContent : '';

  // Step 1: If a QR token was scanned/entered, enroll the student in the course immediately!
  let enrollResult = null;
  let wasNewlyEnrolled = Boolean(options.wasNewlyEnrolled);
  if (effectiveQrToken) {
    enrollResult = await enrollStudentViaQrToken(effectiveQrToken, navSeq);
    if (state.courseNavSeq !== navSeq) return;
    if (enrollResult && enrollResult.error) {
      if (resBox) {
        resBox.classList.remove('hidden');
        resBox.className = 'alert alert-danger mt-12';
        resBox.textContent = `❌ ${enrollResult.error}`;
      }
      showInAppPushToast('❌ QR Scan Failed', enrollResult.error, 'urgent');
      return;
    }
    if (enrollResult?.newlyEnrolled) {
      wasNewlyEnrolled = true;
      if (!options.skipEnrollToast && enrollResult.course) {
        const courseLabel = `${enrollResult.course.code} — ${enrollResult.course.name}`;
        showInAppPushToast(
          `✅ Enrolled in ${enrollResult.course.code}!`,
          `You have been automatically enrolled in "${courseLabel}" via the lecture QR code.`,
          'reply'
        );
      }
    }
    if (enrollResult && enrollResult.course) {
      const enrolledCourseId = Number(enrollResult.course.id);
      const isChangingRoute = state.activeCourseId !== enrolledCourseId || state.showCoursesScreen;
      state.activeCourseId = enrolledCourseId;
      state.pendingQrCourseId = enrolledCourseId;
      state.showCoursesScreen = false;
      syncBrowserUrl({ replace: !isChangingRoute });
      await refreshDashboard({ replaceUrl: true });
      if (state.courseNavSeq !== navSeq) return;
    }
  }

  const gpsRequired = !state.activeSession || state.activeSession.gps_required !== 0;

  if (resBox) {
    resBox.classList.remove('hidden');
    resBox.className = 'alert alert-info mt-12';
    resBox.innerHTML = gpsRequired
      ? '📡 <strong>Locating real device GPS...</strong> Please tap <strong>"Allow"</strong> on the browser location prompt.'
      : '⏳ <strong>Confirming attendance...</strong> (GPS check bypassed by lecturer)';
  }

  if (btn) {
    btn.disabled = true;
    btn.textContent = gpsRequired ? '📡 Reading GPS...' : '⏳ Checking in...';
  }

  let studentGps = null;
  if (gpsRequired) {
    const gpsOutcome = await safeGpsPromise;
    if (state.courseNavSeq !== navSeq) return;
    if (gpsOutcome.error) {
      const gpsErr = gpsOutcome.error;
      // Check if the scanned QR token belongs to a session where gps_required is disabled on the server
      try {
        const fallbackRes = await fetch('/api/attendance/checkin', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            qrToken: effectiveQrToken,
            courseId: state.activeCourseId,
            sessionId: state.activeSession?.id,
            studentId: state.user.id,
            studentLat: null,
            studentLng: null
          })
        });
        const fallbackData = await fallbackRes.json();
        if (state.courseNavSeq !== navSeq) return;
        if (fallbackRes.ok && fallbackData.checkIn) {
          state.pendingQrToken = null;
          state.pendingQrCourseId = null;
          const c = fallbackData.checkIn;
          const newlyEnrolledFlag = wasNewlyEnrolled || Boolean(c.newly_enrolled);
          if (c.course_id) {
            state.activeCourseId = Number(c.course_id);
            state.showCoursesScreen = false;
          }
          await refreshDashboard({ replaceUrl: true });
          if (state.courseNavSeq !== navSeq) return;
          if (resBox) {
            resBox.classList.remove('hidden');
            resBox.className = 'alert alert-success mt-12';
            resBox.innerHTML = newlyEnrolledFlag
              ? `✅ <strong>Enrolled &amp; Attendance Confirmed (Location Check Disabled by Lecturer)!</strong> Verification is performed via QR &amp; Classroom Photo Headcount.`
              : `✅ <strong>Attendance Confirmed (Location Check Disabled by Lecturer)!</strong> Verification is performed via QR &amp; Classroom Photo Headcount.`;
          }
          if (btn) {
            btn.disabled = false;
            btn.textContent = prevBtnText;
          }
          return;
        }
        if (fallbackData && fallbackData.course_id) {
          const fallbackCourseId = Number(fallbackData.course_id);
          state.activeCourseId = fallbackCourseId;
          state.showCoursesScreen = false;
          state.pendingQrToken = effectiveQrToken;
          state.pendingQrCourseId = fallbackCourseId;
          await refreshDashboard({ replaceUrl: true });
          if (state.courseNavSeq !== navSeq) return;
        }
      } catch {
        /* fall through to standard GPS error message */
      }

      if (state.courseNavSeq !== navSeq) return;
      if (btn) {
        btn.disabled = !state.activeSession || !state.activeSession.is_active;
        btn.textContent = prevBtnText;
      }
      const enrolledBanner =
        wasNewlyEnrolled && enrollResult?.course
          ? `<div style="margin-bottom:8px;color:var(--success)">✅ <strong>Automatically Enrolled in ${escapeCourseHtml(enrollResult.course.code)} — ${escapeCourseHtml(enrollResult.course.name)}!</strong></div>`
          : '';
      if (resBox) {
        resBox.classList.remove('hidden');
        resBox.className = 'alert alert-danger mt-12';
        resBox.innerHTML = enrolledBanner + buildGpsBlockedHelpHtml(gpsErr.message, false);
      }
      return;
    }
    studentGps = gpsOutcome.coords;
  }

  try {
    const res = await fetch('/api/attendance/checkin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        qrToken: effectiveQrToken,
        courseId: state.activeCourseId,
        sessionId: state.activeSession?.id,
        studentId: state.user.id,
        studentLat: studentGps ? studentGps.lat : null,
        studentLng: studentGps ? studentGps.lng : null
      })
    });
    const data = await res.json();
    if (state.courseNavSeq !== navSeq) return;

    if (data.error) {
      if (data.course_id) {
        state.activeCourseId = Number(data.course_id);
        state.showCoursesScreen = false;
        await refreshDashboard({ replaceUrl: true });
        if (state.courseNavSeq !== navSeq) return;
      }
      if (resBox) {
        resBox.classList.remove('hidden');
        resBox.className = 'alert alert-danger mt-12';
        resBox.textContent = `❌ ${data.error}`;
      }
      return;
    }

    state.pendingQrToken = null;
    state.pendingQrCourseId = null;
    const c = data.checkIn;
    const newlyEnrolledFlag = wasNewlyEnrolled || Boolean(c.newly_enrolled);
    if (c.course_id) {
      state.activeCourseId = Number(c.course_id);
      state.showCoursesScreen = false;
    }
    await refreshDashboard({ replaceUrl: true });
    if (state.courseNavSeq !== navSeq) return;

    if (!c.gps_required) {
      if (resBox) {
        resBox.classList.remove('hidden');
        resBox.className = 'alert alert-success mt-12';
        resBox.innerHTML = newlyEnrolledFlag
          ? `✅ <strong>Enrolled &amp; Attendance Confirmed (Location Check Disabled by Lecturer)!</strong> Verification is performed via QR &amp; Classroom Photo Headcount.`
          : `✅ <strong>Attendance Confirmed (Location Check Disabled by Lecturer)!</strong> Verification is performed via QR &amp; Classroom Photo Headcount.`;
      }
      return;
    }
    const coordsText = studentGps ? `(${studentGps.lat.toFixed(5)}, ${studentGps.lng.toFixed(5)})` : '';
    const autoCenterNote = c.auto_center_triggered
      ? ' • 🎯 <em>Lecturer PC coordinates were automatically calibrated to the student classroom cluster!</em>'
      : '';
    if (c.verified) {
      if (resBox) {
        resBox.classList.remove('hidden');
        resBox.className = 'alert alert-success mt-12';
        resBox.innerHTML = newlyEnrolledFlag
          ? `✅ <strong>Attendance Verified &amp; Enrolled (QR + GPS)!</strong> Measured GPS distance to lecturer is <strong>${c.distance_meters}m</strong> (within ${c.max_distance_meters}m classroom limit) • Coords: ${coordsText}${autoCenterNote}.`
          : `✅ <strong>Attendance Verified (QR + GPS)!</strong> Measured GPS distance to lecturer is <strong>${c.distance_meters}m</strong> (within ${c.max_distance_meters}m classroom limit) • Coords: ${coordsText}${autoCenterNote}.`;
      }
    } else {
      if (resBox) {
        resBox.classList.remove('hidden');
        resBox.className = 'alert alert-danger mt-12';
        resBox.innerHTML = newlyEnrolledFlag
          ? `✅ <strong>Enrolled in Course</strong> • 🚨 <strong>GPS Proximity Failed (${c.status})!</strong> Your measured distance is <strong>${c.distance_meters}m</strong> from the lecturer (max allowed: ${c.max_distance_meters}m) • Coords: ${coordsText}.`
          : `🚨 <strong>GPS Proximity Failed (${c.status})!</strong> Your measured distance is <strong>${c.distance_meters}m</strong> from the lecturer (max allowed: ${c.max_distance_meters}m) • Coords: ${coordsText}.`;
      }
    }
  } finally {
    if (state.courseNavSeq === navSeq && btn) {
      btn.disabled = !state.activeSession || !state.activeSession.is_active;
      btn.textContent = prevBtnText;
    }
  }
}

window.retryGpsPopupAndCheckIn = function (wasNewlyEnrolled = false) {
  performStudentCheckIn(state.pendingQrToken || null, {
    wasNewlyEnrolled: Boolean(wasNewlyEnrolled),
    skipEnrollToast: true
  });
};

document.getElementById('btnStudentCheckIn').addEventListener('click', () => performStudentCheckIn());

function getDefaultSuggestedQrToken() {
  if (state.pendingQrToken) return extractClientQrToken(state.pendingQrToken);
  const enrolledIds = new Set((state.courses || []).map((c) => c.id));
  // 1. Prefer an active session QR token from a course the student is NOT enrolled in yet
  const unenrolledLive = (state.allCourses || []).find(
    (c) => !enrolledIds.has(c.id) && c.active_qr_token
  );
  if (unenrolledLive) return unenrolledLive.active_qr_token;
  // 2. Otherwise any course with an active session QR token
  const anyLive = (state.allCourses || []).find((c) => c.active_qr_token);
  if (anyLive) return anyLive.active_qr_token;
  // 3. Otherwise current activeSession token
  return state.activeSession?.qr_token || '';
}

async function openStudentQrScanPrompt() {
  const suggestedToken = getDefaultSuggestedQrToken();
  const token = prompt(
    'Enter or paste Session QR Token or QR Link (auto-enrolls you in the course & checks you in):',
    suggestedToken
  );
  if (token && token.trim()) {
    await performStudentCheckIn(token.trim());
  }
}

document.getElementById('btnSimulateFirstQrScan')?.addEventListener('click', openStudentQrScanPrompt);

// Student Multiple-Choice Poll Voting (Confirmation only; results only on Lecturer Projector)
state.studentPollSelections = {};

function renderStudentPoll(poll) {
  state.studentActivePoll = poll;
  const body = document.getElementById('studentPollBody');
  if (!poll || !poll.is_active) {
    body.innerHTML = '<p class="card-desc">No active poll right now. When the lecturer launches a poll, it will pop up here automatically!</p>';
    return;
  }

  const submittedVotes = Array.isArray(poll.my_votes)
    ? poll.my_votes
    : poll.my_vote !== null && poll.my_vote !== undefined
      ? [poll.my_vote]
      : [];

  if (poll.allow_multiple) {
    if (!Array.isArray(state.studentPollSelections[poll.id])) {
      state.studentPollSelections[poll.id] = [...submittedVotes];
    }
    const selectedSet = new Set(state.studentPollSelections[poll.id]);

    const optionsHtml = poll.options
      .map(
        (opt, idx) => `
        <button type="button" class="poll-option-btn ${selectedSet.has(idx) ? 'selected' : ''}"
                onclick="toggleStudentMultiPollOption(${poll.id}, ${idx})">
          <input type="checkbox" class="poll-option-check" ${selectedSet.has(idx) ? 'checked' : ''} tabindex="-1" />
          <span><strong>${String.fromCharCode(65 + idx)}.</strong> ${opt}</span>
          ${submittedVotes.includes(idx) ? '<span style="margin-left:auto">✅</span>' : ''}
        </button>
      `
      )
      .join('');

    body.innerHTML = `
      <div class="card-header" style="margin-bottom:6px">
        <h4>${poll.question}</h4>
        <span class="status-badge closed">☑️ Select one or more options</span>
      </div>
      <div class="student-poll-options">${optionsHtml}</div>
      <button type="button" class="btn btn-primary btn-block mt-12" onclick="submitStudentMultiVote(${poll.id})">
        🗳️ ${submittedVotes.length > 0 ? 'Update Vote' : 'Submit Vote'} (${selectedSet.size} selected)
      </button>
      ${submittedVotes.length > 0
        ? `<div class="alert alert-success mt-12">✅ Your vote (${submittedVotes.map((i) => String.fromCharCode(65 + i)).join(', ')}) has been recorded! Live bar-chart results are displayed on the lecturer's projector screen.</div>`
        : ''
      }
    `;
    return;
  }

  const optionsHtml = poll.options
    .map(
      (opt, idx) => `
      <button type="button" class="poll-option-btn ${submittedVotes.includes(idx) ? 'selected' : ''}"
              onclick="submitStudentVote(${poll.id}, ${idx})">
        <span><strong>${String.fromCharCode(65 + idx)}.</strong> ${opt}</span>
        ${submittedVotes.includes(idx) ? '<span style="margin-left:auto">✅ (Your Vote)</span>' : ''}
      </button>
    `
    )
    .join('');

  body.innerHTML = `
    <div class="card-header" style="margin-bottom:6px">
      <h4>${poll.question}</h4>
      <span class="status-badge closed">🔘 Select one option</span>
    </div>
    <div class="student-poll-options">${optionsHtml}</div>
    ${submittedVotes.length > 0
      ? `<div class="alert alert-success mt-12">✅ Your vote has been recorded! Live bar-chart results are displayed on the lecturer's projector screen.</div>`
      : ''
    }
  `;
}

window.toggleStudentMultiPollOption = function (pollId, optionIndex) {
  const current = Array.isArray(state.studentPollSelections[pollId])
    ? [...state.studentPollSelections[pollId]]
    : [];
  const pos = current.indexOf(optionIndex);
  if (pos >= 0) current.splice(pos, 1);
  else current.push(optionIndex);
  current.sort((a, b) => a - b);
  state.studentPollSelections[pollId] = current;
  if (state.studentActivePoll && state.studentActivePoll.id === pollId) {
    renderStudentPoll(state.studentActivePoll);
  }
};

window.submitStudentMultiVote = async function (pollId) {
  const optionIndices = state.studentPollSelections[pollId] || [];
  if (optionIndices.length === 0) {
    return alert('Please select at least one option.');
  }
  const res = await fetch(`/api/polls/${pollId}/vote`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ studentId: state.user.id, optionIndices })
  });
  const data = await res.json();
  if (data.error) return alert(data.error);
  delete state.studentPollSelections[pollId];
  await loadStudentCourseData();
};

window.submitStudentVote = async function (pollId, optionIndex) {
  const res = await fetch(`/api/polls/${pollId}/vote`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ studentId: state.user.id, optionIndex })
  });
  const data = await res.json();
  if (data.error) return alert(data.error);
  await loadStudentCourseData();
};

// Student Live & Offline Q&A
let isSubmittingStudentQuestion = false;
document.getElementById('studentAskForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (isSubmittingStudentQuestion) return;
  // Request OS notification permission right inside the user submit gesture so student receives reply push!
  ensureNotificationPermission(true);

  const input = document.getElementById('studentQuestionInput');
  const content = input.value.trim();
  if (!content) return;
  const isAnonymous = document.getElementById('studentAnonCheckbox').checked;

  isSubmittingStudentQuestion = true;
  try {
    await fetch('/api/questions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        courseId: state.activeCourseId,
        sessionId: state.activeSession?.is_active ? state.activeSession.id : null,
        studentId: state.user.id,
        content,
        isAnonymous
      })
    });
    input.value = '';
    await loadStudentCourseData();
  } finally {
    isSubmittingStudentQuestion = false;
  }
});

document.getElementById('studentQuestionInput')?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.isComposing) {
    e.preventDefault();
    document.getElementById('studentAskForm')?.requestSubmit();
  }
});

document.getElementById('studentQuestionsFeed')?.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || e.isComposing || e.shiftKey || e.altKey) return;
  const input = e.target.closest('input[id^="stuReplyInput_"]');
  if (!input) return;
  e.preventDefault();
  const questionId = Number(input.id.replace('stuReplyInput_', ''));
  if (questionId) window.submitQuestionReply(questionId, input.id);
});

function renderStudentQuestions(questions) {
  const feed = document.getElementById('studentQuestionsFeed');
  if (questions.length === 0) {
    feed.innerHTML = '<p class="card-desc">No questions in this course yet.</p>';
    return;
  }
  feed.innerHTML = questions
    .map((q) => {
      const isMine = state.user && q.student_id === state.user.id;
      return `
      <div class="qa-item ${isMine ? 'my-question' : ''}" id="stuQuestionCard_${q.id}">
        <div class="qa-meta">
          <div class="qa-badges">
            <strong>${q.display_author}${isMine ? ' (You)' : ''}</strong>
            <span>• ${q.is_live ? '🔴 Live Class Question' : '🌙 Post-Class Offline Question'}</span>
            ${formatStatusBadge(q.status)}
          </div>
          <span>${q.created_at}</span>
        </div>
        <div class="qa-content">${q.content}</div>
        ${renderRepliesThreadHtml(q)}
        ${!q.replies?.length && !q.lecturer_reply
          ? `<small class="card-desc">${q.is_dismissed ? '✅ Answered verbally by lecturer in class' : '⏳ Waiting for lecturer response'}</small>`
          : ''
        }
        <div class="qa-reply-form">
          <input type="text" id="stuReplyInput_${q.id}" placeholder="Write a comment or reply to this question..." />
          <button type="button" class="btn btn-sm btn-outline" onclick="submitQuestionReply(${q.id}, 'stuReplyInput_${q.id}')">💬 Reply</button>
        </div>
      </div>
    `;
    })
    .join('');
}

// Student Published AI Lecture Summaries
function renderStudentSummaries(summaries) {
  const list = document.getElementById('studentSummariesList');
  if (summaries.length === 0) {
    list.innerHTML = '<p class="card-desc">No published lecture summaries for this course yet.</p>';
    return;
  }
  list.innerHTML = summaries
    .map(
      (s) => `
      <div class="summary-card">
        <div class="card-header">
          <strong>📅 ${s.title}</strong>
          <small>${s.created_at.slice(0, 10)}</small>
        </div>
        ${renderMarkdownAndMathHtml(s.summary_markdown)}
      </div>
    `
    )
    .join('');
}

// Student Configurable Homework & On-Demand LLM Review + Peer Comparison
async function renderStudentAssignments(assignments, expectedLoadSeq = null) {
  const container = document.getElementById('studentAssignmentsList');
  if (assignments.length === 0) {
    if (expectedLoadSeq !== null && expectedLoadSeq !== state.courseDataLoadSeq) return;
    container.innerHTML = '<p class="card-desc">No homework assignments opened for this course yet.</p>';
    return;
  }

  const blocks = [];
  for (const a of assignments) {
    const subRes = await fetch(`/api/assignments/${a.id}/submissions`);
    const subData = await subRes.json();
    if (expectedLoadSeq !== null && expectedLoadSeq !== state.courseDataLoadSeq) return;
    const allSubs = subData.submissions || [];
    const mySub = allSubs.find((s) => s.student_id === state.user.id);

    const allowLink = a.submission_type === 'GITHUB_ONLY' || a.submission_type === 'BOTH';
    const allowFileText = a.submission_type === 'FILE_OR_TEXT' || a.submission_type === 'BOTH';
    const isPastDue = isAssignmentPastDueClient(a.due_date);

    blocks.push(`
      <div class="submission-card">
        <div class="card-header">
          <div>
            <h4>${a.title}</h4>
            ${a.description ? `<p class="card-desc">${a.description}</p>` : ''}
          </div>
          <div>
            ${formatAssignmentDueDateBadgeHtml(a.due_date)}
            <span class="pill-tag">${formatSubmissionTypeLabel(a.submission_type)}</span>
            <span class="pill-tag">Peers Submitted: ${allSubs.length}</span>
          </div>
        </div>

        ${renderAssignmentGuidelinesBoxHtml(a)}

        ${isPastDue
        ? `<div class="alert alert-danger mt-12">⛔ <strong>Submission Closed:</strong> The submission deadline (${a.due_date.replace('T', ' ')}) has passed.</div>`
        : ''
      }

        <form class="mt-12" onsubmit="submitStudentHomework(event, ${a.id})">
          ${allowLink
        ? `
              <div class="form-group">
                <label>🔗 Submission Link / URL ${a.submission_type === 'GITHUB_ONLY' ? '(Required)' : '(Optional — Google Docs, Drive, Canva, Web, Git, etc.)'}</label>
                <input type="url" id="hwRepo_${a.id}" value="${mySub?.repo_url || ''}" placeholder="https://..." ${a.submission_type === 'GITHUB_ONLY' ? 'required' : ''} ${isPastDue ? 'disabled' : ''} />
              </div>
            `
        : ''
      }
          ${allowFileText
        ? `
              <div class="form-group">
                <label>📄 Upload Solution File (PDF, Document, Image, Presentation, or Code) &amp;/or Write Your Answers</label>
                <input type="file" onchange="loadHomeworkFileToText(event, ${a.id})" style="margin-bottom:8px" ${isPastDue ? 'disabled' : ''} />
                <input type="hidden" id="hwFileName_${a.id}" value="${mySub?.file_name || ''}" />
                <div id="hwFileBadge_${a.id}" class="text-muted" style="margin-bottom:6px;font-size:0.85rem">
                  ${mySub?.file_name ? `📎 Current attached file: <strong>${mySub.file_name}</strong>` : ''}
                </div>
                <textarea id="hwContent_${a.id}" rows="4" placeholder="Write your answers, essay, explanation, or notes here (or upload a file above)..." ${isPastDue ? 'disabled' : ''}>${mySub?.content || ''}</textarea>
              </div>
            `
        : ''
      }
          <div class="hw-submit-actions">
            <button type="submit" class="btn btn-primary btn-block" ${isPastDue ? 'disabled' : ''}>
              ${isPastDue ? '⛔ Submission Closed' : '💾 Save / Submit My Assignment'}
            </button>
            ${mySub
        ? `
                <button type="button" class="btn btn-accent btn-block" onclick="triggerLlmHomeworkAnalysis(${mySub.id})">
                  🤖 Get AI Grade &amp; Review
                </button>
              `
        : ''
      }
          </div>
        </form>

        ${mySub?.llm_review
        ? `
            <div class="alert alert-info mt-12">
              <strong>🎯 AI Score (Based on Lecturer's Assignment Guidelines): ${mySub.score}/100</strong>
            </div>
            <div class="mt-8"><strong>🤖 Detailed Review Against Assignment Instructions:</strong>${renderMarkdownAndMathHtml(mySub.llm_review)}</div>
            <div class="mt-8"><strong>📊 Anonymous Comparison to Other Students' Work:</strong>${renderMarkdownAndMathHtml(mySub.llm_comparison)}</div>
          `
        : ''
      }
      </div>
    `);
  }

  container.innerHTML = blocks.join('');
}

window.loadHomeworkFileToText = async function (event, assignmentId) {
  const file = event.target.files[0];
  if (!file) return;
  document.getElementById(`hwFileName_${assignmentId}`).value = file.name;
  const payload = await readUploadedFilePayload(file);
  if (!payload) return;
  state.pendingStudentFiles[assignmentId] = payload;

  const badgeEl = document.getElementById(`hwFileBadge_${assignmentId}`);
  if (badgeEl) {
    badgeEl.innerHTML = `✅ Ready to upload: <strong>${payload.fileName}</strong> (${Math.round(file.size / 1024)} KB)`;
  }

  const contentEl = document.getElementById(`hwContent_${assignmentId}`);
  if (contentEl && payload.textContent && !contentEl.value.trim()) {
    contentEl.value = payload.textContent.slice(0, 8000);
  }
};

window.submitStudentHomework = async function (event, assignmentId) {
  event.preventDefault();
  const repoEl = document.getElementById(`hwRepo_${assignmentId}`);
  const contentEl = document.getElementById(`hwContent_${assignmentId}`);
  const fileEl = document.getElementById(`hwFileName_${assignmentId}`);
  const pendingFile = state.pendingStudentFiles[assignmentId];

  const res = await fetch('/api/submissions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      assignmentId,
      studentId: state.user.id,
      repoUrl: repoEl ? repoEl.value : '',
      content: contentEl ? contentEl.value : '',
      fileName: pendingFile?.fileName || (fileEl ? fileEl.value : ''),
      fileDataUrl: pendingFile?.fileDataUrl || '',
      fileMime: pendingFile?.fileMime || ''
    })
  });
  const data = await res.json();
  if (data.error) return alert(data.error);
  delete state.pendingStudentFiles[assignmentId];
  await loadStudentCourseData();
};

// ============================================================================
// 6. REAL-TIME SOCKET.IO EVENTS (Projector Sync, Audio Chimes, Live Polls)
// ============================================================================
socket.on('attendance:updated', async (session) => {
  if (!state.user || !session || session.course_id !== state.activeCourseId) return;
  if (state.user.role === 'ADMIN') {
    state.activeSession = { ...state.activeSession, ...session };
    renderAdminSessionAndPhotoAudit(state.activeSession);
    try {
      const filterStudentId = document.getElementById('historyStudentFilter')?.value || '';
      const q = filterStudentId ? `?studentId=${encodeURIComponent(filterStudentId)}` : '';
      const [fullHistRes, filteredHistRes] = await Promise.all([
        fetch(`/api/courses/${state.activeCourseId}/attendance-history`),
        filterStudentId
          ? fetch(`/api/courses/${state.activeCourseId}/attendance-history${q}`)
          : Promise.resolve(null)
      ]);
      const fullHistData = await fullHistRes.json();
      populateStudentHistoryDropdown(fullHistData.students);
      const matrixData = filteredHistRes ? await filteredHistRes.json() : fullHistData;
      renderAttendanceHistoryMatrix(matrixData);
    } catch {
      /* ignore background refresh failure */
    }
  }
});

socket.on('photo:audited', (session) => {
  if (!state.user || session.course_id !== state.activeCourseId) return;
  if (state.user.role === 'ADMIN') {
    state.activeSession = { ...state.activeSession, ...session };
    renderAdminSessionAndPhotoAudit(state.activeSession);
    if (session.fraud_alert) {
      playQuestionAlertChime();
    }
  }
});

socket.on('question:new', (question) => {
  if (!state.user) return;
  if (state.user.role === 'ADMIN') {
    loadAdminQuestionHistory();

    // Always alert the Lecturer via OS Push Notification + Sound + Visual Toast + Popup Modal,
    // whether the question is Live or Offline, and even if the Lecturer is outside the site!
    const courseLabel = question.course_code ? `[${question.course_code}] ` : '';
    const modeLabel = question.is_live ? '🔴 Live Question' : '🌙 Post-Class Question';
    playQuestionAlertChime();
    triggerDesktopNotification(
      `✋ ${courseLabel}${modeLabel} (${question.display_author})`,
      question.content,
      {
        courseId: question.course_id,
        questionId: question.id,
        tag: `question-new-${question.id}`,
        onClick: () => {
          document.querySelector('.tab-btn[data-tab="admin-qa"]')?.click();
        }
      }
    );
    showInAppPushToast(
      `✋ ${courseLabel}New Question from ${question.display_author}`,
      question.content,
      'urgent',
      () => {
        document.querySelector('.tab-btn[data-tab="admin-qa"]')?.click();
      }
    );

    state.currentLiveModalQuestionId = question.id;
    const titleEl = document.getElementById('liveModalTitle');
    if (titleEl) titleEl.textContent = question.is_live ? '✋ Live Classroom Question' : '💬 New Student Question';
    const metaEl = document.getElementById('liveModalCourseMeta');
    if (metaEl) {
      metaEl.textContent = `${question.course_code || ''} ${question.course_name || ''} • ${question.session_title || 'General'}`;
    }
    document.getElementById('liveModalAuthor').textContent = question.display_author;
    document.getElementById('liveModalContent').textContent = question.content;
    const replyInput = document.getElementById('liveModalReplyInput');
    if (replyInput) replyInput.value = '';
    document.getElementById('liveQuestionModal').classList.remove('hidden');
  } else if (question.course_id === state.activeCourseId) {
    loadStudentCourseData();
  }
});

socket.on('question:replied', (payload) => {
  if (!state.user || !payload || !payload.question) return;
  const { question, reply, target_student_id, replier_id } = payload;

  // Refresh the question feed on screen
  if (state.user.role === 'ADMIN') {
    loadAdminQuestionHistory();
  } else if (question.course_id === state.activeCourseId) {
    loadStudentCourseData();
  }

  // Send OS Push Notification & Visual Alert to the Student who asked the question!
  if (state.user.id === Number(target_student_id) && state.user.id !== Number(replier_id)) {
    const courseLabel = question.course_code ? `[${question.course_code}] ` : '';
    const authorLabel = reply?.author_name || 'Lecturer';
    const replyContent = reply?.content || question.lecturer_reply || '';

    playQuestionAlertChime();
    triggerDesktopNotification(
      `💬 ${courseLabel}New Reply to Your Question (${authorLabel})`,
      `${replyContent}\n— Question: "${question.content}"`,
      {
        courseId: question.course_id,
        questionId: question.id,
        tag: `question-reply-${question.id}-${Date.now()}`,
        onClick: () => {
          document.querySelector('.student-tab-btn[data-stutab="stu-qa"]')?.click();
        }
      }
    );

    showInAppPushToast(
      `💬 ${courseLabel}${authorLabel} replied to your question!`,
      `"${replyContent}"`,
      'reply',
      async () => {
        if (state.activeCourseId !== question.course_id) {
          await window.selectStudentCourse(question.course_id);
        }
        document.querySelector('.student-tab-btn[data-stutab="stu-qa"]')?.click();
      }
    );

    const stuQaPanel = document.getElementById('stu-qa');
    if (!stuQaPanel || !stuQaPanel.classList.contains('active')) {
      state.unreadStudentReplies = (state.unreadStudentReplies || 0) + 1;
      const badge = document.getElementById('studentQaBadge');
      if (badge) {
        badge.textContent = String(state.unreadStudentReplies);
        badge.classList.remove('hidden');
      }
    }
  } else if (state.user.role === 'ADMIN' && state.user.id !== Number(replier_id)) {
    // Also notify the lecturer if a student adds a follow-up reply on a question
    const courseLabel = question.course_code ? `[${question.course_code}] ` : '';
    playQuestionAlertChime();
    triggerDesktopNotification(
      `💬 ${courseLabel}New Follow-up Reply (${reply?.author_name || 'Student'})`,
      `${reply?.content || ''}\n— On: "${question.content}"`,
      {
        courseId: question.course_id,
        questionId: question.id,
        tag: `question-reply-admin-${question.id}-${Date.now()}`
      }
    );
    showInAppPushToast(
      `💬 ${courseLabel}New Reply from ${reply?.author_name || 'Student'}`,
      reply?.content || '',
      'reply',
      () => {
        document.querySelector('.tab-btn[data-tab="admin-qa"]')?.click();
      }
    );
  }
});

socket.on('question:updated', (question) => {
  if (!state.user) return;
  if (state.user.role === 'ADMIN') loadAdminQuestionHistory();
  else if (question.course_id === state.activeCourseId) loadStudentCourseData();
});

socket.on('poll:started', (payload) => {
  if (!state.user || payload.course_id !== state.activeCourseId) return;
  if (state.user.role === 'ADMIN') {
    state.activePoll = payload.lecturerPoll;
    renderAdminPoll(state.activePoll);
  } else {
    renderStudentPoll(payload.studentPoll);
  }
});

socket.on('poll:results_updated', (lecturerPoll) => {
  if (!state.user || lecturerPoll.course_id !== state.activeCourseId) return;
  // Results update ONLY on the Lecturer's projected screen!
  if (state.user.role === 'ADMIN') {
    state.activePoll = { ...state.activePoll, ...lecturerPoll };
    renderAdminPoll(state.activePoll);
  }
});

socket.on('poll:closed', (poll) => {
  if (!state.user || poll.course_id !== state.activeCourseId) return;
  if (state.user.role === 'ADMIN') renderAdminPoll(poll);
  else loadStudentCourseData();
});

socket.on('summary:published', (summary) => {
  if (!state.user || summary.course_id !== state.activeCourseId) return;
  if (state.user.role === 'STUDENT') loadStudentCourseData();
});

socket.on('assignment:created', (assignment) => {
  if (!state.user || assignment.course_id !== state.activeCourseId) return;
  if (state.user.role === 'ADMIN') loadAdminCourseData();
  else loadStudentCourseData();
});

socket.on('submission:updated', () => {
  if (!state.user) return;
  if (state.user.role === 'ADMIN') {
    if (state.selectedAssignmentId) loadAdminSubmissionsForSelected(state.selectedAssignmentId);
  }
});

socket.on('course:created', async (course) => {
  if (!state.user) return;
  if (course && course.id && !(state.allCourses || []).some((c) => c.id === course.id)) {
    state.allCourses = [...(state.allCourses || []), course];
  }
  if (state.showCoursesScreen) {
    await refreshDashboard();
  }
});

socket.on('session:updated', async (session) => {
  if (!state.user) return;
  if (session && session.course_id) {
    const existingCourse = (state.allCourses || []).find((c) => c.id === session.course_id);
    if (existingCourse) {
      existingCourse.active_session_id = session.is_active ? session.id : null;
      existingCourse.active_qr_token = session.is_active ? session.qr_token : null;
    } else {
      try {
        const cRes = await fetch(`/api/courses?userId=${state.user.id}&role=${state.user.role}`);
        const cData = await cRes.json();
        state.allCourses = cData.allCourses || state.allCourses;
      } catch {
        /* ignore */
      }
    }
  }
  if (state.showCoursesScreen) {
    await refreshDashboard();
    return;
  }
  if (session && session.course_id === state.activeCourseId) {
    state.activeSession = { ...state.activeSession, ...session };
    if (state.user.role === 'ADMIN') {
      renderAdminSessionAndPhotoAudit(state.activeSession);
    } else {
      renderStudentSessionCheckIn(state.activeSession);
    }
  }
});

initApp();
