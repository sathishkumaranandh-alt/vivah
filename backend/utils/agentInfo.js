// Who is behind a managed profile? Returns public "agent cards" for members that are managed by an agent.
// Never returns the agent's phone / e-mail.
import supabase from '../supabaseClient.js';

// Profiles run by the admin team show as OFFICIAL (not as a normal agent)
function cardOf(a) {
  if (a.role === 'admin') return { id: a.id, name: 'Deltawedds Team', code: 'OFFICIAL', business: 'Deltawedds Matrimony', city: null, verified: true };
  return { id: a.id, name: a.name || 'Agent', code: a.agent_code || null, business: a.agent_business || null, city: a.agent_city || null, verified: a.agent_status === 'verified' };
}

export async function agentCardsFor(userIds) {
  const out = {}; // userId -> card
  try {
    const ids = [...new Set((userIds || []).filter(Boolean))];
    if (!ids.length) return out;
    const { data: managed } = await supabase.from('users').select('id, managed_by').in('id', ids).eq('is_managed', true);
    const agentIds = [...new Set((managed || []).map((m) => m.managed_by).filter(Boolean))];
    if (!agentIds.length) return out;
    const { data: agents } = await supabase.from('users')
      .select('id, name, role, agent_code, agent_business, agent_city, agent_status').in('id', agentIds);
    const byId = Object.fromEntries((agents || []).map((a) => [a.id, a]));
    (managed || []).forEach((m) => {
      const a = byId[m.managed_by];
      if (!a) return;
      out[m.id] = cardOf(a);
    });
  } catch (e) { console.error('agentCardsFor error:', e?.message); }
  return out;
}

// Same for a list of agent ids (used for message / interest "sent by")
export async function agentCardsByAgentId(agentIds) {
  const out = {};
  try {
    const ids = [...new Set((agentIds || []).filter(Boolean))];
    if (!ids.length) return out;
    const { data: agents } = await supabase.from('users').select('id, name, role, agent_code, agent_business, agent_city, agent_status').in('id', ids);
    (agents || []).forEach((a) => { out[a.id] = cardOf(a); });
  } catch (e) { console.error('agentCardsByAgentId error:', e?.message); }
  return out;
}

const DEFAULT_CAPS = { interest_cap: 30, msg_cap: 150 };
export function agentCap(rules, key) {
  const v = Number((rules || {})[key]);
  return Number.isFinite(v) && v >= 0 ? v : (Number(process.env[key === 'interest_cap' ? 'AGENT_INTEREST_CAP' : 'AGENT_MSG_CAP']) || DEFAULT_CAPS[key]);
}
