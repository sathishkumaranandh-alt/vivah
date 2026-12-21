// Chat safety: rules first (free, instant), optional AI second opinion for doubtful messages.
// Never throws: any internal problem => message is allowed (fail-open) so chat never breaks.

const ZW = /[\u200B-\u200D\uFEFF\u00AD]/g;

// ---- word lists (lower-case). Latin words are matched with repeated letters / separators tolerated.
const ABUSE_LATIN = [
  'fuck', 'fck', 'shit', 'bitch', 'bastard', 'asshole', 'slut', 'whore', 'dick', 'pussy', 'cunt', 'motherfucker',
  'otha', 'ottha', 'oththa', 'punda', 'pundai', 'pundaiya', 'sunni', 'thevidiya', 'thevdiya', 'devidiya', 'thevudiya',
  'mayiru', 'mairu', 'myru', 'koothi', 'koodhi', 'gommala', 'thayoli', 'thaayoli', 'oombu', 'ommala', 'lavada', 'baadu',
  'poda', 'naaye', 'naye', 'kena', 'kenapunda', 'kenapayale', 'soothu', 'sootha', 'thendi', 'paradesi', 'porampokku', 'loosu',
  'idiot', 'stupid', 'moron', 'scoundrel', 'rascal', 'jerk', 'scumbag', 'dumbo', 'bloody', 'damn you', 'go to hell', 'shut up', 'get lost', 'screw you', 'piss off',
];
const ABUSE_TAMIL = ['ஒத்தா', 'ஓத்தா', 'புண்டை', 'தேவடியா', 'தேவிடியா', 'சுன்னி', 'கூதி', 'மயிரு', 'கோமாளி நாய்', 'தாயோளி', 'ஊம்பு', 'போடா', 'நாயே', 'முட்டாள்', 'கேனை', 'சூத்து', 'பொறுக்கி', 'லூசு', 'ஓழ்', 'பன்னி'];
const SEXUAL_LATIN = ['sex', 'nude', 'nudes', 'naked', 'boobs', 'xxx', 'porn', 'sexchat', 'hookup', 'horny', 'blowjob'];
const THREAT_RE = [
  /\bkill (you|u|her|him)\b/, /\bi will (kill|beat|hurt|rape)\b/, /\brape\b/, /\bacid\b.{0,20}(face|throw|attack)/,
  /\bkolla\s*poren\b/, /\bkolvean\b/, /\bkolren\b/, /\bvettuven\b/, /\bunnai\s*kolla/, /\bungala\s*kolla/,
  /கொல்லுவேன்|கொன்றுவிடுவேன்|கொல்ல போறேன்|வெட்டுவேன்/,
];
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const SOFT_SEXUAL = ['sexy', 'hot pic', 'kiss', 'romance', 'bed', 'night video', 'private pic', 'bra', 'hug me'];

const SOFT_SEXUAL_RES = SOFT_SEXUAL.map((w) => new RegExp('(?<![a-z])' + esc(w) + '(?![a-z])', 'i'));
const SCAM_RE = [
  /\botp\b/,
  /\b(send|transfer|anuppu\w*|anupu\w*|kudu\w*|tharu\w*|venum|need|give)\b.{0,25}\b(money|paisa|panam|cash|amount|rupees|rs\.?|inr)\b/,
  /\b(money|paisa|panam|cash)\b.{0,25}\b(send|transfer|anuppu\w*|anupu\w*|help)\b/,
  /\b(gpay|google ?pay|phone ?pe|paytm|upi|bhim|western union)\b/,
  /\b(bank|account|card|cvv|pin|aadhaar|aadhar|pan)\s*(number|no\.?|details?|detail)\b/,
  /\b(crypto|bitcoin|forex|trading|invest(ment)?|gift ?card|lottery|loan|processing fee|customs|parcel|visa fee)\b/,
  /பணம்.{0,15}(அனுப்பு|கொடு)|ஜிபே|போன்பே|ஓடிபி/,
];

const PHONE_RE = /(?:\d[\s.\-()]*){8,}\d/g; // any 9+ digits (spaces/dots/dashes allowed)
const DIGITWORDS_RE = /(?:\b(?:zero|zeero|one|two|three|four|five|six|seven|eight|nine|oh|sunnam|onnu|ondru|rendu|moonu|munnu|naalu|anju|aaru|yezhu|ezhu|ettu|onbadhu|ombodhu)\b[\s,.\-]*){6,}/gi;
const TA_DIGITS = { '௦': '0', '௧': '1', '௨': '2', '௩': '3', '௪': '4', '௫': '5', '௬': '6', '௭': '7', '௮': '8', '௯': '9', '०': '0', '१': '1', '२': '2', '३': '3', '४': '4', '५': '5', '६': '6', '७': '7', '८': '8', '९': '9' };
const asciiDigits = (t) => String(t || '').replace(/[௦-௯०-९]/g, (c) => TA_DIGITS[c] || c);
const EMAIL_RE = /[a-z0-9._%+-]+\s*@\s*[a-z0-9.-]+\s*\.\s*[a-z]{2,}/gi;
const URL_RE = /\b(?:https?:\/\/|www\.|wa\.me\/|t\.me\/|bit\.ly\/)\S+/gi;
const HANDLE_RE = /(?:\b(?:insta\w*|telegram|snap\w*|fb|facebook)\s*(?:id|username|handle)\s*[:\-=]?\s*@?[\w.]{3,}|(?<![\w.])@[\w.]{3,})/gi;

function latinRe(word) {
  const letters = word.split('').map((c) => esc(c) + '+');
  const joiner = word.length >= 4 ? '[\\s._*\\-]{0,2}' : '';
  return new RegExp('(?<![a-z])' + letters.join(joiner) + '(?![a-z])', 'i');
}
const ABUSE_RES = [...new Set(ABUSE_LATIN)].map(latinRe);
const SEXUAL_RES = SEXUAL_LATIN.map(latinRe);

function norm(t) {
  return String(t || '').normalize('NFKC').replace(ZW, '').toLowerCase()
    .replace(/0/g, 'o').replace(/\$/g, 's').replace(/@(?=[a-z]{2,})/g, (m) => m); // light leet; '@' kept for handles
}
// leet-fold only for word checks (not for phone detection)
function leet(t) { return t.replace(/1/g, 'i').replace(/3/g, 'e').replace(/4/g, 'a').replace(/5/g, 's').replace(/7/g, 't'); }

export function ruleCheck(rawText) {
  const original = asciiDigits(rawText);
  const base = norm(original);
  const words = leet(base);
  const flags = [];
  let level = 'ok'; // ok | soft | block

  if (ABUSE_RES.some((r) => r.test(words)) || ABUSE_TAMIL.some((w) => base.includes(w))) { flags.push('abuse'); level = 'block'; }
  if (THREAT_RE.some((r) => r.test(words))) { flags.push('threat'); level = 'block'; }
  if (SEXUAL_RES.some((r) => r.test(words))) { flags.push('sexual'); level = 'block'; }

  let soft = false;
  if (level === 'ok') {
    if (SCAM_RE.some((r) => r.test(words))) { flags.push('scam'); soft = true; }
    if (SOFT_SEXUAL_RES.some((r) => r.test(words))) { flags.push('sexual_soft'); soft = true; }
    if (soft) level = 'soft';
  }

  // contact details
  let masked = original;
  const hasPhone = PHONE_RE.test(original) || DIGITWORDS_RE.test(original); PHONE_RE.lastIndex = 0; DIGITWORDS_RE.lastIndex = 0;
  const hasLink = URL_RE.test(original) || EMAIL_RE.test(original) || HANDLE_RE.test(original);
  URL_RE.lastIndex = 0; EMAIL_RE.lastIndex = 0; HANDLE_RE.lastIndex = 0;
  const contact = { phone: hasPhone, link: hasLink };
  if (hasPhone || hasLink) flags.push('contact');

  return { level, flags, contact, original };
}

// ---- split-number protection (number sent in 2-3 pieces)
export function digitInfo(text) {
  const t = asciiDigits(text);
  const digits = (t.match(/\d/g) || []).length;
  const rest = t.replace(/[\s\d.\-()+,]/g, '').length;
  return { digits, heavy: digits >= 3 && digits >= rest };
}
export function maskDigitRuns(text) {
  return asciiDigits(text).replace(/(?:\d[\s.\-()]*){2,}\d/g, '••• hidden •••');
}

export function maskContact(text, { phone = true, link = true } = {}) {
  let t = asciiDigits(text);
  if (link) t = t.replace(URL_RE, '••• link hidden •••').replace(EMAIL_RE, '••• email hidden •••').replace(HANDLE_RE, '••• id hidden •••');
  if (phone) t = t.replace(PHONE_RE, '••• number hidden •••').replace(DIGITWORDS_RE, '••• number hidden ••• ');
  return t;
}

// ---- optional AI second opinion (only for doubtful messages). Returns 'safe' | 'scam' | 'abuse' | 'sexual' | 'threat' | null
function aiCfg() {
  if (process.env.CHAT_AI_MODERATION === 'off') return null;
  const provider = String(process.env.AI_PROVIDER || '').toLowerCase();
  if (provider === 'builtin') return null;
  const PRESETS = { gemini: 'https://generativelanguage.googleapis.com/v1beta/openai', groq: 'https://api.groq.com/openai/v1', openrouter: 'https://openrouter.ai/api/v1', openai: 'https://api.openai.com/v1' };
  const base = process.env.AI_BASE_URL || PRESETS[provider];
  const key = process.env.AI_API_KEY || (provider === 'gemini' && process.env.GEMINI_API_KEY) || (provider === 'groq' && process.env.GROQ_API_KEY) || (provider === 'openrouter' && process.env.OPENROUTER_API_KEY) || '';
  if (base && key && process.env.AI_CHAT_MODEL) return { kind: 'openai', base: base.replace(/\/$/, ''), key, model: process.env.AI_CHAT_MODEL };
  if (process.env.ANTHROPIC_API_KEY) return { kind: 'anthropic', key: process.env.ANTHROPIC_API_KEY, model: process.env.AI_CHAT_MODEL || 'claude-haiku-5-5' };
  return null;
}
const AI_SYSTEM = 'You moderate chat between two strangers on an Indian (Tamil) matrimony site. Messages may be Tamil, English or Tanglish. ' +
  'Classify the message with ONE word: safe, scam (asks for money, OTP, bank/UPI/card details, investment, fees), abuse (insults, harassment), ' +
  'sexual (explicit or pressure for intimate photos/video), threat. Normal wedding talk (family, job, salary, horoscope, meeting) is safe. Reply with the single word only.';

export async function aiReview(text) {
  const cfg = aiCfg();
  if (!cfg) return null;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 3000);
  try {
    let out = '';
    if (cfg.kind === 'anthropic') {
      const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', signal: ctl.signal, headers: { 'content-type': 'application/json', 'x-api-key': cfg.key, 'anthropic-version': '2023-06-01' }, body: JSON.stringify({ model: cfg.model, max_tokens: 6, system: AI_SYSTEM, messages: [{ role: 'user', content: String(text).slice(0, 600) }] }) });
      const j = await r.json(); out = j?.content?.[0]?.text || '';
    } else {
      const r = await fetch(`${cfg.base}/chat/completions`, { method: 'POST', signal: ctl.signal, headers: { 'content-type': 'application/json', Authorization: `Bearer ${cfg.key}` }, body: JSON.stringify({ model: cfg.model, max_tokens: 6, messages: [{ role: 'system', content: AI_SYSTEM }, { role: 'user', content: String(text).slice(0, 600) }] }) });
      const j = await r.json(); out = j?.choices?.[0]?.message?.content || '';
    }
    const w = String(out).toLowerCase().match(/safe|scam|abuse|sexual|threat/);
    return w ? w[0] : null;
  } catch { return null; } finally { clearTimeout(timer); }
}

// Photo check (Anthropic vision only). Returns 'safe' | 'nudity' | 'contact' | null (unknown => allow)
export async function aiImageReview(url) {
  if (process.env.CHAT_AI_MODERATION === 'off' || !process.env.ANTHROPIC_API_KEY) return null;
  if (!/^https:\/\//i.test(String(url || ''))) return null;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 6000);
  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST', signal: ctl.signal,
      headers: { 'content-type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        model: process.env.AI_CHAT_MODEL || 'claude-haiku-5-5', max_tokens: 6,
        system: 'You moderate photos sent in a matrimony chat. Answer ONE word: nudity (nude, sexual or explicit), contact (a phone number, UPI/QR, email or social-media id is visible as text), or safe. Normal portraits, family, outdoor, wedding photos are safe.',
        messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'url', url } }, { type: 'text', text: 'Classify this photo.' }] }],
      }),
    });
    const j = await r.json();
    const w = String(j?.content?.[0]?.text || '').toLowerCase().match(/nudity|contact|safe/);
    return w ? w[0] : null;
  } catch { return null; } finally { clearTimeout(timer); }
}

export const BLOCK_MESSAGES = {
  abuse: 'Mariyaadhaiyaana vaarthaigal mattum payanpaduthunga. Indha message anuppa mudiyaadhu.',
  threat: 'Mirattal / threat messages anumathi illai. Thodarndhaal account block aagum.',
  sexual: 'Idhu maadhiri message anumathi illai. Mariyaadhaiyaa pesunga.',
};
