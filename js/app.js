/*
 * UI controller: binds the form to an SI state object, runs the solver and
 * renders results, drawings and charts.
 */
(function () {
  'use strict';

  const { FLUIDS, LIQUIDS, GASES, MATERIALS, PRESETS, PUMPS, DEFAULT_PUMP, TIMS, DEFAULT_CUSTOM_FLUID } = CPData;
  const t = I18N.t;
  const STORE_KEY = 'coldplate.v1';
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  let state = clone(PRESETS.inverter.state);
  let currentApp = PRESETS.inverter.name;
  state.kCustom = MATERIALS.custom.k;
  state.rhoCustom = MATERIALS.custom.rho;
  state.cpCustom = MATERIALS.custom.cp;
  state.flowSource = 'fixed';
  state.customFluid = clone(DEFAULT_CUSTOM_FLUID);
  state.pump = clone(DEFAULT_PUMP);

  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  const isGas = () => FLUIDS[state.fluid].phase === 'gas';
  const flowQty = () => ({ vol: 'volflow', mass: 'massflow', std: 'stdflow' }[state.flowMode]);
  // Flow quantity for charts: a pump curve is always in volume flow.
  const chartFlowQty = () => (state.flowSource === 'pump' ? 'volflow' : flowQty());

  // ---------- Setup ----------

  /** Fill the data-driven selects (re-run when the language changes). */
  function populateSelects() {
    // Presets grouped by application area, in the order the groups are listed in the data.
    const preset = $('#preset');
    while (preset.children.length > 1) preset.removeChild(preset.lastChild);
    const byGroup = new Map([...new Set(Object.values(CPData.PRESET_GROUPS))].map((g) => [g, []]));
    for (const [id, p] of Object.entries(PRESETS)) {
      if (!byGroup.has(p.group)) byGroup.set(p.group, []);
      byGroup.get(p.group).push([id, p]);
    }
    for (const [group, items] of byGroup) {
      const og = document.createElement('optgroup');
      og.label = t(group);
      for (const [id, p] of items) og.appendChild(new Option(t(p.name), id));
      preset.appendChild(og);
    }

    const mat = $('#material');
    mat.textContent = '';
    for (const [id, m] of Object.entries(MATERIALS)) mat.add(new Option(t(m.name), id));

    const pp = $('#pump-preset');
    pp.textContent = '';
    for (const [id, p] of Object.entries(PUMPS)) pp.add(new Option(t(p.name), id));
    pp.add(new Option(t('Custom curve'), 'custom'));

    const lang = $('#lang');
    lang.textContent = '';
    for (const [id, l] of Object.entries(I18N.LANGS)) lang.add(new Option(l.name, id));
    lang.value = I18N.lang;

    const fl = $('#fluid');
    fl.textContent = '';
    const aqueous = Object.keys(LIQUIDS).filter((id) => !LIQUIDS[id].dielectric && !LIQUIDS[id].custom);
    const dielectric = Object.keys(LIQUIDS).filter((id) => LIQUIDS[id].dielectric);
    const groups = [['Water & glycols', aqueous], ['Dielectric fluids & oils', dielectric], ['Gases', Object.keys(GASES)], ['Other', ['custom']]];
    for (const [label, ids] of groups) {
      const og = document.createElement('optgroup');
      og.label = t(label);
      for (const id of ids) og.appendChild(new Option(t(FLUIDS[id].name), id));
      fl.appendChild(og);
    }
  }

  function displayNumber(v) {
    if (!isFinite(v)) return '';
    return String(+v.toPrecision(4));
  }

  /** Write state values into the form in the active unit system. */
  function renderInputs() {
    for (const inp of $$('[data-key]')) {
      const key = inp.dataset.key;
      const val = state[key];
      if (inp.type === 'checkbox') { inp.checked = !!val; continue; }
      if (inp.tagName === 'SELECT') { inp.value = val; continue; }
      const q = inp.dataset.q;
      inp.classList.remove('bad');
      if (key === 'headerDepth' && !(val > 0)) { inp.value = ''; continue; }
      if (q === 'int') inp.value = val;
      else if (q === 'flow') inp.value = displayNumber(Units.toDisplay(flowQty(), val));
      else inp.value = displayNumber(Units.toDisplay(q, val));
    }
    for (const inp of $$('[data-cf]')) inp.value = displayNumber(Units.toDisplay(inp.dataset.q, state.customFluid[inp.dataset.cf]));
    for (const span of $$('[data-unit]')) span.textContent = `(${Units.label(span.dataset.unit)})`;
    $('#flow-unit').textContent = `(${Units.label(flowQty())})`;
    renderSources();
    renderPump();
    syncControls();
  }

  // ---------- Pump curve editor ----------

  function renderPump() {
    const P = state.pump;
    $('#pump-preset').value = P.preset in PUMPS ? P.preset : 'custom';
    const box = $('#pump-points');
    box.textContent = '';
    P.points.forEach((pt, i) => {
      const row = document.createElement('div');
      row.className = 'pt-row';
      [['volflow', 0, t('Flow')], ['dpressure', 1, t('Pressure rise')]].forEach(([q, col, lab]) => {
        const inp = document.createElement('input');
        inp.type = 'number'; inp.step = 'any'; inp.min = '0';
        inp.dataset.pt = i; inp.dataset.col = col; inp.dataset.q = q;
        inp.setAttribute('aria-label', `${lab}, point ${i + 1}`);
        inp.value = displayNumber(Units.toDisplay(q, pt[col]));
        row.appendChild(inp);
      });
      const del = document.createElement('button');
      del.type = 'button'; del.className = 'icon-btn'; del.dataset.delpt = i; del.title = t('Remove point'); del.textContent = '✕';
      del.disabled = P.points.length <= 2;
      row.appendChild(del);
      box.appendChild(row);
    });
    for (const inp of $$('[data-pump]')) inp.value = displayNumber(Units.toDisplay(inp.dataset.q, P[inp.dataset.pump]));
  }

  function onPumpInput(inp) {
    const d = parseFloat(inp.value);
    if (!isFinite(d) || d < 0) { inp.classList.add('bad'); return; }
    inp.classList.remove('bad');
    const v = Units.fromDisplay(inp.dataset.q, d);
    if (inp.dataset.pump) state.pump[inp.dataset.pump] = v;
    else {
      state.pump.points[+inp.dataset.pt][+inp.dataset.col] = v;
      state.pump.preset = 'custom';
      $('#pump-preset').value = 'custom';
    }
    schedule();
  }

  function setPumpPreset(id) {
    if (!PUMPS[id]) { state.pump.preset = 'custom'; return; }
    state.pump.preset = id;
    state.pump.points = PUMPS[id].points.map((p) => p.slice());
  }

  function bindPumpEvents() {
    $('#pump-preset').addEventListener('change', (e) => { setPumpPreset(e.target.value); renderPump(); schedule(); });
    $('#add-point').addEventListener('click', () => {
      const pts = state.pump.points.slice().sort((a, b) => a[0] - b[0]);
      const last = pts[pts.length - 1];
      state.pump.points = pts.concat([[last[0] * 1.2, last[1] * 0.5]]);
      state.pump.preset = 'custom';
      renderPump();
      schedule();
    });
    $('#pump-points').addEventListener('click', (e) => {
      const b = e.target.closest('[data-delpt]');
      if (!b || state.pump.points.length <= 2) return;
      state.pump.points.splice(+b.dataset.delpt, 1);
      state.pump.preset = 'custom';
      renderPump();
      schedule();
    });
  }

  // ---------- Heat sources editor ----------

  const SRC_FIELDS = [
    // [key, label, quantity, row]
    ['P', 'Power', 'power', 0], ['Tlimit', 'Temp. limit', 'temp', 0], ['rjc', 'R<sub>jc</sub>', 'rth', 0], ['cth', 'Heat capacity', 'heatcap', 0],
    ['x', 'x', 'length', 1], ['y', 'y', 'length', 1], ['w', 'Length', 'length', 1], ['h', 'Width', 'length', 1],
    ['tim', 'Thickness', 'length', 3], ['kTim', 'k', 'conductivity', 3], ['rcTim', 'R<sub>contact</sub>', 'impedance', 3],
  ];

  /** Total TIM thermal impedance (m²K/W) and resistance (K/W) of a source. */
  function timOf(src) {
    const z = (src.tim > 0 && src.kTim > 0 ? src.tim / src.kTim : 0) + (src.rcTim || 0);
    return { z, R: z / (src.w * src.h) };
  }

  function newSource() {
    const n = state.sources.length + 1;
    const g = TIMS.grease;
    return { name: t('Source {n}', { n }), P: 200, x: state.L / 2, y: state.W / 2, w: Math.min(0.05, state.L / 3), h: Math.min(0.05, state.W / 3),
      timType: 'grease', tim: g.t, kTim: g.k, rcTim: g.rc, rjc: 0, Tlimit: 125, cth: 0 };
  }

  function renderSources() {
    const list = $('#sources-list');
    list.textContent = '';
    state.sources.forEach((src, i) => {
      const card = document.createElement('div');
      card.className = 'src';
      card.dataset.i = i;
      const head = document.createElement('div');
      head.className = 'src-head';
      const name = document.createElement('input');
      name.type = 'text'; name.value = src.name; name.dataset.src = 'name'; name.setAttribute('aria-label', t('Source name'));
      const dup = document.createElement('button');
      dup.type = 'button'; dup.className = 'icon-btn'; dup.dataset.act = 'dup'; dup.title = t('Duplicate'); dup.textContent = '⧉';
      const del = document.createElement('button');
      del.type = 'button'; del.className = 'icon-btn'; del.dataset.act = 'del'; del.title = t('Remove'); del.textContent = '✕';
      head.append(name, dup, del);
      card.appendChild(head);
      const rows = [document.createElement('div'), document.createElement('div'), document.createElement('div'), document.createElement('div')];
      rows[0].className = 'grid4'; rows[1].className = 'grid4'; rows[2].className = 'tim-row'; rows[3].className = 'grid3';
      // TIM material picker; its values fill thickness, conductivity and contact resistance.
      const tl = document.createElement('label');
      const tt = document.createElement('span'); tt.textContent = t('Thermal interface (TIM)');
      const sel = document.createElement('select');
      sel.dataset.tim = '1';
      for (const [id, m] of Object.entries(TIMS)) sel.add(new Option(t(m.name), id));
      sel.value = src.timType in TIMS ? src.timType : 'custom';
      tl.append(tt, sel);
      rows[2].appendChild(tl);
      for (const [key, label, q, row] of SRC_FIELDS) {
        const lab = document.createElement('label');
        const lt = document.createElement('span');
        lt.innerHTML = t(label); // static labels defined above
        const u = document.createElement('span');
        u.className = 'u'; u.textContent = `(${Units.label(q)})`;
        const inp = document.createElement('input');
        inp.type = 'number'; inp.step = 'any'; inp.dataset.src = key; inp.dataset.q = q;
        inp.value = displayNumber(Units.toDisplay(q, src[key] || 0));
        lab.append(lt, u, inp);
        rows[row].appendChild(lab);
      }
      card.append(...rows);
      const hint = document.createElement('p');
      hint.className = 'hint';
      hint.textContent = timHint(src);
      card.appendChild(hint);
      list.appendChild(card);
    });
    updateSourcesTotal();
  }

  function timHint(src) {
    const z = timOf(src);
    return t('TIM total {z} → {R} → ΔT ≈ {dT} at {P}', { z: fmt('impedance', z.z, { digits: 3 }), R: fmt('rth', z.R, { digits: 4 }), dT: fmt('dtemp', src.P * z.R), P: fmtPower(src.P) });
  }

  function updateSourcesTotal() {
    const tot = state.sources.reduce((a, x) => a + (x.P || 0), 0);
    const n = state.sources.length;
    $('#sources-total').textContent = !n ? t('No heat sources yet.') : n === 1 ? t('1 source, total {P}', { P: fmtPower(tot) }) : t('{n} sources, total {P}', { n, P: fmtPower(tot) });
  }

  function onSourceInput(inp) {
    const i = +inp.closest('.src').dataset.i;
    const key = inp.dataset.src;
    if (key === 'name') { state.sources[i].name = inp.value; schedule(); return; }
    const d = parseFloat(inp.value);
    const nonNeg = key !== 'x' && key !== 'y' && key !== 'Tlimit';
    if (!isFinite(d) || (nonNeg && d < 0) || ((key === 'w' || key === 'h') && d <= 0)) { inp.classList.add('bad'); return; }
    inp.classList.remove('bad');
    state.sources[i][key] = Units.fromDisplay(inp.dataset.q, d);
    // Changing the material properties makes it a custom TIM (thickness alone is a normal choice for pads).
    if (key === 'kTim' || key === 'rcTim') { state.sources[i].timType = 'custom'; inp.closest('.src').querySelector('[data-tim]').value = 'custom'; }
    const card = inp.closest('.src');
    card.querySelector('.hint').textContent = timHint(state.sources[i]);
    updateSourcesTotal();
    schedule();
  }

  function bindSourceEvents() {
    $('#add-source').addEventListener('click', () => { state.sources.push(newSource()); renderSources(); schedule(); });
    $('#sources-list').addEventListener('change', (e) => {
      if (!e.target.dataset.tim) return;
      const i = +e.target.closest('.src').dataset.i;
      const m = TIMS[e.target.value];
      Object.assign(state.sources[i], { timType: e.target.value, tim: m.t, kTim: m.k, rcTim: m.rc });
      renderSources();
      schedule();
    });
    $('#sources-list').addEventListener('click', (e) => {
      const b = e.target.closest('[data-act]');
      if (!b) return;
      const i = +b.closest('.src').dataset.i;
      if (b.dataset.act === 'del') state.sources.splice(i, 1);
      else {
        const c = clone(state.sources[i]);
        c.name += ' copy';
        c.x = Math.min(state.L - c.w / 2, c.x + c.w * 1.1);
        state.sources.splice(i + 1, 0, c);
      }
      renderSources();
      schedule();
    });

    // Drag sources on the plate layout.
    const box = $('#drawing');
    let drag = null;
    box.addEventListener('pointerdown', (e) => {
      const g = e.target.closest('.draggable');
      if (!g || !lastView) return;
      const svg = box.querySelector('svg');
      const r = svg.getBoundingClientRect();
      const scale = svg.viewBox.baseVal.width / r.width;
      drag = { i: +g.dataset.i, g, svg, scale, x0: e.clientX, y0: e.clientY };
      svg.setPointerCapture(e.pointerId);
      e.preventDefault();
    });
    box.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const src = state.sources[drag.i];
      const k = lastView.k * 1e3;
      let dx = (e.clientX - drag.x0) * drag.scale / k, dy = (e.clientY - drag.y0) * drag.scale / k;
      dx = Math.min(state.L - src.w / 2, Math.max(src.w / 2, src.x + dx)) - src.x;
      dy = Math.min(state.W - src.h / 2, Math.max(src.h / 2, src.y + dy)) - src.y;
      drag.dx = dx; drag.dy = dy;
      drag.g.setAttribute('transform', `translate(${dx * k} ${dy * k})`);
    });
    const end = () => {
      if (!drag) return;
      const src = state.sources[drag.i];
      if (drag.dx !== undefined) { src.x += drag.dx; src.y += drag.dy; }
      drag = null;
      renderSources();
      schedule();
    };
    box.addEventListener('pointerup', end);
    box.addEventListener('pointercancel', end);
  }

  /** Segmented controls, conditional fields and context hints. */
  function syncControls() {
    const setRadio = (group, attr, value) => $$(`#${group} [data-${attr}]`).forEach((b) => b.setAttribute('aria-checked', String(b.dataset[attr] === value)));
    setRadio('units', 'units', Units.system);
    setRadio('layout-picker', 'layout', state.layout);
    setRadio('shape', 'shape', state.shape);
    setRadio('mode', 'mode', state.mode);
    setRadio('flowsrc', 'flowsrc', state.flowSource);

    const active = new Set([state.shape, state.mode, state.layout === 'serpentine' ? 'serpentine' : 'parallel',
      state.heatArea === 'sources' ? 'sources' : 'uniform', state.fluid === 'custom' ? 'customfluid' : 'none', state.flowSource === 'pump' ? 'pump' : 'fixedflow']);
    if (state.material === 'custom') active.add('custom-material');
    for (const n of $$('[data-show]')) n.hidden = !n.dataset.show.split(' ').some((t) => active.has(t));

    $('#count-label').textContent = t(state.layout === 'serpentine' ? 'Passes' : 'Channels');
    $('#cw-label').textContent = t(state.shape === 'square' ? 'Side' : 'Width');
    const stdOpt = $('#flowMode option[value="std"]');
    stdOpt.disabled = !isGas();

    const mat = MATERIALS[state.material];
    $('#material-hint').textContent = state.material === 'custom' ? '' :
      `k = ${Units.format('conductivity', mat.k)} · ρ = ${Units.format('density', mat.rho)} · cp = ${Units.format('cp', mat.cp)}`;

    const f = FLUIDS[state.fluid];
    let fh = '';
    try {
      const p = Physics.fluidProps(state.fluid, state.Tin, state.pIn);
      fh = t('At inlet: ρ {rho}, cp {cp}, μ {mu}', { rho: Units.format('density', p.rho), cp: Units.format('cp', p.cp), mu: Units.format('viscosity', p.mu) });
      if (f.phase === 'liquid') fh += t(' · freezes at {T}', { T: Units.format('temp', f.freeze) });
    } catch (e) { /* invalid input; leave hint empty */ }
    $('#fluid-hint').textContent = fh;

    let ph = '';
    if (state.layout === 'serpentine') {
      const n = Math.round(state.count);
      ph = t(n % 2 === 0 ? 'Even number of passes: inlet and outlet on the same edge.' : 'Odd number of passes: inlet and outlet on opposite edges.');
    } else if (state.layout === 'parallelZ') ph = t('Z-type: inlet and outlet at opposite corners (reverse return).');
    else ph = t('U-type: inlet and outlet on the same side.');
    $('#port-hint').textContent = ph;
  }

  // ---------- Events ----------

  function massFromState() {
    const pIn = Physics.fluidProps(state.fluid, state.Tin, state.pIn);
    if (state.flowMode === 'mass') return state.flow;
    if (state.flowMode === 'std') return state.flow * FLUIDS[state.fluid].M;
    return state.flow * pIn.rho;
  }
  function setFlowMode(mode) {
    const mdot = massFromState();
    const pIn = Physics.fluidProps(state.fluid, state.Tin, state.pIn);
    state.flowMode = mode;
    state.flow = mode === 'mass' ? mdot : mode === 'std' ? mdot / FLUIDS[state.fluid].M : mdot / pIn.rho;
  }

  function onInput(e) {
    const inp = e.target;
    if (inp.dataset.tim) return; // handled by the sources list
    if (inp.dataset.src) { onSourceInput(inp); return; }
    if (inp.dataset.pt !== undefined || inp.dataset.pump) { onPumpInput(inp); return; }
    if (inp.dataset.cf) {
      const d = parseFloat(inp.value);
      const signed = inp.dataset.cf === 'freeze' || inp.dataset.cf === 'boil';
      if (!isFinite(d) || (!signed && d <= 0)) { inp.classList.add('bad'); return; }
      inp.classList.remove('bad');
      state.customFluid[inp.dataset.cf] = Units.fromDisplay(inp.dataset.q, d);
      CPData.setCustomFluid(state.customFluid);
      syncControls();
      schedule();
      return;
    }
    const key = inp.dataset.key;
    if (!key) return;
    if (inp.type === 'checkbox') state[key] = inp.checked;
    else if (inp.tagName === 'SELECT') {
      if (key === 'flowMode') { setFlowMode(inp.value); renderInputs(); }
      else {
        state[key] = inp.value;
        if (key === 'fluid' && !isGas() && state.flowMode === 'std') { setFlowMode('vol'); }
        if (key === 'fluid' || key === 'material') renderInputs();
      }
    } else {
      const raw = inp.value.trim();
      const q = inp.dataset.q;
      if (key === 'headerDepth' && raw === '') { state.headerDepth = 0; inp.classList.remove('bad'); schedule(); return; }
      const d = parseFloat(raw);
      if (raw === '' || !isFinite(d)) { inp.classList.add('bad'); return; }
      inp.classList.remove('bad');
      if (q === 'int') state[key] = Math.max(1, Math.round(d));
      else if (q === 'flow') state[key] = Units.fromDisplay(flowQty(), d);
      else state[key] = Units.fromDisplay(q, d);
    }
    syncControls();
    schedule();
  }

  function bindEvents() {
    const form = $('#form');
    form.addEventListener('input', onInput);
    form.addEventListener('change', (e) => { if (e.target.tagName === 'SELECT' || e.target.type === 'checkbox') onInput(e); });
    form.addEventListener('submit', (e) => e.preventDefault());

    const radio = (group, attr, fn) => $(`#${group}`).addEventListener('click', (e) => {
      const b = e.target.closest(`[data-${attr}]`);
      if (b) { fn(b.dataset[attr]); syncControls(); schedule(); }
    });
    radio('layout-picker', 'layout', (v) => { state.layout = v; });
    radio('shape', 'shape', (v) => { state.shape = v; renderInputs(); });
    radio('mode', 'mode', (v) => {
      // Carry the current result over so switching modes keeps the same operating point.
      const th = thermal();
      if (th) {
        if (v === 'load') state.Q = Math.round(th.Q);
        else state.TsMax = +th.Tpeak.toFixed(1);
      }
      state.mode = v;
      renderInputs();
    });
    radio('units', 'units', (v) => { Units.setSystem(v); renderInputs(); });
    $('#lang').addEventListener('change', (e) => {
      if (I18N.goToLang(e.target.value)) return;
      I18N.setLang(e.target.value);
      populateSelects();
      renderInputs();
      schedule();
    });
    radio('flowsrc', 'flowsrc', (v) => {
      state.flowSource = v;
      // Suggest a blower when switching a gas-cooled plate to a pump curve.
      const cur = PUMPS[state.pump.preset];
      if (v === 'pump' && cur && cur.gas !== isGas()) {
        // Switch to a pump of the right kind, with a matching rest-of-loop pressure drop.
        const id = isGas() ? (state.fluid === 'h2' ? 'h2blower' : 'blower') : 'ev';
        setPumpPreset(id);
        [state.pump.extDp, state.pump.extQ] = PUMPS[id].loop || [DEFAULT_PUMP.extDp, DEFAULT_PUMP.extQ];
      }
      renderInputs();
    });

    $('#preset').addEventListener('change', (e) => {
      loadPreset(e.target.value);
      e.target.value = '';
    });

    $('#share').addEventListener('click', async () => {
      const url = shareUrl();
      history.replaceState(null, '', url);
      try { await navigator.clipboard.writeText(url); toast(t('Link copied to clipboard')); }
      catch (err) { toast(t('Link updated in the address bar')); }
    });
    $('#export-pdf').addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      const label = btn.textContent;
      btn.textContent = t('Preparing…');
      try { await Report.exportPdf(); toast(t('PDF report downloaded')); }
      catch (err) { console.error(err); toast(t('PDF export failed — use Print → Save as PDF instead')); }
      finally { btn.disabled = false; btn.textContent = label; }
    });
    $('#print').addEventListener('click', () => {
      const notes = $('.notes:not(.steps)');
      const wasOpen = notes.open;
      notes.open = true;
      window.print();
      notes.open = wasOpen;
    });
    window.addEventListener('resize', () => schedule());
    matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => schedule());

    // Dialogs (Help, About): toolbar buttons, footer links and #help / #about deep links.
    const dialogs = { help: $('#help'), about: $('#about') };
    const openDialog = (id) => {
      const d = dialogs[id];
      if (!d || d.open) return;
      Object.values(dialogs).forEach((o) => { if (o.open) o.close(); });
      d.showModal();
    };
    for (const el of document.querySelectorAll('[data-dialog]')) el.addEventListener('click', (e) => { e.preventDefault(); openDialog(el.dataset.dialog); });
    for (const d of Object.values(dialogs)) {
      d.addEventListener('click', (e) => { if (e.target === d) d.close(); }); // backdrop click
      d.addEventListener('close', () => { if (location.hash === '#' + d.id) history.replaceState(null, '', location.pathname + location.search); });
    }
    // Help links to the step-by-step card.
    dialogs.help.addEventListener('click', (e) => {
      const a = e.target.closest('[data-open-steps]');
      if (!a) return;
      e.preventDefault();
      dialogs.help.close();
      const card = $('#steps-card');
      card.open = true;
      card.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    const fromHash = () => openDialog(location.hash.slice(1));
    window.addEventListener('hashchange', fromHash);
    fromHash();

    $('#steps-card').addEventListener('toggle', () => renderSteps(lastResult));

    // Light/dark toggle: starts from the system setting, then remembers the choice.
    $('#theme').addEventListener('click', () => {
      const root = document.documentElement;
      const current = root.getAttribute('data-theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
      const next = current === 'dark' ? 'light' : 'dark';
      root.setAttribute('data-theme', next);
      try { localStorage.setItem('ehcrea.theme', next); } catch (e) { /* storage unavailable */ }
      schedule(); // drawings and charts read theme colours when they render
    });
  }

  let toastTimer;
  function toast(msg) {
    const box = $('#toast');
    box.textContent = msg;
    box.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { box.hidden = true; }, 2200);
  }

  // ---------- Persistence ----------

  function encodeState() {
    return btoa(unescape(encodeURIComponent(JSON.stringify({ s: state, u: Units.system }))));
  }
  function shareUrl() { return location.href.split('#')[0] + '#d=' + encodeState(); }

  function loadSaved() {
    let saved = null;
    const m = location.hash.match(/#d=([^&]+)/);
    if (m) { try { saved = JSON.parse(decodeURIComponent(escape(atob(m[1])))); } catch (e) { saved = null; } }
    if (!saved) { try { saved = JSON.parse(localStorage.getItem(STORE_KEY)); } catch (e) { saved = null; } }
    if (saved && saved.s && FLUIDS[saved.s.fluid] && MATERIALS[saved.s.material]) {
      state = Object.assign(state, saved.s);
      Units.setSystem(saved.u);
    }
    if (!Array.isArray(state.sources)) state.sources = [];
    if (!(state.cpCustom > 0)) state.cpCustom = MATERIALS.custom.cp;
    if (!state.pump || !Array.isArray(state.pump.points)) state.pump = clone(DEFAULT_PUMP);
    if (!state.customFluid) state.customFluid = clone(DEFAULT_CUSTOM_FLUID);
    state.sources.forEach((src) => { if (!src.timType) { src.timType = 'custom'; src.rcTim = 0; } });
    if (state.flowSource !== 'pump') state.flowSource = 'fixed';
  }
  function save() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify({ s: state, u: Units.system })); } catch (e) { /* storage unavailable */ }
  }

  // ---------- Results ----------

  let pending = false, lastResult = null, lastMap = null, lastView = null, lastOp = null, calcState = state;
  function schedule() {
    if (pending) return;
    pending = true;
    setTimeout(() => { pending = false; update(); }, 0);
  }

  const fmt = (q, v, o) => Units.format(q, v, o);
  function fmtPower(w) {
    if (!isFinite(w)) return '—';
    if (Math.abs(w) >= 10000) return Units.fmtNumber(w / 1000, 1) + ' kW';
    if (Math.abs(w) >= 1000) return Units.fmtNumber(w / 1000, 2) + ' kW';
    return Units.fmtNumber(w, 0) + ' W';
  }
  function powerAlt(w) { return Units.system === 'IMP' ? `${Units.fmtNumber(w * 3.412142, 0)} BTU/h` : ''; }

  const solveOpts = () => ({ app: currentApp, fmt: (q, v) => Units.format(q, v) });

  function update() {
    let res, map = null;
    try {
      // With a pump curve, the flow comes from the pump/system operating point.
      const eff = Physics.effectiveState(state, solveOpts());
      lastOp = eff.op;
      calcState = eff.s;
      const ev = Physics2D.evaluate(calcState, solveOpts());
      res = ev.base; map = ev.map;
    } catch (e) {
      console.error(e);
      res = { ok: false, issues: [{ level: 'error', tpl: 'Calculation failed: {msg}', params: { msg: e.message }, msg: 'Calculation failed: ' + e.message }] };
    }
    if (state.heatArea === 'sources' && !state.sources.length && res.ok) map = null;
    lastResult = res;
    lastMap = map;
    save();
    const issues = pumpIssues().concat(res.issues || [], mapIssues(res, map));
    renderPumpHint();
    renderHero(res);
    renderIssues(issues);
    if (res.geometry && !res.geometry.issues.some((i) => i.level === 'error')) {
      lastView = Drawing.drawTop($('#drawing'), state, res, map);
      Drawing.drawSection($('#section'), state, res);
    } else {
      lastView = null;
      $('#drawing').textContent = t('Fix the geometry errors above to see the layout.');
      $('#section').textContent = '';
    }
    $('#flow-note').textContent = lastView && lastView.slow > 1 ? t('Slow motion, about {n}× slower than the real flow', { n: Units.fmtNumber(+lastView.slow.toPrecision(1), 0) }) : '';
    renderTempLegend(res);
    renderMap(res, map);
    renderSourcesTable(map);
    renderDistribution(res);
    renderMetrics(res);
    renderBars(res);
    renderSteps(res);
    renderCharts(res);
    if (study) study.render();
    if (trans) trans.render();
    if (guide) guide.render();
  }

  /** Headline thermal numbers: from the 2D map when available, otherwise the 1D model. */
  function thermal() {
    const res = lastResult, map = lastMap;
    if (!res || !res.ok) return null;
    if (!map) return state.heatArea === 'sources' ? null : { Q: res.Q, Tpeak: res.TsMax, Tout: res.Tout, Rth: res.Rth, Tmin: res.Tin, src: false };
    const Q = map.Qtotal;
    return { Q, Tpeak: map.Tmax, Tout: map.Tout, Tmin: map.Tmin, Rth: Q > 0 ? (map.Tmax - state.Tin) / Q : NaN, src: state.heatArea === 'sources' };
  }

  function pumpIssues() {
    const op = lastOp;
    if (!op) return [];
    if (!op.ok) return [{ level: 'error', msg: t('Pump curve: {msg} Results below use the fixed flow rate instead.', { msg: t(op.msg) }) }];
    const out = [];
    const pct = (100 * op.frac).toFixed(0);
    if (op.atEnd) out.push({ level: 'warn', msg: t('The operating point is at the end of the pump curve — extend the curve to higher flow for an accurate result.') });
    else if (op.frac < 0.15) out.push({ level: 'warn', msg: t('The pump runs at only {pct} % of its maximum flow (near shut-off) — the system is very restrictive or the pump is oversized.', { pct }) });
    else if (op.frac > 0.85) out.push({ level: 'info', msg: t('The pump runs at {pct} % of its maximum flow, where curves are least accurate and efficiency is usually low.', { pct }) });
    return out;
  }

  function renderPumpHint() {
    const op = lastOp;
    $('#pump-hint').textContent = !op ? '' : !op.ok ? t(op.msg)
      : t('Operating point: {q} at {dp} (plate {plate}, rest of loop {loop}) · {pct} % of max pump flow', { q: fmt('volflow', op.q), dp: fmt('dpressure', op.dpPump), plate: fmt('dpressure', op.dpPlate), loop: fmt('dpressure', op.dpLoop), pct: (100 * op.frac).toFixed(0) });
  }

  function mapIssues(res, map) {
    const out = [];
    if (!res.ok) return out;
    if (state.heatArea === 'sources' && !state.sources.length) {
      out.push({ level: 'info', msg: t('Add at least one heat source, or switch "Heat applied as" to a uniform option.') });
      return out;
    }
    if (!map) return out;
    for (const r of map.sources) {
      if (r.onPlate < 0.999) out.push({ level: 'warn', msg: t('{name} extends beyond the plate edge — only {pct} % of its footprint is on the plate.', { name: r.name, pct: (100 * r.onPlate).toFixed(0) }) });
      if (r.margin < 0) out.push({ level: 'error', msg: t('{name} exceeds its temperature limit: {T} vs. {limit}.', { name: r.name, T: fmt('temp', r.Tj), limit: fmt('temp', r.limit) }) });
    }
    if (state.heatArea !== 'sources') {
      const d = state.mode === 'capacity' ? map.Qtotal / res.Q - 1 : (map.Tmax - state.Tin) / (res.TsMax - state.Tin) - 1;
      if (Math.abs(d) > 0.2) out.push({ level: 'info', msg: t('The 2D map differs from the quick 1D estimate by {pct} % — it resolves hot spots at plate edges and between channels that the 1D model averages out.', { pct: (100 * Math.abs(d)).toFixed(0) }) });
    }
    const spread = map.Tmax - map.Tmin;
    const batteryLike = state.heatArea === 'sources' ? map.sources.every((r) => r.limit <= 60) : state.mode === 'capacity' ? state.TsMax <= 50 : map.Tmax <= 50;
    if (spread > 5 && batteryLike) out.push({ level: 'info', msg: t('Plate surface temperature varies by {dT} (battery modules typically target < {lim}).', { dT: fmt('dtemp', spread), lim: fmt('dtemp', 5) }) });
    return out;
  }

  function renderHero(res) {
    const hero = $('#hero');
    const th = thermal();
    const valid = !!th && isFinite(th.Q);
    hero.classList.toggle('invalid', !valid);
    const side = $('#hero-side');
    side.textContent = '';
    const add = (k, v) => {
      const d = document.createElement('div');
      const dt = document.createElement('dt'); dt.textContent = k;
      const dd = document.createElement('dd'); dd.textContent = v;
      d.append(dt, dd); side.appendChild(d);
    };
    const inlet = t('{T} {fluid} inlet', { T: fmt('temp', state.Tin), fluid: FLUIDS[state.fluid].short });
    if (th && th.src) {
      const hot = lastMap.sources.reduce((a, r) => (r.Tj > a.Tj ? r : a));
      $('#hero-label').textContent = t('Hottest component · {name}', { name: hot.name });
      $('#hero-value').textContent = fmt('temp', hot.Tj);
      const head = lastMap.headroom;
      $('#hero-sub').textContent = head >= 1
        ? t('{Q} total with {inlet} · power can rise ×{f} (to {Qmax}) before the first limit', { Q: fmtPower(th.Q), inlet, f: Units.fmtNumber(head, 2), Qmax: fmtPower(th.Q * head) })
        : t('{Q} total with {inlet} · over limit: reduce power to ×{f} ({Qmax})', { Q: fmtPower(th.Q), inlet, f: Units.fmtNumber(Math.max(0, head), 2), Qmax: fmtPower(th.Q * Math.max(0, head)) });
    } else if (state.mode === 'capacity') {
      $('#hero-label').textContent = t('Max. heat dissipation');
      $('#hero-value').textContent = valid ? fmtPower(th.Q) : '—';
      $('#hero-sub').textContent = valid ? [powerAlt(th.Q), t('peak surface ≤ {T} with {inlet}', { T: fmt('temp', state.TsMax), inlet })].filter(Boolean).join(' · ') : t('Check the inputs');
    } else {
      $('#hero-label').textContent = t('Peak surface temperature');
      $('#hero-value').textContent = valid ? fmt('temp', th.Tpeak) : '—';
      $('#hero-sub').textContent = valid ? t('at {Q}{alt} with {inlet}', { Q: fmtPower(state.Q), alt: powerAlt(state.Q) ? ' (' + powerAlt(state.Q) + ')' : '', inlet }) : t('Check the inputs');
    }
    if (valid) {
      if (th.src) add(t('Peak plate surface'), fmt('temp', th.Tpeak));
      add(t('Coolant outlet'), fmt('temp', th.Tout));
      add(t('Pressure drop'), fmt('dpressure', res.dp));
      if (!th.src) add(t('Thermal resistance'), fmt('rth', th.Rth, { digits: 4 }));
    }
  }

  let lastMapView = null;
  function renderMap(res, map) {
    lastMapView = null;
    const box = $('#map');
    const lg = $('#map-legend');
    if (!map) { box.textContent = t(state.heatArea === 'sources' && res.ok ? 'Add a heat source to see the temperature map.' : 'No map — resolve the errors above.'); lg.textContent = ''; return; }
    const view = lastMapView = Drawing.drawMap(box, state, res, map);
    Drawing.mapLegend(lg, map);
    // Hover readout.
    const tip = document.createElement('div');
    tip.className = 'tooltip';
    tip.hidden = true;
    box.appendChild(tip);
    const svg = view.svg;
    svg.addEventListener('pointermove', (e) => {
      const r = svg.getBoundingClientRect();
      const sc = svg.viewBox.baseVal.width / r.width;
      const x = ((e.clientX - r.left) * sc - view.padL) / (view.k * 1e3);
      const y = ((e.clientY - r.top) * sc - view.padT) / (view.k * 1e3);
      const { nx, ny, dx, dy } = map.grid;
      const i = Math.floor(x / dx), j = Math.floor(y / dy);
      if (i < 0 || j < 0 || i >= nx || j >= ny) { tip.hidden = true; return; }
      tip.textContent = '';
      const b = document.createElement('b'); b.textContent = fmt('temp', map.T[j * nx + i]);
      const m = document.createElement('div'); m.className = 'muted'; m.textContent = `x ${fmt('length', x)}, y ${fmt('length', y)}`;
      tip.append(b, m);
      tip.hidden = false;
      let left = e.clientX - r.left + 14;
      if (left + tip.offsetWidth > r.width) left = e.clientX - r.left - tip.offsetWidth - 14;
      tip.style.left = left + 'px';
      tip.style.top = Math.max(0, e.clientY - r.top - tip.offsetHeight - 10) + 'px';
    });
    svg.addEventListener('pointerleave', () => { tip.hidden = true; });
  }

  /** Short text summary of the manifold flow split (also used in the PDF). */
  function distSummary(res) {
    const d = res && res.dist;
    if (!d) return '';
    return t('Lowest: channel {a} at {pa} % of average · highest: channel {b} at {pb} % · spread (std. dev.) ±{cv} %', { a: d.minI + 1, pa: (100 * d.min).toFixed(0), b: d.maxI + 1, pb: (100 * d.max).toFixed(0), cv: Units.fmtNumber(100 * d.cv, 1) });
  }

  function renderDistribution(res) {
    const card = $('#dist-card');
    const d = res.ok && res.dist;
    card.hidden = !d;
    if (!d) return;
    $('#dist-summary').textContent = distSummary(res);
    const outs = lastMap ? lastMap.paths.map((p) => p.Tout) : null;
    Charts.barChart($('#dist-chart'), {
      values: d.frac.map((f) => 100 * f), ref: 100, refLabel: t('average'),
      xTitle: t('Channel'), yTitle: t('Flow (% of average)'), fmtY: (v) => Units.fmtNumber(v, 0),
      tip: (i) => [t('Channel {i}: {pct} %', { i: i + 1, pct: Units.fmtNumber(100 * d.frac[i], 1) }),
        `${fmt('volflow', d.q[i])}` + (outs ? t(' · outlet {T}', { T: fmt('temp', outs[i]) }) : '')],
    });
  }

  /** Rows for the component table: shared with the PDF report. */
  function sourceRows(map) {
    return map.sources.map((r) => ({
      name: r.name, P: fmtPower(r.P),
      plate: `${fmt('temp', r.Tplate, { noUnit: true })} / ${fmt('temp', r.TplateMax)}`,
      dtim: fmt('dtemp', r.dTtim),
      tcase: fmt('temp', r.Tcase), tj: fmt('temp', r.Tj), limit: fmt('temp', r.limit),
      margin: fmt('dtemp', r.margin), ok: r.margin >= 0,
    }));
  }

  function renderSourcesTable(map) {
    const card = $('#sources-card');
    const show = state.heatArea === 'sources' && map && map.sources.length;
    card.hidden = !show;
    if (!show) return;
    const tbl = document.createElement('table');
    tbl.className = 'data';
    const head = ['Component', 'Power', 'Plate avg / max', 'TIM ΔT', 'Case', 'Junction', 'Limit', 'Margin', 'Status'].map((h) => t(h));
    const thead = tbl.createTHead().insertRow();
    head.forEach((h) => { const th = document.createElement('th'); th.textContent = h; thead.appendChild(th); });
    const tb = tbl.createTBody();
    for (const r of sourceRows(map)) {
      const tr = tb.insertRow();
      [r.name, r.P, r.plate, r.dtim, r.tcase, r.tj, r.limit, r.margin].forEach((v, i) => {
        const td = tr.insertCell(); td.textContent = v;
        if (i === 5) td.className = 'strong';
      });
      const st = tr.insertCell();
      const sp = document.createElement('span');
      sp.className = 'status ' + (r.ok ? 'ok' : 'over');
      sp.textContent = t(r.ok ? '✓ OK' : '⚠ Over limit');
      st.appendChild(sp);
    }
    const wrap = $('#sources-table');
    wrap.textContent = '';
    wrap.appendChild(tbl);
  }

  function renderIssues(issues) {
    const box = $('#issues');
    box.textContent = '';
    const order = { error: 0, warn: 1, info: 2 };
    const sorted = issues.slice().sort((a, b) => order[a.level] - order[b.level]);
    box.hidden = !sorted.length;
    for (const i of sorted) {
      const d = document.createElement('div');
      d.className = 'issue ' + i.level;
      const tg = document.createElement('span');
      tg.className = 'tag';
      tg.textContent = t({ error: 'Error', warn: 'Warning', info: 'Note' }[i.level]);
      const m = document.createElement('span');
      m.textContent = i.tpl ? t(i.tpl, i.params) : i.msg;
      d.append(tg, m);
      box.appendChild(d);
    }
  }

  function renderTempLegend(res) {
    const lg = $('#temp-legend');
    lg.textContent = '';
    if (!res.ok) return;
    const th = thermal();
    const a = document.createElement('span'); a.textContent = t('Coolant {T}', { T: fmt('temp', res.Tin) });
    const r = document.createElement('span'); r.className = 'ramp';
    // Parallel channels are coloured up to the hottest channel outlet.
    const hottestOut = lastMap && res.dist ? Math.max(...lastMap.paths.map((p) => p.Tout)) : null;
    const b = document.createElement('span'); b.textContent = hottestOut ? t('{T} (hottest channel)', { T: fmt('temp', hottestOut) }) : fmt('temp', th ? th.Tout : res.Tout);
    lg.append(a, r, b);
  }

  /** Result rows [label, value, sub-label] shared by the results grid and the PDF report. */
  function metricItems(res) {
    const g = res.geometry;
    const gas = res.props.phase === 'gas';
    const th = thermal();
    const map = lastMap;
    const items = [
      ['Coolant temperature rise', th ? fmt('dtemp', th.Tout - res.Tin) : '—'],
      ['Mass flow', fmt('massflow', res.mdot)],
      ['Volume flow (mean)', fmt('volflow', res.volFlow)],
      ['Channel velocity', fmt('velocity', res.v), t('port {v}', { v: fmt('velocity', res.vPort) })],
      ['Reynolds number', Units.fmtNumber(res.Re, 0), t(res.regime)],
      ['Prandtl number', Units.fmtNumber(res.Pr, 2)],
      ['Heat transfer coeff.', fmt('htc', res.h, { digits: Units.system === 'SI' ? 0 : 1 }), `Nu ${Units.fmtNumber(res.Nu, 1)}`],
      ['Hydraulic diameter', fmt('length', g.Dh)],
      ['Channel length', fmt('length', g.Lch), t('{n} × in parallel', { n: g.nPar })],
      ['Effective wetted area', fmt('area', res.Aeff), t('fin efficiency {pct} %', { pct: (100 * res.eta).toFixed(0) })],
      ['NTU / effectiveness', `${Units.fmtNumber(res.NTU, 2)} / ${I18N.pct((100 * res.eps).toFixed(0))}`],
      map && map.sources.length
        ? ['Max. component heat flux', fmt('flux', Math.max(...state.sources.map((x) => x.P / (x.w * x.h))), { digits: 2 })]
        : ['Average heat flux', th ? fmt('flux', th.Q / g.heatArea, { digits: 2 }) : '—'],
      ['Plate temperature spread', map ? fmt('dtemp', map.Tmax - map.Tmin) : '—', map ? t('2D map, max − min') : ''],
      ['Hydraulic pump power', Units.system === 'SI' ? fmt('power', res.pumpPower, { digits: 2 }) : fmt('power2', res.pumpPower, { digits: 4 })],
      ['Plate mass (dry)', fmt('mass', res.plateMass)],
      ['Coolant volume', fmt('volume', res.fluidVol)],
      gas ? ['Mach number', Units.fmtNumber(res.Mach, 3)]
        : [FLUIDS[state.fluid].boil !== undefined ? 'Boiling point (1 atm)' : 'Boiling point at inlet p', fmt('temp', res.Tboil)],
    ];
    if (state.heatArea === 'sources') items.push(['1D check (same power, uniform)', t('peak {T}', { T: fmt('temp', res.TsMax) })]);
    else if (state.mode === 'capacity') items.push(['1D quick estimate', fmtPower(res.Q), t('uniform-heat model')]);
    else items.push(['1D quick estimate', t('peak {T}', { T: fmt('temp', res.TsMax) }), t('uniform-heat model')]);
    if (map) items.push(['2D grid', t('{nx} × {ny} cells', { nx: map.grid.nx, ny: map.grid.ny }), t('{d} cell size', { d: fmt('length', map.grid.dx) })]);
    // Labels are English keys; translate them here so the page and the PDF share the rows.
    return items.map(([k, v, sub]) => [t(k), v, sub, k]);
  }

  function renderMetrics(res) {
    const box = $('#metrics');
    box.textContent = '';
    if (!res.ok) { box.textContent = t('No results — resolve the errors above.'); return; }
    for (const [k, v, s, key] of metricItems(res)) {
      // Values with an explanation are buttons that open it above the grid.
      const why = Guide.METRIC_HELP[key];
      const d = document.createElement(why ? 'button' : 'div'); d.className = 'metric';
      if (why) { d.type = 'button'; d.dataset.metric = key; d.setAttribute('aria-expanded', 'false'); }
      const a = document.createElement('div'); a.className = 'k'; a.textContent = k;
      const c = document.createElement('div'); c.className = 'v'; c.textContent = v;
      d.append(a, c);
      if (s) { const e = document.createElement('div'); e.className = 's'; e.textContent = s; d.appendChild(e); }
      box.appendChild(d);
    }
  }

  function stackBar(container, parts, fmtVal) {
    container.textContent = '';
    const total = parts.reduce((a, p) => a + Math.max(0, p.v), 0);
    if (!(total > 0)) return;
    const bar = document.createElement('div'); bar.className = 'stack';
    const leg = document.createElement('div'); leg.className = 'stack-legend';
    // Colour follows the entity (its slot in the full list), so hiding empty parts never repaints others.
    parts.forEach((p, i) => { p.slot = i + 1; });
    parts.filter((p) => p.v > 0).forEach((p) => {
      const share = Math.max(0, p.v) / total;
      const color = `var(--s${p.slot})`;
      if (share > 0) {
        const seg = document.createElement('div');
        seg.style.flex = String(share);
        seg.style.background = color;
        seg.title = `${p.label}: ${fmtVal(p.v)} (${(100 * share).toFixed(0)} %)`;
        bar.appendChild(seg);
      }
      const sw = document.createElement('span'); sw.className = 'sw'; sw.style.background = color;
      const lb = document.createElement('span'); lb.textContent = p.label;
      const vl = document.createElement('span'); vl.className = 'val'; vl.textContent = fmtVal(p.v);
      const pc = document.createElement('span'); pc.className = 'pct'; pc.textContent = I18N.pct((100 * share).toFixed(0));
      leg.append(sw, lb, vl, pc);
    });
    container.append(bar, leg);
  }

  function renderBars(res) {
    if (!res.ok) { $('#rth-bar').textContent = ''; $('#dp-bar').textContent = ''; return; }
    const r = res.resistances;
    stackBar($('#rth-bar'), [
      { label: t('Coolant heating (flow capacity)'), v: r.capacity },
      { label: t('Convection to coolant'), v: r.convection },
      { label: t('Conduction through wall'), v: r.wall },
      { label: t('Lateral spreading'), v: r.spreading },
    ], (v) => fmt('rth', v, { digits: 4 }));
    const p = res.dpParts;
    const parts = [
      { label: t('Channel friction'), v: p.friction },
      { label: t('180° bends'), v: p.bends },
      { label: t('Channel entry/exit'), v: p.entryExit },
      { label: t('Headers'), v: p.headers },
      { label: t('Ports'), v: p.ports },
    ];
    stackBar($('#dp-bar'), parts, (v) => fmt('dpressure', v, { digits: 2 }));
  }

  let sweepToken = 0;
  function renderCharts(res) {
    const token = ++sweepToken;
    if (!res.ok) { $('#chart1').textContent = ''; $('#chart2').textContent = ''; return; }
    const pts = Physics.sweep(calcState).filter((p) => p.res.ok);
    const q = chartFlowQty();
    const fx = (si) => Units.toDisplay(q, si);
    const xTitle = t('Flow ({u})', { u: Units.label(q) });
    const fmtX = (v) => Units.fmtNumber(v);
    const fmtXFull = (v) => `${Units.fmtNumber(v)} ${Units.label(q)}`;
    const th = thermal();

    // Thermal curve from the 2D model on a coarser grid, computed in small steps to keep the page responsive.
    const kind = state.heatArea === 'sources' ? 'tj' : state.mode === 'capacity' ? 'q' : 'tmax';
    const titles = { tj: 'Hottest component vs. flow', q: 'Heat dissipation vs. flow', tmax: 'Peak surface temperature vs. flow' };
    $('#chart1-title').textContent = t(titles[kind]);
    if (!th || (kind === 'tj' && !lastMap)) { $('#chart1').textContent = ''; }
    else {
      $('#chart1').textContent = t('Calculating…');
      const metric = (map) => (kind === 'q' ? map.Qtotal : kind === 'tmax' ? map.Tmax : Math.max(...map.sources.map((r) => r.Tj)));
      const opY = kind === 'q' ? th.Q : kind === 'tmax' ? th.Tpeak : Math.max(...lastMap.sources.map((r) => r.Tj));
      const ks = [0.25, 0.4, 0.6, 0.8, 1, 1.3, 1.7, 2.2, 3];
      const curve = [];
      let i = 0;
      const step = () => {
        if (token !== sweepToken) return;
        const t0 = performance.now();
        while (i < ks.length && performance.now() - t0 < 30) {
          const ev = Physics2D.evaluate(Object.assign({}, calcState, { flow: calcState.flow * ks[i] }), { maxCells: isGas() ? 1200 : 2500 });
          if (ev.map) curve.push({ k: ks[i], y: metric(ev.map) });
          i++;
        }
        if (i < ks.length) { setTimeout(step, 0); return; }
        // Pin the coarse-grid curve to the fine-grid operating point.
        const ref = curve.find((c) => c.k === 1);
        const isT = kind !== 'q';
        const corr = ref ? (isT ? (opY - state.Tin) / (ref.y - state.Tin) : opY / ref.y) : 1;
        const data = curve.map((c) => ({ x: fx(calcState.flow * c.k), y: isT ? state.Tin + (c.y - state.Tin) * corr : c.y * corr }));
        if (isT) {
          Charts.lineChart($('#chart1'), {
            data: data.map((d) => ({ x: d.x, y: Units.toDisplay('temp', d.y) })),
            op: { x: fx(calcState.flow), y: Units.toDisplay('temp', opY) }, opLabel: fmt('temp', opY),
            xTitle, yTitle: t(kind === 'tj' ? 'Hottest junction ({u})' : 'Peak surface ({u})', { u: Units.label('temp') }), fmtX, fmtXFull,
            fmtY: (v) => Units.fmtNumber(v, 0), fmtYFull: (v) => `${Units.fmtNumber(v, 1)} ${Units.label('temp')}`,
          });
        } else {
          Charts.lineChart($('#chart1'), {
            data, op: { x: fx(calcState.flow), y: opY }, opLabel: fmtPower(opY),
            xTitle, yTitle: t('Heat (W)'), fmtX, fmtXFull,
            fmtY: (v) => (v >= 1000 ? Units.fmtNumber(v / 1000) + 'k' : Units.fmtNumber(v)), fmtYFull: fmtPower,
          });
        }
      };
      setTimeout(step, 20);
    }
    if (state.flowSource === 'pump' && lastOp && lastOp.ok) {
      // Pump curve vs. system curve (plate + rest of loop), intersection = operating point.
      $('#chart2-title').textContent = t('Pump vs. system curve');
      const op = lastOp, n = 28;
      const pump = [], sys = [], plate = [];
      for (let i = 0; i <= n; i++) {
        const qv = op.qMax * i / n;
        const d = i ? Physics.systemDp(state, qv, solveOpts()) : { plate: 0, loop: 0 };
        const x = Units.toDisplay('volflow', qv);
        pump.push({ x, y: Units.toDisplay('dpressure', Physics.pumpDp(state.pump.points, qv)) });
        sys.push({ x, y: Units.toDisplay('dpressure', d.plate + d.loop) });
        plate.push({ x, y: Units.toDisplay('dpressure', d.plate) });
      }
      const fy = (v) => `${Units.fmtNumber(v)} ${Units.label('dpressure')}`;
      Charts.lineChart($('#chart2'), {
        series: [
          { name: t('Pump curve'), short: t('Pump'), data: pump },
          { name: t('System (plate + loop)'), short: t('System'), data: sys },
          { name: t('Plate only'), short: t('Plate'), data: plate },
        ],
        yMaxHint: Math.max(...pump.map((p) => p.y)) * 1.1,
        op: { x: Units.toDisplay('volflow', op.q), y: Units.toDisplay('dpressure', op.dpPump) },
        opLabel: `${fmt('volflow', op.q)} · ${fmt('dpressure', op.dpPump)}`,
        xTitle: t('Flow ({u})', { u: Units.label('volflow') }), yTitle: t('Pressure ({u})', { u: Units.label('dpressure') }),
        fmtX, fmtXFull: (v) => `${Units.fmtNumber(v)} ${Units.label('volflow')}`, fmtY: (v) => Units.fmtNumber(v), fmtYFull: fy,
      });
      return;
    }
    $('#chart2-title').textContent = t('Pressure drop vs. flow');
    Charts.lineChart($('#chart2'), {
      data: pts.map((p) => ({ x: fx(p.flow), y: Units.toDisplay('dpressure', p.res.dp) })),
      op: { x: fx(calcState.flow), y: Units.toDisplay('dpressure', res.dp) }, opLabel: fmt('dpressure', res.dp),
      xTitle, yTitle: t('Pressure drop ({u})', { u: Units.label('dpressure') }), fmtX, fmtXFull,
      fmtY: (v) => Units.fmtNumber(v), fmtYFull: (v) => `${Units.fmtNumber(v)} ${Units.label('dpressure')}`,
    });
  }

  // Read-only hooks for the PDF report.
  window.App = { calcSteps, studyReport: () => (study ? study.reportData() : {}), transientReport: () => (trans ? trans.reportData() : null),
    state: () => state,
    result: () => lastResult,
    map: () => lastMap,
    op: () => lastOp,
    distSummary, timOf,
    thermal, sourceRows,
    appName: () => currentApp,
    metricItems, fmtPower, shareUrl, toast,
    rerender: update,
  };

  /** Calculation steps for the current design (shared by the page and the PDF report). */
  function calcSteps(res) {
    return Steps.build(calcState, res, lastMap, lastOp, { t, locale: I18N.locale, format: (q, v) => fmt(q, v) });
  }

  function renderSteps(res) {
    const card = $('#steps-card'), box = $('#steps');
    if (!card.open) return; // built on demand
    box.textContent = '';
    if (!res || !res.ok) { box.textContent = t('No results — resolve the errors above.'); return; }
    const st = calcSteps(res);
    const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
    let k = 0;
    st.sections.forEach((sec, i) => {
      const h = el('h3', 'steps-h', `${i + 1}. ${sec.title}`);
      if (sec.intro) h.appendChild(el('span', 'steps-intro', ' · ' + sec.intro));
      box.appendChild(h);
      for (const s of sec.steps) {
        const row = el('div', 'calc-step');
        row.appendChild(el('div', 'calc-n', String(++k)));
        const body = el('div', 'calc-body');
        body.appendChild(el('div', 'calc-t', s.title));
        // Formula strings are escaped by Steps.toHtml before the sub/superscript markup is applied.
        for (const [cls, txt] of [['eq', s.f], ['eq eq-sub', s.sub], ['eq eq-res', s.r]]) {
          if (!txt) continue;
          const d = el('div', cls); d.innerHTML = Steps.toHtml(txt); body.appendChild(d);
        }
        if (s.note) { const d = el('div', 'calc-note'); d.innerHTML = Steps.toHtml(s.note); body.appendChild(d); }
        row.appendChild(body);
        box.appendChild(row);
      }
    });
    box.appendChild(el('h3', 'steps-h', t('References')));
    const ol = el('ol', 'steps-refs');
    st.references.forEach((r) => ol.appendChild(el('li', '', r)));
    box.appendChild(ol);
  }

  // ---------- Design studies (comparison, sweep) ----------

  let study = null, trans = null, guide = null;
  function initStudy() {
    trans = Transient.init({
      t, fmtPower, toast, Physics, Physics2D,
      current: () => ({ state, s: calcState, res: lastResult, map: lastMap }),
    });
    study = Study.init({
      t, fmtPower, toast,
      flowQty: (s) => ({ vol: 'volflow', mass: 'massflow', std: 'stdflow' }[s.flowMode]),
      current: () => ({ state, app: currentApp, s: calcState, res: lastResult, map: lastMap, op: lastOp }),
      load: (s, app) => {
        state = s;
        if (app !== undefined) currentApp = app;
        renderInputs();
        schedule();
      },
    });
  }

  /** Load an example design (toolbar list and gallery). */
  function loadPreset(id) {
    const p = PRESETS[id];
    if (!p) return;
    state = Object.assign({ kCustom: state.kCustom, rhoCustom: state.rhoCustom, cpCustom: state.cpCustom, sources: [], flowSource: 'fixed', pump: state.pump, customFluid: state.customFluid }, clone(p.state));
    currentApp = p.name;
    renderInputs();
    schedule();
    toast(t('Loaded preset: {name}', { name: p.name }));
  }

  function initGuide() {
    guide = Guide.init({
      t, fmtPower, Physics, Physics2D, loadPreset,
      current: () => ({ state, app: currentApp, s: calcState, res: lastResult, map: lastMap, mapView: lastMapView }),
      headline: () => ({ label: $('#hero-label').textContent, value: $('#hero-value').textContent, valid: !$('#hero').classList.contains('invalid') }),
      redrawMap: () => renderMap(lastResult, lastMap),
      /** Change some inputs of the current design. */
      patch: (p) => { Object.assign(state, p); renderInputs(); schedule(); },
    });
  }

  // ---------- Init ----------
  I18N.init();
  populateSelects();
  loadSaved();
  CPData.setCustomFluid(state.customFluid);
  bindEvents();
  bindSourceEvents();
  bindPumpEvents();
  initStudy();
  initGuide();
  renderInputs();
  update();
})();

// Offline support: register the service worker (sw.js, next to the web manifest) so the
// calculator keeps working without a connection and can be installed as an app.
(function () {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  var local = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
  if (location.protocol !== 'https:' && !local) return;
  var link = document.querySelector('link[rel="manifest"]');
  var sw = new URL('sw.js', link ? link.href : location.href).href;
  function register() { navigator.serviceWorker.register(sw).catch(function () {}); }
  if (document.readyState === 'complete') register();
  else window.addEventListener('load', register);
})();

// "Install app": a toolbar button (where the browser can install directly, e.g. Chrome/Edge)
// and an "Install as an app" section on the About page with an install button or, where the
// browser has no install prompt (Safari, Firefox), short instructions. Texts in EN/DE/NL/TR/ES.
(function () {
  if (typeof document === 'undefined' || typeof window === 'undefined') return;
  var TEXT = {
    en: { title: 'Install as an app', body: 'This calculator also works offline. Install it as an app to open it in its own window from the Dock, Start menu or home screen, with or without an internet connection. Updates arrive automatically when you are online.', button: 'Install app', installed: 'You are using the installed app.', done: 'Installed. You can now open it from your apps.', mac: 'In Safari on a Mac: choose File › Add to Dock.', ios: 'On iPhone or iPad: tap Share, then Add to Home Screen.', other: 'In Chrome or Edge: click the install icon in the address bar, or open the browser menu and choose Install. In Safari on a Mac: File › Add to Dock. On iPhone or iPad: Share › Add to Home Screen.' },
    de: { title: 'Als App installieren', body: 'Dieser Rechner funktioniert auch offline. Installieren Sie ihn als App, um ihn in einem eigenen Fenster aus dem Dock, dem Startmenü oder vom Startbildschirm zu öffnen, mit oder ohne Internetverbindung. Updates kommen automatisch, sobald Sie online sind.', button: 'App installieren', installed: 'Sie verwenden die installierte App.', done: 'Installiert. Sie können sie jetzt aus Ihren Apps öffnen.', mac: 'In Safari auf dem Mac: Ablage › Zum Dock hinzufügen.', ios: 'Auf iPhone oder iPad: Teilen tippen, dann Zum Home-Bildschirm.', other: 'In Chrome oder Edge: auf das Installationssymbol in der Adressleiste klicken oder im Browsermenü Installieren wählen. In Safari auf dem Mac: Ablage › Zum Dock hinzufügen. Auf iPhone oder iPad: Teilen › Zum Home-Bildschirm.' },
    nl: { title: 'Installeren als app', body: 'Deze calculator werkt ook offline. Installeer hem als app om hem in een eigen venster te openen vanuit het Dock, het Startmenu of het beginscherm, met of zonder internetverbinding. Updates komen automatisch binnen zodra je online bent.', button: 'App installeren', installed: 'Je gebruikt de geïnstalleerde app.', done: 'Geïnstalleerd. Je kunt hem nu openen vanuit je apps.', mac: 'In Safari op een Mac: kies Archief › Voeg toe aan Dock.', ios: 'Op iPhone of iPad: tik op Deel en daarna op Zet op beginscherm.', other: 'In Chrome of Edge: klik op het installatiepictogram in de adresbalk of kies Installeren in het browsermenu. In Safari op een Mac: Archief › Voeg toe aan Dock. Op iPhone of iPad: Deel › Zet op beginscherm.' },
    tr: { title: 'Uygulama olarak yükle', body: 'Bu hesaplayıcı çevrimdışı da çalışır. Dock, Başlat menüsü veya ana ekrandan kendi penceresinde, internet bağlantısı olsun ya da olmasın açmak için uygulama olarak yükleyin. Çevrimiçi olduğunuzda güncellemeler otomatik olarak gelir.', button: 'Uygulamayı yükle', installed: 'Yüklü uygulamayı kullanıyorsunuz.', done: 'Yüklendi. Artık uygulamalarınızdan açabilirsiniz.', mac: 'Mac’te Safari’de: Dosya › Dock’a Ekle.', ios: 'iPhone veya iPad’de: Paylaş’a, ardından Ana Ekrana Ekle’ye dokunun.', other: 'Chrome veya Edge’de: adres çubuğundaki yükleme simgesine tıklayın ya da tarayıcı menüsünden Yükle’yi seçin. Mac’te Safari’de: Dosya › Dock’a Ekle. iPhone veya iPad’de: Paylaş › Ana Ekrana Ekle.' },
    es: { title: 'Instalar como aplicación', body: 'Esta calculadora también funciona sin conexión. Instálala como aplicación para abrirla en su propia ventana desde el Dock, el menú Inicio o la pantalla de inicio, con o sin conexión a internet. Las actualizaciones llegan solas cuando estás en línea.', button: 'Instalar aplicación', installed: 'Estás usando la aplicación instalada.', done: 'Instalada. Ya puedes abrirla desde tus aplicaciones.', mac: 'En Safari en un Mac: Archivo › Añadir al Dock.', ios: 'En iPhone o iPad: toca Compartir y luego Añadir a pantalla de inicio.', other: 'En Chrome o Edge: haz clic en el icono de instalación de la barra de direcciones o elige Instalar en el menú del navegador. En Safari en un Mac: Archivo › Añadir al Dock. En iPhone o iPad: Compartir › Añadir a pantalla de inicio.' }
  };
  // Toolbar order in every ehcrea calculator: … Install app, Help, About, theme.
  var ABOUT_BUTTONS = '#btnAbout, #about-open, #aboutOpen, [data-dialog="about"]';
  var HELP_BUTTONS = '#btnHelp, #help-open, #helpOpen, [data-dialog="help"]';
  var ICON = '<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M8 2v8M4.5 6.8 8 10.3l3.5-3.5M3 13.5h10" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  var prompt = null, justInstalled = false;

  function lang() { var l = (document.documentElement.lang || 'en').slice(0, 2).toLowerCase(); return TEXT[l] ? l : 'en'; }
  function tx(k) { return TEXT[lang()][k]; }
  function installed() {
    return justInstalled || window.navigator.standalone === true ||
      (window.matchMedia && (matchMedia('(display-mode: standalone)').matches || matchMedia('(display-mode: window-controls-overlay)').matches));
  }
  function platform() {
    var ua = navigator.userAgent;
    if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'ios';
    if (/Macintosh/.test(ua) && /Safari\//.test(ua) && !/Chrome|Chromium|CriOS|Edg|Firefox|OPR/.test(ua)) return 'mac';
    return 'other';
  }
  function install() {
    if (!prompt) return;
    var p = prompt; prompt = null;
    p.prompt();
    (p.userChoice || Promise.resolve({})).then(function (c) { if (c && c.outcome !== 'accepted') prompt = p; render(); });
    render();
  }

  function addStyle() {
    if (document.getElementById('pwa-install-style')) return;
    var s = document.createElement('style');
    s.id = 'pwa-install-style';
    s.textContent =
      '.pwa-install{margin:1rem 0;padding:.85rem 1rem;border:1px solid var(--border, var(--line, #c9ced6));border-radius:var(--radius, 10px)}' +
      '.pwa-install h3{margin:0 0 .4rem;font-size:1rem}.pwa-install p{margin:.35rem 0}' +
      '.pwa-install .pwa-install-cta{display:inline-flex;align-items:center;gap:.45rem;margin-top:.35rem;padding:.5rem .95rem;border:0;border-radius:999px;font:inherit;font-weight:600;cursor:pointer;background:var(--accent);color:var(--accent-ink, var(--bg, #fff))}' +
      '.pwa-install .pwa-install-cta:hover{filter:brightness(1.08)}.pwa-install .pwa-install-cta:focus-visible{outline:2px solid var(--accent);outline-offset:2px}' +
      '.pwa-install-btn{display:inline-flex;align-items:center;gap:.35rem}.pwa-install-btn svg{flex:none}' +
      '@media (max-width:760px){.pwa-install-btn .pwa-label{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}}';
    document.head.appendChild(s);
  }

  function renderToolbar() {
    var btn = document.querySelector('.pwa-install-btn');
    if (!prompt || installed()) { if (btn) btn.remove(); return; }
    var about = document.querySelector(HELP_BUTTONS) || document.querySelector(ABOUT_BUTTONS);
    if (!about) return;
    if (!btn) {
      btn = document.createElement('button');
      btn.type = 'button';
      btn.className = (about.className + ' pwa-install-btn').trim();
      btn.addEventListener('click', install);
      about.parentNode.insertBefore(btn, about);
    }
    if (btn.dataset.lang !== lang()) {
      btn.dataset.lang = lang();
      btn.innerHTML = ICON + '<span class="pwa-label">' + tx('button') + '</span>';
      btn.title = tx('button');
      btn.setAttribute('aria-label', tx('button'));
    }
  }

  function renderAbout() {
    var anchor = document.querySelector('.about-support');
    if (!anchor) return;
    var state = lang() + '|' + (installed() ? 'installed' : prompt ? 'prompt' : platform());
    var box = anchor.parentNode.querySelector(':scope > .pwa-install');
    if (box && box.dataset.state === state) return;
    if (!box) { box = document.createElement('section'); box.className = 'pwa-install'; anchor.parentNode.insertBefore(box, anchor); }
    box.dataset.state = state;
    var html = '<h3>' + tx('title') + '</h3><p>' + tx('body') + '</p>';
    if (installed()) html += '<p><strong>' + tx(justInstalled ? 'done' : 'installed') + '</strong></p>';
    else if (prompt) html += '<button type="button" class="pwa-install-cta">' + ICON + '<span>' + tx('button') + '</span></button>';
    else html += '<p>' + tx(platform()) + '</p>';
    box.innerHTML = html;
    var cta = box.querySelector('.pwa-install-cta');
    if (cta) cta.addEventListener('click', install);
  }

  var busy = false;
  function render() {
    if (busy) return;
    busy = true;
    try { addStyle(); renderToolbar(); renderAbout(); } finally { busy = false; }
  }

  window.addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); prompt = e; render(); });
  window.addEventListener('appinstalled', function () { prompt = null; justInstalled = true; render(); });
  function start() {
    render();
    // The About content and the page language are re-rendered by the app: keep up with it.
    new MutationObserver(function () { if (!busy) render(); })
      .observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['lang'] });
    new MutationObserver(render).observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();

// Google Analytics 4 (one property and stream for all ehcrea calculators on ehcrea.github.io)
// plus a short "Privacy" section on the About page with an off switch. Texts in EN/DE/NL/TR/ES.
// - Loads only on ehcrea.github.io, and never when the browser sends Do Not Track / Global
//   Privacy Control or the visitor turned analytics off (localStorage "ehcrea.analytics" = "off").
// - Only origin + path is reported: ?query and #hash can hold saved inputs and share links.
// - Offline the gtag request simply fails; the service worker does not handle it.
(function () {
  if (typeof document === 'undefined' || typeof window === 'undefined') return;
  var ID = 'G-0SRRQJ1BBN', KEY = 'ehcrea.analytics';
  var TEXT = {
    en: { title: 'Privacy', body: 'This site uses Google Analytics to count visits and see which calculators are used. Only the page address is sent, without your inputs or results, which stay on your device. Advertising features are off, and Google Analytics does not store IP addresses. Analytics is skipped when your browser sends Do Not Track or Global Privacy Control.', off: 'Turn off analytics on this device', on: 'Turn analytics back on', isOff: 'Analytics is off on this device.', browser: 'Your browser asks not to be tracked, so analytics is off.' },
    de: { title: 'Datenschutz', body: 'Diese Seite verwendet Google Analytics, um Besuche zu zählen und zu sehen, welche Rechner genutzt werden. Gesendet wird nur die Seitenadresse, ohne Ihre Eingaben oder Ergebnisse; diese bleiben auf Ihrem Gerät. Werbefunktionen sind ausgeschaltet, und Google Analytics speichert keine IP-Adressen. Sendet Ihr Browser „Do Not Track“ oder „Global Privacy Control“, wird Analytics nicht geladen.', off: 'Analytics auf diesem Gerät ausschalten', on: 'Analytics wieder einschalten', isOff: 'Analytics ist auf diesem Gerät ausgeschaltet.', browser: 'Ihr Browser bittet darum, nicht verfolgt zu werden, daher ist Analytics ausgeschaltet.' },
    nl: { title: 'Privacy', body: 'Deze site gebruikt Google Analytics om bezoeken te tellen en te zien welke calculators worden gebruikt. Alleen het paginaadres wordt verstuurd, zonder je invoer of resultaten; die blijven op je apparaat. Advertentiefuncties staan uit en Google Analytics slaat geen IP-adressen op. Als je browser Do Not Track of Global Privacy Control meestuurt, wordt Analytics niet geladen.', off: 'Analytics uitzetten op dit apparaat', on: 'Analytics weer aanzetten', isOff: 'Analytics staat uit op dit apparaat.', browser: 'Je browser vraagt om niet gevolgd te worden, dus Analytics staat uit.' },
    tr: { title: 'Gizlilik', body: 'Bu site, ziyaretleri saymak ve hangi hesaplayıcıların kullanıldığını görmek için Google Analytics kullanır. Yalnızca sayfa adresi gönderilir; girdileriniz ve sonuçlarınız gönderilmez, cihazınızda kalır. Reklam özellikleri kapalıdır ve Google Analytics IP adreslerini saklamaz. Tarayıcınız Do Not Track veya Global Privacy Control gönderirse Analytics yüklenmez.', off: 'Bu cihazda analitiği kapat', on: 'Analitiği yeniden aç', isOff: 'Bu cihazda analitik kapalı.', browser: 'Tarayıcınız izlenmemeyi istediği için analitik kapalı.' },
    es: { title: 'Privacidad', body: 'Este sitio usa Google Analytics para contar visitas y ver qué calculadoras se usan. Solo se envía la dirección de la página, sin tus datos ni resultados, que se quedan en tu dispositivo. Las funciones publicitarias están desactivadas y Google Analytics no almacena direcciones IP. Si tu navegador envía Do Not Track o Global Privacy Control, Analytics no se carga.', off: 'Desactivar la analítica en este dispositivo', on: 'Volver a activar la analítica', isOff: 'La analítica está desactivada en este dispositivo.', browser: 'Tu navegador pide no ser rastreado, así que la analítica está desactivada.' }
  };
  function lang() { var l = (document.documentElement.lang || 'en').slice(0, 2).toLowerCase(); return TEXT[l] ? l : 'en'; }
  function tx(k) { return TEXT[lang()][k]; }
  function stored() { try { return localStorage.getItem(KEY); } catch (e) { return null; } }
  function store(v) { try { if (v) localStorage.setItem(KEY, v); else localStorage.removeItem(KEY); } catch (e) { /* private mode */ } }
  function browserOptOut() { return navigator.globalPrivacyControl === true || navigator.doNotTrack === '1' || window.doNotTrack === '1'; }
  function url() { return location.origin + location.pathname; }

  var loaded = false, lastPath = null;
  function pageView() {
    if (!loaded || window['ga-disable-' + ID] || location.pathname === lastPath) return;
    lastPath = location.pathname;
    window.gtag('set', { page_location: url() });
    window.gtag('event', 'page_view', { page_location: url(), page_title: document.title });
  }
  function load() {
    if (loaded || location.hostname !== 'ehcrea.github.io' || stored() === 'off' || browserOptOut()) return;
    loaded = true;
    window['ga-disable-' + ID] = false;
    window.dataLayer = window.dataLayer || [];
    window.gtag = window.gtag || function () { window.dataLayer.push(arguments); };
    window.gtag('js', new Date());
    window.gtag('config', ID, { send_page_view: false, page_location: url(), allow_google_signals: false, allow_ad_personalization_signals: false });
    var s = document.createElement('script');
    s.async = true;
    s.src = 'https://www.googletagmanager.com/gtag/js?id=' + ID;
    document.head.appendChild(s);
    // The apps move between calculator pages with history.pushState/replaceState.
    ['pushState', 'replaceState'].forEach(function (m) {
      var orig = history[m];
      if (typeof orig !== 'function') return;
      history[m] = function () { var r = orig.apply(this, arguments); setTimeout(pageView, 0); return r; };
    });
    window.addEventListener('popstate', pageView);
    pageView();
  }
  function setOff(off) {
    store(off ? 'off' : null);
    window['ga-disable-' + ID] = off;
    if (!off) { if (loaded) { lastPath = null; pageView(); } else load(); }
    render();
  }

  function addStyle() {
    if (document.getElementById('privacy-note-style')) return;
    var s = document.createElement('style');
    s.id = 'privacy-note-style';
    s.textContent =
      '.privacy-note{margin:1rem 0;padding:.85rem 1rem;border:1px solid var(--border, var(--line, #c9ced6));border-radius:var(--radius, 10px)}' +
      '.privacy-note h3{margin:0 0 .4rem;font-size:1rem}.privacy-note p{margin:.35rem 0}' +
      '.privacy-note .privacy-toggle{margin-top:.25rem;padding:.4rem .85rem;border:1px solid var(--border-strong, var(--border, var(--line, #8a929e)));border-radius:999px;font:inherit;cursor:pointer;background:transparent;color:inherit}' +
      '.privacy-note .privacy-toggle:focus-visible{outline:2px solid var(--accent);outline-offset:2px}';
    document.head.appendChild(s);
  }
  function render() {
    var anchor = document.querySelector('.about-support');
    if (!anchor) return;
    var off = stored() === 'off', browser = browserOptOut();
    var state = lang() + '|' + (browser ? 'browser' : off ? 'off' : 'on');
    var box = anchor.parentNode.querySelector(':scope > .privacy-note');
    if (box && box.dataset.state === state) return;
    addStyle();
    if (!box) { box = document.createElement('section'); box.className = 'privacy-note'; anchor.parentNode.insertBefore(box, anchor.nextSibling); }
    box.dataset.state = state;
    var html = '<h3>' + tx('title') + '</h3><p>' + tx('body') + '</p>';
    if (browser) html += '<p>' + tx('browser') + '</p>';
    else html += (off ? '<p>' + tx('isOff') + '</p>' : '') + '<button type="button" class="privacy-toggle">' + tx(off ? 'on' : 'off') + '</button>';
    box.innerHTML = html;
    var btn = box.querySelector('.privacy-toggle');
    if (btn) btn.addEventListener('click', function () { setOff(!off); var b = box.querySelector('.privacy-toggle'); if (b) b.focus(); });
  }
  function start() {
    load();
    render();
    new MutationObserver(render).observe(document.body, { childList: true, subtree: true });
    new MutationObserver(render).observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
