/* IAF Group Y - student view (no login: tap your name) */
(function () {
  'use strict';

  var LS_KEY = 'iaf_student';
  var LETTERS = ['A', 'B', 'C', 'D'];
  var BASE = window.APP_BASE || '';
  var state = {
    student: null,
    students: [],
    homeworks: [],
    hw: null,          // { homework, questions, completion }
    answers: {},       // { qid: 'A' }
    results: {},       // { qid: {given, correct_answer, is_correct, explanation} } after submit
    showKey: false,
    pendingHwId: null,
    busy: false
  };

  function $(id) { return document.getElementById(id); }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function nl2br(s) { return esc(s).replace(/\n/g, '<br>'); }

  function api(path, opts) {
    opts = opts || {};
    opts.headers = Object.assign({ 'Content-Type': 'application/json' }, opts.headers || {});
    opts.credentials = 'same-origin';
    return fetch(BASE + path, opts).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok) { throw new Error(data.error || ('Request failed (' + res.status + ')')); }
        return data;
      });
    });
  }

  var toastTimer = null;
  function toast(msg, kind) {
    var t = $('toast');
    t.textContent = msg;
    t.className = 'toast ' + (kind || '');
    t.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.add('hidden'); }, 2600);
  }

  function fmtDate(iso) {
    if (!iso) { return ''; }
    var d = new Date(iso);
    if (isNaN(d.getTime())) { return iso; }
    var months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return d.getDate() + ' ' + months[d.getMonth()] + ' ' + d.getFullYear();
  }

  function modeLabel(mode) { return mode === 'tap' ? 'Tap to answer' : 'Sheet'; }

  function initials(name) {
    return String(name || '?').split(/\s+/).slice(0, 2).map(function (w) { return w.charAt(0).toUpperCase(); }).join('');
  }

  function statusChip(st) {
    if (st === 'done') { return '<span class="chip ok">Done</span>'; }
    if (st === 'seen') { return '<span class="chip warn">Seen</span>'; }
    return '<span class="chip">Pending</span>';
  }

  function hidFromPath() {
    var p = location.pathname;
    if (BASE && p.indexOf(BASE) === 0) { p = p.slice(BASE.length); }
    var m = p.match(/^\/h\/(\d+)\/?$/);
    return m ? parseInt(m[1], 10) : null;
  }

  function showView(name) {
    ['view-pick', 'view-list', 'view-hw'].forEach(function (id) {
      $(id).classList.toggle('hidden', id !== name);
    });
    window.scrollTo(0, 0);
  }

  /* ------------------------------------------------------------ name picker */

  function showPick() {
    var list = $('picker-list');
    list.innerHTML = '';
    state.students.forEach(function (name) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'picker-btn';
      b.innerHTML = '<span class="avatar">' + esc(initials(name)) + '</span><span>' + esc(name) + '</span>';
      b.addEventListener('click', function () { pickStudent(name); });
      list.appendChild(b);
    });
    $('picker-empty').classList.toggle('hidden', state.students.length > 0);
    $('who-chip').classList.add('hidden');
    $('switch-btn').classList.add('hidden');
    showView('view-pick');
  }

  function pickStudent(name) {
    state.student = name;
    try { localStorage.setItem(LS_KEY, name); } catch (e) { /* private mode */ }
    var hid = state.pendingHwId || hidFromPath();
    if (hid) {
      state.pendingHwId = null;
      openHw(hid, true);
    } else {
      showList();
    }
  }

  function switchStudent() {
    state.student = null;
    state.pendingHwId = null;
    state.hw = null;
    try { localStorage.removeItem(LS_KEY); } catch (e) { /* ignore */ }
    if (location.pathname !== BASE + '/' && location.pathname !== BASE + '/student') {
      history.pushState({}, '', BASE + '/student');
    }
    showPick();
  }

  /* ------------------------------------------------------------ homework list */

  function showList() {
    if (!state.student) { showPick(); return; }
    $('who-chip').textContent = state.student;
    $('who-chip').classList.remove('hidden');
    $('switch-btn').classList.remove('hidden');
    showView('view-list');
    $('hw-list').innerHTML = '<div class="card empty">Loading...</div>';
    return api('/api/student/bootstrap?student=' + encodeURIComponent(state.student)).then(function (data) {
      state.homeworks = data.homeworks || [];
      state.students = data.students || [];
      renderList();
    }).catch(function (e) {
      $('hw-list').innerHTML = '<div class="card banner bad">' + esc(e.message) + '</div>';
    });
  }

  function renderList() {
    var box = $('hw-list');
    box.innerHTML = '';
    $('hw-list-empty').classList.toggle('hidden', state.homeworks.length > 0);
    state.homeworks.forEach(function (hw) {
      var a = document.createElement('a');
      a.className = 'card hw-card';
      a.href = '/h/' + hw.id;
      var right = statusChip(hw.status);
      if (hw.status === 'done' && hw.score != null) {
        right += ' <span class="chip info">' + hw.score + '/' + hw.question_count + '</span>';
      }
      a.innerHTML =
        '<div class="row between" style="gap:8px;align-items:flex-start">' +
          '<div class="grow"><p class="hw-title">' + esc(hw.title) + '</p>' +
          (hw.note ? '<p class="hw-note">' + esc(hw.note) + '</p>' : '') + '</div>' +
          '<div class="nowrap">' + right + '</div>' +
        '</div>' +
        '<div class="row" style="gap:6px">' +
          '<span class="chip">' + esc(modeLabel(hw.mode)) + '</span>' +
          '<span class="chip">' + hw.question_count + ' questions</span>' +
          (hw.show_answers ? '<span class="chip ok">Answer key on</span>' : '') +
          '<span class="chip">' + esc(fmtDate(hw.created_at)) + '</span>' +
        '</div>';
      a.addEventListener('click', function (ev) {
        ev.preventDefault();
        history.pushState({}, '', BASE + '/h/' + hw.id);
        openHw(hw.id, false);
      });
      box.appendChild(a);
    });
  }

  /* ------------------------------------------------------------ homework view */

  function openHw(hid, fromDirect) {
    if (!state.student) {
      state.pendingHwId = hid;
      showPick();
      return Promise.resolve();
    }
    $('who-chip').textContent = state.student;
    $('who-chip').classList.remove('hidden');
    $('switch-btn').classList.remove('hidden');
    showView('view-hw');
    $('hw-title').textContent = 'Loading...';
    $('hw-note').textContent = '';
    $('hw-meta').innerHTML = '';
    $('hw-status').innerHTML = '';
    $('q-list').innerHTML = '';
    $('hw-actions').classList.add('hidden');
    $('back-btn').classList.remove('hidden');
    state.answers = {};
    state.results = {};
    state.showKey = false;
    state.hw = null;
    var url = '/api/student/homeworks/' + hid + '?student=' + encodeURIComponent(state.student);
    return api(url).then(function (data) {
      if (hidFromPath() !== hid) { history.replaceState({}, '', BASE + '/h/' + hid); }
      state.hw = data;
      // restore saved answers for a submitted tap homework
      var comp = data.completion || {};
      if (data.homework.mode === 'tap' && comp.status === 'done') {
        Object.keys(comp.answers || {}).forEach(function (qid) { state.answers[qid] = comp.answers[qid]; });
        data.questions.forEach(function (q) {
          if (q.correct_answer) {
            var given = comp.answers ? comp.answers[String(q.id)] || '' : '';
            state.results[String(q.id)] = {
              given: given, correct_answer: q.correct_answer,
              is_correct: given === q.correct_answer, explanation: q.explanation || ''
            };
          }
        });
      }
      renderHw();
    }).catch(function (e) {
      $('hw-title').textContent = 'Homework not found';
      $('hw-note').textContent = e.message;
      $('q-list').innerHTML = '<div class="card"><button class="btn" type="button" onclick="history.pushState({}, \'\', \'' + BASE + '/student\'); location.reload();">Go to my homework</button></div>';
      if (fromDirect) { /* nothing else */ }
    });
  }

  function renderHw() {
    var data = state.hw;
    if (!data) { return; }
    var hw = data.homework;
    var comp = data.completion || {};
    var questions = data.questions || [];
    var isTap = hw.mode === 'tap';
    var done = comp.status === 'done';
    var submitted = isTap && done;
    var reveal = !!hw.reveal_key;

    $('hw-title').textContent = hw.title;
    $('hw-note').textContent = hw.note || '';
    $('hw-count').textContent = questions.length + ' questions';
    $('hw-meta').innerHTML =
      '<span class="chip info">' + esc(modeLabel(hw.mode)) + '</span>' +
      statusChip(comp.status) +
      (submitted && comp.score != null ? '<span class="chip ok">Score ' + comp.score + '/' + questions.length + '</span>' : '') +
      (comp.completed_at ? '<span class="chip">' + esc(fmtDate(comp.completed_at)) + '</span>' : '');

    // status banner
    var st = $('hw-status');
    if (isTap && submitted) {
      var sc = comp.score != null ? comp.score : 0;
      var pct = questions.length ? Math.round((sc / questions.length) * 100) : 0;
      st.innerHTML = '<div class="banner ' + (pct >= 50 ? 'ok' : 'warn') + '">You scored <b>' + sc + '/' + questions.length + '</b> (' + pct + '%). Correct answers and explanations are shown below.</div>';
    } else if (isTap && !submitted) {
      st.innerHTML = '<div class="banner info">Tap one option for each question, then press <b>Submit answers</b>.</div>';
    } else if (done) {
      st.innerHTML = '<div class="banner ok">Marked done' + (comp.completed_at ? ' on ' + esc(fmtDate(comp.completed_at)) : '') + '. ' + (hw.show_answers ? 'Use the answer key button to check your work.' : 'Your teacher has not enabled the answer key.') + '</div>';
    } else {
      st.innerHTML = '<div class="banner info">Solve on paper or in your notebook, then press <b>Mark Done</b>. ' + (hw.show_answers ? 'You can open the answer key when you are ready.' : 'Your teacher has not enabled the answer key.') + '</div>';
    }

    // questions
    var ql = $('q-list');
    ql.innerHTML = '';
    questions.forEach(function (q, idx) {
      ql.appendChild(renderQuestion(q, idx, isTap, reveal, submitted));
    });

    // actions
    var act = $('hw-actions');
    var keyBtn = $('key-btn');
    var submitBtn = $('submit-btn');
    var doneBtn = $('done-btn');
    act.classList.remove('hidden');
    if (isTap) {
      keyBtn.classList.add('hidden');
      doneBtn.classList.add('hidden');
      submitBtn.classList.toggle('hidden', submitted);
      submitBtn.disabled = false;
      var answered = questions.filter(function (q) { return !!state.answers[String(q.id)]; }).length;
      submitBtn.textContent = 'Submit answers (' + answered + '/' + questions.length + ')';
    } else {
      submitBtn.classList.add('hidden');
      if (reveal) {
        keyBtn.classList.remove('hidden');
        keyBtn.textContent = state.showKey ? 'Hide Answer Key' : 'Show Answer Key';
      } else {
        keyBtn.classList.add('hidden');
      }
      doneBtn.classList.remove('hidden');
      doneBtn.disabled = done;
      doneBtn.textContent = done ? 'Marked Done' : 'Mark Done';
    }
  }

  function renderQuestion(q, idx, isTap, reveal, submitted) {
    var card = document.createElement('div');
    card.className = 'card q-card';
    var qid = String(q.id);
    var res = state.results[qid] || null;
    var given = state.answers[qid] || '';
    var showKeyNow = reveal && state.showKey;
    var head = '<div class="q-head"><span class="q-num">' + (idx + 1) + '</span>' +
      '<span class="chip">' + esc(q.difficulty || '') + '</span>' +
      '<div class="grow"></div>';
    if (res) {
      head += '<span class="result-mark ' + (res.is_correct ? 'ok' : 'bad') + '">' + (res.is_correct ? 'Correct' : 'Wrong') + '</span>';
    }
    head += '</div>';
    var hiText = q.text_hi || '';
    var hiOpts = Array.isArray(q.options_hi) ? q.options_hi : [];
    var explHi = q.explanation_hi || '';
    var html = head + '<p class="q-text">' + nl2br(q.text) + '</p>';
    if (hiText) {
      html += '<p class="q-text q-hi" lang="hi">' + nl2br(hiText) + '</p>';
    }
    if (q.image_url) {
      html += '<img class="q-fig" src="' + esc(BASE + q.image_url) + '" alt="Question figure" loading="lazy">';
    }
    html += '<div class="opts" data-qid="' + esc(qid) + '"></div>';
    card.innerHTML = html;

    var optsBox = card.querySelector('.opts');
    var correct = q.correct_answer || null;
    var locked = !isTap || submitted;   // sheet mode options are local-only selections

    (q.options || []).forEach(function (text, i) {
      var letter = LETTERS[i] || String(i + 1);
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'opt' + (locked ? ' static' : '');
      var cls = '';
      if (res) {
        if (letter === res.correct_answer) { cls = ' correct'; }
        if (letter === res.given && !res.is_correct) { cls = ' wrong'; }
        if (letter === res.given && res.is_correct) { cls = ' correct'; }
      } else if (given === letter) {
        cls = ' selected';
      } else if (showKeyNow && correct && letter === correct) {
        cls = ' correct';
      }
      b.className += cls;
      var optHi = hiOpts[i] || '';
      var optInner = nl2br(text) + (optHi && optHi !== text ? '<span class="opt-hi" lang="hi">' + nl2br(optHi) + '</span>' : '');
      b.innerHTML = '<span class="letter">' + letter + '</span><span>' + optInner + '</span>';
      if (locked) {
        b.disabled = true;
      } else if (isTap) {
        b.addEventListener('click', function () {
          state.answers[qid] = (state.answers[qid] === letter) ? '' : letter;
          if (!state.answers[qid]) { delete state.answers[qid]; }
          var idxInList = null;
          state.hw.questions.forEach(function (qq, k) { if (String(qq.id) === qid) { idxInList = k; } });
          renderHw();
        });
      } else {
        // sheet mode: allow local selection only, no grading
        b.addEventListener('click', function () {
          state.answers[qid] = (state.answers[qid] === letter) ? '' : letter;
          if (!state.answers[qid]) { delete state.answers[qid]; }
          renderHw();
        });
      }
      optsBox.appendChild(b);
    });

    // explanation / key line
    var keyShownNow = res || showKeyNow;
    if (keyShownNow && correct) {
      var expl = card.appendChild(document.createElement('div'));
      expl.className = 'expl';
      var ansText = '';
      var ci = LETTERS.indexOf(correct);
      if (ci >= 0 && q.options && q.options[ci] != null) { ansText = ' ' + esc(q.options[ci]); }
      expl.innerHTML = '<b>Answer: ' + esc(correct) + ansText + '</b>' +
        (res ? '<br>You chose: ' + (res.given ? esc(res.given) : '<i>not answered</i>') : '') +
        (q.explanation ? '<br>' + nl2br(q.explanation) : '') +
        (explHi ? '<br><span class="expl-hi" lang="hi">' + nl2br(explHi) + '</span>' : '');
    }
    return card;
  }

  function toggleKey() {
    state.showKey = !state.showKey;
    renderHw();
  }

  function markDone() {
    if (!state.hw || state.busy) { return; }
    state.busy = true;
    var hid = state.hw.homework.id;
    api('/api/student/homeworks/' + hid + '/done', {
      method: 'POST',
      body: JSON.stringify({ student: state.student })
    }).then(function (data) {
      state.hw.completion = Object.assign({}, state.hw.completion, data.completion);
      state.hw.completion.answers = {};
      state.busy = false;
      renderHw();
      toast('Homework marked done', 'ok');
    }).catch(function (e) {
      state.busy = false;
      toast(e.message, 'bad');
    });
  }

  function submitAnswers() {
    if (!state.hw || state.busy) { return; }
    var questions = state.hw.questions || [];
    var answered = questions.filter(function (q) { return !!state.answers[String(q.id)]; }).length;
    if (answered === 0) {
      toast('Tap at least one option before you submit', 'bad');
      return;
    }
    if (answered < questions.length && !window.confirm(answered + ' of ' + questions.length + ' questions answered. Submit anyway?')) {
      return;
    }
    state.busy = true;
    var hid = state.hw.homework.id;
    api('/api/student/homeworks/' + hid + '/submit', {
      method: 'POST',
      body: JSON.stringify({ student: state.student, answers: state.answers })
    }).then(function (data) {
      state.busy = false;
      state.results = {};
      (data.results || []).forEach(function (r) { state.results[String(r.id)] = r; });
      state.hw.completion = {
        status: 'done', score: data.score, completed_at: data.completed_at,
        answers: Object.assign({}, state.answers)
      };
      // attach key + explanation returned by the server
      (data.results || []).forEach(function (r) {
        state.hw.questions.forEach(function (q) {
          if (q.id === r.id) {
            q.correct_answer = r.correct_answer;
            q.explanation = r.explanation;
          }
        });
      });
      renderHw();
      window.scrollTo(0, 0);
      toast('Submitted: ' + data.score + '/' + data.total, 'ok');
    }).catch(function (e) {
      state.busy = false;
      toast(e.message, 'bad');
    });
  }

  function goList() {
    history.pushState({}, '', BASE + '/student');
    showList();
  }

  /* ------------------------------------------------------------ boot */

  function init() {
    $('switch-btn').addEventListener('click', switchStudent);
    $('back-btn').addEventListener('click', goList);
    $('key-btn').addEventListener('click', toggleKey);
    $('done-btn').addEventListener('click', markDone);
    $('submit-btn').addEventListener('click', submitAnswers);
    window.addEventListener('popstate', function () {
      var hid = hidFromPath();
      if (hid && state.student) { openHw(hid, false); }
      else if (state.student) { showList(); }
      else { showPick(); }
    });

    var stored = null;
    try { stored = localStorage.getItem(LS_KEY); } catch (e) { /* ignore */ }
    api('/api/student/bootstrap').then(function (data) {
      state.students = data.students || [];
      state.homeworks = data.homeworks || [];
      var hid = hidFromPath();
      if (stored && state.students.indexOf(stored) >= 0) {
        state.student = stored;
        if (hid) { openHw(hid, true); } else { showList(); }
      } else {
        state.pendingHwId = hid;
        showPick();
      }
    }).catch(function (e) {
      showView('view-list');
      $('hw-list').innerHTML = '<div class="card banner bad">Could not load homework: ' + esc(e.message) + '</div>';
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
