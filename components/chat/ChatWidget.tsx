"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { CHAT_CLEARED_EVENT, loadChat, saveExchange } from "@/lib/chat/history";
import { CHAT as C } from "@/lib/copy";
import { getSupabase } from "@/lib/supabase/client";
import { cx } from "../ui/cx";
import { useToolkit } from "../toolkit/state";

const MAX_QUESTION = 1000;
const CLIENT_TIMEOUT_MS = 70_000;

type Status = "answered" | "not_in_help" | "use_quick_check" | "fallback" | "error";
type Message = {
  id: string;
  role: "user" | "assistant";
  text: string;
  status?: Status;
  sources?: string[];
  /** The question this answer replies to, for feedback. */
  question?: string;
  feedback?: "sending" | "sent";
};

let seq = 0;
const nextId = () => `m${++seq}`;

/**
 * "Ask FortyFive": a floating help chat on every page. Answers come from /api/chat (Pinecone help
 * search + Gemini, checked in code). Signed out it lives in memory only; signed in, each question and
 * answer is saved to the founder's own account (lib/chat/history.ts, row-level security).
 */
export function ChatWidget({ enabled }: { enabled: boolean }) {
  const { account } = useToolkit();
  const userId = account.user?.id ?? null;
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const launcherRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const loadedFor = useRef<string | null>(null);

  // Signed in: show the saved history (then this tab's new messages). Signed out: clear the screen.
  useEffect(() => {
    if (!userId) {
      if (loadedFor.current) setMessages([]);
      loadedFor.current = null;
      return;
    }
    if (loadedFor.current === userId) return;
    loadedFor.current = userId;
    const sb = getSupabase();
    if (!sb) return;
    let live = true;
    loadChat(sb).then((r) => {
      if (!live || !r.ok) return;
      const saved: Message[] = r.messages.map((m) => ({ id: nextId(), role: m.role, text: m.content, status: m.role === "assistant" ? "answered" : undefined }));
      setMessages((now) => [...saved, ...now]);
    });
    return () => {
      live = false;
    };
  }, [userId]);

  // "Delete my chat history" on the account page clears this screen too.
  useEffect(() => {
    const clear = () => setMessages([]);
    window.addEventListener(CHAT_CLEARED_EVENT, clear);
    return () => window.removeEventListener(CHAT_CLEARED_EVENT, clear);
  }, []);

  // Opening focuses the question box; closing returns focus to the launcher (once it is back on screen).
  const returnFocus = useRef(false);
  useEffect(() => {
    if (open) inputRef.current?.focus();
    else if (returnFocus.current) {
      returnFocus.current = false;
      launcherRef.current?.focus();
    }
  }, [open]);

  // Escape closes the chat wherever focus is (a clicked feedback button disappears, taking focus with it).
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        returnFocus.current = true;
        setOpen(false);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [messages, busy, open]);

  if (!enabled) return null;

  const close = () => {
    returnFocus.current = true;
    setOpen(false);
  };

  const ask = async (raw: string) => {
    const question = raw.trim();
    if (!question || busy || question.length > MAX_QUESTION) return;
    const history = messages
      .filter((m) => m.status !== "error")
      .slice(-6)
      .map((m) => ({ role: m.role, text: m.text }));
    setMessages((m) => [...m, { id: nextId(), role: "user", text: question }]);
    setInput("");
    setBusy(true);
    let reply: Message;
    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question, history }),
        signal: AbortSignal.timeout(CLIENT_TIMEOUT_MS),
      });
      const body = (await res.json().catch(() => ({}))) as { answer?: string | null; status?: Status; sources?: string[] };
      if (res.ok && body.status === "not_in_help" && !body.answer) {
        reply = { id: nextId(), role: "assistant", text: C.notInHelp, status: "not_in_help" };
      } else if (res.ok && body.answer && body.status) {
        reply = { id: nextId(), role: "assistant", text: body.answer, status: body.status, sources: body.sources ?? [], question };
      } else {
        reply = { id: nextId(), role: "assistant", text: res.status === 429 ? C.rateLimited : C.failed, status: "error" };
      }
    } catch {
      reply = { id: nextId(), role: "assistant", text: C.failed, status: "error" };
    }
    setMessages((m) => [...m, reply]);
    setBusy(false);
    const sb = userId ? getSupabase() : null;
    if (sb && reply.status !== "error") void saveExchange(sb, question, reply.text);
  };

  const sendFeedback = async (id: string, helpful: boolean) => {
    const msg = messages.find((m) => m.id === id);
    if (!msg?.question || msg.feedback) return;
    setMessages((all) => all.map((m) => (m.id === id ? { ...m, feedback: "sending" } : m)));
    try {
      await fetch("/api/chat/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: msg.question, answer: msg.text, helpful }),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      // Feedback is optional: a failure changes nothing for the founder.
    }
    setMessages((all) => all.map((m) => (m.id === id ? { ...m, feedback: "sent" } : m)));
  };

  const tooLong = input.trim().length > MAX_QUESTION;

  return (
    <>
      {!open && (
        <button
          ref={launcherRef}
          type="button"
          onClick={() => setOpen(true)}
          aria-expanded={false}
          aria-controls="chat-panel"
          className="fixed right-4 bottom-[calc(7rem+env(safe-area-inset-bottom))] z-40 inline-flex min-h-12 min-w-12 items-center justify-center gap-2 rounded-full bg-brand-700 p-3 sm:px-4 text-base font-semibold text-on-brand shadow-raised transition hover:bg-brand-800 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-brand-700 lg:right-6 lg:bottom-6"
        >
          <svg aria-hidden="true" viewBox="0 0 24 24" className="h-6 w-6 sm:h-5 sm:w-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12Z" />
          </svg>
          {/* Phones: a round icon button, so it covers less of the page; the name stays for screen readers. */}
          <span className="sr-only sm:not-sr-only">{C.launcher}</span>
        </button>
      )}

      {open && (
        <div
          id="chat-panel"
          role="dialog"
          aria-labelledby="chat-title"
          aria-describedby="chat-subtitle"
          className="fixed inset-x-0 bottom-0 z-50 flex h-[85dvh] flex-col overflow-hidden rounded-t-hero border border-line bg-surface text-ink shadow-raised sm:inset-x-auto sm:right-6 sm:bottom-6 sm:h-[min(640px,calc(100dvh-3rem))] sm:w-[400px] sm:rounded-hero"
        >
          <header className="flex items-start justify-between gap-3 border-b border-line px-4 py-3">
            <div>
              <h2 id="chat-title" className="text-lg font-semibold">
                {C.title}
              </h2>
              <p id="chat-subtitle" className="text-sm text-muted">
                {C.subtitle}
              </p>
            </div>
            <button
              type="button"
              onClick={close}
              aria-label={C.close}
              className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-button text-muted hover:bg-brand-50 hover:text-ink focus-visible:outline-3 focus-visible:outline-brand-700"
            >
              <svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <path d="M6 6l12 12M18 6 6 18" />
              </svg>
            </button>
          </header>

          <div ref={listRef} className="flex flex-1 flex-col gap-3 overflow-y-auto overscroll-contain px-4 py-4" aria-live="polite" aria-busy={busy}>
            <p className="rounded-input bg-brand-50 px-3 py-2 text-[15px]">{C.intro}</p>
            {messages.length === 0 && (
              <div className="flex flex-wrap gap-2" aria-label="Suggested questions">
                {C.suggestions.map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => ask(s)}
                    className="min-h-11 rounded-full border border-line px-3 py-2 text-left text-[15px] text-link hover:bg-brand-50 focus-visible:outline-3 focus-visible:outline-brand-700"
                  >
                    {s}
                  </button>
                ))}
              </div>
            )}
            {messages.map((m) => (
              <MessageBubble key={m.id} m={m} onFeedback={sendFeedback} onNavigate={() => setOpen(false)} />
            ))}
            {busy && <p className="text-[15px] text-muted">{C.thinking}</p>}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void ask(input);
            }}
            className="border-t border-line px-4 pt-3 pb-[calc(12px+env(safe-area-inset-bottom))] sm:pb-3"
          >
            <label htmlFor="chat-input" className="sr-only">
              {C.inputLabel}
            </label>
            <div className="flex items-end gap-2">
              <textarea
                id="chat-input"
                ref={inputRef}
                value={input}
                rows={1}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void ask(input);
                  }
                }}
                placeholder={C.placeholder}
                aria-invalid={tooLong}
                aria-describedby="chat-note"
                className="max-h-32 min-h-11 flex-1 resize-none rounded-input border border-control bg-surface px-3 py-2 text-base focus-visible:outline-3 focus-visible:outline-brand-700"
              />
              <button
                type="submit"
                disabled={busy || !input.trim() || tooLong}
                className="inline-flex min-h-11 items-center rounded-button bg-brand-700 px-4 font-semibold text-on-brand hover:bg-brand-800 disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-brand-700"
              >
                {C.send}
              </button>
            </div>
            <p id="chat-note" className={cx("mt-2 text-sm", tooLong ? "text-danger" : "text-muted")}>
              {tooLong ? C.tooLong(MAX_QUESTION) : `${C.privacyNote} ${userId ? C.savedNote : C.tabNote}`}
            </p>
          </form>
        </div>
      )}
    </>
  );
}

function MessageBubble({ m, onFeedback, onNavigate }: { m: Message; onFeedback: (id: string, helpful: boolean) => void; onNavigate: () => void }) {
  if (m.role === "user") {
    return <p className="ml-8 self-end whitespace-pre-wrap rounded-input bg-brand-700 px-3 py-2 text-[15px] text-on-brand">{m.text}</p>;
  }
  return (
    <div className="mr-4 flex flex-col gap-2 rounded-input border border-line px-3 py-2 text-[15px]">
      {m.status === "fallback" && <p className="text-sm text-muted">{C.fallbackNote}</p>}
      <p className="whitespace-pre-wrap">{m.text}</p>
      {m.sources && m.sources.length > 0 && (
        <p className="text-sm text-muted">
          {C.sources} {m.sources.join("; ")}
        </p>
      )}
      {m.status === "use_quick_check" && (
        <Link href="/check" onClick={onNavigate} className="font-semibold text-link underline underline-offset-2 hover:text-brand-800">
          {C.quickCheckLink}
        </Link>
      )}
      {(m.status === "not_in_help" || m.status === "error") && (
        <Link href="/#contact" onClick={onNavigate} className="font-semibold text-link underline underline-offset-2 hover:text-brand-800">
          {C.contactLink}
        </Link>
      )}
      {m.question &&
        (m.feedback === "sent" ? (
          <p className="text-sm text-muted">{C.thanks}</p>
        ) : (
          <div className="flex gap-1">
            <FeedbackButton label={C.helpful} disabled={m.feedback === "sending"} onClick={() => onFeedback(m.id, true)} path="M7 10v11M15 5.9 14 10h5.8a2 2 0 0 1 2 2.3l-1.4 7A2 2 0 0 1 18.4 21H7V10l4-8a3 3 0 0 1 4 3.9Z" />
            <FeedbackButton label={C.notHelpful} disabled={m.feedback === "sending"} onClick={() => onFeedback(m.id, false)} path="M17 14V3M9 18.1 10 14H4.2a2 2 0 0 1-2-2.3l1.4-7A2 2 0 0 1 5.6 3H17v11l-4 8a3 3 0 0 1-4-3.9Z" />
          </div>
        ))}
    </div>
  );
}

function FeedbackButton({ label, path, disabled, onClick }: { label: string; path: string; disabled: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-button text-muted hover:bg-brand-50 hover:text-ink disabled:opacity-60 focus-visible:outline-3 focus-visible:outline-brand-700"
    >
      <svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d={path} />
      </svg>
    </button>
  );
}

