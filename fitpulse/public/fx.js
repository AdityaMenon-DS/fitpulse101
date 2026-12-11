/* FitPulse visual effects: particles, spotlight cards, tilt, button ripple, confetti.
   Plain JS (no framework). Everything is decoration: if this file fails, the app still works.
   Respects "reduce motion" and pauses when the tab is hidden. */
(function () {
  'use strict';
  var reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  var fine = window.matchMedia && matchMedia('(hover: hover) and (pointer: fine)').matches;

  /* ---------- particles background (React Bits "Particles"-style) ---------- */
  function particles() {
    var c = document.createElement('canvas');
    c.id = 'fx-canvas'; c.setAttribute('aria-hidden', 'true');
    document.body.insertBefore(c, document.body.firstChild);
    var ctx = c.getContext('2d'), w = 0, h = 0, dpr = Math.min(window.devicePixelRatio || 1, 2);
    var N = Math.round(Math.min(70, Math.max(24, (innerWidth * innerHeight) / 22000)));
    var mouse = { x: -999, y: -999 }, P = [], raf = 0, colors = ['62,230,176', '90,169,255', '129,140,248'];
    function size() { w = c.width = innerWidth * dpr; h = c.height = innerHeight * dpr; c.style.width = innerWidth + 'px'; c.style.height = innerHeight + 'px'; }
    function make() { P = []; for (var i = 0; i < N; i++) P.push({ x: Math.random() * w, y: Math.random() * h, vx: (Math.random() - .5) * .25 * dpr, vy: (Math.random() - .5) * .25 * dpr, r: (Math.random() * 1.4 + .6) * dpr, c: colors[i % 3] }); }
    function frame() {
      ctx.clearRect(0, 0, w, h);
      var mx = mouse.x * dpr, my = mouse.y * dpr, link = 120 * dpr;
      for (var i = 0; i < P.length; i++) {
        var p = P[i];
        p.x += p.vx; p.y += p.vy;
        if (p.x < 0 || p.x > w) p.vx *= -1;
        if (p.y < 0 || p.y > h) p.vy *= -1;
        var dx = p.x - mx, dy = p.y - my, d = Math.sqrt(dx * dx + dy * dy);
        if (d < 140 * dpr && d > 0) { p.x += (dx / d) * 1.2 * dpr; p.y += (dy / d) * 1.2 * dpr; }   // gently pushed away from the pointer
        ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, 6.2832); ctx.fillStyle = 'rgba(' + p.c + ',.65)'; ctx.fill();
        for (var j = i + 1; j < P.length; j++) {
          var q = P[j], ex = p.x - q.x, ey = p.y - q.y, e = ex * ex + ey * ey;
          if (e < link * link) { ctx.strokeStyle = 'rgba(' + p.c + ',' + (0.14 * (1 - Math.sqrt(e) / link)).toFixed(3) + ')'; ctx.lineWidth = dpr; ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(q.x, q.y); ctx.stroke(); }
        }
      }
      raf = requestAnimationFrame(frame);
    }
    size(); make();
    window.addEventListener('resize', function () { size(); make(); });
    window.addEventListener('pointermove', function (e) { mouse.x = e.clientX; mouse.y = e.clientY; }, { passive: true });
    document.addEventListener('visibilitychange', function () { cancelAnimationFrame(raf); if (!document.hidden) raf = requestAnimationFrame(frame); });
    if (reduce) { frame(); cancelAnimationFrame(raf); } else raf = requestAnimationFrame(frame);
  }

  /* ---------- spotlight, tilt, ripple (one delegated listener each) ---------- */
  var SPOT = '.card, .todo, .banner, .product, .btn, .nav button';
  var TILT = '.todo, .product, .tilt';
  var last = null;
  function onMove(e) {
    var t = e.target && e.target.closest ? e.target.closest(SPOT) : null;
    if (t) { var r = t.getBoundingClientRect(); t.style.setProperty('--mx', (e.clientX - r.left) + 'px'); t.style.setProperty('--my', (e.clientY - r.top) + 'px'); }
    var k = e.target && e.target.closest ? e.target.closest(TILT) : null;
    if (last && last !== k) { last.style.removeProperty('--rx'); last.style.removeProperty('--ry'); }
    if (k && !reduce) {
      var b = k.getBoundingClientRect(), px = (e.clientX - b.left) / b.width - .5, py = (e.clientY - b.top) / b.height - .5;
      k.style.setProperty('--rx', (-py * 8).toFixed(2) + 'deg'); k.style.setProperty('--ry', (px * 8).toFixed(2) + 'deg');
    }
    last = k;
  }
  function onDown(e) {
    var b = e.target && e.target.closest ? e.target.closest('.btn, .tabs button, .nav button, .tabbar button') : null;
    if (!b || reduce) return;
    var r = b.getBoundingClientRect(), s = document.createElement('i');
    s.className = 'ripple'; s.style.left = (e.clientX - r.left) + 'px'; s.style.top = (e.clientY - r.top) + 'px';
    b.appendChild(s); setTimeout(function () { if (s.parentNode) s.parentNode.removeChild(s); }, 650);
  }

  /* ---------- confetti burst ---------- */
  window.fpConfetti = function () {
    if (reduce) return;
    var c = document.createElement('canvas'); c.className = 'fx-confetti'; c.setAttribute('aria-hidden', 'true');
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    c.width = innerWidth * dpr; c.height = innerHeight * dpr; document.body.appendChild(c);
    var ctx = c.getContext('2d'), cols = ['#3ee6b0', '#5aa9ff', '#f4727f', '#f6b94a', '#a78bfa', '#ffffff'], bits = [], i;
    for (i = 0; i < 110; i++) {
      var a = -Math.PI / 2 + (Math.random() - .5) * 1.6, v = (Math.random() * 11 + 7) * dpr;
      bits.push({ x: c.width / 2, y: c.height * .72, vx: Math.cos(a) * v, vy: Math.sin(a) * v, s: (Math.random() * 6 + 4) * dpr, rot: Math.random() * 6, vr: (Math.random() - .5) * .4, col: cols[i % cols.length] });
    }
    var t0 = performance.now();
    (function step(t) {
      var age = t - t0; ctx.clearRect(0, 0, c.width, c.height);
      bits.forEach(function (b) { b.vy += .35 * dpr; b.vx *= .99; b.x += b.vx; b.y += b.vy; b.rot += b.vr; ctx.save(); ctx.translate(b.x, b.y); ctx.rotate(b.rot); ctx.globalAlpha = Math.max(0, 1 - age / 1900); ctx.fillStyle = b.col; ctx.fillRect(-b.s / 2, -b.s / 4, b.s, b.s / 2); ctx.restore(); });
      if (age < 1900) requestAnimationFrame(step); else if (c.parentNode) c.parentNode.removeChild(c);
    })(t0);
  };

  function start() {
    try { particles(); } catch (e) { /* decoration only */ }
    if (fine) document.addEventListener('pointermove', onMove, { passive: true });
    document.addEventListener('pointerdown', onDown, { passive: true });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
