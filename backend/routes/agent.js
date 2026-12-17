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
    const { data } = await supabaseAdmin.from('users').select('id, role, name, agent_max_profiles, is_suspended, agent_rules').eq('id', req.userId).maybeSingle();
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
    res.json({ rules: req.me.agent_rules || {}, profiles, report: { profiles: profiles.length, limit: req.me.agent_max_profiles || null, ...total } });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/profiles', needAgent, async (req, res) => {
  const b = req.body || {};
  try {
    if (req.me.role !== 'admin' && (req.me.agent_rules || {}).create_profiles === false) return res.status(403).json({ error: 'Admin has turned off profile creation for your account.' });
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
    if (req.me.role !== 'admin' && (req.me.agent_rules || {}).delete_profiles === false) return res.status(403).json({ error: 'Admin has turned off deleting profiles for your account.' });
    const { data: p } = await supabaseAdmin.from('users').select('id, is_managed, managed_by').eq('id', req.params.id).maybeSingle();
    if (!p || !p.is_managed || (req.me.role !== 'admin' && p.managed_by !== req.userId)) return res.status(403).json({ error: 'Not your profile' });
    await supabaseAdmin.auth.admin.deleteUser(p.id).catch(() => {});
    await supabaseAdmin.from('users').delete().eq('id', p.id);
    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ---------------- ADMIN: rules, permissions & plan of one agent ----------------
const RULE_KEYS = ['create_profiles', 'edit_profiles', 'delete_profiles', 'chat', 'interests', 'search'];
// standard member permissions (same keys as the plan / "User permissions" page) the admin can switch on for an agent
const PERM_KEYS = ['can_view_paid_profiles', 'contact_access', 'see_full_photo', 'advanced_search', 'see_horoscope', 'see_income', 'see_dob', 'unlimited_chat', 'interest_to_anyone', 'see_visitors'];

router.get('/admin/agents/:id/rules', needAdmin, async (req, res) => {
  try {
    const { data: u } = await supabaseAdmin.from('users').select('agent_rules, custom_permissions').eq('id', req.params.id).eq('role', 'agent').maybeSingle();
    if (!u) return res.status(404).json({ error: 'Agent not found' });
    const { data: sub } = await supabaseAdmin.from('subscriptions').select('plan, expires_at').eq('user_id', req.params.id).eq('status', 'active').gte('expires_at', new Date().toISOString()).order('created_at', { ascending: false }).limit(1).maybeSingle();
    const { data: plans } = await supabaseAdmin.from('membership_plans').select('name, duration_days').eq('is_active', true).order('display_order', { ascending: true });
    const rules = {}; RULE_KEYS.forEach((k) => { rules[k] = (u.agent_rules || {})[k] !== false; });
    const perms = {}; PERM_KEYS.forEach((k) => { perms[k] = (u.custom_permissions || {})[k] === true; });
    res.json({ rules, perms, plan: sub || null, plans: (plans || []).filter((p) => String(p.name).toLowerCase() !== 'free') });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.put('/admin/agents/:id/rules', needAdmin, async (req, res) => {
  try {
    const b = req.body || {};
    const { data: u } = await supabaseAdmin.from('users').select('agent_rules, custom_permissions').eq('id', req.params.id).eq('role', 'agent').maybeSingle();
    if (!u) return res.status(404).json({ error: 'Agent not found' });
    const rules = { ...(u.agent_rules || {}) };
    RULE_KEYS.forEach((k) => { if (k in (b.rules || {})) rules[k] = !!b.rules[k]; });
    const custom = { ...(u.custom_permissions || {}) };
    PERM_KEYS.forEach((k) => { if (k in (b.perms || {})) { if (b.perms[k]) custom[k] = true; else delete custom[k]; } });
    const { error } = await supabaseAdmin.from('users').update({ agent_rules: rules, custom_permissions: custom }).eq('id', req.params.id);
    if (error) throw error;
    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// admin gives a paid plan (from membership_plans) to ANY member / agent
router.post('/admin/grant-plan/:userId', needAdmin, async (req, res) => {
  try {
    const name = clean(req.body?.plan, 60);
    const { data: plan } = await supabaseAdmin.from('membership_plans').select('name, duration_days').ilike('name', String(name || '').replace(/[\\%_]/g, '\\$&')).limit(1).maybeSingle();
    if (!plan || String(plan.name).toLowerCase() === 'free') return res.status(400).json({ error: 'Plan not found' });
    const days = Math.min(3650, Math.max(1, Math.floor(+req.body?.days || plan.duration_days || 30)));
    const now = new Date(); const exp = new Date(now.getTime() + days * 86400000);
    await supabaseAdmin.from('subscriptions').update({ status: 'cancelled', updated_at: now.toISOString() }).eq('user_id', req.params.userId).eq('status', 'active');
    const { error } = await supabaseAdmin.from('subscriptions').insert([{ user_id: req.params.userId, plan: plan.name, status: 'active', amount: 0, started_at: now.toISOString(), expires_at: exp.toISOString(), payment_id: `GIFT_${Date.now()}` }]);
    if (error) throw error;
    res.json({ success: true, message: `${plan.name} given for ${days} days` });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.delete('/admin/grant-plan/:userId', needAdmin, async (req, res) => {
  try {
    await supabaseAdmin.from('subscriptions').update({ status: 'cancelled', updated_at: new Date().toISOString() }).eq('user_id', req.params.userId).eq('status', 'active');
    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

export default router;
