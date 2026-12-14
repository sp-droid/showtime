// WakaTime Wrapped: turns a WakaTime "daily totals" export into a slideshow.
// Everything runs locally; the only network request is html2canvas, loaded on demand for the PNG export.

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const DAY_MS = 86_400_000;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

const ICONS = {
  language: {
    Python: '🐍', JavaScript: '📜', TypeScript: '📘', TSX: '📘', JSX: '📜', Java: '☕', 'C++': '⚙️', C: '🔧', 'C#': '♯',
    Go: '🐹', Rust: '🦀', Ruby: '💎', PHP: '🐘', Swift: '🍎', Kotlin: '🔷', Dart: '🎯', Lua: '🌙', R: '📈', Julia: '🔬',
    HTML: '🏠', CSS: '🎨', SCSS: '🎨', Sass: '🎨', Markdown: '📝', Bash: '💻', Shell: '💻', PowerShell: '💻',
    SQL: '🗄️', YAML: '⚙️', TOML: '⚙️', JSON: '🧾', XML: '🧾', 'WebGPU Shading Language': '🎮', WGSL: '🎮',
    GLSL: '🎮', HLSL: '🎮', Zig: '⚡', Nim: '👑', TeX: '📐', BibTeX: '📚', CMake: '🧱', Makefile: '🧱', MATLAB: '📈', Groovy: '🎷', Batchfile: '🦇', 'Objective-C': '🍏', Vue: '💚', Svelte: '🧡', Astro: '🚀', Docker: '🐋', Dockerfile: '🐋', 'Jupyter': '📓',
  },
  editor: {
    'VS Code': '🔷', 'Visual Studio': '🟣', 'IntelliJ IDEA': '🔴', PyCharm: '🟢', WebStorm: '🟡', PhpStorm: '🟠',
    GoLand: '🔵', CLion: '⚫', Rider: '🟤', 'Android Studio': '🤖', Xcode: '🍎', Vim: '🟩', Neovim: '🟩',
    'Sublime Text': '🟧', Notepad: '📝', 'Notepad++': '🟢', Eclipse: '🔵', Zed: '⚡', Emacs: '🟣', Cursor: '🖱️',
    Windsurf: '🏄', 'Claude Code': '✳️', 'Codex Vscode': '🧠', 'Codex Exec': '🧠', 'Copilot CLI': '🤖', 'Opencode Cli': '🤖', Chrome: '🌐', Firefox: '🦊', Terminal: '⌨️',
  },
  os: { Windows: '🪟', Mac: '🍎', macOS: '🍎', Linux: '🐧', 'Chrome OS': '🌐', ChromeOS: '🌐', Android: '🤖', iOS: '📱' },
};
const iconFor = (kind, name) => ICONS[kind][name] ?? (kind === 'os' ? '🖥️' : '💻');

// ============================================
// Utilities
// ============================================
const escapeHtml = (value) =>
  String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** Parse "YYYY-MM-DD" as a *local* calendar date (new Date(str) would parse it as UTC midnight). */
function parseDay(str) {
  const [y, m, d] = str.slice(0, 10).split('-').map(Number);
  return new Date(y, m - 1, d);
}
const dayKey = (date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
/** Whole days between two local dates, immune to DST shifts. */
const daysBetween = (a, b) => Math.round((b - a) / DAY_MS);

const fmtHours = (seconds, digits = 1) => (seconds / 3600).toLocaleString('en-US', { maximumFractionDigits: digits, minimumFractionDigits: digits });
const fmtDate = (date, opts = { month: 'short', day: 'numeric' }) => date.toLocaleDateString('en-US', opts);
const plural = (n, word, many = `${word}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? word : many}`;

function pick(thresholds, value) {
  return thresholds.find(([min]) => value > min)?.[1] ?? thresholds.at(-1)[1];
}

// ============================================
// Parsing & statistics
// ============================================
function parseWakaTimeJSON(json) {
  if (!json || !Array.isArray(json.days)) {
    if (Array.isArray(json?.heartbeats) || Array.isArray(json?.data)) {
      throw new Error('This looks like a heartbeats export. Please export "Daily totals" instead.');
    }
    throw new Error("This doesn't look like a WakaTime daily-totals export (no \"days\" list found).");
  }

  const days = json.days
    .filter((d) => typeof d?.date === 'string' && /^\d{4}-\d{2}-\d{2}/.test(d.date))
    .map((d) => ({
      date: d.date.slice(0, 10),
      seconds: d.grand_total?.total_seconds ?? 0,
      languages: d.languages ?? [],
      projects: d.projects ?? [],
      editors: d.editors ?? [],
      operating_systems: d.operating_systems ?? [],
      categories: d.categories ?? [],
      ai: {
        additions: d.grand_total?.ai_additions ?? 0,
        humanAdditions: d.grand_total?.human_additions ?? 0,
        sessions: d.grand_total?.ai_sessions ?? 0,
        prompts: d.grand_total?.ai_prompt_events_total ?? 0,
        models: d.grand_total?.ai_model_breakdown ?? [],
      },
    }))
    .sort((a, b) => a.date.localeCompare(b.date));

  if (!days.some((d) => d.seconds > 0)) throw new Error('The file has no recorded coding time.');
  return { days, user: json.user ?? {} };
}

// WakaTime buckets time it can't attribute under these names; they still count in totals, not in rankings.
const isPlaceholder = (name) => /^unknown\b/i.test(name) || name === 'Other';
// Not programming languages, so they don't count toward the polyglot score.
const NON_LANGUAGES = new Set(['Text', 'Image (svg)', 'CSV', 'Git', 'Git Config', 'SSH Config', 'Properties', 'Java Properties', 'JSON with Comments']);

/** Sum seconds per name across all days for one breakdown (languages, editors...). */
function rank(days, field, totalSeconds, getSeconds = (item) => item.total_seconds) {
  const totals = new Map();
  for (const day of days) {
    for (const item of day[field]) {
      if (!item?.name || isPlaceholder(item.name)) continue;
      totals.set(item.name, (totals.get(item.name) ?? 0) + (getSeconds(item) || 0));
    }
  }
  return [...totals]
    .filter(([, seconds]) => seconds > 0)
    .map(([name, seconds]) => ({ name, seconds, percent: totalSeconds ? (seconds / totalSeconds) * 100 : 0 }))
    .sort((a, b) => b.seconds - a.seconds);
}

function computeStats({ days: allDays }, year) {
  const days = allDays.filter((d) => d.date.startsWith(`${year}-`));
  const active = days.filter((d) => d.seconds > 0);
  if (active.length === 0) throw new Error(`No coding time recorded in ${year}.`);

  const totalSeconds = active.reduce((sum, d) => sum + d.seconds, 0);
  const activeDates = active.map((d) => parseDay(d.date));
  const firstDay = activeDates[0];
  const lastDay = activeDates.at(-1);

  // Longest streak of consecutive active days
  let streak = { length: 1, start: firstDay, end: firstDay };
  let run = { length: 1, start: firstDay };
  for (let i = 1; i < activeDates.length; i++) {
    run = daysBetween(activeDates[i - 1], activeDates[i]) === 1
      ? { length: run.length + 1, start: run.start }
      : { length: 1, start: activeDates[i] };
    if (run.length > streak.length) streak = { ...run, end: activeDates[i] };
  }

  const bestDay = active.reduce((max, d) => (d.seconds > max.seconds ? d : max));
  const bestDayLang = [...bestDay.languages].sort((a, b) => b.total_seconds - a.total_seconds)[0]?.name;

  const months = Array(12).fill(0);
  const weekdays = Array(7).fill(0); // Monday-first
  for (const d of active) {
    const date = parseDay(d.date);
    months[date.getMonth()] += d.seconds;
    weekdays[(date.getDay() + 6) % 7] += d.seconds;
  }
  const busiestMonth = months.indexOf(Math.max(...months));
  const weekendSeconds = weekdays[5] + weekdays[6];
  const weekendPercent = (weekendSeconds / totalSeconds) * 100;

  // Days in the period the export covers within this year (it may start after Jan 1 or end before Dec 31)
  const periodStart = parseDay(days[0].date);
  const periodEnd = parseDay(days.at(-1).date);
  const periodDays = daysBetween(periodStart, periodEnd) + 1;

  const languages = rank(active, 'languages', totalSeconds);

  // AI-assisted coding (only present in newer exports)
  const sum = (fn) => active.reduce((s, d) => s + fn(d), 0);
  const aiCodingSeconds = sum((d) => d.categories.find((c) => c.name === 'AI Coding')?.total_seconds ?? 0);
  const models = new Map();
  for (const d of active) {
    for (const m of d.ai.models) {
      const weight = (m.output_tokens || 0) + (m.lines || 0);
      if (m.name && weight) models.set(m.name, (models.get(m.name) ?? 0) + weight);
    }
  }
  const ai = {
    seconds: aiCodingSeconds,
    percent: (aiCodingSeconds / totalSeconds) * 100,
    additions: sum((d) => d.ai.additions),
    humanAdditions: sum((d) => d.ai.humanAdditions),
    sessions: sum((d) => d.ai.sessions),
    prompts: sum((d) => d.ai.prompts),
    topModel: [...models].sort((a, b) => b[1] - a[1])[0]?.[0],
  };
  ai.linesShare = ai.additions + ai.humanAdditions ? (ai.additions / (ai.additions + ai.humanAdditions)) * 100 : 0;
  ai.present = ai.seconds > 0 || ai.additions > 0;

  return {
    year,
    totalSeconds,
    activeDays: active.length,
    periodDays,
    avgPerActiveDay: totalSeconds / active.length,
    firstDay,
    lastDay,
    bestDay: { date: parseDay(bestDay.date), seconds: bestDay.seconds, language: bestDayLang },
    streak,
    months,
    busiestMonth,
    weekdays,
    weekendPercent,
    languages,
    realLanguages: languages.filter((l) => !NON_LANGUAGES.has(l.name)),
    returning: allDays.some((d) => d.date < `${year}-` && d.seconds > 0),
    ai,
    projects: rank(active, 'projects', totalSeconds, (p) => p.grand_total?.total_seconds ?? p.total_seconds),
    editors: rank(active, 'editors', totalSeconds),
    os: rank(active, 'operating_systems', totalSeconds),
    heatmap: new Map(active.map((d) => [d.date, d.seconds])),
    maxDaySeconds: bestDay.seconds,
  };
}

// ============================================
// Demo data (seeded, so every visit looks the same)
// ============================================
function makeDemoExport() {
  let seed = 20251;
  const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  const weighted = (items) => {
    const shares = items.map(([name, w]) => [name, w * (0.5 + rand())]);
    const sum = shares.reduce((s, [, w]) => s + w, 0);
    return shares.map(([name, w]) => ({ name, share: w / sum }));
  };

  const today = new Date();
  const start = new Date(today.getFullYear() - 1, 0, 1);
  const out = [];
  for (let date = new Date(start); date <= today; date.setDate(date.getDate() + 1)) {
    const weekend = date.getDay() === 0 || date.getDay() === 6;
    const month = date.getMonth();
    const vibe = 0.8 + 0.5 * Math.sin((month / 12) * Math.PI * 2 + 1); // seasonal swing
    const skip = rand() < (weekend ? 0.45 : 0.12) || (month === 7 && rand() < 0.6);
    const seconds = skip ? 0 : Math.round(3600 * vibe * (weekend ? 1.5 : 3.2) * (0.3 + rand() * 1.4));
    const split = (items) => weighted(items).map(({ name, share }) => ({ name, total_seconds: Math.round(seconds * share) }));
    out.push({
      date: dayKey(date),
      grand_total: { total_seconds: seconds },
      languages: seconds ? split([['TypeScript', 5], ['Python', 3], ['WGSL', 1.5], ['CSS', 1.2], ['HTML', 0.8], ['Rust', 0.7], ['Markdown', 0.5], ['JSON', 0.3], ['Bash', 0.2], ['SQL', 0.2], ['YAML', 0.1], ['Go', rand() < 0.05 ? 1 : 0]]) : [],
      projects: seconds ? split([['webgpu-playground', 4], ['portfolio', 3], ['data-pipeline', 2], ['cli-tools', 1], ['dotfiles', 0.4], ['advent-of-code', month === 11 ? 4 : 0], ['side-quest', 0.6]])
        .map(({ name, total_seconds }) => ({ name, grand_total: { total_seconds } })) : [],
      editors: seconds ? split([['VS Code', 6], ['Neovim', 1.5], ['PyCharm', 0.8]]) : [],
      operating_systems: seconds ? split([['Windows', 4], ['Linux', 1.5]]) : [],
      categories: seconds ? split([['Coding', 3], ['AI Coding', month >= 6 ? 2 : 0.4], ['Writing Tests', 0.4]]) : [],
    });
    const last = out.at(-1);
    const aiLines = Math.round(seconds / 60 * (month >= 6 ? 2.5 : 0.6) * rand());
    Object.assign(last.grand_total, {
      ai_additions: aiLines,
      human_additions: Math.round(seconds / 60 * 1.8 * rand()),
      ai_sessions: seconds ? Math.round(rand() * 4) : 0,
      ai_prompt_events_total: seconds ? Math.round(rand() * 18) : 0,
      ai_model_breakdown: aiLines ? [{ name: rand() < 0.6 ? 'Opus' : 'GPT', lines: aiLines, output_tokens: aiLines * 40 }] : [],
    });
  }
  return { user: { username: 'demo-dev', display_name: 'Demo Developer' }, days: out };
}

// ============================================
// Rendering
// ============================================
function renderBarList(el, items, kind, limit = 5) {
  el.innerHTML = items.slice(0, limit).map((item, i) => `
    <li class="bar-item anim" style="--d:${0.25 + i * 0.12}s">
      <div class="bar-head">
        <span class="bar-icon" aria-hidden="true">${iconFor(kind, item.name)}</span>
        <span class="bar-name">${escapeHtml(item.name)}</span>
        <span class="bar-value">${fmtHours(item.seconds)}h · ${item.percent.toFixed(1)}%</span>
      </div>
      <div class="bar"><div class="bar-fill" style="--w:${item.percent.toFixed(2)}%; --d:${0.4 + i * 0.12}s"></div></div>
    </li>`).join('');
}

function renderHeatmap(el, stats) {
  const { year, heatmap, maxDaySeconds } = stats;
  const jan1 = new Date(year, 0, 1);
  const offset = (jan1.getDay() + 6) % 7; // Monday-first rows
  const cells = [];
  const monthCols = [];
  for (let i = 0; i < offset; i++) cells.push('<i class="empty"></i>');
  for (let date = new Date(jan1); date.getFullYear() === year; date.setDate(date.getDate() + 1)) {
    const index = offset + daysBetween(jan1, date);
    if (date.getDate() === 1) monthCols.push({ month: date.getMonth(), col: Math.floor(index / 7) + 1 });
    const seconds = heatmap.get(dayKey(date)) ?? 0;
    // sqrt scaling keeps an outlier day from washing out the rest
    const level = seconds ? Math.min(4, Math.ceil(Math.sqrt(seconds / maxDaySeconds) * 4)) : 0;
    cells.push(`<i data-l="${level}" title="${fmtDate(date, { weekday: 'short', month: 'short', day: 'numeric' })}: ${fmtHours(seconds)}h"></i>`);
  }
  const months = monthCols.map(({ month, col }) => `<span style="grid-column:${col} / span 4">${MONTHS[month].slice(0, 3)}</span>`).join('');
  el.innerHTML = `
    <div class="heatmap-scroll">
      <div class="heatmap-months">${months}</div>
      <div class="heatmap-grid">${cells.join('')}</div>
    </div>
    <div class="heatmap-legend"><span>Less</span>${[0, 1, 2, 3, 4].map((l) => `<i data-l="${l}"></i>`).join('')}<span>More</span></div>`;
}

function renderMiniBars(el, values, labels, highlight) {
  const max = Math.max(...values, 1);
  el.innerHTML = values.map((v, i) => `
    <div class="mini-bar${i === highlight ? ' hot' : ''}" title="${labels[i]}: ${fmtHours(v, 0)}h">
      <div class="mini-bar-fill" style="--h:${((v / max) * 100).toFixed(1)}%"></div>
      <span>${labels[i]}</span>
    </div>`).join('');
}

function populate(stats, user) {
  const strip = (v) => v?.replace(/^@/, '');
  const name = strip(user.display_name || user.full_name || user.username);
  const handle = strip(user.username || user.github_username);
  $('#intro-user').textContent = name ? `Hey ${name} 👋` : '';
  $$('[data-year]').forEach((el) => (el.textContent = stats.year));

  // First day
  $('#stat-first-label').textContent = stats.returning ? `You kicked off ${stats.year} on` : 'It all started on';
  $('#stat-first-day').textContent = fmtDate(stats.firstDay, { weekday: 'long', month: 'long', day: 'numeric' });
  $('#stat-days-since').textContent = `${plural(daysBetween(stats.firstDay, stats.lastDay) + 1, 'day')} between your first and last session of the year`;

  // Total hours
  const hours = Math.round(stats.totalSeconds / 3600);
  $('#stat-hours').dataset.count = hours;
  $('#stat-hours-sub').textContent =
    `${plural(stats.activeDays, 'day')} coded out of ${stats.periodDays} · ${fmtHours(stats.avgPerActiveDay)}h per coding day`;
  renderHeatmap($('#heatmap'), stats);

  // Languages / editors / OS
  renderBarList($('#language-list'), stats.languages, 'language');
  renderBarList($('#editor-list'), stats.editors, 'editor', 3);
  renderBarList($('#os-list'), stats.os, 'os', 3);
  $('[data-optional="editors"]').hidden = stats.editors.length === 0;
  $('[data-optional="os"]').hidden = stats.os.length === 0;

  // Projects
  $('#project-count').textContent = `Spread across ${plural(stats.projects.length, 'project')}`;
  carousel.setItems(stats.projects.slice(0, 10));

  // Best day
  $('#stat-best-day').dataset.count = (stats.bestDay.seconds / 3600).toFixed(1);
  $('#stat-best-day-date').textContent = `on ${fmtDate(stats.bestDay.date, { weekday: 'long', month: 'long', day: 'numeric' })}`;
  $('#stat-best-day-lang').textContent = stats.bestDay.language ? `Mostly ${stats.bestDay.language}. That's dedication.` : "That's dedication.";

  // Streak
  const s = stats.streak;
  $('#stat-streak').dataset.count = s.length;
  $('#stat-streak-range').textContent = s.length > 1 ? `${fmtDate(s.start)} → ${fmtDate(s.end)}` : fmtDate(s.start);
  $('#stat-streak-subtitle').textContent = pick([[30, 'Absolutely unstoppable 🔥'], [14, 'On fire 🔥'], [7, 'A full week and then some!'], [0, 'Every day counts!']], s.length);

  // Rhythm
  $('#busiest-month').textContent = MONTHS[stats.busiestMonth];
  $('#busiest-month-hours').textContent = `${fmtHours(stats.months[stats.busiestMonth], 0)} hours coded`;
  renderMiniBars($('#month-chart'), stats.months, MONTHS.map((m) => m[0]), stats.busiestMonth);
  const topWeekday = stats.weekdays.indexOf(Math.max(...stats.weekdays));
  renderMiniBars($('#weekday-chart'), stats.weekdays, WEEKDAYS, topWeekday);
  const wp = stats.weekendPercent;
  $('#weekend-label').textContent = wp > 40 ? '⚔️ Weekend Warrior' : wp > 25 ? '⚖️ Balanced Coder' : '💼 The 9-to-5er';
  $('#weekend-subtitle').textContent = `${(100 - wp).toFixed(0)}% weekdays · ${wp.toFixed(0)}% weekends · ${WEEKDAYS[topWeekday]} is your power day`;

  // Polyglot
  const langCount = stats.realLanguages.length;
  $('#stat-polyglot').dataset.count = langCount;
  $('#stat-polyglot-label').textContent = langCount === 1 ? 'language' : 'languages';
  $('#stat-polyglot-subtitle').textContent = pick([[10, 'Polyglot master 🌍'], [5, 'Jack of all trades!'], [3, 'Nice variety!'], [0, 'Focused and dedicated!']], langCount);
  $('#language-chips').innerHTML = stats.realLanguages.slice(0, 24)
    .map((l) => `<span class="chip" style="--o:${(0.35 + 0.65 * Math.sqrt(l.percent / stats.realLanguages[0].percent)).toFixed(2)}">${escapeHtml(l.name)}</span>`).join('');

  // AI
  const ai = stats.ai;
  $('[data-optional="ai"]').hidden = !ai.present;
  if (ai.present) {
    const decimals = ai.linesShare < 10 ? 1 : 0;
    $('#stat-ai-share').dataset.count = ai.linesShare.toFixed(decimals);
    $('#stat-ai-share').dataset.decimals = decimals;
    $('#stat-ai-sub').textContent = ai.seconds
      ? `${fmtHours(ai.seconds, 0)}h of AI-assisted coding · ${ai.percent.toFixed(0)}% of your time`
      : '';
    $('#ai-split').innerHTML = `
      <div class="split-bar"><span class="split-human" style="--w:${(100 - ai.linesShare).toFixed(1)}%"></span><span class="split-ai" style="--w:${ai.linesShare.toFixed(1)}%"></span></div>
      <div class="split-legend"><span>🧑‍💻 You · ${ai.humanAdditions.toLocaleString('en-US')} lines</span><span>🤖 AI · ${ai.additions.toLocaleString('en-US')} lines</span></div>`;
    const tiles = [
      ['Sessions', ai.sessions.toLocaleString('en-US')],
      ['Prompts', ai.prompts.toLocaleString('en-US')],
      ...(ai.topModel ? [['Top model', escapeHtml(ai.topModel)]] : []),
    ].filter(([, v]) => v !== '0');
    $('#ai-tiles').innerHTML = tiles.map(([label, value]) => `<div><p>${label}</p><b>${value}</b></div>`).join('');
  }

  renderFinalCard(stats, handle ? `@${handle}` : name || 'Developer');
}

function renderFinalCard(stats, name) {
  const tiles = [
    ['Hours', Math.round(stats.totalSeconds / 3600).toLocaleString('en-US')],
    ['Days coded', stats.activeDays],
    ['Best streak', `${stats.streak.length}d`],
    ['Best day', `${fmtHours(stats.bestDay.seconds)}h`],
  ];
  const list = (items) => items.slice(0, 3).map((item, i) => `
    <li><span>${i + 1}. ${escapeHtml(item.name)}</span><b>${fmtHours(item.seconds, 0)}h</b></li>`).join('');

  $('#final-card').innerHTML = `
    <div class="fc-head">
      <div><p class="fc-kicker">WakaTime Wrapped</p><p class="fc-year">${stats.year}</p></div>
      <p class="fc-user">${escapeHtml(name)}</p>
    </div>
    <div class="fc-tiles">${tiles.map(([label, value]) => `<div><p>${label}</p><b>${value}</b></div>`).join('')}</div>
    <div class="fc-cols">
      <div><p class="fc-label">Top languages</p><ol>${list(stats.languages)}</ol></div>
      <div><p class="fc-label">Top projects</p><ol>${list(stats.projects)}</ol></div>
    </div>
    <p class="fc-foot">${MONTHS[stats.busiestMonth]} was the peak · ${stats.editors[0] ? `${escapeHtml(stats.editors[0].name)} all the way` : `${stats.realLanguages.length} languages`}</p>`;
}

// ============================================
// Project carousel
// ============================================
const carousel = {
  items: [],
  index: 0,
  setItems(items) {
    this.items = items;
    this.index = 0;
    $('#carousel-track').innerHTML = items.length
      ? items.map((p, i) => `
        <button type="button" class="project-card" data-i="${i}" tabindex="-1">
          <span class="project-rank">#${i + 1}</span>
          <span class="project-name">${escapeHtml(p.name)}</span>
          <span class="project-hours">${fmtHours(p.seconds)}h</span>
          <span class="project-pct">${p.percent.toFixed(1)}% of your time</span>
        </button>`).join('')
      : '<div class="project-card is-active"><span class="project-name">No projects</span></div>';
    $('#carousel-dots').innerHTML = items.length > 1
      ? items.map((_, i) => `<button type="button" class="dot" data-i="${i}" aria-label="Project ${i + 1}"></button>`).join('')
      : '';
    this.update();
  },
  go(i) {
    this.index = Math.max(0, Math.min(this.items.length - 1, i));
    this.update();
  },
  update() {
    $$('.project-card[data-i]').forEach((card, i) => {
      const offset = i - this.index;
      card.style.setProperty('--offset', offset);
      card.style.setProperty('--abs', Math.abs(offset));
      card.classList.toggle('is-active', offset === 0);
      card.classList.toggle('is-far', Math.abs(offset) > 2);
    });
    $$('#carousel-dots .dot').forEach((dot, i) => dot.classList.toggle('active', i === this.index));
    $('#carousel-prev').disabled = this.index === 0;
    $('#carousel-next').disabled = this.index >= this.items.length - 1;
  },
};

// ============================================
// Slides
// ============================================
const slides = {
  list: [],
  current: 0,
  init() {
    this.list = $$('.slide').filter((s) => !s.hidden);
    $('#progress').innerHTML = this.list.map((_, i) => `<button type="button" tabindex="-1" data-i="${i}"><span></span></button>`).join('');
    this.go(0);
  },
  go(i) {
    if (i < 0 || i >= this.list.length) return;
    this.current = i;
    this.list.forEach((slide, idx) => {
      slide.classList.toggle('active', idx === i);
      slide.classList.toggle('before', idx < i);
      slide.inert = idx !== i;
    });
    $$('#progress button').forEach((b, idx) => b.classList.toggle('done', idx <= i));
    $('#slide-counter').textContent = `${i + 1} / ${this.list.length}`;
    $('#prev-slide').disabled = i === 0;
    $('#next-slide').disabled = i === this.list.length - 1;
    $$('[data-count]', this.list[i]).forEach(countUp);
  },
  next() { this.go(this.current + 1); },
  prev() { this.go(this.current - 1); },
};

function countUp(el) {
  const target = Number(el.dataset.count);
  const decimals = Number(el.dataset.decimals ?? 0);
  const format = (v) => v.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  if (reducedMotion.matches) return void (el.textContent = format(target));
  const duration = 1200;
  const delay = 250;
  const t0 = performance.now() + delay;
  el.textContent = format(0);
  const tick = (now) => {
    const t = Math.min(1, Math.max(0, (now - t0) / duration));
    el.textContent = format(target * (1 - (1 - t) ** 4));
    if (t < 1 && el.closest('.slide')?.classList.contains('active')) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

// ============================================
// PNG export
// ============================================
let html2canvasPromise;
function loadHtml2Canvas() {
  html2canvasPromise ??= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js';
    script.integrity = 'sha512-BNaRQnYJYiPSqHHDb58B0yaPfCu+Wgds8Gp/gU33kqBtgNS4tSPHuGibyoeqMV/TJlSKda6FXzoEyYGjTe+vXA==';
    script.crossOrigin = 'anonymous';
    script.referrerPolicy = 'no-referrer';
    script.onload = () => resolve(window.html2canvas);
    script.onerror = () => { html2canvasPromise = null; reject(new Error('Could not load html2canvas')); };
    document.head.append(script);
  });
  return html2canvasPromise;
}

async function renderCardBlob() {
  const html2canvas = await loadHtml2Canvas();
  const stage = document.createElement('div');
  stage.className = 'export-stage';
  stage.append($('#final-card').cloneNode(true));
  document.body.append(stage);
  try {
    const canvas = await html2canvas(stage, { backgroundColor: '#07060d', scale: 2, logging: false });
    return await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  } finally {
    stage.remove();
  }
}

async function withBusy(btn, label, fn) {
  const original = btn.textContent;
  btn.disabled = true;
  btn.textContent = label;
  try {
    await fn();
  } catch (err) {
    if (err?.name !== 'AbortError') {
      console.error(err);
      btn.textContent = '⚠ Failed, try again';
      await new Promise((r) => setTimeout(r, 1800));
    }
  } finally {
    btn.textContent = original;
    btn.disabled = false;
  }
}

// ============================================
// App wiring
// ============================================
const state = { data: null, year: null };

function showError(message) {
  const el = $('#error-message');
  el.textContent = message ? `❌ ${message}` : '';
  el.classList.toggle('show', Boolean(message));
}

function loadData(json, label = '') {
  try {
    state.data = parseWakaTimeJSON(json);
  } catch (err) {
    state.data = null;
    $('#year-group').hidden = true;
    $('#generate-btn').disabled = true;
    showError(err.message);
    return;
  }
  showError('');
  const { days } = state.data;
  const span = [days[0], days.at(-1)].map((d) => parseDay(d.date).toLocaleDateString('en-US', { month: 'short', year: 'numeric' })).join(' – ');
  $('#dropzone-title').textContent = `✅ ${label || `${plural(days.length, 'day')} loaded`} · ${span}`;
  $('#dropzone').classList.add('loaded');

  const years = [...new Set(state.data.days.filter((d) => d.seconds > 0).map((d) => Number(d.date.slice(0, 4))))].sort((a, b) => b - a);
  $('#year-selector').innerHTML = years.map((y) =>
    `<button type="button" class="year-btn" role="radio" aria-checked="false" data-year="${y}">${y}</button>`).join('');
  $('#year-group').hidden = false;
  selectYear(years[0]);
}

function selectYear(year) {
  state.year = year;
  $$('.year-btn').forEach((b) => {
    const on = Number(b.dataset.year) === year;
    b.classList.toggle('selected', on);
    b.setAttribute('aria-checked', on);
  });
  $('#generate-btn').disabled = !state.data;
}

async function readFile(file) {
  if (!file) return;
  try {
    loadData(JSON.parse(await file.text()));
  } catch {
    showError(`${file.name} is not valid JSON.`);
  }
}

function showWrapped(show) {
  $('#upload-screen').hidden = show;
  $('#wrapped-screen').hidden = !show;
  $('#restart-btn').hidden = !show;
  document.body.classList.toggle('in-wrapped', show);
}

function generate() {
  if (!state.data || !state.year) return;
  try {
    const stats = computeStats(state.data, state.year);
    populate(stats, state.data.user);
    showWrapped(true);
    slides.init();
    $('#next-slide').focus({ preventScroll: true });
  } catch (err) {
    console.error(err);
    showError(err.message);
  }
}

function setupSwipe(el, onLeft, onRight) {
  let start = null;
  el.addEventListener('pointerdown', (e) => { if (e.pointerType !== 'mouse') start = { x: e.clientX, y: e.clientY }; });
  el.addEventListener('pointerup', (e) => {
    if (!start) return;
    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    start = null;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) {
      e.stopPropagation();
      dx < 0 ? onLeft() : onRight();
    }
  });
  el.addEventListener('pointercancel', () => (start = null));
}

function init() {
  // Upload
  const input = $('#json-upload');
  const dropzone = $('#dropzone');
  input.addEventListener('change', () => readFile(input.files[0]));
  ['dragenter', 'dragover'].forEach((t) => dropzone.addEventListener(t, (e) => { e.preventDefault(); dropzone.classList.add('dragging'); }));
  ['dragleave', 'drop'].forEach((t) => dropzone.addEventListener(t, () => dropzone.classList.remove('dragging')));
  dropzone.addEventListener('drop', (e) => { e.preventDefault(); readFile(e.dataTransfer.files[0]); });
  $('#demo-btn').addEventListener('click', () => loadData(makeDemoExport(), 'Demo data'));
  $('#year-selector').addEventListener('click', (e) => {
    const btn = e.target.closest('.year-btn');
    if (btn) selectYear(Number(btn.dataset.year));
  });
  $('#generate-btn').addEventListener('click', generate);
  $('#restart-btn').addEventListener('click', () => showWrapped(false));

  // Slides
  $('#next-slide').addEventListener('click', () => slides.next());
  $('#prev-slide').addEventListener('click', () => slides.prev());
  $('#progress').addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (btn) slides.go(Number(btn.dataset.i));
  });
  setupSwipe($('#slides'), () => slides.next(), () => slides.prev());
  document.addEventListener('keydown', (e) => {
    if ($('#wrapped-screen').hidden || e.altKey || e.ctrlKey || e.metaKey) return;
    const keys = { ArrowRight: () => slides.next(), ArrowLeft: () => slides.prev(), ' ': () => slides.next(), Home: () => slides.go(0), End: () => slides.go(slides.list.length - 1), Escape: () => showWrapped(false) };
    if (e.key === ' ' && e.target.closest('button')) return;
    if (keys[e.key]) { e.preventDefault(); keys[e.key](); }
  });

  // Carousel
  $('#carousel-prev').addEventListener('click', () => carousel.go(carousel.index - 1));
  $('#carousel-next').addEventListener('click', () => carousel.go(carousel.index + 1));
  $('#carousel-track').addEventListener('click', (e) => {
    const card = e.target.closest('.project-card[data-i]');
    if (card) carousel.go(Number(card.dataset.i));
  });
  $('#carousel-dots').addEventListener('click', (e) => {
    const dot = e.target.closest('.dot');
    if (dot) carousel.go(Number(dot.dataset.i));
  });
  setupSwipe($('#carousel'), () => carousel.go(carousel.index + 1), () => carousel.go(carousel.index - 1));

  // Export
  const filename = () => `wakatime-wrapped-${state.year}.png`;
  $('#download-btn').addEventListener('click', (e) => withBusy(e.currentTarget, 'Rendering…', async () => {
    const url = URL.createObjectURL(await renderCardBlob());
    Object.assign(document.createElement('a'), { href: url, download: filename() }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }));
  const probe = new File([''], 'x.png', { type: 'image/png' });
  if (navigator.canShare?.({ files: [probe] })) {
    $('#share-btn').hidden = false;
    $('#share-btn').addEventListener('click', (e) => withBusy(e.currentTarget, 'Preparing…', async () => {
      const file = new File([await renderCardBlob()], filename(), { type: 'image/png' });
      await navigator.share({ files: [file], title: `My ${state.year} WakaTime Wrapped` });
    }));
  }
}

init();
