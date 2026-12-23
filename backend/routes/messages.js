import express from "express";
import supabase from "../supabaseClient.js";
import { sendTelegram } from '../utils/telegram.js';
import { requireAuth, requireAdmin } from "../utils/auth.js";
import { notifyAdmins, escapeHtml } from "../utils/notify.js";
import { agentCardsFor, agentCap } from "../utils/agentInfo.js";
import { ruleCheck, maskContact, aiReview, digitInfo, maskDigitRuns, aiImageReview, BLOCK_MESSAGES } from "../utils/chatSafety.js";
import { validate, messageSchema } from '../utils/validators.js';

const router = express.Router();

// ============================================
// 🛡️ HELPER: Validate UUID to prevent PostgREST Injection
// ============================================
const isValidUUID = (uuid) => {
  const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  return uuidRegex.test(uuid);
};

async function areConnected(user1, user2) {
  const { data, error } = await supabase
    .from("interests")
    .select("id, status")
    .or(`and(sender_id.eq.${user1},receiver_id.eq.${user2}),and(sender_id.eq.${user2},receiver_id.eq.${user1})`)
    .eq("status", "accepted")
    .maybeSingle();
  if (error) return false;
  return !!data;
}

async function isBlockedBetween(user1, user2) {
  try {
    const { data, error } = await supabase
      .from("blocked_users")
      .select("blocker_id")
      .or(
        `and(blocker_id.eq.${user1},blocked_id.eq.${user2}),and(blocker_id.eq.${user2},blocked_id.eq.${user1})`
      )
      .limit(1);
    if (error) return { blocked: false, blockerId: null };
    return {
      blocked: (data || []).length > 0,
      blockerId: data?.[0]?.blocker_id || null,
    };
  } catch {
    return { blocked: false, blockerId: null };
  }
}


// ============================================
// 🛡️ CHAT SAFETY GUARD (abuse / scam / contact masking / spam)
// Never throws: on any internal problem the message is allowed as-is.
// ============================================
async function logFlag(sender_id, receiver_id, flags, action, text, actor_id = null) {
  try {
    await supabase.from("chat_flags").insert([{
      sender_id, receiver_id, categories: flags.join(","), action,
      excerpt: String(text || "").slice(0, 300), status: "new",
      ...(actor_id ? { actor_id } : {}),
    }]);
    if (action === "blocked") await applyStrikes(sender_id, actor_id);
  } catch (e) { console.error("chat_flags log error:", e?.message); }
}


// ---- Mutes (auto after strikes, or set by admin)
async function activeMute(user_id) {
  try {
    const { data } = await supabase.from("chat_mutes").select("until, reason").eq("user_id", user_id).maybeSingle();
    if (data && new Date(data.until).getTime() > Date.now()) return data;
  } catch { /* table missing => no mute */ }
  return null;
}

async function senderRestriction(sender_id, actor_id = null, actorRole = null, actorRules = null) {
  const m = (await activeMute(sender_id)) || (actor_id ? await activeMute(actor_id) : null);
  if (m) {
    const forever = new Date(m.until).getFullYear() > 2100;
    return { status: 403, code: "MUTED", error: forever
      ? "Ungal chat mudakkappattullathu. Vivaram thevai-na support-ai thodarbu kollunga."
      : "Thappaana messages kaaranamaaga ungal chat konjam neram mudakkappattullathu. Pinnaal muyarchi seiyyunga." };
  }
  // 🤝 agent working as a managed profile: daily message cap per AGENT (not per profile)
  if (actor_id && actorRole !== "admin") {
    try {
      const cap = agentCap(actorRules, "msg_cap");
      const dayAgo = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
      const { count } = await supabase.from("messages").select("id", { count: "exact", head: true }).eq("actor_id", actor_id).gte("timestamp", dayAgo);
      if ((count || 0) >= cap) return { status: 429, code: "AGENT_DAILY_LIMIT", error: `Agent daily message limit reached (${cap}). Try again tomorrow.` };
    } catch { /* ignore */ }
    return null; // new-account limit is for normal members only
  }
  try {
    // brand-new accounts: small daily chat limit (stops fake-account spam)
    const { data: u } = await supabase.from("users").select("created_at").eq("id", sender_id).maybeSingle();
    if (u?.created_at && Date.now() - new Date(u.created_at).getTime() < 24 * 3600 * 1000) {
      const dayAgo = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
      const { count } = await supabase.from("messages").select("id", { count: "exact", head: true }).eq("sender_id", sender_id).gte("timestamp", dayAgo);
      const lim = Number(process.env.CHAT_NEW_ACCOUNT_LIMIT || 20);
      if ((count || 0) >= lim) {
        return { status: 429, code: "NEW_ACCOUNT_LIMIT", error: "Pudhu account-ku oru naalaikku " + lim + " messages mattum. Naalai thodarungal." };
      }
    }
  } catch { /* ignore */ }
  return null;
}

// 5 blocked messages in 24h => auto mute 24h + alert admin
async function applyStrikes(sender_id, actor_id = null) {
  try {
    const dayAgo = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
    // an agent is judged across ALL the profiles he runs, a normal member by his own account
    let q = supabase.from("chat_flags").select("id", { count: "exact", head: true }).eq("action", "blocked").gte("created_at", dayAgo);
    q = actor_id ? q.eq("actor_id", actor_id) : q.eq("sender_id", sender_id);
    const { count } = await q;
    if ((count || 0) >= 5) {
      const until = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
      await supabase.from("chat_mutes").upsert({ user_id: actor_id || sender_id, until, reason: "auto: 5 blocked messages", created_at: new Date().toISOString() }, { onConflict: "user_id" });
      notifyAdmins("🔇 <b>User auto-muted (24h)</b>\n5 blocked chat messages in 24h. Open admin → Chat Safety.");
    }
  } catch (e) { console.error("applyStrikes error:", e?.message); }
}

async function guardMessage(sender_id, receiver_id, text, actorId = null) {
  const allow = { reject: false, text, flag: null, masked: false };
  try {
    const hourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const tenMinAgo = new Date(Date.now() - 10 * 60 * 1000).toISOString();

    // 2) Too many messages in a short time
    const { count: recent } = await supabase.from("messages").select("id", { count: "exact", head: true })
      .eq("sender_id", sender_id).gte("timestamp", tenMinAgo);
    if ((recent || 0) >= 30) {
      return { reject: true, status: 429, code: "RATE_LIMIT", error: "Romba vegama messages anuppureenga. Konjam neram kazhichu muyarchi seiyyunga." };
    }

    // 3) Same long message copy-pasted to many people (spam)
    if (text.length >= 15) {
      const { data: same } = await supabase.from("messages").select("receiver_id")
        .eq("sender_id", sender_id).eq("text", text).gte("timestamp", hourAgo).limit(20);
      const others = new Set((same || []).map((m) => m.receiver_id).filter((id) => id !== receiver_id));
      if (others.size >= 3) {
        await logFlag(sender_id, receiver_id, ["spam"], "blocked", text, actorId);
        return { reject: true, status: 429, code: "SPAM", error: "Ore message pala perukku anuppa mudiyaadhu. Ovvoruvarukkum thanithaniyaa ezhudhunga." };
      }
    }

    // 4) Rules
    const r = ruleCheck(text);
    if (r.level === "block") {
      const main = r.flags.includes("threat") ? "threat" : r.flags.includes("sexual") ? "sexual" : "abuse";
      await logFlag(sender_id, receiver_id, r.flags, "blocked", text, actorId);
      if (main === "threat") notifyAdmins(`🚨 <b>Chat threat blocked</b>\n"${escapeHtml(text.slice(0, 120))}"\nOpen admin → chat flags.`);
      return { reject: true, status: 422, code: "UNSAFE_MESSAGE", error: BLOCK_MESSAGES[main] };
    }

    let out = { ...allow };
    // 5) Doubtful messages: ask AI (if configured), else keep rule result as a warning flag
    if (r.level === "soft") {
      const verdict = await aiReview(text);
      if (verdict === "abuse" || verdict === "sexual" || verdict === "threat") {
        await logFlag(sender_id, receiver_id, [verdict, "ai"], "blocked", text, actorId);
        return { reject: true, status: 422, code: "UNSAFE_MESSAGE", error: BLOCK_MESSAGES[verdict] };
      }
      if (verdict !== "safe") {
        out.flag = r.flags.includes("scam") || verdict === "scam" ? "scam" : "sensitive";
        await logFlag(sender_id, receiver_id, [...r.flags.filter((f) => f !== "contact"), ...(verdict ? ["ai"] : [])], "flagged", text, actorId);
        if (out.flag === "scam") notifyAdmins(`⚠️ <b>Possible scam message</b>\n"${escapeHtml(text.slice(0, 120))}"`);
      }
    }

    // 6) Contact details: hidden until the two have chatted a while
    if (r.contact.phone || r.contact.link) {
      const after = Number(process.env.CHAT_CONTACT_AFTER || 12);
      const { count: pair } = await supabase.from("messages").select("id", { count: "exact", head: true })
        .or(`and(sender_id.eq.${sender_id},receiver_id.eq.${receiver_id}),and(sender_id.eq.${receiver_id},receiver_id.eq.${sender_id})`);
      const phoneOk = (pair || 0) >= after;
      out.text = maskContact(text, { phone: !phoneOk, link: true });
      out.masked = out.text !== text;
    }
    // 7) Phone number split into pieces over several messages
    if (!r.contact.phone) {
      const cur = digitInfo(text);
      if (cur.heavy) {
        const { count: pair2 } = await supabase.from("messages").select("id", { count: "exact", head: true })
          .or(`and(sender_id.eq.${sender_id},receiver_id.eq.${receiver_id}),and(sender_id.eq.${receiver_id},receiver_id.eq.${sender_id})`);
        if ((pair2 || 0) < Number(process.env.CHAT_CONTACT_AFTER || 12)) {
          const since = new Date(Date.now() - 30 * 60 * 1000).toISOString();
          const { data: prev } = await supabase.from("messages").select("id, text")
            .eq("sender_id", sender_id).eq("receiver_id", receiver_id).gte("timestamp", since)
            .order("timestamp", { ascending: false }).limit(5);
          let total = cur.digits;
          const chain = [];
          for (const m of prev || []) {
            const di = digitInfo(m.text);
            if (!di.heavy) break;
            total += di.digits;
            chain.push(m);
          }
          if (total >= 10 && chain.length) {
            out.text = maskDigitRuns(text);
            out.masked = true;
            for (const m of chain) {
              await supabase.from("messages").update({ text: maskDigitRuns(m.text) }).eq("id", m.id);
            }
            await logFlag(sender_id, receiver_id, ["split_number"], "flagged", text, actorId);
          }
        }
      }
    }
    return out;
  } catch (e) {
    console.error("guardMessage error:", e?.message);
    return allow;
  }
}

function isUserOnline(lastSeenIso) {
  if (!lastSeenIso) return false;
  const lastSeen = new Date(lastSeenIso).getTime();
  return Date.now() - lastSeen < 90 * 1000;
}

// ============================================
// 1. GET /messages/unread (🔒 Secured)
// ============================================
router.get("/unread", requireAuth, async (req, res) => {
  try {
    const userId = req.userId; // 🔒 From JWT
    const { count, error } = await supabase
      .from("messages")
      .select("*", { count: "exact", head: true })
      .eq("receiver_id", userId)
      .eq("is_read", false);
    if (error) throw error;
    res.json({ unreadCount: count || 0 });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================
// 2. PATCH /messages/mark-read/:userId/:partnerId (🔒 Secured)
// ============================================
router.patch("/mark-read/:userId/:partnerId", requireAuth, async (req, res) => {
  try {
    const { userId, partnerId } = req.params;
    
    // 🛡️ Security: You can only mark YOUR OWN messages as read
    if (userId !== req.userId || !isValidUUID(partnerId)) {
      return res.status(403).json({ error: "Forbidden" });
    }

    const { error } = await supabase
      .from("messages")
      .update({
        is_read: true,
        read_at: new Date().toISOString(),
      })
      .eq("receiver_id", userId)
      .eq("sender_id", partnerId)
      .eq("is_read", false);
    if (error) throw error;
    res.json({ message: "Marked as read", readAt: new Date().toISOString() });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================
// 3. GET /messages/conversations (🔒 Secured)
// ============================================
router.get("/conversations", requireAuth, async (req, res) => {
  try {
    const userId = req.userId; // 🔒 From JWT

    const { data: connections } = await supabase
      .from("interests")
      .select("sender_id, receiver_id")
      .eq("status", "accepted")
      .or(`sender_id.eq.${userId},receiver_id.eq.${userId}`);

    const connectedIds = new Set();
    (connections || []).forEach((c) => {
      connectedIds.add(c.sender_id === userId ? c.receiver_id : c.sender_id);
    });

    // ⭐ Exclude blocked users
    const { data: blocks } = await supabase
      .from("blocked_users")
      .select("blocker_id, blocked_id")
      .or(`blocker_id.eq.${userId},blocked_id.eq.${userId}`);

    const blockedIds = new Set();
    (blocks || []).forEach((b) => {
      blockedIds.add(b.blocker_id === userId ? b.blocked_id : b.blocker_id);
    });

    connectedIds.forEach((id) => {
      if (blockedIds.has(id)) connectedIds.delete(id);
    });

    const { data: messages, error } = await supabase
      .from("messages")
      .select("*")
      .or(`sender_id.eq.${userId},receiver_id.eq.${userId}`)
      .order("timestamp", { ascending: false });
    if (error) throw error;

    const conversationMap = new Map();
    for (const msg of messages) {
      const otherId = msg.sender_id === userId ? msg.receiver_id : msg.sender_id;
      if (!connectedIds.has(otherId)) continue;
      if (!conversationMap.has(otherId)) {
        conversationMap.set(otherId, {
          otherUserId: otherId,
          lastMessage: msg.image_url ? "📷 Photo" : msg.text,
          timestamp: msg.timestamp,
          unreadCount: 0,
          lastMessageRead: msg.is_read,
        });
      }
      if (msg.receiver_id === userId && msg.is_read === false) {
        conversationMap.get(otherId).unreadCount += 1;
      }
    }

    connectedIds.forEach((otherId) => {
      if (!conversationMap.has(otherId)) {
        conversationMap.set(otherId, {
          otherUserId: otherId,
          lastMessage: "Say hi to start the conversation!",
          timestamp: null,
          unreadCount: 0,
          lastMessageRead: true,
        });
      }
    });

    const otherIds = Array.from(conversationMap.keys());
    let profiles = [];
    let approvedPhotoOwners = new Set();
    if (otherIds.length > 0) {
      const { data: profileData } = await supabase
        .from("users")
        .select("id, name, photo_url, photo_privacy, age, location, last_seen")
        .in("id", otherIds);
      profiles = profileData || [];

      // 🔒 Owners who approved this viewer's photo request (so "Nobody" can still be lifted by the owner)
      const { data: approvals } = await supabase
        .from("photo_requests")
        .select("owner_id")
        .eq("requester_id", userId)
        .eq("status", "approved")
        .in("owner_id", otherIds);
      approvedPhotoOwners = new Set((approvals || []).map((a) => a.owner_id));
    }

    const conversations = Array.from(conversationMap.values()).map((conv) => {
      const profile = profiles.find((p) => p.id === conv.otherUserId);
      const isOnline = isUserOnline(profile?.last_seen);
      // 🔒 Respect "Nobody" (private) photo privacy in the chat list
      const hidePhoto = profile?.photo_privacy === "private" && !approvedPhotoOwners.has(conv.otherUserId);
      return {
        ...conv,
        name: profile?.name || "Anonymous",
        photo_url: hidePhoto ? null : (profile?.photo_url || null),
        age: profile?.age || null,
        location: profile?.location || null,
        isOnline,
        lastSeen: profile?.last_seen || null,
      };
    });

    conversations.sort((a, b) => {
      if (a.isOnline && !b.isOnline) return -1;
      if (!a.isOnline && b.isOnline) return 1;
      const ta = a.timestamp ? new Date(a.timestamp).getTime() : 0;
      const tb = b.timestamp ? new Date(b.timestamp).getTime() : 0;
      return tb - ta;
    });

    res.json({ conversations });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================
// 4. GET /messages/chat/:user1/:user2 (🔒 Secured)
// ============================================
router.get("/chat/:user1/:user2", requireAuth, async (req, res) => {
  try {
    const { user1, user2 } = req.params;

    // 🛡️ Security: user1 must be the authenticated user
    if (user1 !== req.userId || !isValidUUID(user2)) {
      return res.status(403).json({ error: "Forbidden: You cannot read others' chats" });
    }

    const { data, error } = await supabase
      .from("messages")
      .select("*")
      .or(`and(sender_id.eq.${user1},receiver_id.eq.${user2}),and(sender_id.eq.${user2},receiver_id.eq.${user1})`)
      .order("timestamp", { ascending: true });
    if (error) throw error;

    const { data: partner } = await supabase
      .from("users")
      .select("last_seen")
      .eq("id", user2)
      .maybeSingle();

    const isOnline = isUserOnline(partner?.last_seen);

    // trust info (optional columns: never breaks the chat if missing)
    let partnerVerified = null;
    let partnerNew = false;
    try {
      const { data: tr } = await supabase.from("users").select("is_verified, created_at").eq("id", user2).maybeSingle();
      if (tr) {
        partnerVerified = typeof tr.is_verified === "boolean" ? tr.is_verified : null;
        partnerNew = !!tr.created_at && Date.now() - new Date(tr.created_at).getTime() < 3 * 24 * 3600 * 1000;
      }
    } catch { /* ignore */ }

    res.json({
      messages: data || [],
      partnerOnline: isOnline,
      partnerLastSeen: partner?.last_seen || null,
      partnerVerified,
      partnerNew,
      partnerAgent: (await agentCardsFor([user2]))[user2] || null, // 🤝 agent behind a managed profile
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================
// 5. POST /messages/send (Already Secured)
// ============================================
router.post("/send", requireAuth, validate(messageSchema), async (req, res) => {
  try {
    const { receiver_id, text, image_url, message_type } = req.body;
    const sender_id = req.userId;

    if (!sender_id || !receiver_id || !isValidUUID(receiver_id)) {
      return res.status(400).json({ error: "Missing or invalid required fields" });
    }
    if (sender_id === receiver_id) {
      return res.status(400).json({ error: "Cannot message yourself" });
    }
    if ((!text || !text.trim()) && !image_url) {
      return res.status(400).json({ error: "Message cannot be empty" });
    }

    const connected = await areConnected(sender_id, receiver_id);
    if (!connected) {
      return res.status(403).json({
        error: "You can only message users you are connected with.",
        code: "NOT_CONNECTED",
      });
    }

    const blockCheck = await isBlockedBetween(sender_id, receiver_id);
    if (blockCheck.blocked) {
      return res.status(403).json({
        error: "You cannot send messages to this user. Connection blocked.",
        code: "BLOCKED",
      });
    }

    const messageType = message_type || (image_url ? "image" : "text");

    // 🛡️ Mute / new-account limit
    const actorId = req.actorId || null;
    const restricted = await senderRestriction(sender_id, actorId, req.actorRole, req.actorRules);
    if (restricted) return res.status(restricted.status).json({ error: restricted.error, code: restricted.code });

    // 🛡️ Photo check (first few photos of an account)
    if (image_url) {
      try {
        const { count: sentImgs } = await supabase.from("messages").select("id", { count: "exact", head: true })
          .eq("sender_id", sender_id).eq("message_type", "image");
        if ((sentImgs || 0) < Number(process.env.CHAT_IMAGE_CHECK_FIRST || 5)) {
          const v = await aiImageReview(image_url);
          if (v === "nudity" || v === "contact") {
            await logFlag(sender_id, receiver_id, ["image_" + v], "blocked", image_url, actorId);
            return res.status(422).json({
              code: "UNSAFE_MESSAGE",
              error: v === "nudity" ? "Idhu maadhiri photo anumathi illai." : "Photo-la phone number / contact details irukkakoodadhu.",
            });
          }
        }
      } catch (e) { console.error("image review error:", e?.message); }
    }

    // 🛡️ Safety guard (text only)
    let safeText = text ? text.trim() : "";
    let safeFlag = null;
    let wasMasked = false;
    if (safeText) {
      const guard = await guardMessage(sender_id, receiver_id, safeText, actorId);
      if (guard.reject) return res.status(guard.status).json({ error: guard.error, code: guard.code });
      safeText = guard.text;
      safeFlag = guard.flag;
      wasMasked = guard.masked;
    }

    const row = {
      sender_id,
      receiver_id,
      text: safeText,
      image_url: image_url || null,
      message_type: messageType,
      timestamp: new Date().toISOString(),
      is_read: false,
      read_at: null,
      ...(actorId ? { actor_id: actorId } : {}), // 🤝 which agent really typed this
    };
    let ins = await supabase.from("messages").insert([safeFlag ? { ...row, safe_flag: safeFlag } : row]).select().single();
    // If the safe_flag column is not added yet, still send the message
    if (ins.error && /safe_flag/i.test(ins.error.message || "")) {
      ins = await supabase.from("messages").insert([row]).select().single();
    }
    const { data, error } = ins;
    if (error) throw error;

    try {
      const { data: sender } = await supabase.from("users").select("name").eq("id", sender_id).single();
      await supabase.from("notifications").insert([{
        user_id: receiver_id,
        actor_id: sender_id,
        type: "message_received",
        title: "New Message 💬",
        body: image_url ? `${sender?.name || "Someone"} sent a photo` : `${sender?.name || "Someone"}: ${safeText.slice(0, 60)}`,
        link: `/messages?to=${sender_id}`,
      }]);
    } catch (e) { console.error("Notify error:", e); }

    try {
      const { data: receiver } = await supabase.from("users").select("telegram_chat_id, telegram_opt_in").eq("id", receiver_id).single();
      const { data: senderInfo } = await supabase.from("users").select("name").eq("id", sender_id).single();

      if (receiver?.telegram_opt_in && receiver?.telegram_chat_id) {
        await sendTelegram(
          receiver.telegram_chat_id,
          `💬 <b>New Message</b>\n\nFrom: <b>${senderInfo?.name || "Someone"}</b>\n\nTap to open Vivaha →`
        );
      }
    } catch (e) { console.error("Telegram notify error:", e); }

    res.status(201).json({
      message: "Message sent",
      data,
      safety: wasMasked ? { masked: true, note: "Phone number / link-ai konjam naal pesina pinnaal dhaan anuppa mudiyum. Adhu maraikkappattu anuppappattadhu." } : undefined,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================
// 6. POST /messages/typing (🔒 Secured)
// ============================================
router.post("/typing", requireAuth, async (req, res) => {
  try {
    const { typing_to } = req.body;
    const user_id = req.userId; // 🔒 From JWT

    if (!typing_to || !isValidUUID(typing_to)) {
      return res.status(400).json({ error: "Missing or invalid typing_to" });
    }

    await supabase.from("typing_status").upsert({
      user_id,
      typing_to,
      updated_at: new Date().toISOString(),
    });

    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================
// 7. GET /messages/typing-status/:partnerId/:userId (🔒 Secured)
// ============================================
router.get("/typing-status/:partnerId/:userId", requireAuth, async (req, res) => {
  try {
    const { partnerId, userId } = req.params;

    // 🛡️ Security: You can only check typing status for YOURSELF
    if (userId !== req.userId || !isValidUUID(partnerId)) {
      return res.status(403).json({ error: "Forbidden" });
    }

    const { data } = await supabase
      .from("typing_status")
      .select("updated_at")
      .eq("user_id", partnerId)
      .eq("typing_to", userId)
      .maybeSingle();

    if (!data || !data.updated_at) {
      return res.json({ isTyping: false });
    }

    const lastUpdate = new Date(data.updated_at).getTime();
    const isTyping = Date.now() - lastUpdate < 5000;

    res.json({ isTyping });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================
// 8. POST /messages/heartbeat (Already Secured)
// ============================================
router.post("/heartbeat", requireAuth, async (req, res) => {
  try {
    const user_id = req.userId;
    if (!user_id) return res.status(400).json({ error: "Missing user_id" });

    await supabase
      .from("users")
      .update({ last_seen: new Date().toISOString() })
      .eq("id", user_id);

    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================
// 9. DELETE /messages/chat/:user1/:user2 (🔒 Secured)
// ============================================
router.delete("/chat/:user1/:user2", requireAuth, async (req, res) => {
  try {
    const { user1, user2 } = req.params;

    // 🛡️ Security: user1 must be the authenticated user
    if (user1 !== req.userId || !isValidUUID(user2)) {
      return res.status(403).json({ error: "Forbidden: You cannot delete others' chats" });
    }

    const { error } = await supabase
      .from("messages")
      .delete()
      .or(`and(sender_id.eq.${user1},receiver_id.eq.${user2}),and(sender_id.eq.${user2},receiver_id.eq.${user1})`);

    if (error) throw error;
    res.json({ success: true, message: "Chat cleared" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================
// 10. ADMIN: flagged chat messages
// ============================================
router.get("/admin/flags", requireAuth, requireAdmin, async (req, res) => {
  try {
    const status = req.query.status || "new";
    const { data, error } = await supabase.from("chat_flags").select("*")
      .eq("status", status).order("created_at", { ascending: false }).limit(200);
    if (error) throw error;
    const ids = [...new Set((data || []).flatMap((f) => [f.sender_id, f.receiver_id]).filter(Boolean))];
    let names = {};
    if (ids.length) {
      const { data: us } = await supabase.from("users").select("id, name").in("id", ids);
      names = Object.fromEntries((us || []).map((u) => [u.id, u.name]));
    }
    res.json({ flags: (data || []).map((f) => ({ ...f, sender_name: names[f.sender_id] || null, receiver_name: names[f.receiver_id] || null })) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.patch("/admin/flags/:id", requireAuth, requireAdmin, async (req, res) => {
  try {
    const status = ["new", "reviewed", "dismissed"].includes(req.body?.status) ? req.body.status : "reviewed";
    const { error } = await supabase.from("chat_flags").update({ status }).eq("id", req.params.id);
    if (error) throw error;
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================
// 11. POST /messages/report  (report one exact message)
// ============================================
router.post("/report", requireAuth, async (req, res) => {
  try {
    const { message_id, reason } = req.body || {};
    if (!message_id || !isValidUUID(message_id)) return res.status(400).json({ error: "Invalid message" });
    const { data: m } = await supabase.from("messages").select("id, sender_id, receiver_id, text, image_url").eq("id", message_id).maybeSingle();
    if (!m) return res.status(404).json({ error: "Message not found" });
    if (m.receiver_id !== req.userId) return res.status(403).json({ error: "You can report only messages you received" });
    const why = String(reason || "Abusive / suspicious chat message").slice(0, 120);
    const details = `Chat message: "${String(m.text || m.image_url || "").slice(0, 400)}"`;
    const { error } = await supabase.from("reports").insert([{
      reporter_id: req.userId, reported_user_id: m.sender_id, reason: why, details, status: "pending",
    }]);
    if (error) throw error;
    await supabase.from("chat_flags").insert([{
      sender_id: m.sender_id, receiver_id: m.receiver_id, categories: "reported", action: "flagged",
      excerpt: String(m.text || m.image_url || "").slice(0, 300), status: "new",
    }]);
    // 3 different people reported this sender => auto mute 24h
    const { data: reps } = await supabase.from("reports").select("reporter_id").eq("reported_user_id", m.sender_id).eq("status", "pending");
    if (new Set((reps || []).map((r) => r.reporter_id)).size >= 3) {
      await supabase.from("chat_mutes").upsert({ user_id: m.sender_id, until: new Date(Date.now() + 24 * 3600 * 1000).toISOString(), reason: "auto: 3 reports", created_at: new Date().toISOString() }, { onConflict: "user_id" });
      notifyAdmins("🔇 <b>User auto-muted</b> after 3 reports. Open admin → Chat Safety.");
    }
    // 🤝 the sender is an agent-managed profile: judge the AGENT across all his profiles
    try {
      const { data: owner } = await supabase.from("users").select("managed_by").eq("id", m.sender_id).maybeSingle();
      if (owner?.managed_by) {
        const { data: mine } = await supabase.from("users").select("id").eq("managed_by", owner.managed_by);
        const ids = (mine || []).map((x) => x.id);
        const { data: reps2 } = ids.length ? await supabase.from("reports").select("reporter_id").in("reported_user_id", ids).eq("status", "pending") : { data: [] };
        if (new Set((reps2 || []).map((r) => r.reporter_id)).size >= 3) {
          await supabase.from("chat_mutes").upsert({ user_id: owner.managed_by, until: new Date(Date.now() + 24 * 3600 * 1000).toISOString(), reason: "auto: 3 reports on agent profiles", created_at: new Date().toISOString() }, { onConflict: "user_id" });
          notifyAdmins("🔇 <b>Agent auto-muted (24h)</b> after 3 reports on his profiles. Open admin → Agents.");
        }
      }
    } catch (e) { console.error("agent report check:", e?.message); }
    notifyAdmins(`🚩 <b>Chat message reported</b>\n"${escapeHtml(String(m.text || "photo").slice(0, 120))}"`);
    res.status(201).json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================
// 12. ADMIN: mutes
// ============================================
router.get("/admin/mutes", requireAuth, requireAdmin, async (req, res) => {
  try {
    const { data, error } = await supabase.from("chat_mutes").select("*").gt("until", new Date().toISOString()).order("created_at", { ascending: false }).limit(200);
    if (error) throw error;
    const ids = (data || []).map((m) => m.user_id);
    let names = {};
    if (ids.length) {
      const { data: us } = await supabase.from("users").select("id, name").in("id", ids);
      names = Object.fromEntries((us || []).map((u) => [u.id, u.name]));
    }
    res.json({ mutes: (data || []).map((m) => ({ ...m, name: names[m.user_id] || null })) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/admin/mute", requireAuth, requireAdmin, async (req, res) => {
  try {
    const { user_id, hours, reason } = req.body || {};
    if (!user_id || !isValidUUID(user_id)) return res.status(400).json({ error: "Invalid user" });
    const h = Number(hours);
    const until = h > 0 ? new Date(Date.now() + h * 3600 * 1000) : new Date("2200-01-01T00:00:00Z"); // 0 / empty => chat ban
    const { error } = await supabase.from("chat_mutes").upsert({ user_id, until: until.toISOString(), reason: String(reason || "admin").slice(0, 120), created_at: new Date().toISOString() }, { onConflict: "user_id" });
    if (error) throw error;
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete("/admin/mute/:userId", requireAuth, requireAdmin, async (req, res) => {
  try {
    if (!isValidUUID(req.params.userId)) return res.status(400).json({ error: "Invalid user" });
    const { error } = await supabase.from("chat_mutes").delete().eq("user_id", req.params.userId);
    if (error) throw error;
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
