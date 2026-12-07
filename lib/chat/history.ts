import type { SupabaseClient } from "@supabase/supabase-js";

// Saved help-chat history for signed-in founders (table public.chat_messages, row-level security:
// each user reads, adds and deletes only their own rows). Signed-out chats are never saved.

export type SavedMessage = { role: "user" | "assistant"; content: string };
export const HISTORY_LIMIT = 50;
/** Fired on window after the saved history is deleted, so the open chat clears too. */
export const CHAT_CLEARED_EVENT = "fortyfive:chat-cleared";
const MAX_CONTENT = 4000;

/** The user's last messages, oldest first. */
export async function loadChat(sb: SupabaseClient): Promise<{ ok: boolean; messages: SavedMessage[] }> {
  const { data, error } = await sb
    .from("chat_messages")
    .select("role, content, created_at")
    .order("created_at", { ascending: false })
    .limit(HISTORY_LIMIT);
  if (error || !data) return { ok: false, messages: [] };
  const rows = data as { role: string; content: string }[];
  return {
    ok: true,
    messages: rows
      .filter((r) => (r.role === "user" || r.role === "assistant") && typeof r.content === "string")
      .map((r) => ({ role: r.role as SavedMessage["role"], content: r.content }))
      .reverse(),
  };
}

/** Saves a question and its answer. user_id is filled in by the database from the session. */
export async function saveExchange(sb: SupabaseClient, question: string, answer: string): Promise<boolean> {
  const rows = [
    { role: "user", content: question.slice(0, MAX_CONTENT) },
    { role: "assistant", content: answer.slice(0, MAX_CONTENT) },
  ].filter((r) => r.content.trim());
  if (rows.length < 2) return false;
  const { error } = await sb.from("chat_messages").insert(rows);
  return !error;
}

/** Deletes every saved message of the signed-in user (the policy limits it to their own rows). */
export async function deleteChat(sb: SupabaseClient, userId: string): Promise<boolean> {
  const { error } = await sb.from("chat_messages").delete().eq("user_id", userId);
  return !error;
}
