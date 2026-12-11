/* FitPulse frontend – Vue 3 (global build, no bundler). */
const { createApp, ref, reactive, computed, watch, onMounted, onUnmounted, nextTick } = Vue;

/* ------------------------------------------------------------------ helpers */
const todayISO = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
const shiftDate = (iso, n) => { const d = new Date(iso + 'T00:00:00'); d.setDate(d.getDate() + n); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
const fmtDate = (iso, opts = { day: 'numeric', month: 'short' }) => new Date(iso + 'T00:00:00').toLocaleDateString(undefined, opts);
const fmtLong = iso => new Date(iso + 'T00:00:00').toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
const hm = min => min == null ? '–' : `${Math.floor(min / 60)}h ${String(Math.round(min % 60)).padStart(2, '0')}m`;
const nf = n => (n == null ? '–' : Number(n).toLocaleString(undefined, { maximumFractionDigits: 1 }));
const MEAL_LABELS = { breakfast: 'Breakfast', mid_morning: 'Mid-morning', lunch: 'Lunch', snacks: 'Snacks', dinner: 'Dinner' };
const KG_PER_LB = 0.45359237;
let pickerSeq = 0;

const state = reactive({ token: localStorage.getItem('fp_token'), user: null, toast: '', video: null });
const ytSearchUrl = name => 'https://www.youtube.com/results?search_query=' + encodeURIComponent(name.replace(/\(.*?\)/g, '') + ' proper form tutorial');
const ytWatchUrl = id => 'https://www.youtube.com/watch?v=' + id;
const ytEmbedUrl = id => 'https://www.youtube-nocookie.com/embed/' + id + '?rel=0';
let toastTimer;
function toast(msg) { if (/workout saved|goal reached|new pr/i.test(msg) && window.fpConfetti) window.fpConfetti(); state.toast = msg; clearTimeout(toastTimer); toastTimer = setTimeout(() => (state.toast = ''), 2600); }

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch('/api' + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(state.token ? { Authorization: 'Bearer ' + state.token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = {};
  try { data = await res.json(); } catch (_) { /* empty body */ }
  if (res.status === 401 && state.token) { logout(); }
  if (!res.ok) throw new Error(data.error || 'Something went wrong.');
  return data;
}
function logout() { state.token = null; state.user = null; localStorage.removeItem('fp_token'); }

/* ------------------------------------------------------------------ charts (plain SVG, no dependency) */

/* ------------------------------------------------------------------ icons (inline SVG, replaces emojis) */
const ICONS = {
  dashboard: '<rect x="3" y="3" width="8" height="10" rx="2"/><rect x="13" y="3" width="8" height="6" rx="2"/><rect x="13" y="11" width="8" height="10" rx="2"/><rect x="3" y="15" width="8" height="6" rx="2"/>',
  dumbbell: '<path d="M6.5 6.5v11M17.5 6.5v11M3 9.5v5M21 9.5v5M6.5 12h11"/>',
  utensils: '<path d="M7 3v7M4 3v4.5a3 3 0 0 0 6 0V3M7 10.5V21M17 3c-2.2 1.6-3 4-3 7h3M17 3v18"/>',
  moon: '<path d="M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5Z"/>',
  scale: '<rect x="3" y="4" width="18" height="16" rx="4"/><path d="M8 10a4.5 4.5 0 0 1 8 0M12 10l1.8-2"/>',
  settings: '<path d="M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1"/><circle cx="15" cy="6" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="17" cy="18" r="2"/>',
  droplet: '<path d="M12 3s6.5 6.2 6.5 11a6.5 6.5 0 0 1-13 0C5.5 9.2 12 3 12 3Z"/>',
  coffee: '<path d="M4 9h12v5a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5V9Z"/><path d="M16 10.5h1.5a2.5 2.5 0 0 1 0 5H16M8 3.5v2M12 3.5v2"/>',
  bolt: '<path d="M13 2 4.5 13.5H11L10 22l9-12h-6.5L13 2Z"/>',
  trophy: '<path d="M8 4h8v5a4 4 0 0 1-8 0V4ZM8 6H5.5A1.5 1.5 0 0 0 4 7.5 3.5 3.5 0 0 0 7.5 11M16 6h2.5A1.5 1.5 0 0 1 20 7.5 3.5 3.5 0 0 1 16.5 11M12 13v4M8.5 20h7M9.5 17h5"/>',
  note: '<path d="M6 3h8l4 4v14H6V3ZM14 3v4h4M9 12h6M9 16h6"/>',
  check: '<path d="M5 12.5 10 17.5 19 7"/>',
  play: '<path d="M8 5.5v13l10.5-6.5L8 5.5Z" fill="currentColor"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  flame: '<path d="M12 3c1 3.5 5 5.5 5 10a5 5 0 0 1-10 0c0-2 1-3 2-4 .3 1.2 1 2 2 2.2C10.5 8.5 11 5.5 12 3Z"/>',
};
const Icon = {
  props: { name: String },
  setup(props) { return { paths: computed(() => ICONS[props.name] || '') }; },
  template: `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" v-html="paths"></svg>`,
};

let chartSeq = 0;
const C_BLUE = '#5aa9ff', C_ORANGE = '#f6b94a', C_PINK = '#f4727f', C_LIME = '#3ee6b0', C_VIOLET = '#a78bfa', C_TEAL = '#22d3ee';
function macroSegments(t) {   // calories coming from protein / carbs / fats (4 / 4 / 9 kcal per gram)
  return [{ label: 'Protein', value: (t.protein || 0) * 4, color: C_BLUE }, { label: 'Carbs', value: (t.carbs || 0) * 4, color: C_ORANGE }, { label: 'Fats', value: (t.fats || 0) * 9, color: C_PINK }];
}
function smoothPath(c) {   // smooth curve through the points that never overshoots between neighbours
  if (c.length < 3) return c.map((p, i) => (i ? 'L' : 'M') + p.x.toFixed(1) + ' ' + p.y.toFixed(1)).join(' ');
  let d = 'M' + c[0].x.toFixed(1) + ' ' + c[0].y.toFixed(1);
  for (let i = 0; i < c.length - 1; i++) {
    const p0 = c[i - 1] || c[i], p1 = c[i], p2 = c[i + 1], p3 = c[i + 2] || p2;
    const lo = Math.min(p1.y, p2.y), hi = Math.max(p1.y, p2.y);
    const y1 = Math.min(hi, Math.max(lo, p1.y + (p2.y - p0.y) / 6)), y2 = Math.min(hi, Math.max(lo, p2.y - (p3.y - p1.y) / 6));
    d += ` C${(p1.x + (p2.x - p0.x) / 6).toFixed(1)} ${y1.toFixed(1)} ${(p2.x - (p3.x - p1.x) / 6).toFixed(1)} ${y2.toFixed(1)} ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
  }
  return d;
}

const LineChart = {
  props: { points: Array, unit: { type: String, default: '' }, color: { type: String, default: '#3ee6b0' }, label: String },
  setup(props) {
    const W = 600, H = 230, P = { l: 44, r: 16, t: 22, b: 30 }, id = 'lc' + (++chartSeq);
    const geo = computed(() => {
      const pts = props.points || [];
      if (!pts.length) return null;
      const vals = pts.map(p => p.value);
      let lo = Math.min(...vals), hi = Math.max(...vals);
      if (lo === hi) { lo = lo * 0.9; hi = hi * 1.1 + 1; }
      const pad = (hi - lo) * 0.15; lo = Math.max(0, lo - pad); hi += pad;
      const x = i => P.l + (pts.length === 1 ? (W - P.l - P.r) / 2 : (i / (pts.length - 1)) * (W - P.l - P.r));
      const y = v => P.t + (1 - (v - lo) / (hi - lo)) * (H - P.t - P.b);
      const coords = pts.map((p, i) => ({ x: x(i), y: y(p.value), ...p }));
      const ticks = [0, 1, 2, 3].map(i => { const v = lo + ((hi - lo) * i) / 3; return { v, y: y(v) }; });
      const step = Math.max(1, Math.ceil(pts.length / 6));
      const line = smoothPath(coords), base = H - P.b, last = coords[coords.length - 1], first = coords[0];
      return { coords, ticks, step, line, area: line + ` L${last.x.toFixed(1)} ${base} L${first.x.toFixed(1)} ${base} Z`, last };
    });
    return { geo, W, H, P, nf, id };
  },
  template: `
  <div v-if="!geo" class="empty"><b>No data yet</b>Log this to see a trend here.</div>
  <svg v-else class="chart pretty" :viewBox="'0 0 '+W+' '+H" role="img" :aria-label="label || 'Line chart'">
    <defs><linearGradient :id="id" x1="0" y1="0" x2="0" y2="1"><stop offset="0" :stop-color="color" stop-opacity=".38"/><stop offset="1" :stop-color="color" stop-opacity="0"/></linearGradient></defs>
    <g v-for="t in geo.ticks" :key="t.y"><line class="grid-line" :x1="P.l" :x2="W-P.r" :y1="t.y" :y2="t.y"/><text :x="P.l-8" :y="t.y+4" text-anchor="end">{{ nf(Math.round(t.v*10)/10) }}</text></g>
    <path :d="geo.area" :fill="'url(#'+id+')'" class="area"/>
    <path :d="geo.line" fill="none" :stroke="color" stroke-width="3" stroke-linejoin="round" stroke-linecap="round" class="glow draw" :style="{color: color}" pathLength="1"/>
    <g v-for="(c,i) in geo.coords" :key="i">
      <circle v-if="geo.coords.length <= 31" :cx="c.x" :cy="c.y" r="3.5" :fill="color" class="dotp"><title>{{ c.label }}: {{ nf(c.value) }} {{ unit }}</title></circle>
      <text v-if="i % geo.step === 0 || i === geo.coords.length-1" :x="c.x" :y="H-9" text-anchor="middle">{{ c.label }}</text>
    </g>
    <circle :cx="geo.last.x" :cy="geo.last.y" r="9" :fill="color" opacity=".25" class="pulse"/><circle :cx="geo.last.x" :cy="geo.last.y" r="5" :fill="color" stroke="#0b1020" stroke-width="2"/>
    <text class="tip" :x="geo.last.x" :y="geo.last.y-14" text-anchor="end">{{ nf(geo.last.value) }} {{ unit }}</text>
  </svg>`,
};

const BarChart = {
  props: { bars: Array, unit: { type: String, default: '' }, color: { type: String, default: '#5aa9ff' }, target: Number, label: String },
  setup(props) {
    const W = 600, H = 220, P = { l: 40, r: 10, t: 22, b: 28 }, id = 'bc' + (++chartSeq);
    const geo = computed(() => {
      const bs = props.bars || [];
      if (!bs.length || bs.every(b => !b.value)) return null;
      const hi = Math.max(...bs.map(b => b.value), props.target || 0) * 1.18 || 1;
      const slot = (W - P.l - P.r) / bs.length, bw = Math.min(40, slot * 0.64);
      const y = v => P.t + (1 - v / hi) * (H - P.t - P.b);
      return { hi, bw, slot, y, labels: bs.length <= 10, step: Math.max(1, Math.ceil(bs.length / 8)),
        items: bs.map((b, i) => ({ ...b, x: P.l + slot * i + (slot - bw) / 2, y: y(b.value), h: H - P.b - y(b.value) })),
        ticks: [0, 0.5, 1].map(f => ({ v: (hi / 1.18) * f, y: y((hi / 1.18) * f) })) };
    });
    return { geo, W, H, P, nf, id };
  },
  template: `
  <div v-if="!geo" class="empty"><b>Nothing logged yet</b>Your bars will appear here.</div>
  <svg v-else class="chart pretty" :viewBox="'0 0 '+W+' '+H" role="img" :aria-label="label || 'Bar chart'">
    <defs><linearGradient :id="id" x1="0" y1="0" x2="0" y2="1"><stop offset="0" :stop-color="color"/><stop offset="1" :stop-color="color" stop-opacity=".25"/></linearGradient></defs>
    <g v-for="t in geo.ticks" :key="t.y"><line class="grid-line" :x1="P.l" :x2="W-P.r" :y1="t.y" :y2="t.y"/><text :x="P.l-6" :y="t.y+4" text-anchor="end">{{ nf(Math.round(t.v)) }}</text></g>
    <g v-for="(b,i) in geo.items" :key="i">
      <rect class="bar-rect" :x="b.x" :y="b.y" :width="geo.bw" :height="Math.max(b.h,0)" rx="7" :fill="'url(#'+id+')'" :style="{animationDelay: (i*40)+'ms'}"><title>{{ b.label }}: {{ nf(b.value) }} {{ unit }}</title></rect>
      <text v-if="geo.labels && b.value" class="val" :x="b.x+geo.bw/2" :y="b.y-6" text-anchor="middle">{{ nf(Math.round(b.value*10)/10) }}</text>
      <text v-if="i % geo.step === 0" :x="b.x+geo.bw/2" :y="H-9" text-anchor="middle">{{ b.label }}</text>
    </g>
    <g v-if="target"><line :x1="P.l" :x2="W-P.r" :y1="geo.y(target)" :y2="geo.y(target)" stroke="#f6b94a" stroke-dasharray="6 5" stroke-width="1.6"/><text class="tgt" :x="W-P.r" :y="geo.y(target)-5" text-anchor="end">target {{ nf(target) }}</text></g>
  </svg>`,
};

/* donut / pie chart: segments = [{label, value, color}], optional max draws the unfilled part as a track (progress ring) */
const DonutChart = {
  props: { segments: Array, max: Number, size: { type: Number, default: 170 }, top: String, bottom: String, unit: { type: String, default: '' }, legend: { type: Boolean, default: true } },
  setup(props) {
    const R = 70, C = 2 * Math.PI * R;
    const view = computed(() => {
      const segs = (props.segments || []).filter(s => s.value > 0);
      const sum = segs.reduce((a, s) => a + s.value, 0);
      const total = Math.max(props.max || 0, sum);
      if (!total) return { empty: true, arcs: [], total: 0, sum: 0 };
      const gap = segs.length > 1 || props.max ? Math.min(5, C * 0.015) : 0;
      let acc = 0;
      const arcs = segs.map(s => { const len = (s.value / total) * C; const a = { ...s, len: Math.max(0, len - gap), off: -acc, pct: Math.round((s.value / sum) * 100) }; acc += len; return a; });
      return { empty: false, arcs, total, sum };
    });
    return { R, C, view, nf };
  },
  template: `
  <div class="donut" :style="{'--size': size+'px'}">
    <div class="donutsvg"><svg :viewBox="'0 0 180 180'" role="img" :aria-label="(top||'') + ' ' + (bottom||'')">
      <circle cx="90" cy="90" :r="R" fill="none" stroke="rgba(255,255,255,.07)" stroke-width="20"/>
      <g transform="rotate(-90 90 90)" class="arcs">
        <circle v-for="(a,i) in view.arcs" :key="i" cx="90" cy="90" :r="R" fill="none" :stroke="a.color" stroke-width="20" stroke-linecap="round" :stroke-dasharray="a.len+' '+(C-a.len)" :stroke-dashoffset="a.off" class="arc" :style="{animationDelay:(i*120)+'ms'}"><title>{{ a.label }}: {{ nf(Math.round(a.value)) }} {{ unit }} ({{ a.pct }}%)</title></circle>
      </g>
      <text x="90" y="88" text-anchor="middle" class="dtop">{{ view.empty ? '—' : top }}</text><text x="90" y="108" text-anchor="middle" class="dbot">{{ view.empty ? 'no data yet' : bottom }}</text>
    </svg></div>
    <ul v-if="legend && !view.empty" class="dlegend"><li v-for="(a,i) in view.arcs" :key="i"><span class="dot" :style="{background:a.color}"></span><span class="grow">{{ a.label }}</span><b>{{ nf(Math.round(a.value)) }}<small> {{ unit }}</small></b><span class="muted small">{{ a.pct }}%</span></li></ul>
  </div>`,
};

/* ------------------------------------------------------------------ shared: exercise picker + big 3 card */
const ExercisePicker = {
  props: { exercises: { type: Array, default: () => [] }, meta: { type: Object, default: () => ({ muscles: [], equipment: [] }) }, label: { type: String, default: 'Add exercise' } },
  emits: ['pick', 'created'],
  setup(props, { emit }) {
    const uid = 'xp' + (++pickerSeq), q = ref(''), open = ref(false), showNew = ref(false), err = ref('');
    const nw = reactive({ muscle_group: '', equipment: '' });
    const results = computed(() => { const t = q.value.trim().toLowerCase(); return props.exercises.filter(e => !t || e.exercise_name.toLowerCase().includes(t) || e.muscle_group.toLowerCase().includes(t) || e.equipment.toLowerCase().includes(t) || (e.author || '').toLowerCase().includes(t)).slice(0, 40); });
    const exact = computed(() => props.exercises.some(e => e.exercise_name.toLowerCase() === q.value.trim().replace(/\s+/g, ' ').toLowerCase()));
    function choose(e) { emit('pick', e); q.value = ''; open.value = false; showNew.value = false; err.value = ''; }
    async function create() {
      err.value = '';
      try {
        const r = await api('/exercises', { method: 'POST', body: { exercise_name: q.value.trim(), muscle_group: nw.muscle_group, equipment: nw.equipment } });
        emit('created'); toast('Custom exercise added'); choose({ exercise_id: r.exercise_id, exercise_name: r.exercise_name, muscle_group: r.muscle_group, equipment: r.equipment });
      } catch (e) { err.value = e.message; }
    }
    return { uid, q, open, showNew, err, nw, results, exact, choose, create };
  },
  template: `
  <div class="stack" style="gap:8px">
    <div><label :for="uid">{{ label }}</label><input :id="uid" v-model="q" @focus="open=true" @keydown.esc="open=false" autocomplete="off" placeholder="Search by name, muscle or equipment (e.g. bench, squat, dumbbell)"></div>
    <div v-if="open" class="searchresults" role="listbox" aria-label="Exercise results">
      <div v-for="e in results" :key="e.exercise_id" class="item" tabindex="0" role="option" @click="choose(e)" @keydown.enter="choose(e)"><div class="grow">{{ e.exercise_name }} <span v-if="e.shared" class="chip accent">added by {{ e.author }}</span></div><span class="chip">{{ e.muscle_group }}</span><span class="chip">{{ e.equipment }}</span></div>
      <div v-if="!results.length" class="small muted" style="padding:12px">No exercise matches "{{ q }}".</div>
      <div v-if="q.trim().length > 1 && !exact" class="item" tabindex="0" @click="showNew=true" @keydown.enter="showNew=true"><b>+ Create a custom exercise "{{ q.trim() }}"</b></div>
      <div class="item" tabindex="0" @click="open=false" @keydown.enter="open=false"><span class="muted small">Close list</span></div></div>
    <div v-if="showNew" class="card stack" style="background:var(--bg2)"><b>New custom exercise: {{ q.trim() }}</b>
      <div class="grid g2"><div><label :for="uid+'m'">Muscle group</label><select :id="uid+'m'" v-model="nw.muscle_group"><option value="">Choose…</option><option v-for="m in meta.muscles" :key="m">{{ m }}</option></select></div>
        <div><label :for="uid+'e'">Equipment</label><select :id="uid+'e'" v-model="nw.equipment"><option value="">Choose…</option><option v-for="m in meta.equipment" :key="m">{{ m }}</option></select></div></div>
      <div v-if="err" class="notice err" role="alert">{{ err }}</div>
      <div class="row"><button class="btn" :disabled="!nw.muscle_group || !nw.equipment" @click="create">Add and use it</button><button class="btn ghost" @click="showNew=false">Cancel</button></div></div>
  </div>`,
};

const Big3Card = {
  props: { data: Object, unit: String },
  setup() { return { nf, fmtDate }; },
  template: `
  <div class="card"><h3>Powerlifting big 3 · estimated 1-rep max</h3>
    <div class="grid g4">
      <div v-for="l in data.lifts" :key="l.lift"><div class="small muted">{{ l.lift }}</div><div class="stat">{{ l.est_1rm ? nf(l.est_1rm) : '–' }}<small>{{ unit }}</small></div>
        <div v-if="l.from" class="small muted">from {{ l.from.weight }} × {{ l.from.reps }} · {{ fmtDate(l.from.date) }}</div>
        <div v-if="l.from && (l.heaviest.weight !== l.from.weight || l.heaviest.reps !== l.from.reps)" class="small muted">heaviest set {{ l.heaviest.weight }} × {{ l.heaviest.reps }}</div>
        <div v-if="!l.from" class="small muted">Log {{ l.exercise }}</div></div>
      <div><div class="small muted">Total</div><div class="stat" style="color:var(--accent)">{{ data.total ? nf(data.total) : '–' }}<small>{{ unit }}</small></div><div class="small muted">{{ data.total ? 'squat + bench + deadlift' : 'Log all three lifts' }}</div></div></div>
    <div class="small muted" style="margin-top:10px">Estimated with the Epley formula from your best set of 1–12 reps (a single is counted as is). It's a guide, not a tested max.</div></div>`,
};

/* ------------------------------------------------------------------ auth */
const AuthView = {
  setup() {
    const mode = ref('login'), busy = ref(false), error = ref('');
    const f = reactive({ name: '', email: '', password: '', calorie_target: 2200, recovery_code: '', new_password: '' });
    const pending = ref(null), saved = ref(false), copied = ref(false);  // a new recovery code to show before entering the app
    function enter(r) { state.token = r.token; state.user = r.user; localStorage.setItem('fp_token', r.token); }
    async function submit() {
      busy.value = true; error.value = '';
      try {
        if (mode.value === 'forgot') {
          const r = await api('/auth/reset', { method: 'POST', body: { email: f.email, recovery_code: f.recovery_code, new_password: f.new_password } });
          pending.value = r; return;
        }
        const body = mode.value === 'login' ? { email: f.email, password: f.password } : { name: f.name, email: f.email, password: f.password, calorie_target: f.calorie_target };
        const r = await api('/auth/' + (mode.value === 'login' ? 'login' : 'register'), { method: 'POST', body });
        if (r.recovery_code) pending.value = r; else enter(r);
      } catch (e) { error.value = e.message; } finally { busy.value = false; }
    }
    /* Google sign-in: the server tells us whether a Google client id is configured */
    const gid = ref(''), gbtn = ref(null);
    function loadGsi() {
      return new Promise((ok, no) => {
        if (window.google && window.google.accounts) return ok();
        const s = document.createElement('script'); s.src = 'https://accounts.google.com/gsi/client'; s.async = true;
        s.onload = ok; s.onerror = no; document.head.appendChild(s);
      });
    }
    async function onGoogle(resp) {
      busy.value = true; error.value = '';
      try {
        const r = await api('/auth/google', { method: 'POST', body: { credential: resp.credential } });
        if (r.recovery_code) pending.value = r; else enter(r);
      } catch (e) { error.value = e.message; } finally { busy.value = false; }
    }
    function drawGoogle() {
      if (!gid.value || !gbtn.value || !(window.google && window.google.accounts)) return;
      google.accounts.id.initialize({ client_id: gid.value, callback: onGoogle });
      google.accounts.id.renderButton(gbtn.value, { theme: 'filled_black', size: 'large', shape: 'pill', text: 'continue_with', width: 300 });
    }
    onMounted(async () => {
      try { const c = await api('/config'); if (c.google_client_id) { await loadGsi(); gid.value = c.google_client_id; } } catch (_) { /* Google sign-in is optional */ }
    });
    watch([gid, gbtn], () => nextTick(drawGoogle));
    async function copyCode() { try { await navigator.clipboard.writeText(pending.value.recovery_code); copied.value = true; } catch (_) { /* user can copy by hand */ } }
    return { mode, f, busy, error, submit, pending, saved, copied, copyCode, enter, gid, gbtn };
  },
  template: `
  <div class="authwrap"><div class="authgrid">
   <div class="authhero">
    <div class="hero">Fit<b>Pulse</b></div>
    <p class="lead">Lift. Eat. Sleep. <em>Watch yourself get better</em>, one day at a time.</p>
    <div class="pills"><span><Icon name="dumbbell"/> Workouts &amp; PRs</span><span><Icon name="utensils"/> 5-meal tracker</span><span><Icon name="droplet"/> Water &amp; creatine</span><span><Icon name="moon"/> Sleep</span><span><Icon name="scale"/> Body weight</span></div>
    <div class="marquee" aria-hidden="true"><div><span>SQUAT</span><span>BENCH</span><span>DEADLIFT</span><span>PROTEIN</span><span>SLEEP</span><span>REPEAT</span><span>SQUAT</span><span>BENCH</span><span>DEADLIFT</span><span>PROTEIN</span><span>SLEEP</span><span>REPEAT</span></div></div>
   </div>
   <div class="authcard stack">
    <div v-if="pending" class="card stack"><h2 style="margin:0">Save your recovery code</h2>
      <p class="muted" style="margin:0">If you forget your password, this code is the only way to get back into your account. Write it down or save it somewhere safe. It's shown only once.</p>
      <div class="stat" style="letter-spacing:.08em;text-align:center;user-select:all" aria-label="Recovery code">{{ pending.recovery_code }}</div>
      <div class="row"><button type="button" class="btn ghost" @click="copyCode">{{ copied ? 'Copied ✓' : 'Copy code' }}</button></div>
      <label class="row" style="color:var(--text)"><input type="checkbox" v-model="saved"> I've saved my recovery code</label>
      <button class="btn" :disabled="!saved" @click="enter(pending)">Continue</button></div>
    <form v-else class="card stack" @submit.prevent="submit">
      <div v-if="mode==='forgot'"><h2 style="margin:0 0 4px">Reset your password</h2><div class="small muted">Enter your email, the recovery code you saved when you created your account, and a new password.</div></div>
      <div v-else class="tabs"><button type="button" :class="{on:mode==='login'}" @click="mode='login'">Log in</button><button type="button" :class="{on:mode==='register'}" @click="mode='register'">Create account</button></div>
      <div v-if="mode==='register'"><label for="a-name">Name</label><input id="a-name" v-model="f.name" required autocomplete="name"></div>
      <div><label for="a-email">Email</label><input id="a-email" type="email" v-model="f.email" required autocomplete="email"></div>
      <div v-if="mode==='forgot'"><label for="a-rc">Recovery code</label><input id="a-rc" v-model="f.recovery_code" required autocomplete="off" placeholder="XXXX-XXXX-XXXX" style="text-transform:uppercase"></div>
      <div v-if="mode==='forgot'"><label for="a-npw">New password (min. 8 characters)</label><input id="a-npw" type="password" v-model="f.new_password" required minlength="8" autocomplete="new-password"></div>
      <div v-else><label for="a-pw">Password {{ mode==='register' ? '(min. 8 characters)' : '' }}</label><input id="a-pw" type="password" v-model="f.password" required minlength="8" :autocomplete="mode==='login' ? 'current-password' : 'new-password'"></div>
      <div v-if="mode==='register'"><label for="a-cal">Daily calorie target (kcal)</label><input id="a-cal" type="number" min="800" max="6000" v-model.number="f.calorie_target"><div class="small muted" style="margin-top:4px">You can change this any time in Settings. It's a personal target, not medical advice.</div></div>
      <div v-if="error" class="notice err" role="alert">{{ error }}</div>
      <button class="btn" :disabled="busy">{{ busy ? 'Please wait…' : (mode==='login' ? 'Log in' : mode==='forgot' ? 'Reset password' : 'Create account') }}</button>
      <template v-if="gid && mode!=='forgot'"><div class="divider">or</div><div class="gwrap"><div ref="gbtn"></div></div></template>
      <div v-if="mode==='login'" class="small"><a href="#" @click.prevent="mode='forgot'; error=''">Forgot your password?</a></div>
      <div v-if="mode==='forgot'" class="small"><a href="#" @click.prevent="mode='login'; error=''">Back to log in</a></div>
      <p class="small muted" style="margin:0">We only store what the features need: your account, workouts, meals and sleep logs. You can export or delete everything in Settings.</p>
    </form>
   </div>
  </div></div>`,
};

/* ------------------------------------------------------------------ dashboard */
const DashboardView = {
  components: { BarChart, Big3Card, DonutChart },
  emits: ['go'],
  setup(_, { emit }) {
    const d = ref(null), error = ref('');
    onMounted(async () => { try { d.value = await api('/dashboard'); } catch (e) { error.value = e.message; } });
    const t = ref(null);  // today's checklist
    async function loadToday() { try { t.value = await api('/today'); } catch (_) { /* checklist is optional */ } }
    onMounted(loadToday);
    async function quickWater(ml) { const was = t.value && t.value.water.total_ml >= t.value.water.target_ml; await api('/water', { method: 'POST', body: { amount_ml: ml } }); await loadToday(); if (!was && t.value && t.value.water.total_ml >= t.value.water.target_ml) toast('Water goal reached'); }
    async function toggleCreatine() { await api('/creatine', { method: 'POST', body: { taken: !t.value.creatine.taken } }); await loadToday(); }
    const bodyWeight = computed(() => t.value && t.value.weight.profile_kg ? (state.user.weight_unit === 'lb' ? t.value.weight.profile_kg / KG_PER_LB : t.value.weight.profile_kg) : null);
    const calPct = computed(() => d.value ? Math.min(100, (d.value.nutrition.totals.calories / d.value.nutrition.target) * 100) : 0);
    const over = computed(() => d.value && d.value.nutrition.totals.calories > d.value.nutrition.target);
    const MEALS_N = 5;
    const sessBars = computed(() => d.value ? d.value.workouts.weekly.map(w => ({ label: fmtDate(w.week_start), value: w.sessions })) : []);
    const ringSegs = computed(() => d.value ? [{ label: 'Eaten', value: d.value.nutrition.totals.calories, color: over.value ? C_ORANGE : C_LIME }] : []);
    const macroSegs = computed(() => d.value ? macroSegments(d.value.nutrition.totals) : []);
    return { d, error, calPct, over, sessBars, t, quickWater, toggleCreatine, bodyWeight, MEALS_N, state, hm, nf, fmtDate, fmtLong, ringSegs, macroSegs, go: p => emit('go', p) };
  },
  template: `
  <div>
    <div class="pagehead"><div><h1>Today</h1><div class="muted">{{ d ? fmtLong(d.today) : '' }}</div></div>
      <div class="row wrap"><button class="btn" @click="go('workouts')">+ Log workout</button><button class="btn ghost" @click="go('nutrition')">+ Log meal</button><button class="btn ghost" @click="go('sleep')">+ Log sleep</button></div></div>
    <div v-if="error" class="notice err">{{ error }}</div>
    <div v-else-if="!d" class="muted">Loading your dashboard…</div>
    <template v-else>
      <div class="grid g2" style="margin-bottom:16px">
        <div class="card"><h3>Calories today</h3>
          <div class="donuts">
            <DonutChart :segments="ringSegs" :max="d.nutrition.target" :size="150" :top="nf(Math.round(d.nutrition.totals.calories))" :bottom="d.nutrition.remaining >= 0 ? d.nutrition.remaining + ' kcal left' : Math.abs(d.nutrition.remaining) + ' over'" unit="kcal" :legend="false"/>
            <DonutChart :segments="macroSegs" :size="150" :top="nf(Math.round(d.nutrition.totals.protein))+' g'" bottom="protein" unit="kcal" :legend="true"/>
          </div>
          <div class="macros"><div><span class="dot" style="background:var(--blue)"></span>Protein<b>{{ nf(d.nutrition.totals.protein) }}<small v-if="d.nutrition.targets.protein"> / {{ d.nutrition.targets.protein }} g</small><small v-else> g</small></b></div><div><span class="dot" style="background:var(--orange)"></span>Carbs<b>{{ nf(d.nutrition.totals.carbs) }}<small v-if="d.nutrition.targets.carbs"> / {{ d.nutrition.targets.carbs }} g</small><small v-else> g</small></b></div><div><span class="dot" style="background:var(--pink)"></span>Fats<b>{{ nf(d.nutrition.totals.fats) }}<small v-if="d.nutrition.targets.fat"> / {{ d.nutrition.targets.fat }} g</small><small v-else> g</small></b></div></div>
          <div v-if="!d.nutrition.targets.goal" class="notice" style="margin-top:10px">Bulking, cutting or maintaining? <a href="#settings" @click.prevent="go('settings')">Get calorie and macro targets for your goal</a>.</div>
          <div v-if="d.nutrition.totals.macro_coverage < 1" class="small muted" style="margin-top:8px">Macros cover {{ Math.round(d.nutrition.totals.macro_coverage*100) }}% of today's entries (some foods have no macro data).</div>
          <div class="small muted" style="margin-top:8px">Nutrition values are estimates and vary by recipe, portion and preparation.</div></div>
        <div class="card"><h3>Personal records</h3>
          <div v-if="!d.strength.prs.length" class="empty"><b>No records yet</b>Log a weighted set and your heaviest lifts show up here.</div>
          <ul v-else class="list"><li v-for="p in d.strength.prs" :key="p.exercise_id"><span class="grow">{{ p.exercise_name }}</span><b>{{ nf(p.max_weight) }} {{ d.weight_unit }}</b><span class="muted small">{{ fmtDate(p.date) }}</span></li></ul></div>
      </div>
      <div v-if="t" class="card" style="margin-bottom:16px"><h3>Today's checklist</h3>
        <div class="grid g3">
          <div class="todo" :class="{done: t.water.total_ml >= t.water.target_ml}"><div class="row between"><b><Icon name="droplet"/> Water</b><span class="small muted">{{ nf(t.water.total_ml/1000) }} / {{ nf(t.water.target_ml/1000) }} L</span></div>
            <div class="bar" style="margin:8px 0"><i :style="{width: Math.min(100, t.water.total_ml/t.water.target_ml*100)+'%', background:'var(--blue)'}"></i></div>
            <div class="row"><button class="btn ghost sm" @click="quickWater(250)">+250 ml</button><button class="btn ghost sm" @click="quickWater(500)">+500 ml</button></div></div>
          <div v-if="t.creatine.opt_in" class="todo" :class="{done: t.creatine.taken}"><div class="row between"><b><Icon name="bolt"/> Creatine</b><span class="small muted">{{ t.creatine.dose_g }} g</span></div>
            <div style="margin-top:8px"><button class="btn sm" :class="{ghost: t.creatine.taken}" @click="toggleCreatine">{{ t.creatine.taken ? '✓ Taken (undo)' : 'Mark as taken' }}</button></div></div>
          <div class="todo" :class="{done: t.weight.today_kg}"><b><Icon name="scale"/> Weight</b><div class="small muted" style="margin:6px 0 8px">{{ t.weight.today_kg ? 'Logged today' : 'Not logged today' }}</div><button class="btn ghost sm" @click="go('body')">{{ t.weight.today_kg ? 'See trend' : 'Log weight' }}</button></div>
          <div class="todo" :class="{done: t.workouts > 0}"><b><Icon name="dumbbell"/> Workout</b><div class="small muted" style="margin:6px 0 8px">{{ t.workouts > 0 ? 'Logged today' : 'Nothing logged yet' }}</div><button class="btn ghost sm" @click="go('workouts')">{{ t.workouts > 0 ? 'Add another' : 'Log workout' }}</button></div>
          <div class="todo" :class="{done: t.meals_logged.length >= 3}"><b><Icon name="utensils"/> Meals</b><div class="small muted" style="margin:6px 0 8px">{{ t.meals_logged.length }} of {{ MEALS_N }} meals logged</div><button class="btn ghost sm" @click="go('nutrition')">Log a meal</button></div>
          <div class="todo" :class="{over: t.caffeine.total_mg > t.caffeine.limit_mg}"><b><Icon name="coffee"/> Caffeine</b><div class="small muted" style="margin:6px 0 8px">{{ t.caffeine.total_mg }} / {{ t.caffeine.limit_mg }} mg today</div><button class="btn ghost sm" @click="go('nutrition')">Log caffeine</button></div>
          <div class="todo" :class="{done: t.sleep_logged}"><b><Icon name="moon"/> Sleep</b><div class="small muted" style="margin:6px 0 8px">{{ t.sleep_logged ? "Last night's sleep is logged" : "Last night isn't logged yet" }}</div><button class="btn ghost sm" @click="go('sleep')">{{ t.sleep_logged ? 'See sleep' : 'Log sleep' }}</button></div>
        </div>
        <div class="small muted" style="margin-top:8px">A simple nudge list for the day. FitPulse doesn't send push notifications.</div></div>
      <div class="grid g4" style="margin-bottom:16px">
        <div class="card"><h3>This week</h3><div class="stat">{{ d.workouts.this_week }}<small>/ {{ d.workouts.weekly_goal }} sessions</small></div>
          <div class="bar" style="margin-top:10px" role="progressbar" :aria-valuenow="d.workouts.this_week" :aria-valuemax="d.workouts.weekly_goal"><i :style="{width: Math.min(100, d.workouts.this_week / d.workouts.weekly_goal * 100)+'%'}"></i></div></div>
        <div class="card"><h3>Body weight</h3><div v-if="bodyWeight" class="stat">{{ nf(Math.round(bodyWeight*10)/10) }}<small>{{ state.user.weight_unit }}</small></div><div v-else class="muted">Not logged yet</div><div class="small muted" style="margin-top:8px"><a href="#body" @click.prevent="go('body')">Log weight or see the trend</a></div></div>
        <div class="card"><h3>Consistency</h3><div class="stat">{{ d.workouts.streak_weeks }}<small>week{{ d.workouts.streak_weeks===1?'':'s' }} in a row</small></div><div class="small muted" style="margin-top:8px">Weeks with at least one session. Rest is part of training.</div></div>
        <div class="card"><h3>Avg sleep (7 d)</h3><div class="stat">{{ hm(d.sleep.avg_min_7d) }}</div><div class="small muted" style="margin-top:8px">{{ d.sleep.nights_logged_7d }} night{{ d.sleep.nights_logged_7d===1?'':'s' }} logged · goal {{ d.sleep.target_h }} h</div></div>
      </div>
      <Big3Card v-if="d.strength.big3" :data="d.strength.big3" :unit="d.weight_unit" style="margin-bottom:16px"/>
      <div class="grid g2" style="margin-bottom:16px">

        <div class="card span2"><h3>Sessions per week</h3><BarChart :bars="sessBars" color="#3ee6b0" :target="d.workouts.weekly_goal" unit="sessions" label="Sessions per week"/></div>
      </div>
      <div class="card"><h3>Recent workouts</h3>
        <div v-if="!d.workouts.recent.length" class="empty"><b>No workouts logged yet</b>Start with one of your saved routines.</div>
        <ul v-else class="list"><li v-for="s in d.workouts.recent" :key="s.session_id"><span class="chip">{{ fmtDate(s.session_date) }}</span><span class="grow">{{ s.routine_name || 'Workout' }}</span><b>{{ s.n_sets }} sets</b></li></ul></div>
    </template>
  </div>`,
};

/* ------------------------------------------------------------------ workouts */
const WorkoutsView = {
  components: { LineChart, ExercisePicker, Big3Card },
  setup() {
    const tab = ref('routines');
    const unit = computed(() => state.user.weight_unit);
    const exercises = ref([]), meta = reactive({ muscles: [], equipment: [] }), routines = ref([]), sessions = ref([]);
    const msg = ref(''), err = ref('');
    function demo(eid, name) { const ex = exercises.value.find(e => e.exercise_id === eid); state.video = { name, id: ex ? ex.video_id : null }; }

    async function loadExercises() { const r = await api('/exercises'); exercises.value = r.items; meta.muscles = r.muscles; meta.equipment = r.equipment; }
    async function loadRoutines() { routines.value = await api('/routines'); }
    async function loadSessions() { sessions.value = await api('/sessions?limit=60&sets=1&q=' + encodeURIComponent(sq.value.trim())); }
    const sq = ref(''); let sqt;
    watch(sq, () => { clearTimeout(sqt); sqt = setTimeout(() => loadSessions().catch(e => (err.value = e.message)), 250); });
    onMounted(() => Promise.all([loadExercises(), loadRoutines(), loadSessions(), loadSplits()]).catch(e => (err.value = e.message)));

    /* ---- logger */
    const draft = reactive({ id: null, date: todayISO(), routine_name: '', notes: '', blocks: [] });
    const pick = ref('');
    const saving = ref(false);
    const emptySet = () => ({ repetitions: '', weight: '' });
    async function addBlock(ex, nSets = 3, targetReps = '') {
      if (draft.blocks.some(b => b.exercise_id === ex.exercise_id)) return;
      const b = reactive({ exercise_id: ex.exercise_id, name: ex.exercise_name, muscle: ex.muscle_group, hint: '', sets: Array.from({ length: nSets }, () => ({ repetitions: targetReps, weight: '' })) });
      draft.blocks.push(b);
      try { // prefill from last time so progressive overload is easy to track
        const last = await api('/last-sets/' + ex.exercise_id);
        if (last.sets.length) {
          b.hint = `Last time (${fmtDate(last.date)}): ` + last.sets.map(s => `${s.repetitions}×${s.weight}`).join(', ');
          b.sets.forEach((s, i) => { const l = last.sets[Math.min(i, last.sets.length - 1)]; if (s.weight === '') s.weight = l.weight; if (s.repetitions === '') s.repetitions = l.repetitions; });
        }
      } catch (_) { /* hint is optional */ }
    }
    function addPicked(ev) { const ex = exercises.value.find(e => e.exercise_id === Number(ev.target.value)); if (ex) addBlock(ex); ev.target.value = ''; pick.value = ''; }
    function loadRoutine(r) {
      draft.id = null; draft.routine_name = r.routine_name; draft.blocks = [];
      r.exercises.forEach(re => addBlock({ exercise_id: re.exercise_id, exercise_name: re.exercise_name, muscle_group: re.muscle_group }, re.target_sets, re.target_reps));
      tab.value = 'log'; window.scrollTo({ top: 0, behavior: 'smooth' });
    }
    function resetDraft() { Object.assign(draft, { id: null, date: todayISO(), routine_name: '', notes: '', blocks: [] }); }

    async function saveSession() {
      err.value = ''; saving.value = true;
      const sets = draft.blocks.flatMap(b => b.sets.map(s => ({ exercise_id: b.exercise_id, repetitions: s.repetitions, weight: s.weight === '' ? 0 : s.weight })));
      try {
        const body = { session_date: draft.date, routine_name: draft.routine_name, notes: draft.notes, sets };
        if (draft.id) await api('/sessions/' + draft.id, { method: 'PUT', body }); else await api('/sessions', { method: 'POST', body });
        toast(draft.id ? 'Workout updated' : 'Workout saved'); resetDraft(); await loadSessions(); tab.value = 'history';
      } catch (e) { err.value = e.message; } finally { saving.value = false; }
    }
    function editSession(s) {
      resetDraft(); draft.id = s.session_id; draft.date = s.session_date; draft.routine_name = s.routine_name; draft.notes = s.notes;
      const map = new Map();
      s.sets.forEach(x => { if (!map.has(x.exercise_id)) map.set(x.exercise_id, reactive({ exercise_id: x.exercise_id, name: x.exercise_name, muscle: x.muscle_group, hint: '', sets: [] })); map.get(x.exercise_id).sets.push({ repetitions: x.repetitions, weight: x.weight }); });
      draft.blocks = [...map.values()]; tab.value = 'log';
    }
    async function delSession(s) { if (!confirm('Delete this workout? This cannot be undone.')) return; await api('/sessions/' + s.session_id, { method: 'DELETE' }); await loadSessions(); toast('Workout deleted'); }
    const openSession = ref(null);
    function groupSets(s) { const m = {}; s.sets.forEach(x => (m[x.exercise_name] = m[x.exercise_name] || []).push(x)); return Object.entries(m); }

    /* ---- routines */
    const rb = reactive({ id: null, name: '', notes: '', items: [], pick: '' });
    const showRB = ref(false);
    function newRoutine() { Object.assign(rb, { id: null, name: '', notes: '', items: [], pick: '' }); showRB.value = true; }
    function editRoutine(r) { Object.assign(rb, { id: r.routine_id, name: r.routine_name, notes: r.notes, items: r.exercises.map(e => ({ ...e })), pick: '' }); showRB.value = true; }
    function rbAdd(ev) { const ex = exercises.value.find(e => e.exercise_id === Number(ev.target.value)); if (ex && !rb.items.some(i => i.exercise_id === ex.exercise_id)) rb.items.push({ exercise_id: ex.exercise_id, exercise_name: ex.exercise_name, muscle_group: ex.muscle_group, target_sets: 3, target_reps: 10 }); ev.target.value = ''; rb.pick = ''; }
    function rbPick(ex) { if (!rb.items.some(i => i.exercise_id === ex.exercise_id)) rb.items.push({ exercise_id: ex.exercise_id, exercise_name: ex.exercise_name, muscle_group: ex.muscle_group, target_sets: 3, target_reps: 10 }); }
    function rbMove(i, dir) { const j = i + dir; if (j < 0 || j >= rb.items.length) return; [rb.items[i], rb.items[j]] = [rb.items[j], rb.items[i]]; }
    async function saveRoutine() {
      err.value = '';
      try {
        const body = { routine_name: rb.name, notes: rb.notes, exercises: rb.items.map(i => ({ exercise_id: i.exercise_id, target_sets: i.target_sets, target_reps: i.target_reps })) };
        if (rb.id) await api('/routines/' + rb.id, { method: 'PUT', body }); else await api('/routines', { method: 'POST', body });
        showRB.value = false; await loadRoutines(); toast('Routine saved');
      } catch (e) { err.value = e.message; }
    }
    async function delRoutine(r) { if (!confirm(`Delete routine "${r.routine_name}"?`)) return; await api('/routines/' + r.routine_id, { method: 'DELETE' }); await loadRoutines(); }

    /* ---- split templates (Push/Pull/Legs, Upper/Lower, Bro split, or your own muscle + equipment pick) */
    const splits = ref([]), sp = reactive({ key: 'ppl', days: [], equipment: [], strict: false, muscles: [], name: '', per: 3 }), showSplit = ref(false);
    const EQUIP = ['Barbell', 'Dumbbell', 'Machine', 'Cable', 'Bodyweight'];
    const curSplit = computed(() => splits.value.find(x => x.key === sp.key));
    const splitMuscles = computed(() => meta.muscles.filter(m => m !== 'Full Body'));
    function selectSplit(k) { sp.key = k; const x = splits.value.find(y => y.key === k); sp.days = x ? x.days.map(d => d.name) : []; }
    async function loadSplits() { splits.value = await api('/splits'); selectSplit('ppl'); }
    function toggle(arr, v) { const i = arr.indexOf(v); if (i < 0) arr.push(v); else arr.splice(i, 1); }
    async function buildSplit() {
      err.value = '';
      try {
        const body = sp.key === 'custom' ? { split: 'custom', name: sp.name, muscles: sp.muscles, per_muscle: sp.per, equipment: sp.equipment, strict: sp.strict }
          : { split: sp.key, days: sp.days, equipment: sp.equipment, strict: sp.strict };
        const r = await api('/routines/from-template', { method: 'POST', body });
        await loadRoutines(); showSplit.value = false; toast(`Created ${r.created.length} routine${r.created.length === 1 ? '' : 's'}: ${r.created.map(c => c.routine_name).join(', ')}`);
      } catch (e) { err.value = e.message; }
    }

    /* ---- library */
    const lib = reactive({ q: '', muscle: '', equipment: '' });
    const filtered = computed(() => exercises.value.filter(e => (!lib.q || e.exercise_name.toLowerCase().includes(lib.q.toLowerCase()) || (e.author || '').toLowerCase().includes(lib.q.toLowerCase())) && (!lib.muscle || e.muscle_group === lib.muscle) && (!lib.equipment || e.equipment === lib.equipment)));
    const ce = reactive({ exercise_name: '', muscle_group: '', equipment: '' });
    async function addCustomExercise() { err.value = ''; try { await api('/exercises', { method: 'POST', body: ce }); Object.assign(ce, { exercise_name: '', muscle_group: '', equipment: '' }); await loadExercises(); toast('Exercise added'); } catch (e) { err.value = e.message; } }

    /* ---- progress */
    const big = ref(null), trained = ref([]), prog = ref(null), progEx = ref(''), metric = ref('max_weight');
    async function loadTrained() { big.value = await api('/prs/big3'); trained.value = await api('/progress/exercises'); if (trained.value.length && !progEx.value) progEx.value = trained.value[0].exercise_id; }
    watch(tab, t => { if (t === 'progress') loadTrained(); });
    watch(progEx, async id => { if (id) prog.value = await api('/progress/exercise/' + id); });
    const progPoints = computed(() => prog.value ? prog.value.series.map(s => ({ label: fmtDate(s.date), value: s[metric.value] })) : []);
    const metricLabel = { max_weight: 'Heaviest set', est_1rm: 'Estimated 1-rep max' };

    const ytLink = e => (e.video_id ? ytWatchUrl(e.video_id) : ytSearchUrl(e.exercise_name));
    const ytLinkFor = (eid, name) => { const e = exercises.value.find(x => x.exercise_id === eid); return e && e.video_id ? ytWatchUrl(e.video_id) : ytSearchUrl(name); };
    return { addBlock, loadExercises, sq, big, splits, sp, showSplit, EQUIP, curSplit, splitMuscles, selectSplit, toggle, buildSplit, rbPick, ytLink, ytLinkFor, demo, tab, unit, exercises, meta, routines, sessions, err, draft, pick, saving, addPicked, loadRoutine, resetDraft, saveSession, editSession, delSession, openSession, groupSets,
      rb, showRB, newRoutine, editRoutine, rbAdd, rbMove, saveRoutine, delRoutine, lib, filtered, ce, addCustomExercise, trained, prog, progEx, metric, progPoints, metricLabel, nf, fmtDate, state };
  },
  template: `
  <div>
    <div class="pagehead"><div><h1>Workout tracker</h1><div class="muted">Log sets, reuse routines and watch your strength climb.</div></div></div>
    <div class="tabs" role="tablist"><button v-for="t in [['routines','Routines'],['progress','Progress'],['log','Log workout'],['history','History'],['library','Exercise library']]" :key="t[0]" :class="{on:tab===t[0]}" @click="tab=t[0]" role="tab">{{ t[1] }}</button></div>
    <div v-if="err" class="notice err" role="alert" style="margin-bottom:12px">{{ err }}</div>

    <!-- LOG -->
    <div v-if="tab==='log'" class="stack">
      <div class="card stack">
        <div class="grid g3">
          <div><label for="w-date">Date</label><input id="w-date" type="date" v-model="draft.date"></div>
          <div><label for="w-name">Routine / session name</label><input id="w-name" v-model="draft.routine_name" placeholder="e.g. Push day"></div>
          <div><label for="w-rt">Start from a saved routine</label><select id="w-rt" @change="e => { const r = routines.find(x => x.routine_id == e.target.value); if (r) loadRoutine(r); e.target.value=''; }"><option value="">Choose…</option><option v-for="r in routines" :key="r.routine_id" :value="r.routine_id">{{ r.routine_name }}</option></select></div>
        </div>
        <div v-if="draft.id" class="notice warn">Editing a past workout. <a href="#" @click.prevent="resetDraft">Cancel edit</a></div>
      </div>
      <div v-if="!draft.blocks.length" class="empty"><b>Nothing added yet</b>Pick a saved routine above or add an exercise below.</div>
      <div v-for="(b,bi) in draft.blocks" :key="b.exercise_id" class="exblock">
        <div class="row between"><div><b>{{ b.name }}</b> <span class="chip">{{ b.muscle }}</span><div v-if="b.hint" class="small muted">{{ b.hint }}</div></div><div class="row"><button class="btn ghost sm" :aria-label="'Watch demo: '+b.name" @click="demo(b.exercise_id, b.name)"><Icon name="play"/> Demo</button><a class="btn ghost sm" :href="ytLinkFor(b.exercise_id, b.name)" target="_blank" rel="noopener noreferrer" :aria-label="b.name+' on YouTube (opens in a new tab)'">YouTube ↗</a><button class="iconbtn" :aria-label="'Remove '+b.name" @click="draft.blocks.splice(bi,1)">✕</button></div></div>
        <table class="sets"><thead><tr><th class="n">Set</th><th>Reps</th><th>Weight ({{ unit }})</th><th></th></tr></thead><tbody>
          <tr v-for="(s,si) in b.sets" :key="si"><td class="n">{{ si+1 }}</td>
            <td><input type="number" min="1" inputmode="numeric" v-model="s.repetitions" :aria-label="b.name+' set '+(si+1)+' reps'"></td>
            <td><input type="number" min="0" step="0.5" inputmode="decimal" v-model="s.weight" :aria-label="b.name+' set '+(si+1)+' weight'"></td>
            <td><button class="iconbtn" :aria-label="'Remove set '+(si+1)" @click="b.sets.splice(si,1)">–</button></td></tr></tbody></table>
        <button class="btn ghost sm" style="margin-top:8px" @click="b.sets.push({repetitions: b.sets.length ? b.sets[b.sets.length-1].repetitions : '', weight: b.sets.length ? b.sets[b.sets.length-1].weight : ''})">+ Add set</button>
      </div>
      <div class="card stack">
        <ExercisePicker :exercises="exercises" :meta="meta" label="Add exercise (search all exercises or create your own)" @pick="addBlock" @created="loadExercises"/>
        <div><label for="w-notes">Notes (optional)</label><textarea id="w-notes" v-model="draft.notes" placeholder="How did it feel?"></textarea></div>
        <div class="row between wrap"><div class="small muted">{{ draft.blocks.length }} exercise{{ draft.blocks.length===1 ? '' : 's' }}, {{ draft.blocks.reduce((n, b) => n + b.sets.length, 0) }} sets</div>
          <div class="row"><button class="btn ghost" @click="resetDraft">Clear</button><button class="btn" :disabled="saving || !draft.blocks.length" @click="saveSession">{{ draft.id ? 'Update workout' : 'Save workout' }}</button></div></div>
      </div>
    </div>

    <!-- HISTORY -->
    <div v-else-if="tab==='history'">
      <div class="card" style="margin-bottom:12px"><label for="h-q">Search your workouts</label><input id="h-q" v-model="sq" placeholder="Search by workout name, exercise (e.g. deadlift) or notes"></div>
      <div v-if="!sessions.length" class="empty"><b>{{ sq ? 'No workouts match "' + sq + '"' : 'No sessions yet' }}</b>{{ sq ? 'Try another exercise or name.' : 'Saved workouts will be listed here so you can look back at them.' }}</div>
      <div v-else class="stack"><div v-for="s in sessions" :key="s.session_id" class="card">
        <div class="row between wrap"><div class="row"><span class="chip accent">{{ fmtDate(s.session_date, {weekday:'short', day:'numeric', month:'short'}) }}</span><b>{{ s.routine_name || 'Workout' }}</b></div>
          <div class="row"><span class="muted small">{{ s.n_exercises }} exercises · {{ s.n_sets }} sets</span>
            <button class="btn ghost sm" @click="openSession = openSession===s.session_id ? null : s.session_id">{{ openSession===s.session_id ? 'Hide' : 'Details' }}</button></div></div>
        <div v-if="openSession===s.session_id" class="stack" style="margin-top:12px">
          <div v-for="[name, sets] in groupSets(s)" :key="name"><b>{{ name }}</b><div class="muted">{{ sets.map(x => x.repetitions+' × '+x.weight+' '+unit).join('  ·  ') }}</div></div>
          <div v-if="s.notes" class="small muted"><Icon name="note"/> {{ s.notes }}</div>
          <div class="row"><button class="btn ghost sm" @click="editSession(s)">Edit</button><button class="btn danger sm" @click="delSession(s)">Delete</button></div></div>
      </div></div>
    </div>

    <!-- ROUTINES -->
    <div v-else-if="tab==='routines'" class="stack">
      <div class="row between wrap"><div class="muted">Save templates like Push, Pull, Legs, Upper/Lower or your own.</div><div class="row"><button class="btn ghost" @click="showSplit=!showSplit">{{ showSplit ? 'Close split builder' : 'Start from a split' }}</button><button class="btn" @click="newRoutine">+ New routine</button></div></div>
      <div v-if="showSplit" class="card stack"><h3>Start from a split</h3>
        <div class="muted small">Pick a popular split or build one from your own muscles and equipment. Every day is optional, and nothing you already saved is changed. You can edit any routine afterwards.</div>
        <div class="tabs" style="margin:0"><button v-for="x in splits" :key="x.key" :class="{on: sp.key===x.key}" @click="selectSplit(x.key)">{{ x.label }}</button><button :class="{on: sp.key==='custom'}" @click="sp.key='custom'">Custom (pick muscles)</button></div>
        <div v-if="curSplit && sp.key!=='custom'"><label>Days to create</label><div class="row wrap"><label v-for="dd in curSplit.days" :key="dd.name" class="row" style="color:var(--text);margin:0"><input type="checkbox" :checked="sp.days.includes(dd.name)" @change="toggle(sp.days, dd.name)"> {{ dd.name }} <span class="small muted">({{ dd.muscles.join(', ') }})</span></label></div></div>
        <div v-else-if="sp.key==='custom'" class="stack"><div class="grid g2"><div><label for="sp-n">Routine name (optional)</label><input id="sp-n" v-model="sp.name" placeholder="e.g. Chest with dumbbells"></div><div><label for="sp-p">Exercises per muscle</label><input id="sp-p" type="number" min="1" max="8" v-model.number="sp.per"></div></div>
          <div><label>Muscle groups</label><div class="row wrap"><label v-for="m in splitMuscles" :key="m" class="row" style="color:var(--text);margin:0"><input type="checkbox" :checked="sp.muscles.includes(m)" @change="toggle(sp.muscles, m)"> {{ m }}</label></div></div></div>
        <div><label>Equipment (optional)</label><div class="row wrap"><label v-for="e in EQUIP" :key="e" class="row" style="color:var(--text);margin:0"><input type="checkbox" :checked="sp.equipment.includes(e)" @change="toggle(sp.equipment, e)"> {{ e }}</label></div>
          <label class="row" style="color:var(--text);margin-top:6px"><input type="checkbox" v-model="sp.strict"> Only use this equipment (otherwise it's used first and other equipment fills the gaps)</label></div>
        <div><button class="btn" :disabled="sp.key==='custom' ? !sp.muscles.length : !sp.days.length" @click="buildSplit">Create routines</button></div></div>
      <div v-if="showRB" class="card stack"><h3>{{ rb.id ? 'Edit routine' : 'New routine' }}</h3>
        <div class="grid g2"><div><label for="r-name">Name</label><input id="r-name" v-model="rb.name" placeholder="e.g. Upper A"></div><div><label for="r-notes">Notes</label><input id="r-notes" v-model="rb.notes"></div></div>
        <ul class="list"><li v-for="(it,i) in rb.items" :key="it.exercise_id"><span class="grow"><b>{{ it.exercise_name }}</b> <span class="chip">{{ it.muscle_group }}</span> <button class="iconbtn" :aria-label="'Watch demo: '+it.exercise_name" @click="demo(it.exercise_id, it.exercise_name)"><Icon name="play"/></button></span>
          <input type="number" min="1" style="width:64px" v-model.number="it.target_sets" :aria-label="'Target sets for '+it.exercise_name"><span class="muted small">sets ×</span>
          <input type="number" min="1" style="width:64px" v-model.number="it.target_reps" :aria-label="'Target reps for '+it.exercise_name"><span class="muted small">reps</span>
          <button class="iconbtn" aria-label="Move up" @click="rbMove(i,-1)">↑</button><button class="iconbtn" aria-label="Move down" @click="rbMove(i,1)">↓</button><button class="iconbtn" aria-label="Remove" @click="rb.items.splice(i,1)">✕</button></li></ul>
        <ExercisePicker :exercises="exercises" :meta="meta" label="Add exercise to this routine (search or create your own)" @pick="rbPick" @created="loadExercises"/>
        <div class="row"><button class="btn" @click="saveRoutine">Save routine</button><button class="btn ghost" @click="showRB=false">Cancel</button></div></div>
      <div v-if="!routines.length && !showRB" class="empty"><b>No routines yet</b>Create one to start workouts in two taps.</div>
      <div class="grid g2"><div v-for="r in routines" :key="r.routine_id" class="card stack">
        <div class="row between"><h2 style="margin:0">{{ r.routine_name }}</h2><span class="chip">{{ r.exercises.length }} exercises</span></div>
        <ul class="list"><li v-for="e in r.exercises" :key="e.id"><span class="grow">{{ e.exercise_name }}</span><button class="iconbtn" :aria-label="'Watch demo: '+e.exercise_name" @click="demo(e.exercise_id, e.exercise_name)"><Icon name="play"/></button><span class="muted small">{{ e.target_sets }} × {{ e.target_reps }}</span></li></ul>
        <div class="row"><button class="btn sm" @click="loadRoutine(r)">Start workout</button><button class="btn ghost sm" @click="editRoutine(r)">Edit</button><button class="btn danger sm" @click="delRoutine(r)">Delete</button></div></div></div>
    </div>

    <!-- PROGRESS -->
    <div v-else-if="tab==='progress'" class="stack">
      <Big3Card v-if="big" :data="big" :unit="unit"/>
      <div v-if="!trained.length" class="empty"><b>No progress to show yet</b>Log a few sessions and your strength trends and personal bests appear here.</div>
      <template v-else>
        <div class="card stack"><div class="grid g2"><div><label for="p-ex">Exercise</label><select id="p-ex" v-model="progEx"><option v-for="t in trained" :key="t.exercise_id" :value="t.exercise_id">{{ t.exercise_name }} ({{ t.sessions }} session{{ t.sessions===1?'':'s' }})</option></select></div>
          <div><label>Metric</label><div class="tabs" style="margin:0"><button v-for="(l,k) in metricLabel" :key="k" :class="{on:metric===k}" @click="metric=k">{{ l }}</button></div></div></div>
          <LineChart :points="progPoints" :unit="unit" :label="metricLabel[metric]+' over time'"/>
          <div v-if="metric==='est_1rm'" class="small muted">Estimated 1RM uses the Epley formula (weight × (1 + reps/30)). It's a rough guide, not a tested max.</div></div>
        <div v-if="prog && prog.prs.max_weight" class="grid g2">
          <div class="card"><h3>Heaviest set</h3><div class="stat">{{ nf(prog.prs.max_weight.value) }}<small>{{ unit }}</small></div><div class="muted small">{{ fmtDate(prog.prs.max_weight.date) }}</div></div>

          <div class="card"><h3>Best est. 1RM</h3><div class="stat">{{ nf(prog.prs.est_1rm.value) }}<small>{{ unit }}</small></div><div class="muted small">{{ fmtDate(prog.prs.est_1rm.date) }}</div></div></div>
      </template>
    </div>

    <!-- LIBRARY -->
    <div v-else class="stack">
      <div class="card"><div class="grid g3"><div><label for="l-q">Search</label><input id="l-q" v-model="lib.q" placeholder="Search exercises"></div>
        <div><label for="l-m">Muscle group</label><select id="l-m" v-model="lib.muscle"><option value="">All</option><option v-for="m in meta.muscles" :key="m">{{ m }}</option></select></div>
        <div><label for="l-e">Equipment</label><select id="l-e" v-model="lib.equipment"><option value="">All</option><option v-for="m in meta.equipment" :key="m">{{ m }}</option></select></div></div></div>
      <div class="card"><div class="muted small" style="margin-bottom:6px">{{ filtered.length }} exercises</div><ul class="list"><li v-for="e in filtered" :key="e.exercise_id"><span class="grow">{{ e.exercise_name }} <span v-if="e.shared" class="chip accent">added by {{ e.author }}</span></span><button class="btn ghost sm" :aria-label="'Watch demo: '+e.exercise_name" @click="demo(e.exercise_id, e.exercise_name)"><Icon name="play"/> Demo</button><a class="btn ghost sm" :href="ytLink(e)" target="_blank" rel="noopener noreferrer" :aria-label="e.exercise_name+' on YouTube (opens in a new tab)'">YouTube ↗</a><span class="chip">{{ e.muscle_group }}</span><span class="chip">{{ e.equipment }}</span><span v-if="e.shared" class="chip accent">added by {{ e.author }}</span></li></ul></div>
      <div class="card stack"><h3>Add a custom exercise</h3><div class="small muted">New exercises are shared with everyone and show "added by {{ state.user.name }}". Each name exists only once, so search first.</div><div class="grid g3"><input v-model="ce.exercise_name" placeholder="Name" aria-label="Exercise name"><input v-model="ce.muscle_group" list="muscles" placeholder="Muscle group" aria-label="Muscle group"><input v-model="ce.equipment" list="equip" placeholder="Equipment" aria-label="Equipment"></div>
        <datalist id="muscles"><option v-for="m in meta.muscles" :key="m" :value="m"/></datalist><datalist id="equip"><option v-for="m in meta.equipment" :key="m" :value="m"/></datalist>
        <div><button class="btn" @click="addCustomExercise">Add exercise</button></div></div>
    </div>
  </div>`,
};

/* ------------------------------------------------------------------ nutrition */
const NutritionView = {
  components: { BarChart, LineChart, DonutChart },
  setup() {
    const date = ref(todayISO()), day = ref(null), err = ref('');
    const meals = ['breakfast', 'mid_morning', 'lunch', 'snacks', 'dinner'];
    async function load() { try { day.value = await api('/food-logs?date=' + date.value); } catch (e) { err.value = e.message; } loadWater(); loadCaf(); loadToday(); }
    /* water + creatine */
    const water = ref(null), daily = ref(null), customMl = ref('');
    const caf = ref(null), customMg = ref(''), cafBusy = ref(false);
    async function loadCaf() { try { caf.value = await api('/caffeine?date=' + date.value); } catch (_) { /* optional */ } }
    async function addCaf(mg, source) { err.value = ''; cafBusy.value = true; try { await api('/caffeine', { method: 'POST', body: { amount_mg: mg, source, log_date: date.value } }); await loadCaf(); } catch (e) { err.value = e.message; } finally { cafBusy.value = false; } }
    async function delCaf(c) { await api('/caffeine/' + c.caffeine_id, { method: 'DELETE' }); await loadCaf(); }
    const cafPct = computed(() => caf.value ? Math.min(100, caf.value.total_mg / caf.value.limit_mg * 100) : 0);
    const cafColor = computed(() => !caf.value ? C_TEAL : caf.value.total_mg > caf.value.limit_mg ? C_PINK : caf.value.total_mg > caf.value.limit_mg * 0.75 ? C_ORANGE : C_TEAL);
    async function loadWater() { try { water.value = await api('/water?date=' + date.value); } catch (_) { /* optional */ } }
    async function loadToday() { try { daily.value = await api('/today?date=' + date.value); } catch (_) { /* optional */ } }
    async function addWater(ml) { err.value = ''; try { await api('/water', { method: 'POST', body: { amount_ml: ml, log_date: date.value } }); await loadWater(); } catch (e) { err.value = e.message; } }
    async function delWater(w) { await api('/water/' + w.water_id, { method: 'DELETE' }); await loadWater(); }
    async function toggleCreatine() { await api('/creatine', { method: 'POST', body: { log_date: date.value, taken: !daily.value.creatine.taken } }); await loadToday(); }
    onMounted(() => { load(); loadHistory(); });
    watch(date, load);
    const pct = computed(() => day.value ? Math.min(100, (day.value.totals.calories / day.value.target) * 100) : 0);
    const over = computed(() => day.value && day.value.totals.calories > day.value.target);
    const macroRows = computed(() => !day.value ? [] : [
      { key: 'p', label: 'Protein', value: day.value.totals.protein, target: day.value.targets.protein, color: 'var(--blue)' },
      { key: 'c', label: 'Carbs', value: day.value.totals.carbs, target: day.value.targets.carbs, color: 'var(--orange)' },
      { key: 'f', label: 'Fats', value: day.value.totals.fats, target: day.value.targets.fat, color: 'var(--pink)' }]);

    /* search / add */
    const adding = ref(null); // meal key
    const q = ref(''), cuisine = ref(''), foods = ref([]), cuisines = ref([]), chosen = ref(null), servings = ref(1);
    let t;
    async function search() { const r = await api(`/foods?q=${encodeURIComponent(q.value)}&cuisine=${encodeURIComponent(cuisine.value)}`); foods.value = r.items; cuisines.value = r.cuisines; }
    watch([q, cuisine], () => { clearTimeout(t); t = setTimeout(search, 200); });
    function openAdd(m) { adding.value = m; chosen.value = null; servings.value = 1; q.value = ''; cuisine.value = ''; search(); nextTick(() => document.getElementById('food-q')?.focus()); }
    async function addEntry() {
      try { await api('/food-logs', { method: 'POST', body: { food_id: chosen.value.food_id, meal_type: adding.value, log_date: date.value, servings: servings.value } }); toast(`Added ${chosen.value.food_name}`); chosen.value = null; servings.value = 1; await load(); loadHistory(); }
      catch (e) { err.value = e.message; }
    }
    async function delEntry(e) { await api('/food-logs/' + e.log_id, { method: 'DELETE' }); await load(); loadHistory(); }
    async function updServings(e, v) { v = Number(v); if (!(v > 0)) return; await api('/food-logs/' + e.log_id, { method: 'PUT', body: { servings: v } }); await load(); loadHistory(); }

    /* custom food */
    const showCustom = ref(false), cf = reactive({ food_name: '', cuisine: 'Custom', serving_description: '', calories: '', protein: '', carbohydrates: '', fats: '' });
    const editId = ref(null);
    const blankCf = () => Object.assign(cf, { food_name: '', cuisine: 'Custom', serving_description: '', calories: '', protein: '', carbohydrates: '', fats: '' });
    function startEdit(f) { Object.assign(cf, { food_name: f.food_name, cuisine: f.cuisine, serving_description: f.serving_description, calories: f.calories, protein: f.protein ?? '', carbohydrates: f.carbohydrates ?? '', fats: f.fats ?? '' }); editId.value = f.food_id; showCustom.value = true; err.value = ''; nextTick(() => document.getElementById('cf1')?.focus()); }
    function cancelEdit() { editId.value = null; blankCf(); showCustom.value = false; err.value = ''; }
    async function saveCustom() {
      err.value = '';
      try {
        const editing = editId.value;
        const f = await api(editing ? '/foods/' + editing : '/foods', { method: editing ? 'PUT' : 'POST', body: cf });
        editId.value = null; blankCf(); showCustom.value = false; await search(); chosen.value = f;
        if (editing) await load();
        toast(editing ? 'Food updated' : 'Food added for everyone');
      } catch (e) { err.value = e.message; }
    }
    async function reportFood(f) { if (!confirm('Report this shared food as wrong or spam?')) return; try { const r = await api('/foods/' + f.food_id + '/report', { method: 'POST', body: { reason: 'reported' } }); toast(r.hidden ? 'Thanks, it has been hidden' : 'Thanks for the report'); chosen.value = null; await search(); } catch (e) { err.value = e.message; } }
    async function delCustom(f) { if (!confirm(`Delete "${f.food_name}"? Your own diary entries using it are removed too.${f.source === 'community' ? ' If other people already use it, it stays for them without your name.' : ''}`)) return; await api('/foods/' + f.food_id, { method: 'DELETE' }); chosen.value = null; await search(); await load(); }

    const MEAL_COL = { breakfast: C_LIME, mid_morning: C_TEAL, lunch: C_BLUE, snacks: C_VIOLET, dinner: C_PINK };
    const ringSegs = computed(() => day.value ? [{ label: 'Eaten', value: day.value.totals.calories, color: over.value ? C_ORANGE : C_LIME }] : []);
    const macroSegs = computed(() => day.value ? macroSegments(day.value.totals) : []);
    const mealSegs = computed(() => day.value ? meals.map(m => ({ label: MEAL_LABELS[m], value: day.value.meal_totals[m], color: MEAL_COL[m] })) : []);
    const hist = ref([]);
    async function loadHistory() { hist.value = await api('/food-logs/history?days=14'); }
    const histBars = computed(() => hist.value.map(h => ({ label: fmtDate(h.date), value: h.calories })));
    const protPoints = computed(() => hist.value.filter(h => h.protein > 0).map(h => ({ label: fmtDate(h.date), value: h.protein })));
    return { caf, customMg, cafBusy, cafPct, cafColor, addCaf, delCaf, editId, startEdit, cancelEdit, ringSegs, macroSegs, mealSegs, protPoints, water, daily, customMl, addWater, delWater, toggleCreatine, reportFood, date, day, err, meals, MEAL_LABELS, pct, over, macroRows, adding, q, cuisine, foods, cuisines, chosen, servings, openAdd, addEntry, delEntry, updServings, showCustom, cf, saveCustom, delCustom, histBars, nf, fmtLong, shift: n => (date.value = shiftDate(date.value, n)), today: todayISO, state };
  },
  template: `
  <div>
    <div class="pagehead"><div><h1>Food &amp; calories</h1><div class="muted">{{ fmtLong(date) }}</div></div>
      <div class="row"><button class="btn ghost sm" @click="shift(-1)" aria-label="Previous day">‹</button><input type="date" v-model="date" style="width:auto" aria-label="Diary date"><button class="btn ghost sm" @click="shift(1)" aria-label="Next day">›</button><button class="btn ghost sm" @click="date=today()">Today</button></div></div>
    <div v-if="err" class="notice err" role="alert" style="margin-bottom:12px">{{ err }}</div>
    <div v-if="!day" class="muted">Loading…</div>
    <template v-else>
      <div class="grid g2" style="margin-bottom:16px">
        <div class="card"><h3>Daily summary</h3>
          <div class="donuts">
            <DonutChart :segments="ringSegs" :max="day.target" :size="150" :top="nf(Math.round(day.totals.calories))" :bottom="day.remaining >= 0 ? day.remaining+' kcal left' : Math.abs(day.remaining)+' over'" unit="kcal" :legend="false"/>
            <DonutChart :segments="macroSegs" :size="150" :top="nf(Math.round(day.totals.protein))+' g'" bottom="protein" unit="kcal"/>
          </div>
          <div class="stack" style="margin-top:12px">
            <div v-for="m in macroRows" :key="m.key"><div class="row between small"><span><span class="dot" :style="{background:m.color}"></span>{{ m.label }}</span><span><b>{{ nf(m.value) }}</b><span v-if="m.target"> / {{ m.target }} g</span><span v-else> g</span></span></div>
              <div v-if="m.target" class="bar" style="height:7px;margin-top:4px" role="progressbar" :aria-valuenow="m.value" :aria-valuemax="m.target"><i :style="{width: Math.min(100, m.value/m.target*100)+'%', background:m.color}"></i></div></div></div>
          <div v-if="!day.targets.protein" class="small muted" style="margin-top:8px">No macro targets yet. <a href="#settings">Set your goal in Settings</a> to get protein, carb and fat targets.</div>
          <div v-if="day.totals.macro_coverage < 1" class="small muted" style="margin-top:8px">Macros include {{ Math.round(day.totals.macro_coverage*100) }}% of entries – custom foods without macro data aren't counted.</div></div>
        <div class="card"><h3>Calories by meal</h3><DonutChart :segments="mealSegs" :size="170" :top="nf(Math.round(day.totals.calories))" bottom="kcal today" unit="kcal"/><div class="small muted" style="margin-top:6px">How today's calories are split across your meals.</div></div>
      </div>
      <div class="grid g2" style="margin-bottom:16px">
        <div class="card"><h3>Calories, last 14 days</h3><BarChart :bars="histBars" :target="day.target" color="#3ee6b0" unit="kcal" label="Daily calories"/><div class="small muted">Dashed line = your target.</div></div>
        <div class="card"><h3>Protein, last 14 days (g)</h3><LineChart :points="protPoints" color="#5aa9ff" unit="g" label="Daily protein"/><div v-if="day.targets.protein" class="small muted">Your target: {{ day.targets.protein }} g a day.</div></div>
      </div>
      <div class="grid g2" style="margin-bottom:16px">
        <div class="card"><h3><Icon name="droplet"/> Water</h3>
          <div v-if="water"><div class="row between"><div class="stat">{{ nf(water.total_ml/1000) }}<small>/ {{ nf(water.target_ml/1000) }} L</small></div><div class="muted">{{ water.total_ml >= water.target_ml ? 'Goal reached' : nf((water.target_ml - water.total_ml)/1000) + ' L to go' }}</div></div>
            <div class="bar" style="margin-top:10px"><i :style="{width: Math.min(100, water.total_ml/water.target_ml*100)+'%', background:'var(--blue)'}"></i></div>
            <div class="row wrap" style="margin-top:10px"><button class="btn ghost sm" @click="addWater(250)">+250 ml</button><button class="btn ghost sm" @click="addWater(500)">+500 ml</button><button class="btn ghost sm" @click="addWater(1000)">+1 L</button>
              <input type="number" min="10" max="2000" inputmode="numeric" v-model.number="customMl" placeholder="ml" style="width:90px" aria-label="Custom water amount in ml"><button class="btn ghost sm" :disabled="!customMl" @click="addWater(customMl); customMl=''">Add</button></div>
            <div v-if="water.entries.length" class="row wrap" style="margin-top:8px"><span v-for="w in water.entries" :key="w.water_id" class="chip">{{ w.amount_ml }} ml <button class="iconbtn" style="padding:0 4px;min-width:0;min-height:0" :aria-label="'Remove '+w.amount_ml+' ml'" @click="delWater(w)">✕</button></span></div>
            <div class="small muted" style="margin-top:10px">Your target comes from your goal and weight (change it in Settings). Needs vary with heat and sweat. Drink to thirst and don't force large amounts.</div></div>
          <div v-else class="muted">Loading…</div></div>
        <div v-if="state.user.creatine_opt && daily" class="card"><h3><Icon name="bolt"/> Creatine</h3>
          <div class="row between"><div class="stat">{{ daily.creatine.dose_g }}<small>g</small></div><button class="btn" :class="{ghost: daily.creatine.taken}" @click="toggleCreatine">{{ daily.creatine.taken ? '✓ Taken (undo)' : 'Mark as taken' }}</button></div>
          <div class="small muted" style="margin-top:10px">Your body makes and gets roughly 2 g a day from food, so a common plan is a 3 g supplement (3–5 g is the usual range), taken at any consistent time. Optional. Ask a doctor first if you have kidney problems or take medication. Not medical advice.</div></div>
        <div v-else class="card"><h3><Icon name="bolt"/> Creatine tracker</h3><div class="muted">Optional: add a daily creatine checklist (a 3 g supplement on top of the ~2 g your body and food provide) in <a href="#settings">Settings</a>.</div></div>
        <div class="card"><h3><Icon name="coffee"/> Caffeine</h3>
          <div v-if="caf"><div class="row between"><div class="stat">{{ caf.total_mg }}<small>/ {{ caf.limit_mg }} mg</small></div><div class="muted">{{ caf.total_mg > caf.limit_mg ? (caf.total_mg - caf.limit_mg) + ' mg over' : (caf.limit_mg - caf.total_mg) + ' mg left' }}</div></div>
            <div class="bar" style="margin-top:10px"><i :style="{width: cafPct+'%', background: cafColor}"></i></div>
            <div class="row wrap" style="margin-top:10px"><button v-for="p in caf.presets" :key="p.name" class="btn ghost sm" :disabled="cafBusy" :title="p.detail" @click="addCaf(p.mg, p.name)">{{ p.name }} <span class="muted">{{ p.mg }}</span></button></div>
            <div class="row" style="margin-top:10px"><input type="number" min="1" max="1000" inputmode="numeric" v-model.number="customMg" placeholder="mg" style="width:90px" aria-label="Custom caffeine amount in mg"><button class="btn ghost sm" :disabled="!customMg" @click="addCaf(customMg, 'Custom'); customMg=''">Add</button></div>
            <div v-if="caf.entries.length" class="row wrap" style="margin-top:8px"><span v-for="c in caf.entries" :key="c.caffeine_id" class="chip">{{ c.source }} {{ c.amount_mg }} mg <button class="iconbtn" style="padding:0 4px;min-width:0;min-height:0" :aria-label="'Remove '+c.source" @click="delCaf(c)">✕</button></span></div>
            <div class="small muted" style="margin-top:10px">Amounts are typical (a 240 ml coffee has roughly 95 mg), so check labels, especially pre-workouts. About 400 mg a day is the usual limit for healthy adults; people who are pregnant, breastfeeding or sensitive are normally advised to have less (change your limit in Settings). Caffeine late in the day can cost you sleep. Not medical advice.</div></div>
          <div v-else class="muted">Loading…</div></div>
      </div>
      <div class="notice warn" style="margin-bottom:16px">Nutrition values are <b>estimates</b> and vary by recipe, portion size and preparation method. Use custom foods for your own recipes. FitPulse is a logging tool, not medical advice.</div>
      <div class="grid g2">
        <div v-for="m in meals" :key="m" class="card meal">
          <h3><span>{{ MEAL_LABELS[m] }}</span><span>{{ day.meal_totals[m] }} kcal</span></h3>
          <div v-if="!day.meals[m].length" class="small muted" style="padding:6px 0 10px">Nothing logged for {{ MEAL_LABELS[m].toLowerCase() }}.</div>
          <ul class="list"><li v-for="e in day.meals[m]" :key="e.log_id"><div class="grow"><div>{{ e.food_name }}</div><div class="small muted">{{ e.servings }} × {{ e.serving_description }}<span v-if="e.protein!=null"> · P {{ e.protein }} C {{ e.carbs }} F {{ e.fats }}</span></div></div>
            <input type="number" min="0.25" step="0.25" :value="e.servings" style="width:70px" :aria-label="'Servings of '+e.food_name" @change="ev => updServings(e, ev.target.value)"><b>{{ e.calories }}</b><button class="iconbtn" :aria-label="'Remove '+e.food_name" @click="delEntry(e)">✕</button></li></ul>
          <button class="btn ghost sm" @click="openAdd(m)">+ Add food</button>
        </div>
      </div>

      <!-- add panel -->
      <div v-if="adding" class="card stack" style="margin-top:16px">
        <div class="row between"><h2 style="margin:0">Add to {{ MEAL_LABELS[adding].toLowerCase() }}</h2><button class="iconbtn" aria-label="Close" @click="adding=null">✕</button></div>
        <div class="grid g2"><div><label for="food-q">Search foods or people</label><input id="food-q" v-model="q" placeholder="e.g. dal, biryani, hummus, or the name of who added it"></div>
          <div><label for="food-c">Cuisine</label><select id="food-c" v-model="cuisine"><option value="">All foods</option><option v-for="c in cuisines" :key="c">{{ c }}</option><option value="Community">Added by members</option><option value="My foods">Added by me</option></select></div></div>
        <div v-if="!chosen" class="searchresults" role="listbox" aria-label="Food results">
          <div v-if="!foods.length" class="small muted" style="padding:14px">No match. Be the first to add it below.</div>
          <div v-for="f in foods" :key="f.food_id" class="item" tabindex="0" role="option" @click="chosen=f" @keydown.enter="chosen=f"><div class="grow"><div>{{ f.food_name }} <span v-if="f.source==='community'" class="chip accent">added by {{ f.author }}</span></div><div class="small muted">{{ f.serving_description }} · {{ f.cuisine }}</div></div><b>{{ f.calories }} kcal</b></div></div>
        <div v-else class="card stack" style="background:var(--bg2)">
          <div class="row between"><div><b>{{ chosen.food_name }}</b><div class="small muted">{{ chosen.serving_description }} · {{ chosen.cuisine }}<span v-if="chosen.source==='community'"> · added by {{ chosen.author }}</span></div></div><button class="btn ghost sm" @click="chosen=null">Change</button></div>
          <div class="row wrap"><div style="width:130px"><label for="srv">Servings</label><input id="srv" type="number" min="0.25" step="0.25" v-model.number="servings"></div>
            <div class="grow small muted">≈ <b style="color:var(--text)">{{ Math.round(chosen.calories*servings) }} kcal</b><span v-if="chosen.protein!=null"> · P {{ nf(chosen.protein*servings) }} g · C {{ nf(chosen.carbohydrates*servings) }} g · F {{ nf(chosen.fats*servings) }} g</span><span v-else> · no macro data for this food</span></div></div>
          <div class="row wrap"><button class="btn" @click="addEntry">Add to {{ MEAL_LABELS[adding].toLowerCase() }}</button>
            <button v-if="chosen.mine" class="btn ghost sm" @click="startEdit(chosen)">Edit</button>
            <button v-if="chosen.mine" class="btn danger sm" @click="delCustom(chosen)">Delete</button>
            <button v-if="!chosen.mine && chosen.source==='community'" class="btn ghost sm" @click="reportFood(chosen)">Report</button></div></div>
        <div><button class="btn ghost sm" @click="showCustom=!showCustom">{{ showCustom ? 'Hide custom food form' : "Can't find it? Add it for everyone" }}</button></div>
        <div v-if="showCustom" class="card stack" style="background:var(--bg2)"><h3>{{ editId ? 'Edit your food' : 'Add a new food (regional dish, homemade meal…)' }}</h3>
          <div class="grid g2"><div><label for="cf1">Name</label><input id="cf1" v-model="cf.food_name"></div><div><label for="cf2">Serving size</label><input id="cf2" v-model="cf.serving_description" placeholder="e.g. 1 bowl (200 g)"></div></div>
          <div class="grid g4"><div><label for="cf3">Calories (kcal)</label><input id="cf3" type="number" min="0" v-model="cf.calories"></div><div><label for="cf4">Protein (g, optional)</label><input id="cf4" type="number" min="0" v-model="cf.protein"></div><div><label for="cf5">Carbs (g, optional)</label><input id="cf5" type="number" min="0" v-model="cf.carbohydrates"></div><div><label for="cf6">Fats (g, optional)</label><input id="cf6" type="number" min="0" v-model="cf.fats"></div></div>
          <div class="small muted">Foods you add are shared with everyone and show "added by {{ state.user.name }}" (people can also search by your name). Each food name exists only once, so search first. Up to 5 new foods a day. Others can report wrong or spammy entries.</div>
          <div v-if="err" class="notice err" role="alert">{{ err }}</div>
          <div class="row"><button class="btn" @click="saveCustom">{{ editId ? 'Save changes' : 'Add food for everyone' }}</button><button v-if="editId" class="btn ghost" @click="cancelEdit">Cancel</button></div></div>
      </div>
    </template>
  </div>`,
};

/* ------------------------------------------------------------------ sleep */
const SleepView = {
  components: { BarChart },
  setup() {
    const logs = ref([]), err = ref('');
    const f = reactive({ sleep_date: todayISO(), bedtime: '23:00', wake_time: '07:00', quality: '', notes: '' });
    async function load() { logs.value = await api('/sleep?days=60'); }
    onMounted(() => load().catch(e => (err.value = e.message)));
    const preview = computed(() => { const [bh, bm] = f.bedtime.split(':').map(Number), [wh, wm] = f.wake_time.split(':').map(Number); if ([bh, bm, wh, wm].some(isNaN)) return null; return (((wh * 60 + wm) - (bh * 60 + bm)) + 1440) % 1440; });
    async function save() { err.value = ''; try { await api('/sleep', { method: 'POST', body: f }); toast('Sleep saved'); f.notes = ''; f.quality = ''; await load(); } catch (e) { err.value = e.message; } }
    async function del(l) { await api('/sleep/' + l.sleep_id, { method: 'DELETE' }); await load(); }
    const week = computed(() => Array.from({ length: 7 }, (_, i) => { const d = shiftDate(todayISO(), i - 6); const l = logs.value.find(x => x.sleep_date === d); return { label: fmtDate(d, { weekday: 'short' }), value: l ? +(l.duration_min / 60).toFixed(1) : 0 }; }));
    const avg = days => { const cut = shiftDate(todayISO(), -days); const a = logs.value.filter(l => l.sleep_date > cut); return a.length ? a.reduce((s, l) => s + l.duration_min, 0) / a.length : null; };
    const avg7 = computed(() => avg(7)), avg30 = computed(() => avg(30));
    const target = computed(() => state.user.sleep_target_h);
    return { logs, f, err, preview, save, del, week, avg7, avg30, target, hm, fmtDate };
  },
  template: `
  <div>
    <div class="pagehead"><div><h1>Sleep &amp; wellness</h1><div class="muted">Simple manual logging. Not a medical sleep analysis.</div></div></div>
    <div v-if="err" class="notice err" role="alert" style="margin-bottom:12px">{{ err }}</div>
    <div class="grid g2">
      <div class="card stack"><h3>Log a night</h3>
        <div class="grid g3"><div><label for="s-d">Woke up on</label><input id="s-d" type="date" v-model="f.sleep_date"></div><div><label for="s-b">Bedtime</label><input id="s-b" type="time" v-model="f.bedtime"></div><div><label for="s-w">Wake-up time</label><input id="s-w" type="time" v-model="f.wake_time"></div></div>
        <div class="grid g2"><div><label for="s-q">Quality (optional)</label><select id="s-q" v-model="f.quality"><option value="">–</option><option value="1">1 – poor</option><option value="2">2</option><option value="3">3 – okay</option><option value="4">4</option><option value="5">5 – great</option></select></div><div><label>Total sleep</label><div class="stat" style="font-size:1.8rem">{{ hm(preview) }}</div></div></div>
        <div><label for="s-n">Notes on sleep quality, energy or recovery (optional)</label><textarea id="s-n" v-model="f.notes"></textarea></div>
        <div><button class="btn" @click="save">Save sleep</button></div><div class="small muted">Logging the same date again updates that night.</div></div>
      <div class="stack">
        <div class="grid g2"><div class="card"><h3>7-day average</h3><div class="stat">{{ hm(avg7) }}</div><div class="small muted">goal {{ target }} h</div></div><div class="card"><h3>30-day average</h3><div class="stat">{{ hm(avg30) }}</div></div></div>
        <div class="card"><h3>Last 7 nights (hours)</h3><BarChart :bars="week" :target="target" color="#a78bfa" unit="h" label="Sleep duration, last 7 nights"/><div class="small muted">Dashed line = your sleep goal.</div></div>
      </div>
    </div>
    <div class="card" style="margin-top:16px"><h3>History</h3>
      <div v-if="!logs.length" class="empty"><b>No nights logged</b>Add your first night to see weekly averages and trends.</div>
      <ul v-else class="list"><li v-for="l in logs" :key="l.sleep_id"><span class="chip">{{ fmtDate(l.sleep_date, {weekday:'short', day:'numeric', month:'short'}) }}</span><span class="grow">{{ l.bedtime }} → {{ l.wake_time }}<span v-if="l.notes" class="small muted"> · {{ l.notes }}</span></span><span v-if="l.quality" class="chip">★ {{ l.quality }}/5</span><b>{{ hm(l.duration_min) }}</b><button class="iconbtn" aria-label="Delete entry" @click="del(l)">✕</button></li></ul></div>
  </div>`,
};

/* ------------------------------------------------------------------ body weight */
const BodyView = {
  components: { LineChart },
  setup() {
    const data = ref(null), err = ref(''), f = reactive({ log_date: todayISO(), weight: '', note: '' });
    const unit = computed(() => state.user.weight_unit);
    const toUnit = kg => (unit.value === 'lb' ? kg / KG_PER_LB : kg);
    const toKg = v => (unit.value === 'lb' ? Number(v) * KG_PER_LB : Number(v));
    const r1 = v => Math.round(v * 10) / 10;
    async function load() { try { data.value = await api('/weight?days=180'); } catch (e) { err.value = e.message; } }
    onMounted(load);
    async function save() {
      err.value = '';
      try { await api('/weight', { method: 'POST', body: { log_date: f.log_date, weight_kg: Math.round(toKg(f.weight) * 100) / 100, note: f.note } }); toast('Weight saved'); f.weight = ''; f.note = ''; await load(); state.user = await api('/me'); }
      catch (e) { err.value = e.message; }
    }
    async function del(e) { await api('/weight/' + e.weight_id, { method: 'DELETE' }); await load(); }
    const points = computed(() => data.value ? data.value.entries.map(e => ({ label: fmtDate(e.log_date), value: r1(toUnit(e.weight_kg)) })) : []);
    const goalLabel = { cut: 'Cutting', maintain: 'Maintaining', bulk: 'Bulking' };
    const hist = computed(() => data.value ? [...data.value.entries].reverse() : []);
    return { data, err, f, unit, toUnit, r1, save, del, points, goalLabel, hist, nf, fmtDate, fmtLong };
  },
  template: `
  <div>
    <div class="pagehead"><div><h1>Body weight</h1><div class="muted">Log your weight and follow the trend, not the daily ups and downs.</div></div></div>
    <div v-if="err" class="notice err" role="alert" style="margin-bottom:12px">{{ err }}</div>
    <div class="grid g2">
      <div class="card stack"><h3>Log weight</h3>
        <div class="grid g2"><div><label for="bw-d">Date</label><input id="bw-d" type="date" v-model="f.log_date"></div><div><label for="bw-w">Weight ({{ unit }})</label><input id="bw-w" type="number" min="20" step="0.1" inputmode="decimal" v-model="f.weight"></div></div>
        <div><label for="bw-n">Note (optional)</label><input id="bw-n" v-model="f.note" maxlength="200" placeholder="e.g. after workout, morning"></div>
        <div><button class="btn" :disabled="!f.weight" @click="save">Save weight</button></div>
        <div class="small muted">Weigh yourself at a similar time each day (for example, in the morning). Logging the same date again updates it.</div></div>
      <div class="card"><h3>Trend <span v-if="data && data.goal" class="chip accent" style="margin-left:6px">{{ goalLabel[data.goal] }}</span></h3>
        <div v-if="!data || !data.trend" class="empty"><b>No weight logged yet</b>Add your first weight to start the trend.</div>
        <template v-else>
          <div class="grid g3"><div><div class="small muted">Latest</div><div class="stat">{{ nf(r1(toUnit(data.trend.latest_kg))) }}<small>{{ unit }}</small></div></div>
            <div><div class="small muted">7-day average</div><div class="stat">{{ data.trend.avg_7d ? nf(r1(toUnit(data.trend.avg_7d))) : '–' }}<small>{{ unit }}</small></div></div>
            <div><div class="small muted">Per week</div><div class="stat">{{ data.trend.weekly_change_kg === null ? '–' : (data.trend.weekly_change_kg > 0 ? '+' : '') + nf(Math.round(toUnit(data.trend.weekly_change_kg)*100)/100) }}<small>{{ unit }}</small></div></div></div>
          <div v-if="data.trend.note" class="notice" style="margin-top:12px">{{ data.trend.note }}</div>
          <div v-else-if="data.trend.weekly_change_kg === null" class="small muted" style="margin-top:12px">Log at least 3 weights over 7 days or more to see your weekly trend.</div>
          <div class="small muted" style="margin-top:8px">The trend is a straight-line fit over your last 28 days. Rules of thumb, not medical advice. Set a cut, maintain or bulk goal in Settings to compare your pace.</div></template></div></div>
    <div class="card" style="margin-top:16px"><h3>Weight over time ({{ unit }})</h3><LineChart :points="points" :unit="unit" label="Body weight over time"/></div>
    <div class="card" style="margin-top:16px"><h3>History</h3>
      <div v-if="!hist.length" class="empty"><b>No entries yet</b>Your weights will be listed here.</div>
      <ul v-else class="list"><li v-for="e in hist" :key="e.weight_id"><span class="chip">{{ fmtDate(e.log_date, {weekday:'short', day:'numeric', month:'short'}) }}</span><span class="grow muted small">{{ e.note }}</span><b>{{ nf(r1(toUnit(e.weight_kg))) }} {{ unit }}</b><button class="iconbtn" aria-label="Delete entry" @click="del(e)">✕</button></li></ul></div>
  </div>`,
};

/* ------------------------------------------------------------------ settings */
const SettingsView = {
  setup() {
    const f = reactive({ ...state.user }), msg = ref(''), err = ref('');
    async function save() { err.value = ''; try { state.user = await api('/me', { method: 'PUT', body: f }); toast('Settings saved'); } catch (e) { err.value = e.message; } }
    async function exportData() {
      const data = await api('/me/export'); const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'fitpulse-my-data.json'; a.click(); URL.revokeObjectURL(a.href);
    }
    async function del() { if (!confirm('Permanently delete your account and ALL your data? This cannot be undone.')) return; await api('/me', { method: 'DELETE' }); logout(); }
    // nutrition goal calculator
    const unit = computed(() => f.weight_unit);
    const calc = reactive({ goal: f.diet_goal || 'maintain', sex: f.sex || '', age: f.age || '', height: f.height_cm || '',
      weight: f.weight_kg ? Math.round((f.weight_unit === 'lb' ? f.weight_kg / KG_PER_LB : f.weight_kg) * 10) / 10 : '', activity: f.activity || 'moderate' });
    const result = ref(null), calcErr = ref('');
    const ready = computed(() => calc.sex && calc.age && calc.height && calc.weight && calc.activity);
    let ct;
    async function runCalc() {
      result.value = null; calcErr.value = '';
      if (!ready.value) return;
      const kg = f.weight_unit === 'lb' ? Number(calc.weight) * KG_PER_LB : Number(calc.weight);
      try { result.value = await api('/targets/calculate', { method: 'POST', body: { sex: calc.sex, age: Number(calc.age), height_cm: Number(calc.height), weight_kg: kg, activity: calc.activity, goal: calc.goal } }); }
      catch (e) { calcErr.value = e.message; }
    }
    watch(() => ({ ...calc, u: f.weight_unit }), () => { clearTimeout(ct); ct = setTimeout(runCalc, 250); });
    onMounted(runCalc);
    async function applyTargets() {
      const r = result.value; if (!r) return;
      const kg = f.weight_unit === 'lb' ? Number(calc.weight) * KG_PER_LB : Number(calc.weight);
      Object.assign(f, { calorie_target: r.calories, protein_target: r.protein, carb_target: r.carbs, fat_target: r.fat, water_target_ml: r.water_ml,
        sex: calc.sex, age: Number(calc.age), height_cm: Number(calc.height), weight_kg: Math.round(kg * 10) / 10, activity: calc.activity, diet_goal: calc.goal });
      await save();
    }
    watch(() => f.creatine_opt, v => { if (v && !f.creatine_dose_g) f.creatine_dose_g = 3; });
    // security: change password, recovery code
    const sec = reactive({ cur: '', nw: '', pw: '', code: '', msg: '', err: '' });
    function newToken(r) { state.token = r.token; localStorage.setItem('fp_token', r.token); }
    async function changePw() { sec.err = ''; sec.msg = ''; try { newToken(await api('/me/password', { method: 'POST', body: { current_password: sec.cur, new_password: sec.nw } })); sec.cur = ''; sec.nw = ''; sec.msg = 'Password changed. Other devices have been signed out.'; } catch (e) { sec.err = e.message; } }
    async function newCode() { sec.err = ''; sec.code = ''; try { const r = await api('/me/recovery-code', { method: 'POST', body: { password: sec.pw } }); sec.code = r.recovery_code; sec.pw = ''; state.user = await api('/me'); } catch (e) { sec.err = e.message; } }
    const GOALS = [['cut', 'Cut', 'Lose fat'], ['maintain', 'Maintain', 'Stay the same'], ['bulk', 'Bulk', 'Build muscle']];
    const ACTS = [['sedentary', 'Little or no exercise'], ['light', 'Train 1–3 days a week'], ['moderate', 'Train 3–5 days a week'], ['high', 'Train 6–7 days a week'], ['athlete', 'Hard daily training / physical job']];
    // install-as-app card
    const canInstall = ref(!!window.__fpInstall);
    const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
    const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const onReady = () => (canInstall.value = !!window.__fpInstall);
    window.addEventListener('fp-install-ready', onReady);
    onUnmounted(() => window.removeEventListener('fp-install-ready', onReady));
    async function install() { const e = window.__fpInstall; if (!e) return; e.prompt(); await e.userChoice; window.__fpInstall = null; canInstall.value = false; }
    return { f, err, save, exportData, del, canInstall, standalone, isIOS, install, calc, result, calcErr, ready, applyTargets, GOALS, ACTS, unit, nf, sec, changePw, newCode, state };
  },
  template: `
  <div class="stack" style="max-width:720px">
    <div class="pagehead"><div><h1>Settings</h1></div></div>
    <div v-if="err" class="notice err" role="alert">{{ err }}</div>
    <div class="card stack"><h3>Nutrition goal calculator</h3>
      <p class="muted" style="margin:0">Pick your goal and enter your details. FitPulse works out calories, protein, carbs and fats for you. Or skip it and type your own targets below.</p>
      <div class="tabs" role="group" aria-label="Goal" style="margin:0"><button v-for="g in GOALS" :key="g[0]" :class="{on: calc.goal===g[0]}" @click="calc.goal=g[0]">{{ g[1] }} <span class="small" style="opacity:.7">· {{ g[2] }}</span></button></div>
      <div class="grid g2">
        <div><label for="c-sex">Sex</label><select id="c-sex" v-model="calc.sex"><option value="">Choose…</option><option value="male">Male</option><option value="female">Female</option><option value="other">Other / prefer not to say</option></select></div>
        <div><label for="c-age">Age (years)</label><input id="c-age" type="number" min="18" max="90" inputmode="numeric" v-model="calc.age"></div>
        <div><label for="c-h">Height (cm)</label><input id="c-h" type="number" min="120" max="230" inputmode="decimal" v-model="calc.height"></div>
        <div><label for="c-w">Weight ({{ unit }})</label><input id="c-w" type="number" min="30" max="660" step="0.1" inputmode="decimal" v-model="calc.weight"></div>
      </div>
      <div><label for="c-a">Training level (including your workouts)</label><select id="c-a" v-model="calc.activity"><option v-for="a in ACTS" :key="a[0]" :value="a[0]">{{ a[1] }}</option></select></div>
      <div v-if="calcErr" class="notice err" role="alert">{{ calcErr }}</div>
      <div v-else-if="!ready" class="small muted">Fill in sex, age, height and weight to see your targets.</div>
      <div v-if="result" class="stack">
        <div class="notice"><b>{{ result.goal === 'cut' ? 'Cutting' : result.goal === 'bulk' ? 'Bulking' : 'Maintaining' }}:</b> about {{ nf(result.tdee) }} kcal keeps your weight steady. Your target is <b>{{ nf(result.calories) }} kcal</b>
          <span v-if="result.goal!=='maintain'"> (about {{ Math.abs(result.est_weekly_change_kg) }} kg {{ result.est_weekly_change_kg < 0 ? 'loss' : 'gain' }} per week as a rough guide)</span>.</div>
        <div class="macros"><div><span class="dot" style="background:var(--accent)"></span>Calories<b>{{ nf(result.calories) }}</b></div><div><span class="dot" style="background:var(--blue)"></span>Protein<b>{{ result.protein }} g</b></div><div><span class="dot" style="background:var(--orange)"></span>Carbs<b>{{ result.carbs }} g</b></div><div><span class="dot" style="background:var(--pink)"></span>Fats<b>{{ result.fat }} g</b></div></div>
        <div class="small"><b><Icon name="droplet"/> Water:</b> about {{ nf(result.water_ml/1000) }} L a day for this goal. <span v-if="state.user.creatine_opt || f.creatine_opt"><b><Icon name="bolt"/> Creatine:</b> {{ result.creatine_g }} g a day (on top of the ~2 g your body and food provide).</span></div>
        <div v-for="n in result.notes" :key="n" class="notice warn small">{{ n }}</div>
        <div class="small muted">Method: {{ result.method }} Protein {{ result.protein_per_kg }} g per kg; fat at least 0.8 g per kg and 25% of calories; carbs fill the rest. These are estimates for healthy adults, not medical advice.</div>
        <div><button class="btn" @click="applyTargets">Use these targets</button></div>
      </div>
    </div>
    <div class="card stack"><h3>Profile &amp; targets</h3>
      <div class="grid g2"><div><label for="st-n">Name</label><input id="st-n" v-model="f.name"></div><div><label>Email</label><input :value="f.email" disabled></div>
        <div><label for="st-c">Daily calorie target (kcal)</label><input id="st-c" type="number" min="800" max="6000" v-model.number="f.calorie_target"></div>
        <div><label for="st-u">Weight unit</label><select id="st-u" v-model="f.weight_unit"><option value="kg">Kilograms (kg)</option><option value="lb">Pounds (lb)</option></select></div>
        <div><label for="st-c">Daily caffeine limit (mg)</label><input id="st-c" type="number" min="50" max="800" step="10" inputmode="numeric" v-model.number="f.caffeine_limit_mg" placeholder="400"></div>
        <div><label for="st-w">Water target (ml, blank = automatic)</label><input id="st-w" type="number" min="500" max="8000" step="50" inputmode="numeric" v-model.number="f.water_target_ml" placeholder="auto"></div>
        <div><label for="st-cr">Creatine tracker (optional)</label><select id="st-cr" v-model="f.creatine_opt"><option :value="false">Off</option><option :value="true">On: daily checklist</option></select></div>
        <div v-if="f.creatine_opt"><label for="st-cd">Creatine dose (g per day)</label><select id="st-cd" v-model.number="f.creatine_dose_g"><option :value="3">3 g (adds to the ~2 g from body and food)</option><option :value="4">4 g</option><option :value="5">5 g</option></select></div>
        <div><label for="st-p">Protein target (g)</label><input id="st-p" type="number" min="10" max="500" inputmode="numeric" v-model.number="f.protein_target" placeholder="optional"></div>
        <div><label for="st-cb">Carbs target (g)</label><input id="st-cb" type="number" min="0" max="1000" inputmode="numeric" v-model.number="f.carb_target" placeholder="optional"></div>
        <div><label for="st-f">Fats target (g)</label><input id="st-f" type="number" min="10" max="400" inputmode="numeric" v-model.number="f.fat_target" placeholder="optional"></div>
        <div><label for="st-g">Weekly workout goal (sessions)</label><input id="st-g" type="number" min="1" max="14" v-model.number="f.weekly_goal"></div>
        <div><label for="st-s">Sleep goal (hours)</label><input id="st-s" type="number" min="3" max="14" step="0.5" v-model.number="f.sleep_target_h"></div></div>
      <div v-if="f.creatine_opt" class="small muted">Creatine: your body makes and gets roughly 2 g a day from food, so a common plan is a 3 g supplement (3–5 g is the usual range). Skip it or ask a doctor first if you have kidney problems or take medication.</div>
      <div class="small muted">Targets are personal preferences only. FitPulse doesn't give medical advice; talk to a professional for health decisions. Changing the weight unit doesn't convert past entries.</div>
      <div><button class="btn" @click="save">Save changes</button></div></div>
    <div class="card stack" v-if="!standalone"><h3>Use FitPulse on your phone</h3>
      <p class="muted" style="margin:0">Install it like an app: home-screen icon, full-screen, no browser bar.</p>
      <div v-if="canInstall"><button class="btn" @click="install">Install FitPulse</button></div>
      <ol v-else-if="isIOS" class="small muted" style="margin:0;padding-left:18px"><li>Open this page in <b>Safari</b></li><li>Tap the <b>Share</b> button</li><li>Choose <b>Add to Home Screen</b></li></ol>
      <ol v-else class="small muted" style="margin:0;padding-left:18px"><li>Open the browser menu (⋮)</li><li>Tap <b>Install app</b> or <b>Add to Home screen</b></li></ol>
      <div class="small muted">Workout, food and sleep data is saved to your account online, so you'll see the same data on your phone and laptop. An internet connection is needed to load and save it.</div></div>
    <div class="card stack"><h3>Password &amp; recovery</h3>
      <div v-if="sec.err" class="notice err" role="alert">{{ sec.err }}</div><div v-if="sec.msg" class="notice">{{ sec.msg }}</div>
      <div class="grid g2"><div><label for="sc-c">Current password</label><input id="sc-c" type="password" v-model="sec.cur" autocomplete="current-password"></div><div><label for="sc-n">New password (min. 8 characters)</label><input id="sc-n" type="password" v-model="sec.nw" autocomplete="new-password"></div></div>
      <div><button class="btn ghost" :disabled="!sec.cur || sec.nw.length < 8" @click="changePw">Change password</button></div>
      <hr style="border:0;border-top:1px solid var(--line);width:100%">
      <div class="small muted">{{ state.user.has_recovery_code ? 'A recovery code is set. It lets you reset a forgotten password from the login screen.' : 'You have no recovery code yet. Create one so you can reset a forgotten password.' }} Creating a new one replaces the old one.</div>
      <div class="row wrap"><input type="password" v-model="sec.pw" placeholder="Your password" style="max-width:240px" aria-label="Password to confirm" autocomplete="current-password"><button class="btn ghost" :disabled="!sec.pw" @click="newCode">{{ state.user.has_recovery_code ? 'Make a new recovery code' : 'Create recovery code' }}</button></div>
      <div v-if="sec.code" class="notice"><div class="small">Save this code now. It's shown only once:</div><div class="stat" style="letter-spacing:.08em;user-select:all">{{ sec.code }}</div></div></div>
    <div class="card stack"><h3>Your data</h3><p class="muted" style="margin:0">FitPulse stores your account, workouts, routines, food entries, custom foods and sleep logs, and nothing else. You control it.</p>
      <div class="row wrap"><button class="btn ghost" @click="exportData">Download my data (JSON)</button><button class="btn danger" @click="del">Delete my account &amp; data</button></div></div>
  </div>`,
};

/* ------------------------------------------------------------------ app shell */
const App = {
  components: { AuthView, DashboardView, WorkoutsView, NutritionView, SleepView, BodyView, SettingsView },
  setup() {
    const pages = [['dashboard', 'Dashboard', 'dashboard'], ['workouts', 'Workouts', 'dumbbell'], ['nutrition', 'Nutrition', 'utensils'], ['sleep', 'Sleep', 'moon'], ['body', 'Body', 'scale'], ['settings', 'Settings', 'settings']];
    const page = ref((location.hash || '#dashboard').slice(1));
    if (!pages.some(p => p[0] === page.value)) page.value = 'dashboard';
    watch(page, p => { location.hash = p; window.scrollTo(0, 0); });
    window.addEventListener('hashchange', () => { const h = location.hash.slice(1); if (pages.some(p => p[0] === h)) page.value = h; });
    const onKey = e => { if (e.key === 'Escape') state.video = null; };
    onMounted(() => window.addEventListener('keydown', onKey));
    onMounted(async () => { if (state.token && !state.user) { try { state.user = await api('/me'); } catch (_) { logout(); } } });
    return { state, pages, page, logout, ytSearchUrl, ytWatchUrl, ytEmbedUrl };
  },
  template: `
  <AuthView v-if="!state.token"/>
  <div v-else-if="!state.user" class="authwrap"><div class="muted">Loading…</div></div>
  <div v-else class="shell">
    <aside class="side"><div class="logo">Fit<b>Pulse</b></div>
      <nav class="nav" aria-label="Main"><button v-for="p in pages" :key="p[0]" :class="{on:page===p[0]}" :aria-current="page===p[0] ? 'page' : null" @click="page=p[0]"><span aria-hidden="true"><Icon :name="p[2]"/></span>{{ p[1] }}</button></nav>
      <div class="small muted" style="padding:0 10px 8px">{{ state.user.email }}</div><button class="btn ghost sm" @click="logout">Log out</button></aside>
    <main class="main">
      <DashboardView v-if="page==='dashboard'" :key="'d'+state.user.weight_unit" @go="p => page=p"/>
      <WorkoutsView v-else-if="page==='workouts'"/><NutritionView v-else-if="page==='nutrition'"/><SleepView v-else-if="page==='sleep'"/><BodyView v-else-if="page==='body'"/><SettingsView v-else/>
    </main>
    <nav class="tabbar" aria-label="Main (mobile)"><button v-for="p in pages" :key="p[0]" :class="{on:page===p[0]}" @click="page=p[0]"><span aria-hidden="true"><Icon :name="p[2]"/></span>{{ p[1] }}</button></nav>
  </div>
  <div v-if="state.video" class="modal" @click.self="state.video=null" role="dialog" aria-modal="true" aria-label="Exercise demo video">
    <div class="card modalcard stack">
      <div class="row between"><h2 style="margin:0">{{ state.video.name }}</h2><button class="iconbtn" aria-label="Close video" @click="state.video=null">✕</button></div>
      <div v-if="state.video.id" class="videowrap"><iframe :src="ytEmbedUrl(state.video.id)" :title="'Demo: '+state.video.name" loading="lazy" referrerpolicy="strict-origin-when-cross-origin" allow="accelerometer; encrypted-media; picture-in-picture; web-share" allowfullscreen></iframe></div>
      <div v-else class="empty"><b>No built-in demo for this exercise yet</b>Search YouTube for a form tutorial instead.</div>
      <div class="row wrap"><a v-if="state.video.id" class="btn sm" :href="ytWatchUrl(state.video.id)" target="_blank" rel="noopener noreferrer">Open on YouTube ↗</a><a class="btn ghost sm" :href="ytSearchUrl(state.video.name)" target="_blank" rel="noopener noreferrer">{{ state.video.id ? 'More demos ↗' : 'Search YouTube ↗' }}</a></div>
      <div class="small muted">Videos are third-party YouTube content, shown for reference. Start light, keep good form, and ask a qualified coach if unsure.</div>
    </div>
  </div>
  <div v-if="state.toast" class="toast" role="status">{{ state.toast }}</div>`,
};

createApp(App).component('Icon', Icon).mount('#app');
