/* IAF Group Y - teacher panel core + question bank + bulk upload */
(function () {
  'use strict';

  var LETTERS = ['A', 'B', 'C', 'D'];
  var BASE = window.APP_BASE || '';
  var state = {
    tax: null,
    page: 1,
    pages: 1,
    perPage: 20,
    total: 0,
    items: []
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
        if (res.status === 401 && path.indexOf('/api/teacher/') === 0) {
          showLogin('Session expired. Enter the passcode again.');
        }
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
    toastTimer = setTimeout(function () { t.classList.add('hidden'); }, 3000);
  }

  function openModal(html) {
    $('modal-root').innerHTML = '<div class="modal-backdrop"><div class="modal">' + html + '</div></div>';
    var back = $('modal-root').firstChild;
    back.addEventListener('click', function (ev) { if (ev.target === back) { closeModal(); } });
    var x = back.querySelector('[data-close]');
    if (x) { x.addEventListener('click', closeModal); }
    return back;
  }

  function closeModal() { $('modal-root').innerHTML = ''; }

  function fmtDate(iso) {
    if (!iso) { return '-'; }
    var d = new Date(iso);
    if (isNaN(d.getTime())) { return iso; }
    var months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return d.getDate() + ' ' + months[d.getMonth()] + ' ' + d.getFullYear();
  }

  function fmtDateTime(iso) {
    if (!iso) { return '-'; }
    var d = new Date(iso);
    if (isNaN(d.getTime())) { return iso; }
    var hh = String(d.getHours()).padStart(2, '0');
    var mm = String(d.getMinutes()).padStart(2, '0');
    return fmtDate(iso) + ', ' + hh + ':' + mm;
  }

  /* ------------------------------------------------------------ auth / views */

  function showLogin(message) {
    $('app-view').classList.add('hidden');
    $('login-view').classList.remove('hidden');
    $('teacher-chip').classList.add('hidden');
    $('logout-btn').classList.add('hidden');
    $('open-student-link').classList.add('hidden');
    var e = $('login-error');
    if (message) { e.textContent = message; e.classList.remove('hidden'); }
    else { e.classList.add('hidden'); }
    $('passcode').value = '';
    $('passcode').focus();
  }

  function showApp() {
    $('login-view').classList.add('hidden');
    $('app-view').classList.remove('hidden');
    $('teacher-chip').classList.remove('hidden');
    $('logout-btn').classList.remove('hidden');
    $('open-student-link').classList.remove('hidden');
  }

  function login(ev) {
    if (ev) { ev.preventDefault(); }
    var pass = $('passcode').value;
    $('login-btn').disabled = true;
    api('/api/teacher/login', { method: 'POST', body: JSON.stringify({ passcode: pass }) }).then(function () {
      $('login-btn').disabled = false;
      showApp();
      boot();
    }).catch(function (e) {
      $('login-btn').disabled = false;
      var el = $('login-error');
      el.textContent = e.message;
      el.classList.remove('hidden');
    });
  }

  function logout() {
    api('/api/teacher/logout', { method: 'POST', body: '{}' }).catch(function () { /* ignore */ }).then(function () {
      state.tax = null;
      showLogin();
    });
  }

  function tabClick(ev) {
    var tab = ev.currentTarget.getAttribute('data-tab');
    Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (t) {
      t.classList.toggle('active', t === ev.currentTarget);
    });
    ['bank', 'homeworks', 'students'].forEach(function (name) {
      $('tab-' + name).classList.toggle('hidden', name !== tab);
    });
    if (tab === 'homeworks' && window.T && T.loadHomeworks) { T.loadHomeworks(); }
    if (tab === 'students' && window.T && T.loadStudents) { T.loadStudents(); }
  }

  /* ------------------------------------------------------------ taxonomy selects */

  function subjects() { return Object.keys(state.tax || {}); }

  function fillSubjectSelect(sel, keep) {
    var cur = keep ? sel.value : '';
    sel.innerHTML = '<option value="">All subjects</option>';
    subjects().forEach(function (s) {
      var o = document.createElement('option');
      o.value = s;
      o.textContent = s + ' (' + Object.keys(state.tax[s]).length + ' topics)';
      sel.appendChild(o);
    });
    sel.value = cur && subjects().indexOf(cur) >= 0 ? cur : '';
  }

  function fillTopicSelect(sel, subject, keep, allLabel) {
    var cur = keep ? sel.value : '';
    sel.innerHTML = '<option value="">' + (allLabel || 'All topics') + '</option>';
    var topics = subject && state.tax[subject] ? Object.keys(state.tax[subject]) : [];
    topics.forEach(function (t) {
      var o = document.createElement('option');
      o.value = t;
      o.textContent = t;
      sel.appendChild(o);
    });
    sel.value = cur && topics.indexOf(cur) >= 0 ? cur : '';
  }

  function fillMicroSelect(sel, subject, topic, keep) {
    var cur = keep ? sel.value : '';
    sel.innerHTML = '<option value="">All micro-topics</option>';
    var info = (subject && topic && state.tax[subject] && state.tax[subject][topic]) ? state.tax[subject][topic] : null;
    var micros = (info && info.micros) ? info.micros : [];
    micros.forEach(function (m) {
      var o = document.createElement('option');
      o.value = m;
      o.textContent = m;
      sel.appendChild(o);
    });
    sel.value = cur && micros.indexOf(cur) >= 0 ? cur : '';
  }

  function setupBankFilters() {
    fillSubjectSelect($('f-subject'), false);
    fillTopicSelect($('f-topic'), $('f-subject').value);
    fillMicroSelect($('f-micro'), $('f-subject').value, $('f-topic').value);
    $('f-subject').addEventListener('change', function () {
      fillTopicSelect($('f-topic'), $('f-subject').value);
      fillMicroSelect($('f-micro'), $('f-subject').value, '');
      state.page = 1; loadBank();
    });
    $('f-topic').addEventListener('change', function () {
      fillMicroSelect($('f-micro'), $('f-subject').value, $('f-topic').value);
      state.page = 1; loadBank();
    });
    ['f-micro', 'f-difficulty', 'f-source', 'f-flagged'].forEach(function (id) {
      $(id).addEventListener('change', function () { state.page = 1; loadBank(); });
    });
    var searchTimer = null;
    $('f-q').addEventListener('input', function () {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(function () { state.page = 1; loadBank(); }, 350);
    });
    $('f-apply').addEventListener('click', function () { state.page = 1; loadBank(); });
    $('f-reset').addEventListener('click', function () {
      ['f-subject', 'f-topic', 'f-micro', 'f-difficulty', 'f-source', 'f-flagged', 'f-q'].forEach(function (id) { $(id).value = ''; });
      fillTopicSelect($('f-topic'), '');
      fillMicroSelect($('f-micro'), '', '');
      state.page = 1;
      loadBank();
    });
    $('per-page').addEventListener('change', function () {
      state.perPage = parseInt($('per-page').value, 10) || 20;
      state.page = 1;
      loadBank();
    });
    $('bank-prev').addEventListener('click', function () {
      if (state.page > 1) { state.page -= 1; loadBank(); }
    });
    $('bank-next').addEventListener('click', function () {
      if (state.page < state.pages) { state.page += 1; loadBank(); }
    });
  }

  /* ------------------------------------------------------------ bank list */

  function bankQuery() {
    var p = new URLSearchParams();
    p.set('page', String(state.page));
    p.set('per_page', String(state.perPage));
    var map = { subject: 'f-subject', topic: 'f-topic', micro_topic: 'f-micro', difficulty: 'f-difficulty', source: 'f-source', flagged: 'f-flagged', q: 'f-q' };
    Object.keys(map).forEach(function (k) {
      var v = $(map[k]).value.trim();
      if (v) { p.set(k, v); }
    });
    return p.toString();
  }

  function loadBank() {
    $('bank-summary').textContent = 'Loading...';
    api('/api/teacher/questions?' + bankQuery()).then(function (data) {
      state.items = data.items || [];
      state.page = data.page;
      state.pages = data.pages;
      state.total = data.total;
      renderBank();
    }).catch(function (e) {
      $('bank-summary').textContent = '';
      $('bank-list').innerHTML = '<div class="card banner bad">' + esc(e.message) + '</div>';
    });
  }

  function renderBank() {
    $('bank-summary').textContent = state.total + ' question' + (state.total === 1 ? '' : 's') + ' match. Showing page ' + state.page + ' of ' + state.pages + '.';
    var box = $('bank-list');
    box.innerHTML = '';
    if (!state.items.length) {
      box.innerHTML = '<div class="card empty">No questions match these filters.</div>';
    }
    state.items.forEach(function (q) {
      var card = document.createElement('div');
      card.className = 'card q-item';
      var opts = (q.options || []).map(function (o, i) {
        var L = LETTERS[i] || String(i + 1);
        var isKey = L === q.correct_answer;
        return '<div style="padding:1px 0' + (isKey ? ';color:var(--ok);font-weight:700' : '') + '">' + L + '. ' + esc(o) + (isKey ? '  &#10003;' : '') + '</div>';
      }).join('');
      card.innerHTML =
        '<div class="row between" style="gap:8px;align-items:flex-start">' +
          '<div class="row" style="gap:6px">' +
            '<span class="chip">#' + q.id + '</span>' +
            '<span class="chip info">' + esc(q.subject) + ' &middot; ' + esc(q.topic) + '</span>' +
            '<span class="chip ' + (q.difficulty === 'tough' ? 'bad' : (q.difficulty === 'medium' ? 'warn' : 'ok')) + '">' + esc(q.difficulty) + '</span>' +
            '<span class="chip ' + (q.source === 'pyq' ? 'info' : '') + '">' + esc(q.source.toUpperCase()) + '</span>' +
            (q.flagged ? '<span class="chip bad">Flagged</span>' : '') +
          '</div>' +
          '<div class="row nowrap" style="gap:6px">' +
            '<button class="btn small" type="button" data-act="edit" data-id="' + q.id + '">Edit</button>' +
            '<button class="btn small" type="button" data-act="flag" data-id="' + q.id + '">' + (q.flagged ? 'Unflag' : 'Flag') + '</button>' +
            '<button class="btn small danger" type="button" data-act="del" data-id="' + q.id + '">Delete</button>' +
          '</div>' +
        '</div>' +
        '<p class="q-text" style="margin-top:8px">' + nl2br(q.text) + '</p>' +
        (q.image_url ? '<img class="q-fig" src="' + esc(BASE + q.image_url) + '" alt="figure" loading="lazy" style="max-height:220px">' : '') +
        '<div class="small" style="margin-bottom:6px">' + opts + '</div>' +
        '<div class="small muted">Micro-topic: ' + esc(q.micro_topic) + '</div>' +
        (q.explanation ? '<div class="small muted" style="margin-top:4px"><b>Explanation:</b> ' + nl2br(q.explanation) + '</div>' : '');
      box.appendChild(card);
    });

    $('bank-pager').classList.toggle('hidden', state.pages <= 1);
    $('bank-page-label').textContent = 'Page ' + state.page + ' of ' + state.pages;
    $('bank-prev').disabled = state.page <= 1;
    $('bank-next').disabled = state.page >= state.pages;
  }

  function bankClick(ev) {
    var btn = ev.target.closest('button[data-act]');
    if (!btn) { return; }
    var id = parseInt(btn.getAttribute('data-id'), 10);
    var act = btn.getAttribute('data-act');
    var q = state.items.filter(function (x) { return x.id === id; })[0];
    if (!q) { return; }
    if (act === 'edit') { editQuestion(q); }
    else if (act === 'flag') { toggleFlag(q); }
    else if (act === 'del') { deleteQuestion(q); }
  }

  function toggleFlag(q) {
    api('/api/teacher/questions/' + q.id, {
      method: 'PATCH', body: JSON.stringify({ flagged: !q.flagged })
    }).then(function (data) {
      q.flagged = data.item.flagged;
      renderBank();
      toast(q.flagged ? 'Question flagged' : 'Flag removed', 'ok');
    }).catch(function (e) { toast(e.message, 'bad'); });
  }

  function deleteQuestion(q) {
    if (!window.confirm('Delete question #' + q.id + '? This cannot be undone.')) { return; }
    api('/api/teacher/questions/' + q.id, { method: 'DELETE' }).then(function () {
      toast('Question deleted', 'ok');
      loadBank();
    }).catch(function (e) { toast(e.message, 'bad'); });
  }

  function editQuestion(q) {
    var micros = (state.tax[q.subject] && state.tax[q.subject][q.topic] && state.tax[q.subject][q.topic].micros) ? state.tax[q.subject][q.topic].micros : [];
    var microOpts = micros.map(function (m) {
      return '<option value="' + esc(m) + '"' + (m === q.micro_topic ? ' selected' : '') + '>' + esc(m) + '</option>';
    }).join('');
    var optInputs = LETTERS.map(function (L, i) {
      return '<div class="field"><label>Option ' + L + '</label><input data-opt="' + i + '" type="text" value="' + esc(q.options[i] || '') + '"></div>';
    }).join('');
    var keyOpts = LETTERS.map(function (L) {
      return '<option value="' + L + '"' + (L === q.correct_answer ? ' selected' : '') + '>' + L + '</option>';
    }).join('');
    var diffOpts = ['normal', 'medium', 'tough'].map(function (d) {
      return '<option value="' + d + '"' + (d === q.difficulty ? ' selected' : '') + '>' + d + '</option>';
    }).join('');
    var modal = openModal(
      '<div class="modal-head"><h3>Edit question #' + q.id + ' &middot; ' + esc(q.subject) + ' / ' + esc(q.topic) + '</h3>' +
      '<button class="btn small" type="button" data-close>&times;</button></div>' +
      '<div class="stack">' +
        '<div class="field"><label for="ed-text">Question text</label><textarea id="ed-text" rows="4" style="font-family:inherit;font-size:15px">' + esc(q.text) + '</textarea></div>' +
        optInputs +
        '<div class="row">' +
          '<div class="field grow"><label for="ed-key">Correct answer</label><select id="ed-key">' + keyOpts + '</select></div>' +
          '<div class="field grow"><label for="ed-diff">Difficulty</label><select id="ed-diff">' + diffOpts + '</select></div>' +
        '</div>' +
        '<div class="field"><label for="ed-micro">Micro-topic</label><select id="ed-micro">' + microOpts + '</select></div>' +
        '<div class="field"><label for="ed-expl">Explanation (optional)</label><textarea id="ed-expl" rows="3" style="font-family:inherit;font-size:14px">' + esc(q.explanation || '') + '</textarea></div>' +
        '<label class="check"><input id="ed-flag" type="checkbox"' + (q.flagged ? ' checked' : '') + '> Flagged for review</label>' +
      '</div>' +
      '<div class="modal-foot">' +
        '<button class="btn" type="button" data-close>Cancel</button>' +
        '<button id="ed-save" class="btn primary" type="button">Save changes</button>' +
      '</div>');

    modal.querySelector('#ed-save').addEventListener('click', function () {
      var options = [];
      Array.prototype.forEach.call(modal.querySelectorAll('[data-opt]'), function (inp) { options.push(inp.value); });
      var body = {
        text: modal.querySelector('#ed-text').value,
        options: options,
        correct_answer: modal.querySelector('#ed-key').value,
        difficulty: modal.querySelector('#ed-diff').value,
        micro_topic: modal.querySelector('#ed-micro').value,
        explanation: modal.querySelector('#ed-expl').value,
        flagged: modal.querySelector('#ed-flag').checked
      };
      api('/api/teacher/questions/' + q.id, { method: 'PATCH', body: JSON.stringify(body) }).then(function (data) {
        var i = state.items.findIndex(function (x) { return x.id === q.id; });
        if (i >= 0) { state.items[i] = data.item; }
        renderBank();
        closeModal();
        toast('Question updated', 'ok');
      }).catch(function (e) { toast(e.message, 'bad'); });
    });
  }

  /* ------------------------------------------------------------ bulk upload */

  var SAMPLE = [{
    subject: 'Maths', topic: 'Percentage', micro_topic: '', difficulty: 'normal',
    text: 'If 25% of a number is 45, what is the number?',
    options: ['150', '180', '200', '225'], correct_answer: 'B',
    explanation: '25% = 1/4, so the number is 45 x 4 = 180.'
  }];

  function setupImport() {
    $('import-toggle').addEventListener('click', function () {
      $('import-card').classList.toggle('hidden');
    });
    $('imp-file').addEventListener('change', function () {
      var f = this.files && this.files[0];
      if (!f) { return; }
      if (/\.csv$/i.test(f.name)) { $('imp-format').value = 'csv'; }
      else if (/\.json$/i.test(f.name)) { $('imp-format').value = 'json'; }
      var reader = new FileReader();
      reader.onload = function () { $('imp-data').value = String(reader.result || ''); };
      reader.readAsText(f);
    });
    $('imp-template').addEventListener('click', function () {
      var subj = $('f-subject').value || 'Maths';
      var topic = $('f-topic').value || Object.keys(state.tax[subj])[0];
      var tinfo = state.tax[subj][topic];
      var micro = (tinfo && tinfo.micros && tinfo.micros[0]) || '';
      if ($('imp-format').value === 'csv') {
        $('imp-data').value = 'subject,topic,micro_topic,difficulty,text,option_a,option_b,option_c,option_d,correct_answer,explanation\n' +
          subj + ',' + topic + ',' + micro + ',normal,"If 25% of a number is 45, what is the number?",150,180,200,225,B,"25% = 1/4, so 45 x 4 = 180."';
      } else {
        var sample = JSON.parse(JSON.stringify(SAMPLE));
        sample[0].subject = subj;
        sample[0].topic = topic;
        sample[0].micro_topic = micro;
        $('imp-data').value = JSON.stringify(sample, null, 2);
      }
    });
    $('imp-run').addEventListener('click', function () {
      var data = $('imp-data').value;
      if (!data.trim()) { toast('Paste JSON or CSV first', 'bad'); return; }
      $('imp-run').disabled = true;
      api('/api/teacher/questions/import', {
        method: 'POST', body: JSON.stringify({ format: $('imp-format').value, data: data })
      }).then(function (res) {
        $('imp-run').disabled = false;
        var html = '<div class="banner ' + (res.skipped ? 'warn' : 'ok') + '">Added <b>' + res.added + '</b> question(s). Skipped <b>' + res.skipped + '</b> row(s).</div>';
        if (res.errors && res.errors.length) {
          html += '<div class="card small" style="margin-top:8px"><b>Skipped rows:</b><ul style="margin:6px 0 0;padding-left:18px">' +
            res.errors.map(function (er) { return '<li>Row ' + er.row + ': ' + esc(er.error) + '</li>'; }).join('') + '</ul></div>';
        }
        $('imp-result').innerHTML = html;
        if (res.added) { state.page = 1; loadBank(); }
      }).catch(function (e) {
        $('imp-run').disabled = false;
        $('imp-result').innerHTML = '<div class="banner bad">' + esc(e.message) + '</div>';
      });
    });
  }

  /* ------------------------------------------------------------ boot */

  function boot() {
    api('/api/teacher/taxonomy').then(function (data) {
      state.tax = data.subjects;
      setupBankFilters();
      setupImport();
      $('bank-list').addEventListener('click', bankClick);
      loadBank();
      if (window.T && T.setup) { T.setup(); }
    }).catch(function (e) {
      toast(e.message, 'bad');
    });
  }

  function init() {
    $('login-form').addEventListener('submit', login);
    $('logout-btn').addEventListener('click', logout);
    Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (t) {
      t.addEventListener('click', tabClick);
    });
    api('/api/teacher/me').then(function (data) {
      if (data.auth) { showApp(); boot(); } else { showLogin(); }
    }).catch(function () { showLogin(); });
  }

  window.T = {
    api: api, esc: esc, nl2br: nl2br, toast: toast, fmtDate: fmtDate, fmtDateTime: fmtDateTime,
    openModal: openModal, closeModal: closeModal, state: state, LETTERS: LETTERS,
    fillSubjectSelect: fillSubjectSelect, fillTopicSelect: fillTopicSelect, fillMicroSelect: fillMicroSelect
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
