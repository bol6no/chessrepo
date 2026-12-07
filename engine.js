/* ============================================================================
   engine.js — шахматный движок оценки и разбора для Chess Trainer
   ----------------------------------------------------------------------------
   Работает поверх chess.js (глобал Chess, версия 0.10.x).

   Что внутри:
     01. Константы, стоимость фигур, Piece-Square Tables
     02. Разбор FEN в собственное представление (быстро, без chess.js)
     03. Статическая оценка: материал + PST + структура пешек + развитие,
         рокировка, открытые линии, штраф за ранний выход ферзя
     04. Атаки и «висящие» фигуры (для объяснений и для тактики)
     05. Поиск: negamax + alpha-beta, сортировка ходов (MVV-LVA, шахи,
         превращения), quiescence search по взятиям, iterative deepening
         с лимитом по времени и по узлам
     06. Классификация ходов по centipawn loss (как Game Review)
     07. Человеческие объяснения: что именно испортил или улучшил ход
     08. Публичный API: Engine.search / reviewMove / explain / evaluate ...

   Все оценки наружу отдаются в сантипешках ОТ БЕЛЫХ (положительно = лучше
   белым), кроме мест, где явно сказано «от играющего».
   ========================================================================== */
(function (global) {
  'use strict';

  /* Быстрый поиск (searcher.js) — своя генерация ходов вместо chess.js:
     chess.js 0.10 отдаёт ~1 мс на узел, из-за чего поиск не успевал
     уйти глубже одного полухода. */
  var Fast = (typeof global.TempoSearcher !== 'undefined')
    ? global.TempoSearcher
    : (typeof require === 'function' ? require('./searcher.js') : null);

  /* ==========================================================================
     01. КОНСТАНТЫ
     ========================================================================== */

  var MATE_SCORE = 90000;      /* база для матовых оценок              */
  var MATE_BOUND = 80000;      /* всё, что выше — мат, а не сантипешки */
  var INF = 1000000;
  var START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

  /* Стоимость фигур в сантипешках (ферзь = 9 пешек и т.д.) */
  var VALUE = { p: 100, n: 320, b: 330, r: 500, q: 900, k: 0 };

  /* Русские названия для объяснений */
  var PIECE_RU = {
    p: 'пешку', n: 'коня', b: 'слона', r: 'ладью', q: 'ферзя', k: 'короля'
  };
  var PIECE_RU_NOM = {
    p: 'пешка', n: 'конь', b: 'слон', r: 'ладья', q: 'ферзь', k: 'король'
  };

  /*
     Piece-Square Tables. Индексация: 0 = a8, 7 = h8, 56 = a1, 63 = h1 —
     то есть таблицы записаны так, как их видно на экране за белых.
     Для чёрных индекс зеркалится по вертикали.
  */
  var PST = {
    p: [
       0,  0,  0,  0,  0,  0,  0,  0,
      50, 50, 50, 50, 50, 50, 50, 50,
      10, 10, 20, 30, 30, 20, 10, 10,
       5,  5, 10, 25, 25, 10,  5,  5,
       0,  0,  0, 20, 20,  0,  0,  0,
       5, -5,-10,  0,  0,-10, -5,  5,
       5, 10, 10,-20,-20, 10, 10,  5,
       0,  0,  0,  0,  0,  0,  0,  0
    ],
    n: [
     -50,-40,-30,-30,-30,-30,-40,-50,
     -40,-20,  0,  0,  0,  0,-20,-40,
     -30,  0, 10, 15, 15, 10,  0,-30,
     -30,  5, 15, 20, 20, 15,  5,-30,
     -30,  0, 15, 20, 20, 15,  0,-30,
     -30,  5, 10, 15, 15, 10,  5,-30,
     -40,-20,  0,  5,  5,  0,-20,-40,
     -50,-40,-30,-30,-30,-30,-40,-50
    ],
    b: [
     -20,-10,-10,-10,-10,-10,-10,-20,
     -10,  0,  0,  0,  0,  0,  0,-10,
     -10,  0,  5, 10, 10,  5,  0,-10,
     -10,  5,  5, 10, 10,  5,  5,-10,
     -10,  0, 10, 10, 10, 10,  0,-10,
     -10, 10, 10, 10, 10, 10, 10,-10,
     -10,  5,  0,  0,  0,  0,  5,-10,
     -20,-10,-10,-10,-10,-10,-10,-20
    ],
    r: [
       0,  0,  0,  0,  0,  0,  0,  0,
       5, 10, 10, 10, 10, 10, 10,  5,
      -5,  0,  0,  0,  0,  0,  0, -5,
      -5,  0,  0,  0,  0,  0,  0, -5,
      -5,  0,  0,  0,  0,  0,  0, -5,
      -5,  0,  0,  0,  0,  0,  0, -5,
      -5,  0,  0,  0,  0,  0,  0, -5,
       0,  0,  0,  5,  5,  0,  0,  0
    ],
    q: [
     -20,-10,-10, -5, -5,-10,-10,-20,
     -10,  0,  0,  0,  0,  0,  0,-10,
     -10,  0,  5,  5,  5,  5,  0,-10,
      -5,  0,  5,  5,  5,  5,  0, -5,
       0,  0,  5,  5,  5,  5,  0, -5,
     -10,  5,  5,  5,  5,  5,  0,-10,
     -10,  0,  5,  0,  0,  0,  0,-10,
     -20,-10,-10, -5, -5,-10,-10,-20
    ],
    k: [
     -30,-40,-40,-50,-50,-40,-40,-30,
     -30,-40,-40,-50,-50,-40,-40,-30,
     -30,-40,-40,-50,-50,-40,-40,-30,
     -30,-40,-40,-50,-50,-40,-40,-30,
     -20,-30,-30,-40,-40,-30,-30,-20,
     -10,-20,-20,-20,-20,-20,-20,-10,
      20, 20,  0,  0,  0,  0, 20, 20,
      20, 30, 10,  0,  0, 10, 30, 20
    ],
    kEnd: [
     -50,-40,-30,-20,-20,-30,-40,-50,
     -30,-20,-10,  0,  0,-10,-20,-30,
     -30,-10, 20, 30, 30, 20,-10,-30,
     -30,-10, 30, 40, 40, 30,-10,-30,
     -30,-10, 30, 40, 40, 30,-10,-30,
     -30,-10, 20, 30, 30, 20,-10,-30,
     -30,-30,  0,  0,  0,  0,-30,-30,
     -50,-30,-30,-30,-30,-30,-30,-50
    ]
  };

  /* Порог потери для классификации, в сантипешках */
  /* Пороги потери в сантипешках. Подняты относительно «книжных» значений:
     движок считает на малой глубине, и нормальные развивающие ходы дают
     30-70 сп «потери» относительно первого выбора. Иначе каждый второй
     ход помечался бы неточностью. */
  var THRESHOLDS = {
    easy:   { good: 100, inaccuracy: 200, mistake: 400 },
    normal: { good: 70,  inaccuracy: 150, mistake: 320 },
    hard:   { good: 45,  inaccuracy: 105, mistake: 240 }
  };

  var CLASSIFICATION_RU = {
    brilliant:  'Блестящий ход',
    great:      'Отличный ход',
    best:       'Лучший ход',
    book:       'Теория',
    good:       'Хороший ход',
    inaccuracy: 'Неточность',
    mistake:    'Ошибка',
    blunder:    'Зевок'
  };

  var CLASSIFICATION_SIGN = {
    brilliant: '!!', great: '!', best: '★', book: '§',
    good: '✓', inaccuracy: '?!', mistake: '?', blunder: '??',
    deviation: '✕'
  };

  var strictness = 'normal';

  /* ==========================================================================
     02. РАЗБОР FEN
     ========================================================================== */

  /*
     Возвращает { board, turn, castling, ep, halfmove, fullmove }
     board — массив 64, index 0 = a8 ... 63 = h1, значения вида 'P', 'n', null
  */
  function parseFen(fen) {
    var parts = String(fen || START_FEN).trim().split(/\s+/);
    var rows = (parts[0] || '').split('/');
    var board = new Array(64);
    var i = 0;
    for (var r = 0; r < 8; r++) {
      var row = rows[r] || '8';
      for (var c = 0; c < row.length; c++) {
        var ch = row.charAt(c);
        if (ch >= '1' && ch <= '8') {
          var n = parseInt(ch, 10);
          for (var k = 0; k < n; k++) { board[i++] = null; }
        } else {
          board[i++] = ch;
        }
      }
    }
    while (i < 64) { board[i++] = null; }
    return {
      board: board,
      turn: parts[1] === 'b' ? 'b' : 'w',
      castling: parts[2] || '-',
      ep: parts[3] || '-',
      halfmove: parseInt(parts[4] || '0', 10) || 0,
      fullmove: parseInt(parts[5] || '1', 10) || 1
    };
  }

  /* Индекс поля по имени: 'e4' -> 36 */
  function squareIndex(sq) {
    if (typeof sq !== 'string' || sq.length < 2) { return -1; }
    var file = sq.charCodeAt(0) - 97;          /* a..h -> 0..7 */
    var rank = parseInt(sq.charAt(1), 10);     /* 1..8        */
    if (file < 0 || file > 7 || rank < 1 || rank > 8) { return -1; }
    return (8 - rank) * 8 + file;
  }

  function indexToSquare(idx) {
    var file = 'abcdefgh'.charAt(idx % 8);
    var rank = 8 - Math.floor(idx / 8);
    return file + rank;
  }

  function isWhitePiece(ch) { return ch && ch === ch.toUpperCase() && ch.toLowerCase() !== ch; }
  function isBlackPiece(ch) { return ch && ch === ch.toLowerCase() && ch.toUpperCase() !== ch; }
  function pieceType(ch) { return ch ? ch.toLowerCase() : ''; }

  /* ==========================================================================
     03. СТАТИЧЕСКАЯ ОЦЕНКА
     ========================================================================== */

  function clamp01(v) {
    if (v < 0) { return 0; }
    if (v > 1) { return 1; }
    return v;
  }

  function pstValue(type, color, idx) {
    var table = PST[type];
    if (!table) { return 0; }
    if (color === 'w') { return table[idx]; }
    /* зеркалим по вертикали: a8 -> a1 */
    var file = idx % 8;
    var rank = Math.floor(idx / 8);
    return table[(7 - rank) * 8 + file];
  }

  /*
     Основная оценка. Возвращает сантипешки ОТ БЕЛЫХ.
     pos — результат parseFen.
  */
  function evaluateBoard(pos) {
    var board = pos.board;
    var score = 0;
    var bishops = { w: 0, b: 0 };
    var pawnFiles = { w: [0, 0, 0, 0, 0, 0, 0, 0], b: [0, 0, 0, 0, 0, 0, 0, 0] };
    var rooks = [], queens = 0, heavyMaterial = 0;
    var minorDeveloped = { w: 0, b: 0 };
    var kingIdx = { w: -1, b: -1 };
    var materialScore = 0;
    var nonPawnMaterial = 0;

    for (var i = 0; i < 64; i++) {
      var ch = board[i];
      if (!ch) { continue; }
      var color = isWhitePiece(ch) ? 'w' : 'b';
      var type = pieceType(ch);
      var sign = color === 'w' ? 1 : -1;

      score += sign * VALUE[type];
      materialScore += sign * VALUE[type];
      if (type === 'n' || type === 'b') { nonPawnMaterial += VALUE[type]; }
      else if (type === 'r' || type === 'q') { nonPawnMaterial += VALUE[type]; }
      if (type === 'p') {
        score += sign * pstValue('p', color, i);
        pawnFiles[color][i % 8]++;
      } else if (type === 'n' || type === 'b') {
        score += sign * pstValue(type, color, i);
        if (type === 'b') { bishops[color]++; }
        var homeIdx = squareIndex(color === 'w' ? 'b1' : 'b8');
        var homeG = squareIndex(color === 'w' ? 'g1' : 'g8');
        var homeC = squareIndex(color === 'w' ? 'c1' : 'c8');
        var homeF = squareIndex(color === 'w' ? 'f1' : 'f8');
        if (i !== homeIdx && i !== homeG && i !== homeC && i !== homeF) {
          minorDeveloped[color]++;
        }
      } else if (type === 'r') {
        score += sign * pstValue('r', color, i);
        rooks.push({ idx: i, color: color });
      } else if (type === 'q') {
        score += sign * pstValue('q', color, i);
        queens++;
      } else if (type === 'k') {
        kingIdx[color] = i;
      }
      if (type === 'q' || type === 'r') { heavyMaterial += VALUE[type]; }
    }

    var endgame = heavyMaterial <= 1300 || queens === 0;

    /* Короли: в эндшпиле другая таблица */
    if (kingIdx.w >= 0) { score += pstValue(endgame ? 'kEnd' : 'k', 'w', kingIdx.w); }
    if (kingIdx.b >= 0) { score -= pstValue(endgame ? 'kEnd' : 'k', 'b', kingIdx.b); }

    /* Пара слонов */
    if (bishops.w >= 2) { score += 32; }
    if (bishops.b >= 2) { score -= 32; }

    /* Развитие лёгких фигур в дебюте */
    if (!endgame) {
      score += minorDeveloped.w * 8;
      score -= minorDeveloped.b * 8;
    }

    /* Пешечная структура: сдвоенные и изолированные пешки */
    for (var f = 0; f < 8; f++) {
      var wp = pawnFiles.w[f], bp = pawnFiles.b[f];
      if (wp > 1) { score -= 14 * (wp - 1); }
      if (bp > 1) { score += 14 * (bp - 1); }
      var wLeft = f > 0 ? pawnFiles.w[f - 1] : 0;
      var wRight = f < 7 ? pawnFiles.w[f + 1] : 0;
      var bLeft = f > 0 ? pawnFiles.b[f - 1] : 0;
      var bRight = f < 7 ? pawnFiles.b[f + 1] : 0;
      if (wp === 1 && wLeft === 0 && wRight === 0) { score -= 16; }
      if (bp === 1 && bLeft === 0 && bRight === 0) { score += 16; }
    }

    /* Ладьи на открытых и полуоткрытых линиях */
    for (var r2 = 0; r2 < rooks.length; r2++) {
      var rk = rooks[r2];
      var file = rk.idx % 8;
      var own = pawnFiles[rk.color][file];
      var opp = pawnFiles[rk.color === 'w' ? 'b' : 'w'][file];
      if (own === 0 && opp === 0) { score += rk.color === 'w' ? 22 : -22; }
      else if (own === 0) { score += rk.color === 'w' ? 11 : -11; }
    }

    /* Рокировка: король на g1/c1 (или g8/c8) */
    var wKing = kingIdx.w, bKing = kingIdx.b;
    if (wKing === squareIndex('g1') || wKing === squareIndex('c1')) { score += endgame ? 8 : 26; }
    if (bKing === squareIndex('g8') || bKing === squareIndex('c8')) { score -= endgame ? 8 : 26; }

    /* Король в центре без рокировки — штраф */
    if (!endgame) {
      var wCenterKing = (wKing === squareIndex('e1') || wKing === squareIndex('d1') || wKing === squareIndex('f1'));
      var bCenterKing = (bKing === squareIndex('e8') || bKing === squareIndex('d8') || bKing === squareIndex('f8'));
      if (wCenterKing && pos.castling.indexOf('K') < 0 && pos.castling.indexOf('Q') < 0) { score -= 18; }
      if (bCenterKing && pos.castling.indexOf('k') < 0 && pos.castling.indexOf('q') < 0) { score += 18; }
    }

    /* Ранний выход ферзя */
    if (!endgame) {
      var wQueenOut = false, bQueenOut = false;
      for (var q2 = 0; q2 < 64; q2++) {
        var qc = board[q2];
        if (!qc) { continue; }
        if (qc === 'Q' && q2 !== squareIndex('d1')) { wQueenOut = true; }
        if (qc === 'q' && q2 !== squareIndex('d8')) { bQueenOut = true; }
      }
      if (wQueenOut && minorDeveloped.w < 3) { score -= 18; }
      if (bQueenOut && minorDeveloped.b < 3) { score += 18; }
    }

    /* Центр: явный бонус за пешки и фигуры на центральных полях */
    var centerSquares = ['d4', 'e4', 'd5', 'e5'];
    for (var cs = 0; cs < centerSquares.length; cs++) {
      var ci = squareIndex(centerSquares[cs]);
      var cp = board[ci];
      if (!cp) { continue; }
      var cColor = isWhitePiece(cp) ? 'w' : 'b';
      var cType = pieceType(cp);
      var bonus = cType === 'p' ? 8 : 4;
      score += (cColor === 'w' ? bonus : -bonus);
    }

    /* ---------- ЭНДШПИЛЬ ----------
       Раньше здесь был только материал + миттельшпильные PST, поэтому в
       окончаниях движок «не понимал» ни активного короля, ни проходных пешек.
       Отсюда жалобы на слабую игру в конце партии. */
    var piecesLeft = 0;
    for (var pl = 0; pl < 64; pl++) {
      var plc = board[pl];
      if (plc && pieceType(plc) !== 'p' && pieceType(plc) !== 'k') { piecesLeft++; }
    }
    if (piecesLeft <= 6) {
      var centerIdx = [27, 28, 35, 36];
      /* Король в центре в эндшпиле — сила, а не слабость */
      for (var ck = 0; ck < 2; ck++) {
        var kColor = ck === 0 ? 'w' : 'b';
        var kIdx = kingIdx[kColor];
        if (kIdx < 0) { continue; }
        var kSign = kColor === 'w' ? 1 : -1;
        var kf = kIdx % 8, kr = Math.floor(kIdx / 8);
        var distToCenter = Math.abs(3.5 - kf) + Math.abs(3.5 - kr);
        score += kSign * Math.round((7 - distToCenter * 2) * 4);
        for (var ci2 = 0; ci2 < centerIdx.length; ci2++) {
          if (kIdx === centerIdx[ci2]) { score += kSign * 12; }
        }
      }

      /* Проходные пешки: чем ближе к превращению, тем дороже */
      for (var pp = 0; pp < 64; pp++) {
        var pawn = board[pp];
        if (!pawn || pieceType(pawn) !== 'p') { continue; }
        var isW = isWhitePiece(pawn);
        var pf = pp % 8, pr = Math.floor(pp / 8);      /* pr 0 = 8-я горизонталь */
        var blockedOrBehind = false;
        for (var af = Math.max(0, pf - 1); af <= Math.min(7, pf + 1); af++) {
          for (var k2 = 0; k2 < 8; k2++) {
            var sq2 = k2 * 8 + af;
            if (isW ? (k2 < pr) : (k2 > pr)) { continue; }
            var blocker = board[sq2];
            if (blocker && pieceType(blocker) === 'p' && isWhitePiece(blocker) !== isW) {
              blockedOrBehind = true;
            }
          }
        }
        if (blockedOrBehind) { continue; }
        var avan = isW ? (6 - pr) : (pr - 1);           /* пройдено клеток */
        var bonusByRank = [0, 8, 16, 32, 56, 96, 150];
        score += (isW ? 1 : -1) * (bonusByRank[Math.max(0, Math.min(6, avan))] || 0);
      }

      /* Мат одинокому королю: загоняем его к краю и подводим своего короля */
      var wPieces = 0, bPieces = 0;
      for (var q3 = 0; q3 < 64; q3++) {
        var qc3 = board[q3];
        if (!qc3) { continue; }
        var qt = pieceType(qc3);
        if (qt === 'k' || qt === 'p') { continue; }
        if (isWhitePiece(qc3)) { wPieces++; } else { bPieces++; }
      }
      if (wPieces >= 1 && bPieces === 0) {
        var bk = kingIdx.b, wk = kingIdx.w;
        if (bk >= 0 && wk >= 0) {
          var bf2 = bk % 8, br2 = Math.floor(bk / 8);
          var edge = Math.min(bf2, 7 - bf2, br2, 7 - br2);
          score += (3 - edge) * 12;
          var dist = Math.abs(bf2 - (wk % 8)) + Math.abs(br2 - Math.floor(wk / 8));
          score += (14 - dist) * 6;

        }
      } else if (bPieces >= 1 && wPieces === 0) {
        var wk2 = kingIdx.w, bk2 = kingIdx.b;
        if (wk2 >= 0 && bk2 >= 0) {
          var wf2 = wk2 % 8, wr2 = Math.floor(wk2 / 8);
          var edge2 = Math.min(wf2, 7 - wf2, wr2, 7 - wr2);
          score -= (3 - edge2) * 12;
          var dist2 = Math.abs(wf2 - (bk2 % 8)) + Math.abs(wr2 - Math.floor(bk2 / 8));
          score -= (14 - dist2) * 6;
        }
      }
    }

    /* Дебют: позиционные бонусы (PST, центр, развитие) весят меньше.
       Без этого ровная позиция Пирца показывала +1.5 белым. */
    var openingPhase = clamp01(nonPawnMaterial / 6400);
    /* В эндшпиле позиционные термины наоборот важнее материала, поэтому
       коэффициент не опускаем ниже 1: король и проходные решают партию. */
    var positionalFactor = piecesLeft <= 6 ? 1 : (0.55 + 0.45 * (1 - openingPhase));
    var positional = score - materialScore;
    score = materialScore + positional * positionalFactor;

    /* Темп: право хода стоит примерно 10 сантипешек */
    score += pos.turn === 'w' ? 10 : -10;

    return Math.round(score);
  }

  /* Кэш статической оценки: в поиске одни и те же FEN повторяются часто */
  var evalCache = new Map();
  var EVAL_CACHE_LIMIT = 24000;

  /* Оценка прямо с объекта партии: без сборки FEN-строки и повторного разбора.
     Это была главная причина тормозов: quiescence на каждом узле звал
     game.fen() и parseFen, из-за чего первый же проход не укладывался в лимит
     времени и тренер играл на глубине 1 — то есть без просмотра ответа. */
  var fastBoardBuf = new Array(64);
  function evaluateGame(game) {
    var matrix = game.board();
    var i = 0;
    for (var r = 0; r < 8; r++) {
      var row = matrix[r];
      for (var c = 0; c < 8; c++) {
        var cell = row[c];
        if (!cell) { fastBoardBuf[i++] = null; }
        else { fastBoardBuf[i++] = cell.color === 'w' ? String(cell.type).toUpperCase() : String(cell.type).toLowerCase(); }
      }
    }
    /* Права на рокировку chess.js держит в замыкании и наружу не отдаёт,
       поэтому выводим их по доске: король дома + ладья в углу. */
    var rights = '';
    if (fastBoardBuf[56] === 'R') { rights += 'Q'; }
    if (fastBoardBuf[63] === 'R') { rights += 'K'; }
    if (fastBoardBuf[0] === 'r') { rights += 'q'; }
    if (fastBoardBuf[7] === 'r') { rights += 'k'; }
    return evaluateBoard({ board: fastBoardBuf, castling: rights, turn: game.turn() });
  }

  function evaluateFen(fen) {
    var cached = evalCache.get(fen);
    if (cached !== undefined) { return cached; }
    var value = evaluateBoard(parseFen(fen));
    if (evalCache.size > EVAL_CACHE_LIMIT) { evalCache.clear(); }
    evalCache.set(fen, value);
    return value;
  }

  function evaluate(fen) {
    return evaluateFen(fen);
  }

  function clearEvalCache() { evalCache.clear(); }

  /* ==========================================================================
     04. АТАКИ И ВИСЯЩИЕ ФИГУРЫ
     ========================================================================== */

  /*
     Атаковано ли поле idx фигурами цвета byColor (без учёта шахов королю).
     Реализовано обходом лучей и прыжков — не зависит от версии chess.js.
  */
  function isAttacked(board, idx, byColor) {
    if (idx < 0) { return false; }
    var file = idx % 8;
    var rank = Math.floor(idx / 8);
    var isOwn = byColor === 'w' ? isWhitePiece : isBlackPiece;
    var i, f, r, ch;

    /* Пешки: белые бьют вверх (в сторону меньшего индекса) */
    var pawnRow = byColor === 'w' ? rank + 1 : rank - 1;
    var pawn = byColor === 'w' ? 'P' : 'p';
    if (pawnRow >= 0 && pawnRow < 8) {
      if (file > 0 && board[pawnRow * 8 + file - 1] === pawn) { return true; }
      if (file < 7 && board[pawnRow * 8 + file + 1] === pawn) { return true; }
    }

    /* Кони */
    var knightJumps = [[-2, -1], [-2, 1], [-1, -2], [-1, 2], [1, -2], [1, 2], [2, -1], [2, 1]];
    for (i = 0; i < knightJumps.length; i++) {
      r = rank + knightJumps[i][0];
      f = file + knightJumps[i][1];
      if (r >= 0 && r < 8 && f >= 0 && f < 8) {
        ch = board[r * 8 + f];
        if (ch && isOwn(ch) && pieceType(ch) === 'n') { return true; }
      }
    }

    /* Король */
    for (r = -1; r <= 1; r++) {
      for (f = -1; f <= 1; f++) {
        if (!r && !f) { continue; }
        var kr = rank + r, kf = file + f;
        if (kr >= 0 && kr < 8 && kf >= 0 && kf < 8) {
          ch = board[kr * 8 + kf];
          if (ch && isOwn(ch) && pieceType(ch) === 'k') { return true; }
        }
      }
    }

    /* Ладьи и ферзи по вертикали/горизонтали */
    var ortho = [[-1, 0], [1, 0], [0, -1], [0, 1]];
    for (i = 0; i < ortho.length; i++) {
      r = rank + ortho[i][0];
      f = file + ortho[i][1];
      while (r >= 0 && r < 8 && f >= 0 && f < 8) {
        ch = board[r * 8 + f];
        if (ch) {
          if (isOwn(ch) && (pieceType(ch) === 'r' || pieceType(ch) === 'q')) { return true; }
          break;
        }
        r += ortho[i][0];
        f += ortho[i][1];
      }
    }

    /* Слоны и ферзи по диагоналям */
    var diag = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
    for (i = 0; i < diag.length; i++) {
      r = rank + diag[i][0];
      f = file + diag[i][1];
      while (r >= 0 && r < 8 && f >= 0 && f < 8) {
        ch = board[r * 8 + f];
        if (ch) {
          if (isOwn(ch) && (pieceType(ch) === 'b' || pieceType(ch) === 'q')) { return true; }
          break;
        }
        r += diag[i][0];
        f += diag[i][1];
      }
    }

    return false;
  }

  /*
     Список своих фигур (кроме короля и пешек), которые стоят под боем
     и при этом никем не защищены. Используется в объяснениях.
  */
  function hangingPieces(fen, color) {
    var pos = parseFen(fen);
    var board = pos.board;
    var enemy = color === 'w' ? 'b' : 'w';
    var result = [];
    for (var i = 0; i < 64; i++) {
      var ch = board[i];
      if (!ch) { continue; }
      var c = isWhitePiece(ch) ? 'w' : 'b';
      if (c !== color) { continue; }
      var t = pieceType(ch);
      if (t === 'k') { continue; }
      if (!isAttacked(board, i, enemy)) { continue; }
      if (isAttacked(board, i, color)) { continue; }
      result.push({ square: indexToSquare(i), type: t, value: VALUE[t] });
    }
    return result;
  }

  /* Материальный перевес в сантипешках (положительный = белым лучше) */
  function materialBalance(fen) {
    var pos = parseFen(fen);
    var sum = 0;
    for (var i = 0; i < 64; i++) {
      var ch = pos.board[i];
      if (!ch) { continue; }
      var t = pieceType(ch);
      if (t === 'k') { continue; }
      sum += (isWhitePiece(ch) ? 1 : -1) * VALUE[t];
    }
    return sum;
  }

  /* Материал одной стороны в сантипешках (для обнаружения жертв) */
  function sideMaterial(fen, color) {
    var pos = parseFen(fen);
    var sum = 0;
    for (var i = 0; i < 64; i++) {
      var ch = pos.board[i];
      if (!ch) { continue; }
      var c = isWhitePiece(ch) ? 'w' : 'b';
      if (c !== color) { continue; }
      var t = pieceType(ch);
      if (t === 'k') { continue; }
      sum += VALUE[t];
    }
    return sum;
  }

  /* ==========================================================================
     05. ПОИСК
     ========================================================================== */

  var ChessCtor = null;
  function getChess() {
    if (ChessCtor) { return ChessCtor; }
    if (global.Chess) { ChessCtor = global.Chess; return ChessCtor; }
    try {
      if (typeof require === 'function') {
        ChessCtor = require('chess.js').Chess;
        return ChessCtor;
      }
    } catch (e) { /* chess.js не подключён — движок работать не сможет */ }
    throw new Error('engine.js: chess.js не найден (нужен глобальный объект Chess)');
  }

  function newGame(fen) {
    var C = getChess();
    return new Chess(fen || undefined);
  }

  function nowMs() {
    if (typeof performance !== 'undefined' && performance.now) { return performance.now(); }
    return Date.now();
  }

  /* Узлы и время текущего поиска */
  var searchState = {
    nodes: 0,
    startTime: 0,
    timeLimit: 0,
    nodeLimit: 0,
    aborted: false
  };

  function resetSearchState(timeLimit, nodeLimit) {
    searchState.nodes = 0;
    searchState.startTime = nowMs();
    searchState.timeLimit = timeLimit || 600;
    searchState.nodeLimit = nodeLimit || 90000;
    searchState.aborted = false;
  }

  function shouldStop() {
    if (searchState.aborted) { return true; }
    if (searchState.nodes >= searchState.nodeLimit) { searchState.aborted = true; return true; }
    /* проверяем время не на каждом узле — так быстрее */
    if ((searchState.nodes & 511) === 0 && nowMs() - searchState.startTime > searchState.timeLimit) {
      searchState.aborted = true;
      return true;
    }
    return false;
  }

  /*
     Сортировка ходов: сначала взятия по MVV-LVA, потом превращения,
     потом шахи, потом обычные ходы. Именно она обеспечивает
     работоспособность alpha-beta на глубине 3–4.
  */
  function scoreMoveForOrdering(move) {
    var s = 0;
    if (move.captured) {
      var victim = VALUE[pieceType(move.captured)] || 0;
      var attacker = VALUE[pieceType(move.piece)] || 0;
      s += 10000 + victim * 10 - attacker;
    }
    if (move.promotion) {
      s += 8000 + (VALUE[pieceType(move.promotion)] || 0);
    }
    if (move.san) {
      if (move.san.indexOf('+') >= 0) { s += 500; }
      if (move.san.indexOf('#') >= 0) { s += 5000; }
    }
    if (move.flags && (move.flags.indexOf('k') >= 0 || move.flags.indexOf('q') >= 0)) { s += 60; }
    return s;
  }

  function orderMoves(moves) {
    for (var i = 0; i < moves.length; i++) {
      moves[i].__order = scoreMoveForOrdering(moves[i]);
    }
    moves.sort(function (a, b) { return b.__order - a.__order; });
    return moves;
  }

  function isCapture(move) {
    return !!(move.captured || (move.flags && move.flags.indexOf('e') >= 0));
  }

  /*
     Quiescence search: доигрываем только взятия (и превращения),
     чтобы движок не «зевал» тактику в один-два хода и не показывал
     +0.3, когда на доске висит ферзь.
  */
  function quiescence(game, alpha, beta, ply, depthLeft) {
    searchState.nodes++;
    if (shouldStop()) { return 0; }

    var standPat = evaluateGame(game);
    var sign = game.turn() === 'w' ? 1 : -1;
    var staticScore = standPat * sign;

    if (staticScore >= beta) { return beta; }
    if (staticScore > alpha) { alpha = staticScore; }

    /* Ограничение глубины «тихого» доигрывания */
    if (depthLeft <= 0) { return alpha; }

    var moves = game.moves({ verbose: true });
    if (!moves.length) {
      if (game.in_check()) { return -MATE_SCORE + ply; }
      return 0;
    }

    var captures = [];
    for (var i = 0; i < moves.length; i++) {
      if (isCapture(moves[i]) || moves[i].promotion) { captures.push(moves[i]); }
    }
    if (!captures.length) { return alpha; }
    orderMoves(captures);

    for (var j = 0; j < captures.length; j++) {
      var mv = captures[j];
      /* delta pruning: взятие заведомо не спасает — не считаем */
      var gain = mv.captured ? VALUE[pieceType(mv.captured)] : 0;
      if (staticScore + gain + 200 < alpha) { continue; }

      game.move(mv);
      var score = -quiescence(game, -beta, -alpha, ply + 1, depthLeft - 1);
      game.undo();

      if (searchState.aborted) { return alpha; }
      if (score >= beta) { return beta; }
      if (score > alpha) { alpha = score; }
    }
    return alpha;
  }

  /* Negamax с alpha-beta. Возвращает оценку ОТ СТОРОНЫ, ЧЕЙ ХОД. */
  function negamax(game, depth, alpha, beta, ply) {
    searchState.nodes++;
    if (shouldStop()) { return 0; }

    if (depth <= 0) {
      return quiescence(game, alpha, beta, ply, 4);
    }

    /* Порядок важен для скорости: генерируем ходы один раз и уже по пустому
       списку понимаем мат/пат. in_checkmate() + in_threefold_repetition()
       на каждом узле были вторым по стоимости местом после fen(). */
    var moves = game.moves({ verbose: true });
    if (!moves.length) {
      return game.in_check() ? -MATE_SCORE + ply : 0;
    }
    orderMoves(moves);

    var best = -INF;
    for (var i = 0; i < moves.length; i++) {
      game.move(moves[i]);
      var score = -negamax(game, depth - 1, -beta, -alpha, ply + 1);
      game.undo();

      if (searchState.aborted) { break; }
      if (score > best) { best = score; }
      if (score > alpha) { alpha = score; }
      if (alpha >= beta) { break; }
    }
    if (best === -INF) { best = alpha; }
    return best;
  }

  /*
     Корневой поиск с iterative deepening.
     Возвращает:
       { best, scoreCp (от белых), scoreForMover, mate, depth, nodes,
         lines: [{san, scoreCp, move}] }
  */
  /* Оценка для быстрого поиска: та же самая evaluateBoard, только на массиве
     символов, который searcher.js держит переиспользуемым. */
  var fastEvalReady = false;
  function ensureFastEval() {
    if (fastEvalReady || !Fast || !Fast.setEvaluator) { return; }
    Fast.setEvaluator(function (boardChars, castlingStr, turnChar) {
      return evaluateBoard({ board: boardChars, castling: castlingStr, turn: turnChar });
    });
    fastEvalReady = true;
  }

  var PROMO_LETTER = { 2: 'n', 3: 'b', 4: 'r', 5: 'q' };

  /* SAN и объект хода для chess.js строим только на корне — это дешево
     и даёт приложению привычный формат { from, to, promotion, san }. */
  function describeRootMove(game, from, to, promo) {
    var mv = { from: from, to: to };
    if (promo) { mv.promotion = PROMO_LETTER[promo] || 'q'; }
    var san = '';
    try {
      var copy = newGame(game.fen());
      var played = copy.move(mv);
      san = played ? played.san : '';
    } catch (e) { san = ''; }
    return { from: from, to: to, promotion: mv.promotion || null, san: san };
  }

  /*
     Корневой поиск. Считает быстрый модуль (searcher.js), наружу отдаёт
     привычный формат: лучший ход в SAN, оценку от белых, варианты.
  */
  function search(fen, options) {
    options = options || {};
    var maxDepth = Math.max(1, Math.min(options.depth || 3, 6));
    var timeLimit = options.timeMs || 700;
    var nodeLimit = options.maxNodes || 120000;

    var game = newGame(fen || START_FEN);
    var turn = game.turn();

    if (game.in_checkmate()) {
      return finalizeResult({
        best: null, scoreForMover: -MATE_SCORE + 1, depth: 0, nodes: 0,
        lines: [], terminal: 'checkmate', turn: turn
      });
    }
    if (game.in_draw() || game.in_stalemate() || game.insufficient_material()) {
      return finalizeResult({
        best: null, scoreForMover: 0, depth: 0, nodes: 0,
        lines: [], terminal: 'draw', turn: turn
      });
    }

    ensureFastEval();

    /* Запасной путь: если быстрый модуль не подключён, работаем как раньше */
    if (!Fast) {
      return legacySearch(fen, options);
    }

    var pos = Fast.parseFen(game.fen());
    var searcher = new Fast.Searcher();
    var raw = searcher.search(pos, {
      depth: maxDepth,
      timeMs: timeLimit,
      maxNodes: nodeLimit
    });

    if (!raw || !raw.bestMove) {
      return finalizeResult({
        best: null, scoreForMover: 0, depth: 0, nodes: raw ? raw.nodes : 0,
        lines: [], terminal: raw && raw.terminal ? raw.terminal : 'none', turn: turn
      });
    }

    var bestFrom = Fast.idxToSq(Fast.mFrom(raw.bestMove));
    var bestTo = Fast.idxToSq(Fast.mTo(raw.bestMove));
    var bestPromo = Fast.mPromo(raw.bestMove);
    var best = describeRootMove(game, bestFrom, bestTo, bestPromo);

    /* Варианты: берём посчитанные корневые ходы, оставляя лучший первым */
    var rootScores = [];
    var sorted = (raw.rootScores || []).slice().sort(function (a, b) { return b.score - a.score; });
    var lines = [];
    for (var i = 0; i < sorted.length; i++) {
      var rs = sorted[i];
      var fromSq = Fast.idxToSq(rs.from);
      var toSq = Fast.idxToSq(rs.to);
      var promo = Fast.mPromo(rs.mv);
      var described = describeRootMove(game, fromSq, toSq, promo);
      rs.from = fromSq;
      rs.to = toSq;
      rs.promotion = described.promotion;
      rs.san = described.san;
      rootScores.push(rs);
      if (lines.length < 5) {
        lines.push({
          san: described.san,
          scoreCp: turn === 'w' ? rs.score : -rs.score,
          scoreForMover: rs.score,
          /* exact=true — значение посчитано открытым окном. У остальных это
             граница окна: на неё нельзя опираться при выборе хода. */
          exact: rs.exact === true,
          move: { from: fromSq, to: toSq, promotion: described.promotion || undefined, san: described.san }
        });
      }
    }

    return finalizeResult({
      best: best,
      scoreForMover: raw.scoreForMover,
      depth: raw.depth,
      nodes: raw.nodes,
      lines: lines,
      rootScores: rootScores,
      terminal: raw.terminal || null,
      turn: turn
    });
  }

  /* Точная оценка ОДНОГО хода (открытое окно). Нужна разбору: в корневом
     переборе оценки «не лучших» ходов — это границы окна, и потеря хода
     получалась нулевой, из-за чего зевок ферзя назывался «лучшим ходом». */
  function scoreMove(fen, move, options) {
    options = options || {};
    ensureFastEval();
    if (!Fast || !move) { return null; }
    var pos = Fast.parseFen(fen || START_FEN);
    var fromIdx = Fast.sqToIdx(move.from);
    var toIdx = Fast.sqToIdx(move.to);
    if (fromIdx < 0 || toIdx < 0) { return null; }
    var list = Fast.legalMoves(pos, false);
    var mv = 0;
    for (var i = 0; i < list.length; i++) {
      if (Fast.mFrom(list[i]) === fromIdx && Fast.mTo(list[i]) === toIdx) { mv = list[i]; break; }
    }
    if (!mv) { return null; }
    var searcher = new Fast.Searcher();
    var depth = Math.max(1, options.depth || 3);
    var res = searcher.scoreOne(pos, mv, depth, options.timeMs || 800);
    var scoreWhite = pos.turn === 1 ? res.score : -res.score;
    var mate = null;
    if (Math.abs(scoreWhite) > MATE_BOUND) {
      var plies = MATE_SCORE - Math.abs(scoreWhite);
      mate = Math.max(1, Math.ceil(plies / 2));
      if (scoreWhite < 0) { mate = -mate; }
    }
    return {
      scoreForMover: res.score,
      scoreCp: scoreWhite,
      mate: mate,
      nodes: res.nodes,
      aborted: res.aborted,
      depth: depth
    };
  }

  /* Старый поиск на chess.js — оставлен как аварийный путь */
  function legacySearch(fen, options) {
    options = options || {};
    var maxDepth = Math.max(1, Math.min(options.depth || 3, 5));
    var timeLimit = options.timeMs || 650;
    var nodeLimit = options.maxNodes || 80000;
    var game = newGame(fen || START_FEN);
    var turn = game.turn();
    resetSearchState(timeLimit, nodeLimit);
    var rootMoves = orderMoves(game.moves({ verbose: true }));
    var scored = [];
    for (var i = 0; i < rootMoves.length; i++) {
      scored.push({ move: rootMoves[i], score: -INF, order: rootMoves[i].__order });
    }
    var bestMove = rootMoves[0];
    var bestScore = -INF;
    for (var depth = 1; depth <= maxDepth; depth++) {
      var alpha = -INF;
      var depthBest = -INF;
      var depthBestMove = bestMove;
      for (var j = 0; j < scored.length; j++) {
        var entry = scored[j];
        game.move(entry.move);
        var score = -negamax(game, depth - 1, -INF, INF, 1);
        game.undo();
        if (searchState.aborted) { break; }
        entry.score = score;
        if (score > depthBest) { depthBest = score; depthBestMove = entry.move; }
        if (score > alpha) { alpha = score; }
      }
      if (searchState.aborted && depth > 1) { break; }
      bestScore = depthBest;
      bestMove = depthBestMove;
      if (Date.now() > searchState.startTime + timeLimit) { break; }
    }
    var lines = scored.slice().sort(function (a, b) { return b.score - a.score; }).slice(0, 4).map(function (e) {
      return {
        san: e.move.san,
        scoreCp: turn === 'w' ? e.score : -e.score,
        scoreForMover: e.score,
        move: e.move
      };
    });
    return finalizeResult({
      best: bestMove, scoreForMover: bestScore, depth: maxDepth, nodes: searchState.nodes,
      lines: lines,
      rootScores: scored.map(function (e) {
        return { san: e.move.san, from: e.move.from, to: e.move.to, promotion: e.move.promotion || null, score: e.score };
      }),
      terminal: null, turn: turn
    });
  }

  function finalizeResult(res) {
    var scoreWhite = res.turn === 'w' ? res.scoreForMover : -res.scoreForMover;
    var mate = null;
    if (Math.abs(res.scoreForMover) > MATE_BOUND) {
      var plies = MATE_SCORE - Math.abs(res.scoreForMover);
      mate = Math.max(1, Math.ceil(plies / 2));
      if (res.scoreForMover < 0) { mate = -mate; }
    }
    return {
      best: res.best,
      bestSan: res.best ? res.best.san : null,
      scoreCp: scoreWhite,
      scoreForMover: res.scoreForMover,
      mate: mate,
      depth: res.depth,
      nodes: res.nodes,
      lines: res.lines,
      rootScores: res.rootScores || [],
      terminal: res.terminal,
      turn: res.turn
    };
  }

  function bestMove(fen, options) {
    return search(fen, options);
  }

  /* ==========================================================================
     06. КЛАССИФИКАЦИЯ ХОДОВ
     ========================================================================== */

  function setStrictness(level) {
    if (THRESHOLDS[level]) { strictness = level; }
    return strictness;
  }

  function getStrictness() { return strictness; }

  /*
     q = {
       loss          — потеря в сантипешках (0 = ход не хуже лучшего)
       isBook        — ход из базы дебюта
       isEngineBest  — ход совпал с лучшим ходом движка
       isSacrifice   — ход отдаёт материал без немедленного возврата
       isOnlyMove    — остальные ходы теряют серьёзно
       isMate        — ход даёт мат
       gaveAway      — ход ведёт к проигранной позиции (после хода < -250)
       strictness    — 'easy' | 'normal' | 'hard'
     }
  */
  function classify(q) {
    var level = q.strictness || strictness;
    var t = THRESHOLDS[level] || THRESHOLDS.normal;
    var loss = Math.max(0, q.loss || 0);

    if (q.isBook) { return 'book'; }
    if (q.isMate) { return q.isSacrifice ? 'brilliant' : 'best'; }
    if (q.isSacrifice && loss <= 30 && !q.gaveAway) { return 'brilliant'; }
    if (loss >= t.mistake) { return 'blunder'; }
    if (loss >= t.inaccuracy) { return 'mistake'; }
    if (loss >= t.good) { return 'inaccuracy'; }
    if (q.isEngineBest || loss <= 10) { return 'best'; }
    if (q.isOnlyMove && loss <= 20) { return 'great'; }
    return 'good';
  }

  function classificationTitle(key) {
    return CLASSIFICATION_RU[key] || 'Ход';
  }

  function classificationSign(key) {
    return CLASSIFICATION_SIGN[key] || '•';
  }

  /* ==========================================================================
     07. ОБЪЯСНЕНИЯ
     ========================================================================== */

  function cpToText(cp) {
    if (cp === null || cp === undefined || isNaN(cp)) { return '0.00'; }
    var v = cp / 100;
    var s = (v > 0 ? '+' : '') + v.toFixed(2);
    return s;
  }

  /*
     Человеческий текст для оценочной шкалы и панели тренера.
     mate — количество ходов до мата (со знаком), либо null.
  */
  function describeScore(cp, mate) {
    if (mate !== null && mate !== undefined) {
      if (mate > 0) { return 'Мат в ' + mate; }
      return 'Мат в ' + Math.abs(mate);
    }
    var pawns = Math.abs(cp) / 100;
    var text = (cp > 0 ? '+' : cp < 0 ? '−' : '') + pawns.toFixed(2);
    return text;
  }

  /* Доля белых для Eval Bar, 0..1 */
  function evalBarShare(cp) {
    var clamped = Math.max(-1200, Math.min(1200, cp || 0));
    return 1 / (1 + Math.pow(10, -clamped / 400));
  }

  /* Какой фигурой ходили — по SAN */
  function sanPieceType(san) {
    if (!san) { return 'p'; }
    var ch = san.charAt(0);
    if (ch === 'N') { return 'n'; }
    if (ch === 'B') { return 'b'; }
    if (ch === 'R') { return 'r'; }
    if (ch === 'Q') { return 'q'; }
    if (ch === 'K') { return 'k'; }
    return 'p';
  }

  function isPawnPush(move) { return move && pieceType(move.piece) === 'p' && !move.captured; }

  /* Пошла ли пешка в прикрытии короля (f/g/h) до рокировки */
  function weakensKingShield(move, castlingRights, color) {
    if (!isPawnPush(move)) { return false; }
    var file = move.to.charAt(0);
    if (color === 'w') {
      if (castlingRights.indexOf('K') >= 0 && (file === 'f' || file === 'g' || file === 'h')) { return true; }
    } else {
      if (castlingRights.indexOf('k') >= 0 && (file === 'f' || file === 'g' || file === 'h')) { return true; }
    }
    return false;
  }

  /* Конь на край доски в дебюте */
  function isEdgeKnight(move, fullmove) {
    if (!move || pieceType(move.piece) !== 'n') { return false; }
    if (fullmove > 14) { return false; }
    var file = move.to.charAt(0);
    return file === 'a' || file === 'h';
  }

  /* Ход повторно той же фигурой в дебюте = потеря темпа */
  function isSamePieceAgain(historyMoves, move, fullmove) {
    if (fullmove > 14 || !move) { return false; }
    for (var i = historyMoves.length - 1; i >= 0; i--) {
      var h = historyMoves[i];
      if (h.color === move.color && pieceType(h.piece) === pieceType(move.piece) &&
          (h.to === move.from || (h.from === move.to && h.to === move.from))) {
        return true;
      }
    }
    return false;
  }

  /*
     Занял ли ход поле, перекрывающее собственного слона на домашней
     диагонали (c1/f1 у белых, c8/f8 у чёрных).
  */
  function blocksOwnBishop(fenAfter, move, color) {
    if (!move) { return false; }
    var type = pieceType(move.piece);
    if (type !== 'p' && type !== 'n') { return false; }
    var homeDiag = color === 'w' ? ['c1', 'd2', 'e3', 'f4', 'g5', 'h6'] : ['c8', 'd7', 'e6', 'f5', 'g4', 'h3'];
    var otherDiag = color === 'w' ? ['f1', 'e2', 'd3', 'c4', 'b5', 'a6'] : ['f8', 'e7', 'd6', 'c5', 'b4', 'a3'];
    if (homeDiag.indexOf(move.to) < 0 && otherDiag.indexOf(move.to) < 0) { return false; }
    var pos = parseFen(fenAfter);
    var bishopHome = color === 'w' ? 'c1' : 'c8';
    var bishopHome2 = color === 'w' ? 'f1' : 'f8';
    var b1 = pos.board[squareIndex(bishopHome)];
    var b2 = pos.board[squareIndex(bishopHome2)];
    var bishop = color === 'w' ? 'B' : 'b';
    if (b1 !== bishop && b2 !== bishop) { return false; }
    var ahead = homeDiag.indexOf(move.to) >= 0 ? homeDiag : otherDiag;
    var blockedIndex = ahead.indexOf(move.to);
    var homeSquare = ahead === homeDiag ? bishopHome : bishopHome2;
    if (ahead[0] !== homeSquare) { return false; }
    /* слон стоит дома, а пешка/конь встали на его диагональ */
    return blockedIndex > 0;
  }

  /* Все взятия, доступные стороне в данной позиции */
  function availableCaptures(game) {
    var moves = game.moves({ verbose: true });
    var caps = [];
    for (var i = 0; i < moves.length; i++) {
      if (isCapture(moves[i])) { caps.push(moves[i]); }
    }
    caps.sort(function (a, b) {
      return (VALUE[pieceType(b.captured)] || 0) - (VALUE[pieceType(a.captured)] || 0);
    });
    return caps;
  }

  /*
     Главная функция разбора: оценивает конкретный ход игрока.
     Параметры:
       fenBefore — позиция ДО хода
       move      — SAN-строка или объект { from, to, promotion }
       options   — { strictness, depth, timeMs, isBook, bookData, history }
     Возвращает объект с классификацией, потерей, текстом и альтернативами.
  */
  function reviewMove(fenBefore, move, options) {
    options = options || {};
    var level = options.strictness || strictness;
    var depth = options.depth || 3;
    var timeMs = options.timeMs || 650;

    var game = newGame(fenBefore || START_FEN);
    var mover = game.turn();
    var historyMoves = options.history || [];

    /* 1. Оценка позиции до хода */
    var before = search(fenBefore, { depth: depth, timeMs: timeMs, exactRoot: true });
    var beforeForMover = mover === 'w' ? before.scoreCp : -before.scoreCp;

    /* 2. Сам ход */
    var played;
    try {
      played = game.move(move);
    } catch (e) {
      return { ok: false, error: 'Играть так нельзя: ход не проходит проверку правил.' };
    }
    if (!played) {
      return { ok: false, error: 'Ход не найден в списке допустимых.' };
    }
    var fenAfter = game.fen();

    /* 3. Что доступно сопернику после нашего хода */
    var opponentCaptures = availableCaptures(game);
    var bestReply = opponentCaptures.length ? opponentCaptures[0] : null;

    /* 4. Оценка позиции после хода */
    var afterDepth = Math.max(2, depth - 1);
    var after = search(fenAfter, { depth: afterDepth, timeMs: Math.max(350, timeMs - 200) });
    var afterForMover = mover === 'w' ? after.scoreCp : -after.scoreCp;

    /* 5. Потеря в сантипешках.
       Считаем от ОДНОГО поиска по позиции ДО хода: разница «лучший ход минус
       сыгранный». Два независимых поиска (до и после) давали фантомные потери
       в 50-80 сп на совершенно нормальных ходах. */
    var playedRootScore = null;
    /* Точная оценка именно сыгранного хода — открытым окном.
       Раньше здесь бралась оценка из корневого перебора, а это ГРАНИЦА окна
       (обычно значение лучшего хода), поэтому потеря выходила нулевой и
       зевок ферзя классифицировался как «лучший ход». */
    var exactPlayed = scoreMove(fenBefore, move, {
      depth: Math.max(1, depth - 1),
      timeMs: Math.max(400, timeMs)
    });
    if (exactPlayed) { playedRootScore = exactPlayed.scoreForMover; }

    /* Сыгран лучший ход — потеря ровно ноль, без поправок на окно поиска */
    if (before.best && before.best.from === move.from && before.best.to === move.to) {
      playedRootScore = before.scoreForMover;
    }

    var loss;
    if (playedRootScore !== null && playedRootScore > -MATE_SCORE / 2) {
      loss = before.scoreForMover - playedRootScore;
      /* 12 сп — шум alpha-beta на малых глубинах, не реальная потеря */
      if (loss > 0 && loss < 20) { loss = 0; }
    } else {
      loss = beforeForMover - afterForMover;
    }
    if (after.terminal === 'checkmate' && afterForMover < 0) { loss = 9999; }
    var clampedLoss = Math.max(0, Math.round(loss));

    /* 6. Признаки для классификации */
    var materialBefore = sideMaterial(fenBefore, mover);
    var materialAfter = sideMaterial(fenAfter, mover);
    var materialGiven = materialBefore - materialAfter;
    var isSacrifice = materialGiven >= 150;
    var isEngineBest = !!(before.bestSan && played.san && before.bestSan === played.san);
    var isMate = typeof played.san === 'string' && played.san.indexOf('#') >= 0;
    var gapToSecond = 0;
    if (before.lines && before.lines.length > 1) {
      gapToSecond = (before.lines[0].scoreForMover - before.lines[1].scoreForMover) / 1;
    }
    var isOnlyMove = gapToSecond >= 130;
    var gaveAway = afterForMover < -250;

    var classification = classify({
      loss: clampedLoss,
      isBook: options.isBook === true,
      isEngineBest: isEngineBest,
      isSacrifice: isSacrifice,
      isOnlyMove: isOnlyMove,
      isMate: isMate,
      gaveAway: gaveAway,
      strictness: level
    });

    /* 7. Диагностика позиции для объяснения */
    var ownHanging = hangingPieces(fenAfter, mover);
    var opponentHanging = hangingPieces(fenAfter, mover === 'w' ? 'b' : 'w');

    var missedCapture = null;
    var beforeCaps = (function () {
      var g = newGame(fenBefore);
      return availableCaptures(g);
    })();
    if (beforeCaps.length) {
      var bestCap = beforeCaps[0];
      var playedIsBestCap = played.from === bestCap.from && played.to === bestCap.to;
      if (!playedIsBestCap && (VALUE[pieceType(bestCap.captured)] || 0) >= 300) {
        missedCapture = bestCap;
      }
    }

    var context = {
      san: played.san,
      mover: mover,
      moverLabel: mover === 'w' ? 'белые' : 'чёрные',
      loss: clampedLoss,
      classification: classification,
      before: before,
      after: after,
      beforeForMover: beforeForMover,
      afterForMover: afterForMover,
      bestSan: before.bestSan,
      bestLines: before.lines || [],
      ownHanging: ownHanging,
      opponentHanging: opponentHanging,
      bestReply: bestReply,
      missedCapture: missedCapture,
      isSacrifice: isSacrifice,
      materialGiven: materialGiven,
      gapToSecond: gapToSecond,
      isOnlyMove: isOnlyMove,
      bookData: options.bookData || null,
      isBook: options.isBook === true,
      history: historyMoves,
      fenAfter: fenAfter,
      fenBefore: fenBefore,
      move: played,
      fullmove: parseFen(fenBefore).fullmove,
      castling: parseFen(fenBefore).castling
    };

    var explanation = explain(context);

    return {
      ok: true,
      san: played.san,
      from: played.from,
      to: played.to,
      color: mover,
      classification: classification,
      classificationTitle: classificationTitle(classification),
      sign: classificationSign(classification),
      loss: clampedLoss,
      scoreBefore: before.scoreCp,
      scoreAfter: after.scoreCp,
      scoreForMoverBefore: beforeForMover,
      scoreForMoverAfter: afterForMover,
      mateBefore: before.mate,
      mateAfter: after.mate,
      bestSan: before.bestSan,
      bestMove: before.best,
      bestLines: before.lines || [],
      seconds: before.lines && before.lines.length > 1 ? before.lines[1].san : null,
      title: explanation.title,
      text: explanation.text,
      alts: explanation.alts,
      isSacrifice: isSacrifice,
      isBook: options.isBook === true,
      nodes: (before.nodes || 0) + (after.nodes || 0),
      depth: before.depth
    };
  }

  /*
     Генерация заголовка, текста и альтернатив.
     Работает только по переданному контексту — никаких обращений к DOM.
  */
  function explain(ctx) {
    var title = classificationTitle(ctx.classification);
    var alts = [];
    var lines = (ctx.bestLines || []).slice(0, 3);
    for (var i = 0; i < lines.length; i++) {
      if (lines[i].san === ctx.san) { continue; }
      alts.push({
        san: lines[i].san,
        score: cpToText(lines[i].scoreForMover),
        scoreCp: lines[i].scoreForMover
      });
    }

    var bestMoveText = ctx.bestSan ? 'Лучше было ' + ctx.bestSan : '';
    var evalArrow = ctx.bestSan
      ? ' (оценка ' + cpToText(ctx.beforeForMover) + ' → ' + cpToText(ctx.afterForMover) + ')'
      : '';
    var text = '';

    if (ctx.classification === 'book') {
      var bd = ctx.bookData || {};
      title = 'Теория: ' + (bd.name || 'дебютная линия');
      text = (bd.plan ? bd.plan + ' ' : '') +
             (bd.traps ? 'Ловушка соперника: ' + bd.traps : '');
      text = text.trim() || 'Этот ход входит в дебютную базу — играй смело.';
      return { title: title, text: text, alts: alts };
    }

    if (ctx.classification === 'brilliant') {
      var reply = ctx.bestReply ? (' Соперник вынужден отвечать ' + ctx.bestReply.san + '.') : '';
      text = 'Жертва материала (' + Math.round(ctx.materialGiven / 100) + ' пешки) за инициативу: ' +
             'позиция остаётся не хуже ' + cpToText(ctx.afterForMover) + '.' + reply;
      return { title: title, text: text, alts: alts };
    }

    if (ctx.classification === 'best') {
      if (ctx.isOnlyMove) {
        title = 'Единственный хороший ход';
        text = 'Только так сохраняется перевес: остальные ходы теряли ' +
               (ctx.gapToSecond ? Math.round(ctx.gapToSecond / 100 * 100) / 100 : '') +
               ' пешки. Оценка ' + cpToText(ctx.afterForMover) + '.';
        return { title: title, text: text, alts: alts };
      }
      text = 'Точно в цель: это лучший ход в позиции. Оценка ' + cpToText(ctx.afterForMover) + '.';
      if (ctx.bestReply) { text += ' Соперник скорее всего ответит ' + ctx.bestReply.san + '.'; }
      return { title: title, text: text, alts: alts };
    }

    if (ctx.classification === 'great') {
      text = 'Сильный практический ход: остальные продолжения теряли больше ' +
             (ctx.gapToSecond ? (ctx.gapToSecond / 100).toFixed(2) : '0.5') + ' пешки.';
      return { title: title, text: text, alts: alts };
    }

    if (ctx.classification === 'good') {
      text = 'Хороший ход. Потеря всего ' + ctx.loss + ' с.п. — это в пределах разумного.';
      if (ctx.bestSan && ctx.loss > 15) { text += ' Ещё точнее было ' + ctx.bestSan + '.'; }
      return { title: title, text: text, alts: alts };
    }

    /* Дальше — только плохие ходы: собираем конкретные причины */
    var reasons = [];

    if (ctx.ownHanging && ctx.ownHanging.length) {
      var worst = ctx.ownHanging[0];
      for (var h = 1; h < ctx.ownHanging.length; h++) {
        if (ctx.ownHanging[h].value > worst.value) { worst = ctx.ownHanging[h]; }
      }
      var capSan = ctx.bestReply ? ctx.bestReply.san : '';
      reasons.push('ты оставил ' + PIECE_RU[worst.type] + ' на ' + worst.square + ' без защиты' +
        (capSan ? ', и соперник забирает её ходом ' + capSan : ''));
    } else if (ctx.bestReply && ctx.bestReply.captured) {
      reasons.push('соперник получает взятие ' + ctx.bestReply.san);
    }

    if (ctx.missedCapture) {
      reasons.push('в этой позиции бесплатно забиралась ' + PIECE_RU[pieceType(ctx.missedCapture.captured)] +
        ' на ' + ctx.missedCapture.to + ' ходом ' + ctx.missedCapture.san);
    }

    var mv = ctx.move;
    if (isEdgeKnight(mv, ctx.fullmove)) {
      reasons.push('конь на краю доски почти не контролирует центр');
    }
    if (isSamePieceAgain(ctx.history, mv, ctx.fullmove)) {
      reasons.push('потерян темп: эта фигура ходит второй раз подряд вместо развития');
    }
    if (pieceType(mv.piece) === 'q' && ctx.fullmove <= 12) {
      reasons.push('ранний выход ферзя: соперник выигрывает темпы, нападая на него');
    }
    if (blocksOwnBishop(ctx.fenAfter, mv, ctx.mover)) {
      reasons.push('перекрыл собственного слона на домашней диагонали');
    }
    if (weakensKingShield(mv, ctx.castling, ctx.mover)) {
      reasons.push('ослабил прикрытие короля пешкой ' + mv.to.charAt(0));
    }
    if (!reasons.length) {
      reasons.push('позиция ухудшилась на ' + ctx.loss + ' сантипешек');
    }

    var reasonText = reasons.join('; ');
    text = 'Ты ' + (ctx.classification === 'blunder' ? 'грубо ошибся: ' : ctx.classification === 'mistake' ? 'ошибся: ' : 'неточно сыграл: ') +
           reasonText + '.' + evalArrow + '. ' + bestMoveText + '.';

    if (ctx.afterForMover < -250) {
      text += ' Позиция становится тяжёлой.';
    }

    return { title: title, text: text.replace(/\s+/g, ' ').replace(' .', '.'), alts: alts };
  }

  /* ==========================================================================
     08. ПУБЛИЧНЫЙ API
     ========================================================================== */

  var Engine = {
    version: '1.0.0',
    START_FEN: START_FEN,
    MATE_SCORE: MATE_SCORE,
    VALUE: VALUE,
    PIECE_RU: PIECE_RU,
    THRESHOLDS: THRESHOLDS,

    setStrictness: setStrictness,
    getStrictness: getStrictness,

    evaluate: evaluate,
    evaluateBoard: evaluateBoard,
    materialBalance: materialBalance,
    sideMaterial: sideMaterial,
    hangingPieces: hangingPieces,
    isAttacked: isAttacked,
    parseFen: parseFen,
    squareIndex: squareIndex,
    indexToSquare: indexToSquare,

    search: search,
    scoreMove: scoreMove,
    bestMove: bestMove,
    reviewMove: reviewMove,
    classify: classify,
    explain: explain,

    clearEvalCache: clearEvalCache,
    classificationTitle: classificationTitle,
    classificationSign: classificationSign,
    describeScore: describeScore,
    evalBarShare: evalBarShare,
    cpToText: cpToText,
    sanPieceType: sanPieceType,

    /* Удобно для отладки в консоли */
    info: function () {
      return {
        version: '1.0.0',
        strictness: strictness,
        thresholds: THRESHOLDS[strictness]
      };
    }
  };

  global.Engine = Engine;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = Engine;
  }
})(typeof window !== 'undefined' ? window : globalThis);

