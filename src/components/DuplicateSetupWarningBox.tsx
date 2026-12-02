import React, { useEffect, useRef, useState } from 'react';
import {
  AlertOctagon,
  KeyRound,
  MessageSquare,
  PhoneCall,
  Send,
  ShieldAlert,
  X,
} from 'lucide-react';
import type { ChatMessage } from '../shared/types';

export interface SupportAccountContext {
  userId: string;
  name: string;
  phone: string;
  role: string;
  threadKey: string;
}

interface DuplicateSetupWarningBoxProps {
  warningMessage: string;
  supportAccount: SupportAccountContext | null;
  attemptedPhone: string;
  onClose: () => void;
  onProceedToSignInWithTempPassword: (phone: string) => void;
}

/**
 * Giant Flashing Red Box with White Letters triggered IMMEDIATELY when a Driver or Admin
 * who already set up their password tries to re-set up their account as a first-time user.
 * Includes a prominent CONTACT SUPPORT button to open a live chat with Mandi Bonnette or Jack Hardy
 * so they can generate a one-time temporary password in the Admin Portal and send it to the user.
 */
export const DuplicateSetupWarningBox: React.FC<DuplicateSetupWarningBoxProps> = ({
  warningMessage,
  supportAccount,
  attemptedPhone,
  onClose,
  onProceedToSignInWithTempPassword,
}) => {
  const effectivePhone = supportAccount?.phone || attemptedPhone;
  const [chatOpen, setChatOpen] = useState(false);
  const [startingChat, setStartingChat] = useState(false);
  const [threadKey, setThreadKey] = useState<string | null>(supportAccount?.threadKey || null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [assignedAdminName, setAssignedAdminName] = useState<string | null>(null);
  const [chatStatus, setChatStatus] = useState<string>('ringing');
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const fetchThread = async (tKey: string, phoneToUse: string) => {
    try {
      const res = await fetch(
        `/api/auth/support-chat/${encodeURIComponent(tKey)}?phone=${encodeURIComponent(phoneToUse)}`
      );
      if (!res.ok) return;
      const data = await res.json();
      if (Array.isArray(data.messages)) {
        setMessages(data.messages);
      }
      if (data.session) {
        setAssignedAdminName(data.session.assignedAdminName || null);
        setChatStatus(data.session.status || 'ringing');
      }
    } catch {
      // ignore transient network hiccups during polling
    }
  };

  useEffect(() => {
    if (!chatOpen || !threadKey || !effectivePhone) return;
    fetchThread(threadKey, effectivePhone);
    const id = window.setInterval(() => {
      fetchThread(threadKey, effectivePhone);
    }, 2500);
    return () => window.clearInterval(id);
  }, [chatOpen, threadKey, effectivePhone]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages.length, chatOpen]);

  const handleOpenSupportChat = async () => {
    setChatError(null);
    setStartingChat(true);
    try {
      const res = await fetch('/api/auth/support-chat/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: effectivePhone }),
      });
      const data = await res.json();
      if (!res.ok) {
        setChatError(data.error || 'Unable to connect to Support Chat right now.');
        return;
      }
      setThreadKey(data.threadKey);
      setChatOpen(true);
      await fetchThread(data.threadKey, effectivePhone);
    } catch {
      setChatError('Network error connecting to Support Chat. Please call Mandi or Jack directly.');
    } finally {
      setStartingChat(false);
    }
  };

  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!threadKey || !draft.trim()) return;
    setChatError(null);
    setSending(true);
    try {
      const res = await fetch(
        `/api/auth/support-chat/${encodeURIComponent(threadKey)}/message`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ phone: effectivePhone, message: draft.trim() }),
        }
      );
      const data = await res.json();
      if (!res.ok) {
        setChatError(data.error || 'Could not send message.');
        return;
      }
      setDraft('');
      await fetchThread(threadKey, effectivePhone);
    } catch {
      setChatError('Network error sending message.');
    } finally {
      setSending(false);
    }
  };

  const hasTempPasswordMessage = messages.some(
    (m) =>
      (m.senderRole === 'admin' || m.senderRole === 'co_admin') &&
      m.message.includes('Temporary Password Issued by')
  );

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-label={warningMessage}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 overflow-y-auto"
    >
      <div className="w-full max-w-2xl space-y-4 my-auto">
        {/* GIANT FLASHING RED BOX WITH WHITE LETTERS */}
        <div className="animate-warning-flash rounded-3xl border-4 border-white p-6 sm:p-10 text-center text-white space-y-5 relative">
          <button
            type="button"
            onClick={onClose}
            aria-label="Close warning"
            className="absolute top-4 right-4 rounded-xl bg-black/30 p-2 text-white hover:bg-black/50 cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>

          <div className="flex justify-center">
            <div className="rounded-full bg-white/15 p-4 ring-4 ring-white/50">
              <AlertOctagon className="h-14 w-14 text-white" />
            </div>
          </div>

          <h2 className="text-3xl sm:text-5xl font-black uppercase tracking-tight leading-none text-white drop-shadow-sm">
            {warningMessage}
          </h2>

          <p className="text-sm sm:text-base font-extrabold text-white/95 max-w-xl mx-auto leading-relaxed">
            This account has ALREADY been set up! First-time password setup cannot be used again if
            you forgot your password. Click <strong>CONTACT SUPPORT</strong> below to chat directly
            with Mandi Bonnette or Jack Hardy so they can generate a one-time temporary password for
            you to log in with and immediately change before proceeding.
          </p>

          <div className="flex flex-wrap items-center justify-center gap-3 text-xs sm:text-sm font-mono font-extrabold text-white bg-black/25 rounded-2xl px-4 py-3 border border-white/40">
            <span className="inline-flex items-center gap-1.5">
              <MessageSquare className="h-4 w-4" />
              Supervisor Chat: Jack Hardy &amp; Mandi Bonnette (Supervisor Numbers Masked)
            </span>
          </div>

          {/* CONTACT SUPPORT BUTTON */}
          <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
            <button
              type="button"
              disabled={startingChat}
              onClick={handleOpenSupportChat}
              className="min-h-[54px] inline-flex items-center justify-center gap-2.5 rounded-2xl bg-white px-7 py-3.5 text-base font-black uppercase tracking-wide text-red-700 shadow-xl hover:bg-red-50 active:scale-[0.99] transition-all cursor-pointer disabled:opacity-60"
            >
              <MessageSquare className="h-5 w-5" />
              {startingChat
                ? 'Connecting to Mandi & Jack...'
                : chatOpen
                  ? 'Support Chat Open Below'
                  : 'CONTACT SUPPORT'}
            </button>

            <button
              type="button"
              onClick={() => onProceedToSignInWithTempPassword(effectivePhone)}
              className="min-h-[54px] inline-flex items-center justify-center gap-2 rounded-2xl border-2 border-white bg-black/30 px-5 py-3 text-sm font-extrabold text-white hover:bg-black/45 cursor-pointer"
            >
              <KeyRound className="h-4 w-4" />
              Sign In with Temp Password
            </button>
          </div>

          {chatError && (
            <div className="rounded-xl bg-black/40 border border-white/50 px-4 py-2 text-xs font-bold text-white">
              {chatError}
            </div>
          )}
        </div>

        {/* LIVE SUPPORT CHAT WITH MANDY BONNETTE OR JACK HARDY */}
        {chatOpen && threadKey && (
          <div className="rounded-3xl border-2 border-slate-200 bg-white shadow-2xl overflow-hidden">
            <div className="bg-slate-950 text-white px-5 py-3.5 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ShieldAlert className="h-5 w-5 text-red-400" />
                <div>
                  <div className="text-sm font-extrabold">
                    Contact Support — Password Reset Chat (Mandi Bonnette &amp; Jack Hardy)
                  </div>
                  <div className="text-[11px] text-slate-300">
                    {assignedAdminName
                      ? `Connected with ${assignedAdminName}`
                      : chatStatus === 'queued'
                        ? 'In Support Queue — Mandi or Jack will respond shortly'
                        : 'Alerting Mandi & Jack in Admin Portal now...'}
                  </div>
                </div>
              </div>
              <span className="font-mono text-[11px] text-slate-300">
                Account: {effectivePhone}
              </span>
            </div>

            <div
              ref={scrollRef}
              className="max-h-64 overflow-y-auto p-4 space-y-2.5 bg-slate-50"
            >
              {messages.length === 0 ? (
                <div className="text-center text-xs text-slate-500 py-4">
                  Connecting your password reset request to Mandi &amp; Jack...
                </div>
              ) : (
                messages.map((m) => {
                  const isAdminMsg = m.senderRole === 'admin' || m.senderRole === 'co_admin';
                  const isTempPwdMsg =
                    isAdminMsg && m.message.includes('Temporary Password Issued by');
                  return (
                    <div
                      key={m.id}
                      className={`flex flex-col ${isAdminMsg ? 'items-start' : 'items-end'}`}
                    >
                      <div
                        className={`max-w-[88%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed ${
                          isTempPwdMsg
                            ? 'border-2 border-emerald-500 bg-emerald-50 text-emerald-950 font-bold'
                            : isAdminMsg
                              ? 'bg-blue-700 text-white'
                              : 'bg-white border border-slate-200 text-slate-900'
                        }`}
                      >
                        <div className="text-[10px] font-extrabold opacity-80 mb-0.5">
                          {m.senderName} ·{' '}
                          {new Date(m.createdAt).toLocaleTimeString([], {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </div>
                        <div className="whitespace-pre-wrap break-words">{m.message}</div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {hasTempPasswordMessage && (
              <div className="border-t border-emerald-200 bg-emerald-50 px-4 py-3 flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-extrabold text-emerald-950">
                  Temporary password received! Sign in now — you will be required to immediately set
                  a new private password before proceeding.
                </span>
                <button
                  type="button"
                  onClick={() => onProceedToSignInWithTempPassword(effectivePhone)}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-extrabold text-white hover:bg-emerald-700 cursor-pointer"
                >
                  <KeyRound className="h-3.5 w-3.5" />
                  Sign In &amp; Change Password Now
                </button>
              </div>
            )}

            <form
              onSubmit={handleSendMessage}
              className="border-t border-slate-200 bg-white p-3 flex items-center gap-2"
            >
              <input
                type="text"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                placeholder="Message Mandi or Jack for your temporary password..."
                className="flex-1 rounded-xl border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-blue-700 focus:outline-none"
              />
              <button
                type="submit"
                disabled={sending || !draft.trim()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-blue-700 px-4 py-2 text-xs font-extrabold text-white hover:bg-blue-800 disabled:opacity-40 cursor-pointer"
              >
                <Send className="h-3.5 w-3.5" />
                Send
              </button>
            </form>
          </div>
        )}
      </div>
    </div>
  );
};
