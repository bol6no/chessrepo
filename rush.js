/* ==========================================================================
   ТАКТИЧЕСКИЙ ШТУРМ + ЛИГА
   Отдельный модуль: своя доска, таймер, жизни, серия и общая таблица.
   Таблица живёт в облаке 24/7 (запись и чтение через публичный API),
   поэтому рекорды видны всем, а не только на своём телефоне.
   ========================================================================== */
var Rush = (function () {
  'use strict';

  var API = 'https://v2-chess-trainer.v2.site/_api/data/rush_scores';
  var NICK_KEY = 'tempo.nick.v1';
  var WEEK_KEY = 'tempo.rush.week.v1';

  var FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
  var SVG_NS = 'http://www.w3.org/2000/svg';

  var state = {
    screen: 'intro',       /* intro | play | over */
    log: [],               /* последние решения — чтобы ответ не исчезал */
    flip: false,           /* доска снизу тем цветом, которым играешь ты */
    flipManual: null,      /* если игрок перевернул доску сам — уважаем выбор */
    playerColor: 'w',
    leagueMode: 'rush',    /* rush | trainer */
    level: 'normal',
    seconds: 60,
    puzzle: null,
    deck: [],
    deckPos: 0,
    game: null,
    first: null,
    squares: {},
    selected: null,
    score: 0,
    solved: 0,
    streak: 0,
    bestStreak: 0,
    lives: 3,
    timeLeft: 60,
    timerId: null,
    locked: false,
    wrong: 0
  };

  var dom = {};

  /* ---------- утилиты ---------- */
  function $(sel) { return document.querySelector(sel); }
  function on(el, ev, fn) { if (el) { el.addEventListener(ev, fn); } }
  function haptic(kind) {
    try {
      var h = window.Telegram && window.Telegram.WebApp && window.Telegram.WebApp.HapticFeedback;
      if (!h) { return; }
      if (kind === 'success') { h.notificationOccurred('success'); }
      else if (kind === 'error') { h.notificationOccurred('error'); }
      else { h.impactOccurred('light'); }
    } catch (e) { /* без вибрации тоже живём */ }
  }
  function nick() {
    var saved = '';
    try { saved = localStorage.getItem(NICK_KEY) || ''; } catch (e) { saved = ''; }
    if (saved) { return saved; }
    var tg = window.Telegram && window.Telegram.WebApp;
    var name = tg && tg.initDataUnsafe && tg.initDataUnsafe.user
      ? (tg.initDataUnsafe.user.first_name || tg.initDataUnsafe.user.username || '')
      : '';
    return (name || 'Игрок').slice(0, 16);
  }
  function saveNick(v) {
    try { localStorage.setItem(NICK_KEY, v); } catch (e) { /* приватный режим */ }
  }
  var POINTS_KEY = 'tempo.points.v1';
  var pointsTimer = null;

  function tgId() {
    try {
      var tg = window.Telegram && window.Telegram.WebApp;
      if (tg && tg.initDataUnsafe && tg.initDataUnsafe.user && tg.initDataUnsafe.user.id) {
        return tg.initDataUnsafe.user.id;
      }
    } catch (e) { /* вне Telegram */ }
    return null;
  }

  function pointsState() {
    var raw = null;
    try { raw = JSON.parse(localStorage.getItem(POINTS_KEY) || 'null'); } catch (e) { raw = null; }
    var week = weekStart().getTime();
    if (!raw || raw.week !== week) { raw = { week: week, total: 0 }; }
    return raw;
  }

  function pointsSave(st) {
    try { localStorage.setItem(POINTS_KEY, JSON.stringify(st)); } catch (e) { /* ok */ }
  }

  /* Очки за тренажёр: копятся локально и уходят в общий зачёт с задержкой,
     чтобы не отправлять запрос на каждый ход. */
  function award(n) {
    if (!n) { return 0; }
    var st = pointsState();
    st.total = (st.total || 0) + n;
    pointsSave(st);
    if (pointsTimer) { clearTimeout(pointsTimer); }
    pointsTimer = setTimeout(submitPoints, 4000);
    return st.total;
  }

  function submitPoints() {
    var st = pointsState();
    if (!st.total) { return; }
    var payload = {
      nick: nick().slice(0, 16),
      score: 0,
      solved: 0,
      streak: 0,
      mode: 'trainer',
      points: st.total
    };
    var id = tgId();
    if (id) { payload.tg_id = id; }
    fetch(API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }).catch(function () { /* офлайн — очки останутся локально */ });
  }

  function weekStart() {
    var d = new Date();
    var day = (d.getDay() + 6) % 7;              /* 0 = понедельник */
    d.setDate(d.getDate() - day);
    d.setHours(0, 0, 0, 0);
    return d;
  }
  function fmtTime(sec) {
    var m = Math.floor(sec / 60);
    var s = sec % 60;
    return m + ':' + (s < 10 ? '0' + s : s);
  }
  function isLight(col, row) { return (col + row) % 2 === 1; }

  /* ---------- доска ---------- */
  function buildBoard() {
    if (!dom.board) { return; }
    dom.board.innerHTML = '';
    state.squares = {};
    /* Порядок вставки и есть поворот доски: клетки идут сверху вниз,
       поэтому при игре за чёрных начинаем с a1. */
    var rows = state.flip ? [7, 6, 5, 4, 3, 2, 1, 0] : [0, 1, 2, 3, 4, 5, 6, 7];
    var cols = state.flip ? [7, 6, 5, 4, 3, 2, 1, 0] : [0, 1, 2, 3, 4, 5, 6, 7];
    for (var ri = 0; ri < 8; ri++) {
      for (var ci = 0; ci < 8; ci++) {
        var r = rows[ri];
        var c = cols[ci];
        var name = FILES[c] + (8 - r);
        var sq = document.createElement('div');
        sq.className = 'sq ' + (isLight(c, r) ? 'light' : 'dark');
        sq.dataset.sq = name;
        sq.addEventListener('click', makeClickHandler(name));
        state.squares[name] = sq;
        dom.board.appendChild(sq);
      }
    }
  }

  function pieceEl(code) {
    var el = document.createElement('div');
    el.className = 'piece';
    el.dataset.piece = code;
    var sym = document.getElementById('pc-' + code);
    var svg = document.createElementNS(SVG_NS, 'svg');
    /* viewBox берём у самого символа: у разных наборов он разный,
       иначе фигуры на доске штурма выходили другого размера */
    svg.setAttribute('viewBox', (sym && sym.getAttribute('viewBox')) || '0 0 45 45');
    var use = document.createElementNS(SVG_NS, 'use');
    use.setAttribute('href', '#pc-' + code);
    use.setAttributeNS('http://www.w3.org/1999/xlink', 'xlink:href', '#pc-' + code);
    svg.appendChild(use);
    el.appendChild(svg);
    return el;
  }

  function clearMarks() {
    Object.keys(state.squares).forEach(function (k) {
      var s = state.squares[k];
      s.classList.remove('sel', 'last', 'hint-from', 'hint-to', 'move', 'capture', 'check');
      var pieces = s.querySelectorAll('.piece');
      for (var i = 0; i < pieces.length; i++) { pieces[i].remove(); }
    });
  }

  function renderBoard() {
    if (!state.game || !dom.board) { return; }
    clearMarks();
    var board = state.game.board();
    for (var r = 0; r < 8; r++) {
      for (var c = 0; c < 8; c++) {
        var cell = board[r] && board[r][c];
        if (!cell) { continue; }
        var name = FILES[c] + (8 - r);
        var sq = state.squares[name];
        if (sq) { sq.appendChild(pieceEl(cell.color + String(cell.type).toUpperCase())); }
      }
    }
    if (state.selected && state.squares[state.selected]) {
      state.squares[state.selected].classList.add('sel');
      legalTargets(state.selected).forEach(function (to) {
        var s = state.squares[to];
        if (!s) { return; }
        s.classList.add(state.game.get(to) ? 'capture' : 'move');
      });
    }
  }

  function legalTargets(from) {
    var moves = state.game.moves({ square: from, verbose: true });
    return moves.map(function (m) { return m.to; });
  }

  function showSolution() {
    var p = state.puzzle;
    if (!p) { return; }
    if (state.squares[p.from]) { state.squares[p.from].classList.add('hint-from'); }
    if (state.squares[p.to]) { state.squares[p.to].classList.add('hint-to'); }
  }

  /* ---------- логика задачи ---------- */
  function makeClickHandler(name) {
    return function () {
      if (state.locked || !state.game) { return; }
      var piece = state.game.get(name);
      if (state.selected) {
        if (name === state.selected) {
          state.selected = null;
          renderBoard();
          return;
        }
        var legal = state.game.moves({ square: state.selected, verbose: true })
          .filter(function (m) { return m.to === name; });
        if (legal.length) {
          attempt(state.selected, name, legal[0].promotion || null);
          return;
        }
      }
      if (piece && piece.color === state.game.turn()) {
        state.selected = name;
        renderBoard();
        haptic('light');
        return;
      }
      state.selected = null;
      renderBoard();
    };
  }

  function attempt(from, to, promo) {
    var p = state.puzzle;
    state.locked = true;
    state.selected = null;
    var correct = p && p.from === from && p.to === to && (!p.promo || p.promo === (promo || 'q'));

    if (correct) {
      var gain = 10 + Math.min(20, state.streak * 2);
      state.score += gain;
      state.solved++;
      state.streak++;
      if (state.streak > state.bestStreak) { state.bestStreak = state.streak; }
      haptic('success');
      try { state.game.move({ from: from, to: to, promotion: promo || 'q' }); } catch (e) { /* ход уже проверен */ }
      renderBoard();
      feed('Верно · ' + p.san + ' · +' + gain, 'ok');
      popScore('+' + gain, false);
      logResult(p.san, gain, false);
      refreshHud();
      /* 620 мс не хватало прочитать ход — держим ответ чуть дольше */
      setTimeout(nextPuzzle, 1050);
    } else {
      state.lives--;
      state.streak = 0;
      state.wrong++;
      haptic('error');
      feed('Мимо · правильно ' + (p ? p.san : '—'), 'bad');
      popScore('−1 жизнь', true);
      logResult(p ? p.san : '—', 0, true);
      showSolution();
      refreshHud();
      if (state.lives <= 0) {
        setTimeout(function () { finish('Жизни кончились'); }, 900);
      } else {
        setTimeout(nextPuzzle, 1300);
      }
    }
  }

  function popScore(text, bad) {
    if (!dom.pop) { return; }
    dom.pop.hidden = true;
    dom.pop.textContent = text;
    dom.pop.className = 'rush-pop' + (bad ? ' is-bad' : '');
    /* перезапуск анимации: без этого второй раз она не проигрывается */
    void dom.pop.offsetWidth;
    dom.pop.hidden = false;
  }

  function logResult(san, gain, bad) {
    state.log.unshift({ san: san, gain: gain, bad: !!bad });
    if (state.log.length > 3) { state.log.length = 3; }
    if (!dom.log) { return; }
    var html = '';
    for (var i = 0; i < state.log.length; i++) {
      var it = state.log[i];
      html += '<span class="item' + (it.bad ? ' is-bad' : '') + '">' +
        (it.bad ? '✕ ' : '✓ ') + it.san +
        (it.gain ? ' <small>' + (it.gain > 0 ? '+' : '') + it.gain + '</small>' : '') +
        '</span>';
    }
    dom.log.innerHTML = html;
  }

  function updateWho() {
    if (!dom.who) { return; }
    dom.who.classList.toggle('is-black', state.playerColor === 'b');
    var label = dom.who.querySelector('span');
    if (label) {
      label.textContent = state.playerColor === 'b' ? 'Ты играешь чёрными' : 'Ты играешь белыми';
    }
  }

  function feed(text, cls) {
    if (!dom.feed) { return; }
    dom.feed.textContent = text;
    dom.feed.className = 'rush-feed' + (cls ? ' is-' + cls : '');
  }

  function refreshHud() {
    if (dom.score) { dom.score.textContent = String(state.score); }
    if (dom.streak) { dom.streak.textContent = String(state.streak); }
    if (dom.time) { dom.time.textContent = fmtTime(state.timeLeft); }
    if (dom.lives) {
      var html = '';
      for (var i = 0; i < 3; i++) {
        html += '<i class="life' + (i < state.lives ? ' is-on' : '') + '"></i>';
      }
      dom.lives.innerHTML = html;
    }
    if (dom.rating) {
      dom.rating.textContent = state.puzzle ? 'рейтинг ' + state.puzzle.rating : '';
    }
  }

  function nextPuzzle() {
    if (state.lives <= 0 || state.timeLeft <= 0) { return; }
    if (state.deckPos >= state.deck.length) {
      state.deck = Tactics.deck(state.level, state.bestStreak);
      state.deckPos = 0;
    }
    var p = state.deck[state.deckPos++];
    state.puzzle = p;
    state.game = new Chess(p.fen);
    state.first = null;
    state.selected = null;
    state.locked = false;

    /* Половина задач — за чёрных. Доска обязана развернуться, иначе
       непонятно, за кого играешь и куда идут фигуры. */
    state.playerColor = state.game.turn();
    var flip = state.flipManual === null ? (state.playerColor === 'b') : state.flipManual;
    if (flip !== state.flip) {
      state.flip = flip;
      buildBoard();
    }
    updateWho();
    renderBoard();
    feed('Твой ход · найди тактику', '');
    refreshHud();
  }

  /* Пропуск задачи: без потери жизни, но и без очков — серия сгорает */
  function skip() {
    if (state.screen !== 'play' || state.locked) { return; }
    var p = state.puzzle;
    state.locked = true;
    state.streak = 0;
    state.selected = null;
    if (p) { feed('Пропуск · здесь было ' + p.san, 'bad'); logResult(p.san, 0, true); }
    showSolution();
    refreshHud();
    setTimeout(function () {
      if (state.screen !== 'play') { return; }
      state.locked = false;
      nextPuzzle();
    }, 900);
  }

  function flipBoard() {
    state.flip = !state.flip;
    state.flipManual = state.flip;
    buildBoard();
    renderBoard();
    haptic('light');
  }

  /* Игрок ушёл с экрана — забег закрываем, а не считаем таймер в фоне */
  function leave() {
    if (state.screen === 'play') {
      if (state.timeLeft > 0) { finish('Забег прерван'); }
      else { finish('Время вышло'); }
      return;
    }
    clearInterval(state.timerId);
    state.timerId = null;
    state.locked = false;
  }

  /* ---------- партия штурма ---------- */
  function start() {
    state.log = [];
    if (dom.log) { dom.log.innerHTML = ''; }
    if (dom.pop) { dom.pop.hidden = true; }
    state.flipManual = null;
    state.score = 0;
    state.solved = 0;
    state.streak = 0;
    state.bestStreak = 0;
    state.lives = 3;
    state.wrong = 0;
    state.timeLeft = state.seconds;
    state.deck = Tactics.deck(state.level, 0);
    state.deckPos = 0;
    state.screen = 'play';
    showView('play');
    refreshHud();
    nextPuzzle();
    clearInterval(state.timerId);
    state.timerId = setInterval(function () {
      state.timeLeft--;
      if (state.timeLeft <= 0) {
        clearInterval(state.timerId);
        finish('Время вышло');
        return;
      }
      refreshHud();
    }, 1000);
  }

  function finish(reason) {
    if (state.screen === 'over') { return; }
    clearInterval(state.timerId);
    state.screen = 'over';
    state.locked = true;

    var best = Number(localStorage.getItem('tempo.rush.best') || 0);
    if (state.score > best) {
      try { localStorage.setItem('tempo.rush.best', String(state.score)); } catch (e) { /* ok */ }
    }

    if (dom.overReason) { dom.overReason.textContent = reason; }
    if (dom.overScore) { dom.overScore.textContent = String(state.score); }
    if (dom.overSolved) { dom.overSolved.textContent = String(state.solved); }
    if (dom.overStreak) { dom.overStreak.textContent = String(state.bestStreak); }
    if (dom.overRating) { dom.overRating.textContent = estimateRating(); }
    showView('over');
    submit();
  }

  function estimateRating() {
    /* грубая прикидка: 800 + 12 за задачу + 6 за серию */
    var r = 800 + state.solved * 12 + state.bestStreak * 6;
    return String(Math.min(2400, r));
  }

  function showView(view) {
    ['intro', 'play', 'over'].forEach(function (v) {
      var el = $('[data-rush-view="' + v + '"]');
      if (el) { el.hidden = v !== view; }
    });
  }

  /* ---------- облачная таблица ---------- */
  function submit() {
    if (state.score <= 0) { return; }
    var payload = {
      nick: nick().slice(0, 16),
      score: state.score,
      solved: state.solved,
      streak: state.bestStreak,
      mode: 'rush',
      points: state.score
    };
    var tg = tgId();
    if (tg) { payload.tg_id = tg; }
    fetch(API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }).then(function (r) { return r.json(); })
      .then(function (res) {
        if (res && res.ok && res.row) {
          try { localStorage.setItem(WEEK_KEY, JSON.stringify({ id: res.row.id, score: res.row.score })); } catch (e) { /* ok */ }
        }
      })
      .catch(function () { /* офлайн — рекорд остался на устройстве */ });
  }

  function fetchLeague(mode) {
    var metric = mode === 'trainer' ? 'points' : 'score';
    return fetch(API + '?order=' + metric + '.desc&limit=200', { headers: { 'Accept': 'application/json' } })
      .then(function (r) { return r.json(); })
      .then(function (res) {
        if (!res || !res.ok || !res.rows) { return []; }
        var start = weekStart().getTime();
        var mineNick = nick().toLowerCase();
        var mineTg = tgId();
        var rows = res.rows.filter(function (row) {
          var t = Date.parse(row.created_at);
          return isFinite(t) && t >= start && row.mode === mode;
        });
        /* один лучший результат на игрока: по telegram id, иначе по нику */
        var best = {};
        rows.forEach(function (r) {
          var key = r.tg_id ? 'tg:' + r.tg_id : 'nick:' + String(r.nick || '—').toLowerCase();
          var val = metric === 'trainer' ? (r.points || 0) : (r.score || 0);
          var prev = best[key];
          var prevVal = prev ? (metric === 'trainer' ? (prev.points || 0) : (prev.score || 0)) : -1;
          if (!prev || val > prevVal) { best[key] = r; }
        });
        var list = Object.keys(best).map(function (k) { return best[k]; });
        list.sort(function (a, b) {
          var av = metric === 'trainer' ? (a.points || 0) : (a.score || 0);
          var bv = metric === 'trainer' ? (b.points || 0) : (b.score || 0);
          return bv - av;
        });
        list.forEach(function (r) {
          r.isMine = (mineTg && r.tg_id && Number(r.tg_id) === Number(mineTg)) ||
                     String(r.nick || '').toLowerCase() === mineNick;
          r.metricValue = metric === 'trainer' ? (r.points || 0) : (r.score || 0);
        });
        return list;
      })
      .catch(function () { return []; });
  }

  function renderLeague() {
    if (!dom.leagueBody) { return; }
    var mode = state.leagueMode || 'rush';
    dom.leagueBody.innerHTML = '<div class="league-empty">Загружаю таблицу…</div>';
    fetchLeague(mode).then(function (list) {
      if (!list.length) {
        dom.leagueBody.innerHTML = '<div class="league-empty">' + (mode === 'trainer'
          ? 'На этой неделе ещё никто не набрал очки в тренажёре. Пройди линию дебюта — и ты будешь первым.'
          : 'На этой неделе ещё нет результатов. Сыграй штурм — и ты будешь первым.') + '</div>';
        return;
      }
      var html = '';
      var top = list.slice(0, 20);
      var myRank = 0;
      list.forEach(function (r, i) { if (r.isMine && !myRank) { myRank = i + 1; } });

      top.forEach(function (r, i) {
        var place = i + 1;
        html += '<div class="league-row' + (r.isMine ? ' is-mine' : '') + '">' +
          '<span class="league-place">' + place + '</span>' +
          '<span class="league-nick">' + escapeHtml(String(r.nick || '—')) +
            (r.isMine ? ' <i class="league-you">ты</i>' : '') + '</span>' +
          '<span class="league-score">' + (mode === 'trainer' ? r.points + ' очк.' : r.score) + '</span>' +
          '<span class="league-sub">' + (mode === 'trainer'
            ? 'очки за пройденные линии'
            : r.solved + ' задач · серия ' + r.streak) + '</span>' +
          '</div>';
      });
      dom.leagueBody.innerHTML = html;
      if (dom.leagueMine) {
        dom.leagueMine.textContent = myRank
          ? 'Ты ' + myRank + '-й на этой неделе'
          : (mode === 'trainer'
            ? 'Тебя пока нет в зачёте — пройди линию дебюта'
            : 'Тебя пока нет в таблице — сыграй штурм');
      }
    });
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /* ---------- публичное API ---------- */
  function open() {
    /* если штурм бросили на середине, старый таймер не должен
       досчитывать в фоне и выкидывать на экран итогов */
    clearInterval(state.timerId);
    state.timerId = null;
    state.locked = false;
    state.screen = 'intro';
    showView('intro');
    if (dom.nickInput) { dom.nickInput.value = nick(); }
    if (dom.bestScore) {
      var best = localStorage.getItem('tempo.rush.best') || '0';
      dom.bestScore.textContent = best;
    }
    state.locked = false;
    updateWho();
    if (window.showScreen) { window.showScreen('rush'); }
  }

  function league() {
    if (dom.nickInput) { dom.nickInput.value = nick(); }
    renderLeague();
    var myTrainer = pointsState().total;
    if (dom.leaguePoints) { dom.leaguePoints.textContent = String(myTrainer); }
    if (window.showScreen) { window.showScreen('league'); }
  }

  function init() {
    dom = {
      board: $('#rushBoard'),
      score: $('#rushScore'),
      streak: $('#rushStreak'),
      time: $('#rushTime'),
      lives: $('#rushLives'),
      feed: $('#rushFeed'),
      rating: $('#rushRating'),
      who: $('#rushWho'),
      pop: $('#rushPop'),
      log: $('#rushLog'),
      overScore: $('#rushOverScore'),
      overSolved: $('#rushOverSolved'),
      overStreak: $('#rushOverStreak'),
      overRating: $('#rushOverRating'),
      overReason: $('#rushOverReason'),
      leagueBody: $('#leagueBody'),
      leagueMine: $('#leagueMine'),
      nickInput: $('#leagueNick'),
      leaguePoints: $('#leaguePoints'),
      bestScore: $('#rushBest')
    };

    buildBoard();

    /* уровни и время */
    var segLevel = $('#rushLevel');
    if (segLevel) {
      segLevel.addEventListener('click', function (e) {
        var btn = e.target.closest('.seg');
        if (!btn) { return; }
        state.level = btn.dataset.level;
        Array.prototype.forEach.call(segLevel.querySelectorAll('.seg'), function (b) {
          b.classList.toggle('is-active', b === btn);
        });
        haptic('light');
      });
    }
    var segTime = $('#rushTimeChoose');
    if (segTime) {
      segTime.addEventListener('click', function (e) {
        var btn = e.target.closest('.seg');
        if (!btn) { return; }
        state.seconds = parseInt(btn.dataset.seconds, 10) || 60;
        Array.prototype.forEach.call(segTime.querySelectorAll('.seg'), function (b) {
          b.classList.toggle('is-active', b === btn);
        });
        haptic('light');
      });
    }

    on($('#btnRushStart'), 'click', start);
    on($('#btnRushSkip'), 'click', skip);
    on($('#btnRushFlip'), 'click', flipBoard);
    on($('#btnRushAgain'), 'click', start);
    on($('#btnRushLeague'), 'click', league);
    on($('#btnLeagueRefresh'), 'click', renderLeague);

    var leagueMode = $('#leagueMode');
    if (leagueMode) {
      leagueMode.addEventListener('click', function (e) {
        var btn = e.target.closest('.seg');
        if (!btn) { return; }
        state.leagueMode = btn.dataset.mode || 'rush';
        Array.prototype.forEach.call(leagueMode.querySelectorAll('.seg'), function (b) {
          b.classList.toggle('is-active', b === btn);
        });
        haptic('light');
        renderLeague();
      });
    }

    if (dom.nickInput) {
      dom.nickInput.addEventListener('change', function () {
        var v = String(dom.nickInput.value || '').trim().slice(0, 16);
        if (v) { saveNick(v); renderLeague(); }
      });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  return {
    open: open,
    league: league,
    leave: leave,
    skip: skip,
    flip: flipBoard,
    init: init,
    state: state,
    award: award,
    points: function () { return pointsState().total; },
    submitPoints: submitPoints
  };
})();
