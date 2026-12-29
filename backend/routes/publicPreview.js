// routes/publicPreview.js — mounted inside profile.js at /profile/public
//   GET /profile/public/search       a SMALL teaser list for visitors who are not logged in
//   GET /profile/public/profile/:id  a teaser of one profile
// 🔒 What a visitor NEVER gets: real photo URL (always the blurred "locked" picture), phone, e-mail, full name, bio, income,
//    horoscope, family details, exact address. Only profiles whose owner allows "everyone" are shown. Rate limited.
import express from 'express';
import rateLimit from 'express-rate-limit';
import { createClient } from '@supabase/supabase-js';
import dotenv from 'dotenv';
import { LOCKED_PHOTO_URL } from '../utils/privacy.js';
import { safeFilterText } from '../utils/sanitize.js';
import { placeVariants, nearbyPlaceTerms } from '../utils/cities.js';
import { agentCardsFor } from '../utils/agentInfo.js';
import { districtSearchTerms } from '../utils/districts.js';

dotenv.config();
const router = express.Router();
const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);

const limiter = rateLimit({ windowMs: 60 * 1000, max: 40, message: { error: 'Too many requests. Please slow down.' }, standardHeaders: true, legacyHeaders: false });
router.use(limiter);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHOW = 12;
const COLS = 'id, name, age, dob, gender, location, custom_fields, community, religion, education, occupation, marital_status, mother_tongue, is_verified, is_managed, boost_expires_at';

const ageOf = (u) => {
  if (u.age && u.age > 0) return u.age;
  if (!u.dob) return null;
  const d = new Date(u.dob); if (isNaN(d)) return null;
  const n = new Date(); let a = n.getFullYear() - d.getFullYear();
  if (n < new Date(n.getFullYear(), d.getMonth(), d.getDate())) a--;
  return a > 0 && a < 100 ? a : null;
};
const firstName = (n) => String(n || '').trim().split(/\s+/)[0].slice(0, 14) || 'Member';
const city = (l) => String(l || '').split(',')[0].trim().slice(0, 40);
const cut = (v, n) => (v ? String(v).slice(0, n) : null);

function teaser(u, agent) {
  return {
    id: u.id, name: firstName(u.name), age: ageOf(u), gender: u.gender, location: city(u.location), community: cut(u.community, 30),
    education: cut(u.education, 40), occupation: cut(u.occupation, 40), is_verified: !!u.is_verified,
    photo_url: LOCKED_PHOTO_URL, agent: agent || null,
  };
}
// same rules for list + detail: not suspended, not an agent/admin login, owner allows "everyone"
const visible = (q) => q.not('is_suspended', 'is', true).or('role.is.null,role.not.in.(agent,admin)').or('profile_visibility.is.null,profile_visibility.eq.everyone').not('name', 'is', null).not('gender', 'is', null);

router.get('/search', async (req, res) => {
  try {
    const { gender, age_min, age_max, location, community } = req.query;
    let q = visible(db.from('users').select(COLS));
    if (gender === 'male' || gender === 'female') q = q.ilike('gender', gender); // stored as Male / male / MALE
    const loc = safeFilterText(String(location || '').slice(0, 60));
    if (loc) {
      const around = nearbyPlaceTerms(loc).map((x) => safeFilterText(x)).filter((x) => x && x.length >= 3);
      const terms = [...new Set([...placeVariants(loc).map((x) => safeFilterText(x)).filter(Boolean), ...around])].slice(0, 20);
      const conds = terms.map((x) => `location.ilike.%${x}%`);
      const dist = await districtSearchTerms(loc);
      dist.terms.map((x) => safeFilterText(x)).filter(Boolean).forEach((x) => {
        conds.push(`location.ilike.%${x}%`);
        dist.keys.forEach((k) => conds.push(`custom_fields->>${k}.ilike.%${x}%`));
      });
      q = q.or(conds.join(','));
    }
    const com = safeFilterText(String(community || '').slice(0, 40));
    if (com) q = q.ilike('community', `%${com}%`);
    const { data, error } = await q.order('boost_expires_at', { ascending: false, nullsFirst: false }).order('is_verified', { ascending: false, nullsFirst: false }).order('id', { ascending: true }).limit(120);
    if (error) throw error;
    const lo = parseInt(age_min, 10); const hi = parseInt(age_max, 10);
    const rows = (data || []).filter((u) => {
      const a = ageOf(u); if (!a) return true; // age not filled in: still show (same as the logged-in search)
      if (Number.isFinite(lo) && a < lo) return false;
      if (Number.isFinite(hi) && a > hi) return false;
      return true;
    });
    const page = rows.slice(0, SHOW);
    const cards = await agentCardsFor(page.filter((u) => u.is_managed).map((u) => u.id));
    res.json({ results: page.map((u) => teaser(u, cards[u.id])), total: rows.length, more: Math.max(0, rows.length - page.length), locked: true });
  } catch (e) { console.error('public search:', e.message); res.status(500).json({ error: 'Could not load profiles', reason: String(e && e.message || '').slice(0, 140) }); }
});

router.get('/profile/:id', async (req, res) => {
  try {
    const id = String(req.params.id || '');
    if (!UUID.test(id)) return res.status(400).json({ error: 'Invalid profile' });
    const { data: u, error } = await visible(db.from('users').select(COLS)).eq('id', id).maybeSingle();
    if (error) throw error;
    if (!u) return res.status(404).json({ error: 'Profile not found' });
    const cards = u.is_managed ? await agentCardsFor([u.id]) : {};
    res.json({
      profile: { ...teaser(u, cards[u.id]), religion: cut(u.religion, 30), marital_status: cut(u.marital_status, 30), mother_tongue: cut(u.mother_tongue, 30) },
      locked: ['Clear photos', 'Full name & about', 'Family details', 'Horoscope & porutham', 'Chat and contact'],
    });
  } catch (e) { console.error('public profile:', e.message); res.status(500).json({ error: 'Could not load profile', reason: String(e && e.message || '').slice(0, 140) }); }
});

export default router;
