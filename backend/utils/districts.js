// utils/districts.js — "Karaikudi" should also find people whose DISTRICT (the admin dropdown field) is Sivagangai.
//  • the 38 Tamil Nadu districts with their head-quarter position + other spellings
//  • the district dropdown is an admin "registration field": its key / options are read from the registration_fields table
//    (any field whose key or label mentions "district" / "மாவட்டம்"), so no key has to be hard-coded
//  • a town belongs to the nearest district HQ (and to the next one too when they are almost equally close - border towns)
import supabase from '../supabaseClient.js';
import { matchCity, distanceKm, norm } from './cities.js';

const RAW = `Ariyalur|11.14|79.08|அரியலூர்
Chengalpattu|12.69|79.98|Chengalpet,செங்கல்பட்டு
Chennai|13.08|80.27|Madras,சென்னை
Coimbatore|11.00|76.96|Kovai,கோயம்புத்தூர்,கோவை
Cuddalore|11.75|79.77|Kadalur,கடலூர்
Dharmapuri|12.13|78.16|தர்மபுரி
Dindigul|10.36|77.98|திண்டுக்கல்
Erode|11.34|77.72|ஈரோடு
Kallakurichi|11.74|78.96|கள்ளக்குறிச்சி
Kancheepuram|12.83|79.70|Kanchipuram,காஞ்சிபுரம்
Kanyakumari|8.18|77.43|Kanniyakumari,Nagercoil,கன்னியாகுமரி
Karur|10.96|78.08|கரூர்
Krishnagiri|12.52|78.21|கிருஷ்ணகிரி
Madurai|9.92|78.12|மதுரை
Mayiladuthurai|11.10|79.65|Mayavaram,மயிலாடுதுறை
Nagapattinam|10.77|79.84|Nagai,நாகப்பட்டினம்
Namakkal|11.22|78.17|நாமக்கல்
Nilgiris|11.41|76.69|The Nilgiris,Ooty,Udhagamandalam,நீலகிரி
Perambalur|11.23|78.88|பெரம்பலூர்
Pudukkottai|10.38|78.82|Pudukottai,புதுக்கோட்டை
Ramanathapuram|9.37|78.83|Ramnad,இராமநாதபுரம்,ராமநாதபுரம்
Ranipet|12.93|79.33|Ranipettai,இராணிப்பேட்டை,ராணிப்பேட்டை
Salem|11.66|78.15|சேலம்
Sivagangai|9.85|78.48|Sivaganga,Sivagangai,சிவகங்கை
Tenkasi|8.96|77.31|தென்காசி
Thanjavur|10.79|79.14|Tanjore,தஞ்சாவூர்
Theni|10.01|77.48|தேனி
Thoothukudi|8.76|78.13|Tuticorin,தூத்துக்குடி
Tiruchirappalli|10.79|78.70|Trichy,Tiruchi,Tiruchirapalli,திருச்சிராப்பள்ளி,திருச்சி
Tirunelveli|8.73|77.70|Nellai,Thirunelveli,திருநெல்வேலி
Tirupathur|12.50|78.57|Tirupattur,திருப்பத்தூர்
Tiruppur|11.11|77.34|Tirupur,திருப்பூர்
Tiruvallur|13.14|79.91|Thiruvallur,திருவள்ளூர்
Tiruvannamalai|12.23|79.07|Thiruvannamalai,திருவண்ணாமலை
Tiruvarur|10.77|79.64|Thiruvarur,திருவாரூர்
Vellore|12.92|79.13|வேலூர்
Viluppuram|11.94|79.49|Villupuram,Vilupuram,விழுப்புரம்
Virudhunagar|9.59|77.96|Virudunagar,விருதுநகர்`;

const TA = /[\u0B80-\u0BFF]/;
export const DISTRICTS = RAW.split('\n').map((ln) => {
  const [name, lat, lng, al] = ln.split('|');
  const aliases = [...new Set([name, ...(al ? al.split(',') : [])].map((x) => x.trim()).filter(Boolean))];
  return { name, lat: Number(lat), lng: Number(lng), aliases, keys: aliases.map(norm).filter(Boolean) };
});

// which district(s) does this text mean?  "Sivagangai" -> Sivagangai;  "Karaikudi" -> Sivagangai (+ Pudukkottai, the border neighbour)
export function districtsFor(text) {
  const t = String(text || '').trim();
  if (!t) return [];
  const pieces = t.split(/[,/\-]+/).map((x) => x.replace(/\b(district|dt|dist)\b|மாவட்டம்/gi, '').trim()).filter(Boolean);
  const direct = DISTRICTS.filter((d) => pieces.some((p) => d.keys.includes(norm(p))));
  if (direct.length) return direct;
  const c = matchCity(t);
  if (!c) return [];
  const ranked = DISTRICTS.map((d) => ({ d, km: distanceKm(c, d) })).sort((a, b) => a.km - b.km);
  return ranked.filter((r) => r.km <= ranked[0].km + 20).slice(0, 3).map((r) => r.d);
}

// ---- the admin's "District" dropdown field (key + the exact option spellings) ----
let cache = { at: 0, val: { keys: ['district'], options: [] } };
async function districtField() {
  if (Date.now() - cache.at < 10 * 60 * 1000) return cache.val;
  try {
    const { data, error } = await supabase.from('registration_fields').select('field_key, label, options');
    if (error) throw error;
    const hits = (data || []).filter((f) => /district|மாவட்ட|zilla/i.test(`${f.field_key} ${f.label}`));
    const keys = [...new Set(['district', ...hits.map((f) => String(f.field_key || ''))])].filter((k) => /^[A-Za-z0-9_]{1,40}$/.test(k));
    const options = hits.flatMap((f) => {
      let o = f.options;
      if (typeof o === 'string') { try { o = JSON.parse(o); } catch { o = o.split(','); } }
      return Array.isArray(o) ? o.map((x) => String((x && (x.value || x.label)) || x).trim()).filter(Boolean) : [];
    });
    cache = { at: Date.now(), val: { keys, options } };
  } catch { cache = { at: Date.now() - 9 * 60 * 1000, val: cache.val }; } // retry in a minute; keep the last good value
  return cache.val;
}

// -> { terms: ['Sivagangai','Sivaganga','சிவகங்கை', ...], keys: ['district'] }   (empty terms when the text is no place we know)
export async function districtSearchTerms(text) {
  const ds = districtsFor(text);
  if (!ds.length) return { terms: [], keys: [] };
  const f = await districtField();
  const terms = new Set();
  ds.forEach((d) => {
    d.aliases.forEach((a) => { if (TA.test(a) || a.length >= 4) terms.add(a); });
    const stem = norm(d.name).slice(0, 5);
    f.options.forEach((o) => { const k = norm(o); if (d.keys.includes(k) || (stem.length >= 4 && k.startsWith(stem))) terms.add(o); });
  });
  return { terms: [...terms].slice(0, 14), keys: f.keys.slice(0, 3) };
}
