/* IAF Group Y - teacher panel: homework builder + status + students */
(function () {
  'use strict';

  var T = window.T;
  var esc = T.esc;
  var BASE = window.APP_BASE || '';
  var builder = {
    editingId: null,
    selected: {},      // id -> question item
    order: []          // ids in pick order
  };
  var homeworks = [];

  function $(id) { return document.getElementById(id); }

  function statusChip(st) {
    if (st === 'done') { return '<span class="chip ok">Done</span>'; }
    if (st === 'seen') { return '<span class="chip warn">Seen</span>'; }
    return '<span class="chip">Pending</span>';
  }

  function modeLabel(m) { return m === 'tap' ? 'Tap to answer' : 'Sheet'; }

  /* ------------------------------------------------------------ homeworks list */

  function loadHomeworks() {
    $('hw-cards').innerHTML = '<div class="card empty">Loading...</div>';
    return T.api('/api/teacher/homeworks').then(function (data) {
      homeworks = data.homeworks || [];
      renderHomeworks();
    }).catch(function (e) {
      $('hw-cards').innerHTML = '<div class="card banner bad">' + esc(e.message) + '</div>';
    });
  }

  function renderHomeworks() {
    var box = $('hw-cards');
    box.innerHTML = '';
    if (!homeworks.length) {
      box.innerHTML = '<div class="card empty">No homework yet. Build one above.</div>';
      return;
    }
    homeworks.forEach(function (hw) {
      var card = document.createElement('div');
      card.className = 'card';
      card.innerHTML =
        '<div class="row between" style="gap:8px;align-items:flex-start">' +
          '<div class="grow">' +
            '<h3 style="margin:0">' + esc(hw.title) + '</h3>' +
            (hw.note ? '<div class="muted small" style="margin-top:2px">' + esc(hw.note) + '</div>' : '') +
          '</div>' +
          '<div class="row nowrap" style="gap:6px">' +
            '<button class="btn small" type="button" data-hw="status" data-id="' + hw.id + '">Status</button>' +
            '<button class="btn small" type="button" data-hw="edit" data-id="' + hw.id + '">Edit</button>' +
          '</div>' +
        '</div>' +
        '<div class="row" style="gap:6px;margin:8px 0">' +
          '<span class="chip info">' + esc(modeLabel(hw.mode)) + '</span>' +
          '<span class="chip">' + hw.question_count + ' questions</span>' +
          '<span class="chip ' + (hw.show_answers ? 'ok' : '') + '">' + (hw.show_answers ? 'Answer key ON' : 'Answer key off') + '</span>' +
          '<span class="chip ok">Done ' + hw.done + '</span>' +
          '<span class="chip warn">Seen ' + hw.seen + '</span>' +
          '<span class="chip">Pending ' + hw.pending + '</span>' +
          (hw.avg_score != null ? '<span class="chip info">Avg ' + hw.avg_score + '/' + hw.question_count + '</span>' : '') +
          '<span class="chip">' + esc(T.fmtDate(hw.created_at)) + '</span>' +
        '</div>' +
        '<div class="row" style="gap:6px">' +
          '<button class="btn small" type="button" data-hw="toggle" data-id="' + hw.id + '">' + (hw.show_answers ? 'Hide Answer Key' : 'Show Answer Key') + '</button>' +
          '<button class="btn small" type="button" data-hw="copy" data-id="' + hw.id + '">Copy link</button>' +
          '<a class="btn small" href="' + BASE + '/h/' + hw.id + '" target="_blank" rel="noopener">Open</a>' +
          '<div class="grow"></div>' +
          '<button class="btn small danger" type="button" data-hw="del" data-id="' + hw.id + '">Delete</button>' +
        '</div>';
      box.appendChild(card);
    });
  }

  function hwById(id) { return homeworks.filter(function (h) { return h.id === id; })[0]; }

  function hwClick(ev) {
    var btn = ev.target.closest('button[data-hw]');
    if (!btn) { return; }
    var id = parseInt(btn.getAttribute('data-id'), 10);
    var act = btn.getAttribute('data-hw');
    var hw = hwById(id);
    if (!hw) { return; }
    if (act === 'status') { showStatus(id); }
    else if (act === 'edit') { startEdit(hw); }
    else if (act === 'toggle') { toggleAnswers(hw); }
    else if (act === 'copy') { copyLink(id); }
    else if (act === 'del') { deleteHw(hw); }
  }

  function toggleAnswers(hw) {
    T.api('/api/teacher/homeworks/' + hw.id, {
      method: 'PATCH', body: JSON.stringify({ show_answers: !hw.show_answers })
    }).then(function (data) {
      var i = homeworks.findIndex(function (h) { return h.id === hw.id; });
      if (i >= 0) { homeworks[i] = data.homework; }
      renderHomeworks();
      T.toast(data.homework.show_answers ? 'Answer key is now visible to students' : 'Answer key hidden from students', 'ok');
    }).catch(function (e) { T.toast(e.message, 'bad'); });
  }

  function copyLink(id) {
    var url = location.origin + BASE + '/h/' + id;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(url).then(function () { T.toast('Link copied: ' + url, 'ok'); })
        .catch(function () { window.prompt('Copy this link:', url); });
    } else {
      window.prompt('Copy this link:', url);
    }
  }

  function deleteHw(hw) {
    if (!window.confirm('Delete homework "' + hw.title + '" and all its student progress?')) { return; }
    T.api('/api/teacher/homeworks/' + hw.id, { method: 'DELETE' }).then(function () {
      if (builder.editingId === hw.id) { resetBuilder(); }
      $('hw-detail').classList.add('hidden');
      T.toast('Homework deleted', 'ok');
      loadHomeworks();
    }).catch(function (e) { T.toast(e.message, 'bad'); });
  }

  /* ------------------------------------------------------------ status detail */

  function showStatus(id) {
    var box = $('hw-detail');
    box.classList.remove('hidden');
    box.innerHTML = '<div class="empty">Loading status...</div>';
    box.scrollIntoView({ behavior: 'smooth', block: 'start' });
    T.api('/api/teacher/homeworks/' + id).then(function (data) {
      var hw = data.homework;
      var rows = (data.table || []).map(function (r) {
        var given = r.answers ? Object.keys(r.answers).length : 0;
        return '<tr>' +
          '<td><b>' + esc(r.student_name) + '</b></td>' +
          '<td>' + statusChip(r.status) + '</td>' +
          '<td>' + (r.score != null ? r.score + '/' + hw.question_count : '-') + '</td>' +
          '<td>' + (r.status === 'done' ? given + '/' + hw.question_count : '-') + '</td>' +
          '<td class="nowrap">' + esc(T.fmtDateTime(r.completed_at)) + '</td>' +
        '</tr>';
      }).join('');
      var qrows = (data.questions || []).map(function (q, i) {
        return '<li style="margin-bottom:6px"><b>Q' + (i + 1) + '.</b> ' + esc(q.text) +
          ' <span class="muted">(Key: ' + esc(q.correct_answer) + ' &middot; ' + esc(q.difficulty) + ' &middot; ' + esc(q.micro_topic) + ')</span></li>';
      }).join('');
      box.innerHTML =
        '<div class="row between" style="gap:8px">' +
          '<h3 style="margin:0">' + esc(hw.title) + ' &middot; student status</h3>' +
          '<button id="hd-close" class="btn small" type="button">Close</button>' +
        '</div>' +
        '<div class="row" style="gap:6px">' +
          '<span class="chip info">' + esc(modeLabel(hw.mode)) + '</span>' +
          '<span class="chip">' + hw.question_count + ' questions</span>' +
          '<span class="chip">' + hw.students + ' students</span>' +
          '<span class="chip ok">Done ' + hw.done + '</span>' +
          '<span class="chip warn">Seen ' + hw.seen + '</span>' +
          '<span class="chip">Pending ' + hw.pending + '</span>' +
          (hw.avg_score != null ? '<span class="chip info">Avg ' + hw.avg_score + '/' + hw.question_count + '</span>' : '') +
        '</div>' +
        '<div class="tbl-wrap"><table class="tbl">' +
          '<thead><tr><th>Student</th><th>Status</th><th>Score</th><th>Answered</th><th>Completed</th></tr></thead>' +
          '<tbody>' + (rows || '<tr><td colspan="5" class="muted">No students yet. Add students in the Students tab.</td></tr>') + '</tbody>' +
        '</table></div>' +
        '<details><summary style="cursor:pointer;font-weight:700;font-size:14px">Questions in this homework (' + (data.questions || []).length + ')</summary>' +
          '<ol style="padding-left:18px;margin:10px 0 0" class="small">' + qrows + '</ol>' +
        '</details>';
      $('hd-close').addEventListener('click', function () { box.classList.add('hidden'); });
    }).catch(function (e) {
      box.innerHTML = '<div class="banner bad">' + esc(e.message) + '</div>';
    });
  }

  /* ------------------------------------------------------------ builder */

  function setupBuilderSelects() {
    T.fillSubjectSelect($('hp-subject'), false);
    T.fillTopicSelect($('hp-topic'), $('hp-subject').value);
    $('hp-subject').addEventListener('change', function () {
      T.fillTopicSelect($('hp-topic'), $('hp-subject').value);
    });
  }

  function renderSelected() {
    var box = $('hb-selected');
    box.innerHTML = '';
    var ids = builder.order.filter(function (id) { return builder.selected[id]; });
    $('hb-sel-count').textContent = '(' + ids.length + ')';
    $('hb-sel-empty').classList.toggle('hidden', ids.length > 0);
    ids.forEach(function (id, i) {
      var q = builder.selected[id];
      var line = document.createElement('div');
      line.className = 'pick-line';
      var given = (q.used_in && q.used_in.length) ? ' <span class="chip warn">Given before</span>' : '';
      line.innerHTML = '<span class="q-num" style="width:22px;height:22px;flex:0 0 22px;font-size:11px">' + (i + 1) + '</span>' +
        '<span class="ptxt" title="' + esc(q.text) + '">' + esc(q.subject) + ' &middot; ' + esc(q.topic) + ' &mdash; ' + esc(q.text) + given + '</span>' +
        '<button class="btn small" type="button" data-rm="' + q.id + '">&times;</button>';
      box.appendChild(line);
    });
  }

  function removeSelected(id) {
    delete builder.selected[id];
    builder.order = builder.order.filter(function (x) { return x !== id; });
    renderSelected();
  }

  function addQuestionsToBuilder(items) {
    var added = 0;
    (items || []).forEach(function (q) {
      if (!q || builder.selected[q.id]) { return; }
      builder.selected[q.id] = q;
      builder.order.push(q.id);
      added += 1;
    });
    if (added) { renderSelected(); }
    return added;
  }

  function shuffle(list) {
    var a = list.slice();
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }

  function setupBuilderUpload() {
    function fillUploadMicros() {
      T.fillMicroSelect($('hu-micro'), $('hu-subject').value, $('hu-topic').value);
      if (!$('hu-micro').value && $('hu-micro').options.length > 1) {
        $('hu-micro').value = $('hu-micro').options[1].value;
      }
    }
    function fillUploadTopics() {
      T.fillTopicSelect($('hu-topic'), $('hu-subject').value);
      if (!$('hu-topic').value && $('hu-topic').options.length > 1) {
        $('hu-topic').value = $('hu-topic').options[1].value;
      }
      fillUploadMicros();
    }
    T.fillSubjectSelect($('hu-subject'), false);
    if (!$('hu-subject').value && $('hu-subject').options.length > 1) {
      $('hu-subject').value = $('hu-subject').options[1].value;
    }
    fillUploadTopics();
    $('hu-subject').addEventListener('change', fillUploadTopics);
    $('hu-topic').addEventListener('change', fillUploadMicros);
    $('hu-add-all').addEventListener('click', function () { uploadBuilderQuestions('all'); });
    $('hu-add-random').addEventListener('click', function () { uploadBuilderQuestions('random'); });
  }

  function uploadBuilderQuestions(mode) {
    var data = $('hu-data').value;
    if (!data.trim()) { T.toast('Paste your questions first', 'bad'); return; }
    var defaults = {
      subject: $('hu-subject').value,
      topic: $('hu-topic').value,
      micro_topic: $('hu-micro').value,
      difficulty: $('hu-difficulty').value
    };
    var body = { format: $('hu-format').value, data: data, defaults: defaults };
    $('hu-result').textContent = 'Uploading...';
    T.api('/api/teacher/questions/import', { method: 'POST', body: JSON.stringify(body) }).then(function (res) {
      var items = res.items || [];
      var msg = 'Added ' + res.added + ' question(s) to the bank.';
      if (res.skipped) { msg += ' Skipped ' + res.skipped + ' row(s).'; }
      var added = 0;
      if (items.length) {
        var chosen = items;
        if (mode === 'random') {
          var n = Math.max(1, parseInt($('hp-count').value, 10) || 10);
          chosen = shuffle(items).slice(0, n);
        }
        added = addQuestionsToBuilder(chosen);
      }
      msg += ' Added ' + added + ' to this homework.';
      if (res.errors && res.errors.length) {
        msg += ' Errors: ' + res.errors.map(function (er) { return 'row ' + er.row + ': ' + er.error; }).join('; ');
      }
      $('hu-result').textContent = msg;
      if (res.added) {
        $('hu-data').value = '';
        if (T.reloadBank) { T.reloadBank(); }
      }
      T.toast('Uploaded ' + res.added + ' question(s)', 'ok');
    }).catch(function (e) {
      $('hu-result').textContent = e.message;
      T.toast(e.message, 'bad');
    });
  }

  function addPicked(items, n, note) {
    var added = 0;
    items.forEach(function (q) {
      if (added >= n) { return; }
      if (builder.selected[q.id]) { return; }
      builder.selected[q.id] = q;
      builder.order.push(q.id);
      added += 1;
    });
    renderSelected();
    if (added < n) {
      $('hp-info').textContent = note || ('Only ' + added + ' new question(s) matched these filters.');
    } else {
      $('hp-info').textContent = 'Added ' + added + ' question(s). Total selected: ' + builder.order.length + '.';
    }
  }

  function pickQuestions(order) {
    var n = Math.max(1, Math.min(50, parseInt($('hp-count').value, 10) || 10));
    var p = new URLSearchParams();
    if ($('hp-subject').value) { p.set('subject', $('hp-subject').value); }
    if ($('hp-topic').value) { p.set('topic', $('hp-topic').value); }
    if ($('hp-difficulty').value) { p.set('difficulty', $('hp-difficulty').value); }
    var have = Object.keys(builder.selected).length;
    p.set('per_page', String(Math.min(100, n + have + 10)));
    if (order === 'random') { p.set('order', 'random'); }
    var skipGiven = $('hp-unused').checked;
    if (skipGiven) { p.set('used', '0'); }
    $('hp-info').textContent = 'Picking questions...';
    T.api('/api/teacher/questions?' + p.toString()).then(function (data) {
      if (!data.items || !data.items.length) {
        $('hp-info').textContent = skipGiven
          ? 'No questions left that were not given before. Untick "Skip questions already given" to pick from all questions.'
          : 'No questions match these filters.';
        return;
      }
      addPicked(data.items, n, skipGiven
        ? 'Only ' + data.items.length + ' question(s) not given before match these filters. Untick "Skip questions already given" to see all.'
        : '');
    }).catch(function (e) {
      $('hp-info').textContent = e.message;
    });
  }

  function resetBuilder() {
    builder.editingId = null;
    builder.selected = {};
    builder.order = [];
    $('builder-title').textContent = 'New homework';
    $('builder-cancel').classList.add('hidden');
    $('hb-title').value = '';
    $('hb-note').value = '';
    $('hb-mode').value = 'sheet';
    $('hb-show').checked = false;
    $('hp-unused').checked = true;
    $('hb-publish').textContent = 'Publish homework';
    $('hp-info').textContent = '';
    renderSelected();
  }

  function startEdit(hw) {
    T.api('/api/teacher/homeworks/' + hw.id).then(function (data) {
      resetBuilder();
      builder.editingId = hw.id;
      $('builder-title').textContent = 'Edit homework #' + hw.id;
      $('builder-cancel').classList.remove('hidden');
      $('hb-title').value = data.homework.title;
      $('hb-note').value = data.homework.note || '';
      $('hb-mode').value = data.homework.mode;
      $('hb-show').checked = !!data.homework.show_answers;
      $('hb-publish').textContent = 'Save changes';
      (data.questions || []).forEach(function (q) {
        builder.selected[q.id] = q;
        builder.order.push(q.id);
      });
      renderSelected();
      $('builder-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
      $('hp-info').textContent = 'Note: changing the selected questions resets student progress for this homework.';
    }).catch(function (e) { T.toast(e.message, 'bad'); });
  }

  function publish() {
    var title = $('hb-title').value.trim();
    if (title.length < 3) { T.toast('Give the homework a title (3+ characters)', 'bad'); $('hb-title').focus(); return; }
    var qids = builder.order.filter(function (id) { return builder.selected[id]; });
    if (!qids.length) { T.toast('Pick at least one question', 'bad'); return; }
    if (qids.length > 100) { T.toast('A homework can hold at most 100 questions', 'bad'); return; }
    var body = {
      title: title,
      note: $('hb-note').value.trim(),
      mode: $('hb-mode').value,
      show_answers: $('hb-show').checked,
      question_ids: qids
    };
    var req;
    if (builder.editingId) {
      req = T.api('/api/teacher/homeworks/' + builder.editingId, { method: 'PATCH', body: JSON.stringify(body) });
    } else {
      req = T.api('/api/teacher/homeworks', { method: 'POST', body: JSON.stringify(body) });
    }
    req.then(function (data) {
      T.toast(builder.editingId ? 'Homework updated' : 'Homework published: ' + data.homework.title, 'ok');
      resetBuilder();
      loadHomeworks();
    }).catch(function (e) { T.toast(e.message, 'bad'); });
  }

  /* ------------------------------------------------------------ students */

  function loadStudents() {
    return T.api('/api/teacher/students').then(function (data) {
      var tbody = $('st-list');
      tbody.innerHTML = '';
      var list = data.students || [];
      $('st-empty').classList.toggle('hidden', list.length > 0);
      list.forEach(function (s) {
        var tr = document.createElement('tr');
        tr.innerHTML = '<td><b>' + esc(s.name) + '</b></td>' +
          '<td class="nowrap">' + (s.username ? '<code>' + esc(s.username) + '</code>' : '<span class="muted">none</span> ') +
            (s.username ? '' : '') +
            '<button class="btn small" type="button" data-st-username="' + s.id + '" data-name="' + esc(s.name) + '" data-username="' + esc(s.username || '') + '">' + (s.username ? 'Change' : 'Set') + '</button></td>' +
          '<td class="nowrap">' + esc(T.fmtDate(s.created_at)) + '</td>' +
          '<td class="nowrap"><span class="chip ok">' + (s.done || 0) + '</span> / ' + (s.homeworks_total != null ? s.homeworks_total : '?') +
            ((s.seen || 0) ? ' <span class="chip warn">Seen ' + s.seen + '</span>' : '') +
            ((s.pending || 0) ? ' <span class="chip">Pending ' + s.pending + '</span>' : '') + '</td>' +
          '<td class="nowrap">' + (s.avg_score != null ? esc(s.avg_score) : '-') + '</td>' +
          '<td class="nowrap">' + esc(s.last_done ? T.fmtDate(s.last_done) : '-') + '</td>' +
          '<td class="nowrap">' + (s.has_password ? '<span class="chip ok">Set</span> ' : '<span class="chip warn">Not set</span> ') +
            '<button class="btn small" type="button" data-st-password="' + s.id + '" data-name="' + esc(s.name) + '">' + (s.has_password ? 'Reset password' : 'Set password') + '</button></td>' +
          '<td style="text-align:right"><button class="btn small danger" type="button" data-sid="' + s.id + '" data-name="' + esc(s.name) + '">Remove</button></td>';
        tbody.appendChild(tr);
      });
    }).catch(function (e) { T.toast(e.message, 'bad'); });
  }

  function addStudent(ev) {
    ev.preventDefault();
    var name = $('st-name').value.trim();
    var username = $('st-username').value.trim();
    if (name.length < 2) { T.toast('Name must be at least 2 characters', 'bad'); return; }
    if (username && !/^[A-Za-z0-9._-]{3,30}$/.test(username)) {
      T.toast('Username: 3-30 letters, numbers, dot, dash or underscore (no spaces)', 'bad');
      $('st-username').focus();
      return;
    }
    var password = $('st-password').value;
    if (password.length < 8 || password.length > 128 || !password.trim()) {
      T.toast('Password must be 8-128 characters', 'bad');
      $('st-password').focus();
      return;
    }
    T.api('/api/teacher/students', { method: 'POST', body: JSON.stringify({ name: name, username: username, password: password }) }).then(function () {
      $('st-name').value = '';
      $('st-username').value = '';
      $('st-password').value = '';
      T.toast('Student added: ' + name, 'ok');
      loadStudents();
    }).catch(function (e) {
      if (e.status === 409) { loadStudents(); }
      T.toast(e.message, 'bad');
    });
  }

  function resetStudentPassword(sid, name) {
    var modal = T.openModal(
      '<div class="modal-head"><h3>Reset password for ' + esc(name) + '</h3>' +
      '<button class="btn small" type="button" data-close>&times;</button></div>' +
      '<div class="stack">' +
        '<div class="field"><label for="st-new-password">New password</label>' +
        '<input id="st-new-password" type="password" minlength="8" maxlength="128" autocomplete="new-password" required></div>' +
      '</div>' +
      '<div class="modal-foot">' +
        '<button class="btn" type="button" data-close>Cancel</button>' +
        '<button id="st-password-save" class="btn primary" type="button">Save password</button>' +
      '</div>');
    var input = modal.querySelector('#st-new-password');
    input.focus();
    modal.querySelector('#st-password-save').addEventListener('click', function () {
      var password = input.value;
      if (password.length < 8 || password.length > 128 || !password.trim()) {
        T.toast('Password must be 8-128 characters', 'bad');
        input.focus();
        return;
      }
      var save = modal.querySelector('#st-password-save');
      save.disabled = true;
      T.api('/api/teacher/students/' + sid + '/password', {
        method: 'PUT', body: JSON.stringify({ password: password })
      }).then(function () {
        T.closeModal();
        T.toast('Password reset for ' + name, 'ok');
      }).catch(function (e) {
        save.disabled = false;
        T.toast(e.message, 'bad');
      });
    });
  }

  function setStudentUsername(sid, name, cur) {
    var modal = T.openModal(
      '<div class="modal-head"><h3>Username for ' + esc(name) + '</h3>' +
      '<button class="btn small" type="button" data-close>&times;</button></div>' +
      '<div class="stack">' +
        '<p class="muted small" style="margin:0">The student can log in with this username or with their full name. Use 3-30 letters, numbers, dot, dash or underscore (no spaces). Leave empty to remove the username.</p>' +
        '<div class="field"><label for="st-new-username">Username</label>' +
        '<input id="st-new-username" type="text" maxlength="30" value="' + esc(cur || '') + '" autocomplete="off"></div>' +
      '</div>' +
      '<div class="modal-foot">' +
        '<button class="btn" type="button" data-close>Cancel</button>' +
        '<button id="st-username-save" class="btn primary" type="button">Save username</button>' +
      '</div>');
    var input = modal.querySelector('#st-new-username');
    input.focus();
    modal.querySelector('#st-username-save').addEventListener('click', function () {
      var username = input.value.trim();
      if (username && !/^[A-Za-z0-9._-]{3,30}$/.test(username)) {
        T.toast('Username: 3-30 letters, numbers, dot, dash or underscore (no spaces)', 'bad');
        input.focus();
        return;
      }
      var save = modal.querySelector('#st-username-save');
      save.disabled = true;
      T.api('/api/teacher/students/' + sid + '/username', {
        method: 'PUT', body: JSON.stringify({ username: username })
      }).then(function () {
        T.closeModal();
        T.toast(username ? 'Username set for ' + name + ': ' + username : 'Username removed for ' + name, 'ok');
        loadStudents();
      }).catch(function (e) {
        save.disabled = false;
        T.toast(e.message, 'bad');
      });
    });
  }

  function studentClick(ev) {
    var usernameBtn = ev.target.closest('button[data-st-username]');
    if (usernameBtn) {
      setStudentUsername(usernameBtn.getAttribute('data-st-username'), usernameBtn.getAttribute('data-name'),
        usernameBtn.getAttribute('data-username') || '');
      return;
    }
    var passwordBtn = ev.target.closest('button[data-st-password]');
    if (passwordBtn) {
      resetStudentPassword(passwordBtn.getAttribute('data-st-password'), passwordBtn.getAttribute('data-name'));
      return;
    }
    var btn = ev.target.closest('button[data-sid]');
    if (!btn) { return; }
    var sid = btn.getAttribute('data-sid');
    var name = btn.getAttribute('data-name');
    if (!window.confirm('Remove ' + name + ' and all their progress?')) { return; }
    T.api('/api/teacher/students/' + sid, { method: 'DELETE' }).then(function () {
      T.toast('Student removed', 'ok');
      loadStudents();
    }).catch(function (e) {
      if (e.status === 404) {
        loadStudents();
        T.toast('Student list was out of date and has been refreshed', 'bad');
        return;
      }
      T.toast(e.message, 'bad');
    });
  }

  /* ------------------------------------------------------------ wiring */

  function setup() {
    setupBuilderSelects();
    resetBuilder();
    renderSelected();
    loadHomeworks();
    loadStudents();

    $('hw-cards').addEventListener('click', hwClick);
    $('hp-pick-random').addEventListener('click', function () { pickQuestions('random'); });
    $('hp-pick-first').addEventListener('click', function () { pickQuestions('first'); });
    $('hb-publish').addEventListener('click', publish);
    $('hb-clear').addEventListener('click', function () { builder.selected = {}; builder.order = []; renderSelected(); });
    $('builder-cancel').addEventListener('click', resetBuilder);
    $('hb-selected').addEventListener('click', function (ev) {
      var b = ev.target.closest('button[data-rm]');
      if (b) { removeSelected(parseInt(b.getAttribute('data-rm'), 10)); }
    });
    $('st-form').addEventListener('submit', addStudent);
    $('st-list').addEventListener('click', studentClick);
    setupBuilderUpload();
  }

  T.addQuestionsToBuilder = addQuestionsToBuilder;
  T.setup = setup;
  T.loadHomeworks = loadHomeworks;
  T.loadStudents = loadStudents;
})();
