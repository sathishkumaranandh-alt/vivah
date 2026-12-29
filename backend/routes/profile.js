import { matchPorutham } from '../utils/porutham.js';
import { filterByProfileVisibility } from '../utils/visibility.js';
import express from 'express';
import { createClient } from '@supabase/supabase-js';
import dotenv from 'dotenv';
import { sendTelegram } from '../utils/telegram.js';
import { requireAdmin, requireAuth } from '../utils/auth.js';
import { validate, profileUpdateSchema } from '../utils/validators.js';
import { publicUser, LOCKED_PHOTO_URL, MATCH_STATUSES } from '../utils/privacy.js'; // 🛡️ Added
import { getEffectivePermissions, planLocks, getActiveSubscription as planActiveSubscription } from '../utils/plan.js'; // 🧩 admin-plan permissions (single source of truth)
import { safeFilterText, isOwnPhotoUrl } from '../utils/sanitize.js';
import { placeVariants, nearbyPlaceTerms } from '../utils/cities.js';
import { districtSearchTerms } from '../utils/districts.js';
import { agentCardsFor } from '../utils/agentInfo.js';
import { inAppNotify } from '../utils/notify.js';
import publicPreview from './publicPreview.js'; // 👀 logged-out teaser (blurred photos, limited details)

// 🔒 Horoscope-type custom fields (Form Builder) are hidden when the viewer's plan has no 'see_horoscope'
const HORO_CUSTOM = /^(dosham|dosam|birth_?time|birth_?place|lagna|lagnam|jathagam|horoscope_)/i;
function stripHoroCustom(cf) {
  if (!cf || typeof cf !== 'object') return cf;
  const out = {};
  for (const k of Object.keys(cf)) { if (!HORO_CUSTOM.test(k)) out[k] = cf[k]; }
  return out;
}

dotenv.config();
// membership tier shown as a metal frame on profile cards: diamond > platinum > gold (any other paid plan)
const tierOfPlan = (name) => { const n = String(name || '').toLowerCase(); if (n.includes('diamond')) return 'diamond'; if (n.includes('platinum')) return 'platinum'; return 'gold'; };
const router = express.Router();
router.use('/public', publicPreview); // must stay before the '/:id' routes

const supabaseAdmin = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_KEY
);

// 🌏 City names: profiles may store the place in English OR Tamil. One search word matches every spelling.
const CITY_ALIASES = [
  ['chennai', 'madras', 'சென்னை'],
  ['coimbatore', 'kovai', 'கோயம்', 'கோவை'],
  ['madurai', 'மதுரை'],
  ['tiruchirappalli', 'trichy', 'tiruchi', 'tiruchirapalli', 'திருச்சி'],
  ['salem', 'சேலம்'],
  ['tirunelveli', 'nellai', 'திருநெல்வேலி', 'நெல்லை'],
  ['erode', 'ஈரோடு'],
  ['vellore', 'வேலூர்'],
  ['thanjavur', 'tanjore', 'தஞ்சாவூர்', 'தஞ்சை'],
  ['kanchipuram', 'kancheepuram', 'kanchi', 'காஞ்சி'],
  ['pondicherry', 'puducherry', 'pondy', 'புதுச்சேரி', 'பாண்டிச்சேரி'],
  ['mayiladuthurai', 'mayavaram', 'மயிலாடுதுறை'],
  ['tiruppur', 'tirupur', 'திருப்பூர்'],
  ['thoothukudi', 'tuticorin', 'தூத்துக்குடி'],
  ['nagercoil', 'நாகர்கோவில்'],
  ['kanyakumari', 'கன்னியாகுமரி'],
  ['dindigul', 'திண்டுக்கல்'],
  ['cuddalore', 'கடலூர்'],
  ['villupuram', 'viluppuram', 'விழுப்புரம்'],
  ['karur', 'கரூர்'],
  ['namakkal', 'நாமக்கல்'],
  ['dharmapuri', 'தர்மபுரி', 'தருமபுரி'],
  ['krishnagiri', 'கிருஷ்ணகிரி'],
  ['hosur', 'ஓசூர்'],
  ['bengaluru', 'bangalore', 'பெங்களூரு', 'பெங்களூர்'],
  ['kumbakonam', 'கும்பகோணம்'],
  ['sivakasi', 'சிவகாசி'],
  ['ramanathapuram', 'ராமநாதபுரம்'],
  ['pudukkottai', 'புதுக்கோட்டை'],
  ['tiruvannamalai', 'திருவண்ணாமலை'],
  ['virudhunagar', 'விருதுநகர்'],
  ['theni', 'தேனி'],
  ['ariyalur', 'அரியலூர்'],
  ['perambalur', 'பெரம்பலூர்'],
  ['nagapattinam', 'நாகப்பட்டினம்'],
  ['tiruvarur', 'திருவாரூர்'],
  ['chengalpattu', 'செங்கல்பட்டு'],
  ['tiruvallur', 'திருவள்ளூர்'],
  ['ooty', 'nilgiris', 'ஊட்டி', 'நீலகிரி'],
];
function expandLocationTerms(text) {
  const t = String(text || '').toLowerCase().trim();
  if (!t) return [];
  for (const group of CITY_ALIASES) {
    if (group.some((a) => a.toLowerCase() === t || (t.length >= 4 && a.toLowerCase().includes(t)) || (a.length >= 4 && t.includes(a.toLowerCase())))) return group;
  }
  return [text];
}

// 🌙 Rasi search: the Home page sends a short key (e.g. "kadagam"); profiles may hold English, Sanskrit or Tamil spellings.
const RASI_GROUPS = {
  mesham: ['mesh', 'aries', 'மேஷ'],
  rishabam: ['rishab', 'risab', 'taurus', 'ரிஷப'],
  mithunam: ['mithun', 'methun', 'gemini', 'மிதுன'],
  kadagam: ['kadag', 'katak', 'cancer', 'கடக'],
  simmam: ['simm', 'simha', 'leo', 'சிம்ம'],
  kanni: ['kanni', 'kanya', 'virgo', 'கன்னி'],
  thulam: ['thula', 'tula', 'libra', 'துலா'],
  viruchigam: ['viruch', 'vrisch', 'vrusch', 'scorpio', 'விருச்'],
  dhanusu: ['dhanus', 'dhanu', 'sagitt', 'தனுசு'],
  makaram: ['makar', 'capric', 'மகர'],
  kumbam: ['kumb', 'aquar', 'கும்ப'],
  meenam: ['meena', 'meen', 'pisces', 'மீன'],
};
function rasiAliases(q) {
  const t = String(q || '').trim().toLowerCase();
  if (!t) return [];
  for (const [key, list] of Object.entries(RASI_GROUPS)) {
    if (key === t || list.some((a) => a.toLowerCase() === t)) return list;
  }
  return [];
}

const escapeLike = (str) => str ? str.replace(/[%_,()]/g, '\\$&') : str;

const DEFAULT_FREE_PERMS = {
  daily_interests: 5, daily_recommendations: 5, max_photos: 3,
  advanced_search: false, see_visitors: false, unlimited_chat: false,
  profile_boost: false, contact_access: false, priority_support: false,
  see_dob: false, see_horoscope: false, see_income: false,
  interest_to_anyone: false, see_full_photo: false, request_photo: true,
  can_view_paid_profiles: false,
};

function perm(v) { return v === true || v === "true" || v === 1 || v === "1"; }

// 🛡️ Why is the photo locked? 'plan_upgrade' → viewer should upgrade; 'owner_privacy' → viewer should request.
function photoLockReasonOf(shouldBlur, freeViewingPaid, privacy, interacted) {
  if (!shouldBlur) return null;
  if (freeViewingPaid) return 'plan_upgrade';
  if (privacy === 'private') return 'owner_privacy';
  if (privacy === 'matches' && !interacted) return 'owner_privacy';
  return 'plan_upgrade';
}

// 🔒 "Matches only" privacy lock -> only a REAL match (see MATCH_STATUSES) unlocks it
async function areMatchedForPrivacy(a, b) {
  if (!a || !b) return false;
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!UUID.test(String(a)) || !UUID.test(String(b))) return false;
  try {
    const { data } = await supabaseAdmin.from('interests').select('status').or(`and(sender_id.eq.${a},receiver_id.eq.${b}),and(sender_id.eq.${b},receiver_id.eq.${a})`).in('status', MATCH_STATUSES).limit(1);
    return !!(data && data.length > 0);
  } catch { return false; }
}

async function hasInterestOrMatch(user1, user2) {
  try {
    const { data } = await supabaseAdmin.from('interests').select('status').or(`and(sender_id.eq.${user1},receiver_id.eq.${user2}),and(sender_id.eq.${user2},receiver_id.eq.${user1})`).in('status', ['pending', 'accepted']).limit(1);
    return data && data.length > 0;
  } catch { return false; }
}

async function getActiveSubscription(userId) {
  return planActiveSubscription(userId); // 🧩 active AND not expired
}

async function getPlanPermissions(planName) {
  // 🧩 kept for compatibility - real lookups go through utils/plan.js
  return null;
}

async function isPaidUser(userId) {
  if (!userId) return false;
  return (await getEffectivePermissions(userId)).isPaid; // 🧩 any active non-free plan (no hard-coded plan names)
}

async function getViewerPermissions(viewerId) {
  if (!viewerId) return { ...DEFAULT_FREE_PERMS };
  return (await getEffectivePermissions(viewerId)).perms; // 🧩 admin plan (+ per-user override), expired plans = Free
}

async function hasPhotoApproval(requesterId, ownerId) {
  if (!requesterId || !ownerId) return false;
  try {
    const { data } = await supabaseAdmin.from('photo_requests').select('status').eq('requester_id', requesterId).eq('owner_id', ownerId).eq('status', 'approved').single();
    return !!data;
  } catch { return false; }
}

async function hasContactApproval(requesterId, ownerId) {
  if (!requesterId || !ownerId) return false;
  try {
    const { data } = await supabaseAdmin.from('contact_requests').select('status').eq('requester_id', requesterId).eq('owner_id', ownerId).eq('status', 'approved').single();
    return !!data;
  } catch { return false; }
}

async function getContactRequestStatus(requesterId, ownerId) {
  if (!requesterId || !ownerId) return 'none';
  try {
    const { data } = await supabaseAdmin.from('contact_requests').select('status').eq('requester_id', requesterId).eq('owner_id', ownerId).single();
    return data?.status || 'none';
  } catch { return 'none'; }
}

function computeAgeFromDob(dob) {
  if (!dob) return null;
  try {
    const birth = new Date(dob);
    if (isNaN(birth.getTime())) return null;
    return Math.floor((Date.now() - birth.getTime()) / (1000 * 60 * 60 * 24 * 365.25));
  } catch { return null; }
}

async function notifyMatchingUsers(newUser) {
  try {
    if (!newUser?.gender) return;
    const oppositeGender = newUser.gender.toLowerCase() === 'male' ? 'female' : 'male';
    const newAge = newUser.age && newUser.age > 0 ? newUser.age : computeAgeFromDob(newUser.dob) || 25;
    const { data: matches, error } = await supabaseAdmin.from('users').select('id, name, telegram_chat_id, telegram_opt_in, community, pref_age_min, pref_age_max, gender').ilike('gender', oppositeGender).eq('telegram_opt_in', true).not('telegram_chat_id', 'is', null).neq('id', newUser.id).limit(100);
    if (error || !matches || matches.length === 0) return;
    const qualified = matches.filter((u) => {
      const minAge = u.pref_age_min ? parseInt(u.pref_age_min) : null;
      const maxAge = u.pref_age_max ? parseInt(u.pref_age_max) : null;
      if (minAge !== null && newAge < minAge) return false;
      if (maxAge !== null && newAge > maxAge) return false;
      if (u.community && newUser.community) {
        if (u.community.toLowerCase() !== newUser.community.toLowerCase()) return false;
      }
      return true;
    });
    if (qualified.length === 0) return;
    const toNotify = qualified.slice(0, 50);
    const locationText = newUser.location || newUser.city || newUser.community || 'New';
    const appUrl = 'https://vivaha-frontend.vercel.app';
    await Promise.all(toNotify.map((u) => sendTelegram(u.telegram_chat_id,
      `🆕 <b>New Match Joined!</b>\n\n` + `<b>${newUser.name || 'Someone'}</b>\n` +
      `🎂 ${newAge} yrs · 📍 ${locationText}\n` + `${newUser.community ? `🏷️ ${newUser.community}\n` : ''}\n` +
      `A new profile that matches your preferences just joined.\n\n` + `👉 <a href="${appUrl}/profile/${newUser.id}">View Profile →</a>`
    ).catch(() => null)));
  } catch (err) { console.error('notifyMatchingUsers error:', err); }
}

// ============================================
// 1. SEARCH PROFILES
// ============================================
// ============================================================
// 📦 GET /profile/export — download all of MY data (DPDP "right to access")
// Must stay above '/:userId'. Only the logged-in user's own data is returned.
// ============================================================
router.get('/export', requireAuth, async (req, res) => {
  try {
    const uid = req.userId;
    const q = (table, col) => supabaseAdmin.from(table).select('*').eq(col, uid).limit(5000);
    const qOr = (table, a, b) => supabaseAdmin.from(table).select('*').or(`${a}.eq.${uid},${b}.eq.${uid}`).limit(5000);

    const [me, photos, interests, shortlists, messages, notifications, blocks, photoReq, contactReq, subs, boosts, views, reports] = await Promise.all([
      supabaseAdmin.from('users').select('*').eq('id', uid).single(),
      q('user_photos', 'user_id'),
      qOr('interests', 'sender_id', 'receiver_id'),
      q('shortlists', 'user_id'),
      qOr('messages', 'sender_id', 'receiver_id'),
      q('notifications', 'user_id'),
      q('blocked_users', 'blocker_id'),
      qOr('photo_requests', 'requester_id', 'owner_id'),
      qOr('contact_requests', 'requester_id', 'owner_id'),
      q('subscriptions', 'user_id'),
      q('boost_history', 'user_id'),
      q('profile_views', 'viewed_id'),
      q('reports', 'reporter_id'),
    ]);

    const profile = me.data ? { ...me.data } : null;
    if (profile) delete profile.custom_permissions; // internal admin data / link tokens

    const out = {
      exported_at: new Date().toISOString(),
      note: 'This file contains the personal data we hold about your account.',
      profile,
      photos: photos.data || [],
      interests: interests.data || [],
      shortlists: shortlists.data || [],
      messages: messages.data || [],
      notifications: notifications.data || [],
      blocked_users: blocks.data || [],
      photo_requests: photoReq.data || [],
      contact_requests: contactReq.data || [],
      subscriptions: subs.data || [],
      boosts: boosts.data || [],
      profile_views_received: (views.data || []).length,
      reports_filed: reports.data || [],
    };

    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="my-data.json"');
    res.send(JSON.stringify(out, null, 2));
  } catch (err) {
    console.error('Export error:', err);
    res.status(500).json({ error: 'Could not export your data. Please try again.' });
  }
});

router.get('/search', requireAuth, async (req, res) => {
  try {
    const { gender, age_min, age_max, location, community, religion, allCommunities, rasi } = req.query;
    const viewerId = req.userId;
    const PAGE_SIZE = 50;
    const page = Math.min(Math.max(parseInt(req.query.page) || 1, 1), 20);
    // 🛡️ never list suspended accounts
    let query = supabaseAdmin.from('users').select('*').not('is_suspended', 'is', true).or('role.is.null,role.neq.agent'); // agents are not matrimony profiles
    if (gender) query = query.ilike('gender', gender);
    if (location) {
      // 🛡️ Only plain text may enter an .or() filter (blocks filter injection)
      const safeLocation = safeFilterText(location);
      if (safeLocation) {
        // One box for a city OR a community; a place is also tried in its other spellings (Kovai = Coimbatore = கோவை)
        const exact = [...new Set([...expandLocationTerms(safeLocation), ...placeVariants(safeLocation)].map((x) => safeFilterText(x)).filter(Boolean))].slice(0, 10);
        // 📍 also the towns around it (a small town search should find its district neighbours too)
        const around = req.query.nearby === '0' ? [] : nearbyPlaceTerms(safeLocation).map((x) => safeFilterText(x)).filter((x) => x && x.length >= 3);
        const terms = [...new Set([...exact, ...around])].slice(0, 22);
        const conds = terms.map((x) => `location.ilike.%${x}%,custom_fields->>place.ilike.%${x}%`);
        // 🗺️ the member's DISTRICT (admin dropdown) — "Karaikudi" also finds Sivagangai-district profiles
        const dist = await districtSearchTerms(safeLocation);
        dist.terms.map((x) => safeFilterText(x)).filter(Boolean).forEach((x) => {
          conds.push(`location.ilike.%${x}%`);
          dist.keys.forEach((k) => conds.push(`custom_fields->>${k}.ilike.%${x}%`));
        });
        conds.push(`community.ilike.%${safeLocation}%`);
        query = query.or(conds.join(','));
      }
    }
    // 🤝 members can hide (or only see) agent-managed profiles
    if (req.query.agent_profiles === 'hide') query = query.or('is_managed.is.null,is_managed.eq.false');
    else if (req.query.agent_profiles === 'only') query = query.eq('is_managed', true);
    if (religion) query = query.eq('religion', religion);
    // 🌙 Rasi filter — only for viewers whose plan includes horoscope details (same rule as the profile page)
    let rasiLocked = false;
    const rasiList = rasiAliases(rasi);
    if (rasiList.length > 0) {
      const rasiPerms = await getViewerPermissions(viewerId);
      if (perm(rasiPerms.see_horoscope)) query = query.or(rasiList.map((a) => `rasi.ilike.%${a}%`).join(','));
      else rasiLocked = true;
    }
    if (community) { query = query.ilike('community', escapeLike(community)); }
    else if (allCommunities !== 'true' && viewerId) {
      const { data: viewer } = await supabaseAdmin.from('users').select('community').eq('id', viewerId).single();
      if (viewer?.community) query = query.ilike('community', viewer.community);
    }
    // Deterministic order (boosted → verified → id) so pages never shuffle; pool grows with the page number
    const poolSize = Math.min(page * PAGE_SIZE + 150, 600);
    const { data, error } = await query
      .order('boost_expires_at', { ascending: false, nullsFirst: false })
      .order('is_verified', { ascending: false, nullsFirst: false })
      .order('id', { ascending: true })
      .limit(poolSize);
    if (error) throw error;
    const viewerPerms = await getViewerPermissions(viewerId);
    const viewerIsPaidForSearch = await isPaidUser(viewerId);
    const canViewPaid = perm(viewerPerms.can_view_paid_profiles);
    const hasContactAccess = perm(viewerPerms.contact_access); // admin plan permission
    const canSeeFullPhoto = perm(viewerPerms.see_full_photo);
    const canSeeIncome = perm(viewerPerms.see_income);
    const canSeeDob = perm(viewerPerms.see_dob);
    const canSeeHoroscope = perm(viewerPerms.see_horoscope);
    const now = new Date();
    const visibleData = await filterByProfileVisibility(supabaseAdmin, viewerId, data || [], viewerIsPaidForSearch); // 🛡️ respect "who can see my profile"
    const enriched = visibleData.map(u => ({ ...u, _finalAge: u.age && u.age > 0 ? u.age : computeAgeFromDob(u.dob) }));
    const ageMin = age_min ? parseInt(age_min) : null;
    const ageMax = age_max ? parseInt(age_max) : null;
    const filteredByAge = enriched.filter(u => {
      const age = u._finalAge;
      if (age === null || age === undefined || age === 0) return true;
      if (ageMin !== null && age < ageMin) return false;
      if (ageMax !== null && age > ageMax) return false;
      return true;
    });
    const sortedData = filteredByAge.sort((a, b) => {
      const aBoosted = a.boost_expires_at && new Date(a.boost_expires_at) > now;
      const bBoosted = b.boost_expires_at && new Date(b.boost_expires_at) > now;
      if (aBoosted && !bBoosted) return -1;
      if (!aBoosted && bBoosted) return 1;
      if (a.is_verified && !b.is_verified) return -1;
      if (!a.is_verified && b.is_verified) return 1;
      return 0;
    });
    const pageUsers = sortedData.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
    const hasMore = sortedData.length > page * PAGE_SIZE;
    const userIds = pageUsers.map(u => u.id);
    const paidUserIds = new Set();
    const tierByUser = new Map();
    if (userIds.length > 0) {
      const { data: subs } = await supabaseAdmin.from('subscriptions').select('user_id, plan, status, expires_at').in('user_id', userIds).eq('status', 'active').gte('expires_at', new Date().toISOString()).not('plan', 'ilike', 'free');
      (subs || []).forEach(s => { paidUserIds.add(s.user_id); const t = tierOfPlan(s.plan); const rank = { gold: 1, platinum: 2, diamond: 3 }; if (!tierByUser.has(s.user_id) || rank[t] > rank[tierByUser.get(s.user_id)]) tierByUser.set(s.user_id, t); });
    }
    const approvedPhotoIds = new Set();
    if (viewerId && userIds.length > 0) {
      const { data: pa } = await supabaseAdmin.from('photo_requests').select('owner_id').eq('requester_id', viewerId).eq('status', 'approved').in('owner_id', userIds);
      (pa || []).forEach(a => approvedPhotoIds.add(a.owner_id));
    }
    const approvedContactIds = new Set();
    if (viewerId && userIds.length > 0) {
      const { data: ca } = await supabaseAdmin.from('contact_requests').select('owner_id').eq('requester_id', viewerId).eq('status', 'approved').in('owner_id', userIds);
      (ca || []).forEach(a => approvedContactIds.add(a.owner_id));
    }
    const matchContext = new Set();
    if (viewerId && userIds.length > 0) {
      const { data: interactions } = await supabaseAdmin.from('interests').select('sender_id, receiver_id').or(`sender_id.eq.${viewerId},receiver_id.eq.${viewerId}`).in('status', MATCH_STATUSES);
      (interactions || []).forEach(i => {
        const otherId = i.sender_id === viewerId ? i.receiver_id : i.sender_id;
        if (userIds.includes(otherId)) matchContext.add(otherId);
      });
    }
    const primaryPhotoMap = {};
    if (userIds.length > 0) {
      const { data: photos } = await supabaseAdmin.from('user_photos').select('user_id, photo_url, is_primary, display_order').in('user_id', userIds).order('is_primary', { ascending: false }).order('display_order', { ascending: true });
      (photos || []).forEach(p => { if (!primaryPhotoMap[p.user_id]) primaryPhotoMap[p.user_id] = p.photo_url; });
    }
    
    const maskedData = pageUsers.map(u => {
      const ownerIsPaid = paidUserIds.has(u.id);
      const isViewer = viewerId === u.id;
      const freeViewingPaid = ownerIsPaid && !canViewPaid;
      const hasPhotoApproved = approvedPhotoIds.has(u.id);
      const hasContactApproved = approvedContactIds.has(u.id);
      let shouldBlur = false;
      if (!isViewer) {
        if (hasPhotoApproved) shouldBlur = false;
        else if (freeViewingPaid) shouldBlur = true;
        else if (u.photo_privacy === 'private') shouldBlur = true;
        else if (u.photo_privacy === 'matches' && !matchContext.has(u.id)) shouldBlur = true;
        else if (planLocks(ownerIsPaid, viewerPerms, 'see_full_photo')) shouldBlur = true; // 🛡️ plan permission applies after owner privacy
      }
      let contactMasked = false;
      let contactLockedReason = null;
      if (!isViewer) {
        if (freeViewingPaid) { contactMasked = true; contactLockedReason = "plan_upgrade"; }
        else if (hasContactApproved) { contactMasked = false; }
        else if (u.contact_privacy === 'private') { contactMasked = true; contactLockedReason = "owner_privacy"; }
        else if (u.contact_privacy === 'matches' && !matchContext.has(u.id)) { contactMasked = true; contactLockedReason = "owner_privacy"; }
        else if (planLocks(ownerIsPaid, viewerPerms, 'contact_access')) { contactMasked = true; contactLockedReason = "plan_upgrade"; }
      }
      const { _finalAge, ...rest } = u;
      const maskedIncome = !planLocks(ownerIsPaid, viewerPerms, 'see_income') ? u.income : null;
      const maskedDob = !planLocks(ownerIsPaid, viewerPerms, 'see_dob') ? u.dob : null;
      const maskedRasi = !planLocks(ownerIsPaid, viewerPerms, 'see_horoscope') ? u.rasi : null;
      const maskedNakshatra = !planLocks(ownerIsPaid, viewerPerms, 'see_horoscope') ? u.nakshatra : null;
      const maskedGothram = !planLocks(ownerIsPaid, viewerPerms, 'see_horoscope') ? u.gothram : null;
      
      const rawUser = {
        ...rest, age: _finalAge, photo_url: shouldBlur ? LOCKED_PHOTO_URL : (u.photo_url || primaryPhotoMap[u.id] || null),
        location: u.location || (u.custom_fields && u.custom_fields.place) || null,
        income: maskedIncome, dob: maskedDob, rasi: maskedRasi, nakshatra: maskedNakshatra, gothram: maskedGothram,
        custom_fields: !planLocks(ownerIsPaid, viewerPerms, 'see_horoscope') ? u.custom_fields : stripHoroCustom(u.custom_fields),
        mobile: contactMasked ? null : u.mobile, email: contactMasked ? null : u.email,
        contact_masked: contactMasked, contact_locked_reason: contactLockedReason,
        is_boosted: u.boost_expires_at ? new Date(u.boost_expires_at) > now : false,
        is_online: !!(u.last_seen && (Date.now() - new Date(u.last_seen).getTime()) < 5 * 60 * 1000), owner_is_paid: ownerIsPaid, member_tier: ownerIsPaid ? (tierByUser.get(u.id) || 'gold') : null, should_blur_photo: shouldBlur, photo_lock_reason: photoLockReasonOf(shouldBlur, freeViewingPaid, u.photo_privacy, matchContext.has(u.id)),
      };

      // 🛡️ Privacy Fix
      return publicUser(rawUser);
    });
    // 🤝 agent-managed profiles: tell the member who is behind them; contact is only through the agent
    const agentCards = await agentCardsFor(maskedData.map((p) => p.id));
    maskedData.forEach((p) => { if (agentCards[p.id]) { p.agent = agentCards[p.id]; p.mobile = null; p.email = null; } });
    res.json({ results: maskedData, page, has_more: hasMore, rasi_locked: rasiLocked });
  } catch (err) { console.error("Search error:", err); res.status(500).json({ error: err.message }); }
});

// ============================================
// 2. ANALYTICS
// ============================================
router.get('/analytics/:userId', requireAuth, async (req, res) => {
  try {
    const { userId } = req.params;
    if (userId !== req.userId) return res.status(403).json({ error: "Forbidden" });

    const { count: viewCount } = await supabaseAdmin.from('profile_views').select('*', { count: 'exact', head: true }).eq('viewed_id', userId);
    const { data: views } = await supabaseAdmin.from('profile_views').select('viewer_id').eq('viewed_id', userId);
    const uniqueViewers = new Set((views || []).map(v => v.viewer_id)).size;
    const { count: interestsReceived } = await supabaseAdmin.from('interests').select('*', { count: 'exact', head: true }).eq('receiver_id', userId);
    const { count: interestsAccepted } = await supabaseAdmin.from('interests').select('*', { count: 'exact', head: true }).eq('receiver_id', userId).eq('status', 'accepted');
    const { count: shortlistCount } = await supabaseAdmin.from('interests').select('*', { count: 'exact', head: true }).eq('shortlisted_user_id', userId);
    const { data: recentViews } = await supabaseAdmin.from('profile_views').select('viewer_id, created_at').eq('viewed_id', userId).order('created_at', { ascending: false }).limit(20);
    const seen = new Set(); const recentViewers = [];
    for (const v of (recentViews || [])) {
      if (!seen.has(v.viewer_id)) { seen.add(v.viewer_id); recentViewers.push(v); if (recentViewers.length === 5) break; }
    }
    let recentViewerInfo = [];
    if (recentViewers.length > 0) {
      const ids = recentViewers.map(v => v.viewer_id);
      const { data: usersData } = await supabaseAdmin.from('users').select('id, name, photo_url, age, community, gender, dob, photo_privacy, boost_expires_at').in('id', ids);
      const primaryPhotoMap = {};
      if (ids.length > 0) {
        const { data: photos } = await supabaseAdmin.from('user_photos').select('user_id, photo_url, is_primary, display_order').in('user_id', ids).order('is_primary', { ascending: false }).order('display_order', { ascending: true });
        (photos || []).forEach(p => { if (!primaryPhotoMap[p.user_id]) primaryPhotoMap[p.user_id] = p.photo_url; });
      }
      const listViewerIsPaid = await isPaidUser(userId);
      const listViewerPerms = await getViewerPermissions(userId);
      const listViewerCanViewPaid = perm(listViewerPerms.can_view_paid_profiles);
      const listViewerCanSeeFullPhoto = perm(listViewerPerms.see_full_photo);
      const paidVisitorIds = new Set();
      if (ids.length > 0) {
        const { data: subs } = await supabaseAdmin.from('subscriptions').select('user_id, plan, status, expires_at').in('user_id', ids).eq('status', 'active').gte('expires_at', new Date().toISOString()).not('plan', 'ilike', 'free');
        (subs || []).forEach(s => paidVisitorIds.add(s.user_id));
      }
      const approvedPhotoIds = new Set();
      if (ids.length > 0) {
        const { data: pa } = await supabaseAdmin.from('photo_requests').select('owner_id').eq('requester_id', userId).eq('status', 'approved').in('owner_id', ids);
        (pa || []).forEach(a => approvedPhotoIds.add(a.owner_id));
      }
      const matchContext = {};
      if (ids.length > 0) {
        const { data: interests } = await supabaseAdmin.from('interests').select('sender_id, receiver_id, status').or(`sender_id.eq.${userId},receiver_id.eq.${userId}`).in('status', MATCH_STATUSES);
        (interests || []).forEach(i => {
          const otherId = i.sender_id === userId ? i.receiver_id : i.sender_id;
          if (ids.includes(otherId)) matchContext[otherId] = true;
        });
      }
      recentViewerInfo = recentViewers.map(v => {
        const u = (usersData || []).find(x => x.id === v.viewer_id);
        if (!u) return null;
        const visitorIsPaid = paidVisitorIds.has(u.id);
        const freeViewingPaid = visitorIsPaid && !listViewerCanViewPaid;
        const hasPhotoApproved = approvedPhotoIds.has(u.id);
        let shouldBlur = false;
        if (hasPhotoApproved) shouldBlur = false;
        else if (freeViewingPaid) shouldBlur = true;
        else if (u.photo_privacy === 'private') shouldBlur = true;
        else if (u.photo_privacy === 'matches' && !matchContext[u.id]) shouldBlur = true;
        else if (planLocks(visitorIsPaid, listViewerPerms, 'see_full_photo')) shouldBlur = true; // 🛡️ plan permission applies after owner privacy
        return publicUser({ ...u, photo_url: shouldBlur ? LOCKED_PHOTO_URL : (u.photo_url || primaryPhotoMap[u.id] || null), age: u.age && u.age > 0 ? u.age : computeAgeFromDob(u.dob), owner_is_paid: visitorIsPaid, should_blur_photo: shouldBlur, photo_lock_reason: photoLockReasonOf(shouldBlur, freeViewingPaid, u.photo_privacy, !!matchContext[u.id]), viewed_at: v.created_at });
      }).filter(Boolean);
    }
    res.json({ stats: { totalViews: viewCount || 0, uniqueViewers: uniqueViewers || 0, interestsReceived: interestsReceived || 0, interestsAccepted: interestsAccepted || 0, shortlisted: shortlistCount || 0 }, recentViewers: recentViewerInfo });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ============================================
// 3. GET SINGLE PROFILE
// ============================================
// ============================================
// 🔯 PORUTHAM: horoscope match (10 porutham) between the logged-in member and another member
// ============================================
router.get('/porutham/:userId', requireAuth, async (req, res) => {
  const viewerId = req.userId;
  const targetId = req.params.userId;
  try {
    if (!/^[0-9a-f-]{36}$/i.test(targetId) || targetId === viewerId) return res.json({ available: false, reason: 'self' });
    const [{ data: me }, { data: other }] = await Promise.all([
      supabaseAdmin.from('users').select('id, gender, rasi, nakshatra').eq('id', viewerId).maybeSingle(),
      supabaseAdmin.from('users').select('id, gender, rasi, nakshatra, profile_visibility, is_suspended').eq('id', targetId).maybeSingle(),
    ]);
    if (!me || !other || other.is_suspended) return res.status(404).json({ error: 'Profile not found' });

    const viewerIsPaid = await isPaidUser(viewerId);
    const visible = await filterByProfileVisibility(supabaseAdmin, viewerId, [other], viewerIsPaid);
    if (visible.length === 0) return res.json({ available: false, reason: 'hidden' });

    const [viewerPerms, ownerIsPaid] = await Promise.all([getViewerPermissions(viewerId), isPaidUser(targetId)]);
    if (planLocks(ownerIsPaid, viewerPerms, 'see_horoscope')) return res.json({ available: false, reason: 'locked' });

    const mg = String(me.gender || '').toLowerCase();
    const og = String(other.gender || '').toLowerCase();
    if (!mg || !og || mg === og) return res.json({ available: false, reason: 'same_gender' });
    if (!me.rasi || !me.nakshatra) return res.json({ available: false, reason: 'my_missing' });
    if (!other.rasi || !other.nakshatra) return res.json({ available: false, reason: 'their_missing' });

    const girl = mg === 'female' ? me : other;
    const boy = mg === 'female' ? other : me;
    return res.json(matchPorutham(girl, boy));
  } catch (err) {
    console.error('porutham error:', err.message);
    res.status(500).json({ error: 'Could not calculate porutham' });
  }
});

router.get('/:userId', requireAuth, async (req, res) => {
  const { userId } = req.params;
  const viewerId = req.userId;
  try {
    const { data: profile, error } = await supabaseAdmin.from('users').select('*').eq('id', userId).single();
    if (error) throw error;
    const isOwner = viewerId === userId;
    if (!isOwner) {
      // 🛡️ Blocked in either direction → profile not available
      const { data: blockRows } = await supabaseAdmin.from('blocked_users').select('id')
        .in('blocker_id', [viewerId, userId]).in('blocked_id', [viewerId, userId]).limit(1);
      if (blockRows && blockRows.length > 0) return res.status(404).json({ error: 'Profile not available' });
    }
    const hasInteracted = await hasInterestOrMatch(viewerId, userId);
    const isMatched = viewerId ? await areMatchedForPrivacy(viewerId, userId) : false; // 🔒 privacy locks use this
    const viewerPerms = isOwner ? { ...DEFAULT_FREE_PERMS } : await getViewerPermissions(viewerId);
    const viewerIsPaid = isOwner ? false : await isPaidUser(viewerId);
    const ownerIsPaid = await isPaidUser(userId);
    const canViewPaidProfiles = perm(viewerPerms.can_view_paid_profiles);
    const freeViewingPaid = !isOwner && ownerIsPaid && !canViewPaidProfiles;
    const canSeeFullPhoto = perm(viewerPerms.see_full_photo);
    const rawPhotoApproval = viewerId ? await hasPhotoApproval(viewerId, userId) : false;
    // 🛡️ Owner explicitly approved this viewer → approval wins over the paid-member lock
    const hasApproval = rawPhotoApproval;
    const rawContactApproval = viewerId ? await hasContactApproval(viewerId, userId) : false;
    const hasContactApproved = rawContactApproval && !freeViewingPaid;
    const contactRequestStatus = viewerId ? await getContactRequestStatus(viewerId, userId) : 'none';
    let viewerVerified = false;
    if (viewerId) {
      const { data: v } = await supabaseAdmin.from('users').select('is_verified').eq('id', viewerId).single();
      viewerVerified = !!v?.is_verified;
    }
    const now = new Date();
    const isBoosted = profile.boost_expires_at ? new Date(profile.boost_expires_at) > now : false;
    const finalAge = profile.age && profile.age > 0 ? profile.age : computeAgeFromDob(profile.dob);
    profile.age = finalAge;
    if (!profile.photo_url) {
      try {
        const { data: photos } = await supabaseAdmin.from('user_photos').select('photo_url, is_primary, display_order').eq('user_id', userId).order('is_primary', { ascending: false }).order('display_order', { ascending: true }).limit(1);
        if (photos && photos.length > 0) profile.photo_url = photos[0].photo_url;
      } catch {}
    }
    if (isOwner) return res.json({ profile: { ...profile, is_boosted: isBoosted, owner_is_paid: ownerIsPaid }, isMatch: false, isOwner });
    const visibility = profile.profile_visibility || 'everyone';
    let allowedToSee = true;
    if (visibility === 'paid' && !viewerIsPaid) allowedToSee = false;
    else if (visibility === 'verified' && !viewerVerified) allowedToSee = false;
    else if (visibility === 'matches' && !isMatched) allowedToSee = false;
    if (!allowedToSee) return res.json({ profile: { id: profile.id, name: profile.name, age: finalAge, location: profile.location, gender: profile.gender, is_verified: profile.is_verified, is_boosted: isBoosted, owner_is_paid: ownerIsPaid, hidden_by_owner: true }, isMatch: false, isOwner: false, hidden: true });
    let maskedProfile = { ...profile };
    let lockedByPaidMember = false;
    let contactMasked = false;
    let contactLockedReason = null;
    let showContact = false;
    if (freeViewingPaid) { showContact = false; contactLockedReason = "plan_upgrade"; }
    else if (hasContactApproved) { showContact = true; }
    else if (profile.contact_privacy === 'private') { showContact = false; contactLockedReason = "owner_privacy"; }
    else if (profile.contact_privacy === 'matches' && !isMatched) { showContact = false; contactLockedReason = "owner_privacy"; }
    else if (planLocks(ownerIsPaid, viewerPerms, 'contact_access')) { showContact = false; contactLockedReason = "plan_upgrade"; }
    else { showContact = true; }
    if (!showContact) {
      contactMasked = true;
      maskedProfile.mobile = null; maskedProfile.email = null;
    }
    if (freeViewingPaid) { lockedByPaidMember = true; maskedProfile.mobile = null; maskedProfile.email = null; contactMasked = true; contactLockedReason = "plan_upgrade"; }
    // 🛡️ Fields hidden by the viewer's PLAN (only listed when the owner really filled them in)
    const planLockedFields = [];
    if (planLocks(ownerIsPaid, viewerPerms, 'see_dob')) { if (profile.dob) planLockedFields.push('dob'); maskedProfile.dob = null; }
    if (planLocks(ownerIsPaid, viewerPerms, 'see_horoscope')) {
      ['rasi', 'nakshatra', 'gothram'].forEach((k) => { if (profile[k]) planLockedFields.push(k); });
      maskedProfile.rasi = null; maskedProfile.nakshatra = null; maskedProfile.gothram = null;
      if (maskedProfile.custom_fields) {
        Object.keys(maskedProfile.custom_fields).forEach((k) => { if (HORO_CUSTOM.test(k) && maskedProfile.custom_fields[k]) planLockedFields.push(k); });
        maskedProfile.custom_fields = stripHoroCustom(maskedProfile.custom_fields);
      }
    }
    if (planLocks(ownerIsPaid, viewerPerms, 'see_income')) { if (profile.income) planLockedFields.push('income'); maskedProfile.income = null; }
    maskedProfile.plan_locked_fields = planLockedFields;
    let shouldBlur = false;
    if (hasApproval) shouldBlur = false;
    else if (freeViewingPaid) shouldBlur = true;
    else if (profile.photo_privacy === 'private') shouldBlur = true;
    else if (profile.photo_privacy === 'matches' && !isMatched) shouldBlur = true;
    else if (planLocks(ownerIsPaid, viewerPerms, 'see_full_photo')) shouldBlur = true; // 🛡️ plan permission applies after owner privacy
    maskedProfile.should_blur_photos = shouldBlur;
    maskedProfile.photo_lock_reason = photoLockReasonOf(shouldBlur, freeViewingPaid, profile.photo_privacy, isMatched);
    if (shouldBlur) maskedProfile.photo_url = LOCKED_PHOTO_URL; // 🛡️ real URL never sent when locked
    maskedProfile.is_boosted = isBoosted;
    maskedProfile.viewer_is_paid = viewerIsPaid;
    maskedProfile.viewer_has_approval = hasApproval;
    maskedProfile.owner_is_paid = ownerIsPaid;
    maskedProfile.locked_by_paid_member = lockedByPaidMember;
    maskedProfile.contact_masked = contactMasked;
    maskedProfile.contact_locked_reason = contactLockedReason;
    maskedProfile.contact_request_status = contactRequestStatus;
    
    // 🛡️ Privacy Fix: Strip sensitive fields for non-owners
    // Contact (mobile/email) is kept ONLY when the checks above allowed it; maskedProfile already has them nulled otherwise
    let agentInfo = null;
    if (profile.is_managed && profile.managed_by) {
      const { data: ag } = await supabaseAdmin.from('users').select('name, role, mobile, agent_code, agent_status, agent_business, agent_city').eq('id', profile.managed_by).maybeSingle();
      agentInfo = ag || {};
      if (agentInfo.role === 'admin') agentInfo = { ...agentInfo, name: 'Deltawedds Team', agent_code: 'OFFICIAL', agent_status: 'verified', agent_business: 'Deltawedds Matrimony', agent_city: null };
    }
    const safeProfile = publicUser(maskedProfile, showContact);
    safeProfile.has_horoscope = !!profile.horoscope_path && (profile.horoscope_privacy || 'everyone') !== 'off';
    delete safeProfile.horoscope_path;
    if (agentInfo) { // 🤝 managed by an agent/broker: members must contact the AGENT
      safeProfile.managed_by_agent = true;
      safeProfile.agent_name = agentInfo.name || null;
      safeProfile.agent_code = agentInfo.agent_code || null;
      safeProfile.agent_verified = agentInfo.agent_status === 'verified';
      safeProfile.agent_business = agentInfo.agent_business || null;
      safeProfile.agent_city = agentInfo.agent_city || null;
      safeProfile.email = null;
      if (showContact) safeProfile.mobile = agentInfo.mobile || null;
      delete safeProfile.managed_by;
    }
    res.json({ profile: safeProfile, isMatch: hasInteracted, isOwner: false });
  } catch (err) { console.error("Profile fetch error:", err); res.status(404).json({ error: "Profile not found" }); }
});

// ============================================
// 4. UPDATE PROFILE
// ============================================
router.put('/:userId', requireAuth, validate(profileUpdateSchema), async (req, res) => {
  const { userId } = req.params;
  const updates = { ...req.body };
  if (userId !== req.userId) return res.status(403).json({ error: "Forbidden" });

  const ALLOWED_COLUMNS = [
    "name", "age", "gender", "religion", "caste", "sub_caste", "gothram", "horoscope", "rasi", "nakshatra",
    "location", "education", "occupation", "income", "college", "company", "work_location", "father_occ", "mother_occ",
    "brothers", "sisters", "family_type", "food_pref", "bio", "photo_url", "community", "marital_status", "mother_tongue",
    "profile_for", "dob", "mobile", "pref_age_min", "pref_age_max", "pref_height", "pref_community", "pref_education",
    "pref_occupation", "pref_location", "custom_fields", "photo_privacy", "contact_privacy", "profile_visibility", "updated_at",
  ];
  const safeUpdates = {};
  for (const key of ALLOWED_COLUMNS) { if (updates[key] !== undefined) safeUpdates[key] = updates[key]; }
  safeUpdates.updated_at = new Date().toISOString();
  // 🛡️ Main photo must be a file in OUR storage, uploaded under the user's own id (no outside / tracking URLs)
  if (safeUpdates.photo_url && !isOwnPhotoUrl(safeUpdates.photo_url, userId)) {
    return res.status(400).json({ error: 'Invalid photo URL' });
  }
  try {
    const { data: existingUser } = await supabaseAdmin.from('users').select('id, gender, name, profile_completed_at').eq('id', userId).maybeSingle();
    const isNewProfile = !existingUser;
    const wasIncompleteBefore = existingUser && (!existingUser.gender || !existingUser.name);
    const { data, error } = await supabaseAdmin.from('users').update(safeUpdates).eq('id', userId).select().single();
    if (error) throw error;
    const nowComplete = data?.gender && data?.name;
    const shouldNotify = (isNewProfile && nowComplete) || (wasIncompleteBefore && nowComplete);
    if (shouldNotify) notifyMatchingUsers(data).catch((err) => console.error('Match notify error:', err));
    res.json({ profile: data });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ============================================
// 5. RECOMMENDATIONS
// ============================================
router.get('/recommendations/:userId', requireAuth, async (req, res) => {
  const userId = req.userId;
  try {
    const { data: me, error: meError } = await supabaseAdmin.from('users').select('*').eq('id', userId).single();
    if (meError) throw meError;
    const viewerPerms = await getViewerPermissions(userId);
    const viewerIsPaid = await isPaidUser(userId);
    const canViewPaid = perm(viewerPerms.can_view_paid_profiles);
    const hasContactAccess = perm(viewerPerms.contact_access); // admin plan permission
    const canSeeFullPhoto = perm(viewerPerms.see_full_photo);
    const canSeeIncome = perm(viewerPerms.see_income);
    const canSeeDob = perm(viewerPerms.see_dob);
    const canSeeHoroscope = perm(viewerPerms.see_horoscope);
    const { data: sentInterests } = await supabaseAdmin.from('interests').select('receiver_id').eq('sender_id', userId);
    const { data: shortlisted } = await supabaseAdmin.from('interests').select('shortlisted_user_id').eq('user_id', userId);
    const excludeIds = new Set([userId, ...(sentInterests || []).map(i => i.receiver_id), ...(shortlisted || []).map(s => s.shortlisted_user_id)]);
    const oppositeGender = (me.gender || '').toLowerCase() === 'male' ? 'female' : 'male';
    const baseQuery = () => supabaseAdmin.from('users').select('*').ilike('gender', oppositeGender).eq('is_suspended', false).or('role.is.null,role.neq.agent').neq('id', userId).order('created_at', { ascending: false });
    const targetCommunity = me.community || me.pref_community;
    // Matches & recommendations are shown ONLY from the member's own community (Featured lists on Home show every community)
    let { data: potential, error: pError } = targetCommunity ? await baseQuery().ilike('community', targetCommunity).limit(100) : await baseQuery().limit(100);
    if (pError) throw pError;
    potential = potential || [];
    const now = new Date();
    const filtered = await filterByProfileVisibility(supabaseAdmin, userId, (potential || []).filter(u => !excludeIds.has(u.id)), viewerIsPaid);
    const ids = filtered.map(u => u.id);
    const paidUserIds = new Set();
    const tierByUser = new Map();
    if (ids.length > 0) {
      const { data: subs } = await supabaseAdmin.from('subscriptions').select('user_id, plan, status, expires_at').in('user_id', ids).eq('status', 'active').gte('expires_at', new Date().toISOString()).not('plan', 'ilike', 'free');
      (subs || []).forEach(s => { paidUserIds.add(s.user_id); const t = tierOfPlan(s.plan); const rank = { gold: 1, platinum: 2, diamond: 3 }; if (!tierByUser.has(s.user_id) || rank[t] > rank[tierByUser.get(s.user_id)]) tierByUser.set(s.user_id, t); });
    }
    const approvedPhotoIds = new Set();
    if (ids.length > 0) {
      const { data: approvals } = await supabaseAdmin.from('photo_requests').select('owner_id').eq('requester_id', userId).eq('status', 'approved').in('owner_id', ids);
      (approvals || []).forEach(a => approvedPhotoIds.add(a.owner_id));
    }
    // 🔒 same "matches only" rule as /profile/search: a REAL match unlocks the photo / contact
    const matchContext = new Set();
    if (ids.length > 0) {
      const { data: interactions } = await supabaseAdmin.from('interests').select('sender_id, receiver_id').or(`sender_id.eq.${userId},receiver_id.eq.${userId}`).in('status', MATCH_STATUSES);
      (interactions || []).forEach(i => {
        const otherId = i.sender_id === userId ? i.receiver_id : i.sender_id;
        if (ids.includes(otherId)) matchContext.add(otherId);
      });
    }
    const primaryPhotoMap = {};
    if (ids.length > 0) {
      const { data: photos } = await supabaseAdmin.from('user_photos').select('user_id, photo_url, is_primary, display_order').in('user_id', ids).order('is_primary', { ascending: false }).order('display_order', { ascending: true });
      (photos || []).forEach(p => { if (!primaryPhotoMap[p.user_id]) primaryPhotoMap[p.user_id] = p.photo_url; });
    }
    const scored = filtered.map(u => {
      let score = 0;
      if (u.photo_url) score += 20;
      if (u.bio && u.bio.length > 20) score += 10;
      if (u.is_verified) score += 15;
      if (u.boost_expires_at && new Date(u.boost_expires_at) > now) score += 25;
      if (u.community === me.community) score += 20;
      if (me.location && u.location && String(u.location).toLowerCase().split(',')[0].trim() === String(me.location).toLowerCase().split(',')[0].trim()) score += 8; // same city
      score += Math.random() * 8; // fresh mix on every visit
      const ownerIsPaid = paidUserIds.has(u.id);
      const freeViewingPaid = ownerIsPaid && !canViewPaid;
      const hasPhotoApproved = approvedPhotoIds.has(u.id);
      let shouldBlur = false;
      if (hasPhotoApproved) shouldBlur = false;
      else if (freeViewingPaid) shouldBlur = true;
      else if (u.photo_privacy === 'private') shouldBlur = true;
      else if (u.photo_privacy === 'matches' && !matchContext.has(u.id)) shouldBlur = true;
      else if (planLocks(ownerIsPaid, viewerPerms, 'see_full_photo')) shouldBlur = true; // 🛡️ plan permission applies after owner privacy
      let contactMasked = false;
      let contactLockedReason = null;
      if (freeViewingPaid) { contactMasked = true; contactLockedReason = "plan_upgrade"; }
      else if (u.contact_privacy === 'private') { contactMasked = true; contactLockedReason = "owner_privacy"; }
      else if (u.contact_privacy === 'matches' && !matchContext.has(u.id)) { contactMasked = true; contactLockedReason = "owner_privacy"; }
      else if (planLocks(ownerIsPaid, viewerPerms, 'contact_access')) { contactMasked = true; contactLockedReason = "plan_upgrade"; }
      
      const rawUser = {
        ...u, age: u.age && u.age > 0 ? u.age : computeAgeFromDob(u.dob), photo_url: shouldBlur ? LOCKED_PHOTO_URL : (u.photo_url || primaryPhotoMap[u.id] || null),
        location: u.location || (u.custom_fields && u.custom_fields.place) || null, income: !planLocks(ownerIsPaid, viewerPerms, 'see_income') ? u.income : null, dob: !planLocks(ownerIsPaid, viewerPerms, 'see_dob') ? u.dob : null,
        rasi: !planLocks(ownerIsPaid, viewerPerms, 'see_horoscope') ? u.rasi : null, nakshatra: !planLocks(ownerIsPaid, viewerPerms, 'see_horoscope') ? u.nakshatra : null, gothram: !planLocks(ownerIsPaid, viewerPerms, 'see_horoscope') ? u.gothram : null,
        custom_fields: !planLocks(ownerIsPaid, viewerPerms, 'see_horoscope') ? u.custom_fields : stripHoroCustom(u.custom_fields),
        match_score: score, is_online: !!(u.last_seen && (Date.now() - new Date(u.last_seen).getTime()) < 5 * 60 * 1000), owner_is_paid: ownerIsPaid, member_tier: ownerIsPaid ? (tierByUser.get(u.id) || 'gold') : null, should_blur_photo: shouldBlur, photo_lock_reason: photoLockReasonOf(shouldBlur, freeViewingPaid, u.photo_privacy, matchContext.has(u.id)), contact_masked: contactMasked, contact_locked_reason: contactLockedReason,
        mobile: contactMasked ? null : u.mobile, email: contactMasked ? null : u.email // 🛡️ O3 Fix
      };

      // 🛡️ Privacy Fix
      return publicUser(rawUser);
    }).sort((a, b) => b.match_score - a.match_score).slice(0, 6);
    res.json({ recommendations: scored });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ============================================
// 6. ADMIN ROUTES
// ============================================
router.get('/admin/stats', requireAdmin, async (req, res) => {
  try {
    const { data: users, error } = await supabaseAdmin.from('users').select('gender, is_verified, is_suspended, boost_expires_at');
    if (error) throw error;
    const now = new Date();
    res.json({ totalUsers: users.length, maleUsers: users.filter(u => u.gender === 'male').length, femaleUsers: users.filter(u => u.gender === 'female').length, verifiedUsers: users.filter(u => u.is_verified).length, suspendedUsers: users.filter(u => u.is_suspended).length, boostedUsers: users.filter(u => u.boost_expires_at && new Date(u.boost_expires_at) > now).length, totalMessages: 0 });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.get('/admin/users', requireAdmin, async (req, res) => {
  try {
    const limit = Math.min(Math.max(parseInt(req.query.limit) || 100, 1), 500);
    const { data, error } = await supabaseAdmin.from('users').select('*').limit(limit);
    if (error) throw error;
    res.json({ users: data || [] });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.get('/admin/users/:id/details', requireAdmin, async (req, res) => {
  try {
    const { data, error } = await supabaseAdmin.from('users').select('*').eq('id', req.params.id).single();
    if (error) throw error;
    res.json({ user: data });
  } catch { res.status(404).json({ error: "User not found" }); }
});

router.patch('/admin/users/:id/verify', requireAdmin, async (req, res) => {
  try {
    const { is_verified } = req.body;
    const { data, error } = await supabaseAdmin.from('users').update({ is_verified }).eq('id', req.params.id).select().single();
    if (error) throw error;
    if (is_verified === true) {
      inAppNotify(req.params.id, {
        type: 'profile_approved',
        title: 'Profile approved ✅',
        body: 'Your profile is now verified. You will get a verified badge and more trust from other members.',
        link: '/profile',
      });
    }
    res.json({ user: data });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.patch('/admin/users/:id/suspend', requireAdmin, async (req, res) => {
  try {
    const { reason } = req.body;
    const { data, error } = await supabaseAdmin.from('users').update({ is_suspended: true, suspend_reason: reason }).eq('id', req.params.id).select().single();
    if (error) throw error;
    res.json({ user: data });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.patch('/admin/users/:id/unsuspend', requireAdmin, async (req, res) => {
  try {
    const { data, error } = await supabaseAdmin.from('users').update({ is_suspended: false, suspend_reason: null }).eq('id', req.params.id).select().single();
    if (error) throw error;
    res.json({ user: data });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.patch('/admin/users/:id/role', requireAdmin, async (req, res) => {
  try {
    const { role } = req.body;
    // 🛡️ Only known roles; an admin cannot demote themselves by accident
    if (!['user', 'admin', 'agent'].includes(role)) return res.status(400).json({ error: "Invalid role" });
    if (req.params.id === req.userId && role !== 'admin') {
      return res.status(400).json({ error: "You cannot remove your own admin role" });
    }
    const { data, error } = await supabaseAdmin.from('users').update({ role }).eq('id', req.params.id).select().single();
    if (error) throw error;
    res.json({ user: data });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.delete('/admin/users/:id', requireAdmin, async (req, res) => {
  try {
    const { error } = await supabaseAdmin.auth.admin.deleteUser(req.params.id);
    if (error) throw error;
    await supabaseAdmin.from('users').delete().eq('id', req.params.id);
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});
// ============================================
// 7. DELETE MY ACCOUNT (🔒 Auth Required)
// ============================================
router.delete('/me', requireAuth, async (req, res) => {
  const userId = req.userId;

  try {
    // 🔐 Re-confirm the password first (a stolen / left-open session alone cannot wipe the account)
    const password = req.body?.password;
    if (!password || typeof password !== 'string') {
      return res.status(400).json({ error: 'Please enter your password to delete your account.' });
    }
    const { data: authUser } = await supabaseAdmin.auth.admin.getUserById(userId);
    const email = authUser?.user?.email;
    if (email) {
      const verifier = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const { error: pwErr } = await verifier.auth.signInWithPassword({ email, password });
      if (pwErr) {
        if (pwErr.status === 400 || /invalid login credentials/i.test(pwErr.message || '')) {
          return res.status(403).json({ error: 'Incorrect password.' });
        }
        console.error('Delete account: password check could not run:', pwErr.message); // not the user's fault → do not block
      }
    }

    // 1. Delete user's related data (order matters to avoid FK constraint errors)
    await supabaseAdmin.from('messages').delete().or(`sender_id.eq.${userId},receiver_id.eq.${userId}`);
    await supabaseAdmin.from('interests').delete().or(`sender_id.eq.${userId},receiver_id.eq.${userId}`);
    await supabaseAdmin.from('shortlists').delete().or(`user_id.eq.${userId},shortlisted_user_id.eq.${userId}`);
    await supabaseAdmin.from('notifications').delete().or(`user_id.eq.${userId},actor_id.eq.${userId}`);
    await supabaseAdmin.from('blocked_users').delete().or(`blocker_id.eq.${userId},blocked_id.eq.${userId}`);
    await supabaseAdmin.from('photo_requests').delete().or(`requester_id.eq.${userId},owner_id.eq.${userId}`);
    await supabaseAdmin.from('contact_requests').delete().or(`requester_id.eq.${userId},owner_id.eq.${userId}`);
    await supabaseAdmin.from('profile_views').delete().or(`viewer_id.eq.${userId},viewed_id.eq.${userId}`);
    await supabaseAdmin.from('user_photos').delete().eq('user_id', userId);
    await supabaseAdmin.from('typing_status').delete().eq('user_id', userId);

    // 2. Delete user row
    await supabaseAdmin.from('users').delete().eq('id', userId);

    // 3. Delete from Supabase Auth
    const { error: authError } = await supabaseAdmin.auth.admin.deleteUser(userId);
    if (authError) throw authError;

    res.json({ success: true, message: "Account deleted successfully" });
  } catch (err) {
    console.error("Delete account error:", err);
    res.status(500).json({ error: "Failed to delete account. Please contact support." });
  }
});
// 🛡️ Single source of truth for "can this viewer see this owner's photos?"
// Same rules as the profile page / lists, used by GET /photos/:userId.
export async function getPhotoLockState(viewerId, owner) {
  if (!viewerId || !owner?.id) return { locked: true, approved: false };
  if (viewerId === owner.id) return { locked: false, approved: true };
  const approved = await hasPhotoApproval(viewerId, owner.id);
  if (approved) return { locked: false, approved: true };
  const [viewerPerms, viewerIsPaid, ownerIsPaid] = await Promise.all([
    getViewerPermissions(viewerId), isPaidUser(viewerId), isPaidUser(owner.id),
  ]);
  const canViewPaid = perm(viewerPerms.can_view_paid_profiles);
  if (ownerIsPaid && !canViewPaid) return { locked: true, approved: false };
  if (owner.photo_privacy === 'private') return { locked: true, approved: false };
  if (owner.photo_privacy === 'matches' && !(await hasInterestOrMatch(viewerId, owner.id))) return { locked: true, approved: false };
  if (planLocks(ownerIsPaid, viewerPerms, 'see_full_photo')) return { locked: true, approved: false };
  return { locked: false, approved: false };
}

export default router;
