const app = document.getElementById("app");
const cookEl = document.getElementById("cook");

// ======= STORAGE =========== //
const store = {
  get(key, fallback) {
    try {
      const value = localStorage.getItem(`ricetta:${key}`);
      return value ? JSON.parse(value) : fallback;
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(`ricetta:${key}`, JSON.stringify(value));
    } catch {}
  },
};

// ======= HELPERS =========== //
const dayKey = (d = new Date()) => new Date(d).toLocaleDateString("en-CA");
const todayKey = () => dayKey();
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

// Small seeded random so suggestions stay put until you ask for others
function seeded(seed) {
  let h = 2166136261;
  for (const c of seed) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return ((h ^= h >>> 16) >>> 0) / 4294967296;
  };
}

function pickFrom(list, rand, count = 1) {
  const pool = [...list];
  const picks = [];
  while (picks.length < count && pool.length) {
    picks.push(pool.splice(Math.floor(rand() * pool.length), 1)[0]);
  }
  return picks;
}

const minutes = (m) => (m >= 60 ? `${Math.floor(m / 60)} hr${m % 60 ? ` ${m % 60} min` : ""}` : `${m} min`);
const clock = (s) => `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
const avg = (nums) => (nums.length ? Math.round(nums.reduce((a, b) => a + b, 0) / nums.length) : null);
const byId = (id) => MEALS.find((m) => m.id === id);
const fromPlan = (m) => m.slot !== "extra";
const planPill = (m) => (fromPlan(m) ? `<span class="pill blue">From your plan</span>` : `<span class="pill sun">Something new</span>`);

function greeting() {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}

function toast(message) {
  document.querySelector(".toast")?.remove();
  const el = document.createElement("div");
  el.className = "toast";
  el.textContent = message;
  document.body.append(el);
  setTimeout(() => el.remove(), 2200);
}

// Uses the phone's share sheet (WhatsApp, Notes…) when available, otherwise copies
async function shareText(title, text) {
  if (navigator.share) {
    try {
      return await navigator.share({ title, text });
    } catch (e) {
      if (e.name === "AbortError") return;
    }
  }
  try {
    await navigator.clipboard.writeText(text);
    toast("Copied to clipboard");
  } catch {
    toast("Couldn't copy — try again");
  }
}

// ======= READINGS =========== //
const readings = () => store.get("readings", []);
const todaysReading = () => readings().find((r) => dayKey(r.at) === todayKey());

// date/time are only set when logging a reading taken on an earlier day.
// Returns the saved reading, or an error message.
function saveReading({ sys, dia, hr, date, time }) {
  let at = new Date();
  if (date && date !== todayKey()) at = new Date(`${date}T${time || "12:00"}`);
  else if (time) at = new Date(`${todayKey()}T${time}`);

  const reading = {
    sys: Number(sys) || null,
    dia: Number(dia) || null,
    hr: Number(hr) || null,
    at: at.toISOString(),
  };
  if (!(reading.sys && reading.dia) && !reading.hr) return "Enter both BP numbers, or your heart rate";
  if (isNaN(at) || at > new Date()) return "That date and time hasn't happened yet";

  // Kept newest first, so a backdated reading slots into the right place
  const all = [reading, ...readings()].sort((a, b) => new Date(b.at) - new Date(a.at));
  store.set("readings", all.slice(0, 500));
  return reading;
}

function removeReading(at) {
  store.set("readings", readings().filter((r) => r.at !== at));
}

// BP categories follow AHA guidelines.
// level drives suggestions: normal → anything, elevated → lighter, high → lightest
function assess(r) {
  const a = { level: "normal", label: "Logged", tone: "ok", notes: [] };

  if (r.sys && r.dia) {
    if (r.sys >= 180 || r.dia >= 120) Object.assign(a, { level: "high", label: "Very high", tone: "clay", crisis: true });
    else if (r.sys >= 140 || r.dia >= 90) Object.assign(a, { level: "high", label: "Stage 2", tone: "clay" });
    else if (r.sys >= 130 || r.dia >= 80) Object.assign(a, { level: "elevated", label: "Stage 1", tone: "sun" });
    else if (r.sys >= 120) Object.assign(a, { level: "elevated", label: "Elevated", tone: "sun" });
    else Object.assign(a, { label: "Normal", tone: "ok" });
  }

  if (r.hr > 100) {
    a.notes.push("Your heart rate is over 100 bpm. If you're resting, sit quietly, drink some water and recheck in 15 minutes. If it stays high, talk to your doctor.");
    if (a.level === "normal") Object.assign(a, { level: "elevated", tone: "sun" });
  } else if (r.hr >= 90) {
    a.notes.push("Your resting heart rate is on the high side. Walking, good sleep and less caffeine help bring it down over time.");
    if (a.level === "normal") Object.assign(a, { level: "elevated", tone: "sun" });
  }

  a.why = {
    normal: "Nice — you're in a healthy range. Any recipe works today, from your plan or something new.",
    elevated: "A little high today. Suggestions are lower in oil and rich in potassium and fibre. Keep salt out completely.",
    high: "High today. Suggestions are the lightest options — steamed, grilled or broth-based, with lots of greens. Drink plenty of water, skip caffeine, and recheck later.",
  }[a.level];

  return a;
}

// ======= TODAY'S SUGGESTION =========== //
// Stored per day: which meal of the day you're cooking, how many times you asked
// for other ideas, and which suggestion you picked.
const defaultTime = () => (new Date().getHours() < 15 ? "meal1" : "meal2");

function cookingPlan() {
  return { time: defaultTime(), offset: 0, chosen: null, ...store.get(`plan:${todayKey()}`, {}) };
}

function setPlan(patch) {
  store.set(`plan:${todayKey()}`, { ...cookingPlan(), ...patch });
  render();
}

function suggestions(reading) {
  const plan = cookingPlan();
  const level = assess(reading).level;
  const pool = MEALS.filter((m) => m.times.includes(plan.time) && m.fit.includes(level));
  const picks = pickFrom(pool, seeded(`${todayKey()}-${plan.time}-${plan.offset}-${reading.at}`), 3);
  const chosen = pool.find((m) => m.id === plan.chosen);
  return chosen ? [chosen, ...picks.filter((m) => m !== chosen)].slice(0, 3) : picks;
}

function snackIdeas(reading) {
  const level = assess(reading).level;
  const rand = seeded(`${todayKey()}-snacks-${reading.at}`);
  if (level === "normal") return pickFrom(SNACKS, rand, 2);
  const first = pickFrom(SNACKS.filter((s) => s.potassium), rand)[0];
  return [first, ...pickFrom(SNACKS.filter((s) => s !== first), rand)];
}

function dailyTip() {
  const tips = [...PRINCIPLES, ...EXTRA_TIPS.map((t) => t.text)];
  return pickFrom(tips, seeded(todayKey()))[0];
}

// ======= HABITS =========== //
const HABITS = [
  { id: "meds", name: "Took my medication", sub: "If you've been prescribed any" },
  { id: "walk", name: "30-minute walk", sub: "Or any movement that raises your heart rate" },
  { id: "salt", name: "No added salt today", sub: "No salt or seasoning cubes added to food" },
];
const WATER_GOAL = 8;

const habitsFor = (key) => store.get("habits", {})[key] || {};

function setHabit(id, value) {
  const all = store.get("habits", {});
  all[todayKey()] = { ...all[todayKey()], [id]: value };
  store.set("habits", all);
  render();
}

const lastSevenDays = () => Array.from({ length: 7 }, (_, i) => dayKey(addDays(new Date(), i - 6)));

function habitsCard() {
  const today = habitsFor(todayKey());
  const week = lastSevenDays();
  const water = today.water || 0;

  return `
    <section>
      <div class="head-row">
        <h2>Today's habits</h2>
        <span class="small">Dots show the last 7 days</span>
      </div>
      <div class="card">
        ${HABITS.map(
          (h) => `
          <div class="habit">
            <button class="habit-check ${today[h.id] ? "on" : ""}" data-action="habit" data-id="${h.id}" aria-label="${h.name}" aria-pressed="${!!today[h.id]}"></button>
            <div class="habit-main">
              <p class="habit-name">${h.name}</p>
              <div class="week-dots">${week.map((d) => `<span class="${habitsFor(d)[h.id] ? "on" : ""}"></span>`).join("")}</div>
            </div>
          </div>`
        ).join("")}
        <div class="habit">
          <div class="habit-main">
            <p class="habit-name">Glasses of water</p>
            <div class="week-dots">${week.map((d) => `<span class="${(habitsFor(d).water || 0) >= WATER_GOAL ? "on" : ""}"></span>`).join("")}</div>
          </div>
          <div class="counter">
            <button data-action="water" data-step="-1" aria-label="One less glass">−</button>
            <b>${water}/${WATER_GOAL}</b>
            <button data-action="water" data-step="1" aria-label="One more glass">+</button>
          </div>
        </div>
      </div>
    </section>`;
}

// ======= VIEWS =========== //
let editingReading = false;

// allowPast adds a fold-out date and time for readings taken on an earlier day
function readingForm(button, { allowPast = false } = {}) {
  return `
    <form class="reading-form">
      <label>Systolic<input name="sys" type="number" inputmode="numeric" placeholder="128" min="60" max="260" /></label>
      <label>Diastolic<input name="dia" type="number" inputmode="numeric" placeholder="84" min="30" max="180" /></label>
      <label>Heart rate<input name="hr" type="number" inputmode="numeric" placeholder="72" min="30" max="220" /></label>
      <button class="btn" type="submit">${button}</button>
      ${
        allowPast
          ? `<details class="past">
               <summary>Logging a reading from an earlier day?</summary>
               <div class="past-fields">
                 <label>Date<input name="date" type="date" max="${todayKey()}" /></label>
                 <label>Time (optional)<input name="time" type="time" /></label>
               </div>
             </details>`
          : ""
      }
    </form>`;
}

function readingSummary(r) {
  const a = assess(r);
  return `
    <div class="reading-result">
      <div class="reading-nums">
        ${r.sys ? `<p class="num">${r.sys}/${r.dia}<small>mmHg</small></p>` : ""}
        ${r.hr ? `<p class="num">${r.hr}<small>bpm</small></p>` : ""}
      </div>
      <span class="pill ${a.tone}">${a.label}</span>
    </div>
    ${
      a.crisis
        ? `<p class="alert">This reading is very high. Rest for 5 minutes and measure again. If it's still 180/120 or above — or you have chest pain, shortness of breath, vision changes or a severe headache — get emergency care now.</p>`
        : ""
    }
    <p class="reading-why">${[a.why, ...a.notes].join(" ")}</p>`;
}

function groceryList(m, { title = true } = {}) {
  const checked = store.get(`checked:${m.id}`, []);
  const left = m.ingredients.length - checked.length;
  return `
    ${title ? `<p class="card-title">Ingredients · tick what you already have</p>` : ""}
    <ul class="checklist ingredients" data-meal="${m.id}">
      ${m.ingredients.map((i, n) => `<li data-i="${n}" class="${checked.includes(n) ? "done" : ""}">${i}</li>`).join("")}
    </ul>
    <div class="grocery-foot">
      <span class="small" data-left="${m.id}">${left ? `${left} item${left === 1 ? "" : "s"} to buy` : "You have everything 🎉"}</span>
      <button class="btn ghost small-btn" data-action="share-list" data-id="${m.id}">Share list</button>
    </div>`;
}

function viewToday() {
  const reading = todaysReading();
  const date = new Date().toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });

  let main;
  if (!reading || editingReading) {
    main = `
      <div class="card reading-card">
        <h2>Cooking today?</h2>
        <p class="small">Log today's reading and you'll get a meal suggestion that suits it, plus a shopping list.</p>
        ${readingForm("Suggest a meal")}
        <p class="browse-link">Just want to cook something? <a class="text-btn" href="#/meals">Browse recipes →</a></p>
      </div>`;
  } else {
    const plan = cookingPlan();
    const [pick, ...others] = suggestions(reading);
    const snacks = snackIdeas(reading);

    main = `
      <div class="card reading-card">
        <div class="head-row" style="margin-bottom:16px">
          <p class="eyebrow" style="margin:0">Today's reading</p>
          <button class="text-btn" data-action="edit-reading">Add another</button>
        </div>
        ${readingSummary(reading)}
      </div>

      <section>
        <div class="head-row">
          <h2>Cook this today</h2>
          <div class="segmented">
            <button data-action="time" data-time="meal1" class="${plan.time === "meal1" ? "active" : ""}">Midday</button>
            <button data-action="time" data-time="meal2" class="${plan.time === "meal2" ? "active" : ""}">Evening</button>
          </div>
        </div>

        <div class="card suggestion">
          <p class="eyebrow">${pick.local}</p>
          <p class="name">${pick.name}</p>
          <p class="summary">${pick.summary}</p>
          <div class="meta">
            <span class="pill">${minutes(pick.prep + pick.cook)}</span>
            <span class="pill">Serves ${pick.servings}</span>
            <span class="pill">~${pick.kcal} kcal</span>
            <span class="pill">${fromPlan(pick) ? "From your plan" : "Something new"}</span>
          </div>
          <div class="btn-row">
            <button class="btn" data-action="cook" data-id="${pick.id}">▶ Start cooking</button>
            <a class="btn ghost" href="#/meal/${pick.id}">View recipe</a>
          </div>
        </div>

        ${
          others.length
            ? `<div class="alternatives">
                 <div class="head-row" style="margin-bottom:10px">
                   <p class="small">Not feeling it? Try one of these</p>
                   <button class="text-btn" data-action="more-ideas">↻ Other ideas</button>
                 </div>
                 <div class="list">
                   ${others
                     .map(
                       (m) => `
                     <button class="card row" data-action="choose" data-id="${m.id}">
                       <div class="row-main">
                         <p class="row-name">${m.name}</p>
                         <p class="row-sub">${minutes(m.prep + m.cook)} · ${fromPlan(m) ? "From your plan" : "Something new"}</p>
                       </div>
                       <span class="text-btn">Choose</span>
                     </button>`
                     )
                     .join("")}
                 </div>
               </div>`
            : ""
        }
      </section>

      <section>
        <h2>Shopping list</h2>
        <p class="group-desc">For ${pick.name.toLowerCase()} · serves ${pick.servings}</p>
        <div class="card">${groceryList(pick)}</div>
      </section>

      <section>
        <h2>Snack ideas</h2>
        <div class="snack-grid">
          ${snacks.map((s) => `<div class="card snack"><p class="snack-name">${s.name}</p><p class="snack-note">${s.note}</p></div>`).join("")}
        </div>
      </section>`;
  }

  return `
    <p class="eyebrow">${date}</p>
    <h1>${greeting()}</h1>
    <p class="lede">Eat well, keep the salt low, and keep track of how you're doing.</p>

    ${main}
    ${habitsCard()}

    <section class="reminder">
      <p class="eyebrow">Today's reminder</p>
      <p>${dailyTip()}</p>
    </section>
  `;
}

const groups = [
  { key: "meal1", title: "Meal 1", desc: "Midday. Larger, more filling." },
  { key: "meal2", title: "Meal 2", desc: "Evening. Lighter, more vegetables." },
  { key: "extra", title: "Something new", desc: "Local dishes outside your plan that follow the same rules." },
  { key: "snacks", title: "Snacks", desc: "1–2 a day. Keep them light." },
];

let mealFilter = "all";

function viewMeals() {
  const visible = groups.filter((g) => mealFilter === "all" || g.key === mealFilter);

  return `
    <p class="eyebrow">${MEALS.length} recipes · ${SNACKS.length} snacks</p>
    <h1>Recipes</h1>
    <p class="lede">Pick anything you like. Every recipe is low in sodium, high in potassium and fibre, and written step by step.</p>

    <div class="filters">
      ${[{ key: "all", title: "All" }, ...groups]
        .map((g) => `<button data-filter="${g.key}" class="${mealFilter === g.key ? "active" : ""}">${g.title}</button>`)
        .join("")}
    </div>

    ${visible
      .map((g) => {
        const rows =
          g.key === "snacks"
            ? SNACKS.map(
                (s) => `
              <div class="card row">
                <div class="row-main">
                  <p class="row-name">${s.name}</p>
                  <p class="row-sub">${s.note}</p>
                </div>
              </div>`
              ).join("")
            : MEALS.filter((m) => m.slot === g.key)
                .map(
                  (m) => `
              <a class="card row" href="#/meal/${m.id}">
                <div class="row-main">
                  <p class="row-name">${m.name}</p>
                  <p class="row-sub">${m.local} · ${m.difficulty}</p>
                </div>
                <span class="row-time">${minutes(m.prep + m.cook)}</span>
              </a>`
                )
                .join("");
        return `
          <section>
            <h2>${g.title}</h2>
            <p class="group-desc">${g.desc}</p>
            <div class="list">${rows}</div>
          </section>`;
      })
      .join("")}
  `;
}

function viewMeal(id) {
  const m = byId(id);
  if (!m) return viewNotFound();

  return `
    <a href="#/meals" class="text-btn back">← All recipes</a>

    <div class="hero">
      <p class="eyebrow">${fromPlan(m) ? (m.slot === "meal1" ? "Meal 1 · Midday" : "Meal 2 · Evening") : "Something new"} · ${m.local}</p>
      <h1>${m.name}</h1>
      <p class="lede">${m.summary}</p>
      <div class="pills">
        <span class="pill">${m.difficulty}</span>
        <span class="pill">Low sodium</span>
        ${m.highlights.map((h) => `<span class="pill">${h}</span>`).join("")}
      </div>
    </div>

    <div class="stats">
      <div class="card stat"><p class="stat-label">Prep</p><p class="stat-value">${minutes(m.prep)}</p></div>
      <div class="card stat"><p class="stat-label">Cook</p><p class="stat-value">${minutes(m.cook)}</p></div>
      <div class="card stat"><p class="stat-label">Serves</p><p class="stat-value">${m.servings}</p></div>
      <div class="card stat"><p class="stat-label">Per serving</p><p class="stat-value">~${m.kcal} kcal</p></div>
    </div>

    ${m.before ? `<p class="before"><b>Before you start</b> ${m.before}</p>` : ""}

    <div class="start-row">
      <button class="btn" data-action="cook" data-id="${m.id}">▶ Start cooking</button>
      <span class="small">One step at a time, with timers. Your screen stays on.</span>
    </div>

    <div class="two-col">
      <div class="card">${groceryList(m)}</div>
      <div class="card">
        <p class="card-title">You'll need</p>
        <ul class="equipment">${m.equipment.map((e) => `<li>${e}</li>`).join("")}</ul>
      </div>
    </div>

    <h2>Method</h2>
    <ol class="steps">
      ${m.steps
        .map(
          (s, n) => `
        <li class="step">
          <span class="step-num">${n + 1}</span>
          <div class="card">
            <div class="step-head">
              <span class="step-title">${s.title}</span>
              ${s.time ? `<span class="pill">${minutes(s.time)}</span>` : ""}
            </div>
            <p class="step-text">${s.text}</p>
            ${s.cue ? `<p class="cue"><b>Look for:</b> ${s.cue}</p>` : ""}
          </div>
        </li>`
        )
        .join("")}
    </ol>

    ${
      m.tips.length
        ? `<h2>Good to know</h2>
           <ul class="notes">${m.tips.map((t) => `<li>${t}</li>`).join("")}</ul>`
        : ""
    }
  `;
}

// ======= WEEKLY CHART =========== //
let chartWeek = 0; // 0 = last 7 days, 1 = the 7 before that…
let chartMetric = "bp";

// Rolling weeks ending today, so the chart is never mostly empty on a Monday
function weekDays(offset) {
  const end = addDays(new Date(), -offset * 7);
  return Array.from({ length: 7 }, (_, i) => addDays(end, i - 6));
}

function summarise(list) {
  const bp = list.filter((r) => r.sys && r.dia);
  return {
    sys: avg(bp.map((r) => r.sys)),
    dia: avg(bp.map((r) => r.dia)),
    hr: avg(list.filter((r) => r.hr).map((r) => r.hr)),
    count: list.length,
  };
}

function weekSummary(offset) {
  const keys = weekDays(offset).map((d) => dayKey(d));
  return summarise(readings().filter((r) => keys.includes(dayKey(r.at))));
}

function viewChart() {
  const days = weekDays(chartWeek);
  const all = readings();
  const perDay = days.map((d) => summarise(all.filter((r) => dayKey(r.at) === dayKey(d))));
  const week = weekSummary(chartWeek);
  const prev = weekSummary(chartWeek + 1);
  const fmt = (d) => d.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  const label = chartWeek === 0 ? "Last 7 days" : `${fmt(days[0])} – ${fmt(days[6])}`;

  const isBp = chartMetric === "bp";
  const series = isBp
    ? [
        { key: "sys", name: "Systolic", color: "var(--series-1)" },
        { key: "dia", name: "Diastolic", color: "var(--series-2)" },
      ]
    : [{ key: "hr", name: "Heart rate", color: "var(--series-1)" }];
  const peak = Math.max(0, ...perDay.flatMap((d) => series.map((s) => d[s.key] || 0)));
  const step = isBp ? 40 : 30;
  const max = Math.max(isBp ? 160 : 120, Math.ceil(peak / step) * step);
  const ticks = Array.from({ length: max / step + 1 }, (_, i) => i * step);
  const refs = isBp ? [{ v: 130, t: "130" }, { v: 80, t: "80" }] : [{ v: 100, t: "100" }];
  const y = (v) => `${(v / max) * 100}%`;

  const change = (now, before, unit) => {
    if (now == null || before == null) return "";
    const diff = now - before;
    if (diff === 0) return `<p class="stat-sub">Same as the previous 7 days</p>`;
    return `<p class="stat-sub">${diff < 0 ? "↓" : "↑"} ${Math.abs(diff)} ${unit} vs previous 7 days</p>`;
  };

  const todayIdx = days.findIndex((d) => dayKey(d) === todayKey());

  return `
    <section>
      <div class="head-row">
        <h2>Your week</h2>
        <div class="week-nav">
          <button data-action="week" data-step="1" aria-label="Previous week">‹</button>
          <span>${label}</span>
          <button data-action="week" data-step="-1" aria-label="Next week" ${chartWeek === 0 ? "disabled" : ""}>›</button>
        </div>
      </div>

      <div class="week-stats">
        <div class="card stat">
          <p class="stat-label">Avg blood pressure</p>
          <p class="stat-value">${week.sys ? `${week.sys}/${week.dia}` : "—"}</p>
          ${change(week.sys, prev.sys, "systolic")}
        </div>
        <div class="card stat">
          <p class="stat-label">Avg heart rate</p>
          <p class="stat-value">${week.hr ? `${week.hr} bpm` : "—"}</p>
          ${change(week.hr, prev.hr, "bpm")}
        </div>
        <div class="card stat">
          <p class="stat-label">Readings</p>
          <p class="stat-value">${week.count}</p>
          <p class="stat-sub">${perDay.filter((d) => d.count).length} of 7 days</p>
        </div>
      </div>

      <div class="card chart-card">
        <div class="chart-head">
          <div class="segmented">
            <button data-action="metric" data-metric="bp" class="${isBp ? "active" : ""}">Blood pressure</button>
            <button data-action="metric" data-metric="hr" class="${!isBp ? "active" : ""}">Heart rate</button>
          </div>
          ${
            isBp
              ? `<div class="legend-row">${series.map((s) => `<span><i style="--s:${s.color}"></i>${s.name}</span>`).join("")}</div>`
              : `<span class="small">Daily average, bpm</span>`
          }
        </div>

        <div class="chart">
          <div class="y-axis">${ticks.map((t) => `<span style="bottom:${y(t)}">${t}</span>`).join("")}</div>
          <div class="plot">
            ${ticks.slice(1).map((t) => `<div class="gridline" style="bottom:${y(t)}"></div>`).join("")}
            ${refs.map((r) => `<div class="refline" style="bottom:${y(r.v)}"><span>${r.t}</span></div>`).join("")}
            <div class="bars">
              ${perDay
                .map((d, i) => {
                  const has = series.some((s) => d[s.key]);
                  if (!has) return `<div class="day empty"></div>`;
                  return `
                    <div class="day" tabindex="0">
                      ${series.map((s) => (d[s.key] ? `<div class="bar" style="--s:${s.color};height:${y(d[s.key])}"></div>` : "")).join("")}
                      <div class="tooltip">
                        <b>${days[i].toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "short" })}</b>
                        ${series.map((s) => (d[s.key] ? `<div><i style="--s:${s.color}"></i>${s.name} ${d[s.key]}</div>` : "")).join("")}
                        ${d.count > 1 ? `<div style="opacity:.7">Average of ${d.count} readings</div>` : ""}
                      </div>
                    </div>`;
                })
                .join("")}
            </div>
          </div>
          <div class="x-axis">
            ${days.map((d, i) => `<span class="${i === todayIdx ? "today" : ""}">${d.toLocaleDateString("en-GB", { weekday: "short" })}</span>`).join("")}
          </div>
        </div>
        ${week.count ? "" : `<p class="chart-empty">No readings in these 7 days.</p>`}
      </div>
      <p class="small" style="margin-top:12px">Dashed lines mark the Stage 1 thresholds${isBp ? " (130 systolic, 80 diastolic)" : " (100 bpm resting)"}. Tap a day for its numbers.</p>
    </section>`;
}

let historyPage = 0; // 0 = last 7 days, 1 = the 7 before that…

function viewReadings() {
  const history = readings();
  const today = todaysReading();

  // History shows one 7-day window at a time
  const days = weekDays(historyPage);
  const start = days[0];
  const end = addDays(days[6], 1);
  const page = history.filter((r) => new Date(r.at) >= start && new Date(r.at) < end);
  const hasOlder = history.some((r) => new Date(r.at) < start);
  const fmt = (d) => d.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  const pageLabel = historyPage === 0 ? "Last 7 days" : `${fmt(days[0])} – ${fmt(days[6])}`;
  const when = (at) =>
    new Date(at).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

  return `
    <p class="eyebrow">Your numbers</p>
    <h1>Readings</h1>
    <p class="lede">Log your blood pressure and heart rate, and watch how your week is going.</p>

    <div class="card reading-card">
      <h2>${today ? "Add another reading" : "Log today's reading"}</h2>
      <p class="small">Sit for 5 minutes first, feet flat, arm resting at heart level.</p>
      ${readingForm("Save", { allowPast: true })}
    </div>

    ${viewChart()}

    ${
      history.length
        ? `<section>
             <div class="head-row">
               <h2>History</h2>
               <div class="btn-row">
                 <button class="btn ghost small-btn" data-action="share-doctor">Share with doctor</button>
                 <button class="btn ghost small-btn" data-action="csv">Download CSV</button>
               </div>
             </div>
             <div class="pager">
               <button data-action="history" data-step="1" aria-label="Older readings" ${hasOlder ? "" : "disabled"}>‹ Older</button>
               <span>${pageLabel}</span>
               <button data-action="history" data-step="-1" aria-label="Newer readings" ${historyPage === 0 ? "disabled" : ""}>Newer ›</button>
             </div>
             ${page.length ? "" : `<p class="chart-empty">No readings in these 7 days.</p>`}
             <div class="list">
               ${page
                 .map((r) => {
                   const a = assess(r);
                   return `
                   <div class="card row">
                     <span class="dot ${a.tone}"></span>
                     <div class="row-main">
                       <p class="row-name">${r.sys ? `${r.sys}/${r.dia}` : "—"}${r.hr ? ` · ${r.hr} bpm` : ""}</p>
                       <p class="row-sub">${when(r.at)} · ${a.label}</p>
                     </div>
                     <button class="text-btn" data-action="remove-reading" data-at="${r.at}" aria-label="Remove reading">Remove</button>
                   </div>`;
                 })
                 .join("")}
             </div>
           </section>`
        : ""
    }

    <section>
      <h2>What the numbers mean</h2>
      <div class="legend">
        <div class="card"><p class="legend-range"><span class="dot ok"></span>Normal</p><p class="small">Below 120 / 80</p></div>
        <div class="card"><p class="legend-range"><span class="dot sun"></span>Elevated</p><p class="small">120–129 / below 80</p></div>
        <div class="card"><p class="legend-range"><span class="dot sun"></span>Stage 1</p><p class="small">130–139 / 80–89</p></div>
        <div class="card"><p class="legend-range"><span class="dot clay"></span>Stage 2</p><p class="small">140+ / 90+</p></div>
      </div>
      <p class="small" style="margin-top:16px">A resting heart rate of 60–100 bpm is typical; lower within that range is usually better.</p>
    </section>
  `;
}

// ======= EXPORT =========== //
function shareWithDoctor() {
  const since = addDays(new Date(), -30);
  const recent = readings().filter((r) => new Date(r.at) >= since);
  const s = summarise(recent);
  const lines = recent.map((r) => {
    const d = new Date(r.at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
    return `${d} — ${r.sys ? `${r.sys}/${r.dia} mmHg` : "no BP"}${r.hr ? `, ${r.hr} bpm` : ""}`;
  });
  const text = [
    "Blood pressure log — last 30 days",
    `Average: ${s.sys ? `${s.sys}/${s.dia} mmHg` : "—"}${s.hr ? `, heart rate ${s.hr} bpm` : ""} (${s.count} readings)`,
    "",
    ...lines,
  ].join("\n");
  shareText("Blood pressure log", text);
}

function downloadCsv() {
  const rows = [["date", "time", "systolic", "diastolic", "heart_rate", "category"]];
  readings().forEach((r) => {
    const d = new Date(r.at);
    rows.push([dayKey(d), d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }), r.sys ?? "", r.dia ?? "", r.hr ?? "", assess(r).label]);
  });
  const blob = new Blob([rows.map((r) => r.join(",")).join("\n")], { type: "text/csv" });
  const link = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: `bp-readings-${todayKey()}.csv` });
  link.click();
  URL.revokeObjectURL(link.href);
}

function shareGroceries(id) {
  const m = byId(id);
  const checked = store.get(`checked:${m.id}`, []);
  const toBuy = m.ingredients.filter((_, i) => !checked.includes(i));
  if (!toBuy.length) return toast("You already have everything");
  shareText(`Shopping: ${m.name}`, [`Shopping list — ${m.name}`, ...toBuy.map((i) => `• ${i}`)].join("\n"));
}

function viewTips() {
  return `
    <p class="eyebrow">How to eat for your blood pressure</p>
    <h1>Tips</h1>
    <p class="lede">Small daily choices add up. Stay consistent.</p>

    <section>
      <h2>Your day</h2>
      <div class="structure">
        ${DAILY_STRUCTURE.map(
          (d) => `
          <div class="card">
            <p class="when">${d.when}</p>
            <p class="label">${d.label}</p>
            <p class="note">${d.note}</p>
          </div>`
        ).join("")}
      </div>
    </section>

    <section>
      <h2>Guiding principles</h2>
      <ul class="tip-list bullet-list">${PRINCIPLES.map((p) => `<li class="card">${p}</li>`).join("")}</ul>
    </section>

    <section>
      <h2>Beyond the plate</h2>
      <ul class="tip-list">
        ${EXTRA_TIPS.map((t) => `<li class="card"><p class="tip-title">${t.title}</p>${t.text}</li>`).join("")}
      </ul>
    </section>

    <section>
      <h2>Meal prep</h2>
      <ul class="tip-list bullet-list">${PREP_TIPS.map((p) => `<li class="card">${p}</li>`).join("")}</ul>
    </section>

    <section>
      <h2>Shopping list</h2>
      <dl class="shop">
        ${SHOPPING.map((s) => `<div class="card"><dt class="card-title">${s.group}</dt><dd>${s.items}</dd></div>`).join("")}
      </dl>
    </section>

    <section class="reminder">
      <p class="eyebrow">Remember</p>
      <p>Lower sodium, more potassium and fibre, gentler cooking. Track your readings, stay active, manage stress, and work with your doctor — especially if you take medication.</p>
    </section>
  `;
}

function viewNotFound() {
  return `
    <h1>Not found</h1>
    <p class="lede">That page doesn't exist.</p>
    <a class="text-btn" href="#/">Back to today</a>
  `;
}

// ======= COOK MODE =========== //
const cook = { meal: null, i: 0, timers: {}, showIngredients: false, wake: null, audio: null, tick: null };

async function openCook(id) {
  cook.meal = byId(id);
  cook.i = 0;
  cook.timers = {};
  cook.showIngredients = false;
  cookEl.hidden = false;
  document.body.style.overflow = "hidden";
  try {
    cook.wake = await navigator.wakeLock?.request("screen");
  } catch {}
  renderCook();
}

function closeCook() {
  cookEl.hidden = true;
  document.body.style.overflow = "";
  clearInterval(cook.tick);
  cook.tick = null;
  cook.timers = {};
  cook.wake?.release?.().catch(() => {});
  cook.wake = null;
}

const timerLeft = (t) => (t.running ? Math.max(0, Math.round((t.end - Date.now()) / 1000)) : t.left);

function beep() {
  try {
    const ctx = cook.audio;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = 880;
    gain.gain.setValueAtTime(0.25, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.4);
    osc.connect(gain).connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.4);
  } catch {}
}

function tickTimers() {
  let active = false;
  for (const [i, t] of Object.entries(cook.timers)) {
    if (t.running && timerLeft(t) === 0) {
      t.running = false;
      t.left = 0;
      t.ringing = true;
      navigator.vibrate?.([300, 150, 300]);
    }
    if (t.ringing) beep();
    if (t.running || t.ringing) active = true;

    cookEl.querySelectorAll(`[data-timer="${i}"]`).forEach((el) => (el.textContent = clock(timerLeft(t))));
  }
  if (!active) {
    clearInterval(cook.tick);
    cook.tick = null;
  }
}

function timerAction(action) {
  const step = cook.meal.steps[cook.i];
  const t = (cook.timers[cook.i] ||= { left: step.time * 60, running: false });

  if (action === "start") {
    try {
      cook.audio ||= new (window.AudioContext || window.webkitAudioContext)();
    } catch {}
    t.end = Date.now() + t.left * 1000;
    t.running = true;
  } else if (action === "pause") {
    t.left = timerLeft(t);
    t.running = false;
  } else if (action === "reset" || action === "stop") {
    delete cook.timers[cook.i];
  }

  if (!cook.tick) cook.tick = setInterval(tickTimers, 1000);
  renderCook();
}

function renderCook() {
  const m = cook.meal;
  const step = m.steps[cook.i];
  const last = cook.i === m.steps.length - 1;
  const t = cook.timers[cook.i];
  const checked = store.get(`checked:${m.id}`, []);

  // A timer still running on another step stays visible at the top
  const others = Object.entries(cook.timers)
    .filter(([i, x]) => Number(i) !== cook.i && (x.running || x.ringing))
    .map(([i, x]) => `<button class="pill ${x.ringing ? "clay" : "blue"}" data-cook="goto" data-i="${i}">Step ${Number(i) + 1} · <span data-timer="${i}">${clock(timerLeft(x))}</span></button>`)
    .join("");

  let timer = "";
  if (step.time) {
    const left = t ? timerLeft(t) : step.time * 60;
    const controls = t?.ringing
      ? `<button class="btn" data-cook="timer" data-do="stop">Stop alarm</button>`
      : t?.running
      ? `<button class="btn ghost" data-cook="timer" data-do="pause">Pause</button><button class="text-btn" data-cook="timer" data-do="reset">Reset</button>`
      : `<button class="btn" data-cook="timer" data-do="start">${t ? "Resume" : "Start"} timer</button>${t ? `<button class="text-btn" data-cook="timer" data-do="reset">Reset</button>` : ""}`;
    timer = `
      <div class="timer ${t?.ringing ? "ringing" : ""}">
        <span class="timer-time" data-timer="${cook.i}">${clock(left)}</span>
        ${controls}
      </div>`;
  }

  cookEl.innerHTML = `
    <div class="cook-bar"><span style="width:${((cook.i + 1) / m.steps.length) * 100}%"></span></div>
    <div class="cook-top">
      <button class="text-btn" data-cook="close">✕ Exit</button>
      <div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end">
        ${others}
        <button class="pill" data-cook="ingredients">${cook.showIngredients ? "Hide" : "Show"} ingredients</button>
      </div>
    </div>
    <div class="cook-body">
      <p class="cook-count">${m.name} · Step ${cook.i + 1} of ${m.steps.length}</p>
      <h2 class="cook-title">${step.title}</h2>
      <p class="cook-text">${step.text}</p>
      ${step.cue ? `<p class="cue"><b>Look for:</b> ${step.cue}</p>` : ""}
      ${timer}
      ${
        cook.showIngredients
          ? `<div class="cook-ingredients">
               <p class="card-title">Ingredients</p>
               <ul class="checklist ingredients" data-meal="${m.id}">
                 ${m.ingredients.map((x, n) => `<li data-i="${n}" class="${checked.includes(n) ? "done" : ""}">${x}</li>`).join("")}
               </ul>
             </div>`
          : ""
      }
    </div>
    <div class="cook-nav">
      <button class="btn ghost" data-cook="prev" ${cook.i === 0 ? "disabled style='opacity:.4'" : ""}>← Back</button>
      <button class="btn" data-cook="${last ? "close" : "next"}">${last ? "Done — enjoy!" : "Next step →"}</button>
    </div>
  `;
  cookEl.querySelector(".cook-body").scrollTop = 0;
}

function moveCook(to) {
  cook.i = Math.max(0, Math.min(cook.meal.steps.length - 1, to));
  renderCook();
}

// ======= ROUTER =========== //
function render() {
  const [path] = location.hash.slice(1).split("?");
  const parts = (path || "/").split("/").filter(Boolean);
  const page = parts[0] || "today";

  const views = {
    today: viewToday,
    meals: viewMeals,
    meal: () => viewMeal(parts[1]),
    readings: viewReadings,
    tips: viewTips,
  };

  const scroll = window.scrollY;
  app.innerHTML = (views[page] || viewNotFound)();
  window.scrollTo(0, scroll);

  document.querySelectorAll("[data-nav]").forEach((a) => {
    a.classList.toggle("active", a.dataset.nav === (page === "meal" ? "meals" : page));
  });
  document.title = page === "meal" && byId(parts[1]) ? `${byId(parts[1]).name} · Ricetta` : "Ricetta";
}

// Page changes animate in; re-renders from clicks on the same page don't
function navigate() {
  editingReading = false;
  historyPage = 0;
  if (!cookEl.hidden) closeCook();
  app.style.animation = "none";
  app.offsetHeight;
  app.style.animation = "";
  window.scrollTo(0, 0);
  render();
}

// ======= EVENTS =========== //
function toggleIngredient(item) {
  const id = item.parentElement.dataset.meal;
  const key = `checked:${id}`;
  const i = Number(item.dataset.i);
  const checked = store.get(key, []);
  const next = checked.includes(i) ? checked.filter((n) => n !== i) : [...checked, i];
  store.set(key, next);
  item.classList.toggle("done");

  const left = byId(id).ingredients.length - next.length;
  document.querySelectorAll(`[data-left="${id}"]`).forEach((el) => {
    el.textContent = left ? `${left} item${left === 1 ? "" : "s"} to buy` : "You have everything 🎉";
  });
}

app.addEventListener("click", (e) => {
  const action = e.target.closest("[data-action]");
  if (action) {
    const { action: name, id } = action.dataset;
    const actions = {
      cook: () => openCook(id),
      "edit-reading": () => {
        editingReading = true;
        render();
      },
      "remove-reading": () => {
        removeReading(action.dataset.at);
        render();
      },
      time: () => setPlan({ time: action.dataset.time, chosen: null }),
      choose: () => {
        setPlan({ chosen: id });
        window.scrollTo({ top: document.querySelector(".suggestion").offsetTop - 120, behavior: "smooth" });
      },
      "more-ideas": () => setPlan({ offset: cookingPlan().offset + 1, chosen: null }),
      "share-list": () => shareGroceries(id),
      habit: () => setHabit(id, !habitsFor(todayKey())[id]),
      water: () => setHabit("water", Math.max(0, Math.min(20, (habitsFor(todayKey()).water || 0) + Number(action.dataset.step)))),
      history: () => {
        historyPage = Math.max(0, historyPage + Number(action.dataset.step));
        render();
      },
      week: () => {
        chartWeek = Math.max(0, chartWeek + Number(action.dataset.step));
        render();
      },
      metric: () => {
        chartMetric = action.dataset.metric;
        render();
      },
      "share-doctor": shareWithDoctor,
      csv: downloadCsv,
    };
    return actions[name]?.();
  }

  const filter = e.target.closest("[data-filter]");
  if (filter) {
    mealFilter = filter.dataset.filter;
    return render();
  }

  const item = e.target.closest(".ingredients li");
  if (item) toggleIngredient(item);
});

app.addEventListener("submit", (e) => {
  if (!e.target.classList.contains("reading-form")) return;
  e.preventDefault();
  const saved = saveReading(Object.fromEntries(new FormData(e.target)));
  if (typeof saved === "string") return toast(saved);
  editingReading = false;

  // Jump the history to the 7 days that hold a backdated reading
  const at = new Date(saved.at);
  const daysAgo = Math.round((new Date(todayKey()) - new Date(dayKey(at))) / 86400000);
  historyPage = Math.floor(daysAgo / 7);
  render();
  toast(daysAgo ? `Reading saved for ${at.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })}` : "Reading saved");
});

cookEl.addEventListener("click", (e) => {
  const item = e.target.closest(".ingredients li");
  if (item) return toggleIngredient(item);

  const btn = e.target.closest("[data-cook]");
  if (!btn) return;
  const what = btn.dataset.cook;
  if (what === "close") closeCook();
  if (what === "next") moveCook(cook.i + 1);
  if (what === "prev") moveCook(cook.i - 1);
  if (what === "goto") moveCook(Number(btn.dataset.i));
  if (what === "timer") timerAction(btn.dataset.do);
  if (what === "ingredients") {
    cook.showIngredients = !cook.showIngredients;
    renderCook();
  }
});

document.addEventListener("keydown", (e) => {
  if (cookEl.hidden) return;
  if (e.key === "ArrowRight") moveCook(cook.i + 1);
  if (e.key === "ArrowLeft") moveCook(cook.i - 1);
  if (e.key === "Escape") closeCook();
});

// Wake lock is dropped when the tab is hidden; take it back on return
document.addEventListener("visibilitychange", async () => {
  if (!cookEl.hidden && document.visibilityState === "visible") {
    try {
      cook.wake = await navigator.wakeLock?.request("screen");
    } catch {}
  }
});

window.addEventListener("hashchange", navigate);

render();
