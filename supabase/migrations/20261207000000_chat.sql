-- FortyFive help chatbot: saved chat history for signed-in founders, and answer feedback.
--
-- chat_messages: each signed-in user's own questions and the bot's answers. Row-level security
-- lets a user read, add and delete only their own rows; nobody else (not other users, not
-- signed-out visitors) can see them. Deleting the account deletes them too (on delete cascade).
-- Signed-out chats are never stored.
--
-- chat_feedback: a thumbs up/down that a visitor chooses to send, with the question and answer it
-- was about, so the help text can be improved. Insert-only through the API, like contact_messages:
-- the owner reads it in the Supabase dashboard.

create table if not exists public.chat_messages (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  role text not null check (role in ('user', 'assistant')),
  content text not null check (char_length(content) between 1 and 4000),
  created_at timestamptz not null default now()
);

create index if not exists chat_messages_user_created_idx on public.chat_messages (user_id, created_at);

alter table public.chat_messages enable row level security;

drop policy if exists "own chat: read" on public.chat_messages;
drop policy if exists "own chat: add" on public.chat_messages;
drop policy if exists "own chat: delete" on public.chat_messages;
create policy "own chat: read" on public.chat_messages for select to authenticated using (user_id = auth.uid());
create policy "own chat: add" on public.chat_messages for insert to authenticated with check (user_id = auth.uid());
create policy "own chat: delete" on public.chat_messages for delete to authenticated using (user_id = auth.uid());

revoke all on public.chat_messages from anon, authenticated;
grant select, insert, delete on public.chat_messages to authenticated;

create table if not exists public.chat_feedback (
  id uuid primary key default gen_random_uuid(),
  question text not null check (char_length(question) between 1 and 1000),
  answer text not null check (char_length(answer) between 1 and 4000),
  helpful boolean not null,
  created_at timestamptz not null default now()
);

alter table public.chat_feedback enable row level security;

drop policy if exists "anyone can send feedback" on public.chat_feedback;
create policy "anyone can send feedback" on public.chat_feedback
  for insert to anon, authenticated
  with check (true);

revoke all on public.chat_feedback from anon, authenticated;
grant insert on public.chat_feedback to anon, authenticated;
