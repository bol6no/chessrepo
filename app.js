/* ============================================================================
   app.js — вся логика интерфейса Chess Trainer
   ----------------------------------------------------------------------------
   Работает поверх уже готовых index.html + styles.css + openings.js + engine.js

   Секции:
     01. Telegram Mini App (ready/expand/disableVerticalSwipes/тактильный отклик)
     02. Мелкие утилиты, звук, тосты
     03. Состояние приложения и localStorage
     04. Доска: построение, отрисовка фигур, координаты, стрелки, Eval Bar
     05. Список дебютов и старт партии
     06. Ходы: тап-тап и drag-and-drop, превращение пешки
     07. Разбор хода: движок, классификация, панель тренера
     08. Ответ тренера и режимы (тренировка / спарринг)
     09. Вкладки: разбор, дерево дебюта, список ходов
     10. Навигация по партии, подсказка, PGN, съеденный материал
     11. Завершение партии и итоги
     12. Настройки и нижние панели
     13. Запуск
   ========================================================================== */
(function () {
  'use strict';

  /* ==========================================================================
     01. TELEGRAM MINI APP
     ========================================================================== */

  var TG = (typeof window !== 'undefined' && window.Telegram && window.Telegram.WebApp) || null;

  /* viewBox текущего набора фигур: у «Маэстро» он 0 1.5 50 50, у классики 0 0 45 45.
     Раньше он был зашит как 0 0 45 45, из-за чего на доске штурма фигуры выходили мельче. */
  var PIECE_VB = '0 0 45 45';
  function pieceVb() { return PIECE_VB; }

  function tgInit() {
    if (!TG) { return; }
    try {
      if (typeof TG.ready === 'function') { TG.ready(); }
      if (typeof TG.expand === 'function') { TG.expand(); }
      if (typeof TG.disableVerticalSwipes === 'function') { TG.disableVerticalSwipes(); }
      if (typeof TG.disableClosingConfirmation === 'function') { TG.disableClosingConfirmation(); }
      if (typeof TG.setHeaderColor === 'function') {
        try { TG.setHeaderColor('#312e2b'); } catch (e) { /* старые клиенты */ }
      }
      if (typeof TG.setBackgroundColor === 'function') {
        try { TG.setBackgroundColor('#312e2b'); } catch (e) { /* старые клиенты */ }
      }
      if (typeof TG.enableClosingConfirmation === 'function') { TG.enableClosingConfirmation(); }
      if (typeof TG.onEvent === 'function') {
        TG.onEvent('viewportChanged', function () {
          if (typeof fitBoard === 'function') { requestAnimationFrame(fitBoard); }
        });
      }
    } catch (e) { /* внутри Telegram всё опционально */ }
  }

  function haptic(kind) {
    if (!settings.haptics || !TG || !TG.HapticFeedback) { return; }
    try {
      if (kind === 'move' || kind === 'select') {
        TG.HapticFeedback.impactOccurred('light');
      } else if (kind === 'capture') {
        TG.HapticFeedback.impactOccurred('medium');
      } else if (kind === 'error') {
        TG.HapticFeedback.notificationOccurred('error');
      } else if (kind === 'success') {
        TG.HapticFeedback.notificationOccurred('success');
      } else {
        TG.HapticFeedback.impactOccurred('light');
      }
    } catch (e) { /* игнорируем */ }
  }

  /* ==========================================================================
     02. УТИЛИТЫ
     ========================================================================== */

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  function on(el, evt, fn, opts) {
    if (!el) { return; }
    el.addEventListener(evt, fn, opts || false);
  }

  function clamp(v, min, max) { return Math.max(min, Math.min(max, v)); }

  function escapeHtml(str) {
    return String(str === undefined || str === null ? '' : str)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  var FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
  var RANKS = ['8', '7', '6', '5', '4', '3', '2', '1'];

  function squareName(col, row) { return FILES[col] + RANKS[row]; }

  function isLightSquare(col, row) { return (col + row) % 2 === 0; }

  /* --- Тост --- */
  var toastTimer = null;
  function toast(message) {
    var el = dom.toast;
    if (!el) { return; }
    el.textContent = message;
    el.hidden = false;
    /* перезапуск анимации */
    el.classList.remove('is-visible');
    void el.offsetWidth;
    el.classList.add('is-visible');
    if (toastTimer) { clearTimeout(toastTimer); }
    toastTimer = setTimeout(function () {
      el.classList.remove('is-visible');
      setTimeout(function () { el.hidden = true; }, 280);
    }, 2100);
  }

  /* --- Звук хода без внешних файлов (WebAudio) --- */
  var audioCtx = null;
  function playSound(type) {
    if (!settings.sound) { return; }
    try {
      var Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) { return; }
      if (!audioCtx) { audioCtx = new Ctx(); }
      if (audioCtx.state === 'suspended') { audioCtx.resume(); }
      var osc = audioCtx.createOscillator();
      var gain = audioCtx.createGain();
      var freq = type === 'capture' ? 220 : type === 'error' ? 150 : 320;
      var dur = type === 'capture' ? 0.09 : 0.05;
      osc.type = 'triangle';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.001, audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(type === 'capture' ? 0.10 : 0.06, audioCtx.currentTime + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + dur);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start();
      osc.stop(audioCtx.currentTime + dur + 0.02);
    } catch (e) { /* звук не критичен */ }
  }

  /* ==========================================================================
     03. СОСТОЯНИЕ И LOCALSTORAGE
     ========================================================================== */

  var STORAGE_KEY = 'chess-trainer-v1';

  var DEFAULT_SETTINGS = {
    evalBar: true,
    arrows: true,
    coords: true,
    haptics: true,
    sound: true,
    anim: true,
    board: 'green',
    level: 'normal',
    pieces: 'maestro'
  };

  var settings = Object.assign({}, DEFAULT_SETTINGS);

  var store = {
    settings: Object.assign({}, DEFAULT_SETTINGS),
    progress: {},
    sessions: 0,
    accuracySum: 0,
    accuracyCount: 0,
    streakDays: 0,
    lastPlayedDay: '',
    lastOpening: ''
  };

  function loadStore() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) { return; }
      var parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        store.settings = Object.assign({}, DEFAULT_SETTINGS, parsed.settings || {});
        store.progress = parsed.progress || {};
        store.sessions = parsed.sessions || 0;
        store.accuracySum = parsed.accuracySum || 0;
        store.accuracyCount = parsed.accuracyCount || 0;
        store.streakDays = parsed.streakDays || 0;
        store.lastPlayedDay = parsed.lastPlayedDay || '';
        store.lastOpening = parsed.lastOpening || '';
      }
    } catch (e) { /* повреждённое хранилище — просто начинаем заново */ }
  }

  function saveStore() {
    try {
      store.settings = Object.assign({}, settings);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
    } catch (e) { /* приватный режим / переполнение */ }
  }

  function todayKey() {
    var d = new Date();
    return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
  }

  function touchStreak() {
    var today = todayKey();
    if (store.lastPlayedDay === today) { return; }
    var yesterday = (function () {
      var d = new Date();
      d.setDate(d.getDate() - 1);
      return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
    })();
    store.streakDays = store.lastPlayedDay === yesterday ? store.streakDays + 1 : 1;
    store.lastPlayedDay = today;
  }

  var ChessCtor = window.Chess;

  var state = {
    screen: 'home',
    turn: 0,              /* растёт при любом откате: старые таймеры хода гаснут */
    mode: 'train',
    sideChoice: 'w',
    opening: null,
    game: null,
    startFen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
    playerColor: 'w',
    history: [],          /* { san, from, to, promotion, color, captured, fenAfter, classification } */
    viewIndex: 0,
    flipped: false,
    selected: null,
    legalTargets: [],
    drag: null,
    pendingPromotion: null,
    thinking: false,
    panelsOpen: false,
    activeTab: null,
    playerTurn: true,
    gameOver: false,
    reviewTimer: null,
    lastEval: 0,
    lastMate: null,
    hint: null,
    filter: 'all',
    query: '',
    drill: null,          /* { mode: 'line'|'branch', ... } — режим тренажёра */
    coachFull: ''         /* полный текст «Почему?» для панели тренера */
  };

  var dom = {};

  /* ==========================================================================
     04. ДОСКА
     ========================================================================== */

  var SVG_NS = 'http://www.w3.org/2000/svg';

  /* Порядок клеток в DOM зависит от того, перевёрнута ли доска */
  function viewOrder() {
    var order = [];
    for (var row = 0; row < 8; row++) {
      for (var col = 0; col < 8; col++) {
        order.push({ row: row, col: col });
      }
    }
    if (state.flipped) { order.reverse(); }
    return order;
  }

  function buildBoard() {
    if (!dom.board) { return; }
    dom.board.innerHTML = '';
    state.squares = {};
    var order = viewOrder();
    for (var i = 0; i < order.length; i++) {
      var o = order[i];
      var name = squareName(o.col, o.row);
      var sq = document.createElement('div');
      sq.className = 'sq ' + (isLightSquare(o.col, o.row) ? 'light' : 'dark');
      sq.dataset.sq = name;
      state.squares[name] = sq;
      dom.board.appendChild(sq);
    }
    renderCoords();
  }

  function renderCoords() {
    if (!dom.coordsLayer) { return; }
    dom.coordsLayer.innerHTML = '';
    if (!settings.coords) { return; }
    var i, o, sqEl, onLight;
    for (i = 0; i < 8; i++) {
      /* буквы по нижнему ряду */
      o = state.flipped ? { row: 0, col: 7 - i } : { row: 7, col: i };
      onLight = isLightSquare(o.col, o.row);
      var file = document.createElement('span');
      file.className = 'coord coord--file ' + (onLight ? 'on-light' : 'on-dark');
      file.textContent = FILES[o.col];
      file.style.left = ((state.flipped ? 7 - o.col : o.col) * 12.5 + 12.5 - 6) + '%';
      file.style.bottom = '2px';
      dom.coordsLayer.appendChild(file);
    }
    for (i = 0; i < 8; i++) {
      o = state.flipped ? { row: 7 - i, col: 7 } : { row: i, col: 0 };
      onLight = isLightSquare(o.col, o.row);
      var rank = document.createElement('span');
      rank.className = 'coord coord--rank ' + (onLight ? 'on-light' : 'on-dark');
      rank.textContent = RANKS[o.row];
      rank.style.left = '2px';
      rank.style.top = ((state.flipped ? 7 - o.row : o.row) * 12.5 + 1.5) + '%';
      dom.coordsLayer.appendChild(rank);
    }
  }

  /* Фигура: .piece[data-piece="wN"] > svg > use#pc-wN */
  function pieceElement(code) {
    var el = document.createElement('div');
    el.className = 'piece';
    el.dataset.piece = code;
    var svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', pieceVb());
    var use = document.createElementNS(SVG_NS, 'use');
    use.setAttribute('href', '#pc-' + code);
    svg.appendChild(use);
    el.appendChild(svg);
    return el;
  }

  function currentFen() {
    if (!state.game) { return state.startFen; }
    if (state.viewIndex === state.history.length) { return state.game.fen(); }
    if (state.viewIndex === 0) { return state.startFen; }
    return state.history[state.viewIndex - 1].fenAfter;
  }

  function viewGame() {
    return new ChessCtor(currentFen());
  }

  function clearSquareDecorations() {
    if (!state.squares) { return; }
    for (var name in state.squares) {
      if (!Object.prototype.hasOwnProperty.call(state.squares, name)) { continue; }
      var el = state.squares[name];
      el.classList.remove('sel', 'last', 'move', 'capture', 'check', 'hover-drop', 'hint-from', 'hint-to');
      var oldPiece = el.querySelector('.piece');
      if (oldPiece) { el.removeChild(oldPiece); }
      var oldBadge = el.querySelector('.badge');
      if (oldBadge) { el.removeChild(oldBadge); }
    }
  }

  /* Фигура «перелетает» из старой клетки в новую: transform + короткий transition.
     Ничего не ломает при перевороте доски — дельта считается по живым координатам. */
  function slidePiece(from, to) {
    var fromEl = state.squares[from];
    var toEl = state.squares[to];
    if (!fromEl || !toEl) { return; }
    if (!settings.anim) { return; }
    var piece = toEl.querySelector('.piece');
    if (!piece) { return; }
    var a = fromEl.getBoundingClientRect();
    var b = toEl.getBoundingClientRect();
    var dx = a.left - b.left;
    var dy = a.top - b.top;
    if (!dx && !dy) { return; }
    piece.style.transition = 'none';
    piece.style.transform = 'translate(' + dx + 'px,' + dy + 'px)';
    /* reflow, чтобы браузер запомнил стартовую точку */
    void piece.offsetWidth;
    piece.style.transition = 'transform 150ms cubic-bezier(0.22, 0.61, 0.36, 1)';
    piece.style.transform = 'translate(0,0)';
    setTimeout(function () {
      piece.style.transition = '';
      piece.style.transform = '';
    }, 190);
  }

  function renderBoard() {
    if (!state.game || !state.squares) { return; }
    clearSquareDecorations();

    var game = viewGame();
    var board = game.board();

    /* В chess.js 0.10.x board() отдаёт { type, color } без имени поля,
       поэтому имя клетки считаем по индексам: row 0 = 8-я горизонталь. */
    for (var r = 0; r < 8; r++) {
      for (var c = 0; c < 8; c++) {
        var cell = board[r] && board[r][c];
        if (!cell) { continue; }
        var sqEl = state.squares[squareName(c, r)];
        if (!sqEl) { continue; }
        var code = cell.color + String(cell.type).toUpperCase();
        sqEl.appendChild(pieceElement(code));
      }
    }

    /* Подсветка последнего хода */
    var lastMove = null;
    if (state.viewIndex > 0) {
      var last = state.history[state.viewIndex - 1];
      lastMove = last || null;
      if (last) {
        if (state.squares[last.from]) { state.squares[last.from].classList.add('last'); }
        if (state.squares[last.to]) { state.squares[last.to].classList.add('last'); }
      }
    }

    /* Перелёт фигуры: показываем только один раз на новый ход.
       Позиции клеток берём до перерисовки, поэтому снимаем их заранее. */
    if (lastMove && state.slideFrom && state.slideTo && lastMove.from === state.slideFrom && lastMove.to === state.slideTo) {
      slidePiece(lastMove.from, lastMove.to);
    }
    state.slideFrom = null;
    state.slideTo = null;

    /* Выбранная фигура и её ходы */
    if (state.selected && state.squares[state.selected]) {
      state.squares[state.selected].classList.add('sel');
      for (var t = 0; t < state.legalTargets.length; t++) {
        var target = state.legalTargets[t];
        var targetEl = state.squares[target.to];
        if (!targetEl) { continue; }
        targetEl.classList.add(target.captured || (target.flags && target.flags.indexOf('e') >= 0) ? 'capture' : 'move');
      }
    }

    /* Шах */
    if (game.in_check()) {
      var turn = game.turn();
      for (var rr = 0; rr < 8; rr++) {
        for (var cc = 0; cc < 8; cc++) {
          var cell2 = board[rr] && board[rr][cc];
          if (cell2 && cell2.type === 'k' && cell2.color === turn) {
            var kingEl = state.squares[squareName(cc, rr)];
            if (kingEl) { kingEl.classList.add('check'); }
          }
        }
      }
    }

    /* Бейдж классификации на клетке последнего хода */
    renderSquareBadge();

    /* Стрелка подсказки */
    clearArrows();
    if (state.hint && settings.arrows) {
      drawArrow(state.hint.from, state.hint.to, '#81b64c');
    }

    updateEvalBar();
  }

  function renderSquareBadge() {
    if (state.viewIndex <= 0) { return; }
    /* Бейдж держим на последнем оценённом ходе, даже если тренер уже ответил */
    var item = null;
    for (var i = state.viewIndex - 1; i >= 0; i--) {
      if (state.history[i] && state.history[i].classification) { item = state.history[i]; break; }
    }
    if (!item) { return; }
    var sqEl = state.squares[item.to];
    if (!sqEl) { return; }
    var badge = document.createElement('span');
    badge.className = 'badge badge--' + item.classification;
    badge.textContent = Engine.classificationSign(item.classification);
    sqEl.appendChild(badge);
  }

  /* --- Стрелки --- */
  function ensureArrowLayer() {
    if (!dom.arrowsLayer) { return null; }
    var group = dom.arrowsLayer.querySelector('#arrowGroup');
    if (!group) {
      dom.arrowsLayer.innerHTML = '<defs id="arrowDefs"></defs><g id="arrowGroup"></g>';
      group = dom.arrowsLayer.querySelector('#arrowGroup');
    }
    return group;
  }

  /* Наконечник стрелки создаётся отдельно для каждого цвета */
  function arrowMarkerId(color) {
    var id = 'arrow-head-' + String(color).replace('#', '');
    var defs = dom.arrowsLayer.querySelector('#arrowDefs');
    if (defs && !defs.querySelector('#' + id)) {
      var marker = document.createElementNS(SVG_NS, 'marker');
      marker.setAttribute('id', id);
      marker.setAttribute('markerWidth', '3');
      marker.setAttribute('markerHeight', '3');
      marker.setAttribute('refX', '2.6');
      marker.setAttribute('refY', '1.5');
      marker.setAttribute('orient', 'auto');
      marker.setAttribute('markerUnits', 'strokeWidth');
      var path = document.createElementNS(SVG_NS, 'path');
      path.setAttribute('d', 'M0,0 L3,1.5 L0,3 z');
      path.setAttribute('fill', color);
      marker.appendChild(path);
      defs.appendChild(marker);
    }
    return id;
  }

  function squareToPoint(square) {
    var col = FILES.indexOf(square.charAt(0));
    var row = RANKS.indexOf(square.charAt(1));
    if (col < 0 || row < 0) { return { x: 0, y: 0 }; }
    var vx = state.flipped ? 7 - col : col;
    var vy = state.flipped ? 7 - row : row;
    return { x: vx + 0.5, y: vy + 0.5, vx: vx, vy: vy, col: col, row: row };
  }

  function drawArrow(from, to, color) {
    var group = ensureArrowLayer();
    if (!group) { return; }
    var a = squareToPoint(from);
    var b = squareToPoint(to);
    var dx = b.x - a.x;
    var dy = b.y - a.y;
    var len = Math.sqrt(dx * dx + dy * dy);
    if (!len) { return; }
    var shorten = 0.34;
    var ex = b.x - (dx / len) * shorten;
    var ey = b.y - (dy / len) * shorten;

    var line = document.createElementNS(SVG_NS, 'line');
    line.setAttribute('x1', a.x);
    line.setAttribute('y1', a.y);
    line.setAttribute('x2', ex);
    line.setAttribute('y2', ey);
    line.setAttribute('stroke', color);
    line.setAttribute('stroke-width', '0.15');
    line.setAttribute('stroke-linecap', 'round');
    line.setAttribute('opacity', '0.86');
    line.setAttribute('marker-end', 'url(#' + arrowMarkerId(color) + ')');
    line.setAttribute('class', 'arrow-shape');
    group.appendChild(line);
  }

  function clearArrows() {
    var group = ensureArrowLayer();
    if (!group) { return; }
    group.innerHTML = '';
  }

  /* --- Eval Bar --- */
  function setEvalScore(cp, mate) {
    state.lastEval = cp;
    state.lastMate = mate === undefined ? null : mate;
  }

  function updateEvalBar() {
    if (!dom.evalBar) { return; }
    dom.evalBar.classList.toggle('is-hidden', !settings.evalBar);
    var cp = state.lastEval || 0;
    var share = Engine.evalBarShare(cp);
    if (state.lastMate !== null && state.lastMate !== undefined) {
      share = state.lastMate > 0 ? 1 : 0;
    }
    var percent = clamp(share * 100, 1, 99);
    if (dom.evalFill) {
      dom.evalFill.style.height = percent.toFixed(2) + '%';
      dom.evalFill.classList.toggle('is-black-adv', share < 0.5);
    }
    if (dom.evalValue) {
      dom.evalValue.textContent = Engine.describeScore(cp, state.lastMate);
    }
    if (dom.coachEval) {
      dom.coachEval.textContent = Engine.describeScore(cp, state.lastMate);
    }
  }

  /* Плавное появление фигур, когда включены анимации */
  function popPiece(square) {
    /* Резервная вспышка появления: сейчас ход анимируется перелётом (slidePiece),
       но функция нужна для случаев, когда перелёт посчитать нельзя. */
    if (!settings.anim || !state.squares || !state.squares[square]) { return; }
    var piece = state.squares[square].querySelector('.piece');
    if (!piece) { return; }
    piece.classList.add('is-appear');
    setTimeout(function () { piece.classList.remove('is-appear'); }, 220);
  }

  /* ==========================================================================
     05. СПИСОК ДЕБЮТОВ И СТАРТ ПАРТИИ
     ========================================================================== */

  function openingProgress(op) {
    var rec = store.progress[op.id];
    if (!rec || !rec.best) { return 0; }
    return clamp(Math.round((rec.best / op.moves.length) * 100), 0, 100);
  }

  function renderOpeningsList() {
    if (!dom.openingsList) { return; }
    var bySide = Openings.bySide(state.filter);
    var query = state.query.trim().toLowerCase();
    var items = bySide;

    if (query) {
      items = bySide.filter(function (op) {
        if (op.name.toLowerCase().indexOf(query) >= 0) { return true; }
        if (op.tagline && op.tagline.toLowerCase().indexOf(query) >= 0) { return true; }
        if (op.keyIdea && op.keyIdea.toLowerCase().indexOf(query) >= 0) { return true; }
        if (op.eco && op.eco.toLowerCase().indexOf(query) === 0) { return true; }
        return op.moves.some(function (m) {
          return (m.name && m.name.toLowerCase().indexOf(query) >= 0) ||
                 (m.plan && m.plan.toLowerCase().indexOf(query) >= 0);
        });
      });
    }

    dom.openingsList.innerHTML = '';

    if (!items.length) {
      if (dom.openingsEmpty) { dom.openingsEmpty.hidden = false; }
      if (dom.openingsCount) { dom.openingsCount.textContent = '0'; }
      return;
    }
    if (dom.openingsEmpty) { dom.openingsEmpty.hidden = true; }
    if (dom.openingsCount) { dom.openingsCount.textContent = String(items.length); }

    /* Один дебют = одна карточка. Варианты (Пирц, итальянская, сицилианская)
       больше не дублируют друг друга списком: они лежат чипами внутри карточки. */
    var groups = [];
    var index = {};
    for (var g = 0; g < items.length; g++) {
      var item = items[g];
      if (!item) { continue; }
      var fam = item.family || item.name;
      if (!index[fam]) {
        index[fam] = { title: fam, list: [] };
        groups.push(index[fam]);
      }
      index[fam].list.push(item);
    }

    function progressOf(op) {
      var data = store.drill && store.drill[op.id];
      if (!data) { return openingProgress(op); }
      return openingProgress(op);
    }

    var html = '';
    for (var gi = 0; gi < groups.length; gi++) {
      var group = groups[gi];
      var head = group.list[0];
      var pct = progressOf(head);
      var sideClass = head.side === 'w' ? 'white' : 'black';
      var sideText = head.side === 'w' ? 'белые' : 'чёрные';
      var icon = head.side === 'w' ? 'wN' : 'bN';
      var variantsHtml = '';
      if (group.list.length > 1) {
        variantsHtml = '<span class="op-variants">';
        for (var vi = 0; vi < group.list.length; vi++) {
          var v = group.list[vi];
          var vpct = progressOf(v);
          variantsHtml += '<span class="op-variant' + (vpct ? ' has-progress' : '') +
            '" role="button" tabindex="0" data-id="' + escapeHtml(v.id) + '">' +
            escapeHtml(v.variant || v.name) +
            (vpct ? '<i>' + vpct + '%</i>' : '') +
            '</span>';
        }
        variantsHtml += '</span>';
      }
      html += '<button class="op-card' + (group.list.length > 1 ? ' op-card--family' : '') + '" type="button" data-id="' + escapeHtml(head.id) + '">' +
        '<span class="op-board"><svg viewBox="' + pieceVb() + '" aria-hidden="true"><use href="#pc-' + icon + '" xlink:href="#pc-' + icon + '"></use></svg></span>' +
        '<span class="op-body">' +
          '<span class="op-name">' + escapeHtml(group.title) + '</span>' +
          '<span class="op-meta">' +
            '<span class="op-side ' + sideClass + '">' + sideText + '</span>' +
            '<span class="op-dot"></span>' + escapeHtml(head.eco) +
            '<span class="op-dot"></span>' + head.moves.length + ' ходов' +
            (group.list.length > 1 ? '<span class="op-dot"></span>' + group.list.length + ' варианта' : '') +
          '</span>' +
          variantsHtml +
        '</span>' +
        '<span class="op-progress">' +
          '<span class="op-progress-num' + (pct ? '' : ' is-zero') + '">' + (pct ? pct + '%' : '—') + '</span>' +
          '<span class="op-bar"><span style="width:' + pct + '%"></span></span>' +
        '</span>' +
      '</button>';
    }
    dom.openingsList.innerHTML = html;
  }

  function refreshHomeStats() {
    if (dom.statSessions) { dom.statSessions.textContent = String(store.sessions || 0); }
    if (dom.statAccuracy) {
      dom.statAccuracy.textContent = store.accuracyCount
        ? Math.round(store.accuracySum / store.accuracyCount) + '%'
        : '—';
    }
    if (dom.statStreak) { dom.statStreak.textContent = String(store.streakDays || 0); }
    var rushBestHome = $('#rushBestHome');
    if (rushBestHome) { rushBestHome.textContent = localStorage.getItem('tempo.rush.best') || '0'; }
    var weekPoints = $('#weekPoints');
    if (weekPoints && window.Rush && window.Rush.points) {
      weekPoints.textContent = String(window.Rush.points());
    }

    var noSessions = !(store.sessions > 0);
    if (dom.heroStats) { dom.heroStats.classList.toggle('is-empty', noSessions); }
    if (dom.firstRun) { dom.firstRun.hidden = !noSessions || !!store.lastOpening; }

    var last = store.lastOpening ? Openings.byId(store.lastOpening) : null;
    if (dom.btnContinue && last) {
      dom.btnContinue.hidden = false;
      dom.btnContinue.dataset.opening = last.id;
      if (dom.continueName) { dom.continueName.textContent = last.name; }
    } else if (dom.btnContinue) {
      dom.btnContinue.hidden = true;
    }
  }

  function showScreen(name) {
    state.screen = name;
    $$('.screen').forEach(function (el) {
      el.classList.toggle('is-active', el.dataset.screen === name);
    });
    if (dom.btnBack) { dom.btnBack.hidden = name === 'home'; }
    var customTitles = {
      rush: { title: 'Тактический штурм', sub: 'Задачи на время' },
      league: { title: 'Лига недели', sub: 'Общий зачёт за неделю' }
    };
    if (dom.headerTitle) {
      dom.headerTitle.textContent = name === 'home'
        ? 'Темпо'
        : (customTitles[name] ? customTitles[name].title : (state.opening ? state.opening.name : 'Партия'));
    }
    if (dom.headerSubtitle) {
      dom.headerSubtitle.textContent = name === 'home'
        ? 'Тренер по дебютам'
        : (customTitles[name] ? customTitles[name].sub : (state.opening ? state.opening.tagline : ''));
    }

    if (name === 'game') {
      requestAnimationFrame(fitBoard);
    }
  }

  /* Доска — квадрат по меньшей из доступных сторон.
     Высота считается от свободного места на игровом экране, а не от ширины:
     иначе на коротком экране таб-бар уезжает вниз и становится недоступным. */
  function fitBoard() {
    var game = dom.screenGame;
    if (!game || !game.classList.contains('is-active')) { return; }
    var area = $('.board-area', game);
    var container = $('.board-container', game);
    var evalBar = $('.eval-bar', game);
    if (!area || !container) { return; }

    /* Свободная высота = высота экрана минус всё, что стоит вокруг доски.
       Саму .board-area в сумму не берём — иначе размер зависел бы от себя же. */
    var padBottom = parseFloat(getComputedStyle(area).paddingBottom) || 0;
    var used = 0;
    var kids = game.children;
    var panels = $('.tab-panels', game);
    for (var i = 0; i < kids.length; i++) {
      var kid = kids[i];
      if (kid === area) { continue; }
      /* Панели табов тянутся по остатку и не должны влиять на расчёт:
         иначе доска и панели «съедают» друг друга на каждом ресайзе. */
      if (kid === panels) { continue; }
      var rect = kid.getBoundingClientRect();
      if (!rect.height) { continue; }
      used += rect.height;
      used += parseFloat(getComputedStyle(kid).marginTop) || 0;
      used += parseFloat(getComputedStyle(kid).marginBottom) || 0;
    }
    var rowGap = parseFloat(getComputedStyle(game).rowGap) || 0;
    used += rowGap * (kids.length - 1);

    var availH = game.clientHeight - used - padBottom;
    var evalW = evalBar ? evalBar.getBoundingClientRect().width : 0;
    var gap = 6;
    var availW = area.clientWidth - evalW - gap;

    /* Открытая панель (Разбор / Дерево / Ходы) должна быть видна:
       отдаём ей до 40% свободной высоты, но не меньше 150px.
       Доска при этом не опускается ниже 200px — иначе фигуры не попасть пальцем. */
    var panelShare = 0;
    var activePanel = panels ? panels.querySelector('.tab-panel.is-active') : null;
    /* Скрытая панель (в тренажёре табы убраны) не должна забирать место:
       доска из-за этого сжималась до 180px. */
    var panelVisible = !!activePanel && activePanel.offsetHeight > 0 &&
      !document.body.classList.contains('is-drill');
    if (panelVisible) {
      panelShare = Math.round(Math.max(150, Math.min(260, availH * 0.4)));
    }

    var maxBoard = Math.floor(Math.min(availW, availH - panelShare));
    if (maxBoard < 200) {
      maxBoard = Math.floor(Math.min(availW, availH));
    }
    var size = maxBoard;

    if (!isFinite(size) || size < 160) { return; }

    var prev = parseFloat(area.style.getPropertyValue('--board-size')) || 0;
    if (prev !== size) {
      area.style.setProperty('--board-size', size + 'px');
    }
  }

  /* ==========================================================================
     ТРЕНАЖЁР ДЕБЮТОВ
     Смысл режима: играешь не «фри-флекс с тренером», а линию по памяти.
     Тренер молчит до твоего хода, подсказку надо брать осознанно (кнопка
     «Не помню»), прогресс по каждому полуходу сохраняется в localStorage.
     Ветки — отдельный дрилл: соперник свернул с теории, ты ищешь ответ.
     ========================================================================== */

  function drillData(id) {
    if (!store.drill) { store.drill = {}; }
    if (!store.drill[id]) {
      store.drill[id] = { learned: {}, helped: {}, branches: {}, misses: 0 };
    }
    return store.drill[id];
  }

  function sameSan(a, b) {
    function norm(x) {
      return String(x || '')
        .replace(/[+#!?]/g, '')
        .replace(/0-0-0/g, 'O-O-O')
        .replace(/0-0/g, 'O-O')
        .replace(/[^a-zA-Z0-9\-]/g, '')
        .toLowerCase();
    }
    return norm(a) === norm(b);
  }

  function drillLine() {
    return state.opening ? state.opening.moves : [];
  }

  function startDrill() {
    if (!state.opening) {
      toast('Сначала выбери дебют');
      return;
    }
    var id = state.opening.id;
    startGame(id, true);
    state.drill = { mode: 'line', streak: 0, index: 0, correct: 0 };
    document.body.classList.add('is-drill');
    if (dom.drillBar) {
      dom.drillBar.hidden = false;
      dom.drillBar.classList.remove('is-branch');
    }
    if (dom.btnDrillHint) { dom.btnDrillHint.hidden = false; }
    drillRender();
    requestAnimationFrame(fitBoard);
    setTimeout(fitBoard, 60);
    drillAdvance();
    toast('Тренажёр линии · играй по памяти');
  }

  function exitDrill() {
    state.turn++;
    if (!state.drill) { return; }
    state.drill = null;
    document.body.classList.remove('is-drill');
    if (dom.drillBar) { dom.drillBar.hidden = true; }
    requestAnimationFrame(fitBoard);
    setTimeout(fitBoard, 60);
    setCoachNeutral('Свободная игра', 'Тренажёр выключен — тренер снова объясняет каждый ход.', []);
    toast('Тренажёр выключен');
  }

  function drillMoverAt(ply) {
    return ply % 2 === 0 ? 'w' : 'b';
  }

  function drillRender() {
    if (!dom.drillDots) { return; }
    var isBranch = !!(state.drill && state.drill.mode === 'branch');
    if (dom.drillMode) { dom.drillMode.textContent = isBranch ? 'Ветки' : 'Линия'; }

    if (isBranch) {
      var branches = Openings.branchesOf(state.opening);
      var html = '';
      for (var bi = 0; bi < branches.length; bi++) {
        var cls = '';
        if (state.drill.doneMap && state.drill.doneMap[branches[bi].id]) { cls = 'is-done'; }
        if (!cls && bi === state.drill.index) { cls = 'is-now'; }
        html += '<i class="' + cls + '"></i>';
      }
      dom.drillDots.innerHTML = html;
      if (dom.drillStatus) {
        dom.drillStatus.textContent = 'Позиция ' + Math.min(state.drill.index + 1, branches.length) +
          ' из ' + branches.length + ' · решено ' + (state.drill.correct || 0);
      }
      return;
    }

    var line = drillLine();
    var data = drillData(state.opening.id);
    var ply = state.history.length;
    var dots = '';
    for (var i = 0; i < line.length; i++) {
      var c = '';
      if (data.learned[i]) { c = 'is-done'; }
      else if (data.helped[i]) { c = 'is-help'; }
      if (!c && i === ply) { c = 'is-now'; }
      dots += '<i class="' + (c || '') + '"></i>';
    }
    dom.drillDots.innerHTML = dots;

    var known = 0;
    for (var k = 0; k < line.length; k++) { if (data.learned[k]) { known++; } }
    if (dom.drillStatus) {
      dom.drillStatus.textContent = 'Ход ' + Math.min(ply + 1, line.length) + ' из ' + line.length +
        ' · без подсказок ' + known;
    }
  }

  /* Ходы тренера в дрилле идут из книги мгновенно, без движка и разбора */
  function drillAdvance() {
    if (!state.drill || state.drill.mode !== 'line' || !state.game) { return; }
    var line = drillLine();
    var ply = state.history.length;
    if (ply >= line.length) { drillFinishLine(); return; }

    if (drillMoverAt(ply) !== state.playerColor) {
      var mv = findBookMoveObject(line[ply].san);
      if (!mv) { drillFinishLine(); return; }
      setTimeout(function () {
        if (!state.drill) { return; }
        doMove(mv, { engine: true, noReview: true });
        drillRender();
        drillAdvance();
      }, 230);
      return;
    }

    var step = line[ply];
    setCoach('neutral', 'Ход ' + (Math.floor(ply / 2) + 1) + ' · твой',
      'Вспомни теорию. Если не идёт — «Не помню», это нормально: с подсказкой ход тоже запоминается.', []);
    state.coachFull = step && step.plan ? step.plan : '';
    drillRender();
  }

  function drillAfterPlayerMove(item) {
    if (!state.drill) { return; }
    if (state.drill.mode === 'branch') { drillAfterBranchMove(item); return; }

    var ply = state.history.length - 1;
    var step = drillLine()[ply];
    if (!step) { return; }
    var data = drillData(state.opening.id);

    if (sameSan(item.san, step.san)) {
      var firstTime = data.learned[ply] !== 1;
      data.learned[ply] = 1;
      delete data.helped[ply];
      state.drill.streak = (state.drill.streak || 0) + 1;
      saveStore();
      /* очки даём только за первый раз: иначе ход можно отменять и повторять */
      if (firstTime && window.Rush && window.Rush.award) {
        window.Rush.award(3);
        refreshHomeStats();
      }
      setCoach('best', 'Верно · ' + (step.name || 'теория'), step.plan || '', []);
      state.coachFull = step.traps ? 'Ловушки и ошибки: ' + step.traps : '';
      haptic('success');

      /* В тренажёре движок не считает варианты, но вкладка «Разбор» не должна
         оставаться пустой: пишем туда книжные ходы, чтобы в конце линии было
         видно, что пройдено, и считалась точность по теории. */
      if (!item.review) {
        item.classification = 'book';
        item.review = {
          ok: true,
          san: item.san,
          classification: 'book',
          sign: '§',
          title: 'Теория: ' + (step.name || 'линия'),
          text: step.plan || '',
          loss: 0,
          bestSan: step.san,
          scoreAfter: null,
          mateAfter: null
        };
        addReviewRow(ply, item.review);
        updateReviewSummary();
      }

      drillRender();
      /* Даём прочитать объяснение: иначе следующий вопрос затирал его мгновенно */
      if (window.Rush && window.Rush.award) {
        var lineDone = drillLine().every(function (st, ix) {
          return ix === ply || (data.learned[ix] === 1);
        });
        if (lineDone && !data.bonusPaid) {
          data.bonusPaid = 1;
          data.learnedAll = 1;
          saveStore();
          window.Rush.award(25);
        }
      }
      var gLine = state.turn;
      setTimeout(function () {
        if (state.turn !== gLine) { return; }
        if (state.drill && state.drill.mode === 'line') { drillAdvance(); }
      }, 1250);
      return;
    }

    data.misses = (data.misses || 0) + 1;
    state.drill.streak = 0;
    saveStore();
    drillUndo();
    setCoach('blunder', 'Не теория',
      'В этой позиции линия играет ' + step.san + '. ' + item.san +
      ' уводит в другую партию, поэтому ход откатываю. Попробуй ещё раз.', []);
    state.coachFull = step.plan || '';
    haptic('error');
    drillRender();
  }

  function drillUndo() {
    if (!state.history.length || !state.game) { return; }
    state.turn++;
    state.game.undo();
    state.history.pop();
    state.viewIndex = state.history.length;
    clearSelection();
    renderBoard();
    renderMoves();
    updateNavButtons();
    updateCaptured();
    updateTurnIndicators();
  }

  /* «Не помню» — показываем ход и играем его за игрока */
  function drillHint() {
    if (!state.drill) { return; }
    if (state.drill.mode === 'branch') { drillBranchHint(); return; }
    var ply = state.history.length;
    var step = drillLine()[ply];
    if (!step) { return; }
    var mv = findBookMoveObject(step.san);
    if (!mv) { return; }
    var data = drillData(state.opening.id);
    data.helped[ply] = 1;
    saveStore();
    doMove(mv, { engine: true, noReview: true });
    setCoach('book', step.san + ' · ' + (step.name || 'теория'), step.plan || '', []);
    state.coachFull = step.traps ? 'Ловушки и ошибки: ' + step.traps : '';
    drillRender();
    setTimeout(function () {
      if (state.drill && state.drill.mode === 'line') { drillAdvance(); }
    }, 1250);
  }

  function drillFinishLine() {
    var data = drillData(state.opening.id);
    var line = drillLine();
    var known = 0, helped = 0;
    for (var i = 0; i < line.length; i++) {
      if (data.learned[i]) { known++; } else if (data.helped[i]) { helped++; }
    }
    var mine = 0;
    for (var m2 = 0; m2 < line.length; m2++) {
      if (drillMoverAt(m2) === state.playerColor) { mine++; }
    }
    var branches = Openings.branchesOf(state.opening);
    var tail = branches.length
      ? ' Дальше главное: соперник почти никогда не идёт линией — жми «Ветки», там ' + branches.length + ' типовых развилок.'
      : '';
    var verdict = known === mine ? 'Чисто: всю линию вспомнил сам.'
      : 'Сам вспомнил ' + known + ' из ' + mine + ' своих ходов' + (helped ? ', с подсказкой ' + helped : '') + '.';
    setCoach('brilliant', 'Линия пройдена', verdict + tail, []);
    state.coachFull = '';
    haptic('success');
    if (dom.drillStatus) { dom.drillStatus.textContent = 'Линия пройдена · ' + known + '/' + line.length; }
    drillRender();
  }

  /* ---------- Ветки ---------- */
  function startBranchDrill() {
    if (!state.opening) { return; }
    var branches = Openings.branchesOf(state.opening);
    if (!branches.length) {
      toast('Для этого дебюта веток пока нет');
      return;
    }
    startGame(state.opening.id, true);
    state.drill = { mode: 'branch', index: 0, correct: 0, doneMap: {} };
    document.body.classList.add('is-drill');
    if (dom.drillBar) {
      dom.drillBar.hidden = false;
      dom.drillBar.classList.add('is-branch');
    }
    if (dom.btnDrillHint) { dom.btnDrillHint.hidden = true; }
    requestAnimationFrame(fitBoard);
    setTimeout(fitBoard, 60);
    drillLoadBranch(0);
    toast('Ветки · ' + branches.length + ' позиций');
  }

  function drillLoadBranch(index) {
    var branches = Openings.branchesOf(state.opening);
    var b = branches[index];
    if (!b) { drillFinishBranches(); return; }

    state.drill.index = index;
    state.game = new ChessCtor();
    state.history = [];
    state.viewIndex = 0;
    state.gameOver = false;
    state.thinking = false;
    state.selected = null;
    state.legalTargets = [];
    state.startFen = state.game.fen();
    state.drillTarget = b.reply;

    for (var i = 0; i < b.line.length; i++) {
      var m = state.game.move(b.line[i]);
      if (!m) { break; }
      state.history.push({
        san: m.san, from: m.from, to: m.to, promotion: m.promotion || null,
        color: m.color, piece: m.piece, captured: m.captured || null,
        fenAfter: state.game.fen(), classification: 'book', review: null
      });
    }
    state.viewIndex = state.history.length;
    state.slideFrom = null;
    state.slideTo = null;
    if (dom.gameVariantName) { dom.gameVariantName.textContent = b.name; }

    renderBoard();
    renderMoves();
    renderTree();
    updateCaptured();
    updateNavButtons();
    updateTurnIndicators();

    var lastSan = b.line.length ? b.line[b.line.length - 1] : '';
    var lastMover = b.line.length % 2 === 1 ? 'белые' : 'чёрные';
    var moveNo = Math.ceil((b.line.length) / 2);
    setCoachNeutral(b.name,
      'Соперник сыграл ' + moveNo + '.' + lastSan + ' (' + lastMover + '). ' +
      'Найди правильный ход за ' + (state.playerColor === 'w' ? 'белых' : 'чёрных') + '.', []);
    state.coachFull = '';
    drillRender();
  }

  function drillAfterBranchMove(item) {
    var branches = Openings.branchesOf(state.opening);
    var b = branches[state.drill.index];
    if (!b) { return; }
    var data = drillData(state.opening.id);

    if (sameSan(item.san, b.reply)) {
      var branchFirst = data.branches[b.id] !== 1;
      state.drill.correct = (state.drill.correct || 0) + 1;
      state.drill.doneMap = state.drill.doneMap || {};
      state.drill.doneMap[b.id] = 1;
      data.branches[b.id] = 1;
      saveStore();
      if (branchFirst && window.Rush && window.Rush.award) { window.Rush.award(5); }
      setCoach('best', 'Верно · ' + b.name, b.why || '', []);
      state.coachFull = '';
      haptic('success');
      drillRender();
      var gBranch = state.turn;
      setTimeout(function () {
        if (state.turn !== gBranch) { return; }
        if (!state.drill || state.drill.mode !== 'branch') { return; }
        drillLoadBranch(state.drill.index + 1);
      }, 1900);
      return;
    }

    drillUndo();
    setCoach('blunder', 'Пока не то',
      'Здесь играют ' + b.reply + '. Попробуй ещё раз — подсказка появится со второй попытки.', []);
    state.coachFull = '';
    state.drill.tries = (state.drill.tries || 0) + 1;
    haptic('error');
    if (state.drill.tries % 2 === 0) { drillBranchHint(); }
    drillRender();
  }

  function drillBranchHint() {
    var branches = Openings.branchesOf(state.opening);
    var b = branches[state.drill.index];
    if (!b) { return; }
    setCoach('book', b.reply + ' · ' + b.name, b.why || '', []);
    state.coachFull = '';
  }

  function drillFinishBranches() {
    var branches = Openings.branchesOf(state.opening);
    setCoach('brilliant', 'Ветки пройдены',
      'Правильно: ' + (state.drill.correct || 0) + ' из ' + branches.length + '. ' +
      'Прогони ещё раз через день — развилки забываются быстрее линии.', []);
    state.coachFull = '';
    if (dom.drillStatus) { dom.drillStatus.textContent = 'Ветки пройдены'; }
    drillRender();
  }

  function startGame(openingId, silent) {
    state.turn++;
    var op = Openings.byId(openingId);
    if (!op) { return; }
    if (state.drill) {
      state.drill = null;
      document.body.classList.remove('is-drill');
      if (dom.drillBar) { dom.drillBar.hidden = true; }
    }

    state.opening = op;
    state.playerColor = op.side;
    state.flipped = op.side === 'b';
    state.game = new ChessCtor();
    state.startFen = state.game.fen();
    state.history = [];
    state.viewIndex = 0;
    state.selected = null;
    state.legalTargets = [];
    state.hint = null;
    state.gameOver = false;
    state.thinking = false;
    state.pendingPromotion = null;
    setEvalScore(0, null);

    store.lastOpening = op.id;
    store.sessions = (store.sessions || 0) + 1;
    touchStreak();
    saveStore();
    refreshHomeStats();

    if (dom.gameOpeningName) { dom.gameOpeningName.textContent = op.name; }
    if (dom.gameVariantName) { dom.gameVariantName.textContent = op.tagline; }
    if (dom.nameTop) { dom.nameTop.textContent = op.side === 'b' ? 'Ты' : 'Тренер'; }
    if (dom.nameBottom) { dom.nameBottom.textContent = op.side === 'b' ? 'Тренер' : 'Ты'; }
    if (dom.avatarTop) { dom.avatarTop.textContent = op.side === 'b' ? 'Т' : 'C'; }
    if (dom.avatarBottom) { dom.avatarBottom.textContent = op.side === 'b' ? 'C' : 'Т'; }
    if (dom.avatarTop) {
      dom.avatarTop.className = 'player-avatar ' + (op.side === 'b' ? 'player-avatar--light' : 'player-avatar--dark');
    }
    if (dom.avatarBottom) {
      dom.avatarBottom.className = 'player-avatar ' + (op.side === 'b' ? 'player-avatar--dark' : 'player-avatar--light');
    }

    buildBoard();
    renderBoard();
    updateUndoState();
    resetReviewPanel();
    renderTree();
    renderMoves();
    updateCaptured();
    updateNavButtons();
    setCoachNeutral(
      'Дебют: ' + op.name,
      op.keyIdea,
      []
    );
    /* Разово объясняем, где тренажёр: иконка-мишень в шапке партии */
    if (dom.coachText && !store.drillHintSeen) {
      dom.coachText.innerHTML = escapeHtml(op.keyIdea) +
        '<span class="coach-tip"><svg class="icon" viewBox="0 0 24 24"><use href="#i-target" xlink:href="#i-target"></use></svg>' +
        'Тренажёр: иконка мишени сверху — линия и ветки по памяти</span>';
      store.drillHintSeen = true;
      saveStore();
    }
    showScreen('game');
    closePanels();

    if (!silent) { toast(op.name + ' · играешь за ' + (op.side === 'b' ? 'чёрных' : 'белых')); }

    /* Если играем за чёрных — тренер делает первый ход */
    if (state.playerColor === 'b') {
      var gEng = state.turn;
      setTimeout(function () {
        if (state.turn !== gEng) { return; }
        engineReply();
      }, 420);
    }
    updateTurnIndicators();
  }

  /* ==========================================================================
     06. ХОДЫ: ВЫБОР, ПЕРЕТАСКИВАНИЕ, ПРЕВРАЩЕНИЕ
     ========================================================================== */

  function squareFromPoint(x, y) {
    var el = document.elementFromPoint(x, y);
    if (!el) { return null; }
    var sq = el.closest ? el.closest('.sq') : null;
    if (!sq) {
      var container = dom.boardContainer;
      var rect0 = container ? container.getBoundingClientRect() : null;
      var near = rect0 &&
        x >= rect0.left - 10 && x <= rect0.right + 10 &&
        y >= rect0.top - 10 && y <= rect0.bottom + 10;
      if (container && (container.contains(el) || near)) {
        var rect = rect0;
        var col = Math.floor(((x - rect.left) / rect.width) * 8);
        var row = Math.floor(((y - rect.top) / rect.height) * 8);
        if (col < 0 || col > 7 || row < 0 || row > 7) { return null; }
        col = state.flipped ? 7 - col : col;
        row = state.flipped ? 7 - row : row;
        return squareName(col, row);
      }
      return null;
    }
    return sq.dataset.sq || null;
  }

  function canInteract() {
    return !!state.game &&
      !state.gameOver &&
      !state.thinking &&
      state.viewIndex === state.history.length &&
      state.game.turn() === state.playerColor;
  }

  function selectSquare(square) {
    var piece = state.game.get(square);
    if (!piece || piece.color !== state.game.turn()) { return false; }
    state.selected = square;
    state.legalTargets = state.game.moves({ square: square, verbose: true });
    haptic('select');
    renderBoard();
    return true;
  }

  function clearSelection() {
    state.selected = null;
    state.legalTargets = [];
  }

  function onPointerDown(e) {
    if (state.pendingPromotion) { return; }
    var square = squareFromPoint(e.clientX, e.clientY);
    if (!square) { return; }
    if (!canInteract()) {
      if (state.viewIndex !== state.history.length) {
        toast('Ты просматриваешь партию. Вернись в конец кнопкой »|');
      }
      return;
    }

    var piece = state.game.get(square);

    /* Клик по подсвеченной цели — делаем ход */
    if (state.selected) {
      var isTarget = state.legalTargets.some(function (m) { return m.to === square; });
      if (isTarget) {
        attemptMove(state.selected, square);
        return;
      }
    }

    if (piece && piece.color === state.playerColor) {
      selectSquare(square);
      state.drag = {
        from: square,
        code: piece.color + piece.type.toUpperCase(),
        startX: e.clientX,
        startY: e.clientY,
        active: false,
        pointerId: e.pointerId,
        el: null
      };
      return;
    }

    clearSelection();
    renderBoard();
  }

  function startDrag(e) {
    var d = state.drag;
    if (!d || d.active) { return; }
    d.active = true;
    var rect = dom.boardContainer.getBoundingClientRect();
    d.squareSize = rect.width / 8;
    var el = pieceElement(d.code);
    el.classList.add('is-dragging');
    el.style.width = d.squareSize + 'px';
    el.style.height = d.squareSize + 'px';
    el.style.left = e.clientX + 'px';
    el.style.top = e.clientY + 'px';
    document.body.appendChild(el);
    d.el = el;
    /* спрятать фигуру на исходной клетке */
    var origin = state.squares[d.from];
    if (origin) {
      var p = origin.querySelector('.piece');
      if (p) { p.style.opacity = '0.25'; }
    }
    haptic('select');
  }

  function onPointerMove(e) {
    var d = state.drag;
    if (!d) { return; }
    var dx = e.clientX - d.startX;
    var dy = e.clientY - d.startY;
    if (!d.active && Math.abs(dx) + Math.abs(dy) < 8) { return; }
    if (!d.active) { startDrag(e); }
    if (e.cancelable) { e.preventDefault(); }

    if (d.el) {
      d.el.style.left = e.clientX + 'px';
      d.el.style.top = e.clientY + 'px';
    }

    var hover = squareFromPoint(e.clientX, e.clientY);
    if (state.squares) {
      for (var name in state.squares) {
        if (!Object.prototype.hasOwnProperty.call(state.squares, name)) { continue; }
        state.squares[name].classList.toggle('hover-drop', name === hover);
      }
    }
  }

  function stopDragVisual() {
    var d = state.drag;
    if (!d) { return; }
    if (d.el && d.el.parentNode) { d.el.parentNode.removeChild(d.el); }
    if (state.squares) {
      for (var name in state.squares) {
        if (!Object.prototype.hasOwnProperty.call(state.squares, name)) { continue; }
        state.squares[name].classList.remove('hover-drop');
        var p = state.squares[name].querySelector('.piece');
        if (p) { p.style.opacity = ''; }
      }
    }
  }

  function onPointerUp(e) {
    var d = state.drag;
    if (!d) { return; }
    var wasActive = d.active;
    var from = d.from;
    stopDragVisual();
    state.drag = null;
    if (!wasActive) { return; }

    var target = squareFromPoint(e.clientX, e.clientY);
    if (!target || target === from) {
      renderBoard();
      return;
    }
    attemptMove(from, target);
  }

  function onPointerCancel() {
    stopDragVisual();
    state.drag = null;
    renderBoard();
  }

  function attemptMove(from, to, promotion) {
    if (!state.game) { return; }
    /* В chess.js 0.10.3 options.from / options.to не поддерживаются:
       метод вернёт ВСЕ ходы стороны. Поэтому фильтруем вручную. */
    var all = state.game.moves({ verbose: true });
    var moves = all.filter(function (m) { return m.from === from && m.to === to; });
    if (!moves.length) {
      haptic('error');
      playSound('error');
      clearSelection();
      renderBoard();
      return;
    }
    if (moves.length > 1 && moves[0].promotion && !promotion) {
      state.pendingPromotion = { from: from, to: to };
      showPromotionPicker(state.game.turn());
      return;
    }
    var chosen = moves[0];
    if (promotion) {
      chosen = moves.filter(function (m) { return m.promotion === promotion; })[0] || moves[0];
    }
    doMove(chosen);
  }

  function showPromotionPicker(color) {
    if (!dom.promoOverlay || !dom.promoChoices) { return; }
    dom.promoOverlay.hidden = false;
    dom.promoChoices.innerHTML = '';
    var order = ['q', 'r', 'b', 'n'];
    order.forEach(function (type) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'promo-choice';
      btn.dataset.promotion = type;
      var svg = document.createElementNS(SVG_NS, 'svg');
      svg.setAttribute('viewBox', '0 0 45 45');
      var use = document.createElementNS(SVG_NS, 'use');
      use.setAttribute('href', '#pc-' + color + type.toUpperCase());
      svg.appendChild(use);
      btn.appendChild(svg);
      btn.addEventListener('click', function () {
        var pending = state.pendingPromotion;
        state.pendingPromotion = null;
        dom.promoOverlay.hidden = true;
        if (pending) { attemptMove(pending.from, pending.to, type); }
      });
      dom.promoChoices.appendChild(btn);
    });
  }

  function cancelPromotion() {
    state.pendingPromotion = null;
    if (dom.promoOverlay) { dom.promoOverlay.hidden = true; }
  }

  /* Применяем ход к настоящей партии и обновляем интерфейс */
  function doMove(move, options) {
    options = options || {};
    var game = state.game;
    var applied = game.move({ from: move.from, to: move.to, promotion: move.promotion });
    if (!applied) { return null; }

    var item = {
      san: applied.san,
      from: applied.from,
      to: applied.to,
      promotion: applied.promotion || null,
      color: applied.color,
      piece: applied.piece,
      captured: applied.captured || null,
      fenAfter: game.fen(),
      classification: null,
      review: null
    };
    state.history.push(item);
    state.viewIndex = state.history.length;

    clearSelection();
    state.hint = null;
    state.slideFrom = item.from;      /* перелёт фигуры на новую клетку */
    state.slideTo = item.to;
    renderBoard();
    updateCaptured();
    updateNavButtons();
    updateTurnIndicators();
    updateUndoState();
    renderMoves();

    if (applied.captured) { haptic('capture'); playSound('capture'); }
    else { haptic('move'); playSound('move'); }

    /* обновляем книжную полосу прогресса */
    updateTreeProgress();

    /* Тренажёр: движок молчит, ход сверяется с книгой */
    if (state.drill && !options.engine) {
      if (item.color === state.playerColor) {
        var drillItem = item;
        var gDrill = state.turn;
        setTimeout(function () {
          if (state.turn !== gDrill) { return; }
          drillAfterPlayerMove(drillItem);
        }, 45);
      }
      return item;
    }

    /* Разбор запускаем только для хода игрока (и только если это не ветка дерева) */
    if (item.color === state.playerColor && !options.engine && !options.noReview) {
      var self = item;
      var gRev = state.turn;
      setTimeout(function () {
        if (state.turn !== gRev) { return; }
        requestReview(self);
      }, 60);
    } else if (options.engine) {
      setTimeout(function () {
        if (state.game && state.game.game_over()) { finishGame(); }
      }, 30);
    }

    return item;
  }

  /* Съеденный материал в строках игроков */
  function updateCaptured() {
    if (!dom.capturedTop || !dom.capturedBottom) { return; }
    var byWhite = [];
    var byBlack = [];
    var limit = Math.min(state.viewIndex, state.history.length);
    for (var i = 0; i < limit; i++) {
      var it = state.history[i];
      if (!it.captured) { continue; }
      if (it.color === 'w') { byWhite.push(it.captured); } else { byBlack.push(it.captured); }
    }
    function render(list, color) {
      var order = { q: 0, r: 1, b: 2, n: 3, p: 4 };
      list.sort(function (a, b) { return order[a] - order[b]; });
      var html = '';
      for (var j = 0; j < list.length; j++) {
        var code = (color === 'w' ? 'b' : 'w') + list[j].toUpperCase();
        html += '<svg viewBox="' + pieceVb() + '" aria-hidden="true"><use href="#pc-' + code + '" xlink:href="#pc-' + code + '"></use></svg>';
      }
      /* материальный перевес */
      var sum = 0;
      for (var k = 0; k < list.length; k++) { sum += Engine.VALUE[list[k]] || 0; }
      return { html: html, sum: sum };
    }
    var white = render(byWhite, 'w');
    var black = render(byBlack, 'b');
    var diff = white.sum - black.sum;

    var topColor = state.playerColor === 'b' ? 'w' : 'b';
    var bottomColor = state.playerColor === 'b' ? 'b' : 'w';

    function paint(el, data, ownColor) {
      if (!el) { return; }
      var score = diff * (ownColor === 'w' ? 1 : -1);
      var extra = score > 0 ? '<span class="captured-score">+' + Math.round(score / 100) + '</span>' : '';
      el.innerHTML = data.html + extra;
    }
    paint(dom.capturedTop, topColor === 'w' ? white : black, topColor);
    paint(dom.capturedBottom, bottomColor === 'w' ? white : black, bottomColor);
  }

  function updateTurnIndicators() {
    if (!dom.noteTop || !dom.noteBottom) { return; }
    var turn = state.game ? state.game.turn() : 'w';
    var mine = turn === state.playerColor;
    if (state.thinking) {
      dom.noteTop.textContent = state.playerColor === 'w' ? 'Думает…' : 'Твой ход';
      dom.noteBottom.textContent = state.playerColor === 'w' ? 'Твой ход' : 'Думает…';
      dom.noteBottom.classList.remove('is-thinking');
      dom.noteTop.classList.remove('is-thinking');
      return;
    }
    if (state.gameOver) {
      dom.noteTop.textContent = 'Партия завершена';
      dom.noteBottom.textContent = 'Партия завершена';
      return;
    }
    if (state.playerColor === 'w') {
      dom.noteTop.textContent = 'Отвечает по теории';
      dom.noteBottom.textContent = mine ? 'Твой ход' : 'Ход тренера';
    } else {
      dom.noteTop.textContent = mine ? 'Твой ход' : 'Ход тренера';
      dom.noteBottom.textContent = 'Отвечает по теории';
    }
  }

  function setThinking(flag) {
    state.thinking = flag;
    if (dom.boardLock) { dom.boardLock.hidden = !flag; }
    updateTurnIndicators();
    renderMoves();
  }

  /* ==========================================================================
     07. РАЗБОР ХОДА
     ========================================================================== */

  /* Что говорят о ходе в базе дебюта: { inBook, data } */
  function bookInfoAt(ply) {
    if (!state.opening) { return { inBook: false, data: null }; }
    var sans = state.history.map(function (h) { return h.san; });
    var matched = Openings.matchLine(state.opening, sans).matched;
    var data = state.opening.moves[ply] || null;
    var inBook = !!data && matched >= ply + 1 &&
      String(data.san).toLowerCase() === String(sans[ply] || '').toLowerCase();
    return { inBook: inBook, data: data };
  }

  /*
     Ожидаемый книжный ход для хода с индексом ply, которого ещё НЕТ в истории
     (его будет делать тренер или игрок). Возвращает данные хода или null,
     если история уже разошлась с линией.
  */
  function expectedBookMove(ply) {
    if (!state.opening) { return null; }
    var sans = state.history.map(function (h) { return h.san; });
    var matched = Openings.matchLine(state.opening, sans).matched;
    if (matched < ply) { return null; }
    return state.opening.moves[ply] || null;
  }

  function engineHistory(ply) {
    return state.history.slice(0, ply).map(function (h) {
      return { color: h.color, piece: h.piece, from: h.from, to: h.to };
    });
  }

  function requestReview(item, done) {
    var ply = state.history.length - 1;
    if (state.history[ply] !== item) { if (done) { done(null); } return; }
    if (item.color !== state.playerColor) { if (done) { done(null); } return; }

    var fenBefore = ply === 0 ? state.startFen : state.history[ply - 1].fenAfter;
    var book = bookInfoAt(ply);

    /* Свои ли это «вольности»: все предыдущие полуходы совпали с книгой,
       а этот — нет. Только тогда ругаемся; если раньше ушёл тренер, это
       уже свободная игра и виноват не игрок. */
    var sansAll = state.history.map(function (h) { return h.san; });
    var matchedNow = Openings.matchLine(state.opening, sansAll).matched;
    var deviatedByPlayer = !!state.opening && !book.inBook &&
      matchedNow === ply && ply < state.opening.moves.length;

    setThinking(true);
    setTimeout(function () {
      var res = null;
      try {
        res = Engine.reviewMove(
          fenBefore,
          { from: item.from, to: item.to, promotion: item.promotion },
          {
            depth: 4,
            timeMs: 900,
            strictness: settings.level,
            isBook: book.inBook,
            bookData: book.data,
            history: engineHistory(ply)
          }
        );
      } catch (err) {
        res = { ok: false, error: 'Движок не смог разобрать ход: ' + (err && err.message ? err.message : err) };
      }
      setThinking(false);

      if (res && res.ok && deviatedByPlayer) {
        /* Ход вне книги: движок молчит про «нормально», говорим как есть */
        var step = state.opening.moves[ply];
        item.classification = 'deviation';
        /* Кладём в историю уже готовый объект: иначе при перестройке списка
           (после отмены хода) строка снова рисовалась как «Лучший ход». */
        item.review = Object.assign({}, res, {
          classification: 'deviation',
          sign: '✕',
          title: 'Не по теории',
          text: 'линия играет ' + step.san,
          loss: 0,
          san: (res && res.san) || item.san,
          bestSan: step.san
        });
        setEvalScore(res.scoreAfter, res.mateAfter);
        applyDeviationCoach(item, step);
        addReviewRow(ply, {
          ply: ply, san: res.san || item.san, sign: '✕', classification: 'deviation',
          title: 'Не по теории', text: 'линия играет ' + step.san,
          loss: 0, bestSan: step.san, scoreAfter: res.scoreAfter, mateAfter: res.mateAfter
        });
        updateReviewSummary();
        renderBoard();
        renderMoves();
        updateTreeProgress();
        if (done) { done(res); }
        afterPlayerMove();
        return;
      }

      if (res && res.ok) {
        item.classification = res.classification;
        item.review = res;
        setEvalScore(res.scoreAfter, res.mateAfter);
        applyCoach(res);
        addReviewRow(ply, res);
        updateReviewSummary();
        renderBoard();
        renderMoves();
        updateTreeProgress();
        recordProgress(ply);
        if (res.classification === 'blunder') { haptic('error'); }
        else if (res.classification === 'brilliant') { haptic('success'); }
      } else if (res && res.error) {
        toast(res.error);
      }

      if (done) { done(res); }
      afterPlayerMove();
    }, 40);
  }

  function afterPlayerMove() {
    if (!state.game) { return; }
    if (state.game.game_over()) { finishGame(); return; }
    if (state.game.turn() !== state.playerColor) {
      setTimeout(engineReply, 240);
    }
    updateTurnIndicators();
  }

  /* Запоминаем лучший достигнутый полуход в дебюте */
  function recordProgress(ply) {
    if (!state.opening) { return; }
    var book = bookInfoAt(ply);
    if (!book.inBook) { return; }
    var rec = store.progress[state.opening.id] || { best: 0, plays: 0 };
    if (ply + 1 > rec.best) { rec.best = ply + 1; }
    store.progress[state.opening.id] = rec;
    saveStore();
    updateTreeProgress();
  }

  /* ==========================================================================
     08. ОТВЕТ ТРЕНЕРА
     ========================================================================== */

  function findBookMoveObject(san) {
    if (!san) { return null; }
    var g = new ChessCtor(state.game.fen());
    try {
      var mv = g.move(san);
      if (mv) { return mv; }
    } catch (e) { /* ход не подходит к позиции */ }
    return null;
  }

  /* ==========================================================================
     ОПИСАНИЕ ХОДА СОПЕРНИКА — по признакам позиции, а не общими словами
     ========================================================================== */

  var PIECE_WORD = { p: 'пешку', n: 'коня', b: 'слона', r: 'ладью', q: 'ферзя', k: 'короля' };
  var PIECE_NOMIN = { p: 'пешка', n: 'конь', b: 'слон', r: 'ладью', q: 'ферзь', k: 'король' };
  var PIECE_COST = { p: 100, n: 320, b: 330, r: 500, q: 900, k: 0 };

  /* Ходы-взятия, которые сторона может сделать, если бы ход был её:
     так мы видим реальные угрозы, а не догадки. */
  /* Выигрывающее взятие: забираем фигуру и не отдаём за неё больше, чем берём.
     Раньше в «угрозы» попадало любое взятие, включая размены и свои же фигуры,
     поэтому тренер обещал забрать ферзя, который ничем не атакован. */
  function bestLooseCapture(fen, color) {
    var parts = String(fen || '').split(' ');
    if (parts.length < 4) { return null; }
    parts[1] = color;
    parts[3] = '-';
    var probe = new ChessCtor();
    try { probe.load(parts.join(' ')); } catch (e) { return null; }

    var caps = [];
    try {
      caps = probe.moves({ verbose: true }).filter(function (m) { return !!m.captured; });
    } catch (e2) { return null; }
    if (!caps.length) { return null; }
    caps.sort(function (a, b) {
      return (PIECE_COST[b.captured] || 0) - (PIECE_COST[a.captured] || 0);
    });

    for (var i = 0; i < caps.length; i++) {
      var cap = caps[i];
      if ((PIECE_COST[cap.captured] || 0) < 300) { continue; }
      var g = new ChessCtor();
      try { g.load(parts.join(' ')); } catch (e3) { continue; }
      var played = null;
      try { played = g.move({ from: cap.from, to: cap.to, promotion: 'q' }); } catch (e4) { continue; }
      if (!played) { continue; }
      var replies = [];
      try { replies = g.moves({ verbose: true }); } catch (e5) { replies = []; }
      var canRecapture = false;
      for (var r = 0; r < replies.length; r++) {
        if (replies[r].to === cap.to) { canRecapture = true; break; }
      }
      var gain = (PIECE_COST[cap.captured] || 0) - (canRecapture ? (PIECE_COST[played.piece] || 0) : 0);
      if (gain < 200) { continue; }
      return { san: played.san, to: cap.to, captured: cap.captured, gain: gain };
    }
    return null;
  }

  /* Что реально происходит после ответа тренера: его угроза или твоя добыча.
     Всегда с подлежащим — иначе непонятно, кто кому грозит. */
  function threatLine(fenAfterReply) {
    var coachColor = state.playerColor === 'w' ? 'b' : 'w';
    /* Ход всё-таки твой: сначала смотрим, что можешь забрать ты, и только
       если ничего — говорим об угрозе тренера. Иначе получалось «тренер
       грозит взять ферзя», хотя этот ферзь сам под боем. */
    var mine = bestLooseCapture(fenAfterReply, state.playerColor);
    if (mine) {
      return 'У тебя есть взятие: ' + mine.san + ' — забираешь ' +
        (PIECE_WORD[mine.captured] || 'фигуру') + ' на ' + mine.to + '.';
    }
    var his = bestLooseCapture(fenAfterReply, coachColor);
    if (his) {
      return 'Тренер грозит взять ' + (PIECE_WORD[his.captured] || 'фигуру') + ' на ' + his.to + '.';
    }
    return '';
  }

  /* Одна живая фраза про только что сделанный ход */
  function describeMove(applied, gameAfter) {
    if (!applied) { return ''; }
    var parts = [];
    var isWhite = applied.color === 'w';

    if (applied.san === 'O-O') {
      parts.push('рокирует в короткую сторону — король уходит в безопасность');
    } else if (applied.san === 'O-O-O') {
      parts.push('рокирует в длинную сторону — король уходит в безопасность');
    } else if (applied.captured) {
      parts.push('забирает ' + (PIECE_WORD[applied.captured] || 'фигуру') + ' на ' + applied.to);
    } else if (applied.piece === 'p') {
      var centerFromBlack = ['d5', 'e5', 'c5', 'd6', 'e6', 'c6'];
      if (!isWhite && centerFromBlack.indexOf(applied.to) >= 0) {
        parts.push('пешкой на ' + applied.to + ' подрывает центр');
      } else if (isWhite && ['d4', 'e4', 'c4', 'd3', 'e3', 'c3'].indexOf(applied.to) >= 0) {
        parts.push('пешкой на ' + applied.to + ' занимает центр');
      } else {
        parts.push('двигает пешку на ' + applied.to);
      }
    } else if (applied.piece === 'n' || applied.piece === 'b') {
      var backRank = isWhite ? '1' : '8';
      if (String(applied.from).charAt(1) === backRank) {
        parts.push('выводит ' + (PIECE_WORD[applied.piece] || 'фигуру') + ' на ' + applied.to);
      } else {
        parts.push('переводит ' + (PIECE_WORD[applied.piece] || 'фигуру') + ' на ' + applied.to);
      }
    } else if (applied.piece === 'r') {
      parts.push('ставит ладью на ' + applied.to);
    } else if (applied.piece === 'q') {
      parts.push('вводит ферзя на ' + applied.to);
    } else {
      parts.push('идёт королём на ' + applied.to);
    }

    if (applied.san.indexOf('+') >= 0 || applied.san.indexOf('#') >= 0) {
      parts.push('с шахом');
    }

    return parts.join(' ');
  }

  /* Вердикт по ходу игрока. Формулировка зависит от класса хода:
     нельзя одновременно говорить «хороший ход» и «теряешь 0.32» —
     человек читает это как ошибку движка. */
  function playerVerdictText() {
    var last = null;
    for (var i = state.history.length - 1; i >= 0; i--) {
      var h = state.history[i];
      if (h.color === state.playerColor && h.review) { last = h; break; }
    }
    if (!last) { return ''; }

    var cls = last.classification;
    var loss = last.review ? Math.max(0, Math.round(last.review.loss)) : 0;
    var best = last.review && last.review.bestSan && last.review.bestSan !== last.san
      ? last.review.bestSan : null;
    var txt = 'Твой ход ' + last.san;

    if (cls === 'book') { return txt + ' — по теории.'; }
    if (cls === 'deviation') {
      return txt + ' — вне теории: здесь играют ' + (best || 'другой ход') + '.';
    }
    if (cls === 'best' || cls === 'brilliant') { return txt + ' — лучший в позиции.'; }
    if (cls === 'great') { return txt + ' — сильно сыграно.'; }

    if (cls === 'good') {
      /* «Хорошо» не спорим с потерей: либо почти идеально, либо честно про запас */
      if (best && loss >= 30) {
        return txt + ' — нормально, но точнее ' + best + ' (мимо на ' + (loss / 100).toFixed(2) + ').';
      }
      return txt + ' — уверенно, держит позицию.';
    }

    var word = loss >= 300 ? 'зевок' : (loss >= 90 ? 'ошибка' : 'неточность');
    txt += ' — ' + word;
    if (loss > 0) { txt += ': минус ' + (loss / 100).toFixed(2); }
    if (best) { txt += ', точнее ' + best; }
    return txt + '.';
  }

  function engineReply() {
    if (!state.game || state.gameOver) { return; }
    if (state.drill) { return; }          /* в тренажёре ходы идут из книги */
    if (state.game.turn() === state.playerColor) { return; }
    if (state.viewIndex !== state.history.length) { return; }

    var ply = state.history.length;
    var bookData = state.mode === 'train' ? expectedBookMove(ply) : null;
    var fen = state.game.fen();

    setThinking(true);

    setTimeout(function () {
      var move = null;
      var scoreCp = null;
      var mate = null;
      var coachTitle = 'Ход тренера';
      var coachText = '';
      var coachClass = null;

      if (bookData) {
        move = findBookMoveObject(bookData.san);
        if (move) {
          coachClass = 'book';
          coachTitle = 'Теория: ' + bookData.name;
          coachText = bookData.plan + (bookData.traps ? ' Ловушка: ' + bookData.traps : '');
          scoreCp = Engine.evaluate(fen);
        }
      }

      if (!move) {
        /* Быстрый поиск считает глубину 4 за ~200 мс. Глубина 1–2 (как было
           раньше) — это игра без просмотра ответа: именно так движок и
           подставлял ферзя, оценивая позицию как «небольшое преимущество». */
        /* В окончаниях ветвление маленькое — можно позволить глубину выше. */
        var heavy = 0;
        try {
          var bd = state.game.board();
          for (var br = 0; br < 8; br++) {
            for (var bf = 0; bf < 8; bf++) {
              var cell = bd[br][bf];
              if (!cell) { continue; }
              if (cell.type === 'p' || cell.type === 'k') { continue; }
              heavy++;
            }
          }
        } catch (e) { heavy = 99; }
        var depth = heavy <= 6 ? 6 : (settings.level === 'hard' ? 4 : 3);
        var result = null;
        try {
          result = Engine.search(fen, { depth: depth, timeMs: 900, maxNodes: 200000 });
        } catch (e) { result = null; }

        if (result && result.best) {
          move = result.best;
          scoreCp = result.scoreCp;
          mate = result.mate;
          if (settings.level !== 'hard' && result.lines && result.lines.length > 1) {
            var top = result.lines[0].scoreForMover;
            /* Раньше сюда попадали ходы на 0.55 пешки хуже лучшего — этого
               достаточно, чтобы отдать фигуру. 25 сп — только «почти равные». */
            /* Только ходы с ТОЧНОЙ оценкой: у остальных в lines лежит граница
               окна, которая совпадает с оценкой лучшего хода — из-за этого в
               «пул равных» попадал любой зевок, и тренер отдавал ферзя. */
            var pool = result.lines.filter(function (l) {
              return l.exact === true && l.scoreForMover >= top - 25;
            });
            if (pool.length > 1) {
              var pick = pool[Math.floor(Math.random() * pool.length)];
              if (pick && pick.move) { move = pick.move; }
            }
          }
        }
      }

      setThinking(false);

      if (!move) {
        toast('Тренер не нашёл хода — партия остановлена');
        finishGame();
        return;
      }

      var item = doMove(move);

      /* Последний разобранный ход игрока: если он был вне книги, тон
         остаётся честным — похвалы и «по теории» тут быть не должно. */
      var lastReviewed = null;
      for (var lr = state.history.length - 1; lr >= 0; lr--) {
        if (state.history[lr].color === state.playerColor && state.history[lr].review) {
          lastReviewed = state.history[lr];
          break;
        }
      }
      var playerDeviated = !!(lastReviewed && lastReviewed.classification === 'deviation');

      if (item) {
        if (scoreCp !== null) { setEvalScore(scoreCp, mate); }
        var replyLine = 'Тренер ответил ' + item.san + ': ' + describeMove(item, state.game) + '.';

        if (playerDeviated) {
          var expSan = (lastReviewed.review && lastReviewed.review.bestSan) ? lastReviewed.review.bestSan : 'другой ход';
          setCoach('deviation', 'Не по теории',
            'В линии здесь играют ' + expSan + '. ' + lastReviewed.san +
            ' — уже свободная игра, зачёт по дебюту не растёт. ' + replyLine,
            [{ san: 'Вернуть ход', score: '', action: 'undo' }]);
        } else if (coachClass) {
          item.classification = 'book';
          var ownVerdict = playerVerdictText();
          setCoach('book', coachTitle, (ownVerdict ? ownVerdict + ' ' : '') + coachText, []);
        } else {
          var verdict = playerVerdictText();
          /* Только конкретика по позиции. Общий «план дебюта» больше не
             подставляется — он повторялся после каждого хода и читался как шум. */
          var tail = threatLine(state.game.fen());
          setCoach(null, 'Ответ тренера', [verdict, replyLine, tail].filter(Boolean).join(' '), []);
        }
      }

      if (scoreCp !== null) { setEvalScore(scoreCp, mate); }
      renderBoard();
      updateCaptured();
      updateTurnIndicators();

      if (state.game.game_over()) { finishGame(); return; }
      if (state.game.turn() === state.playerColor) {
        haptic('move');
      }
    }, 60);
  }

  /* ==========================================================================
     ПАНЕЛЬ ТРЕНЕРА
     ========================================================================== */

  function setCoach(classification, title, text, alts) {
    if (!dom.coachPanel) { return; }
    var cls = classification || 'neutral';
    dom.coachPanel.className = 'coach is-' + cls;
    if (dom.coachBadge) {
      dom.coachBadge.className = 'coach-badge coach-badge--' + cls;
      dom.coachBadge.textContent = classification ? Engine.classificationSign(classification) : 'i';
    }
    if (dom.coachTitle) { dom.coachTitle.textContent = title || ''; }
    if (dom.coachText) { dom.coachText.textContent = text || ''; }
    state.coachShort = text || '';
    renderCoachAlts(alts || []);
    requestAnimationFrame(fitBoard);
  }

  function setCoachNeutral(title, text, alts) {
    setCoach(null, title, text, alts);
  }

  function renderCoachAlts(alts) {
    if (!dom.coachAlts) { return; }
    dom.coachAlts.innerHTML = '';
    if (!alts || !alts.length) { return; }
    alts.slice(0, 4).forEach(function (a) {
      var el = document.createElement(a.action ? 'button' : 'span');
      el.className = 'alt-chip' + (a.action ? ' is-action' : '');
      if (a.action) { el.type = 'button'; }
      el.innerHTML = escapeHtml(a.san) +
        (a.score ? ' <span class="ev">' + escapeHtml(a.score) + '</span>' : '');
      if (a.action === 'undo') {
        el.addEventListener('click', function () { undoLastPlayerMove(); });
      }
      dom.coachAlts.appendChild(el);
    });
  }

  /* Ход вне книги: честный вердикт вместо «нормально, но точнее …» */
  function applyDeviationCoach(item, step) {
    var expected = step ? step.san : '';
    var text = 'В линии «' + (state.opening ? state.opening.name : 'дебют') + '» здесь играют ' +
      expected + (step && step.name ? ' (' + step.name + ')' : '') + '. ' +
      item.san + ' — это уже другая партия: дальше свободная игра и оценка движка, ' +
      'зачёт по дебюту не растёт.';
    setCoach('deviation', 'Не по теории', text, []);
    state.coachFull = step && step.traps ? 'Ловушки и ошибки: ' + step.traps : (step && step.plan ? step.plan : '');
    renderCoachAlts([{ san: 'Вернуть ход', score: '', action: 'undo' }]);
  }

  /* Откат «вольного» хода вместе с ответом тренера, если он уже успел */
  function undoLastPlayerMove() {
    if (!state.game || !state.history.length) { return; }
    state.turn++;
    var guard = 0;
    while (state.history.length && state.history[state.history.length - 1].color !== state.playerColor && guard < 4) {
      state.game.undo();
      state.history.pop();
      guard++;
    }
    if (state.history.length && state.history[state.history.length - 1].color === state.playerColor) {
      state.game.undo();
      state.history.pop();
    }
    state.viewIndex = state.history.length;
    state.selected = null;
    state.legalTargets = [];
    clearSelection();
    renderBoard();
    renderMoves();
    updateCaptured();
    updateNavButtons();
    updateTurnIndicators();
    updateUndoState();
    updateTreeProgress();
    rebuildReviewRows();
    setCoachNeutral('Ход возвращён', 'Сыграй по линии или продолжай — но помни: вне книги это уже свободная игра.', []);
    haptic('select');
  }

  function applyCoach(res) {
    setCoach(res.classification, res.title, res.text, res.alts);
  }

  /* Строка в списке разбора */
  function addReviewRow(ply, res) {
    if (!dom.reviewList) { return; }
    res.ply = ply;                    /* номер полухода нужен вердикту и ключевым моментам */
    var empty = dom.reviewList.querySelector('.panel-empty');
    if (empty) { dom.reviewList.innerHTML = ''; }

    var moveNumber = Math.floor(ply / 2) + 1;
    var prefix = ply % 2 === 0 ? moveNumber + '.' : moveNumber + '...';
    var lossText = res.loss > 0 ? '−' + (res.loss / 100).toFixed(2) : '0.00';
    var lossClass = res.loss > 45 ? '' : ' is-ok';
    var bestText = res.loss > 0 && res.bestSan && res.bestSan !== res.san
      ? '<div class="rev-best">Лучше: ' + escapeHtml(res.bestSan) + '</div>' : '';

    var row = document.createElement('div');
    row.className = 'rev-row';
    row.dataset.ply = String(ply);
    row.innerHTML =
      '<span class="rev-badge badge--' + res.classification + '">' + escapeHtml(res.sign) + '</span>' +
      '<div class="rev-body">' +
        '<div class="rev-top">' +
          '<span class="rev-num">' + prefix + '</span>' +
          '<span class="rev-move">' + escapeHtml(res.san) + '</span>' +
          '<span class="rev-loss' + lossClass + '">' + lossText + '</span>' +
        '</div>' +
        '<div class="rev-text">' + escapeHtml(res.title) + ' · ' + escapeHtml(res.text) + '</div>' +
        bestText +
      '</div>';
    row.addEventListener('click', function () { goTo(ply + 1); });
    dom.reviewList.appendChild(row);
    updateReviewSummary();
  }

  /* Полная перестройка списка разбора из истории: нужно после отмены хода,
     иначе в панели остаются строки за ходы, которых уже нет. */
  function rebuildReviewRows() {
    if (!dom.reviewList) { return; }
    dom.reviewList.innerHTML = '<div class="panel-empty">Пока нет ходов. Сделай первый ход — и здесь появится полный разбор партии.</div>';
    for (var i = 0; i < state.history.length; i++) {
      var h = state.history[i];
      if (h.review && h.color === state.playerColor) {
        addReviewRow(i, h.review);
      }
    }
    updateReviewSummary();
  }

  function resetReviewPanel() {
    if (dom.reviewList) {
      dom.reviewList.innerHTML = '<div class="panel-empty">Пока нет ходов. Сделай первый ход — и здесь появится полный разбор партии.</div>';
    }
    updateReviewSummary();
  }

  function playerReviews() {
    var out = [];
    state.history.forEach(function (h, i) {
      if (!h.review || !h.review.ok || h.color !== state.playerColor) { return; }
      /* copy: у хода вне книги классификация живёт в истории ('deviation'),
         иначе он считался «лучшим» по версии движка */
      var r = Object.assign({}, h.review);
      if (h.classification) { r.classification = h.classification; }
      r.ply = i;
      out.push(r);
    });
    return out;
  }

  function computeAccuracy(reviews) {
    if (!reviews.length) { return null; }
    var sum = 0;
    for (var i = 0; i < reviews.length; i++) {
      var perMove = clamp(100 - reviews[i].loss * 0.45, 0, 100);
      sum += perMove;
    }
    return Math.round(sum / reviews.length);
  }

  function updateReviewSummary() {
    var reviews = playerReviews();
    var acc = computeAccuracy(reviews);
    var brilliant = 0, mistakes = 0, blunders = 0;
    reviews.forEach(function (r) {
      if (r.classification === 'brilliant') { brilliant++; }
      if (r.classification === 'mistake') { mistakes++; }
      if (r.classification === 'blunder') { blunders++; }
    });
    if (dom.accAccuracy) { dom.accAccuracy.textContent = acc === null ? '—' : acc + '%'; }
    if (dom.accBrilliant) { dom.accBrilliant.textContent = String(brilliant); }
    if (dom.accMistakes) { dom.accMistakes.textContent = String(mistakes); }
    if (dom.accBlunders) { dom.accBlunders.textContent = String(blunders); }

    renderVerdict(acc, reviews, { brilliant: brilliant, mistakes: mistakes, blunders: blunders });
    renderKeyMoments(reviews);
  }

  /* Вердикт: крупная точность, звёзды и одна человеческая фраза */
  function verdictText(acc, counts, movesCount) {
    var total = typeof movesCount === 'number' ? movesCount : 0;
    if (total < 3) {
      return 'Начало положено. Сделай ещё пару ходов — и я покажу, где ты теряешь, а где играешь точно.';
    }
    if (counts.blunders > 0) {
      return counts.blunders === 1
        ? 'Один зевок за партию. Он ниже — начни разбор с него.'
        : 'Зевков: ' + counts.blunders + '. Каждый стоит пешки-полторы — начни с них.';
    }
    if (counts.mistakes > 0) {
      return counts.mistakes === 1
        ? 'Ровно, но одна ошибка есть. Открой её ниже и проиграй заново.'
        : 'Ходов с потерей темпа: ' + counts.mistakes + '. Разбери их ниже.';
    }
    if (counts.brilliant > 0) {
      return 'Чисто и с огоньком: блестящих ходов ' + counts.brilliant + '. Это уровень.';
    }
    if (acc !== null && acc >= 95) {
      return 'Ни одной ошибки за ' + total + ' ходов. Дебют отработан — можно брать вариант посложнее.';
    }
    return 'Держишь линию без потерь. Ещё пара партий — и этот дебют уйдёт в привычку.';
  }

  function renderVerdict(acc, reviews, counts) {
    var card = dom.reviewVerdict;
    if (!card) { return; }
    var started = reviews.length > 0;
    var value = started && acc !== null ? acc : null;
    if (dom.verdictScore) { dom.verdictScore.textContent = value === null ? '—' : String(value); }
    if (dom.verdictFill) { dom.verdictFill.style.width = (value === null ? 0 : value) + '%'; }

    var stars = value === null ? 0 : (value >= 90 ? 3 : (value >= 75 ? 2 : 1));
    if (dom.verdictStars) {
      var marks = dom.verdictStars.children;
      for (var i = 0; i < marks.length; i++) {
        marks[i].className = i < stars ? 'on' : '';
      }
    }
    if (dom.verdictLine) {
      dom.verdictLine.textContent = started
        ? verdictText(value, counts, reviews.length)
        : 'Партия ещё не начата. Сделай ход — покажу точность и переломные моменты.';
    }
    card.classList.toggle('is-low', value !== null && value < 70);
  }

  /* Переломные моменты: три самых дорогих хода партии */
  function renderKeyMoments(reviews) {
    var box = dom.reviewKey;
    if (!box) { return; }
    var worst = reviews.filter(function (r) {
      return r.classification === 'blunder' || r.classification === 'mistake';
    }).sort(function (a, b) { return b.loss - a.loss; }).slice(0, 3);

    box.innerHTML = '';
    if (!worst.length) { box.hidden = true; return; }
    box.hidden = false;

    var title = document.createElement('div');
    title.className = 'key-title';
    title.textContent = 'Переломные моменты';
    box.appendChild(title);

    worst.forEach(function (r) {
      var ply = r.ply;
      var moveNumber = Math.floor(ply / 2) + 1;
      var prefix = ply % 2 === 0 ? moveNumber + '.' : moveNumber + '…';
      var best = r.bestSan && r.bestSan !== r.san ? '<span class="key-best">лучше ' + escapeHtml(r.bestSan) + '</span>' : '';
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'key-card key--' + r.classification;
      btn.innerHTML =
        '<span class="key-ply">' + prefix + '</span>' +
        '<span class="key-move">' + escapeHtml(r.san) + '</span>' + best +
        '<span class="key-loss">−' + (r.loss / 100).toFixed(2) + '</span>';
      btn.addEventListener('click', function () { goTo(ply + 1); });
      box.appendChild(btn);
    });
  }

  /* ==========================================================================
     09. ВКЛАДКИ: ДЕРЕВО И ХОДЫ
     ========================================================================== */

  /* Панели (Разбор / Дерево / Ходы) по умолчанию закрыты: доска занимает
     всё место. Тап по табу открывает панель, повторный тап — закрывает. */
  function closePanels() {
    state.activeTab = null;
    state.panelsOpen = false;
    if (dom.gameTabs) {
      $$('.tab', dom.gameTabs).forEach(function (t) { t.classList.remove('is-active'); });
    }
    $$('.tab-panel').forEach(function (p) { p.classList.remove('is-active'); });
    requestAnimationFrame(fitBoard);
  }

  /* ==========================================================================
     НАБОРЫ ФИГУР
     Спрайт `pc-*` — то, что видят все <use> в разметке. При смене набора мы
     просто переливаем внутрь этих символов содержимое выбранного набора,
     поэтому остальной код трогать не нужно.
     ========================================================================== */

  var PIECE_CODES = ['wK', 'wQ', 'wR', 'wB', 'wN', 'wP', 'bK', 'bQ', 'bR', 'bB', 'bN', 'bP'];
  var classicPieces = null;      /* исходное содержимое «Классики» */

  function applyPieceSet(name) {
    var set = name || 'classic';
    var first = document.getElementById('pc-wK');
    if (!first) { return; }

    if (!classicPieces) {
      classicPieces = {};
      PIECE_CODES.forEach(function (code) {
        var sym = document.getElementById('pc-' + code);
        if (sym) { classicPieces[code] = sym.innerHTML; }
      });
    }

    PIECE_CODES.forEach(function (code) {
      var target = document.getElementById('pc-' + code);
      if (!target) { return; }
      if (set === 'classic') {
        if (classicPieces[code]) { target.innerHTML = classicPieces[code]; }
        target.setAttribute('viewBox', '0 0 45 45');
        PIECE_VB = '0 0 45 45';
        return;
      }
      var src = document.getElementById('set-' + set + '-' + code);
      if (!src) { return; }
      target.innerHTML = src.innerHTML;
      target.setAttribute('viewBox', src.getAttribute('viewBox') || '0 0 45 45');
      PIECE_VB = src.getAttribute('viewBox') || '0 0 45 45';
    });

    $$('.piece-set', dom.pieceSetsPicker).forEach(function (btn) {
      btn.classList.toggle('is-active', btn.dataset.set === set);
    });

    if (state.drill) { drillRender(); }
    renderBoard();
  }

  function switchTab(name) {
    /* Повторный тап по тому же табу раньше закрывал панель — со стороны это
       выглядело как «нажал дважды и разбор пропал». Теперь панель остаётся. */
    state.panelsOpen = true;
    state.activeTab = name;
    $$('.tab', dom.gameTabs).forEach(function (t) {
      t.classList.toggle('is-active', t.dataset.tab === name);
    });
    $$('.tab-panel').forEach(function (p) {
      p.classList.toggle('is-active', p.dataset.panel === name);
    });
    if (name === 'tree') { renderTree(); }
    if (name === 'moves') { renderMoves(); }
    if (name === 'review') { updateReviewSummary(); }
    requestAnimationFrame(fitBoard);
  }

  function renderTree() {
    if (!dom.treeRoot) { return; }
    if (!state.opening) {
      dom.treeRoot.innerHTML = '<div class="panel-empty">Дебют не выбран.</div>';
      return;
    }
    var html = '';
    var moves = state.opening.moves;
    for (var i = 0; i < moves.length; i++) {
      var m = moves[i];
      var depth = Math.min(3, Math.floor(i / 5));
      var isCurrent = i === state.viewIndex - 1;
      var isPast = i < state.viewIndex - 1;
      var moveNumber = Math.floor(i / 2) + 1;
      var prefix = i % 2 === 0 ? moveNumber + '.' : moveNumber + '…';
      html += '<div class="tree-node' + (isCurrent ? ' is-current' : '') + (isPast ? ' is-past' : '') + '" data-depth="' + depth + '" data-ply="' + (i + 1) + '">' +
        '<span class="tree-idx">' + prefix + '</span>' +
        '<span class="tree-san">' + escapeHtml(m.san) + '</span>' +
        '<span class="tree-name">' + escapeHtml(m.name) + '</span>' +
        (m.traps ? '<span class="tree-tag">ловушка</span>' : '') +
      '</div>';
    }
    dom.treeRoot.innerHTML = html;
    updateTreeProgress();
  }

  function updateTreeProgress() {
    if (!dom.treeProgress || !state.opening) { return; }
    var matched = Openings.matchLine(state.opening, state.history.map(function (h) { return h.san; })).matched;
    dom.treeProgress.textContent = matched + ' / ' + state.opening.moves.length;
    if (dom.treeTitle) { dom.treeTitle.textContent = 'Дерево: ' + state.opening.name; }
    $$('.tree-node', dom.treeRoot).forEach(function (node) {
      var ply = parseInt(node.dataset.ply, 10);
      node.classList.toggle('is-current', ply === state.viewIndex);
      node.classList.toggle('is-past', ply < state.viewIndex);
    });
  }

  /* Переход к позиции из дерева: пересобираем партию по книжной линии */
  function gotoBookPly(ply) {
    if (!state.opening) { return; }
    var g = new ChessCtor();
    var hist = [];
    for (var i = 0; i < ply; i++) {
      var data = state.opening.moves[i];
      if (!data) { break; }
      var mv;
      try { mv = g.move(data.san); } catch (e) { mv = null; }
      if (!mv) { break; }
      hist.push({
        san: mv.san,
        from: mv.from,
        to: mv.to,
        promotion: mv.promotion || null,
        color: mv.color,
        piece: mv.piece,
        captured: mv.captured || null,
        fenAfter: g.fen(),
        classification: 'book',
        review: null
      });
    }

    state.game = g;
    state.history = hist;
    state.viewIndex = hist.length;
    state.gameOver = false;
    state.hint = null;
    state.selected = null;
    state.legalTargets = [];

    var lastData = state.opening.moves[state.viewIndex - 1];
    if (lastData) {
      setCoach('book', 'Теория: ' + lastData.name, lastData.plan + (lastData.traps ? ' Ловушка: ' + lastData.traps : ''), []);
    } else {
      setCoachNeutral('Начальная позиция', state.opening.keyIdea, []);
    }

    setEvalScore(Engine.evaluate(g.fen()), null);
    renderBoard();
    renderMoves();
    updateCaptured();
    updateNavButtons();
    updateTurnIndicators();
    renderTree();
    toast('Ветка дебюта: ' + state.viewIndex + '-й полуход');

    if (state.game.turn() !== state.playerColor && !state.gameOver) {
      setTimeout(engineReply, 300);
    }
  }

  function renderMoves() {
    if (!dom.movesGrid) { return; }
    if (!state.history.length) {
      dom.movesGrid.innerHTML = '<div class="panel-empty">Ходов пока нет.</div>';
      return;
    }
    var html = '';
    for (var i = 0; i < state.history.length; i += 2) {
      var num = Math.floor(i / 2) + 1;
      html += '<div class="mv-num">' + num + '.</div>';
      html += moveCell(i);
      html += (i + 1 < state.history.length) ? moveCell(i + 1) : '<div class="mv mv--empty"></div>';
    }
    dom.movesGrid.innerHTML = html;
    $$('.mv', dom.movesGrid).forEach(function (el) {
      var ply = parseInt(el.dataset.ply, 10);
      if (!isNaN(ply)) {
        el.addEventListener('click', function () { goTo(ply + 1); });
      }
    });
  }

  function moveCell(ply) {
    var h = state.history[ply];
    if (!h) { return '<div class="mv mv--empty"></div>'; }
    var cls = h.classification ? ' mv--' + h.classification : '';
    var current = (ply + 1) === state.viewIndex ? ' is-current' : '';
    return '<div class="mv' + cls + current + (state.thinking && ply === state.history.length - 1 ? ' is-thinking' : '') + '" data-ply="' + ply + '">' +
      '<span class="mv-dot"></span>' + escapeHtml(h.san) + '</div>';
  }

  /* ==========================================================================
     10. НАВИГАЦИЯ, ПОДСКАЗКА, PGN
     ========================================================================== */

  function goTo(ply) {
    state.turn++;
    if (!state.game) { return; }
    var target = clamp(ply, 0, state.history.length);
    state.viewIndex = target;
    clearSelection();
    state.hint = null;

    var fen = currentFen();
    setEvalScore(Engine.evaluate(fen), null);

    if (target > 0) {
      var item = state.history[target - 1];
      if (item && item.review && item.review.ok) {
        applyCoach(item.review);
        setEvalScore(item.review.scoreAfter, item.review.mateAfter);
      } else if (item && item.classification === 'book' && state.opening) {
        var bd = state.opening.moves[target - 1];
        if (bd) { setCoach('book', 'Теория: ' + bd.name, bd.plan || '', []); }
      } else {
        setCoachNeutral('Позиция ' + target + ' из ' + state.history.length, 'Нажми »| чтобы вернуться к игре.', []);
      }
    } else if (state.opening) {
      setCoachNeutral('Начальная позиция', state.opening.keyIdea, []);
    }

    renderBoard();
    renderMoves();
    updateNavButtons();
    updateCaptured();
    updateTreeProgress();
  }

  function updateNavButtons() {
    var atStart = state.viewIndex <= 0;
    var atEnd = state.viewIndex >= state.history.length;
    $$('[data-nav]').forEach(function (btn) {
      var nav = btn.dataset.nav;
      btn.disabled = (nav === 'start' || nav === 'prev') ? atStart : atEnd;
    });
  }

  function handleNav(nav) {
    if (nav === 'start') { goTo(0); }
    else if (nav === 'prev') { goTo(state.viewIndex - 1); }
    else if (nav === 'next') { goTo(state.viewIndex + 1); }
    else if (nav === 'end') { goTo(state.history.length); }
    haptic('select');
  }

  function showHint() {
    if (!state.game) { return; }
    if (state.gameOver) { toast('Партия завершена'); return; }
    if (state.thinking) { toast('Тренер ещё считает вариант'); return; }
    if (state.viewIndex !== state.history.length) { toast('Вернись в актуальную позицию кнопкой »|'); return; }
    if (state.game.turn() !== state.playerColor) { toast('Сейчас ход тренера'); return; }

    var ply = state.history.length;
    var hintBook = state.mode === 'train' ? expectedBookMove(ply) : null;

    if (hintBook) {
      var mv = findBookMoveObject(hintBook.san);
      if (mv) {
        state.hint = { from: mv.from, to: mv.to };
        selectSquare(mv.from);
        setCoach('book', 'Подсказка: ' + hintBook.san,
          hintBook.plan + (hintBook.traps ? ' Ловушка: ' + hintBook.traps : ''), []);
        renderBoard();
        toast('Теория подсказывает ' + hintBook.san);
        return;
      }
    }

    setThinking(true);
    setTimeout(function () {
      var res = null;
      try {
        res = Engine.search(state.game.fen(), { depth: 4, timeMs: 900, maxNodes: 200000 });
      } catch (e) { res = null; }
      setThinking(false);

      if (res && res.best) {
        state.hint = { from: res.best.from, to: res.best.to };
        var alts = (res.lines || []).slice(1, 4).map(function (l) {
          return { san: l.san, score: Engine.cpToText(l.scoreForMover) };
        });
        setCoachNeutral('Подсказка движка',
          'Сильнее всего ' + res.best.san + '. Оценка ' + Engine.describeScore(res.scoreCp, res.mate) + '.',
          alts);
        renderBoard();
        haptic('select');
      } else {
        toast('Подсказку найти не удалось');
      }
    }, 30);
  }

  function buildPgn() {
    var parts = [];
    for (var i = 0; i < state.history.length; i += 2) {
      var num = Math.floor(i / 2) + 1;
      var white = state.history[i] ? state.history[i].san : '';
      var black = state.history[i + 1] ? state.history[i + 1].san : '';
      parts.push(num + '. ' + white + (black ? ' ' + black : ''));
    }
    var result = '*';
    if (state.game) {
      if (state.game.in_checkmate()) { result = state.game.turn() === 'w' ? '0-1' : '1-0'; }
      else if (state.game.in_draw() || state.game.in_stalemate()) { result = '1/2-1/2'; }
    }
    return parts.join(' ') + ' ' + result;
  }

  function copyPgn() {
    var pgn = buildPgn();
    function fallback() {
      var ta = document.createElement('textarea');
      ta.value = pgn;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); } catch (e) { /* нет доступа */ }
      document.body.removeChild(ta);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(pgn).then(function () {
        toast('PGN скопирован');
      }, function () {
        fallback();
        toast('PGN скопирован');
      });
    } else {
      fallback();
      toast('PGN скопирован');
    }
  }

  /* ==========================================================================
     11. ЗАВЕРШЕНИЕ ПАРТИИ
     ========================================================================== */

  /* ==========================================================================
     ИТОГИ ПАРТИИ — как в Chess.com: сколько каких ходов и что упущено
     ========================================================================== */

  var CLASS_ORDER = [
    { key: 'brilliant', sign: '!!', label: 'Блестящие' },
    { key: 'great', sign: '!', label: 'Отличные' },
    { key: 'best', sign: '★', label: 'Лучшие' },
    { key: 'book', sign: '§', label: 'По книге' },
    { key: 'good', sign: '✓', label: 'Хорошие' },
    { key: 'inaccuracy', sign: '?!', label: 'Неточности' },
    { key: 'mistake', sign: '?', label: 'Ошибки' },
    { key: 'blunder', sign: '??', label: 'Зевки' },
    { key: 'deviation', sign: '✕', label: 'Вне теории' }
  ];

  function classCounts(reviews) {
    var counts = {};
    for (var i = 0; i < CLASS_ORDER.length; i++) { counts[CLASS_ORDER[i].key] = 0; }
    counts.deviation = 0;
    reviews.forEach(function (r) {
      var k = r.classification || 'good';
      if (counts[k] === undefined) { counts[k] = 0; }
      counts[k]++;
    });
    return counts;
  }

  /* Упущенные возможности: ходы, где была лучшая линия, а сыграно хуже */
  function missedChances(reviews) {
    return reviews
      .filter(function (r) { return r.loss >= 90 && r.bestSan && r.bestSan !== r.san; })
      .sort(function (a, b) { return b.loss - a.loss; });
  }

  function pluralPieces(n) {
    var v = Math.round(n * 100) / 100;
    var mod10 = Math.floor(Math.abs(v)) % 10;
    var mod100 = Math.floor(Math.abs(v)) % 100;
    var word = 'пешек';
    if (mod100 < 11 || mod100 > 14) {
      if (mod10 === 1) { word = 'пешка'; }
      else if (mod10 >= 2 && mod10 <= 4) { word = 'пешки'; }
    }
    return String(v).replace('.', ',') + ' ' + word;
  }

  function moveNumberLabel(ply) {
    var n = Math.floor(ply / 2) + 1;
    return state.playerColor === 'w' ? n + '.' : n + '...';
  }

  function renderGameSummary(reviews) {
    var counts = classCounts(reviews);

    if (dom.overCounts) {
      var html = '';
      CLASS_ORDER.forEach(function (c) {
        var n = counts[c.key] || 0;
        html += '<span class="over-count' + (n ? '' : ' is-zero') + '">' +
          '<i class="oc-sign oc--' + c.key + '">' + c.sign + '</i>' +
          '<b>' + n + '</b><small>' + c.label + '</small></span>';
      });
      dom.overCounts.innerHTML = html;
    }

    var missed = missedChances(reviews);
    if (!dom.overMissed || !dom.overMissedList) { return; }

    if (!missed.length) {
      dom.overMissed.hidden = true;
      return;
    }
    dom.overMissed.hidden = false;

    var total = missed.reduce(function (sum, r) { return sum + r.loss; }, 0);
    if (dom.overMissedSum) {
      dom.overMissedSum.textContent = missed.length + ' · ' + pluralPieces(total / 100);
    }

    var listHtml = '';
    missed.slice(0, 4).forEach(function (r) {
      listHtml += '<button class="miss-row" type="button" data-ply="' + r.ply + '">' +
        '<span class="miss-num">' + moveNumberLabel(r.ply) + '</span>' +
        '<span class="miss-move">' + escapeHtml(r.san) + '</span>' +
        '<span class="miss-best">лучше ' + escapeHtml(r.bestSan) + '</span>' +
        '<span class="miss-loss">−' + (r.loss / 100).toFixed(2) + '</span>' +
        '</button>';
    });
    dom.overMissedList.innerHTML = listHtml;

    $$('.miss-row', dom.overMissedList).forEach(function (row) {
      row.addEventListener('click', function () {
        closeSheet(dom.sheetGameOver);
        goTo(parseInt(row.dataset.ply, 10) + 1);
        switchTab('review');
        haptic('select');
      });
    });
  }

  /* Кнопка «отменить мой ход» активна, когда есть что отменять */
  function updateUndoState() {
    if (!dom.btnUndo) { return; }
    var canUndo = false;
    for (var i = state.history.length - 1; i >= 0; i--) {
      if (state.history[i].color === state.playerColor) { canUndo = true; break; }
    }
    dom.btnUndo.disabled = !canUndo || state.thinking;
  }

  function finishGame(reason) {
    if (state.gameOver) { return; }
    state.gameOver = true;
    setThinking(false);

    var g = state.game;
    var title = 'Партия завершена';
    var sub = '';
    var icon = 'wK';

    if (reason === 'resign') {
      title = 'Ты сдался';
      sub = 'Партия записана в разбор';
      icon = state.playerColor === 'w' ? 'bK' : 'wK';
    } else if (g && g.in_checkmate()) {
      var winner = g.turn() === 'w' ? 'чёрные' : 'белые';
      var playerWon = (g.turn() !== state.playerColor);
      title = playerWon ? 'Мат! Победа' : 'Мат. Поражение';
      sub = 'Мат поставили ' + winner;
      icon = playerWon ? 'wQ' : 'bQ';
    } else if (g && (g.in_stalemate() || g.in_draw() || g.insufficient_material())) {
      title = 'Ничья';
      sub = g.in_stalemate() ? 'Пат: ходов нет, шаха тоже' : 'Позиция ничейная';
      icon = 'wK';
    } else if (reason === 'left') {
      title = 'Партия прервана';
      sub = 'Прогресс сохранён';
    }

    var reviews = playerReviews();
    var acc = computeAccuracy(reviews);
    var avgLoss = reviews.length
      ? Math.round(reviews.reduce(function (s, r) { return s + r.loss; }, 0) / reviews.length)
      : 0;

    if (acc !== null) {
      store.accuracySum = (store.accuracySum || 0) + acc;
      store.accuracyCount = (store.accuracyCount || 0) + 1;
      saveStore();
      refreshHomeStats();
    }

    if (dom.overTitle) { dom.overTitle.textContent = title; }
    if (dom.overSub) { dom.overSub.textContent = sub; }
    if (dom.overIcon) {
      dom.overIcon.innerHTML = '<svg viewBox="' + pieceVb() + '" aria-hidden="true"><use href="#pc-' + icon + '" xlink:href="#pc-' + icon + '"></use></svg>';
    }
    if (dom.overAccuracy) { dom.overAccuracy.textContent = acc === null ? '—' : String(acc); }
    if (dom.overAvg) { dom.overAvg.textContent = reviews.length ? '−' + (avgLoss / 100).toFixed(2) : '—'; }
    if (dom.overMoves) { dom.overMoves.textContent = String(Math.ceil(state.history.length / 2)); }
    renderGameSummary(reviews);

    openSheet(dom.sheetGameOver);
    updateTurnIndicators();
    haptic(acc !== null && acc > 80 ? 'success' : 'error');
  }

  /* ==========================================================================
     12. DOM, НАСТРОЙКИ, НИЖНИЕ ПАНЕЛИ
     ========================================================================== */

  function cacheDom() {
    dom = {
      app: $('#app'),
      toast: $('#toast'),

      btnBack: $('#btnBack'),
      btnSettings: $('#btnSettings'),
      headerTitle: $('#headerTitle'),
      headerSubtitle: $('#headerSubtitle'),

      screenHome: $('#screenHome'),
      statSessions: $('#statSessions'),
      statAccuracy: $('#statAccuracy'),
      statStreak: $('#statStreak'),
      heroStats: $('.hero-stats'),
      firstRun: $('#firstRun'),
      btnFirstRun: $('#btnFirstRun'),
      btnContinue: $('#btnContinue'),
      continueName: $('#continueName'),
      segColor: $('#segColor'),
      openingSearch: $('#openingSearch'),
      searchClear: $('#searchClear'),
      openingFilters: $('#openingFilters'),
      modeSeg: $('#modeSeg'),
      modeHint: $('#modeHint'),
      openingsList: $('#openingsList'),
      openingsEmpty: $('#openingsEmpty'),
      openingsCount: $('#openingsCount'),

      screenGame: $('#screenGame'),
      gameOpeningName: $('#gameOpeningName'),
      gameVariantName: $('#gameVariantName'),
      btnFlip: $('#btnFlip'),
      btnResign: $('#btnResign'),
      avatarTop: $('#avatarTop'),
      nameTop: $('#nameTop'),
      noteTop: $('#noteTop'),
      capturedTop: $('#capturedTop'),
      avatarBottom: $('#avatarBottom'),
      nameBottom: $('#nameBottom'),
      noteBottom: $('#noteBottom'),
      capturedBottom: $('#capturedBottom'),

      boardArea: $('#boardArea'),
      boardContainer: $('#boardContainer'),
      board: $('#board'),
      arrowsLayer: $('#arrowsLayer'),
      coordsLayer: $('#coordsLayer'),
      boardLock: $('#boardLock'),
      promoOverlay: $('#promoOverlay'),
      promoChoices: $('#promoChoices'),
      evalBar: $('#evalBar'),
      evalFill: $('#evalFill'),
      evalValue: $('#evalValue'),

      btnHint: $('#btnHint'),
      coachPanel: $('#coachPanel'),
      coachBadge: $('#coachBadge'),
      coachTitle: $('#coachTitle'),
      coachEval: $('#coachEval'),
      coachText: $('#coachText'),
      coachAlts: $('#coachAlts'),
      coachMore: $('#coachMore'),
      btnDrill: $('#btnDrill'),
      btnUndo: $('#btnUndo'),
      pieceSetsPicker: $('#pieceSetsPicker'),
      drillBar: $('#drillBar'),
      drillMode: $('#drillMode'),
      drillStatus: $('#drillStatus'),
      drillDots: $('#drillDots'),
      btnDrillHint: $('#btnDrillHint'),
      btnDrillBranch: $('#btnDrillBranch'),
      btnDrillExit: $('#btnDrillExit'),

      gameTabs: $('#gameTabs'),
      panelReview: $('#panelReview'),
      panelTree: $('#panelTree'),
      panelMoves: $('#panelMoves'),
      accAccuracy: $('#accAccuracy'),
      reviewVerdict: $('#reviewVerdict'),
      verdictScore: $('#verdictScore'),
      verdictStars: $('#verdictStars'),
      verdictLine: $('#verdictLine'),
      verdictFill: $('#verdictFill'),
      reviewKey: $('#reviewKey'),
      accBrilliant: $('#accBrilliant'),
      accMistakes: $('#accMistakes'),
      accBlunders: $('#accBlunders'),
      reviewList: $('#reviewList'),
      treeTitle: $('#treeTitle'),
      treeProgress: $('#treeProgress'),
      treeRoot: $('#treeRoot'),
      movesGrid: $('#movesGrid'),
      btnCopyPgn: $('#btnCopyPgn'),

      sheetBackdrop: $('#sheetBackdrop'),
      sheetSettings: $('#sheetSettings'),
      sheetGameOver: $('#sheetGameOver'),
      sheetPromo: $('#sheetPromo'),
      optEvalBar: $('#optEvalBar'),
      optArrows: $('#optArrows'),
      optCoords: $('#optCoords'),
      optHaptics: $('#optHaptics'),
      optSound: $('#optSound'),
      optAnim: $('#optAnim'),
      boardThemes: $('#boardThemes'),
      segLevel: $('#segLevel'),
      btnResetProgress: $('#btnResetProgress'),

      overIcon: $('#overIcon'),
      overTitle: $('#overTitle'),
      overSub: $('#overSub'),
      overAccuracy: $('#overAccuracy'),
      overAvg: $('#overAvg'),
      overMoves: $('#overMoves'),
      overCounts: $('#overCounts'),
      overMissed: $('#overMissed'),
      overMissedSum: $('#overMissedSum'),
      overMissedList: $('#overMissedList'),
      btnRematch: $('#btnRematch'),
      btnToHome: $('#btnToHome'),
      promoChoicesSheet: $('#promoChoicesSheet')
    };
  }

  function openSheet(el) {
    if (!el) { return; }
    if (dom.sheetBackdrop) { dom.sheetBackdrop.hidden = false; }
    el.hidden = false;
    el.classList.remove('is-closing');
    haptic('select');
  }

  function closeSheet(el) {
    if (!el || el.hidden) { return; }
    el.classList.add('is-closing');
    setTimeout(function () {
      el.hidden = true;
      el.classList.remove('is-closing');
      var anyOpen = $$('.sheet').some(function (s) { return !s.hidden; });
      if (!anyOpen && dom.sheetBackdrop) { dom.sheetBackdrop.hidden = true; }
    }, 210);
  }

  function closeAllSheets() {
    $$('.sheet').forEach(function (s) { closeSheet(s); });
  }

  function applySettings() {
    document.body.dataset.board = settings.board;
    document.body.dataset.anim = settings.anim ? 'on' : 'off';
    Engine.setStrictness(settings.level);
    if (dom.optEvalBar) { dom.optEvalBar.checked = settings.evalBar; }
    if (dom.optArrows) { dom.optArrows.checked = settings.arrows; }
    if (dom.optCoords) { dom.optCoords.checked = settings.coords; }
    if (dom.optHaptics) { dom.optHaptics.checked = settings.haptics; }
    if (dom.optSound) { dom.optSound.checked = settings.sound; }
    if (dom.optAnim) { dom.optAnim.checked = settings.anim; }
    if (dom.boardThemes) {
      $$('.theme-swatch', dom.boardThemes).forEach(function (sw) {
        sw.classList.toggle('is-active', sw.dataset.theme === settings.board);
      });
    }
    if (dom.segLevel) {
      $$('.seg', dom.segLevel).forEach(function (b) {
        b.classList.toggle('is-active', b.dataset.level === settings.level);
      });
    }
    applyPieceSet(settings.pieces || 'maestro');
    if (state.game) { renderCoords(); renderBoard(); }
    updateEvalBar();
  }

  function bindSettings() {
    function bindToggle(el, key) {
      on(el, 'change', function () {
        settings[key] = !!el.checked;
        saveStore();
        if (key === 'coords') { renderCoords(); }
        if (key === 'evalBar') { updateEvalBar(); }
        if (key === 'arrows') { renderBoard(); }
      });
    }
    bindToggle(dom.optEvalBar, 'evalBar');
    bindToggle(dom.optArrows, 'arrows');
    bindToggle(dom.optCoords, 'coords');
    bindToggle(dom.optHaptics, 'haptics');
    bindToggle(dom.optSound, 'sound');
    bindToggle(dom.optAnim, 'anim');

    if (dom.boardThemes) {
      dom.boardThemes.addEventListener('click', function (e) {
        var sw = e.target.closest ? e.target.closest('.theme-swatch') : null;
        if (!sw) { return; }
        settings.board = sw.dataset.theme;
        saveStore();
        applySettings();
        haptic('select');
      });
    }

    if (dom.pieceSetsPicker) {
      dom.pieceSetsPicker.addEventListener('click', function (e) {
        var btn = e.target.closest ? e.target.closest('.piece-set') : null;
        if (!btn) { return; }
        settings.pieces = btn.dataset.set;
        saveStore();
        applyPieceSet(settings.pieces);
        haptic('select');
      });
    }

    if (dom.segLevel) {
      dom.segLevel.addEventListener('click', function (e) {
        var btn = e.target.closest ? e.target.closest('.seg') : null;
        if (!btn) { return; }
        settings.level = btn.dataset.level;
        saveStore();
        applySettings();
        toast('Строгость тренера: ' + btn.textContent.trim());
      });
    }

    if (dom.btnResetProgress) {
      dom.btnResetProgress.addEventListener('click', function () {
        store.progress = {};
        store.sessions = 0;
        store.accuracySum = 0;
        store.accuracyCount = 0;
        store.streakDays = 0;
        store.lastPlayedDay = '';
        store.lastOpening = '';
        saveStore();
        refreshHomeStats();
        renderOpeningsList();
        closeSheet(dom.sheetSettings);
        toast('Прогресс сброшен');
      });
    }

    $$('[data-close-sheet]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        closeSheet(btn.closest('.sheet'));
      });
    });
    on(dom.sheetBackdrop, 'click', closeAllSheets);
  }

  /* ==========================================================================
     13. СОБЫТИЯ И ЗАПУСК
     ========================================================================== */

  function bindBoardInput() {
    var container = dom.boardContainer;
    if (!container) { return; }
    container.addEventListener('pointerdown', onPointerDown, { passive: true });
    window.addEventListener('pointermove', onPointerMove, { passive: false });
    window.addEventListener('pointerup', onPointerUp, { passive: true });
    window.addEventListener('pointercancel', onPointerCancel, { passive: true });

    /* Не даём странице скроллиться, пока тащим фигуру */
    container.addEventListener('touchmove', function (e) {
      if (state.drag && state.drag.active && e.cancelable) { e.preventDefault(); }
    }, { passive: false });

    /* Клик по оверлею превращения вне карточки — отмена */
    on(dom.promoOverlay, 'click', function (e) {
      if (e.target === dom.promoOverlay) { cancelPromotion(); }
    });
  }

  function bindEvents() {
    window.showScreen = showScreen;

    on($('#cardRush'), 'click', function () { if (window.Rush) { window.Rush.open(); } });
    on($('#cardLeague'), 'click', function () { if (window.Rush) { window.Rush.league(); } });
    on($('#btnRushLeague2'), 'click', function () { if (window.Rush) { window.Rush.league(); } });

    on(dom.btnBack, 'click', function () {
      if (state.screen === 'rush' || state.screen === 'league') {
        if (window.Rush && window.Rush.leave) { window.Rush.leave(); }
        showScreen('home');
        return;
      }
      if (state.game && !state.gameOver && state.history.length) { state.gameOver = true; }
      closeAllSheets();
      showScreen('home');
      renderOpeningsList();
      refreshHomeStats();
    });

    on(dom.btnSettings, 'click', function () { openSheet(dom.sheetSettings); });

    /* Цвет */
    if (dom.segColor) {
      dom.segColor.addEventListener('click', function (e) {
        var btn = e.target.closest ? e.target.closest('.seg') : null;
        if (!btn) { return; }
        state.sideChoice = btn.dataset.color;
        $$('.seg', dom.segColor).forEach(function (b) {
          b.classList.toggle('is-active', b === btn);
        });
        state.filter = btn.dataset.color === 'random' ? 'all' : btn.dataset.color;
        $$('.chip', dom.openingFilters).forEach(function (c) {
          c.classList.toggle('is-active', c.dataset.filter === state.filter);
        });
        renderOpeningsList();
        haptic('select');
      });
    }

    /* Режим: компактный переключатель вместо двух больших карточек */
    if (dom.modeSeg) {
      dom.modeSeg.addEventListener('click', function (e) {
        var btn = e.target.closest ? e.target.closest('.seg') : null;
        if (!btn) { return; }
        state.mode = btn.dataset.mode;
        $$('.seg', dom.modeSeg).forEach(function (b) { b.classList.toggle('is-active', b === btn); });
        if (dom.modeHint) {
          dom.modeHint.textContent = state.mode === 'sparring'
            ? 'Свободная игра против тренера: движок оценивает каждый твой ход.'
            : 'Теория по базе: подсказки и план на каждый ход, движок молчит.';
        }
        haptic('select');
      });
    }

    /* Поиск */
    on(dom.openingSearch, 'input', function () {
      state.query = dom.openingSearch.value || '';
      if (dom.searchClear) { dom.searchClear.hidden = !state.query; }
      renderOpeningsList();
    });
    on(dom.searchClear, 'click', function () {
      state.query = '';
      if (dom.openingSearch) { dom.openingSearch.value = ''; }
      if (dom.searchClear) { dom.searchClear.hidden = true; }
      renderOpeningsList();
    });

    /* Фильтры */
    if (dom.openingFilters) {
      dom.openingFilters.addEventListener('click', function (e) {
        var chip = e.target.closest ? e.target.closest('.chip') : null;
        if (!chip) { return; }
        state.filter = chip.dataset.filter;
        $$('.chip', dom.openingFilters).forEach(function (c) {
          c.classList.toggle('is-active', c === chip);
        });
        renderOpeningsList();
        haptic('select');
      });
    }

    /* Выбор дебюта */
    on(dom.openingsList, 'click', function (e) {
      var chip = e.target.closest ? e.target.closest('.op-variant') : null;
      if (chip) {
        e.stopPropagation();
        startGame(chip.dataset.id);
        return;
      }
      var card = e.target.closest ? e.target.closest('.op-card') : null;
      if (!card) { return; }
      startGame(card.dataset.id);
    });

    on(dom.btnContinue, 'click', function () {
      var id = dom.btnContinue.dataset.opening || store.lastOpening;
      if (id) { startGame(id); }
    });

    on(dom.btnFirstRun, 'click', function () {
      var id = dom.btnFirstRun.dataset.id;
      if (id) { startGame(id); }
    });

    /* Навигация по ходам */
    $$('[data-nav]').forEach(function (btn) {
      btn.addEventListener('click', function () { handleNav(btn.dataset.nav); });
    });

    on(dom.btnHint, 'click', showHint);
    on(dom.btnFlip, 'click', function () {
      state.flipped = !state.flipped;
      buildBoard();
      renderBoard();
      haptic('select');
    });
    on(dom.btnResign, 'click', function () {
      if (!state.game || state.gameOver) { toast('Партия уже завершена'); return; }
      finishGame('resign');
    });

    /* «Подробнее» в панели тренера: короткая идея остаётся, по тапу
       раскрывается полный разбор с ловушками. */
    on(dom.coachMore, 'click', function () {
      if (state.coachFull && dom.coachText) {
        var open = dom.coachPanel.classList.contains('is-open');
        dom.coachText.textContent = open ? (state.coachShort || dom.coachText.textContent) : state.coachFull;
        dom.coachPanel.classList.toggle('is-open', !open);
        haptic('select');
        return;
      }
      if (dom.coachPanel) { dom.coachPanel.classList.toggle('is-open'); }
    });

    if (dom.btnDrill) {
      on(dom.btnDrill, 'click', function () {
        if (state.drill) { exitDrill(); } else { startDrill(); }
        haptic('select');
      });
    }
    if (dom.btnUndo) {
      on(dom.btnUndo, 'click', function () {
        if (dom.btnUndo.disabled) { return; }
        undoLastPlayerMove();
      });
    }
    if (dom.btnDrillHint) { on(dom.btnDrillHint, 'click', drillHint); }
    if (dom.btnDrillBranch) { on(dom.btnDrillBranch, 'click', startBranchDrill); }
    if (dom.btnDrillExit) { on(dom.btnDrillExit, 'click', function () { exitDrill(); }); }

    on(dom.gameTabs, 'click', function (e) {
      var tab = e.target.closest ? e.target.closest('.tab') : null;
      if (!tab) { return; }
      switchTab(tab.dataset.tab);
      haptic('select');
    });

    on(dom.treeRoot, 'click', function (e) {
      var node = e.target.closest ? e.target.closest('.tree-node') : null;
      if (!node) { return; }
      gotoBookPly(parseInt(node.dataset.ply, 10));
    });

    on(dom.btnCopyPgn, 'click', copyPgn);

    on(dom.btnRematch, 'click', function () {
      closeSheet(dom.sheetGameOver);
      if (state.opening) { startGame(state.opening.id, true); }
    });
    on(dom.btnToHome, 'click', function () {
      closeSheet(dom.sheetGameOver);
      showScreen('home');
      renderOpeningsList();
      refreshHomeStats();
    });

    $$('.promo-choice', dom.promoChoicesSheet).forEach(function (btn) {
      btn.addEventListener('click', function () {
        var pending = state.pendingPromotion;
        state.pendingPromotion = null;
        closeSheet(dom.sheetPromo);
        if (pending) { attemptMove(pending.from, pending.to, btn.dataset.promotion); }
      });
    });

    window.addEventListener('resize', function () {
      if (state.screen === 'game') { renderBoard(); fitBoard(); }
    });
    window.addEventListener('orientationchange', function () {
      setTimeout(fitBoard, 180);
    });
    document.addEventListener('visibilitychange', saveStore);
    window.addEventListener('pagehide', saveStore);
  }

  function init() {
    cacheDom();
    loadStore();

    settings = Object.assign({}, DEFAULT_SETTINGS, store.settings || {});
    if (!ChessCtor) {
      ChessCtor = window.Chess;
    }
    if (!ChessCtor) {
      toast('Не загрузилась библиотека правил — проверь подключение chess.js');
      return;
    }

    tgInit();
    applySettings();

    buildBoard();
    renderCoords();
    refreshHomeStats();
    renderOpeningsList();
    showScreen('home');
    setCoachNeutral('Готов к работе', 'Выбери дебют и цвет — тренер разберёт каждый твой ход.', []);

    bindEvents();
    bindSettings();
    bindBoardInput();
    updateNavButtons();

    document.addEventListener('gesturestart', function (e) { e.preventDefault(); });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();

