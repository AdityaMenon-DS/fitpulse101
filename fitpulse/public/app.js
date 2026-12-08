/* FitPulse frontend – Vue 3 (global build, no bundler). */
const { createApp, ref, reactive, computed, watch, onMounted, onUnmounted, nextTick } = Vue;

/* ------------------------------------------------------------------ helpers */
const todayISO = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
const shiftDate = (iso, n) => { const d = new Date(iso + 'T00:00:00'); d.setDate(d.getDate() + n); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
const fmtDate = (iso, opts = { day: 'numeric', month: 'short' }) => new Date(iso + 'T00:00:00').toLocaleDateString(undefined, opts);
const fmtLong = iso => new Date(iso + 'T00:00:00').toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
const hm = min => min == null ? '–' : `${Math.floor(min / 60)}h ${String(Math.round(min % 60)).padStart(2, '0')}m`;
const nf = n => (n == null ? '–' : Number(n).toLocaleString(undefined, { maximumFractionDigits: 1 }));
const MEAL_LABELS = { breakfast: 'Breakfast', lunch: 'Lunch', dinner: 'Dinner', snacks: 'Snacks' };

const state = reactive({ token: localStorage.getItem('fp_token'), user: null, toast: '', video: null });
const ytSearchUrl = name => 'https://www.youtube.com/results?search_query=' + encodeURIComponent(name.replace(/\(.*?\)/g, '') + ' proper form tutorial');
const ytWatchUrl = id => 'https://www.youtube.com/watch?v=' + id;
const ytEmbedUrl = id => 'https://www.youtube-nocookie.com/embed/' + id + '?rel=0';
let toastTimer;
function toast(msg) { state.toast = msg; clearTimeout(toastTimer); toastTimer = setTimeout(() => (state.toast = ''), 2600); }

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
const LineChart = {
  props: { points: Array, unit: { type: String, default: '' }, color: { type: String, default: '#c6ff3d' }, label: String },
  setup(props) {
    const W = 600, H = 220, P = { l: 44, r: 14, t: 16, b: 28 };
    const geo = computed(() => {
      const pts = props.points || [];
      if (!pts.length) return null;
      const vals = pts.map(p => p.value);
      let lo = Math.min(...vals), hi = Math.max(...vals);
      if (lo === hi) { lo = lo * 0.9; hi = hi * 1.1 + 1; }
      const pad = (hi - lo) * 0.12; lo = Math.max(0, lo - pad); hi += pad;
      const x = i => P.l + (pts.length === 1 ? (W - P.l - P.r) / 2 : (i / (pts.length - 1)) * (W - P.l - P.r));
      const y = v => P.t + (1 - (v - lo) / (hi - lo)) * (H - P.t - P.b);
      const coords = pts.map((p, i) => ({ x: x(i), y: y(p.value), ...p }));
      const ticks = [0, 1, 2, 3].map(i => { const v = lo + ((hi - lo) * i) / 3; return { v, y: y(v) }; });
      const step = Math.max(1, Math.ceil(pts.length / 6));
      return { coords, ticks, step, path: coords.map((c, i) => (i ? 'L' : 'M') + c.x.toFixed(1) + ' ' + c.y.toFixed(1)).join(' ') };
    });
    return { geo, W, H, P, nf };
  },
  template: `
  <div v-if="!geo" class="empty"><b>No data yet</b>Log this to see a trend here.</div>
  <svg v-else class="chart" :viewBox="'0 0 '+W+' '+H" role="img" :aria-label="label || 'Line chart'">
    <g v-for="t in geo.ticks" :key="t.y"><line class="grid-line" :x1="P.l" :x2="W-P.r" :y1="t.y" :y2="t.y"/><text :x="P.l-8" :y="t.y+4" text-anchor="end">{{ nf(Math.round(t.v*10)/10) }}</text></g>
    <path :d="geo.path" fill="none" :stroke="color" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>
    <g v-for="(c,i) in geo.coords" :key="i">
      <circle :cx="c.x" :cy="c.y" r="4" :fill="color"><title>{{ c.label }}: {{ nf(c.value) }} {{ unit }}</title></circle>
      <text v-if="i % geo.step === 0 || i === geo.coords.length-1" :x="c.x" :y="H-8" text-anchor="middle">{{ c.label }}</text>
    </g>
    <text class="tip" :x="geo.coords[geo.coords.length-1].x" :y="geo.coords[geo.coords.length-1].y-10" text-anchor="end">{{ nf(geo.coords[geo.coords.length-1].value) }} {{ unit }}</text>
  </svg>`,
};

const BarChart = {
  props: { bars: Array, unit: { type: String, default: '' }, color: { type: String, default: '#5cb8ff' }, target: Number, label: String },
  setup(props) {
    const W = 600, H = 200, P = { l: 40, r: 10, t: 14, b: 26 };
    const geo = computed(() => {
      const bs = props.bars || [];
      if (!bs.length || bs.every(b => !b.value)) return null;
      const hi = Math.max(...bs.map(b => b.value), props.target || 0) * 1.15 || 1;
      const slot = (W - P.l - P.r) / bs.length, bw = Math.min(46, slot * 0.62);
      const y = v => P.t + (1 - v / hi) * (H - P.t - P.b);
      return { hi, bw, slot, y, items: bs.map((b, i) => ({ ...b, x: P.l + slot * i + (slot - bw) / 2, y: y(b.value), h: H - P.b - y(b.value) })),
        ticks: [0, 0.5, 1].map(f => ({ v: (hi / 1.15) * f, y: y((hi / 1.15) * f) })) };
    });
    return { geo, W, H, P, nf };
  },
  template: `
  <div v-if="!geo" class="empty"><b>Nothing logged yet</b>Your bars will appear here.</div>
  <svg v-else class="chart" :viewBox="'0 0 '+W+' '+H" role="img" :aria-label="label || 'Bar chart'">
    <g v-for="t in geo.ticks" :key="t.y"><line class="grid-line" :x1="P.l" :x2="W-P.r" :y1="t.y" :y2="t.y"/><text :x="P.l-6" :y="t.y+4" text-anchor="end">{{ nf(Math.round(t.v)) }}</text></g>
    <line v-if="target" :x1="P.l" :x2="W-P.r" :y1="geo.y(target)" :y2="geo.y(target)" stroke="#ffa94d" stroke-dasharray="5 4" stroke-width="1.5"/>
    <g v-for="(b,i) in geo.items" :key="i">
      <rect :x="b.x" :y="b.y" :width="geo.bw" :height="Math.max(b.h,0)" rx="4" :fill="color"><title>{{ b.label }}: {{ nf(b.value) }} {{ unit }}</title></rect>
      <text :x="b.x+geo.bw/2" :y="H-8" text-anchor="middle">{{ b.label }}</text>
    </g>
  </svg>`,
};

/* ------------------------------------------------------------------ auth */
const AuthView = {
  setup() {
    const mode = ref('login'), busy = ref(false), error = ref('');
    const f = reactive({ name: '', email: '', password: '', calorie_target: 2200 });
    async function submit() {
      busy.value = true; error.value = '';
      try {
        const body = mode.value === 'login' ? { email: f.email, password: f.password } : { ...f };
        const r = await api('/auth/' + (mode.value === 'login' ? 'login' : 'register'), { method: 'POST', body });
        state.token = r.token; state.user = r.user; localStorage.setItem('fp_token', r.token);
      } catch (e) { error.value = e.message; } finally { busy.value = false; }
    }
    return { mode, f, busy, error, submit };
  },
  template: `
  <div class="authwrap"><div class="authcard stack">
    <div><div class="hero">Fit<b>Pulse</b></div><p class="muted" style="margin:0">Your training. Your nutrition. Your progress.</p></div>
    <form class="card stack" @submit.prevent="submit">
      <div class="tabs"><button type="button" :class="{on:mode==='login'}" @click="mode='login'">Log in</button><button type="button" :class="{on:mode==='register'}" @click="mode='register'">Create account</button></div>
      <div v-if="mode==='register'"><label for="a-name">Name</label><input id="a-name" v-model="f.name" required autocomplete="name"></div>
      <div><label for="a-email">Email</label><input id="a-email" type="email" v-model="f.email" required autocomplete="email"></div>
      <div><label for="a-pw">Password {{ mode==='register' ? '(min. 8 characters)' : '' }}</label><input id="a-pw" type="password" v-model="f.password" required minlength="8" :autocomplete="mode==='login' ? 'current-password' : 'new-password'"></div>
      <div v-if="mode==='register'"><label for="a-cal">Daily calorie target (kcal)</label><input id="a-cal" type="number" min="800" max="6000" v-model.number="f.calorie_target"><div class="small muted" style="margin-top:4px">You can change this any time in Settings. It's a personal target, not medical advice.</div></div>
      <div v-if="error" class="notice err" role="alert">{{ error }}</div>
      <button class="btn" :disabled="busy">{{ busy ? 'Please wait…' : (mode==='login' ? 'Log in' : 'Create account') }}</button>
      <p class="small muted" style="margin:0">We only store what the features need: your account, workouts, meals and sleep logs. You can export or delete everything in Settings.</p>
    </form>
  </div></div>`,
};

/* ------------------------------------------------------------------ dashboard */
const DashboardView = {
  components: { BarChart },
  emits: ['go'],
  setup(_, { emit }) {
    const d = ref(null), error = ref('');
    onMounted(async () => { try { d.value = await api('/dashboard'); } catch (e) { error.value = e.message; } });
    const calPct = computed(() => d.value ? Math.min(100, (d.value.nutrition.totals.calories / d.value.nutrition.target) * 100) : 0);
    const over = computed(() => d.value && d.value.nutrition.totals.calories > d.value.nutrition.target);
    const volBars = computed(() => d.value ? d.value.workouts.weekly.map(w => ({ label: fmtDate(w.week_start), value: w.volume })) : []);
    const sessBars = computed(() => d.value ? d.value.workouts.weekly.map(w => ({ label: fmtDate(w.week_start), value: w.sessions })) : []);
    const greeting = () => { const h = new Date().getHours(); return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'; };
    return { d, error, calPct, over, volBars, sessBars, state, hm, nf, fmtDate, fmtLong, greeting, go: p => emit('go', p) };
  },
  template: `
  <div>
    <div class="pagehead"><div><h1>{{ greeting() }}, {{ state.user.name.split(' ')[0] }}</h1><div class="muted">{{ d ? fmtLong(d.today) : '' }}</div></div>
      <div class="row wrap"><button class="btn" @click="go('workouts')">+ Log workout</button><button class="btn ghost" @click="go('nutrition')">+ Log meal</button><button class="btn ghost" @click="go('sleep')">+ Log sleep</button></div></div>
    <div v-if="error" class="notice err">{{ error }}</div>
    <div v-else-if="!d" class="muted">Loading your dashboard…</div>
    <template v-else>
      <div class="card" style="margin-bottom:16px"><h3>Insights from your logs</h3>
        <ul class="list"><li v-for="(i,k) in d.insights" :key="k">💡 <span>{{ i }}</span></li></ul>
        <div class="small muted">Insights are generated only from what you've logged. They describe patterns in your data and don't prove cause and effect.</div></div>
      <div class="grid g4" style="margin-bottom:16px">
        <div class="card"><h3>This week</h3><div class="stat">{{ d.workouts.this_week }}<small>/ {{ d.workouts.weekly_goal }} sessions</small></div>
          <div class="bar" style="margin-top:10px" role="progressbar" :aria-valuenow="d.workouts.this_week" :aria-valuemax="d.workouts.weekly_goal"><i :style="{width: Math.min(100, d.workouts.this_week / d.workouts.weekly_goal * 100)+'%'}"></i></div></div>
        <div class="card"><h3>Volume this week</h3><div class="stat">{{ nf(d.workouts.this_week_volume) }}<small>{{ d.weight_unit }} lifted</small></div><div class="small muted" style="margin-top:8px">Sum of weight × reps over all sets</div></div>
        <div class="card"><h3>Consistency</h3><div class="stat">{{ d.workouts.streak_weeks }}<small>week{{ d.workouts.streak_weeks===1?'':'s' }} in a row</small></div><div class="small muted" style="margin-top:8px">Weeks with at least one session. Rest is part of training.</div></div>
        <div class="card"><h3>Avg sleep (7 d)</h3><div class="stat">{{ hm(d.sleep.avg_min_7d) }}</div><div class="small muted" style="margin-top:8px">{{ d.sleep.nights_logged_7d }} night{{ d.sleep.nights_logged_7d===1?'':'s' }} logged · goal {{ d.sleep.target_h }} h</div></div>
      </div>
      <div class="grid g2" style="margin-bottom:16px">
        <div class="card"><h3>Calories today</h3>
          <div class="row between"><div class="stat">{{ nf(Math.round(d.nutrition.totals.calories)) }}<small>/ {{ d.nutrition.target }} kcal</small></div><div class="muted">{{ d.nutrition.remaining >= 0 ? d.nutrition.remaining + ' left' : Math.abs(d.nutrition.remaining) + ' over' }}</div></div>
          <div class="bar" :class="{over}" style="margin-top:12px"><i :style="{width: calPct+'%'}"></i></div>
          <div class="macros"><div><span class="dot" style="background:var(--blue)"></span>Protein<b>{{ nf(d.nutrition.totals.protein) }}<small v-if="d.nutrition.targets.protein"> / {{ d.nutrition.targets.protein }} g</small><small v-else> g</small></b></div><div><span class="dot" style="background:var(--orange)"></span>Carbs<b>{{ nf(d.nutrition.totals.carbs) }}<small v-if="d.nutrition.targets.carbs"> / {{ d.nutrition.targets.carbs }} g</small><small v-else> g</small></b></div><div><span class="dot" style="background:var(--pink)"></span>Fats<b>{{ nf(d.nutrition.totals.fats) }}<small v-if="d.nutrition.targets.fat"> / {{ d.nutrition.targets.fat }} g</small><small v-else> g</small></b></div></div>
          <div v-if="!d.nutrition.targets.goal" class="notice" style="margin-top:10px">Bulking, cutting or maintaining? <a href="#settings" @click.prevent="go('settings')">Get calorie and macro targets for your goal</a>.</div>
          <div v-if="d.nutrition.totals.macro_coverage < 1" class="small muted" style="margin-top:8px">Macros cover {{ Math.round(d.nutrition.totals.macro_coverage*100) }}% of today's entries (some foods have no macro data).</div>
          <div class="small muted" style="margin-top:8px">Nutrition values are estimates and vary by recipe, portion and preparation.</div></div>
        <div class="card"><h3>Personal records</h3>
          <div v-if="!d.strength.prs.length" class="empty"><b>No records yet</b>Log a weighted set and your heaviest lifts show up here.</div>
          <ul v-else class="list"><li v-for="p in d.strength.prs" :key="p.exercise_id"><span class="grow">{{ p.exercise_name }}</span><b>{{ nf(p.max_weight) }} {{ d.weight_unit }}</b><span class="muted small">{{ fmtDate(p.date) }}</span></li></ul></div>
      </div>
      <div class="grid g2" style="margin-bottom:16px">
        <div class="card"><h3>Training volume, last 8 weeks ({{ d.weight_unit }})</h3><BarChart :bars="volBars" :unit="d.weight_unit" label="Weekly training volume"/></div>
        <div class="card"><h3>Sessions per week</h3><BarChart :bars="sessBars" color="#c6ff3d" :target="d.workouts.weekly_goal" unit="sessions" label="Sessions per week"/></div>
      </div>
      <div class="card"><h3>Recent workouts</h3>
        <div v-if="!d.workouts.recent.length" class="empty"><b>No workouts logged yet</b>Start with a saved Push, Pull or Legs routine.</div>
        <ul v-else class="list"><li v-for="s in d.workouts.recent" :key="s.session_id"><span class="chip">{{ fmtDate(s.session_date) }}</span><span class="grow">{{ s.routine_name || 'Workout' }}</span><span class="muted small">{{ s.n_sets }} sets</span><b>{{ nf(s.volume) }} {{ d.weight_unit }}</b></li></ul></div>
    </template>
  </div>`,
};

/* ------------------------------------------------------------------ workouts */
const WorkoutsView = {
  components: { LineChart },
  setup() {
    const tab = ref('log');
    const unit = computed(() => state.user.weight_unit);
    const exercises = ref([]), meta = reactive({ muscles: [], equipment: [] }), routines = ref([]), sessions = ref([]);
    const msg = ref(''), err = ref('');
    function demo(eid, name) { const ex = exercises.value.find(e => e.exercise_id === eid); state.video = { name, id: ex ? ex.video_id : null }; }

    async function loadExercises() { const r = await api('/exercises'); exercises.value = r.items; meta.muscles = r.muscles; meta.equipment = r.equipment; }
    async function loadRoutines() { routines.value = await api('/routines'); }
    async function loadSessions() { sessions.value = await api('/sessions?limit=60&sets=1'); }
    onMounted(() => Promise.all([loadExercises(), loadRoutines(), loadSessions()]).catch(e => (err.value = e.message)));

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
    const draftVolume = computed(() => draft.blocks.reduce((t, b) => t + b.sets.reduce((s, x) => s + (Number(x.weight) || 0) * (Number(x.repetitions) || 0), 0), 0));
    async function saveSession() {
      err.value = ''; saving.value = true;
      const sets = draft.blocks.flatMap(b => b.sets.map(s => ({ exercise_id: b.exercise_id, repetitions: s.repetitions, weight: s.weight === '' ? 0 : s.weight })));
      try {
        const body = { session_date: draft.date, routine_name: draft.routine_name, notes: draft.notes, sets };
        if (draft.id) await api('/sessions/' + draft.id, { method: 'PUT', body }); else await api('/sessions', { method: 'POST', body });
        toast(draft.id ? 'Workout updated' : 'Workout saved 💪'); resetDraft(); await loadSessions(); tab.value = 'history';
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

    /* ---- library */
    const lib = reactive({ q: '', muscle: '', equipment: '' });
    const filtered = computed(() => exercises.value.filter(e => (!lib.q || e.exercise_name.toLowerCase().includes(lib.q.toLowerCase())) && (!lib.muscle || e.muscle_group === lib.muscle) && (!lib.equipment || e.equipment === lib.equipment)));
    const ce = reactive({ exercise_name: '', muscle_group: '', equipment: '' });
    async function addCustomExercise() { err.value = ''; try { await api('/exercises', { method: 'POST', body: ce }); Object.assign(ce, { exercise_name: '', muscle_group: '', equipment: '' }); await loadExercises(); toast('Exercise added'); } catch (e) { err.value = e.message; } }

    /* ---- progress */
    const trained = ref([]), prog = ref(null), progEx = ref(''), metric = ref('max_weight');
    async function loadTrained() { trained.value = await api('/progress/exercises'); if (trained.value.length && !progEx.value) progEx.value = trained.value[0].exercise_id; }
    watch(tab, t => { if (t === 'progress') loadTrained(); });
    watch(progEx, async id => { if (id) prog.value = await api('/progress/exercise/' + id); });
    const progPoints = computed(() => prog.value ? prog.value.series.map(s => ({ label: fmtDate(s.date), value: s[metric.value] })) : []);
    const metricLabel = { max_weight: 'Heaviest set', volume: 'Session volume', est_1rm: 'Estimated 1-rep max' };

    const ytLink = e => (e.video_id ? ytWatchUrl(e.video_id) : ytSearchUrl(e.exercise_name));
    const ytLinkFor = (eid, name) => { const e = exercises.value.find(x => x.exercise_id === eid); return e && e.video_id ? ytWatchUrl(e.video_id) : ytSearchUrl(name); };
    return { ytLink, ytLinkFor, demo, tab, unit, exercises, meta, routines, sessions, err, draft, pick, saving, addPicked, loadRoutine, resetDraft, draftVolume, saveSession, editSession, delSession, openSession, groupSets,
      rb, showRB, newRoutine, editRoutine, rbAdd, rbMove, saveRoutine, delRoutine, lib, filtered, ce, addCustomExercise, trained, prog, progEx, metric, progPoints, metricLabel, nf, fmtDate };
  },
  template: `
  <div>
    <div class="pagehead"><div><h1>Workout tracker</h1><div class="muted">Log sets, reuse routines and watch your strength climb.</div></div></div>
    <div class="tabs" role="tablist"><button v-for="t in [['log','Log workout'],['history','History'],['routines','Routines'],['progress','Progress'],['library','Exercise library']]" :key="t[0]" :class="{on:tab===t[0]}" @click="tab=t[0]" role="tab">{{ t[1] }}</button></div>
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
        <div class="row between"><div><b>{{ b.name }}</b> <span class="chip">{{ b.muscle }}</span><div v-if="b.hint" class="small muted">{{ b.hint }}</div></div><div class="row"><button class="btn ghost sm" :aria-label="'Watch demo: '+b.name" @click="demo(b.exercise_id, b.name)">▶ Demo</button><a class="btn ghost sm" :href="ytLinkFor(b.exercise_id, b.name)" target="_blank" rel="noopener noreferrer" :aria-label="b.name+' on YouTube (opens in a new tab)'">YouTube ↗</a><button class="iconbtn" :aria-label="'Remove '+b.name" @click="draft.blocks.splice(bi,1)">✕</button></div></div>
        <table class="sets"><thead><tr><th class="n">Set</th><th>Reps</th><th>Weight ({{ unit }})</th><th></th></tr></thead><tbody>
          <tr v-for="(s,si) in b.sets" :key="si"><td class="n">{{ si+1 }}</td>
            <td><input type="number" min="1" inputmode="numeric" v-model="s.repetitions" :aria-label="b.name+' set '+(si+1)+' reps'"></td>
            <td><input type="number" min="0" step="0.5" inputmode="decimal" v-model="s.weight" :aria-label="b.name+' set '+(si+1)+' weight'"></td>
            <td><button class="iconbtn" :aria-label="'Remove set '+(si+1)" @click="b.sets.splice(si,1)">–</button></td></tr></tbody></table>
        <button class="btn ghost sm" style="margin-top:8px" @click="b.sets.push({repetitions: b.sets.length ? b.sets[b.sets.length-1].repetitions : '', weight: b.sets.length ? b.sets[b.sets.length-1].weight : ''})">+ Add set</button>
      </div>
      <div class="card stack">
        <div class="row wrap"><div class="grow"><label for="w-add">Add exercise</label><select id="w-add" v-model="pick" @change="addPicked($event)"><option value="">Choose an exercise…</option><optgroup v-for="m in meta.muscles" :key="m" :label="m"><option v-for="e in exercises.filter(x=>x.muscle_group===m)" :key="e.exercise_id" :value="e.exercise_id">{{ e.exercise_name }} ({{ e.equipment }})</option></optgroup></select></div></div>
        <div><label for="w-notes">Notes (optional)</label><textarea id="w-notes" v-model="draft.notes" placeholder="How did it feel?"></textarea></div>
        <div class="row between wrap"><div>Total volume: <b>{{ nf(draftVolume) }} {{ unit }}</b> <span class="small muted">(weight × reps, summed over sets)</span></div>
          <div class="row"><button class="btn ghost" @click="resetDraft">Clear</button><button class="btn" :disabled="saving || !draft.blocks.length" @click="saveSession">{{ draft.id ? 'Update workout' : 'Save workout' }}</button></div></div>
      </div>
    </div>

    <!-- HISTORY -->
    <div v-else-if="tab==='history'">
      <div v-if="!sessions.length" class="empty"><b>No sessions yet</b>Saved workouts will be listed here so you can look back at them.</div>
      <div v-else class="stack"><div v-for="s in sessions" :key="s.session_id" class="card">
        <div class="row between wrap"><div class="row"><span class="chip accent">{{ fmtDate(s.session_date, {weekday:'short', day:'numeric', month:'short'}) }}</span><b>{{ s.routine_name || 'Workout' }}</b></div>
          <div class="row"><span class="muted small">{{ s.n_exercises }} exercises · {{ s.n_sets }} sets · <b>{{ nf(s.volume) }} {{ unit }}</b></span>
            <button class="btn ghost sm" @click="openSession = openSession===s.session_id ? null : s.session_id">{{ openSession===s.session_id ? 'Hide' : 'Details' }}</button></div></div>
        <div v-if="openSession===s.session_id" class="stack" style="margin-top:12px">
          <div v-for="[name, sets] in groupSets(s)" :key="name"><b>{{ name }}</b><div class="muted">{{ sets.map(x => x.repetitions+' × '+x.weight+' '+unit).join('  ·  ') }}</div></div>
          <div v-if="s.notes" class="small muted">📝 {{ s.notes }}</div>
          <div class="row"><button class="btn ghost sm" @click="editSession(s)">Edit</button><button class="btn danger sm" @click="delSession(s)">Delete</button></div></div>
      </div></div>
    </div>

    <!-- ROUTINES -->
    <div v-else-if="tab==='routines'" class="stack">
      <div class="row between"><div class="muted">Save templates like Push, Pull, Legs, Upper/Lower or your own.</div><button class="btn" @click="newRoutine">+ New routine</button></div>
      <div v-if="showRB" class="card stack"><h3>{{ rb.id ? 'Edit routine' : 'New routine' }}</h3>
        <div class="grid g2"><div><label for="r-name">Name</label><input id="r-name" v-model="rb.name" placeholder="e.g. Upper A"></div><div><label for="r-notes">Notes</label><input id="r-notes" v-model="rb.notes"></div></div>
        <ul class="list"><li v-for="(it,i) in rb.items" :key="it.exercise_id"><span class="grow"><b>{{ it.exercise_name }}</b> <span class="chip">{{ it.muscle_group }}</span> <button class="iconbtn" :aria-label="'Watch demo: '+it.exercise_name" @click="demo(it.exercise_id, it.exercise_name)">▶</button></span>
          <input type="number" min="1" style="width:64px" v-model.number="it.target_sets" :aria-label="'Target sets for '+it.exercise_name"><span class="muted small">sets ×</span>
          <input type="number" min="1" style="width:64px" v-model.number="it.target_reps" :aria-label="'Target reps for '+it.exercise_name"><span class="muted small">reps</span>
          <button class="iconbtn" aria-label="Move up" @click="rbMove(i,-1)">↑</button><button class="iconbtn" aria-label="Move down" @click="rbMove(i,1)">↓</button><button class="iconbtn" aria-label="Remove" @click="rb.items.splice(i,1)">✕</button></li></ul>
        <div class="row"><select v-model="rb.pick" @change="rbAdd($event)" aria-label="Add exercise to routine"><option value="">+ Add exercise…</option><option v-for="e in exercises" :key="e.exercise_id" :value="e.exercise_id">{{ e.exercise_name }} ({{ e.muscle_group }})</option></select></div>
        <div class="row"><button class="btn" @click="saveRoutine">Save routine</button><button class="btn ghost" @click="showRB=false">Cancel</button></div></div>
      <div v-if="!routines.length && !showRB" class="empty"><b>No routines yet</b>Create one to start workouts in two taps.</div>
      <div class="grid g2"><div v-for="r in routines" :key="r.routine_id" class="card stack">
        <div class="row between"><h2 style="margin:0">{{ r.routine_name }}</h2><span class="chip">{{ r.exercises.length }} exercises</span></div>
        <ul class="list"><li v-for="e in r.exercises" :key="e.id"><span class="grow">{{ e.exercise_name }}</span><button class="iconbtn" :aria-label="'Watch demo: '+e.exercise_name" @click="demo(e.exercise_id, e.exercise_name)">▶</button><span class="muted small">{{ e.target_sets }} × {{ e.target_reps }}</span></li></ul>
        <div class="row"><button class="btn sm" @click="loadRoutine(r)">Start workout</button><button class="btn ghost sm" @click="editRoutine(r)">Edit</button><button class="btn danger sm" @click="delRoutine(r)">Delete</button></div></div></div>
    </div>

    <!-- PROGRESS -->
    <div v-else-if="tab==='progress'" class="stack">
      <div v-if="!trained.length" class="empty"><b>No progress to show yet</b>Log a few sessions and your strength trends, personal bests and volume appear here.</div>
      <template v-else>
        <div class="card stack"><div class="grid g2"><div><label for="p-ex">Exercise</label><select id="p-ex" v-model="progEx"><option v-for="t in trained" :key="t.exercise_id" :value="t.exercise_id">{{ t.exercise_name }} ({{ t.sessions }} session{{ t.sessions===1?'':'s' }})</option></select></div>
          <div><label>Metric</label><div class="tabs" style="margin:0"><button v-for="(l,k) in metricLabel" :key="k" :class="{on:metric===k}" @click="metric=k">{{ l }}</button></div></div></div>
          <LineChart :points="progPoints" :unit="unit" :label="metricLabel[metric]+' over time'"/>
          <div v-if="metric==='est_1rm'" class="small muted">Estimated 1RM uses the Epley formula (weight × (1 + reps/30)). It's a rough guide, not a tested max.</div></div>
        <div v-if="prog && prog.prs.max_weight" class="grid g3">
          <div class="card"><h3>Heaviest set</h3><div class="stat">{{ nf(prog.prs.max_weight.value) }}<small>{{ unit }}</small></div><div class="muted small">{{ fmtDate(prog.prs.max_weight.date) }}</div></div>
          <div class="card"><h3>Best session volume</h3><div class="stat">{{ nf(prog.prs.session_volume.value) }}<small>{{ unit }}</small></div><div class="muted small">{{ fmtDate(prog.prs.session_volume.date) }}</div></div>
          <div class="card"><h3>Best est. 1RM</h3><div class="stat">{{ nf(prog.prs.est_1rm.value) }}<small>{{ unit }}</small></div><div class="muted small">{{ fmtDate(prog.prs.est_1rm.date) }}</div></div></div>
      </template>
    </div>

    <!-- LIBRARY -->
    <div v-else class="stack">
      <div class="card"><div class="grid g3"><div><label for="l-q">Search</label><input id="l-q" v-model="lib.q" placeholder="Search exercises"></div>
        <div><label for="l-m">Muscle group</label><select id="l-m" v-model="lib.muscle"><option value="">All</option><option v-for="m in meta.muscles" :key="m">{{ m }}</option></select></div>
        <div><label for="l-e">Equipment</label><select id="l-e" v-model="lib.equipment"><option value="">All</option><option v-for="m in meta.equipment" :key="m">{{ m }}</option></select></div></div></div>
      <div class="card"><div class="muted small" style="margin-bottom:6px">{{ filtered.length }} exercises</div><ul class="list"><li v-for="e in filtered" :key="e.exercise_id"><span class="grow">{{ e.exercise_name }}</span><button class="btn ghost sm" :aria-label="'Watch demo: '+e.exercise_name" @click="demo(e.exercise_id, e.exercise_name)">▶ Demo</button><a class="btn ghost sm" :href="ytLink(e)" target="_blank" rel="noopener noreferrer" :aria-label="e.exercise_name+' on YouTube (opens in a new tab)'">YouTube ↗</a><span class="chip">{{ e.muscle_group }}</span><span class="chip">{{ e.equipment }}</span><span v-if="e.user_id" class="chip accent">custom</span></li></ul></div>
      <div class="card stack"><h3>Add a custom exercise</h3><div class="grid g3"><input v-model="ce.exercise_name" placeholder="Name" aria-label="Exercise name"><input v-model="ce.muscle_group" list="muscles" placeholder="Muscle group" aria-label="Muscle group"><input v-model="ce.equipment" list="equip" placeholder="Equipment" aria-label="Equipment"></div>
        <datalist id="muscles"><option v-for="m in meta.muscles" :key="m" :value="m"/></datalist><datalist id="equip"><option v-for="m in meta.equipment" :key="m" :value="m"/></datalist>
        <div><button class="btn" @click="addCustomExercise">Add exercise</button></div></div>
    </div>
  </div>`,
};

/* ------------------------------------------------------------------ nutrition */
const NutritionView = {
  components: { BarChart },
  setup() {
    const date = ref(todayISO()), day = ref(null), err = ref('');
    const meals = ['breakfast', 'lunch', 'dinner', 'snacks'];
    async function load() { try { day.value = await api('/food-logs?date=' + date.value); } catch (e) { err.value = e.message; } }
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
    async function saveCustom() {
      err.value = '';
      try { const f = await api('/foods', { method: 'POST', body: cf }); Object.assign(cf, { food_name: '', serving_description: '', calories: '', protein: '', carbohydrates: '', fats: '' }); showCustom.value = false; await search(); chosen.value = f; toast('Custom food saved'); }
      catch (e) { err.value = e.message; }
    }
    async function delCustom(f) { if (!confirm(`Delete custom food "${f.food_name}"? Entries using it are removed too.`)) return; await api('/foods/' + f.food_id, { method: 'DELETE' }); chosen.value = null; await search(); await load(); }

    const hist = ref([]);
    async function loadHistory() { hist.value = await api('/food-logs/history?days=14'); }
    const histBars = computed(() => hist.value.map(h => ({ label: fmtDate(h.date), value: h.calories })));
    return { date, day, err, meals, MEAL_LABELS, pct, over, macroRows, adding, q, cuisine, foods, cuisines, chosen, servings, openAdd, addEntry, delEntry, updServings, showCustom, cf, saveCustom, delCustom, histBars, nf, fmtLong, shift: n => (date.value = shiftDate(date.value, n)), today: todayISO, state };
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
          <div class="row between"><div class="stat">{{ nf(Math.round(day.totals.calories)) }}<small>/ {{ day.target }} kcal</small></div><div :style="{color: over ? 'var(--orange)' : 'var(--ok)'}"><b>{{ day.remaining >= 0 ? day.remaining+' kcal left' : Math.abs(day.remaining)+' kcal over' }}</b></div></div>
          <div class="bar" :class="{over}" style="margin-top:12px"><i :style="{width: pct+'%'}"></i></div>
          <div class="stack" style="margin-top:12px">
            <div v-for="m in macroRows" :key="m.key"><div class="row between small"><span><span class="dot" :style="{background:m.color}"></span>{{ m.label }}</span><span><b>{{ nf(m.value) }}</b><span v-if="m.target"> / {{ m.target }} g</span><span v-else> g</span></span></div>
              <div v-if="m.target" class="bar" style="height:7px;margin-top:4px" role="progressbar" :aria-valuenow="m.value" :aria-valuemax="m.target"><i :style="{width: Math.min(100, m.value/m.target*100)+'%', background:m.color}"></i></div></div></div>
          <div v-if="!day.targets.protein" class="small muted" style="margin-top:8px">No macro targets yet. <a href="#settings">Set your goal in Settings</a> to get protein, carb and fat targets.</div>
          <div v-if="day.totals.macro_coverage < 1" class="small muted" style="margin-top:8px">Macros include {{ Math.round(day.totals.macro_coverage*100) }}% of entries – custom foods without macro data aren't counted.</div></div>
        <div class="card"><h3>Calories, last 14 days</h3><BarChart :bars="histBars" :target="day.target" color="#c6ff3d" unit="kcal" label="Daily calories"/><div class="small muted">Dashed line = your target.</div></div>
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
        <div class="grid g2"><div><label for="food-q">Search foods</label><input id="food-q" v-model="q" placeholder="e.g. dal, biryani, burger, hummus, pasta"></div>
          <div><label for="food-c">Cuisine</label><select id="food-c" v-model="cuisine"><option value="">All cuisines</option><option v-for="c in cuisines" :key="c">{{ c }}</option><option>Custom</option></select></div></div>
        <div v-if="!chosen" class="searchresults" role="listbox" aria-label="Food results">
          <div v-if="!foods.length" class="small muted" style="padding:14px">No match. Add it as a custom food below.</div>
          <div v-for="f in foods" :key="f.food_id" class="item" tabindex="0" role="option" @click="chosen=f" @keydown.enter="chosen=f"><div class="grow"><div>{{ f.food_name }} <span v-if="f.user_id" class="chip accent">custom</span></div><div class="small muted">{{ f.serving_description }} · {{ f.cuisine }}</div></div><b>{{ f.calories }} kcal</b></div></div>
        <div v-else class="card stack" style="background:var(--bg2)">
          <div class="row between"><div><b>{{ chosen.food_name }}</b><div class="small muted">{{ chosen.serving_description }} · {{ chosen.cuisine }}</div></div><button class="btn ghost sm" @click="chosen=null">Change</button></div>
          <div class="row wrap"><div style="width:130px"><label for="srv">Servings</label><input id="srv" type="number" min="0.25" step="0.25" v-model.number="servings"></div>
            <div class="grow small muted">≈ <b style="color:var(--text)">{{ Math.round(chosen.calories*servings) }} kcal</b><span v-if="chosen.protein!=null"> · P {{ nf(chosen.protein*servings) }} g · C {{ nf(chosen.carbohydrates*servings) }} g · F {{ nf(chosen.fats*servings) }} g</span><span v-else> · no macro data for this food</span></div></div>
          <div class="row"><button class="btn" @click="addEntry">Add to {{ MEAL_LABELS[adding].toLowerCase() }}</button><button v-if="chosen.user_id" class="btn danger sm" @click="delCustom(chosen)">Delete custom food</button></div></div>
        <div><button class="btn ghost sm" @click="showCustom=!showCustom">{{ showCustom ? 'Hide custom food form' : "Can't find it? Add a custom food" }}</button></div>
        <div v-if="showCustom" class="card stack" style="background:var(--bg2)"><h3>Custom food (regional dish, homemade meal…)</h3>
          <div class="grid g2"><div><label for="cf1">Name</label><input id="cf1" v-model="cf.food_name"></div><div><label for="cf2">Serving size</label><input id="cf2" v-model="cf.serving_description" placeholder="e.g. 1 bowl (200 g)"></div></div>
          <div class="grid g4"><div><label for="cf3">Calories (kcal)</label><input id="cf3" type="number" min="0" v-model="cf.calories"></div><div><label for="cf4">Protein (g, optional)</label><input id="cf4" type="number" min="0" v-model="cf.protein"></div><div><label for="cf5">Carbs (g, optional)</label><input id="cf5" type="number" min="0" v-model="cf.carbohydrates"></div><div><label for="cf6">Fats (g, optional)</label><input id="cf6" type="number" min="0" v-model="cf.fats"></div></div>
          <div><button class="btn" @click="saveCustom">Save custom food</button></div></div>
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
        <div class="card"><h3>Last 7 nights (hours)</h3><BarChart :bars="week" :target="target" color="#8b7bff" unit="h" label="Sleep duration, last 7 nights"/><div class="small muted">Dashed line = your sleep goal.</div></div>
      </div>
    </div>
    <div class="card" style="margin-top:16px"><h3>History</h3>
      <div v-if="!logs.length" class="empty"><b>No nights logged</b>Add your first night to see weekly averages and trends.</div>
      <ul v-else class="list"><li v-for="l in logs" :key="l.sleep_id"><span class="chip">{{ fmtDate(l.sleep_date, {weekday:'short', day:'numeric', month:'short'}) }}</span><span class="grow">{{ l.bedtime }} → {{ l.wake_time }}<span v-if="l.notes" class="small muted"> · {{ l.notes }}</span></span><span v-if="l.quality" class="chip">★ {{ l.quality }}/5</span><b>{{ hm(l.duration_min) }}</b><button class="iconbtn" aria-label="Delete entry" @click="del(l)">✕</button></li></ul></div>
  </div>`,
};

/* ------------------------------------------------------------------ partner store (clearly a mock) */
const PartnerView = {
  setup() {
    const p = ref(null), copied = ref(false);
    onMounted(async () => { p.value = await api('/partner'); });
    const colors = ['#2b3a67', '#3b2a4a', '#1f4a45', '#4a3a1f', '#4a2a2a', '#25384a'];
    async function copy() { try { await navigator.clipboard.writeText(p.value.promo_code); copied.value = true; setTimeout(() => (copied.value = false), 1600); } catch (_) {} }
    return { p, colors, copy, copied };
  },
  template: `
  <div v-if="p">
    <div class="pagehead"><div><h1>Partner store</h1><div class="muted">Featured brand: {{ p.brand }}</div></div></div>
    
    <div class="banner row wrap between" style="margin-bottom:20px"><div><h2 style="margin:0">Train in your gear</h2><div class="muted">{{ p.promo_text }}</div></div>
      <div class="row"><div class="card" style="padding:10px 16px;border-style:dashed"><div class="small muted">Promo code (demo, not active)</div><b style="font-family:var(--display);font-size:1.5rem;letter-spacing:.08em">{{ p.promo_code }}</b></div><button class="btn ghost" @click="copy">{{ copied ? 'Copied' : 'Copy' }}</button></div></div>
    <div class="grid g3"><div v-for="(x,i) in p.products" :key="x.name" class="card product"><div class="swatch" :style="{background: colors[i%colors.length]}">{{ x.category.toUpperCase() }}</div>
      <div class="row between"><b>{{ x.name }}</b><span class="chip">{{ x.category }}</span></div><div class="muted small">{{ x.desc }}</div><div class="row wrap"><a class="btn sm" :href="x.url" target="_blank" rel="noopener noreferrer" :aria-label="'View '+x.name+' on Gymshark (opens in a new tab)'">View on {{ p.brand }} ↗</a><a v-if="x.browse_url !== x.url" class="btn ghost sm" :href="x.browse_url" target="_blank" rel="noopener noreferrer">{{ x.browse_label }} ↗</a></div></div></div>
    <p class="small muted" style="margin-top:16px">Each button opens the matching page on gymshark.com (seasonal colours can sell out, so the category link is the fallback). Prices and stock are set by Gymshark. FitPulse is a student capstone prototype and is not affiliated with or endorsed by Gymshark; Gymshark is a trademark of its owner.</p>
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
    const KG_PER_LB = 0.45359237;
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
      Object.assign(f, { calorie_target: r.calories, protein_target: r.protein, carb_target: r.carbs, fat_target: r.fat,
        sex: calc.sex, age: Number(calc.age), height_cm: Number(calc.height), weight_kg: Math.round(kg * 10) / 10, activity: calc.activity, diet_goal: calc.goal });
      await save();
    }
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
    return { f, err, save, exportData, del, canInstall, standalone, isIOS, install, calc, result, calcErr, ready, applyTargets, GOALS, ACTS, unit, nf };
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
        <div v-for="n in result.notes" :key="n" class="notice warn small">{{ n }}</div>
        <div class="small muted">Method: {{ result.method }} Protein {{ result.protein_per_kg }} g per kg; fat at least 0.8 g per kg and 25% of calories; carbs fill the rest. These are estimates for healthy adults, not medical advice.</div>
        <div><button class="btn" @click="applyTargets">Use these targets</button></div>
      </div>
    </div>
    <div class="card stack"><h3>Profile &amp; targets</h3>
      <div class="grid g2"><div><label for="st-n">Name</label><input id="st-n" v-model="f.name"></div><div><label>Email</label><input :value="f.email" disabled></div>
        <div><label for="st-c">Daily calorie target (kcal)</label><input id="st-c" type="number" min="800" max="6000" v-model.number="f.calorie_target"></div>
        <div><label for="st-u">Weight unit</label><select id="st-u" v-model="f.weight_unit"><option value="kg">Kilograms (kg)</option><option value="lb">Pounds (lb)</option></select></div>
        <div><label for="st-p">Protein target (g)</label><input id="st-p" type="number" min="10" max="500" inputmode="numeric" v-model.number="f.protein_target" placeholder="optional"></div>
        <div><label for="st-cb">Carbs target (g)</label><input id="st-cb" type="number" min="0" max="1000" inputmode="numeric" v-model.number="f.carb_target" placeholder="optional"></div>
        <div><label for="st-f">Fats target (g)</label><input id="st-f" type="number" min="10" max="400" inputmode="numeric" v-model.number="f.fat_target" placeholder="optional"></div>
        <div><label for="st-g">Weekly workout goal (sessions)</label><input id="st-g" type="number" min="1" max="14" v-model.number="f.weekly_goal"></div>
        <div><label for="st-s">Sleep goal (hours)</label><input id="st-s" type="number" min="3" max="14" step="0.5" v-model.number="f.sleep_target_h"></div></div>
      <div class="small muted">Targets are personal preferences only. FitPulse doesn't give medical advice; talk to a professional for health decisions. Changing the weight unit doesn't convert past entries.</div>
      <div><button class="btn" @click="save">Save changes</button></div></div>
    <div class="card stack" v-if="!standalone"><h3>Use FitPulse on your phone</h3>
      <p class="muted" style="margin:0">Install it like an app: home-screen icon, full-screen, no browser bar.</p>
      <div v-if="canInstall"><button class="btn" @click="install">Install FitPulse</button></div>
      <ol v-else-if="isIOS" class="small muted" style="margin:0;padding-left:18px"><li>Open this page in <b>Safari</b></li><li>Tap the <b>Share</b> button</li><li>Choose <b>Add to Home Screen</b></li></ol>
      <ol v-else class="small muted" style="margin:0;padding-left:18px"><li>Open the browser menu (⋮)</li><li>Tap <b>Install app</b> or <b>Add to Home screen</b></li></ol>
      <div class="small muted">Workout, food and sleep data is saved to your account online, so you'll see the same data on your phone and laptop. An internet connection is needed to load and save it.</div></div>
    <div class="card stack"><h3>Your data</h3><p class="muted" style="margin:0">FitPulse stores your account, workouts, routines, food entries, custom foods and sleep logs, and nothing else. You control it.</p>
      <div class="row wrap"><button class="btn ghost" @click="exportData">Download my data (JSON)</button><button class="btn danger" @click="del">Delete my account &amp; data</button></div></div>
  </div>`,
};

/* ------------------------------------------------------------------ app shell */
const App = {
  components: { AuthView, DashboardView, WorkoutsView, NutritionView, SleepView, PartnerView, SettingsView },
  setup() {
    const pages = [['dashboard', 'Dashboard', '📊'], ['workouts', 'Workouts', '🏋️'], ['nutrition', 'Nutrition', '🥗'], ['sleep', 'Sleep', '😴'], ['partner', 'Partner', '🛍️'], ['settings', 'Settings', '⚙️']];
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
      <nav class="nav" aria-label="Main"><button v-for="p in pages" :key="p[0]" :class="{on:page===p[0]}" :aria-current="page===p[0] ? 'page' : null" @click="page=p[0]"><span aria-hidden="true">{{ p[2] }}</span>{{ p[1] }}</button></nav>
      <div class="small muted" style="padding:0 10px 8px">{{ state.user.email }}</div><button class="btn ghost sm" @click="logout">Log out</button></aside>
    <main class="main">
      <DashboardView v-if="page==='dashboard'" :key="'d'+state.user.weight_unit" @go="p => page=p"/>
      <WorkoutsView v-else-if="page==='workouts'"/><NutritionView v-else-if="page==='nutrition'"/><SleepView v-else-if="page==='sleep'"/><PartnerView v-else-if="page==='partner'"/><SettingsView v-else/>
    </main>
    <nav class="tabbar" aria-label="Main (mobile)"><button v-for="p in pages" :key="p[0]" :class="{on:page===p[0]}" @click="page=p[0]"><span aria-hidden="true">{{ p[2] }}</span>{{ p[1] }}</button></nav>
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

createApp(App).mount('#app');
