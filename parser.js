// Turns a spoken/typed sentence into a task or event.
// "I have to submit the report by Monday"  -> task, deadline Monday
// "Interview scheduled on Tuesday at 3pm"   -> event, Tuesday 15:00, important
(function (root) {
  const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  const WD = { sun: 0, sunday: 0, mon: 1, monday: 1, tue: 2, tues: 2, tuesday: 2, wed: 3, wednesday: 3,
    thu: 4, thur: 4, thurs: 4, thursday: 4, fri: 5, friday: 5, sat: 6, saturday: 6 };
  const MON = { jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2, apr: 3, april: 3, may: 4,
    jun: 5, june: 5, jul: 6, july: 6, aug: 7, august: 7, sep: 8, sept: 8, september: 8,
    oct: 9, october: 9, nov: 10, november: 10, dec: 11, december: 11 };
  const NUM = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8,
    nine: 9, ten: 10, eleven: 11, twelve: 12, couple: 2, few: 3 };

  const WD_RE = '(sunday|monday|tuesday|wednesday|thursday|friday|saturday|sun|mon|tues|tue|wed|thurs|thur|thu|fri|sat)';
  const MON_RE = '(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec)';
  const NUM_RE = '(\\d+|a|an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|couple(?: of)?|few)';
  const PRE = '(?:\\b(?:due\\s+)?(?:by|on|before|until|till|for|from|due)\\s+)?(?:the\\s+)?';

  const pad = (n) => String(n).padStart(2, '0');
  const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const day0 = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
  const toNum = (s) => (/^\d+$/.test(s) ? parseInt(s, 10) : NUM[s.replace(/ of$/, '')] || 1);

  function nextWeekday(today, wd, mode) {
    let diff = (wd - today.getDay() + 7) % 7;
    if (mode === 'this') return addDays(today, diff);
    if (diff === 0) diff = 7;
    if (mode === 'next' && diff < 7 && today.getDay() !== 0) {
      // "next friday" said on a Monday = friday of next week
      const daysToSunday = (7 - today.getDay()) % 7;
      if (diff <= daysToSunday) diff += 7;
    }
    return addDays(today, diff);
  }

  function monthDate(today, m, d, y) {
    let year = y || today.getFullYear();
    let dt = new Date(year, m, d);
    if (!y && dt < day0(today)) dt = new Date(year + 1, m, d);
    return dt;
  }

  const DATE_RULES = [
    [new RegExp(PRE + '(?:the\\s+)?day after tomorrow\\b'), (m, t) => ({ date: addDays(t, 2) })],
    [new RegExp(PRE + '(today|tonight|this evening|this afternoon|this morning)\\b'), (m, t) => {
      const r = { date: t };
      if (m[1] === 'tonight') r.time = '20:00';
      if (m[1] === 'this evening') r.time = '18:00';
      if (m[1] === 'this afternoon') r.time = '14:00';
      if (m[1] === 'this morning') r.time = '09:00';
      return r;
    }],
    [new RegExp(PRE + '(?:tomorrow|tmrw|tmr|tomorow)(?:\\s+(morning|afternoon|evening|night))?\\b'), (m, t) => {
      const r = { date: addDays(t, 1) };
      const map = { morning: '09:00', afternoon: '14:00', evening: '18:00', night: '20:00' };
      if (m[1]) r.time = map[m[1]];
      return r;
    }],
    [new RegExp(PRE + '(?:with)?in\\s+(?:the\\s+next\\s+)?' + NUM_RE + '\\s+(days?|weeks?|months?)\\b'), (m, t) => {
      const n = toNum(m[1]);
      if (m[2].startsWith('day')) return { date: addDays(t, n) };
      if (m[2].startsWith('week')) return { date: addDays(t, 7 * n) };
      return { date: new Date(t.getFullYear(), t.getMonth() + n, t.getDate()) };
    }],
    [new RegExp(PRE + 'end of (?:the\\s+|this\\s+)?(week|month)\\b'), (m, t) => {
      if (m[1] === 'week') return { date: addDays(t, (7 - t.getDay()) % 7) };
      return { date: new Date(t.getFullYear(), t.getMonth() + 1, 0) };
    }],
    [new RegExp(PRE + '(?:(next|this|coming|this coming)\\s+)?(?:week\\s+)?' + WD_RE + '\\b(?:\\s+(morning|afternoon|evening|night))?'), (m, t) => {
      const mode = m[1] === 'next' ? 'next' : m[1] === 'this' ? 'this' : 'upcoming';
      const r = { date: nextWeekday(t, WD[m[2]], mode) };
      const map = { morning: '09:00', afternoon: '14:00', evening: '18:00', night: '20:00' };
      if (m[3]) r.time = map[m[3]];
      return r;
    }],
    [new RegExp(PRE + 'next (week|month)\\b'), (m, t) => {
      if (m[1] === 'week') return { date: nextWeekday(t, 1, 'upcoming') };
      return { date: new Date(t.getFullYear(), t.getMonth() + 1, 1) };
    }],
    [new RegExp(PRE + '(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?' + MON_RE + '\\b(?:,?\\s+(\\d{4}))?'), (m, t) =>
      ({ date: monthDate(t, MON[m[2]], +m[1], m[3] && +m[3]) })],
    [new RegExp(PRE + MON_RE + '\\s+(?:the\\s+)?(\\d{1,2})(?:st|nd|rd|th)?\\b(?:,?\\s+(\\d{4}))?'), (m, t) =>
      ({ date: monthDate(t, MON[m[1]], +m[2], m[3] && +m[3]) })],
    [new RegExp(PRE + '(\\d{1,2})[/-](\\d{1,2})(?:[/-](\\d{2,4}))?\\b'), (m, t) => {
      let y = m[3] ? +m[3] : null;
      if (y && y < 100) y += 2000;
      return { date: monthDate(t, +m[2] - 1, +m[1], y) }; // DD/MM
    }],
    [new RegExp(PRE + '(\\d{1,2})(?:st|nd|rd|th)\\b(?:\\s+of\\s+(?:this|the)\\s+month)?'), (m, t) => {
      const d = +m[1];
      let dt = new Date(t.getFullYear(), t.getMonth(), d);
      if (dt < day0(t)) dt = new Date(t.getFullYear(), t.getMonth() + 1, d);
      return { date: dt };
    }],
  ];

  function hm(h, min, ampm) {
    h = +h; min = +(min || 0);
    if (ampm) {
      const pm = ampm[0] === 'p';
      if (pm && h < 12) h += 12;
      if (!pm && h === 12) h = 0;
    } else if (h >= 1 && h <= 7) {
      h += 12; // "at 5" almost always means 5 PM
    }
    if (h > 23 || min > 59) return null;
    return `${pad(h)}:${pad(min)}`;
  }

  const TIME_RULES = [
    [/(?:\bin\s+)(\d+|a|an|one|two|three|half an?)\s+(hours?|minutes?|mins?)\b/, (m, t, now) => {
      const n = m[1].startsWith('half') ? 30 : toNum(m[1]) * (m[2].startsWith('h') ? 60 : 1);
      const d = new Date(now.getTime() + n * 60000);
      return { date: day0(d), time: `${pad(d.getHours())}:${pad(d.getMinutes())}` };
    }],
    [/(?:\b(?:at|by|around|@)\s*)?\b(\d{1,2})(?:[:.](\d{2}))?\s*(a\.?\s?m\.?|p\.?\s?m\.?)(?![a-z])/, (m) => ({ time: hm(m[1], m[2], m[3].replace(/[.\s]/g, '')) })],
    [/(?:\b(?:at|by|around|@)\s*)?\b(\d{1,2})[:.](\d{2})\b(?:\s*(?:hrs|hours))?/, (m) => {
      const h = +m[1];
      return { time: h >= 13 || h === 0 ? `${pad(h)}:${m[2]}` : hm(h, m[2]) };
    }],
    [/\b(?:at|around)\s+(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b(?:\s*o'?\s*clock)?(?!\s*(?:days?|weeks?|months?|people|items|pages))/, (m) =>
      ({ time: hm(toNum(m[1])) })],
    [/(?:\b(?:at|around|in the|by)\s+)?\b(noon|midday|midnight)\b/, (m) => ({ time: m[1] === 'midnight' ? '23:59' : '12:00' })],
    [/\b(?:in the\s+)(morning|afternoon|evening)\b/, (m) => ({ time: { morning: '09:00', afternoon: '14:00', evening: '18:00' }[m[1]] })],
  ];

  const EVENT_WORDS = /\b(scheduled|schedule|meeting|meet|interview|appointment|appt|call with|event|party|dinner|lunch|breakfast|birthday|wedding|anniversary|exam|test|class|lecture|flight|train|bus|webinar|conference|standup|stand-up|sync|session|concert|movie|match|game|visit|checkup|check-up)\b/;
  const TASK_WORDS = /\b(have to|has to|need to|needs to|must|should|got to|gotta|remind me to|todo|to-do|finish|complete|submit|send|prepare|buy|pay|fix|write|review|study|clean|book|apply|update|reply|email|file|renew|pick up|drop off)\b/;
  const IMPORTANT_WORDS = /\b(important|urgent|asap|critical|crucial|high priority|top priority|priority|must|interview|exam|deadline|submission|boss|manager|client|doctor|hospital|tax|taxes|bill|rent|emi|payment|visa|passport|offer|salary|appraisal|presentation|demo|release|launch|court|bank)\b/;
  const NOT_IMPORTANT = /\b(not important|low priority|not urgent|whenever|someday|no rush)\b/;

  function cleanTitle(s) {
    s = s.replace(/\b(it'?s|this is|that'?s)\s+(really\s+|very\s+|super\s+)?(important|urgent|high priority|low priority)\b/gi, ' ')
      .replace(/\b(very |really |super )?(important|urgent|asap|high priority|top priority|low priority|not important|not urgent|no rush|whenever|someday|whenever possible)\b/gi, ' ')
      .replace(/\b(is|has been|was|got)\s+(scheduled|planned|fixed|set)\b/gi, ' ')
      .replace(/\bscheduled\b/gi, ' ')
      .replace(/\b(is|are)\s+(due|on)\b/gi, ' ')
      .replace(/[,;.!?]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const lead = /^(?:hey|hi|ok|okay|so|um+|uh+|please|and|also|then|add(?: a| an)?(?: new)?(?: task| event| reminder| todo| to-do| item)?(?: to)?(?: my)?(?: to-?do(?: list)?| list| calendar)?(?: that)?|create(?: a| an)?(?: task| event| reminder)?|set(?: a| an)? reminder(?: to| for)?|remind me(?: to| about| of)?|schedule(?: a| an)?|i(?:'ve| have| need| must| should| got| gotta| want|'ll have| will have)(?: got)?(?: to)?|i'?ve|we (?:have|need)(?: to)?|there(?:'s| is)(?: a| an)?|i have(?: a| an| my)?|i'?ve got(?: a| an| my)?|my|a|an|the|to|task|event|todo|reminder|note)[\s:,-]+/i;
    for (let i = 0; i < 8; i++) {
      const n = s.replace(lead, '');
      if (n === s) break;
      s = n;
    }
    const trail = /[\s,-]+(?:by|on|at|before|until|till|for|this|next|the|from|is|are|and|it|it's|its|which|that|due|around|of|in)$/i;
    for (let i = 0; i < 6; i++) {
      const n = s.replace(trail, '');
      if (n === s) break;
      s = n;
    }
    s = s.replace(/^(?:by|on|at|in)\s+/i, '').trim();
    return s ? s[0].toUpperCase() + s.slice(1) : '';
  }

  function parse(input, now = new Date()) {
    const raw = String(input || '').trim();
    const today = day0(now);
    let orig = ' ' + raw.replace(/[’`]/g, "'").replace(/\s+/g, ' ') + ' ';
    let s = orig.toLowerCase();
    if (s.length !== orig.length) orig = s; // rare unicode case-mapping edge: fall back to lowercase
    const cut = (i, len) => {
      s = s.slice(0, i) + ' ' + s.slice(i + len);
      orig = orig.slice(0, i) + ' ' + orig.slice(i + len);
    };

    let explicitType = null;
    if (/^\s*(add |create |new )?(an? )?event\b|^\s*schedule\b/.test(s)) explicitType = 'event';
    if (/^\s*(add |create |new )?(an? )?(task|todo|to-do)\b|^\s*remind me\b/.test(s)) explicitType = 'task';

    const hasBy = /\b(by|before|until|till|due)\s/.test(s);
    let date = null;
    let time = null;

    for (const [re, fn] of TIME_RULES) {
      const m = s.match(re);
      if (!m) continue;
      const r = fn(m, today, now);
      if (r && r.time) {
        time = r.time;
        if (r.date) date = r.date;
        cut(m.index, m[0].length);
        break;
      }
    }
    if (!date) {
      for (const [re, fn] of DATE_RULES) {
        const m = s.match(re);
        if (!m) continue;
        const r = fn(m, today, now);
        if (r && r.date && !isNaN(r.date)) {
          date = r.date;
          if (r.time && !time) time = r.time;
          cut(m.index, m[0].length);
          break;
        }
      }
    }

    const lower = raw.toLowerCase();
    const isEventWord = EVENT_WORDS.test(lower);
    const isTaskWord = TASK_WORDS.test(lower);

    let type;
    if (explicitType) type = explicitType;
    else if (hasBy && !(isEventWord && time && !isTaskWord)) type = 'task';
    else if (isEventWord && time) type = 'event';
    else if (isTaskWord) type = 'task';
    else if (isEventWord && date) type = 'event';
    else if (date && time) type = 'event';
    else type = 'task';

    let important = IMPORTANT_WORDS.test(lower) && !NOT_IMPORTANT.test(lower);

    if (type === 'event' && !date) {
      date = today;
      if (time && new Date(`${ymd(today)}T${time}:00`) < now) date = addDays(today, 1);
    }

    const title = cleanTitle(orig) || cleanTitle(raw) || raw;

    return {
      type,
      title,
      date: date ? ymd(date) : null,
      time,
      important,
      raw,
    };
  }

  const api = { parse, ymd, addDays, day0 };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.VoiceParser = api;
})(typeof window !== 'undefined' ? window : globalThis);
