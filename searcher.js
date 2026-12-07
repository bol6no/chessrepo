/* ============================================================================
   TEMPO — быстрый шахматный поиск.
   Зачем отдельный модуль: генератор ходов chess.js 0.10 даёт ~1 мс на узел,
   из-за чего поиск не успевал на глубину 2 и движок играл вслепую.
   Здесь своя доска, генерация ходов и alpha-beta. chess.js остаётся для
   правил партии и SAN — интерфейс тот же, что был у Engine.search.
   ========================================================================== */
(function (global) {
  'use strict';

  var P = 1, N = 2, B = 3, R = 4, Q = 5, K = 6;
  var VALUE = [0, 100, 320, 330, 500, 900, 20000];
  var MATE = 100000;
  var INF = 1e9;

  var PIECE_CHAR = ['', 'P', 'N', 'B', 'R', 'Q', 'K'];

  /* Ходы упакованы в число: from | to<<6 | promo<<12 | flag<<15 */
  var F_NORMAL = 0, F_DOUBLE = 1, F_EP = 2, F_CASTLE = 3, F_PROMO = 4;

  function pack(from, to, promo, flag) {
    return from | (to << 6) | ((promo || 0) << 12) | (flag << 15);
  }
  function mFrom(mv) { return mv & 63; }
  function mTo(mv) { return (mv >> 6) & 63; }
  function mPromo(mv) { return (mv >> 12) & 7; }
  function mFlag(mv) { return (mv >> 15) & 7; }

  /* ---------- Позиция ---------- */
  function emptyPos() {
    return {
      b: new Int8Array(64),
      turn: 1,          /* 1 — белые, -1 — чёрные */
      castling: 0,      /* 1 K, 2 Q, 4 k, 8 q */
      ep: -1,
      half: 0,
      kings: { '1': -1, '-1': -1 }
    };
  }

  function clonePos(pos) {
    return {
      b: pos.b.slice(),
      turn: pos.turn,
      castling: pos.castling,
      ep: pos.ep,
      half: pos.half,
      kings: { '1': pos.kings['1'], '-1': pos.kings['-1'] }
    };
  }

  function sqToIdx(sq) {
    if (!sq || sq.length < 2) { return -1; }
    var f = sq.charCodeAt(0) - 97;
    var r = sq.charCodeAt(1) - 49;          /* 0 = ранг 1 */
    if (f < 0 || f > 7 || r < 0 || r > 7) { return -1; }
    return (7 - r) * 8 + f;
  }

  function idxToSq(i) {
    return String.fromCharCode(97 + (i & 7)) + String(8 - (i >> 3));
  }

  function parseFen(fen) {
    var pos = emptyPos();
    var parts = String(fen || '').trim().split(/\s+/);
    var rows = (parts[0] || '').split('/');
    var i = 0;
    for (var r = 0; r < 8; r++) {
      var row = rows[r] || '8';
      for (var c = 0; c < row.length; c++) {
        var ch = row.charAt(c);
        if (ch >= '1' && ch <= '8') {
          var n = parseInt(ch, 10);
          for (var k = 0; k < n; k++) { pos.b[i++] = 0; }
        } else {
          var lower = ch.toLowerCase();
          var t = PIECE_CHAR.indexOf(lower.toUpperCase());
          pos.b[i++] = ch === lower ? -t : t;
        }
      }
    }
    while (i < 64) { pos.b[i++] = 0; }

    pos.turn = parts[1] === 'b' ? -1 : 1;
    var cast = parts[2] || '-';
    if (cast.indexOf('K') >= 0) { pos.castling |= 1; }
    if (cast.indexOf('Q') >= 0) { pos.castling |= 2; }
    if (cast.indexOf('k') >= 0) { pos.castling |= 4; }
    if (cast.indexOf('q') >= 0) { pos.castling |= 8; }
    pos.ep = (parts[3] && parts[3] !== '-') ? sqToIdx(parts[3]) : -1;
    pos.half = parseInt(parts[4] || '0', 10) || 0;

    for (var j = 0; j < 64; j++) {
      if (pos.b[j] === K) { pos.kings['1'] = j; }
      else if (pos.b[j] === -K) { pos.kings['-1'] = j; }
    }
    return pos;
  }

  /* ---------- Атаки ---------- */
  var KNIGHT_D = [[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]];
  var KING_D = [[0, 1], [1, 1], [1, 0], [1, -1], [0, -1], [-1, -1], [-1, 0], [-1, 1]];
  var BISHOP_D = [[1, 1], [1, -1], [-1, -1], [-1, 1]];
  var ROOK_D = [[0, 1], [1, 0], [0, -1], [-1, 0]];
  var QUEEN_D = BISHOP_D.concat(ROOK_D);

  function onBoard(f, r) { return f >= 0 && f < 8 && r >= 0 && r < 8; }

  /* Атакована ли клетка idx фигурами стороны by (1 белые / -1 чёрные) */
  function attacked(b, idx, by) {
    var f = idx & 7, r = idx >> 3;
    var i, ff, rr;

    /* пешки: белая бьёт вверх (r-1), значит стоит снизу по индексам r+1 */
    var pawnRow = by === 1 ? r + 1 : r - 1;
    var pawn = by * P;
    if (onBoard(f - 1, pawnRow) && b[pawnRow * 8 + f - 1] === pawn) { return true; }
    if (onBoard(f + 1, pawnRow) && b[pawnRow * 8 + f + 1] === pawn) { return true; }

    for (i = 0; i < 8; i++) {
      ff = f + KNIGHT_D[i][0];
      rr = r + KNIGHT_D[i][1];
      if (onBoard(ff, rr) && b[rr * 8 + ff] === by * N) { return true; }
    }
    for (i = 0; i < 8; i++) {
      ff = f + KING_D[i][0];
      rr = r + KING_D[i][1];
      if (onBoard(ff, rr) && b[rr * 8 + ff] === by * K) { return true; }
    }
    for (i = 0; i < 4; i++) {
      ff = f + BISHOP_D[i][0];
      rr = r + BISHOP_D[i][1];
      while (onBoard(ff, rr)) {
        var pc = b[rr * 8 + ff];
        if (pc) {
          if (pc === by * B || pc === by * Q) { return true; }
          break;
        }
        ff += BISHOP_D[i][0];
        rr += BISHOP_D[i][1];
      }
    }
    for (i = 0; i < 4; i++) {
      ff = f + ROOK_D[i][0];
      rr = r + ROOK_D[i][1];
      while (onBoard(ff, rr)) {
        var pc2 = b[rr * 8 + ff];
        if (pc2) {
          if (pc2 === by * R || pc2 === by * Q) { return true; }
          break;
        }
        ff += ROOK_D[i][0];
        rr += ROOK_D[i][1];
      }
    }
    return false;
  }

  /* ---------- Генерация ходов ---------- */
  function genMoves(pos, capturesOnly) {
    var b = pos.b, me = pos.turn, out = [];
    var f, r, i;

    for (var idx = 0; idx < 64; idx++) {
      var piece = b[idx];
      if (!piece || (piece > 0 ? 1 : -1) !== me) { continue; }
      var type = Math.abs(piece);
      f = idx & 7; r = idx >> 3;

      if (type === P) {
        var dir = me === 1 ? -1 : 1;            /* белые идут к индексу меньше */
        var startRow = me === 1 ? 6 : 1;
        var promoRow = me === 1 ? 0 : 7;
        var one = (r + dir) * 8 + f;
        if (onBoard(f, r + dir) && !b[one] && !capturesOnly) {
          if (r + dir === promoRow) {
            out.push(pack(idx, one, Q, F_PROMO));
            out.push(pack(idx, one, R, F_PROMO));
            out.push(pack(idx, one, B, F_PROMO));
            out.push(pack(idx, one, N, F_PROMO));
          } else {
            out.push(pack(idx, one, 0, F_NORMAL));
            if (r === startRow) {
              var two = (r + 2 * dir) * 8 + f;
              if (!b[two]) { out.push(pack(idx, two, 0, F_DOUBLE)); }
            }
          }
        }
        for (var dc = -1; dc <= 1; dc += 2) {
          var cf = f + dc, cr = r + dir;
          if (!onBoard(cf, cr)) { continue; }
          var tIdx = cr * 8 + cf;
          var target = b[tIdx];
          if (target && (target > 0 ? 1 : -1) !== me) {
            if (cr === promoRow) {
              out.push(pack(idx, tIdx, Q, F_PROMO));
              out.push(pack(idx, tIdx, R, F_PROMO));
              out.push(pack(idx, tIdx, B, F_PROMO));
              out.push(pack(idx, tIdx, N, F_PROMO));
            } else {
              out.push(pack(idx, tIdx, 0, F_NORMAL));
            }
          } else if (!target && tIdx === pos.ep) {
            out.push(pack(idx, tIdx, 0, F_EP));
          }
        }
        continue;
      }

      if (type === N || type === K) {
        var deltas = type === N ? KNIGHT_D : KING_D;
        for (i = 0; i < deltas.length; i++) {
          var nf = f + deltas[i][0], nr = r + deltas[i][1];
          if (!onBoard(nf, nr)) { continue; }
          var ni = nr * 8 + nf;
          var np = b[ni];
          if (np && (np > 0 ? 1 : -1) === me) { continue; }
          if (capturesOnly && !np) { continue; }
          out.push(pack(idx, ni, 0, F_NORMAL));
        }
        if (type === K && !capturesOnly) {
          /* рокировки */
          if (me === 1) {
            if ((pos.castling & 1) && b[61] === 0 && b[62] === 0 &&
                !attacked(b, 60, -1) && !attacked(b, 61, -1) && !attacked(b, 62, -1)) {
              out.push(pack(60, 62, 0, F_CASTLE));
            }
            if ((pos.castling & 2) && b[59] === 0 && b[58] === 0 && b[57] === 0 &&
                !attacked(b, 60, -1) && !attacked(b, 59, -1) && !attacked(b, 58, -1)) {
              out.push(pack(60, 58, 0, F_CASTLE));
            }
          } else {
            if ((pos.castling & 4) && b[5] === 0 && b[6] === 0 &&
                !attacked(b, 4, 1) && !attacked(b, 5, 1) && !attacked(b, 6, 1)) {
              out.push(pack(4, 6, 0, F_CASTLE));
            }
            if ((pos.castling & 8) && b[3] === 0 && b[2] === 0 && b[1] === 0 &&
                !attacked(b, 4, 1) && !attacked(b, 3, 1) && !attacked(b, 2, 1)) {
              out.push(pack(4, 2, 0, F_CASTLE));
            }
          }
        }
        continue;
      }

      var dirs = type === B ? BISHOP_D : (type === R ? ROOK_D : QUEEN_D);
      for (i = 0; i < dirs.length; i++) {
        var sf = f + dirs[i][0], sr = r + dirs[i][1];
        while (onBoard(sf, sr)) {
          var si = sr * 8 + sf;
          var sp = b[si];
          if (sp) {
            if ((sp > 0 ? 1 : -1) !== me) { out.push(pack(idx, si, 0, F_NORMAL)); }
            break;
          }
          if (!capturesOnly) { out.push(pack(idx, si, 0, F_NORMAL)); }
          sf += dirs[i][0];
          sr += dirs[i][1];
        }
      }
    }
    return out;
  }

  /* ---------- Ход ---------- */
  function makeMove(pos, mv) {
    var from = mFrom(mv), to = mTo(mv), promo = mPromo(mv), flag = mFlag(mv);
    var child = clonePos(pos);
    var b = child.b;
    var piece = b[from];
    var me = pos.turn;
    var type = Math.abs(piece);

    b[to] = piece;
    b[from] = 0;

    if (flag === F_EP) {
      var capIdx = me === 1 ? to + 8 : to - 8;
      b[capIdx] = 0;
    }
    if (flag === F_PROMO) {
      b[to] = me === 1 ? promo : -promo;
    }
    if (flag === F_CASTLE) {
      if (to === 62) { b[61] = b[63]; b[63] = 0; }
      else if (to === 58) { b[59] = b[56]; b[56] = 0; }
      else if (to === 6) { b[5] = b[7]; b[7] = 0; }
      else if (to === 2) { b[3] = b[0]; b[0] = 0; }
    }

    /* права на рокировку */
    if (type === K) {
      child.castling &= me === 1 ? ~3 : ~12;
    }
    if (from === 63 || to === 63) { child.castling &= ~1; }
    if (from === 56 || to === 56) { child.castling &= ~2; }
    if (from === 7 || to === 7) { child.castling &= ~4; }
    if (from === 0 || to === 0) { child.castling &= ~8; }

    if (type === K) { child.kings[me === 1 ? '1' : '-1'] = to; }

    child.ep = flag === F_DOUBLE ? (from + to) / 2 : -1;
    child.half = (type === P || b[to] === 0 && flag === F_NORMAL && false) ? 0 : pos.half + 1;
    if (type === P || flag === F_EP) { child.half = 0; }
    child.turn = -me;
    return child;
  }

  function legalMoves(pos, capturesOnly) {
    var pseudo = genMoves(pos, capturesOnly);
    var out = [];
    var me = pos.turn;
    var kingSq = pos.kings[me === 1 ? '1' : '-1'];
    for (var i = 0; i < pseudo.length; i++) {
      var child = makeMove(pos, pseudo[i]);
      var ks = child.kings[me === 1 ? '1' : '-1'];
      if (ks < 0) { continue; }
      if (!attacked(child.b, ks, -me)) { out.push(pseudo[i]); }
    }
    return out;
  }

  function inCheck(pos) {
    var me = pos.turn;
    var ks = pos.kings[me === 1 ? '1' : '-1'];
    if (ks < 0) { return false; }
    return attacked(pos.b, ks, -me);
  }

  /* ---------- Оценка (передаётся снаружи, чтобы совпадала с engine.js) ---------- */
  var evalHook = null;
  var charBuf = new Array(64);
  function setEvaluator(fn) { evalHook = fn; }

  function evalPos(pos) {
    if (!evalHook) { return 0; }
    for (var i = 0; i < 64; i++) {
      var p = pos.b[i];
      if (!p) { charBuf[i] = null; continue; }
      var ch = PIECE_CHAR[p > 0 ? p : -p];
      charBuf[i] = p > 0 ? ch : ch.toLowerCase();
    }
    var cast = '';
    if (pos.castling & 1) { cast += 'K'; }
    if (pos.castling & 2) { cast += 'Q'; }
    if (pos.castling & 4) { cast += 'k'; }
    if (pos.castling & 8) { cast += 'q'; }
    return evalHook(charBuf, cast, pos.turn === 1 ? 'w' : 'b');
  }

  /* ---------- Поиск ---------- */
  function Searcher() {
    this.nodes = 0;
    this.deadline = 0;
    this.nodeLimit = 0;
    this.aborted = false;
  }

  Searcher.prototype.stop = function () {
    if (this.aborted) { return true; }
    if (this.nodes >= this.nodeLimit) { this.aborted = true; return true; }
    if ((this.nodes & 1023) === 0 && Date.now() > this.deadline) { this.aborted = true; return true; }
    return false;
  };

  function scoreMove(pos, mv) {
    var to = mTo(mv);
    var victim = pos.b[to];
    var attacker = pos.b[mFrom(mv)];
    var s = 0;
    if (victim) {
      s = 10 * VALUE[Math.abs(victim)] - VALUE[Math.abs(attacker)];
      if (s < 0) { s = 1; }
    } else if (mFlag(mv) === F_PROMO) {
      s = 9000;
    }
    return s;
  }

  function order(list, pos) {
    var scored = [];
    for (var i = 0; i < list.length; i++) { scored.push({ mv: list[i], s: scoreMove(pos, list[i]) }); }
    scored.sort(function (a, b) { return b.s - a.s; });
    for (var j = 0; j < scored.length; j++) { list[j] = scored[j].mv; }
    return list;
  }

  Searcher.prototype.quiesce = function (pos, alpha, beta, ply, depthLeft) {
    this.nodes++;
    if (this.stop()) { return 0; }

    var sign = pos.turn === 1 ? 1 : -1;
    var stand = evalPos(pos) * sign;
    if (stand >= beta) { return beta; }
    if (stand > alpha) { alpha = stand; }
    if (depthLeft <= 0) { return alpha; }

    var caps = order(legalMoves(pos, true), pos);
    for (var i = 0; i < caps.length; i++) {
      var mv = caps[i];
      var victim = pos.b[mTo(mv)];
      var gain = victim ? VALUE[Math.abs(victim)] : 100;
      if (stand + gain + 200 < alpha) { continue; }
      var child = makeMove(pos, mv);
      var score = -this.quiesce(child, -beta, -alpha, ply + 1, depthLeft - 1);
      if (this.aborted) { return alpha; }
      if (score >= beta) { return beta; }
      if (score > alpha) { alpha = score; }
    }
    return alpha;
  };

  Searcher.prototype.negamax = function (pos, depth, alpha, beta, ply) {
    this.nodes++;
    if (this.stop()) { return 0; }

    if (depth <= 0) { return this.quiesce(pos, alpha, beta, ply, 4); }

    var moves = order(legalMoves(pos, false), pos);
    if (!moves.length) {
      return inCheck(pos) ? -MATE + ply : 0;
    }
    /* Съеден король (нелегальная ветка обороны) — не наша проблема: такие ходы отфильтрованы */

    var best = -INF;
    for (var i = 0; i < moves.length; i++) {
      var child = makeMove(pos, moves[i]);
      var score = -this.negamax(child, depth - 1, -beta, -alpha, ply + 1);
      if (this.aborted) { break; }
      if (score > best) { best = score; }
      if (score > alpha) { alpha = score; }
      if (alpha >= beta) { break; }
    }
    if (best === -INF) { best = alpha; }
    return best;
  };

  /* Полный поиск с итеративным углублением.
     Возвращает: { bestMove, scoreForMover, depth, nodes, rootScores[] } */
  Searcher.prototype.search = function (pos, options) {
    options = options || {};
    var maxDepth = Math.max(1, Math.min(options.depth || 3, 6));
    var timeMs = options.timeMs || 700;
    var nodeLimit = options.maxNodes || 120000;

    this.nodes = 0;
    this.aborted = false;
    this.deadline = Date.now() + timeMs;
    this.nodeLimit = nodeLimit;

    var rootMoves = order(legalMoves(pos, false), pos);
    if (!rootMoves.length) {
      return { bestMove: 0, scoreForMover: inCheck(pos) ? -MATE : 0, depth: 0, nodes: 0, rootScores: [], terminal: inCheck(pos) ? 'checkmate' : 'stalemate' };
    }

    var bestMove = rootMoves[0];
    var bestScore = -INF;
    var completed = 0;
    var rootSnapshot = [{ mv: rootMoves[0], score: 0 }];

    for (var depth = 1; depth <= maxDepth; depth++) {
      var alpha = -INF;
      var depthBest = -INF;
      var depthBestMove = bestMove;
      var local = [];
      var abortedHere = false;

      /* на следующий проход — по убыванию прошлой оценки */
      if (depth > 1) {
        rootMoves.sort(function (a, b) {
          var sa = -INF, sb = -INF;
          for (var k = 0; k < rootSnapshot.length; k++) {
            if (rootSnapshot[k].mv === a) { sa = rootSnapshot[k].score; }
            if (rootSnapshot[k].mv === b) { sb = rootSnapshot[k].score; }
          }
          return sb - sa;
        });
      }

      for (var i = 0; i < rootMoves.length; i++) {
        var mv = rootMoves[i];
        var child = makeMove(pos, mv);
        var score = -this.negamax(child, depth - 1, -INF, -alpha, 1);
        if (this.aborted) { abortedHere = true; break; }
        local.push({ mv: mv, score: score });
        if (score > depthBest) { depthBest = score; depthBestMove = mv; }
        if (score > alpha) { alpha = score; }
      }

      if (abortedHere && depth > 1) { break; }
      if (local.length) {
        /* досчитанные ходы обновляют снимок; при обрыве итерация не считается
           завершённой, но уже посчитанные ходы полезны */
        rootSnapshot = local.slice();
        if (!abortedHere) {
          completed = depth;
          bestScore = depthBest;
          bestMove = depthBestMove;
        }
      }
      if (abortedHere) { break; }
      if (Math.abs(bestScore) > MATE - 1000) { break; }
      if (Date.now() > this.deadline) { break; }
    }

    /* Главная тонкость: в корневом переборе с alpha-beta оценка «не лучших»
       ходов — это ГРАНИЦА окна, а не реальное значение. Для выбора хода этого
       достаточно, но для «потерял 0.32» и для чипов с оценками — нет.
       Поэтому лучшие варианты (те, что видит человек) пересчитываем честно,
       с открытым окном: их всего 3, это дешево. */
    this.deadline = Date.now() + Math.max(250, Math.round(timeMs * 0.4));
    this.aborted = false;
    if (completed > 0) {
      /* Снимок приходит в порядке перебора, а не по счёту. Пересчитывать
         «первые пять» — значит пересчитывать случайные ходы: матующий ход
         мог остаться с оценкой границы окна (99999), и корень выбирал
         пустой ход вроде h4 вместо мата в один. Поэтому берём кандидатов
         по убыванию оценки и обязательно всех, у кого оценка матовая. */
      var byScore = rootSnapshot.slice().sort(function (a, b) { return b.score - a.score; });
      var exactList = byScore.slice(0, Math.min(6, byScore.length));
      for (var mi = 0; mi < byScore.length; mi++) {
        if (Math.abs(byScore[mi].score) > MATE - 1000 && exactList.indexOf(byScore[mi]) < 0) {
          exactList.push(byScore[mi]);
        }
      }
      for (var e = 0; e < exactList.length; e++) {
        var childE = makeMove(pos, exactList[e].mv);
        /* Минимум один полуход: при completed = 1 глубина 0 уходила в
           quiescence, а тот не видит мата — мат в один оценивался как +9.86
           вместо мата. */
        var exact = -this.negamax(childE, Math.max(1, completed - 1), -INF, INF, 1);
        if (this.aborted) { break; }
        exactList[e].score = exact;
        exactList[e].exact = true;
      }
      /* Лучший выбираем именно по точным оценкам: rootSnapshot[0] — это не
         обязательно лучший ход (порядок корневой, а не по счёту), из-за чего
         мат в один отдавался как «+9.86». */
      var bestExact = -INF;
      var bestExactMv = bestMove;
      for (var q = 0; q < rootSnapshot.length; q++) {
        if (!rootSnapshot[q].exact) { continue; }
        if (rootSnapshot[q].score > bestExact) {
          bestExact = rootSnapshot[q].score;
          bestExactMv = rootSnapshot[q].mv;
        }
      }
      if (bestExact > -INF) { bestScore = bestExact; bestMove = bestExactMv; }

      /* Защита от пата: в quiescence пат не виден (там нет генерации ходов),
         поэтому ферзь «ловил» ничью вместо мата. На корне это дешево: если
         лучший ход ведёт в пат — берём следующий по счёту. */
      var ordered = rootSnapshot.slice().filter(function (r) { return r.exact; });
      if (!ordered.length) { ordered = exactList.slice(); }
      ordered.sort(function (a, b) { return b.score - a.score; });
      for (var oi = 0; oi < ordered.length; oi++) {
        var after = makeMove(pos, ordered[oi].mv);
        var reply = legalMoves(after, false);
        if (reply.length === 0 && !inCheck(after)) { continue; }   /* это пат */
        bestMove = ordered[oi].mv;
        bestScore = ordered[oi].score;
        break;
      }
    }

    return {
      bestMove: bestMove,
      scoreForMover: bestScore,
      depth: completed,
      nodes: this.nodes,
      rootScores: rootSnapshot.map(function (r) {
        return { mv: r.mv, from: mFrom(r.mv), to: mTo(r.mv), score: r.score };
      }),
      terminal: null
    };
  };

  /* Точная оценка ОДНОГО хода с открытым окном — для потери в разборе. */
  Searcher.prototype.scoreOne = function (pos, mv, depth, timeMs) {
    this.nodes = 0;
    this.aborted = false;
    this.deadline = Date.now() + (timeMs || 700);
    this.nodeLimit = 400000;
    if (depth < 1) { depth = 1; }
    var child = makeMove(pos, mv);
    var score = -this.negamax(child, depth, -INF, INF, 1);
    return { score: score, aborted: this.aborted, nodes: this.nodes };
  };

  /* ---------- Отладка: perft ---------- */
  function perft(pos, depth) {
    if (depth === 0) { return 1; }
    var moves = legalMoves(pos, false);
    var total = 0;
    for (var i = 0; i < moves.length; i++) {
      total += perft(makeMove(pos, moves[i]), depth - 1);
    }
    return total;
  }

  var SearcherNS = {
    parseFen: parseFen,
    makeMove: makeMove,
    legalMoves: legalMoves,
    genMoves: genMoves,
    attacked: attacked,
    inCheck: inCheck,
    perft: perft,
    setEvaluator: setEvaluator,
    Searcher: Searcher,
    mFrom: mFrom,
    mTo: mTo,
    mPromo: mPromo,
    mFlag: mFlag,
    idxToSq: idxToSq,
    sqToIdx: sqToIdx,
    pack: pack
  };

  global.TempoSearcher = SearcherNS;
  if (typeof module !== 'undefined' && module.exports) { module.exports = SearcherNS; }
})(typeof window !== 'undefined' ? window : globalThis);
