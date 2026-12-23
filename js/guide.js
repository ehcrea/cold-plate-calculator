/*
 * Getting started and learning: example gallery, animation controls, warm-up
 * playback on the temperature map, value explanations, and the lessons with a
 * prediction game. Every number comes from the solver and the current design.
 */
(function (root) {
  'use strict';

  const isNode = typeof module !== 'undefined' && module.exports;
  const Physics = isNode ? require('./physics.js') : root.Physics;
  const Data = isNode ? require('./data.js') : root.CPData;

  // ---------- Lesson calculations (pure) ----------

  /** 1D input: discrete sources count as their total power. */
  const lumped = (s) => (s.heatArea === 'sources'
    ? Object.assign({}, s, { mode: 'load', Q: s.sources.reduce((a, x) => a + x.P, 0) }) : s);

  /** Temperature steps from the hottest point down to the coolant inlet: [{ key, from, to }]. */
  function heatSteps(s, res, map) {
    let T, keys;
    if (s.heatArea === 'sources') {
      if (!map || !map.sources.length) return [];
      const hot = map.sources.reduce((a, r) => (r.Tj > a.Tj ? r : a));
      T = [hot.Tj, hot.Tcase, hot.Tplate, (s.Tin + map.Tout) / 2, s.Tin];
      keys = ['rjc', 'tim', 'plate', 'coolant'];
    } else {
      const Q = res.Q, r = res.resistances;
      T = [res.TsMax, res.TsMax - Q * (r.wall + r.spreading), s.Tin + Q * r.capacity, s.Tin];
      keys = ['wall', 'film', 'rise'];
    }
    return keys.map((key, i) => ({ key, from: T[i], to: T[i + 1] })).filter((x) => Math.abs(x.from - x.to) > 1e-6);
  }

  /** Thermal resistance, pressure drop and pump power at k times the flow, relative to the design. */
  function flowRatios(s, k) {
    const a = Physics.solve(lumped(s)), b = Physics.solve(Object.assign(lumped(s), { flow: s.flow * k }));
    return { Rth: b.Rth / a.Rth, dp: b.dp / a.dp, power: b.pumpPower / a.pumpPower, at: b };
  }

  /** One 24 × 4 mm flow passage, 200 mm long, divided into n channels at 1 L/min of water at 25 °C (laminar throughout). */
  function splitChannels(n) {
    const W = 0.024, b = 0.004, L = 0.2, Q = 1 / 60000;
    const a = W / n, A = a * b, Dh = 2 * a * b / (a + b);
    const pr = Physics.fluidProps('water', 25, 2e5), Pr = pr.cp * pr.mu / pr.k;
    const v = Q / (W * b), Re = pr.rho * v * Dh / pr.mu;
    const fl = Physics.channelFlow('rect', Math.min(a, b) / Math.max(a, b), Re, Pr, Dh, L, 1.5e-6 / Dh);
    const h = fl.Nu * pr.k / Dh, area = n * 2 * (a + b) * L;
    return { a, A, Dh, Re, h, area, hA: h * area, dp: fl.f * L / Dh * 0.5 * pr.rho * v * v };
  }

  /** The current plate with other coolants of the same kind (liquid or gas) at the same inlet volume flow. */
  function coolants(s, res) {
    const ids = Data.FLUIDS[s.fluid].phase === 'gas' ? Object.keys(Data.GASES) : ['water', 'eg30', 'eg50', 'pg50', 'pao'];
    if (!ids.includes(s.fluid)) ids.push(s.fluid);
    const flow = res.mdot / res.propsIn.rho;
    return ids.map((id) => {
      const r = Physics.solve(Object.assign({}, lumped(s), { fluid: id, flowMode: 'vol', flow }));
      return { id, Rth: r.Rth, dp: r.dp, freeze: Data.FLUIDS[id].freeze };
    }).filter((x) => isFinite(x.Rth));
  }

  /** The current plate with each channel layout, keeping the number of channel runs. */
  function layouts(s) {
    const runs = Physics.geometry(s).nRuns;
    return ['serpentine', 'parallelZ', 'parallelU'].map((layout) => {
      const change = layout === s.layout ? {} : { layout, count: runs, circuits: 1 };
      const st = Object.assign({}, lumped(s), change);
      const res = Physics.solve(st);
      return { layout, change, s: st, fits: res.Rth !== undefined, res };
    });
  }

  const nearest = (v, list) => list.reduce((best, x, i) => (Math.abs(Math.log(x / v)) < Math.abs(Math.log(list[best] / v)) ? i : best), 0);

  /** Prediction questions: options, index of the right one and the solver's value for this design. */
  function questions(s, res, map) {
    const out = [];
    const two = flowRatios(s, 2);
    out.push({ id: 'power', options: [2, 4, 7], answer: nearest(two.power, [2, 4, 7]), value: two.power });
    const drop = Math.max(0.1, 100 * (1 - two.Rth));
    out.push({ id: 'flow', options: [5, 20, 50], answer: nearest(drop, [5, 20, 50]), value: drop });
    const steps = heatSteps(s, res, map);
    if (steps.length > 1) {
      const i = steps.reduce((b, x, j) => (x.from - x.to > steps[b].from - steps[b].to ? j : b), 0);
      out.push({ id: 'step', options: steps.map((x) => x.key), answer: i, value: steps[i].from - steps[i].to });
    }
    if (s.material !== 'custom' && Data.MATERIALS[s.material].family !== 'cu') {
      const cu = Physics.solve(Object.assign({}, lumped(s), { material: 'cu110' }));
      const gain = Math.max(0.1, 100 * (1 - cu.Rth / res.Rth));
      out.push({ id: 'copper', options: [2, 15, 40], answer: nearest(gain, [2, 15, 40]), value: gain });
    }
    return out;
  }

  // ---------- Texts (English keys, translated when shown) ----------

  const STEP_NAMES = {
    rjc: 'Inside the component', tim: 'Thermal interface (TIM)', plate: 'Plate and convection', coolant: 'Coolant heating up',
    wall: 'Plate wall and spreading', film: 'Convection to coolant', rise: 'Coolant heating up',
  };
  const STEP_ADVICE = {
    rjc: 'This step belongs to the component itself. A better package or less power per component helps; a better cold plate does not.',
    tim: 'A thinner or more conductive interface material helps most here.',
    plate: 'More flow, more channel surface or a more conductive plate helps most here.',
    coolant: 'The coolant warms up noticeably. More flow helps most here.',
    wall: 'A thinner wall, closer channels or a more conductive plate helps most here.',
    film: 'More flow or more channel surface helps most here.',
    rise: 'The coolant warms up noticeably. More flow helps most here.',
  };
  const METRIC_HELP = {
    'Coolant temperature rise': 'How much the coolant warms up between inlet and outlet. A small rise keeps the plate even; a large one means the flow is low for this heat load.',
    'Channel velocity': 'Mean speed of the coolant in a channel. Faster flow transfers heat better, but pressure drop grows almost with the square of the speed and fast flow can erode soft metals.',
    'Reynolds number': 'Compares inertia with viscosity. Below about 2,300 the flow is laminar and moves in smooth layers; above about 4,000 it is turbulent and mixes, which carries heat away from the wall much faster.',
    'Prandtl number': 'A property of the coolant: how easily momentum spreads compared with heat. About 0.7 for gases, 3 to 10 for water, and 20 or more for cold glycol mixtures and oils.',
    'Heat transfer coeff.': 'Heat carried from the channel wall into the coolant per area and per degree of temperature difference. Higher is better. It rises with velocity and with smaller channels.',
    'Hydraulic diameter': 'Size of a round pipe that behaves like this channel. A smaller value gives better heat transfer and a higher pressure drop.',
    'Effective wetted area': 'Channel surface touched by the coolant, reduced by the fin efficiency because the tips of tall walls run cooler than their base.',
    'NTU / effectiveness': 'How close the coolant gets to the wall temperature before it leaves. Effectiveness near 100 % means the coolant is fully used, so only more flow can carry more heat.',
    'Max. component heat flux': 'Power of a component divided by its footprint. High values make the interface material and local spreading decisive.',
    'Average heat flux': 'Total heat divided by the heated area. It shows how demanding the design is for the channels below.',
    'Plate temperature spread': 'Difference between the hottest and coldest point of the plate surface. Battery cells age evenly only when this value is small.',
    'Hydraulic pump power': 'Pressure drop times volume flow: the power that goes into the coolant. The pump draws more than this because of its own losses.',
  };
  const LAYOUT_NAMES = { serpentine: 'Serpentine', parallelZ: 'Parallel · Z', parallelU: 'Parallel · U' };
  const LESSONS = [
    { id: 'heat', title: 'Follow the heat', text: 'Heat crosses several layers in series on its way to the coolant, and each layer costs a temperature step. The steps add up to the hottest temperature. Work on the largest step first, because improving a small one barely shows.' },
    { id: 'regime', title: 'Laminar or turbulent', text: 'In laminar flow the coolant slides in layers, so only the layer at the hot wall picks up heat. In turbulent flow eddies keep swapping warm coolant at the wall for cool coolant from the middle. Move the slider and watch how far the warm colour reaches.' },
    { id: 'flow', title: 'More flow, smaller gains', text: 'Extra flow lowers the temperature less and less, while the pump power climbs steeply. A good design stops where the next degree becomes expensive.' },
    { id: 'channels', title: 'Many small channels', text: 'Splitting the same passage into narrower channels adds wetted surface. Once they are narrow, the heat transfer coefficient rises too. The price is pressure drop, and very fine channels clog more easily and need a filter.' },
    { id: 'layout', title: 'Serpentine or parallel', text: 'A serpentine sends all coolant through one long channel: fast flow and high pressure drop. Parallel channels share the flow: low pressure drop, but the headers must be generous or some channels receive too little.' },
    { id: 'coolant', title: 'Choosing the coolant', text: 'Water carries heat best. Glycol protects against freezing but is thicker and conducts less. Oils such as PAO do not conduct electricity, and they need far more flow for the same result.' },
    { id: 'quiz', title: 'Predict your design', text: 'Guess first, then let the solver answer for the design you have open. The right answer can change from design to design.' },
  ];

  const pure = { heatSteps, flowRatios, splitChannels, coolants, layouts, questions, STEP_NAMES, STEP_ADVICE, METRIC_HELP, LAYOUT_NAMES, LESSONS };
  if (isNode) { module.exports = pure; return; }

  // ---------- Page ----------

  const $ = (id) => document.getElementById(id);
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* storage unavailable */ } },
  };
  function h(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }

  function init(ctx) {
    const { t } = ctx;
    const num = (v, d) => Units.fmtNumber(v, d);
    const times = (v) => '×' + num(v, v < 10 ? 2 : 0);

    // ----- Motion: one switch for all looping animation; off by default when the system asks for reduced motion -----
    const calm = matchMedia('(prefers-reduced-motion: reduce)');
    let moving = store.get('coldplate.motion') ? store.get('coldplate.motion') === 'on' : !calm.matches;
    let onMotion = null; // the open lesson's own animation loop
    function renderMotion() {
      document.documentElement.classList.toggle('still', !moving);
      $('motion').classList.toggle('playing', moving);
      $('motion-label').textContent = moving ? t('Pause animation') : t('Play animation');
      if (onMotion) onMotion();
    }
    $('motion').addEventListener('click', () => { moving = !moving; store.set('coldplate.motion', moving ? 'on' : 'off'); renderMotion(); });

    // Animations run only while their area is on screen.
    const zones = new IntersectionObserver((es) => {
      for (const e of es) e.target.classList.toggle('offscreen', !e.isIntersecting);
      if (onMotion) onMotion();
    }, { rootMargin: '80px' });
    document.querySelectorAll('.anim-zone').forEach((z) => zones.observe(z));

    // ----- Example gallery -----
    let galleryKey = '';
    function renderGallery() {
      const box = $('gallery'), app = ctx.current().app;
      const key = I18N.lang + getComputedStyle(document.documentElement).getPropertyValue('--cold');
      if (key !== galleryKey) {
        galleryKey = key;
        const left = box.scrollLeft;
        box.textContent = '';
        for (const [id, p] of Object.entries(Data.PRESETS)) {
          const b = h('button', 'example');
          b.type = 'button';
          b.dataset.preset = id;
          const pic = h('span', 'example-pic');
          b.append(pic, h('span', 'example-group', t(p.group)), h('span', 'example-name', t(p.name)));
          Drawing.thumb(pic, p.state);
          box.appendChild(b);
        }
        box.scrollLeft = left;
      }
      for (const b of box.children) b.setAttribute('aria-pressed', String(Data.PRESETS[b.dataset.preset].name === app));
    }
    $('gallery').addEventListener('click', (e) => { const b = e.target.closest('[data-preset]'); if (b) ctx.loadPreset(b.dataset.preset); });
    function showGallery(on) {
      $('gallery').hidden = !on;
      $('gallery-toggle').setAttribute('aria-expanded', String(on));
      $('gallery-toggle').textContent = on ? t('Hide examples') : t('Show examples');
    }
    $('gallery-toggle').addEventListener('click', () => {
      const on = $('gallery').hidden;
      store.set('coldplate.gallery', on ? 'on' : 'off');
      showGallery(on);
    });

    // ----- Section links and the result bar for small screens -----
    const nav = $('section-nav');
    const links = [...nav.querySelectorAll('a')];
    const goTo = (id) => $(id).scrollIntoView({ behavior: calm.matches ? 'auto' : 'smooth', block: 'start' });
    document.addEventListener('click', (e) => {
      const a = e.target.closest('.section-nav a, .intro a[href="#learn"]');
      if (!a) return;
      e.preventDefault();
      goTo(a.getAttribute('href').slice(1));
    });
    let ticking = false;
    function spy() {
      ticking = false;
      const line = nav.getBoundingClientRect().bottom + 40;
      let cur = links[0];
      for (const a of links) if ($(a.getAttribute('href').slice(1)).getBoundingClientRect().top <= line) cur = a;
      if (innerHeight + scrollY >= document.documentElement.scrollHeight - 4) cur = links[links.length - 1];
      for (const a of links) {
        if (a === cur) { if (!a.hasAttribute('aria-current')) { a.setAttribute('aria-current', 'true'); nav.scrollLeft = a.offsetLeft - 40; } }
        else a.removeAttribute('aria-current');
      }
    }
    addEventListener('scroll', () => { if (!ticking) { ticking = true; requestAnimationFrame(spy); } }, { passive: true });
    // The section links stick right below the toolbar, whose height depends on language and width.
    new ResizeObserver(() => {
      const top = document.querySelector('.topbar');
      const stuck = getComputedStyle(top).position === 'sticky';
      document.documentElement.style.setProperty('--top', (stuck ? top.offsetHeight : 0) + 'px');
    }).observe(document.querySelector('.topbar'));

    const bar = $('result-bar');
    let heroSeen = false, formSeen = false;
    const showBar = () => { bar.hidden = heroSeen || !formSeen; };
    new IntersectionObserver((es) => { heroSeen = es[es.length - 1].isIntersecting; showBar(); }).observe($('hero'));
    new IntersectionObserver((es) => { formSeen = es[es.length - 1].isIntersecting; showBar(); }).observe($('form'));
    bar.addEventListener('click', () => goTo('hero'));
    function renderBar() {
      const hd = ctx.headline(), { res } = ctx.current();
      bar.textContent = '';
      const a = h('span', 'rb-main');
      a.append(h('span', 'rb-label', hd.label), h('b', '', hd.value));
      bar.appendChild(a);
      if (hd.valid && res.ok) {
        const b = h('span', 'rb-main');
        b.append(h('span', 'rb-label', t('Pressure drop')), h('b', '', Units.format('dpressure', res.dp)));
        bar.appendChild(b);
      }
      bar.appendChild(h('span', 'rb-go', '↓'));
    }

    // ----- Explanations of result values -----
    let metric = null;
    function renderMetricHelp() {
      const box = $('metric-help');
      box.classList.toggle('open', !!metric);
      box.textContent = '';
      if (metric) box.append(h('b', '', t(metric)), ' ' + t(METRIC_HELP[metric]));
      else box.textContent = t('Select a value with a dotted underline to see what it means.');
      for (const b of $('metrics').querySelectorAll('[data-metric]')) b.setAttribute('aria-expanded', String(b.dataset.metric === metric));
    }
    $('metrics').addEventListener('click', (e) => {
      const b = e.target.closest('[data-metric]');
      if (!b) return;
      metric = metric === b.dataset.metric ? null : b.dataset.metric;
      renderMetricHelp();
    });

    // ----- Warm-up playback: the transient 2D model from coolant temperature to steady state -----
    let warm = 0; // token of the running playback
    function warmIdle() {
      $('warmup').textContent = t('Play warm-up');
      $('warm-track').hidden = true;
      $('warm-note').textContent = t('Starts at coolant temperature with full load.');
    }
    function stopWarm(redraw) {
      if (!warm) return;
      warm = 0;
      warmIdle();
      if (redraw) ctx.redrawMap();
    }
    const fmtTime = (s) => (s < 120 ? `${num(s, s < 10 ? 1 : 0)} s` : s < 7200 ? `${num(s / 60, 1)} min` : `${num(s / 3600, 1)} h`);
    let warmCount = 0;
    $('warmup').addEventListener('click', () => {
      if (warm) { stopWarm(true); return; }
      const { s, res, map, mapView } = ctx.current();
      if (!map || !mapView) return;
      const token = warm = ++warmCount;
      const M = ctx.Physics2D.buildModel(s, res, { Q: map.Qtotal });
      const st = ctx.Physics2D.initState(M);
      // Stored heat divided by power: the time scale of the whole warm-up.
      let stored = 0;
      for (let k = 0; k < M.n; k++) stored += M.Ccell[k] * (map.T[k] - s.Tin);
      M.parts.forEach((p, i) => { if (p.C) stored += p.C * (map.sources[i].Tcase - s.Tin); });
      const steps = ctx.Physics2D.stepSizes(7 * stored / map.Qtotal, 90, 0.0015);
      const { svg, image } = mapView;
      svg.classList.add('warming');
      const labels = [...svg.querySelectorAll('.src-shape')].map((n) => [n.dataset.i, n.querySelector('.src-label.sub')]);
      $('warmup').textContent = t('Stop');
      $('warm-track').hidden = false;
      let i = 0, time = 0, settled = 0; // settled: time to 98 % of the final temperature rise
      const frame = () => {
        if (warm !== token) return;
        if (i >= steps.length) { stopWarm(true); $('warm-note').textContent = t('98 % of the final temperature rise after about {time}.', { time: fmtTime(settled || time) }); return; }
        const t0 = performance.now();
        ctx.Physics2D.relax(M, st, 1, steps[i], { T: st.T.slice(), Ts: st.Ts.slice() });
        time += steps[i++];
        image.setAttribute('href', Drawing.mapPicture(st.T, M.grid, map.Tmin, map.Tmax));
        const r = ctx.Physics2D.results(M, st, 1);
        if (!settled && r.Tmax - s.Tin >= 0.98 * (map.Tmax - s.Tin)) settled = time;
        for (const [j, n] of labels) if (n) n.textContent = 'Tj ' + Units.format('temp', r.sources[j].Tj, { digits: 0 });
        $('warm-fill').style.width = (100 * i / steps.length) + '%';
        $('warm-note').textContent = t('{time} after start · hottest point {T}', { time: fmtTime(time), T: Units.format('temp', r.Tmax) });
        setTimeout(frame, Math.max(0, 60 - (performance.now() - t0)));
      };
      frame();
    });

    // ----- Lessons -----
    let open = LESSONS[0].id, answers = {}, designKey = '', flowK = 1, splitN = 6;
    const tabs = $('lesson-tabs');
    function renderTabs() {
      tabs.textContent = '';
      LESSONS.forEach((l, i) => {
        const b = h('button', 'lesson-tab');
        b.type = 'button'; b.id = 'tab-' + l.id; b.dataset.lesson = l.id;
        b.setAttribute('role', 'tab');
        b.setAttribute('aria-controls', 'lesson');
        b.setAttribute('aria-selected', String(l.id === open));
        b.tabIndex = l.id === open ? 0 : -1;
        b.append(h('span', 'lesson-n', l.id === 'quiz' ? '?' : String(i + 1)), h('span', '', t(l.title)));
        tabs.appendChild(b);
      });
      $('lesson').setAttribute('aria-labelledby', 'tab-' + open);
    }
    function openLesson(id, focus) {
      open = id;
      renderTabs();
      renderLesson();
      const b = $('tab-' + id);
      if (focus) b.focus({ preventScroll: true });
      tabs.scrollLeft = b.offsetLeft - 16;
    }
    tabs.addEventListener('click', (e) => { const b = e.target.closest('[data-lesson]'); if (b) openLesson(b.dataset.lesson, true); });
    tabs.addEventListener('keydown', (e) => {
      const d = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
      if (!d) return;
      e.preventDefault();
      const i = LESSONS.findIndex((l) => l.id === open);
      openLesson(LESSONS[(i + d + LESSONS.length) % LESSONS.length].id, true);
    });

    function slider(parent, label, { min, max, step, value }, onChange) {
      const wrap = h('label', 'lesson-slider');
      const head = h('span', 'ls-head');
      const out = h('output', '');
      head.append(h('span', '', label), out);
      const inp = h('input');
      Object.assign(inp, { type: 'range', min, max, step, value });
      wrap.append(head, inp);
      parent.appendChild(wrap);
      const run = () => { out.textContent = onChange(+inp.value); inp.setAttribute('aria-valuetext', out.textContent); };
      inp.addEventListener('input', run);
      return run;
    }
    /** Rows of name, value and bar; returns a function that updates them. */
    function barRows(parent, names, slots) {
      const box = h('div', 'bars');
      const rows = names.map((name, i) => {
        const r = h('div', 'bar-row'), track = h('span', 'bar-track'), fill = h('span', 'bar-fill s' + (slots ? slots[i] : 1)), v = h('span', 'bar-val');
        track.appendChild(fill);
        r.append(h('span', 'bar-name', name), track, v);
        box.appendChild(r);
        return { r, fill, v };
      });
      parent.appendChild(box);
      return { rows, set: (vals) => vals.forEach(([w, text], i) => { rows[i].fill.style.width = (100 * Math.min(1, Math.max(0, w))).toFixed(1) + '%'; rows[i].v.textContent = text; }) };
    }
    function useButton(patch, label) {
      const b = h('button', 'btn btn-small', label || t('Use'));
      b.type = 'button';
      b.addEventListener('click', () => ctx.patch(patch));
      return b;
    }

    const SVG = 'http://www.w3.org/2000/svg';
    const svgEl = (tag, attrs, parent) => { const n = document.createElementNS(SVG, tag); for (const k in attrs) n.setAttribute(k, attrs[k]); if (parent) parent.appendChild(n); return n; };

    const VIEWS = {
      heat(vis, side, { s, res, map }) {
        const steps = heatSteps(s, res, map);
        if (!steps.length) { vis.appendChild(h('p', '', t('Add a heat source to see the temperature map.'))); return; }
        const W = 560, H = 270, x0 = 16, x1 = W - 16, y0 = 34, y1 = H - 30;
        const Tmax = Math.max(...steps.map((q) => q.from)), Tmin = s.Tin;
        const Y = (T) => y1 - (y1 - y0) * (T - Tmin) / Math.max(1e-9, Tmax - Tmin);
        const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'stairs', role: 'img', 'aria-label': t('Follow the heat') }, vis);
        const bw = (x1 - x0) / (steps.length + 1);
        const cold = Drawing.cssColor('--cold'), hot = Drawing.cssColor('--hot');
        const heat = (T) => Drawing.mix(cold, hot, (T - Tmin) / Math.max(1e-9, Tmax - Tmin));
        const big = steps.reduce((a, q) => (q.from - q.to > a.from - a.to ? q : a));
        const pts = [[x0, Y(steps[0].from)]];
        const levels = [steps[0].from, ...steps.map((q) => q.to)];
        levels.forEach((T, i) => {
          const x = x0 + i * bw, y = Y(T);
          svgEl('rect', { x, y, width: bw + 0.5, height: Math.max(2, H - 14 - y), fill: heat(T), class: 'stair' }, svg);
          const tx = svgEl('text', { x: x + bw / 2, y: y - 12, class: 'stair-T', 'text-anchor': 'middle' }, svg);
          tx.textContent = Units.format('temp', T);
          pts.push([x, y - 4], [x + bw, y - 4]);
        });
        // Step numbers beside each riser match the list.
        steps.forEach((q, i) => {
          const n = svgEl('text', { x: x0 + (i + 1) * bw - 9, y: Math.min(H - 20, (Y(q.from) + Y(q.to)) / 2 + 5), class: 'stair-n', 'text-anchor': 'end' }, svg);
          n.textContent = String(i + 1);
        });
        Drawing.flowLine(svg, pts.slice(1).map((p) => p.join(',')).join(' '), 1, 5, { class: 'flow-dash heat-dash' });
        const list = h('ol', 'step-list');
        steps.forEach((q) => {
          const li = h('li', q === big ? 'big' : '');
          li.append(h('span', '', t(STEP_NAMES[q.key])), h('b', '', Units.format('dtemp', q.from - q.to)));
          list.appendChild(li);
        });
        side.appendChild(list);
        const tip = h('p', 'takeaway');
        tip.append(h('b', '', t('Largest step: {name}', { name: t(STEP_NAMES[big.key]) }) + '. '), t(STEP_ADVICE[big.key]));
        side.appendChild(tip);
      },

      regime(vis, side, { s, res }) {
        const g = res.geometry, pr = res.props;
        const cv = h('canvas', 'flow-canvas');
        cv.setAttribute('role', 'img');
        cv.setAttribute('aria-label', t('Laminar or turbulent'));
        vis.appendChild(cv);
        vis.appendChild(h('p', 'lesson-cap', t('Side view of a channel. The upper wall is heated.')));
        const X = 560, Y = 220, dpr = Math.min(2, devicePixelRatio || 1);
        cv.width = X * dpr; cv.height = Y * dpr;
        const c = cv.getContext('2d');
        c.scale(dpr, dpr);
        const col = (n) => Drawing.cssColor(n);
        const cold = col('--cold'), hot = col('--hot'), wall = col('--plate'), line = col('--text-2'), bg = col('--surface-2');
        let mixing = 0, speed = 1;
        // y runs from the heated wall (0) to the opposite wall (1); each dot remembers the heat it has picked up.
        const born = (x) => ({ x, y: 0.03 + 0.94 * Math.random(), w: 0, T: 0 });
        const dots = Array.from({ length: 150 }, () => born(Math.random()));
        const profile = (y) => { const d = Math.abs(2 * y - 1); return (1 - mixing) * 1.5 * (1 - d * d) + mixing * 1.22 * Math.pow(Math.max(0.001, 1 - d), 1 / 7); };
        const step = (dt) => {
          for (const p of dots) {
            p.x += dt * 0.16 * speed * Math.max(0.08, profile(p.y));
            p.w += (Math.random() - 0.5) * Math.sqrt(dt) * 9 * mixing - p.w * dt * 3;
            p.y += p.w * dt * 0.55;
            if (p.y < 0.02) { p.y = 0.02; p.w = Math.abs(p.w); }
            if (p.y > 0.98) { p.y = 0.98; p.w = -Math.abs(p.w); }
            if (p.y < 0.13) p.T += (1 - p.T) * dt * 2.2; else p.T -= p.T * dt * 0.05;
            if (p.x > 1.02) Object.assign(p, born(-0.02));
          }
        };
        const top = 26, bot = Y - 26;
        const draw = () => {
          c.fillStyle = bg; c.fillRect(0, 0, X, Y);
          c.fillStyle = wall; c.fillRect(0, 0, X, top); c.fillRect(0, bot, X, Y - bot);
          c.fillStyle = hot; c.fillRect(0, top - 5, X, 5);
          for (const p of dots) {
            c.fillStyle = Drawing.mix(cold, hot, p.T);
            c.beginPath(); c.arc(p.x * X, top + 5 + p.y * (bot - top - 10), 4.2, 0, 7); c.fill();
          }
          // Velocity profile.
          c.strokeStyle = line; c.lineWidth = 2; c.beginPath();
          for (let i = 0; i <= 40; i++) { const y = i / 40; c.lineTo(X * 0.62 + 62 * (i === 0 || i === 40 ? 0 : profile(y)), top + y * (bot - top)); }
          c.stroke();
          c.lineWidth = 1; c.beginPath(); c.moveTo(X * 0.62, top); c.lineTo(X * 0.62, bot); c.stroke();
        };
        let raf = 0, last = 0;
        const loop = (now) => {
          if (!cv.isConnected || !moving || $('lesson').classList.contains('offscreen')) { raf = 0; return; }
          step(Math.min(0.05, (now - last) / 1000)); last = now;
          draw();
          raf = requestAnimationFrame(loop);
        };
        onMotion = () => { if (!raf && moving && cv.isConnected) { last = performance.now(); raf = requestAnimationFrame(loop); } };
        const out = h('dl', 'lesson-nums');
        const cell = (k) => { const d = h('div'), dd = h('dd'); d.append(h('dt', '', k), dd); out.appendChild(d); return dd; };
        const oR = cell(t('Flow regime')), oN = cell(t('Nusselt number')), oH = cell(t('Heat transfer coeff.'));
        const clampRe = Math.min(30000, Math.max(300, res.Re));
        const run = slider(side, t('Reynolds number'), { min: Math.log10(300), max: Math.log10(30000), step: 0.01, value: Math.log10(clampRe) }, (v) => {
          let Re = Math.pow(10, v);
          if (Math.abs(v - Math.log10(clampRe)) < 0.006) Re = clampRe;
          const fl = ctx.Physics.channelFlow(s.shape, g.alpha, Re, res.Pr, g.Dh, Math.max(g.straight, g.Dh), s.roughness / g.Dh);
          mixing = fl.regime === 'Laminar' ? 0 : fl.regime === 'Turbulent' ? 1 : (Re - 2300) / 1700;
          speed = 0.6 + 1.5 * (v - 2.47) / 2;
          oR.textContent = t(fl.regime);
          oN.textContent = num(fl.Nu, 1);
          oH.textContent = Units.format('htc', fl.Nu * pr.k / g.Dh, { digits: Units.system === 'SI' ? 0 : 1 });
          // Let the picture settle to the new state, also when animation is off.
          if (!raf) { for (let i = 0; i < 240; i++) step(0.03); draw(); }
          return num(Re, 0);
        });
        side.appendChild(out);
        side.appendChild(h('p', 'takeaway', t('Your design runs at Re {Re}: {regime}.', { Re: num(res.Re, 0), regime: t(res.regime).toLocaleLowerCase(I18N.locale) })));
        run();
        onMotion();
      },

      flow(vis, side, { state, s, res }) {
        const bars = barRows(vis, [t('Thermal resistance (1D)'), t('Pressure drop'), t('Hydraulic pump power')], [1, 4, 2]);
        vis.classList.add('pad');
        vis.appendChild(h('p', 'lesson-cap', t('Bars are relative to your design (×1).')));
        const tip = h('p', 'takeaway');
        const act = h('div', 'lesson-act');
        const run = slider(side, t('Flow compared with your design'), { min: -2, max: 2, step: 0.05, value: Math.log2(flowK) }, (v) => {
          flowK = Math.pow(2, v);
          const r = flowRatios(s, flowK);
          const top = Math.max(2, r.power, r.dp, r.Rth);
          bars.set([r.Rth, r.dp, r.power].map((q) => [q / top, times(q)]));
          const pct = 100 * (r.Rth - 1);
          tip.textContent = Math.abs(v) < 0.01 ? t('Move the slider to change the flow.')
            : t('{q}: thermal resistance {pct}, pump power {p}.', { q: Units.format('volflow', res.volFlow * flowK), pct: (pct > 0 ? '+' : '−') + I18N.pct(num(Math.abs(pct), 0)), p: times(r.power) });
          act.textContent = '';
          if (state.flowSource !== 'pump' && Math.abs(v) > 0.01) act.appendChild(useButton({ flow: state.flow * flowK }, t('Apply to design')));
          return times(flowK);
        });
        side.append(tip, act);
        run();
      },

      channels(vis, side) {
        const W = 560, H = 150, m = 28;
        const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'split', role: 'img', 'aria-label': t('Many small channels') }, vis);
        const g = svgEl('g', {}, svg);
        const base = splitChannels(1);
        const bars = barRows(vis, [t('Wetted surface'), t('Heat transfer coeff.'), t('Heat removed per degree'), t('Pressure drop')], [3, 1, 1, 4]);
        const tip = h('p', 'takeaway');
        const run = slider(side, t('Number of channels'), { min: 1, max: 24, step: 1, value: splitN }, (n) => {
          splitN = n;
          g.textContent = '';
          const web = n > 1 ? Math.min(8, 150 / n) : 0, cw = (W - 2 * m - web * (n - 1)) / n;
          svgEl('rect', { x: 4, y: 22, width: W - 8, height: H - 32, rx: 4, class: 'plate' }, g);
          for (let i = 0; i < 9; i++) {
            const a = svgEl('path', { d: `M${40 + i * 60} 0v14m-4-5l4 6l4-6`, class: 'heat-arrow heat-move' }, g);
            a.style.animationDelay = (-0.23 * (i * 4 % 9)) + 's';
          }
          for (let i = 0; i < n; i++) svgEl('rect', { x: m + i * (cw + web), y: 42, width: cw, height: 76, class: 'channel-cut' }, g);
          const r = splitChannels(n);
          const q = [r.area / base.area, r.h / base.h, r.hA / base.hA, r.dp / base.dp], top = Math.max(2, ...q);
          bars.set(q.map((v) => [v / top, times(v)]));
          tip.textContent = t('{n} channels, {a} wide: {h} the heat removal for {p} the pressure drop.', { n: String(n), a: Units.format('length', r.a), h: times(q[2]), p: times(q[3]) });
          return String(n);
        });
        side.append(tip, h('p', 'lesson-cap', t('Example passage: 24 × 4 mm in total, 200 mm long, 1 L/min of water. Walls between the channels are ignored.')));
        run();
      },

      layout(vis, side, { s }) {
        const box = h('div', 'layouts');
        const all = layouts(s);
        const vmax = Math.max(...all.filter((x) => x.fits).map((x) => x.res.v));
        for (const x of all) {
          const card = h('div', 'layout-card' + (x.layout === s.layout ? ' current' : ''));
          card.appendChild(h('b', '', t(LAYOUT_NAMES[x.layout])));
          const pic = h('div', 'layout-pic');
          card.appendChild(pic);
          if (x.fits) {
            const v = x.res.v * 2 / Math.max(2, vmax);
            Drawing.thumb(pic, x.s, { w: 180, h: 120, geometry: x.res.geometry, flow: x.res.dist ? x.res.dist.frac.map((f) => f * v) : [v], sources: false });
            const dl = h('dl');
            for (const [k, val] of [[t('Pressure drop'), Units.format('dpressure', x.res.dp)], [t('Channel velocity'), Units.format('velocity', x.res.v)],
              [t('Weakest channel'), I18N.pct(num(100 * (x.res.dist ? x.res.dist.min : 1), 0))]]) dl.append(h('dt', '', k), h('dd', '', val));
            card.appendChild(dl);
          } else pic.appendChild(h('p', 'lesson-cap', t('Does not fit this plate.')));
          card.appendChild(x.layout === s.layout ? h('span', 'chip', t('Your design')) : x.fits ? useButton(x.change) : h('span'));
          box.appendChild(card);
        }
        vis.appendChild(box);
        side.appendChild(h('p', 'takeaway', t('Weakest channel: the lowest channel flow compared with the average. Below about 80 %, that part of the plate runs warmer.')));
      },

      coolant(vis, side, { state, s, res }) {
        vis.classList.add('pad');
        const list = coolants(s, res), top = Math.max(...list.map((x) => x.Rth));
        vis.appendChild(h('p', 'lesson-cap', t('Thermal resistance of your plate at {q}. Shorter is better.', { q: Units.format('volflow', res.mdot / res.propsIn.rho) })));
        const bars = barRows(vis, list.map((x) => t(Data.FLUIDS[x.id].name)));
        bars.set(list.map((x) => [x.Rth / top, Units.format('rth', x.Rth, { digits: 4 })]));
        const flow = res.mdot / res.propsIn.rho;
        list.forEach((x, i) => {
          const r = bars.rows[i].r;
          r.classList.toggle('current', x.id === s.fluid);
          r.querySelector('.bar-name').appendChild(h('small', '', [
            x.freeze !== undefined ? t('freezes at {T}', { T: Units.format('temp', x.freeze) }) : '', `Δp ${Units.format('dpressure', x.dp)}`].filter(Boolean).join(' · ')));
          if (x.id === s.fluid) r.appendChild(h('span', 'chip', t('Your design')));
          else r.appendChild(useButton(state.flowSource === 'pump' ? { fluid: x.id } : { fluid: x.id, flowMode: 'vol', flow }));
        });
        side.appendChild(h('p', 'takeaway', t('At atmospheric pressure, air holds over three thousand times less heat per litre than water. Gas-cooled plates therefore need far more volume flow.')));
      },

      quiz(vis, side, { s, res, map }) {
        const qs = questions(s, res, map);
        const ask = { power: t('You double the flow. What happens to the hydraulic pump power?'), flow: t('You double the flow. How much does the thermal resistance of the plate fall?'),
          step: t('Which layer costs the most degrees in your design?'), copper: t('You make the plate from copper. How much does its thermal resistance fall?') };
        const lessonOf = { power: 'flow', flow: 'flow', step: 'heat', copper: 'heat' };
        const label = (q, o) => (q.id === 'power' ? t('About ×{n}', { n: String(o) }) : q.id === 'step' ? t(STEP_NAMES[o]) : t('About {pct}', { pct: I18N.pct(o) }));
        const shown = (q) => (q.id === 'power' ? times(q.value) : q.id === 'step' ? Units.format('dtemp', q.value) : I18N.pct(num(q.value, q.value < 10 ? 1 : 0)));
        for (const q of qs) {
          const box = h('fieldset', 'quiz-q');
          box.appendChild(h('legend', '', ask[q.id]));
          const opts = h('div', 'quiz-opts');
          const given = answers[q.id];
          q.options.forEach((o, i) => {
            const b = h('button', 'btn quiz-opt', label(q, o));
            b.type = 'button';
            if (given !== undefined) {
              b.disabled = true;
              if (i === q.answer) { b.classList.add('right'); b.textContent = '✓ ' + b.textContent; }
              else if (i === given) { b.classList.add('wrong'); b.textContent = '✕ ' + b.textContent; }
            }
            b.addEventListener('click', () => { answers[q.id] = i; renderLesson(); $('lesson').focus({ preventScroll: true }); });
            opts.appendChild(b);
          });
          box.appendChild(opts);
          if (given !== undefined) {
            const p = h('p', 'quiz-a', (given === q.answer ? t('Right. The solver gives {v}.', { v: shown(q) }) : t('Not quite. The solver gives {v}.', { v: shown(q) })) + ' ');
            const a = h('button', 'link', t('See the lesson'));
            a.type = 'button';
            a.addEventListener('click', () => openLesson(lessonOf[q.id], true));
            p.appendChild(a);
            box.appendChild(p);
          }
          vis.appendChild(box);
        }
        const done = qs.filter((q) => answers[q.id] !== undefined);
        const score = h('p', 'takeaway');
        score.setAttribute('role', 'status');
        score.textContent = done.length ? t('{a} of {b} right so far.', { a: String(done.filter((q) => answers[q.id] === q.answer).length), b: String(done.length) }) : t('Answers use the 1D model for your design.');
        side.appendChild(score);
        if (done.length === qs.length) {
          const b = h('button', 'btn btn-small', t('Start again'));
          b.type = 'button';
          b.addEventListener('click', () => { answers = {}; renderLesson(); });
          side.appendChild(b);
        }
      },
    };

    function renderLesson() {
      const box = $('lesson'), cur = ctx.current();
      const l = LESSONS.find((x) => x.id === open);
      onMotion = null;
      box.textContent = '';
      box.dataset.lesson = open;
      const side = h('div', 'lesson-side'), vis = h('div', 'lesson-vis');
      side.append(h('h3', '', t(l.title)), h('p', '', t(l.text)));
      box.append(vis, side);
      if (!cur.res || !cur.res.ok) { vis.appendChild(h('p', '', t('No results — resolve the errors above.'))); return; }
      VIEWS[open](vis, side, cur);
    }

    warmIdle();
    let langSeen = null;

    return {
      /** Called after every calculation, language, unit or theme change. */
      render() {
        const cur = ctx.current();
        stopWarm(false);
        const key = JSON.stringify([cur.state, Units.system]);
        if (key !== designKey) { answers = {}; flowK = 1; designKey = key; }
        if (langSeen !== I18N.lang) { langSeen = I18N.lang; renderTabs(); showGallery(store.get('coldplate.gallery') !== 'off'); }
        warmIdle();
        $('warmup').disabled = !cur.map;
        renderMotion();
        renderGallery();
        renderBar();
        renderMetricHelp();
        renderLesson();
        spy();
        if (location.hash === '#learn' && !this.jumped) { this.jumped = true; $('learn').scrollIntoView(); }
      },
    };
  }

  root.Guide = Object.assign(pure, { init });
})(typeof window !== 'undefined' ? window : globalThis);
