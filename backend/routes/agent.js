// backend/routes/agent.js  — Broker / Agent accounts
//   Admin:  create agents, list them, set a profile limit, suspend
//   Agent:  create + list + delete the profiles they manage, see a simple report
// (Editing a managed profile, photos, interests and chat all go through the normal routes using "act as".)
import express from 'express';
import crypto from 'crypto';
import { createClient } from '@supabase/supabase-js';
import dotenv from 'dotenv';
import { requireAuth } from '../utils/auth.js';

dotenv.config();
const router = express.Router();
const supabaseAdmin = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);

const clean = (v, n = 120) => (v == null ? null : String(v).replace(/[\u0000-\u001F<>]/g, ' ').trim().slice(0, n) || null);
const calcAge = (dob) => { if (!dob) return null; const a = Math.floor((Date.now() - new Date(dob).getTime()) / 31557600000); return a > 0 && a < 120 ? a : null; };
const strongPassword = () => crypto.randomBytes(18).toString('base64url') + 'aA1';

async function loadMe(req, res, next) {
  try {
    const { data } = await supabaseAdmin.from('users').select('id, role, name, agent_max_profiles, is_suspended').eq('id', req.userId).maybeSingle();
    if (!data) return res.status(403).json({ error: 'Not allowed' });
    req.me = data; next();
  } catch (e) { res.status(500).json({ error: 'Check failed' }); }
}
const needAdmin = [requireAuth, loadMe, (req, res, next) => (req.me.role === 'admin' ? next() : res.status(403).json({ error: 'Admin only' }))];
const needAgent = [requireAuth, loadMe, (req, res, next) => (['agent', 'admin'].includes(req.me.role) ? next() : res.status(403).json({ error: 'Agent only' }))];

// ---------------- ADMIN: agents ----------------
router.post('/admin/agents', needAdmin, async (req, res) => {
  const b = req.body || {};
  const email = clean(b.email, 120)?.toLowerCase();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Valid email required' });
  if (!b.password || String(b.password).length < 8 || !/[A-Za-z]/.test(b.password) || !/[0-9]/.test(b.password)) return res.status(400).json({ error: 'Password: 8+ characters with a letter and a number' });
  if (!clean(b.name, 60)) return res.status(400).json({ error: 'Name required' });
  let id = null;
  try {
    const { data, error } = await supabaseAdmin.auth.admin.createUser({ email, password: String(b.password), email_confirm: true });
    if (error) throw error;
    id = data.user.id;
    const { error: dbErr } = await supabaseAdmin.from('users').upsert([{
      id, email, name: clean(b.name, 60), role: 'agent', mobile: clean(b.mobile, 15),
      agent_max_profiles: Number.isFinite(+b.max_profiles) && +b.max_profiles > 0 ? Math.floor(+b.max_profiles) : null,
      agent_note: clean(b.note, 200), updated_at: new Date().toISOString(),
    }]);
    if (dbErr) { await supabaseAdmin.auth.admin.deleteUser(id).catch(() => {}); throw dbErr; }
    res.json({ success: true, id });
  } catch (e) { res.status(400).json({ error: e.message || 'Could not create agent' }); }
});

router.get('/admin/agents', needAdmin, async (req, res) => {
  try {
    const { data: agents } = await supabaseAdmin.from('users').select('id, name, email, mobile, is_suspended, agent_max_profiles, agent_note, created_at').eq('role', 'agent').order('created_at', { ascending: false });
    const ids = (agents || []).map((a) => a.id);
    const counts = {};
    if (ids.length) {
      const { data: prof } = await supabaseAdmin.from('users').select('managed_by').in('managed_by', ids);
      (prof || []).forEach((p) => { counts[p.managed_by] = (counts[p.managed_by] || 0) + 1; });
    }
    res.json({ agents: (agents || []).map((a) => ({ ...a, profiles: counts[a.id] || 0 })) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.patch('/admin/agents/:id', needAdmin, async (req, res) => {
  try {
    const b = req.body || {}; const up = {};
    if ('max_profiles' in b) up.agent_max_profiles = Number.isFinite(+b.max_profiles) && +b.max_profiles > 0 ? Math.floor(+b.max_profiles) : null;
    if ('is_suspended' in b) up.is_suspended = !!b.is_suspended;
    if ('note' in b) up.agent_note = clean(b.note, 200);
    const { error } = await supabaseAdmin.from('users').update(up).eq('id', req.params.id).eq('role', 'agent');
    if (error) throw error;
    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// admin: every managed profile (who manages it)
router.get('/admin/profiles', needAdmin, async (req, res) => {
  try {
    const { data } = await supabaseAdmin.from('users').select('id, name, gender, age, community, photo_url, managed_by, created_at').eq('is_managed', true).order('created_at', { ascending: false }).limit(300);
    res.json({ profiles: data || [] });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ---------------- AGENT: own profiles ----------------
router.get('/profiles', needAgent, async (req, res) => {
  try {
    let q = supabaseAdmin.from('users').select('id, name, gender, age, dob, community, location, occupation, education, photo_url, is_verified, is_suspended, created_at').eq('is_managed', true).order('created_at', { ascending: false });
    if (req.me.role !== 'admin') q = q.eq('managed_by', req.userId);
    const { data } = await q.limit(500);
    const ids = (data || []).map((p) => p.id);
    const stats = {};
    ids.forEach((i) => { stats[i] = { received: 0, pending: 0, accepted: 0, sent: 0 }; });
    if (ids.length) {
      const [{ data: rec }, { data: snt }] = await Promise.all([
        supabaseAdmin.from('interests').select('receiver_id, status').in('receiver_id', ids),
        supabaseAdmin.from('interests').select('sender_id').in('sender_id', ids),
      ]);
      (rec || []).forEach((r) => { const s = stats[r.receiver_id]; if (!s) return; s.received++; if (r.status === 'pending') s.pending++; if (['accepted', 'matched'].includes(r.status)) s.accepted++; });
      (snt || []).forEach((r) => { if (stats[r.sender_id]) stats[r.sender_id].sent++; });
    }
    const profiles = (data || []).map((p) => ({ ...p, age: p.age || calcAge(p.dob), stats: stats[p.id] }));
    const total = profiles.reduce((a, p) => ({ received: a.received + p.stats.received, pending: a.pending + p.stats.pending, accepted: a.accepted + p.stats.accepted, sent: a.sent + p.stats.sent }), { received: 0, pending: 0, accepted: 0, sent: 0 });
    res.json({ profiles, report: { profiles: profiles.length, limit: req.me.agent_max_profiles || null, ...total } });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/profiles', needAgent, async (req, res) => {
  const b = req.body || {};
  try {
    if (req.me.agent_max_profiles && req.me.role !== 'admin') {
      const { count } = await supabaseAdmin.from('users').select('id', { count: 'exact', head: true }).eq('managed_by', req.userId);
      if ((count || 0) >= req.me.agent_max_profiles) return res.status(403).json({ error: `Profile limit reached (${req.me.agent_max_profiles}). Ask admin to increase it.` });
    }
    const name = clean(b.name, 50); const gender = String(b.gender || '').toLowerCase();
    if (!name || name.length < 2) return res.status(400).json({ error: 'Name required' });
    if (!['male', 'female'].includes(gender)) return res.status(400).json({ error: 'Gender required' });
    const age = calcAge(b.dob);
    if (!b.dob || !age || age < 18) return res.status(400).json({ error: 'Valid date of birth (18+) required' });
    const mobile = b.mobile ? String(b.mobile).replace(/\D/g, '') : null;
    if (mobile && !/^[0-9]{10}$/.test(mobile)) return res.status(400).json({ error: 'Mobile must be 10 digits' });

    // no one logs in to a managed profile, so it gets a private, unusable login behind the scenes
    const email = `managed-${crypto.randomUUID()}@managed.vivaha.app`;
    const { data: au, error: ae } = await supabaseAdmin.auth.admin.createUser({ email, password: strongPassword(), email_confirm: true });
    if (ae) throw ae;
    const id = au.user.id;
    const row = {
      id, email, role: 'user', is_managed: true, managed_by: req.userId,
      profile_for: clean(b.profile_for, 30) || 'Client', name, gender, dob: b.dob, age,
      marital_status: clean(b.marital_status, 30) || 'Never Married', mother_tongue: clean(b.mother_tongue, 30) || 'Tamil',
      religion: clean(b.religion, 30) || 'Hindu', community: clean(b.community, 60), caste: clean(b.caste, 60) || clean(b.community, 60),
      location: clean(b.location, 60), education: clean(b.education, 80), occupation: clean(b.occupation, 80), income: clean(b.income, 40),
      rasi: clean(b.rasi, 30), nakshatra: clean(b.nakshatra, 30), bio: clean(b.bio, 500), mobile, custom_fields: {}, updated_at: new Date().toISOString(),
    };
    const { data, error } = await supabaseAdmin.from('users').upsert([row]).select().single();
    if (error) { await supabaseAdmin.auth.admin.deleteUser(id).catch(() => {}); throw error; }
    res.json({ profile: data });
  } catch (e) { res.status(400).json({ error: e.message || 'Could not create profile' }); }
});

router.delete('/profiles/:id', needAgent, async (req, res) => {
  try {
    const { data: p } = await supabaseAdmin.from('users').select('id, is_managed, managed_by').eq('id', req.params.id).maybeSingle();
    if (!p || !p.is_managed || (req.me.role !== 'admin' && p.managed_by !== req.userId)) return res.status(403).json({ error: 'Not your profile' });
    await supabaseAdmin.auth.admin.deleteUser(p.id).catch(() => {});
    await supabaseAdmin.from('users').delete().eq('id', p.id);
    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

export default router;
