(() => {
  'use strict';

  const $ = (selector) => document.querySelector(selector);
  const canvas = $('#board');
  const context = canvas.getContext('2d');
  const video = $('#camera-video');
  const scanCanvas = document.createElement('canvas');
  scanCanvas.width = 160;
  scanCanvas.height = 90;
  const scanContext = scanCanvas.getContext('2d', { willReadFrequently: true });
  const overlay = $('#camera-overlay');
  const overlayContext = overlay.getContext('2d');
  const legacySaveKey = 'chalkboard-project-v1';
  const usersKey = 'chalkboard-users-v1';
  const sessionKey = 'chalkboard-session-v1';
  const historyLimit = 30;
  const calibrationNames = ['Top left', 'Top right', 'Bottom right', 'Bottom left'];
  const boardCorners = [[0.02, 0.02], [0.98, 0.02], [0.98, 0.98], [0.02, 0.98]];

  let model = { id: '', title: 'Untitled lesson', background: 'paper', pages: [{ strokes: [] }], pageIndex: 0 };
  let activeUser = null;
  let authMode = 'login';
  let activeTool = 'pen';
  let activeColor = '#173c33';
  let strokeSize = 5;
  let activeStroke = null;
  let saveTimer = null;
  let toastTimer = null;
  let cameraStream = null;
  let screenStream = null;
  let presentationIndex = 0;
  let presentationType = 'board';
  let pptxViewer = null;
  let currentPptxName = '';
  let currentPptxText = '';
  let trackingFrame = 0;
  let lastPointerTime = 0;
  let homography = null;
  let cameraPoint = null;
  let cameraPointAt = 0;
  let calibrationPoints = [];
  let calibrationStep = 0;
  let irThreshold = 220;
  let pointerWasDown = false;
  let lastScanAt = 0;

  const currentPage = () => model.pages[model.pageIndex];

  function makeId() {
    return crypto.randomUUID ? crypto.randomUUID() : `lesson-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }

  function historyKey() { return `chalkboard-history-v1:${activeUser.email}`; }
  function currentLessonKey() { return `chalkboard-current-v1:${activeUser.email}`; }

  function readHistory() {
    if (!activeUser) return [];
    try {
      const entries = JSON.parse(localStorage.getItem(historyKey()) || '[]');
      return Array.isArray(entries) ? entries.filter((entry) => entry && entry.id && Array.isArray(entry.pages)) : [];
    } catch (_) { return []; }
  }

  function saveLessonNow() {
    if (!activeUser) return;
    clearTimeout(saveTimer);
    try {
      if (!model.id) model.id = makeId();
      model.updatedAt = new Date().toISOString();
      const entries = readHistory().filter((entry) => entry.id !== model.id);
      entries.unshift(JSON.parse(JSON.stringify(model)));
      localStorage.setItem(historyKey(), JSON.stringify(entries.slice(0, historyLimit)));
      localStorage.setItem(currentLessonKey(), model.id);
      setSaveState('saved');
    } catch (_) {
      setSaveState('saved');
      showToast('Browser storage is full. Export this lesson to keep a copy.');
    }
  }

  function showToast(message) {
    const toast = $('#toast');
    toast.textContent = message;
    toast.classList.add('visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('visible'), 2600);
  }

  function setSaveState(state) {
    const item = $('#save-status');
    item.classList.toggle('saving', state === 'saving');
    item.innerHTML = state === 'saving' ? '<i></i> Saving…' : '<i></i> Saved on this device';
  }

  function scheduleSave() {
    if (!activeUser) return;
    setSaveState('saving');
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveLessonNow, 350);
  }

  function loadLesson() {
    try {
      let entries = readHistory();
      const selectedId = localStorage.getItem(currentLessonKey());
      let saved = entries.find((entry) => entry.id === selectedId) || entries[0];

      // Bring forward lessons from the pre-login prototype for the first local account.
      if (!saved) {
        const legacy = JSON.parse(localStorage.getItem(legacySaveKey) || 'null');
        if (legacy && Array.isArray(legacy.pages) && legacy.pages.length) {
          model = { ...model, ...legacy, id: makeId(), title: legacy.title || 'Imported lesson' };
          saveLessonNow();
          localStorage.removeItem(legacySaveKey);
          entries = readHistory();
          saved = entries[0];
        }
      }

      if (saved && Array.isArray(saved.pages) && saved.pages.length) {
        model = { ...model, ...saved, pageIndex: Math.min(saved.pageIndex || 0, saved.pages.length - 1) };
      } else {
        model = { id: makeId(), title: 'Untitled lesson', background: 'paper', pages: [{ strokes: [] }], pageIndex: 0 };
        saveLessonNow();
      }
    } catch (_) {
      showToast('Saved lesson could not be read. A new board is ready.');
      model = { id: makeId(), title: 'Untitled lesson', background: 'paper', pages: [{ strokes: [] }], pageIndex: 0 };
    }
    $('#lesson-name').value = model.title || 'Untitled lesson';
    $('#welcome-hint').classList.toggle('hidden', currentPage().strokes.length > 0);
    setBackground(model.background || 'paper');
    updatePageLabels();
  }

  function readUsers() {
    try {
      const accounts = JSON.parse(localStorage.getItem(usersKey) || '[]');
      return Array.isArray(accounts) ? accounts : [];
    } catch (_) { return []; }
  }

  function bytesToBase64(bytes) {
    return btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''));
  }

  async function passwordVerifier(password, saltText) {
    if (!crypto.subtle) throw new Error('Secure password hashing is unavailable. Run this project on localhost or HTTPS.');
    const salt = Uint8Array.from(atob(saltText), (char) => char.charCodeAt(0));
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: 180000, hash: 'SHA-256' }, key, 256);
    return bytesToBase64(new Uint8Array(bits));
  }

  function setAuthMode(mode) {
    authMode = mode;
    const creating = mode === 'signup';
    $('#auth-title').textContent = creating ? 'Create teacher account' : 'Teacher sign in';
    $('#auth-submit').textContent = creating ? 'Create account' : 'Sign in';
    $('#auth-toggle').textContent = creating ? 'Already have an account? Sign in' : 'New teacher? Create a local account';
    $('#auth-confirm-row').hidden = !creating;
    $('#auth-confirm-password').required = creating;
    $('#auth-password').autocomplete = creating ? 'new-password' : 'current-password';
    $('#auth-message').textContent = '';
    $('#auth-message').classList.remove('error');
  }

  function enterApp(account) {
    activeUser = account;
    $('#login-screen').hidden = true;
    $('#app-shell').hidden = false;
    $('#teacher-label').textContent = account.email;
    loadLesson();
    redraw();
    resizeCanvas();
    $('#welcome-hint').classList.toggle('hidden', currentPage().strokes.length > 0);
    renderHistory();
  }

  function bootAuth() {
    const email = (sessionStorage.getItem(sessionKey) || '').toLowerCase();
    const account = readUsers().find((item) => item.email === email);
    if (account) enterApp(account);
    else {
      sessionStorage.removeItem(sessionKey);
      $('#login-screen').hidden = false;
      $('#app-shell').hidden = true;
    }
  }

  $('#auth-toggle').addEventListener('click', () => setAuthMode(authMode === 'login' ? 'signup' : 'login'));
  $('#auth-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const email = $('#auth-email').value.trim().toLowerCase();
    const password = $('#auth-password').value;
    const message = $('#auth-message');
    const submit = $('#auth-submit');
    message.textContent = '';
    message.classList.remove('error');
    submit.disabled = true;
    try {
      const accounts = readUsers();
      let account = accounts.find((item) => item.email === email);
      if (authMode === 'signup') {
        if (password.length < 8) throw new Error('Use a password with at least 8 characters.');
        if (password !== $('#auth-confirm-password').value) throw new Error('The passwords do not match.');
        if (account) throw new Error('An account with this email already exists on this browser.');
        const salt = bytesToBase64(crypto.getRandomValues(new Uint8Array(16)));
        account = { email, salt, verifier: await passwordVerifier(password, salt), createdAt: new Date().toISOString() };
        accounts.push(account);
        localStorage.setItem(usersKey, JSON.stringify(accounts));
      } else {
        if (!account) throw new Error('No local account was found. Choose “Create a local account” first.');
        const verifier = await passwordVerifier(password, account.salt);
        if (verifier !== account.verifier) throw new Error('Email or password is incorrect.');
      }
      sessionStorage.setItem(sessionKey, account.email);
      $('#auth-password').value = '';
      $('#auth-confirm-password').value = '';
      enterApp(account);
    } catch (error) {
      message.textContent = error.message || 'Could not sign in on this browser.';
      message.classList.add('error');
    } finally {
      submit.disabled = false;
    }
  });

  $('#logout-button').addEventListener('click', () => {
    saveLessonNow();
    stopScreenShare();
    closePresentation();
    if (cameraStream) {
      cameraStream.getTracks().forEach((track) => track.stop());
      cameraStream = null;
      cancelAnimationFrame(trackingFrame);
    }
    homography = null;
    cameraPoint = null;
    pointerWasDown = false;
    $('#camera-status').classList.remove('connected');
    $('#camera-status').innerHTML = '<i></i> Mouse / touch';
    $('#board-mode').textContent = 'Ready to teach';
    sessionStorage.removeItem(sessionKey);
    activeUser = null;
    $('#app-shell').hidden = true;
    $('#login-screen').hidden = false;
    setAuthMode('login');
    $('#auth-email').focus();
  });

  function formatLessonDate(value) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? 'Saved on this device' : date.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
  }

  function renderHistory() {
    const list = $('#history-list');
    if (!list || !activeUser) return;
    const query = ($('#history-search')?.value || '').trim().toLowerCase();
    const entries = readHistory().filter((entry) => (entry.title || 'Untitled lesson').toLowerCase().includes(query));
    list.replaceChildren();
    if (!entries.length) {
      const empty = document.createElement('p');
      empty.className = 'history-empty';
      empty.textContent = query ? 'No lessons match this search.' : 'No previous lessons yet. Your lessons will appear here as you teach.';
      list.append(empty);
      return;
    }
    for (const entry of entries) {
      const row = document.createElement('article');
      row.className = 'history-item';
      const details = document.createElement('div');
      details.className = 'history-details';
      const title = document.createElement('strong');
      title.textContent = entry.title || 'Untitled lesson';
      const metadata = document.createElement('small');
      metadata.textContent = `${formatLessonDate(entry.updatedAt)} · ${(entry.pages || []).length} ${(entry.pages || []).length === 1 ? 'page' : 'pages'}`;
      details.append(title, metadata);
      const actions = document.createElement('div');
      actions.className = 'history-item-actions';
      const open = document.createElement('button');
      open.type = 'button'; open.className = 'button primary'; open.textContent = 'Open';
      open.addEventListener('click', () => openHistoryLesson(entry.id));
      const remove = document.createElement('button');
      remove.type = 'button'; remove.className = 'button quiet'; remove.textContent = 'Delete';
      remove.addEventListener('click', () => deleteHistoryLesson(entry.id));
      actions.append(open, remove);
      row.append(details, actions);
      list.append(row);
    }
  }

  function openHistoryLesson(id) {
    const entry = readHistory().find((item) => item.id === id);
    if (!entry) return;
    model = { ...entry, pageIndex: Math.min(entry.pageIndex || 0, Math.max(0, entry.pages.length - 1)) };
    localStorage.setItem(currentLessonKey(), model.id);
    $('#lesson-name').value = model.title || 'Untitled lesson';
    setBackground(model.background || 'paper');
    redraw(); updatePageLabels();
    $('#welcome-hint').classList.toggle('hidden', currentPage().strokes.length > 0);
    $('#history-dialog').close();
    showToast('Previous lesson opened.');
  }

  function deleteHistoryLesson(id) {
    if (!window.confirm('Delete this saved lesson from this browser?')) return;
    const remaining = readHistory().filter((entry) => entry.id !== id);
    localStorage.setItem(historyKey(), JSON.stringify(remaining));
    if (localStorage.getItem(currentLessonKey()) === id) {
      if (remaining.length) openHistoryLesson(remaining[0].id);
      else {
        model = { id: makeId(), title: 'Untitled lesson', background: 'paper', pages: [{ strokes: [] }], pageIndex: 0 };
        $('#lesson-name').value = model.title;
        setBackground(model.background); redraw(); updatePageLabels(); saveLessonNow();
      }
    }
    renderHistory();
  }

  function startNewLesson() {
    saveLessonNow();
    model = { id: makeId(), title: 'Untitled lesson', background: 'paper', pages: [{ strokes: [] }], pageIndex: 0 };
    $('#lesson-name').value = model.title;
    setBackground(model.background);
    redraw(); updatePageLabels();
    $('#welcome-hint').classList.remove('hidden');
    saveLessonNow();
    renderHistory();
    $('#history-dialog').close();
    showToast('New lesson started.');
  }

  $('#history-button').addEventListener('click', () => { renderHistory(); $('#history-dialog').showModal(); });
  $('#history-new-button').addEventListener('click', startNewLesson);
  $('#new-lesson-button').addEventListener('click', startNewLesson);
  $('#history-search').addEventListener('input', renderHistory);

  function renderPresentation() {
    const target = $('#presentation-canvas');
    const pptxTarget = $('#pptx-presentation');
    if (presentationType === 'pptx') {
      target.hidden = true;
      pptxTarget.hidden = false;
      $('#presentation-title').textContent = currentPptxName || 'PowerPoint presentation';
      $('#presentation-count').textContent = `Slide ${presentationIndex + 1} / ${pptxViewer?.slideCount || 1}`;
      if (pptxViewer) pptxViewer.goToSlide(presentationIndex).catch(() => showToast('Could not open that PowerPoint slide.'));
      return;
    }
    target.hidden = false;
    pptxTarget.hidden = true;
    const ratio = Math.max(1, Math.min(window.devicePixelRatio || 1, 2));
    const rect = target.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    target.width = Math.round(rect.width * ratio);
    target.height = Math.round(rect.height * ratio);
    const ctx = target.getContext('2d');
    const style = model.background || 'paper';
    ctx.fillStyle = style === 'dark' ? '#173c33' : '#fffef9';
    ctx.fillRect(0, 0, target.width, target.height);
    if (style === 'grid') {
      ctx.strokeStyle = '#dfe7df'; ctx.lineWidth = 1;
      const step = Math.max(24, Math.round(target.width / 28));
      for (let x = 0; x < target.width; x += step) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, target.height); ctx.stroke(); }
      for (let y = 0; y < target.height; y += step) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(target.width, y); ctx.stroke(); }
    }
    const strokes = model.pages[presentationIndex]?.strokes || [];
    for (const stroke of strokes) {
      if (!stroke.points?.length) continue;
      ctx.save(); ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      ctx.lineWidth = (stroke.size || 5) * ratio; ctx.globalAlpha = stroke.tool === 'highlighter' ? .27 : 1;
      ctx.strokeStyle = stroke.tool === 'eraser' ? (style === 'dark' ? '#173c33' : '#fffef9') : (stroke.color || '#173c33');
      ctx.beginPath();
      stroke.points.forEach((pt, i) => i ? ctx.lineTo(pt.x * target.width, pt.y * target.height) : ctx.moveTo(pt.x * target.width, pt.y * target.height));
      if (stroke.points.length === 1) ctx.lineTo(stroke.points[0].x * target.width + .1, stroke.points[0].y * target.height + .1);
      ctx.stroke(); ctx.restore();
    }
    $('#presentation-title').textContent = model.title || 'Lesson presentation';
    $('#presentation-count').textContent = `Page ${presentationIndex + 1} / ${model.pages.length}`;
  }

  async function shareScreen() {
    if (!navigator.mediaDevices?.getDisplayMedia) {
      showToast('Screen sharing is unavailable. Use a recent browser on localhost or HTTPS.'); return;
    }
    try {
      screenStream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
      $('#screen-share-button').textContent = 'Stop sharing';
      $('#presentation-share').textContent = 'Stop sharing';
      $('#screen-share-status').hidden = false;
      showToast('Screen capture is active from the source selected in the browser.');
      screenStream.getVideoTracks()[0].addEventListener('ended', stopScreenShare, { once: true });
    } catch (error) {
      screenStream = null;
      if (error.name !== 'NotAllowedError') showToast('Could not start screen sharing in this browser.');
    }
  }

  function stopScreenShare() {
    if (screenStream) screenStream.getTracks().forEach((track) => track.stop());
    screenStream = null;
    $('#screen-share-status').hidden = true;
    $('#screen-share-button').textContent = 'Share screen';
    $('#presentation-share').textContent = 'Share screen';
  }

  $('#screen-share-button').addEventListener('click', () => screenStream ? stopScreenShare() : shareScreen());
  $('#presentation-share').addEventListener('click', () => screenStream ? stopScreenShare() : shareScreen());
  $('#stop-screen-share-button').addEventListener('click', stopScreenShare);
  $('#present-button').addEventListener('click', async () => {
    saveLessonNow(); presentationType = 'board'; presentationIndex = model.pageIndex || 0;
    $('#presentation').hidden = false;
    renderPresentation();
    try { await document.documentElement.requestFullscreen?.(); } catch (_) { /* Fullscreen may require browser permission. */ }
  });
  function closePresentation() {
    $('#presentation').hidden = true;
    if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
  }
  function movePresentation(delta) {
    const lastIndex = presentationType === 'pptx' ? Math.max(0, (pptxViewer?.slideCount || 1) - 1) : model.pages.length - 1;
    presentationIndex = Math.max(0, Math.min(lastIndex, presentationIndex + delta));
    renderPresentation();
  }
  $('#presentation-exit').addEventListener('click', closePresentation);
  $('#presentation-prev').addEventListener('click', () => movePresentation(-1));
  $('#presentation-next').addEventListener('click', () => movePresentation(1));
  $('#presentation').addEventListener('click', (event) => { if (event.target.id === 'presentation') movePresentation(1); });
  document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement && !$('#presentation').hidden) $('#presentation').hidden = true; });
  document.addEventListener('keydown', (event) => {
    if ($('#presentation').hidden) return;
    if (event.key === 'ArrowRight' || event.key === 'PageDown' || event.key === ' ') { event.preventDefault(); movePresentation(1); }
    if (event.key === 'ArrowLeft' || event.key === 'PageUp') { event.preventDefault(); movePresentation(-1); }
    if (event.key === 'Escape') closePresentation();
  });
  window.addEventListener('resize', () => { if (!$('#presentation').hidden) renderPresentation(); });

  $('#open-ppt-button').addEventListener('click', () => $('#pptx-file-input').click());
  $('#pptx-file-input').addEventListener('change', async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.pptx')) { showToast('Choose a .pptx PowerPoint file.'); return; }
    if (file.size > 100 * 1024 * 1024) { showToast('Choose a PowerPoint file smaller than 100 MB.'); return; }
    currentPptxText = '';
    $('#presentation').hidden = false;
    presentationType = 'pptx'; presentationIndex = 0;
    $('#presentation-title').textContent = file.name;
    currentPptxName = file.name;
    $('#presentation-count').textContent = 'Loading slides…';
    $('#presentation-canvas').hidden = true;
    $('#pptx-presentation').hidden = false;
    $('#pptx-presentation').replaceChildren();
    try {
      if (pptxViewer) { pptxViewer.destroy(); pptxViewer = null; }
      const { PptxViewer, RECOMMENDED_ZIP_LIMITS, buildTextIndex } = await import('./vendor/pptx-renderer/pptx-renderer.browser.js');
      const buffer = await file.arrayBuffer();
      pptxViewer = await PptxViewer.open(buffer, $('#pptx-presentation'), {
        renderMode: 'slide', zipLimits: RECOMMENDED_ZIP_LIMITS, externalMedia: 'block', pdfjs: false,
      });
      currentPptxText = buildTextIndex(pptxViewer.presentationData)
        .sort((a, b) => a.slideIndex - b.slideIndex)
        .map((entry) => entry.text.trim())
        .filter(Boolean)
        .join('\n');
      presentationIndex = Math.min(pptxViewer.currentSlideIndex || 0, pptxViewer.slideCount - 1);
      renderPresentation();
      showToast(currentPptxText ? 'PowerPoint is ready. Its slide text can be used to make lesson notes.' : 'PowerPoint is ready to present. No extractable slide text was found.');
      try { await document.documentElement.requestFullscreen?.(); } catch (_) { /* Browser may keep the windowed presentation. */ }
    } catch (error) {
      console.error('PowerPoint presentation could not be opened.', error);
      pptxViewer?.destroy(); pptxViewer = null;
      $('#presentation').hidden = true;
      presentationType = 'board';
      currentPptxText = '';
      const detail = String(error?.message || error || 'Unknown renderer error').replace(/\s+/g, ' ').slice(0, 120);
      showToast(`Could not open PowerPoint: ${detail}`);
    }
  });

  $('#notes-button').addEventListener('click', () => {
    $('#notes-source').value = model.notesSource || '';
    $('#notes-result').value = model.notes || '';
    $('#notes-result-wrap').hidden = !model.notes;
    $('#notes-dialog').showModal();
  });
  $('#use-pptx-notes-button').addEventListener('click', () => {
    if (!currentPptxText) { showToast('Open a text-based .pptx presentation first.'); return; }
    $('#notes-source').value = currentPptxText;
    $('#notes-source').focus();
    showToast('Slide text added. Review it, then generate notes.');
  });
  function makeNotes(source) {
    const sentences = [...new Set(source.split(/\r?\n+|(?<=[.!?])\s+/).map((s) => s.replace(/\s+/g, ' ').trim()).filter((s) => s.length > 18))];
    if (!sentences.length) return `Lesson: ${model.title || 'Untitled lesson'}\n\nSummary\n${source.trim()}\n\nKey points\n• Review the source text and identify its main ideas.\n\nReview questions\n• What is the main idea of this lesson?`;
    const stopWords = new Set('about after again also among because been before being between both could does doing down during each few from further have having here into itself just more most other over same should some such than that their them then there these they this those through under until very what when where which while with would your lesson topic explain using used into onto'.split(' '));
    const tokens = (text) => (text.toLowerCase().match(/[a-z][a-z'-]{2,}/g) || []).filter((word) => !stopWords.has(word));
    const frequency = new Map();
    for (const word of tokens(source)) frequency.set(word, (frequency.get(word) || 0) + 1);
    const scored = sentences.map((text, index) => {
      const words = tokens(text);
      const weight = words.reduce((sum, word) => sum + Math.log1p(frequency.get(word) || 0), 0) / Math.sqrt(Math.max(words.length, 1));
      const position = index === 0 ? 0.35 : index < 3 ? 0.15 : 0;
      return { text, index, score: weight + position };
    });
    const picked = (limit) => scored.slice().sort((a, b) => b.score - a.score).slice(0, limit).sort((a, b) => a.index - b.index).map((item) => item.text);
    const summary = picked(3).join(' ');
    const points = picked(6).map((sentence) => `• ${sentence.replace(/[.!?]+$/, '')}`);
    const keywords = [...frequency.entries()].filter(([, count]) => count > 1).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([word]) => word);
    const questions = keywords.length
      ? keywords.map((word) => `• How does ${word} relate to the main idea of this lesson?`)
      : ['• What is the main idea of this lesson?', '• Which key point needs an example or further explanation?'];
    return `Lesson: ${model.title || 'Untitled lesson'}\n\nSummary\n${summary}\n\nKey points\n${points.join('\n')}\n\nReview questions\n${questions.join('\n')}`;
  }
  $('#generate-notes-button').addEventListener('click', () => {
    const source = $('#notes-source').value.trim();
    if (!source) { showToast('Add lesson text or a transcript first.'); $('#notes-source').focus(); return; }
    model.notesSource = source;
    model.notes = makeNotes(source);
    $('#notes-result').value = model.notes;
    $('#notes-result-wrap').hidden = false;
    saveLessonNow();
    showToast('Structured lesson notes generated and saved.');
  });
  $('#copy-notes-button').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText($('#notes-result').value); showToast('Notes copied.'); }
    catch (_) { $('#notes-result').select(); document.execCommand('copy'); showToast('Notes copied.'); }
  });
  $('#download-notes-button').addEventListener('click', () => {
    const blob = new Blob([$('#notes-result').value], { type: 'text/plain;charset=utf-8' });
    const link = document.createElement('a'); link.href = URL.createObjectURL(blob);
    link.download = `${(model.title || 'lesson').replace(/[^a-z0-9-_]+/gi, '-').toLowerCase()}-notes.txt`;
    link.click(); URL.revokeObjectURL(link.href);
  });

  function resizeCanvas() {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dpr = Math.max(1, Math.min(window.devicePixelRatio || 1, 2));
    const width = Math.round(rect.width * dpr);
    const height = Math.round(rect.height * dpr);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
      redraw();
    }
  }

  function drawStroke(stroke) {
    if (!stroke || !stroke.points || !stroke.points.length) return;
    const pts = stroke.points;
    context.save();
    context.lineCap = 'round';
    context.lineJoin = 'round';
    context.lineWidth = (stroke.size || 5) * (canvas.width / Math.max(1, canvas.clientWidth));
    if (stroke.tool === 'eraser') {
      context.globalCompositeOperation = 'destination-out';
      context.strokeStyle = 'rgba(0,0,0,1)';
    } else {
      context.globalCompositeOperation = 'source-over';
      context.strokeStyle = stroke.color || '#173c33';
      if (stroke.tool === 'highlighter') {
        context.globalAlpha = 0.27;
        context.lineWidth *= 3.4;
      }
    }
    context.beginPath();
    context.moveTo(pts[0].x * canvas.width, pts[0].y * canvas.height);
    if (pts.length === 1) {
      context.lineTo(pts[0].x * canvas.width + 0.01, pts[0].y * canvas.height + 0.01);
    } else {
      for (let i = 1; i < pts.length; i++) {
        const prev = pts[i - 1];
        const point = pts[i];
        const midX = (prev.x + point.x) * canvas.width / 2;
        const midY = (prev.y + point.y) * canvas.height / 2;
        context.quadraticCurveTo(prev.x * canvas.width, prev.y * canvas.height, midX, midY);
      }
      const last = pts[pts.length - 1];
      context.lineTo(last.x * canvas.width, last.y * canvas.height);
    }
    context.stroke();
    context.restore();
  }

  function redraw() {
    context.clearRect(0, 0, canvas.width, canvas.height);
    currentPage().strokes.forEach(drawStroke);
    if (activeStroke) drawStroke(activeStroke);
    $('#welcome-hint').classList.toggle('hidden', currentPage().strokes.length > 0 || !!activeStroke);
  }

  function boardPoint(event) {
    const rect = canvas.getBoundingClientRect();
    return { x: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)), y: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)) };
  }

  function beginStroke(point, source = 'pointer') {
    activeStroke = { tool: activeTool, color: activeColor, size: strokeSize, source, points: [point] };
    redraw();
  }

  function addPoint(point) {
    if (!activeStroke) return;
    const last = activeStroke.points[activeStroke.points.length - 1];
    const dx = point.x - last.x;
    const dy = point.y - last.y;
    if (dx * dx + dy * dy < 0.000003) return;
    activeStroke.points.push(point);
    redraw();
  }

  function finishStroke() {
    if (!activeStroke) return;
    currentPage().strokes.push(activeStroke);
    activeStroke = null;
    scheduleSave();
    redraw();
    updatePageLabels();
  }

  canvas.addEventListener('pointerdown', (event) => {
    if (cameraStream && event.pointerType === 'pen') return;
    event.preventDefault();
    canvas.setPointerCapture(event.pointerId);
    beginStroke(boardPoint(event));
  });
  canvas.addEventListener('pointermove', (event) => {
    if (activeStroke && activeStroke.source === 'pointer') addPoint(boardPoint(event));
  });
  canvas.addEventListener('pointerup', (event) => {
    if (activeStroke && activeStroke.source === 'pointer') finishStroke();
    try { canvas.releasePointerCapture(event.pointerId); } catch (_) { /* capture may already be released */ }
  });
  canvas.addEventListener('pointercancel', finishStroke);
  canvas.addEventListener('lostpointercapture', finishStroke);

  function selectTool(tool) {
    activeTool = tool;
    document.querySelectorAll('[data-tool]').forEach((button) => button.classList.toggle('active', button.dataset.tool === tool));
    canvas.style.cursor = tool === 'eraser' ? 'cell' : 'crosshair';
  }
  document.querySelectorAll('[data-tool]').forEach((button) => button.addEventListener('click', () => selectTool(button.dataset.tool)));
  document.querySelectorAll('.swatch').forEach((button) => button.addEventListener('click', () => {
    activeColor = button.dataset.color;
    document.querySelectorAll('.swatch').forEach((item) => item.classList.toggle('selected', item === button));
    if (activeTool === 'eraser') selectTool('pen');
  }));
  $('#stroke-size').addEventListener('input', (event) => {
    strokeSize = Number(event.target.value);
    $('#stroke-size-value').value = String(strokeSize);
  });
  $('#lesson-name').addEventListener('input', (event) => {
    model.title = event.target.value.trim() || 'Untitled lesson';
    scheduleSave();
  });
  $('#undo-button').addEventListener('click', () => {
    if (currentPage().strokes.length) {
      currentPage().strokes.pop();
      redraw(); scheduleSave(); updatePageLabels();
    }
  });
  $('#clear-button').addEventListener('click', () => {
    if (!currentPage().strokes.length || !window.confirm('Clear all ink from this page?')) return;
    currentPage().strokes = []; redraw(); scheduleSave(); updatePageLabels();
  });
  $('#dismiss-hint').addEventListener('click', () => $('#welcome-hint').classList.add('hidden'));
  $('#add-page-button').addEventListener('click', () => {
    model.pages.splice(model.pageIndex + 1, 0, { strokes: [] });
    model.pageIndex++; redraw(); updatePageLabels(); scheduleSave();
  });
  $('#previous-page').addEventListener('click', () => changePage(-1));
  $('#next-page').addEventListener('click', () => changePage(1));
  function changePage(delta) {
    const target = model.pageIndex + delta;
    if (target < 0 || target >= model.pages.length) return;
    model.pageIndex = target; redraw(); updatePageLabels(); scheduleSave();
  }
  function updatePageLabels() {
    $('#page-label').textContent = `Page ${model.pageIndex + 1}`;
    $('#page-count').textContent = `${model.pageIndex + 1} / ${model.pages.length}`;
    $('#previous-page').disabled = model.pageIndex === 0;
    $('#next-page').disabled = model.pageIndex === model.pages.length - 1;
  }

  function setBackground(style) {
    model.background = style;
    const wrap = $('#canvas-wrap');
    wrap.classList.toggle('dark-board', style === 'dark');
    wrap.classList.toggle('grid-board', style === 'grid');
    document.querySelectorAll('.background-choice').forEach((button) => button.classList.toggle('selected', button.dataset.background === style));
  }
  $('#background-button').addEventListener('click', () => $('#background-dialog').showModal());
  document.querySelectorAll('.background-choice').forEach((button) => button.addEventListener('click', () => {
    setBackground(button.dataset.background); $('#background-dialog').close(); scheduleSave();
  }));
  $('#fullscreen-button').addEventListener('click', async () => {
    try {
      if (!document.fullscreenElement) await document.documentElement.requestFullscreen();
      else await document.exitFullscreen();
    } catch (_) { showToast('Full screen is not available in this browser.'); }
  });

  function downloadBlob(filename, blob) {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url; anchor.download = filename; anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  $('#share-button').addEventListener('click', () => {
    const safeName = (model.title || 'lesson').trim().replace(/[^a-z0-9-_]+/gi, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'lesson';
    downloadBlob(`${safeName}.json`, new Blob([JSON.stringify(model, null, 2)], { type: 'application/json' }));
    showToast('Lesson exported as a JSON file.');
  });

  // A small, local k-nearest-neighbor model. The feature examples are generated
  // from ordinary geometric templates; no strokes leave this device.
  const trainingSet = [];
  const prototypes = {
    line: [[0.03, 0.04, 0.12, 0.02], [0.1, 0.03, 0.2, 0.01], [0.02, 0.08, 0.3, 0.04]],
    circle: [[0.82, 2.2, 0.96, 0.01], [0.72, 2.45, 0.97, 0.02], [0.9, 2.1, 0.95, 0.04]],
    rectangle: [[0.72, 2.45, 0.97, 4], [0.88, 2.65, 0.98, 4], [0.55, 2.4, 0.96, 4]],
    triangle: [[0.48, 2.6, 0.96, 3], [0.58, 2.8, 0.97, 3], [0.38, 2.55, 0.94, 3]],
  };
  Object.entries(prototypes).forEach(([label, rows]) => rows.forEach((features) => trainingSet.push({ label, features })));

  function strokeFeatures(points) {
    if (points.length < 4) return null;
    let minX = 1, minY = 1, maxX = 0, maxY = 0, pathLength = 0;
    points.forEach((p, i) => {
      minX = Math.min(minX, p.x); minY = Math.min(minY, p.y); maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y);
      if (i) pathLength += Math.hypot(p.x - points[i - 1].x, p.y - points[i - 1].y);
    });
    const width = Math.max(maxX - minX, 0.001), height = Math.max(maxY - minY, 0.001);
    const diagonal = Math.hypot(width, height);
    const start = points[0], end = points[points.length - 1];
    const closure = 1 - Math.min(1, Math.hypot(start.x - end.x, start.y - end.y) / (diagonal || 1));
    let area = 0;
    for (let i = 0; i < points.length; i++) {
      const a = points[i], b = points[(i + 1) % points.length];
      area += a.x * b.y - b.x * a.y;
    }
    const fillRatio = Math.min(1, Math.abs(area / 2) / (width * height));
    const corners = [];
    const stride = Math.max(1, Math.floor(points.length / 28));
    for (let i = stride; i < points.length - stride; i += stride) {
      const a = points[i - stride], b = points[i], c = points[i + stride];
      const v1 = [a.x - b.x, a.y - b.y], v2 = [c.x - b.x, c.y - b.y];
      const denom = Math.hypot(...v1) * Math.hypot(...v2);
      if (!denom) continue;
      const angle = Math.acos(Math.max(-1, Math.min(1, (v1[0] * v2[0] + v1[1] * v2[1]) / denom))) * 180 / Math.PI;
      if (angle < 138) corners.push(i);
    }
    const cornerCount = corners.filter((index, i) => i === 0 || index - corners[i - 1] > stride * 2).length;
    return [fillRatio, Math.min(4, pathLength / (diagonal || 1)), closure, Math.min(5, cornerCount)];
  }

  function predictShape(features, points) {
    const nearest = trainingSet.map((example) => ({ label: example.label, distance: Math.sqrt(example.features.reduce((sum, value, i) => sum + (value - features[i]) ** 2, 0)) }))
      .sort((a, b) => a.distance - b.distance).slice(0, 3);
    const votes = {};
    nearest.forEach((item) => { votes[item.label] = (votes[item.label] || 0) + 1 / (0.08 + item.distance); });
    const ranked = Object.entries(votes).sort((a, b) => b[1] - a[1]);
    const label = ranked[0][0];
    return { label, confidence: ranked[0][1] / nearest.reduce((sum, item) => sum + 1 / (0.08 + item.distance), 0), box: strokeBounds(points) };
  }
  function strokeBounds(points) {
    return points.reduce((box, p) => ({ minX: Math.min(box.minX, p.x), minY: Math.min(box.minY, p.y), maxX: Math.max(box.maxX, p.x), maxY: Math.max(box.maxY, p.y) }), { minX: 1, minY: 1, maxX: 0, maxY: 0 });
  }
  let pendingShape = null;
  $('#shape-button').addEventListener('click', () => {
    const last = currentPage().strokes[currentPage().strokes.length - 1];
    if (!last || last.tool === 'eraser') { showToast('Draw a line or shape first.'); return; }
    const features = strokeFeatures(last.points);
    if (!features) { showToast('Add a little more detail to that stroke.'); return; }
    const prediction = predictShape(features, last.points);
    if (prediction.confidence < 0.39) { showToast('The shape is uncertain. Leave your original ink as it is.'); return; }
    pendingShape = prediction;
    $('#suggestion-text').textContent = `Looks like a ${prediction.label} · ${Math.round(prediction.confidence * 100)}% match`;
    $('#shape-suggestion').hidden = false;
  });
  $('#dismiss-shape-button').addEventListener('click', () => { $('#shape-suggestion').hidden = true; pendingShape = null; });
  $('#apply-shape-button').addEventListener('click', () => {
    if (!pendingShape) return;
    const { minX, minY, maxX, maxY } = pendingShape.box;
    const midX = (minX + maxX) / 2, midY = (minY + maxY) / 2;
    let points = [];
    if (pendingShape.label === 'line') points = [{ x: minX, y: minY }, { x: maxX, y: maxY }];
    if (pendingShape.label === 'rectangle') points = [{ x: minX, y: minY }, { x: maxX, y: minY }, { x: maxX, y: maxY }, { x: minX, y: maxY }, { x: minX, y: minY }];
    if (pendingShape.label === 'triangle') points = [{ x: midX, y: minY }, { x: maxX, y: maxY }, { x: minX, y: maxY }, { x: midX, y: minY }];
    if (pendingShape.label === 'circle') points = Array.from({ length: 41 }, (_, i) => { const angle = i * Math.PI * 2 / 40; return { x: midX + (maxX - minX) / 2 * Math.cos(angle), y: midY + (maxY - minY) / 2 * Math.sin(angle) }; });
    const previous = currentPage().strokes[currentPage().strokes.length - 1];
    currentPage().strokes[currentPage().strokes.length - 1] = { ...previous, points };
    $('#shape-suggestion').hidden = true; pendingShape = null; redraw(); scheduleSave();
    showToast('Shape adjusted. Use Undo to restore your original stroke.');
  });

  async function startCamera() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showToast('Camera access needs a secure local address such as http://localhost.'); return;
    }
    try {
      cameraStream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'environment' }, audio: false });
      video.srcObject = cameraStream;
      await video.play();
      $('#camera-empty').classList.add('hidden');
      $('#begin-calibration-button').disabled = false;
      $('#start-camera-button').textContent = 'Camera connected';
      $('#start-camera-button').disabled = true;
      $('#camera-status').innerHTML = '<i></i> IR camera ready';
      $('#camera-status').classList.add('connected');
      $('#board-mode').textContent = 'Camera connected · calibrate the board';
      trackingFrame = requestAnimationFrame(trackIR);
      showToast('Camera connected. Calibrate the four board corners.');
    } catch (error) {
      showToast(error.name === 'NotAllowedError' ? 'Allow camera access to use the IR pen.' : 'Could not open the camera. Check that it is connected.');
    }
  }

  function detectBrightBlob() {
    if (!video.videoWidth || !video.videoHeight) return null;
    scanContext.drawImage(video, 0, 0, scanCanvas.width, scanCanvas.height);
    const image = scanContext.getImageData(0, 0, scanCanvas.width, scanCanvas.height);
    const { data, width, height } = image;
    const active = new Uint8Array(width * height);
    for (let i = 0, p = 0; i < data.length; i += 4, p++) {
      const r = data[i], g = data[i + 1], b = data[i + 2];
      if (r >= irThreshold && g >= irThreshold && b >= irThreshold && Math.max(r, g, b) - Math.min(r, g, b) < 45) active[p] = 1;
    }
    const visited = new Uint8Array(active.length);
    const queue = new Int32Array(active.length);
    let best = null;
    for (let start = 0; start < active.length; start++) {
      if (!active[start] || visited[start]) continue;
      let head = 0, tail = 0, sumX = 0, sumY = 0, minX = width, minY = height, maxX = 0, maxY = 0;
      queue[tail++] = start; visited[start] = 1;
      while (head < tail) {
        const index = queue[head++], x = index % width, y = Math.floor(index / width);
        sumX += x; sumY += y; minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx, ny = y + dy;
          if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
          const next = ny * width + nx;
          if (active[next] && !visited[next]) { visited[next] = 1; queue[tail++] = next; }
        }
      }
      const boxArea = (maxX - minX + 1) * (maxY - minY + 1);
      if (tail < 2 || tail > 180 || boxArea > 420) continue;
      const compactness = tail / boxArea;
      const score = compactness * Math.min(tail, 18);
      if (!best || score > best.score) best = { x: sumX / tail / width, y: sumY / tail / height, score };
    }
    return best;
  }

  function trackIR() {
    if (!cameraStream) return;
    const now = performance.now();
    if (now - lastScanAt < 45) { trackingFrame = requestAnimationFrame(trackIR); return; }
    lastScanAt = now;
    const blob = detectBrightBlob();
    drawCameraOverlay(blob);
    if (blob) {
      cameraPoint = blob;
      cameraPointAt = now;
      if (homography) {
        const point = transformPoint(blob, homography);
        if (point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1) {
          const dprPoint = { x: point.x, y: point.y };
          if (!pointerWasDown) beginStroke(dprPoint, 'ir'); else if (activeStroke && activeStroke.source === 'ir') addPoint(dprPoint);
          pointerWasDown = true;
          lastPointerTime = now;
        }
      }
    } else if (pointerWasDown && now - lastPointerTime > 140) {
      if (activeStroke && activeStroke.source === 'ir') finishStroke();
      pointerWasDown = false;
    }
    if (pointerWasDown && now - lastPointerTime > 160) {
      if (activeStroke && activeStroke.source === 'ir') finishStroke();
      pointerWasDown = false;
    }
    trackingFrame = requestAnimationFrame(trackIR);
  }

  function drawCameraOverlay(blob) {
    const rect = overlay.getBoundingClientRect();
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const w = Math.round(rect.width * dpr), h = Math.round(rect.height * dpr);
    if (overlay.width !== w || overlay.height !== h) { overlay.width = w; overlay.height = h; }
    overlayContext.clearRect(0, 0, w, h);
    if (blob) {
      overlayContext.fillStyle = '#ceff76';
      overlayContext.beginPath(); overlayContext.arc(blob.x * w, blob.y * h, 5 * dpr, 0, Math.PI * 2); overlayContext.fill();
      overlayContext.strokeStyle = '#ceff76'; overlayContext.lineWidth = 1 * dpr;
      overlayContext.beginPath(); overlayContext.arc(blob.x * w, blob.y * h, 11 * dpr, 0, Math.PI * 2); overlayContext.stroke();
    }
  }

  function computeHomography(source, destination) {
    const matrix = [], values = [];
    for (let i = 0; i < 4; i++) {
      const [x, y] = source[i], [u, v] = destination[i];
      matrix.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); values.push(u);
      matrix.push([0, 0, 0, x, y, 1, -v * x, -v * y]); values.push(v);
    }
    for (let col = 0; col < 8; col++) {
      let pivot = col;
      for (let row = col + 1; row < 8; row++) if (Math.abs(matrix[row][col]) > Math.abs(matrix[pivot][col])) pivot = row;
      [matrix[col], matrix[pivot]] = [matrix[pivot], matrix[col]]; [values[col], values[pivot]] = [values[pivot], values[col]];
      const divisor = matrix[col][col];
      if (Math.abs(divisor) < 1e-9) throw new Error('Camera corners are too close to calculate calibration.');
      for (let j = col; j < 8; j++) matrix[col][j] /= divisor; values[col] /= divisor;
      for (let row = 0; row < 8; row++) if (row !== col) {
        const factor = matrix[row][col];
        for (let j = col; j < 8; j++) matrix[row][j] -= factor * matrix[col][j];
        values[row] -= factor * values[col];
      }
    }
    return [...values, 1];
  }
  function transformPoint(point, h) {
    const denominator = h[6] * point.x + h[7] * point.y + 1;
    return { x: (h[0] * point.x + h[1] * point.y + h[2]) / denominator, y: (h[3] * point.x + h[4] * point.y + h[5]) / denominator };
  }

  $('#camera-button').addEventListener('click', () => $('#camera-dialog').showModal());
  $('#start-camera-button').addEventListener('click', startCamera);
  $('#threshold-range').addEventListener('input', (event) => {
    irThreshold = Number(event.target.value); $('#threshold-value').value = String(irThreshold);
  });
  $('#begin-calibration-button').addEventListener('click', () => {
    if (!cameraStream) return;
    calibrationPoints = []; calibrationStep = 0; homography = null;
    $('#calibration-instructions').hidden = false;
    $('#board-calibration-target').hidden = false;
    $('#start-camera-button').closest('.dialog-actions').style.display = 'none';
    updateCalibrationCopy();
  });
  function updateCalibrationCopy() {
    $('#calibration-step').textContent = `${calibrationStep + 1} of 4`;
    $('#calibration-target-name').textContent = calibrationNames[calibrationStep] || 'Complete';
    $('#capture-point-button').textContent = calibrationStep < 4 ? `Capture ${calibrationNames[calibrationStep].toLowerCase()}` : 'Complete calibration';
    const target = boardCorners[calibrationStep];
    const marker = $('#board-calibration-target');
    if (target) {
      marker.hidden = false;
      marker.style.left = `${target[0] * 100}%`;
      marker.style.top = `${target[1] * 100}%`;
    } else marker.hidden = true;
  }
  $('#capture-point-button').addEventListener('click', () => {
    if (performance.now() - cameraPointAt > 250 || !cameraPoint) { showToast('No bright IR point found. Aim the lit pen at the corner and lower the threshold if needed.'); return; }
    calibrationPoints.push([cameraPoint.x, cameraPoint.y]);
    calibrationStep++;
    if (calibrationStep < 4) updateCalibrationCopy();
    else {
      try {
        homography = computeHomography(calibrationPoints, boardCorners);
        $('#calibration-instructions').hidden = true;
        $('#start-camera-button').closest('.dialog-actions').style.display = '';
        $('#board-mode').textContent = 'IR pen calibrated';
        $('#camera-dialog').close();
        showToast('Board calibrated. Point the lit IR pen to write.');
      } catch (error) {
        calibrationPoints = []; calibrationStep = 0; updateCalibrationCopy(); showToast(error.message);
      }
    }
  });
  $('#reset-calibration-button').addEventListener('click', () => { calibrationPoints = []; calibrationStep = 0; updateCalibrationCopy(); });
  $('#camera-dialog').addEventListener('close', () => {
    $('#board-calibration-target').hidden = true;
    if (cameraStream && !homography) $('#board-mode').textContent = 'Camera connected · calibration needed';
  });

  window.addEventListener('keydown', (event) => {
    const target = event.target;
    if (target && ['INPUT', 'TEXTAREA'].includes(target.tagName)) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') { event.preventDefault(); $('#undo-button').click(); return; }
    const key = event.key.toLowerCase();
    if (key === 'p') selectTool('pen');
    if (key === 'h') selectTool('highlighter');
    if (key === 'e') selectTool('eraser');
  });
  window.addEventListener('resize', resizeCanvas);
  document.addEventListener('visibilitychange', () => { if (document.hidden) scheduleSave(); });
  window.addEventListener('beforeunload', () => { if (cameraStream) cameraStream.getTracks().forEach((track) => track.stop()); });

  bootAuth();
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    window.addEventListener('load', () => navigator.serviceWorker.register('./service-worker.js').catch(() => {}));
  }
})();
