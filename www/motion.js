/* GeoLarm – rörelse och respons enligt Apples principer (apple-design).
 * - Fjädrar i stället för fasta tider: kritiskt dämpade som standard, går att avbryta och
 *   startar alltid från det värde som syns just nu, med samma fart.
 * - Tryckrespons direkt på pointerdown.
 * - Respekterar "minska rörelse" i telefonen.
 */
(function () {
  'use strict';

  const mq = (q) => (window.matchMedia ? window.matchMedia(q) : { matches: false, addEventListener() {} });
  const reduceMotionMq = mq('(prefers-reduced-motion: reduce)');
  const reducedMotion = () => reduceMotionMq.matches;

  /**
   * Fjäder med Apples två parametrar: damping (1 = ingen studs) och response (sekunder).
   * spring({ from, to, velocity, damping, response, onUpdate, onDone }) -> { stop, value, velocity, retarget }
   * velocity anges i enheter per sekund. retarget(to) byter mål mitt i rörelsen utan hack i farten.
   */
  function spring(opts) {
    let { from, to, velocity = 0, damping = 1, response = 0.35, onUpdate, onDone } = opts;
    const w0 = (2 * Math.PI) / response;
    let x0, v0, t0, raf = 0, cur = from, curV = velocity, stopped = false;

    function begin(fromVal, vel) {
      x0 = fromVal - to; v0 = vel; t0 = performance.now();
    }
    function sample(t) {
      if (damping >= 1) {
        const e = Math.exp(-w0 * t);
        const c = v0 + w0 * x0;
        return [to + (x0 + c * t) * e, (c - w0 * (x0 + c * t)) * e];
      }
      const z = damping, wd = w0 * Math.sqrt(1 - z * z), e = Math.exp(-z * w0 * t);
      const A = x0, B = (v0 + z * w0 * x0) / wd;
      const cos = Math.cos(wd * t), sin = Math.sin(wd * t);
      const x = e * (A * cos + B * sin);
      const v = -z * w0 * x + e * (-A * wd * sin + B * wd * cos);
      return [to + x, v];
    }
    function frame(now) {
      if (stopped) return;
      const t = (now - t0) / 1000;
      [cur, curV] = sample(t);
      const scale = Math.max(1, Math.abs(x0));
      const done = Math.abs(cur - to) < 0.002 * scale && Math.abs(curV) < 0.05 * scale;
      if (done) { cur = to; curV = 0; }
      onUpdate && onUpdate(cur);
      if (done) { raf = 0; onDone && onDone(); return; }
      raf = requestAnimationFrame(frame);
    }
    begin(from, velocity);
    raf = requestAnimationFrame(frame);
    return {
      stop() { stopped = true; cancelAnimationFrame(raf); },
      get value() { return cur; },
      get velocity() { return curV; },
      retarget(newTo) { to = newTo; begin(cur, curV); },
    };
  }

  /** Apples projektion: var hamnar något som kastas med farten v (px/s)? */
  function project(v, decelerationRate = 0.998) {
    return ((v / 1000) * decelerationRate) / (1 - decelerationRate);
  }

  /** Gummiband vid kanter: ju längre förbi, desto mindre följer det med. */
  function rubberband(overshoot, dimension, c = 0.55) {
    return (overshoot * dimension * c) / (dimension + c * Math.abs(overshoot));
  }

  // ---------- Tryckrespons på pointerdown ----------
  const PRESSABLE = 'button, a.pill, .results li, .promo, label.switch-row, select';
  let pressed = null, pressStart = null;
  function release() { if (pressed) { pressed.classList.remove('is-pressed'); pressed = null; } }
  document.addEventListener('pointerdown', (e) => {
    const el = e.target.closest && e.target.closest(PRESSABLE);
    if (!el || el.disabled) return;
    release();
    pressed = el; pressStart = { x: e.clientX, y: e.clientY };
    el.classList.add('is-pressed');
  }, { passive: true });
  document.addEventListener('pointermove', (e) => {
    // dra bort fingret mer än 10 px = ångra trycket (rullning tar över)
    if (pressed && pressStart && Math.hypot(e.clientX - pressStart.x, e.clientY - pressStart.y) > 10) release();
  }, { passive: true });
  ['pointerup', 'pointercancel', 'dragstart'].forEach((ev) => document.addEventListener(ev, release, { passive: true }));
  window.addEventListener('blur', release);

  // ---------- Haptik ----------
  /** Kort, lätt haptik för meningsfulla ögonblick (start, snooze, sparat). */
  function haptic(kind = 'light') {
    try {
      if (!navigator.vibrate) return;
      navigator.vibrate(kind === 'success' ? [10, 60, 14] : kind === 'warning' ? [20, 80, 20] : 10);
    } catch { /* ignore */ }
  }

  window.GeoMotion = { spring, project, rubberband, reducedMotion, haptic };
})();
