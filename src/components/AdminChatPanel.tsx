import React, { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  KeyRound,
  Lock,
  MessageSquare,
  Phone,
  RotateCcw,
  Send,
  Shield,
  X,
  XCircle,
} from 'lucide-react';
import type { ChatMessage, ChatSession, RideRecord, UserRole } from '../shared/types';

interface AdminChatPanelProps {
  messages: ChatMessage[];
  chatSessions?: ChatSession[];
  currentUserId: string;
  currentUserName: string;
  currentUserRole: UserRole;
  activeAdminPhone?: string;
  onlineAdminCount?: number;
  activeRide?: RideRecord | null;
  allRides?: RideRecord[];
  initialThreadKey?: string;
  title?: string;
  onClose?: () => void;
  onSendMessage: (payload: {
    threadKey: string;
    senderId: string;
    senderName: string;
    senderRole: UserRole;
    rideId: string | null;
    message: string;
  }) => Promise<void>;
  onAcceptSession?: (threadKey: string) => Promise<void>;
  onRequeueSession?: (threadKey: string) => Promise<void>;
  onCloseSession?: (threadKey: string) => Promise<void>;
  onQuickRefund?: (rideId: string, amount: number, reason: string) => Promise<void>;
  onGuestDecision?: (rideId: string, approve: boolean, reason: string) => Promise<void>;
  onGenerateTempPasswordForThread?: (
    targetUserId: string,
    customerRole: UserRole,
    customerName: string
  ) => Promise<void>;
}

/**
 * Live Chat - Customer Service:
 * - On Rider/Driver views: Shows ONLY "Live Chat - Customer Service" and live queue status.
 *   Admin phone numbers are ALWAYS masked/stripped server-side and never displayed to customers.
 * - On Admin/Co-Admin views: Links active chat to the logged-in Admin's masked phone number,
 *   enforces strictly 1 active chat at a time for safety & keeping accounts in line, and lets
 *   admins accept from queue, place back in queue, or close & auto-ring the next queued customer.
 */
export const AdminChatPanel: React.FC<AdminChatPanelProps> = ({
  messages,
  chatSessions = [],
  currentUserId,
  currentUserName,
  currentUserRole,
  activeAdminPhone,
  onlineAdminCount = 2,
  activeRide,
  allRides = [],
  initialThreadKey,
  title,
  onClose,
  onSendMessage,
  onAcceptSession,
  onRequeueSession,
  onCloseSession,
  onQuickRefund,
  onGuestDecision,
  onGenerateTempPasswordForThread,
}) => {
  const isAdmin = currentUserRole === 'admin' || currentUserRole === 'co_admin';
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [guestDecisionReason, setGuestDecisionReason] = useState('');
  const [guestDecisionBusy, setGuestDecisionBusy] = useState(false);
  const [tempPwdBusy, setTempPwdBusy] = useState(false);

  const allActiveSessions = useMemo(
    () => chatSessions.filter((s) => s.status === 'active'),
    [chatSessions]
  );

  // Per-Supervisor active chats: 1 active rider chat per Supervisor + unlimited Driver Advice chats accepted anytime!
  const myActiveSessions = useMemo(
    () =>
      isAdmin
        ? chatSessions.filter((s) => s.status === 'active' && s.assignedAdminId === currentUserId)
        : chatSessions.filter(
            (s) => s.status === 'active' && s.threadKey === (initialThreadKey || currentUserId)
          ),
    [chatSessions, isAdmin, currentUserId, initialThreadKey]
  );

  const activeSession = myActiveSessions[0] || null;

  const myActiveRiderSession = useMemo(
    () => (isAdmin ? myActiveSessions.find((s) => s.customerRole !== 'driver') || null : null),
    [isAdmin, myActiveSessions]
  );

  const otherSupervisorActiveSessions = useMemo(
    () =>
      isAdmin
        ? chatSessions.filter(
            (s) => s.status === 'active' && s.assignedAdminId && s.assignedAdminId !== currentUserId
          )
        : [],
    [chatSessions, isAdmin, currentUserId]
  );

  const waitingSessions = useMemo(
    () =>
      chatSessions
        .filter((s) => s.status === 'ringing' || s.status === 'queued')
        .sort((a, b) => {
          const aDrv = a.customerRole === 'driver' ? 0 : 1;
          const bDrv = b.customerRole === 'driver' ? 0 : 1;
          if (aDrv !== bDrv) return aDrv - bDrv;
          return a.queuedAt.localeCompare(b.queuedAt);
        }),
    [chatSessions]
  );

  const threadKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const s of myActiveSessions) keys.add(s.threadKey);
    for (const s of otherSupervisorActiveSessions) keys.add(s.threadKey);
    for (const s of waitingSessions) keys.add(s.threadKey);
    for (const s of chatSessions) keys.add(s.threadKey);
    for (const m of messages) keys.add(m.threadKey);
    return Array.from(keys);
  }, [myActiveSessions, otherSupervisorActiveSessions, waitingSessions, chatSessions, messages]);

  const [selectedThread, setSelectedThread] = useState<string>(
    isAdmin ? activeSession?.threadKey || threadKeys[0] || 'rider-1' : currentUserId
  );

  // Auto-focus when this Supervisor has no selected active thread yet
  useEffect(() => {
    if (
      isAdmin &&
      myActiveSessions.length > 0 &&
      !myActiveSessions.some((s) => s.threadKey === selectedThread)
    ) {
      setSelectedThread(myActiveSessions[0].threadKey);
    }
  }, [isAdmin, myActiveSessions, selectedThread]);

  const [refundAmount, setRefundAmount] = useState('');
  const [refundReason, setRefundReason] = useState('Customer chat adjustment');

  const activeThreadKey = isAdmin
    ? selectedThread || threadKeys[0] || 'rider-1'
    : initialThreadKey || currentUserId;

  const selectedSession = useMemo(
    () => chatSessions.find((s) => s.threadKey === activeThreadKey) || null,
    [chatSessions, activeThreadKey]
  );

  const threadMessages = useMemo(
    () => messages.filter((m) => m.threadKey === activeThreadKey),
    [messages, activeThreadKey]
  );

  const customerQueuePosition = useMemo(() => {
    if (isAdmin) return 0;
    const idx = waitingSessions.findIndex((s) => s.threadKey === activeThreadKey);
    return idx >= 0 ? idx + 1 : 0;
  }, [isAdmin, waitingSessions, activeThreadKey]);

  const linkedRide = useMemo(() => {
    if (!isAdmin) return activeRide || null;
    if (selectedSession?.rideId) {
      const r = allRides.find((ride) => ride.id === selectedSession.rideId);
      if (r) return r;
    }
    const latestWithRide = [...threadMessages].reverse().find((m) => m.rideId);
    if (latestWithRide?.rideId) {
      return allRides.find((r) => r.id === latestWithRide.rideId) || null;
    }
    return (
      allRides.find((r) => r.riderId === activeThreadKey || r.driverId === activeThreadKey) || null
    );
  }, [isAdmin, activeRide, selectedSession, threadMessages, allRides, activeThreadKey]);

  const isOwnedByOtherSupervisor =
    isAdmin &&
    selectedSession?.status === 'active' &&
    Boolean(selectedSession.assignedAdminId) &&
    selectedSession.assignedAdminId !== currentUserId;

  const isSelectedDriverThread = selectedSession?.customerRole === 'driver';

  const isSelectedThreadLockedByOther =
    isAdmin &&
    !isSelectedDriverThread &&
    Boolean(myActiveRiderSession && myActiveRiderSession.threadKey !== activeThreadKey);

  const canAdminReplyToSelected =
    isAdmin &&
    selectedSession?.status === 'active' &&
    selectedSession.assignedAdminId === currentUserId;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!text.trim() || sending) return;
    setLocalError(null);
    setSending(true);
    try {
      await onSendMessage({
        threadKey: activeThreadKey,
        senderId: currentUserId,
        senderName: currentUserName,
        senderRole: currentUserRole,
        rideId: linkedRide?.id || activeRide?.id || null,
        message: text.trim(),
      });
      setText('');
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Unable to send message.');
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-4 py-3">
        <div className="flex items-center gap-2">
          <MessageSquare className="h-4 w-4 text-blue-700" />
          <h3 className="text-sm font-bold text-slate-900">
            {title ||
              (isAdmin
                ? 'Supervisor Chat Desk (1 Active Chat Per Supervisor)'
                : 'Supervisor Chat')}
          </h3>
          {isAdmin && (
            <span className="inline-flex items-center gap-1.5 rounded border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-extrabold tracking-wide text-emerald-700">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse" />
              LIVE
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {isAdmin ? (
            <div className="flex items-center gap-1.5 text-xs text-slate-700 font-mono">
              <Shield className="h-3.5 w-3.5 text-blue-700 shrink-0" />
              <span>
                Your Line:{' '}
                <strong>{activeSession?.linkedAdminPhone || activeAdminPhone || 'Masked'}</strong>{' '}
                <span className="text-slate-500">(Masked as &ldquo;Supervisor Chat&rdquo;)</span>
              </span>
            </div>
          ) : (
            <span className="text-xs text-slate-500">
              24/7 Rides Supervisor Chat · Supervisor # Masked
            </span>
          )}
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Supervisor Chat"
              className="rounded-lg p-1 text-slate-500 hover:bg-slate-200 hover:text-slate-900 cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      {/* Customer-Facing Queue / Connection Status Banner (NEVER shows any admin phone number) */}
      {!isAdmin && (
        <div
          className={`border-b px-4 py-2.5 text-xs font-semibold flex items-center gap-2 ${
            selectedSession?.status === 'active'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
              : selectedSession?.status === 'ringing'
                ? 'border-blue-200 bg-blue-50 text-blue-900'
                : selectedSession?.status === 'queued'
                  ? 'border-amber-200 bg-amber-50 text-amber-950'
                  : 'border-slate-200 bg-slate-50/70 text-slate-600'
          }`}
        >
          {selectedSession?.status === 'active' ? (
            <>
              <CheckCircle2 className="h-4 w-4 text-emerald-700 shrink-0" />
              <span>
                Connected with <strong>Supervisor Chat</strong>. Supervisor phone number is masked
                for privacy.
              </span>
            </>
          ) : selectedSession?.status === 'ringing' ? (
            <>
              <Clock className="h-4 w-4 text-blue-700 shrink-0" />
              <span>
                Alerting Available Supervisor — routed masked as Supervisor Chat (your phone number
                is visible to the Supervisor).
              </span>
            </>
          ) : selectedSession?.status === 'queued' ? (
            <>
              <Clock className="h-4 w-4 text-amber-700 shrink-0" />
              <span>
                You are in the Supervisor Chat Queue
                {customerQueuePosition > 0 ? ` (Position #${customerQueuePosition})` : ''}. As soon
                as a Supervisor becomes available, your chat will route straight to them masked as
                Supervisor Chat.
              </span>
            </>
          ) : (
            <>
              <MessageSquare className="h-4 w-4 text-slate-500 shrink-0" />
              <span>
                {currentUserRole === 'driver'
                  ? 'Have a question or concern? Send a message below to dispatch available Supervisors — driver chats can be accepted anytime for ASAP advice.'
                  : 'Send a message below to reach the online Supervisor. Supervisor numbers stay masked; your number is shown to the Supervisor.'}
              </span>
            </>
          )}
        </div>
      )}

      {/* Admin Queue & 1-Active-Chat Safety Controls */}
      {isAdmin && (
        <div className="border-b border-slate-200 bg-white px-4 py-3 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 font-bold text-slate-800">
              <Lock className="h-3.5 w-3.5 text-blue-700" />
              <span>
                1 Active Chat Per Supervisor ·{' '}
                {onlineAdminCount >= 2
                  ? `${onlineAdminCount} Admins Online (Routes to Next Available, Masked as "Supervisor Chat")`
                  : onlineAdminCount === 1
                    ? '1 Admin Online (Handles All Requests, Masked as "Supervisor Chat")'
                    : 'No Admins Marked Online'}
              </span>
            </div>
            <span className="font-mono text-[11px] text-slate-500">
              {allActiveSessions.length} Active ({activeSession ? '1 Yours' : 'You: Available'}) ·{' '}
              {waitingSessions.length} Waiting in Queue
            </span>
          </div>

          {/* Active Chat Banner(s) (Yours — includes Rider chat + any Driver Advice chats accepted anytime) */}
          {myActiveSessions.length > 0 ? (
            <div className="space-y-2">
              {myActiveSessions.map((sess) => {
                const isDrv = sess.customerRole === 'driver';
                return (
                  <div
                    key={sess.threadKey}
                    className={`rounded-xl border p-3 flex flex-wrap items-center justify-between gap-3 text-xs ${
                      isDrv
                        ? 'border-blue-300 bg-blue-50/80'
                        : 'border-emerald-300 bg-emerald-50/80'
                    }`}
                  >
                    <div className="space-y-0.5">
                      <div className="font-extrabold text-slate-950 flex flex-wrap items-center gap-1.5">
                        <CheckCircle2
                          className={`h-4 w-4 ${isDrv ? 'text-blue-700' : 'text-emerald-700'}`}
                        />
                        <span>
                          {isDrv ? 'Active Driver Advice Chat' : 'Your Active Chat'}:{' '}
                          {sess.customerName} ({sess.customerRole})
                        </span>
                        {isDrv && (
                          <span className="rounded bg-blue-700 px-1.5 py-0.5 text-[10px] font-extrabold text-white uppercase">
                            Driver · ASAP Advice
                          </span>
                        )}
                        {sess.customerPhone && (
                          <span className="inline-flex items-center gap-1 rounded bg-white border border-emerald-300 px-2 py-0.5 font-mono text-[11px] font-extrabold text-emerald-950">
                            <Phone className="h-3 w-3 text-emerald-700" />
                            {sess.customerPhone}
                          </span>
                        )}
                      </div>
                      <div className="text-slate-800/90 flex flex-wrap items-center gap-2">
                        <span>
                          Handled by: <strong>{sess.assignedAdminName}</strong>
                        </span>
                        <span>·</span>
                        <span className="inline-flex items-center gap-1 font-mono">
                          <Shield className="h-3 w-3" />
                          Your Line: {sess.linkedAdminPhone || 'Masked'} (shown as &ldquo;Supervisor
                          Chat&rdquo;)
                        </span>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {selectedThread !== sess.threadKey && (
                        <button
                          type="button"
                          onClick={() => setSelectedThread(sess.threadKey)}
                          className="rounded-lg border border-blue-400 bg-white px-2.5 py-1.5 text-xs font-bold text-blue-900 hover:bg-blue-100 cursor-pointer"
                        >
                          Open Thread
                        </button>
                      )}
                      {onRequeueSession && (
                        <button
                          type="button"
                          onClick={() => onRequeueSession(sess.threadKey)}
                          className="rounded-lg border border-amber-400 bg-amber-50 px-2.5 py-1.5 text-xs font-bold text-amber-900 hover:bg-amber-100 cursor-pointer"
                        >
                          Place Back in Queue
                        </button>
                      )}
                      {onCloseSession && (
                        <button
                          type="button"
                          onClick={() => {
                            if (selectedThread === sess.threadKey) {
                              setSelectedThread('');
                            }
                            onCloseSession(sess.threadKey);
                          }}
                          className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-bold text-white hover:bg-slate-800 cursor-pointer"
                        >
                          <XCircle className="h-3.5 w-3.5" />
                          Close &amp; Delete Chat
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600">
              You are currently <strong>Available</strong>. Accept an incoming or queued request
              below — driver chats can be accepted anytime for ASAP advice.
            </div>
          )}

          {/* Other Supervisor's Concurrent Active Chat Info */}
          {otherSupervisorActiveSessions.length > 0 && (
            <div className="rounded-xl border border-blue-200 bg-blue-50/70 px-3 py-2 text-xs text-blue-950 flex flex-wrap items-center justify-between gap-2">
              {otherSupervisorActiveSessions.map((os) => (
                <div key={os.threadKey} className="flex flex-wrap items-center gap-1.5">
                  <Shield className="h-3.5 w-3.5 text-blue-700 shrink-0" />
                  <span>
                    <strong>{os.assignedAdminName || 'Other Supervisor'}</strong> is currently
                    assisting <strong>{os.customerName}</strong> (masked as &ldquo;Supervisor
                    Chat&rdquo;).
                  </span>
                </div>
              ))}
            </div>
          )}

          {/* Waiting / Ringing Queue */}
          {waitingSessions.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-[11px] font-extrabold uppercase tracking-wide text-amber-800">
                Supervisor Chat Queue ({waitingSessions.length})
              </div>
              <div className="divide-y divide-amber-200 rounded-xl border border-amber-300 bg-amber-50/50">
                {waitingSessions.map((ws, idx) => (
                  <div
                    key={ws.threadKey}
                    className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="font-bold text-slate-900 flex flex-wrap items-center gap-1.5">
                        <span className="font-mono text-amber-800">#{idx + 1}</span>
                        <span>{ws.customerName}</span>
                        <span className="text-[11px] uppercase text-slate-500">
                          ({ws.customerRole})
                        </span>
                        {ws.customerPhone && (
                          <span className="inline-flex items-center gap-1 rounded bg-white border border-amber-300 px-1.5 py-0.5 font-mono text-[11px] font-bold text-slate-900">
                            <Phone className="h-3 w-3 text-blue-700" />
                            {ws.customerPhone}
                          </span>
                        )}
                        {ws.customerRole === 'driver' && (
                          <span className="rounded bg-blue-700 px-1.5 py-0.5 text-[10px] font-extrabold text-white uppercase">
                            Driver · Accept Anytime
                          </span>
                        )}
                        <span
                          className={`text-[10px] font-extrabold uppercase px-1.5 py-0.5 rounded ${
                            ws.status === 'ringing'
                              ? 'bg-red-100 text-red-800'
                              : 'bg-amber-200 text-amber-950'
                          }`}
                        >
                          {ws.status === 'ringing' ? 'Alerting' : 'In Queue'}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-600 truncate max-w-md">
                        &ldquo;{ws.lastMessage}&rdquo;
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => setSelectedThread(ws.threadKey)}
                        className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
                      >
                        View
                      </button>
                      {onAcceptSession && (
                        <button
                          type="button"
                          disabled={ws.customerRole !== 'driver' && Boolean(myActiveRiderSession)}
                          onClick={async () => {
                            setSelectedThread(ws.threadKey);
                            await onAcceptSession(ws.threadKey);
                          }}
                          title={
                            ws.customerRole === 'driver'
                              ? 'Driver advice chat — accept anytime to lend advice ASAP'
                              : myActiveRiderSession
                                ? 'Close or re-queue your active rider chat first (1 active rider chat per Supervisor).'
                                : 'Accept this chat and link your masked phone number'
                          }
                          className="rounded-lg bg-emerald-600 px-3 py-1 text-xs font-bold text-white hover:bg-emerald-700 disabled:bg-slate-300 disabled:text-slate-600 disabled:cursor-not-allowed cursor-pointer"
                        >
                          {ws.customerRole === 'driver' ? 'Accept Driver Chat' : 'Accept Chat'}
                        </button>
                      )}
                      {ws.status === 'ringing' && onRequeueSession && (
                        <button
                          type="button"
                          onClick={() => onRequeueSession(ws.threadKey)}
                          className="rounded-lg border border-amber-400 bg-white px-2.5 py-1 text-xs font-bold text-amber-900 hover:bg-amber-100 cursor-pointer"
                        >
                          Back to Queue
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Thread History Switcher */}
          {threadKeys.length > 0 && (
            <div className="flex flex-wrap gap-1.5 pt-1">
              {threadKeys.map((tk) => {
                const sess = chatSessions.find((s) => s.threadKey === tk);
                const sample = messages.find(
                  (m) =>
                    m.threadKey === tk && m.senderRole !== 'admin' && m.senderRole !== 'co_admin'
                );
                const label = sess?.customerName || sample?.senderName || tk;
                const statusTag =
                  sess?.status === 'active'
                    ? ' · ACTIVE'
                    : sess?.status === 'ringing'
                      ? ' · ALERT'
                      : sess?.status === 'queued'
                        ? ' · QUEUED'
                        : '';
                return (
                  <button
                    key={tk}
                    type="button"
                    onClick={() => setSelectedThread(tk)}
                    className={`rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                      activeThreadKey === tk
                        ? 'bg-blue-700 text-white'
                        : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                    }`}
                  >
                    {label}
                    {statusTag}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Automatic Guest Checkout Approval Decision Card (Admin Only — Mandatory Keyed-In Reason) */}
      {isAdmin &&
        linkedRide &&
        linkedRide.isGuest &&
        linkedRide.status === 'pending_admin_approval' &&
        onGuestDecision && (
          <div className="border-b-2 border-amber-400 bg-amber-50 px-4 py-3.5 space-y-2.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-extrabold text-amber-950 flex items-center gap-1.5">
                <Shield className="h-4 w-4 text-amber-700" />
                Guest Checkout Approval Required — {linkedRide.riderName} ({linkedRide.riderPhone})
              </div>
              <span className="font-mono font-bold text-slate-900">
                ${linkedRide.totalFare.toFixed(2)} ({linkedRide.paymentMethod.toUpperCase()})
              </span>
            </div>
            <div className="text-[11px] text-amber-900">
              <strong>Route:</strong> {linkedRide.pickupAddress} → {linkedRide.dropoffAddress}
            </div>
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
              <input
                type="text"
                value={guestDecisionReason}
                onChange={(e) => {
                  setGuestDecisionReason(e.target.value);
                  setLocalError(null);
                }}
                placeholder="Key in reason for Approve or Decline (REQUIRED)..."
                className="flex-1 rounded-xl border border-amber-400 bg-white px-3 py-2 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
              />
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={guestDecisionBusy || !guestDecisionReason.trim()}
                  onClick={async () => {
                    if (!guestDecisionReason.trim()) {
                      setLocalError('A reason must be keyed in before approving or declining.');
                      return;
                    }
                    setGuestDecisionBusy(true);
                    setLocalError(null);
                    try {
                      await onGuestDecision(linkedRide.id, true, guestDecisionReason.trim());
                      setGuestDecisionReason('');
                    } catch (err) {
                      setLocalError(err instanceof Error ? err.message : 'Unable to approve guest ride.');
                    } finally {
                      setGuestDecisionBusy(false);
                    }
                  }}
                  className="inline-flex items-center gap-1 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-extrabold text-white hover:bg-emerald-700 disabled:bg-slate-300 disabled:text-slate-600 disabled:cursor-not-allowed cursor-pointer"
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Approve Guest Ride
                </button>
                <button
                  type="button"
                  disabled={guestDecisionBusy || !guestDecisionReason.trim()}
                  onClick={async () => {
                    if (!guestDecisionReason.trim()) {
                      setLocalError('A reason must be keyed in before approving or declining.');
                      return;
                    }
                    setGuestDecisionBusy(true);
                    setLocalError(null);
                    try {
                      await onGuestDecision(linkedRide.id, false, guestDecisionReason.trim());
                      setGuestDecisionReason('');
                    } catch (err) {
                      setLocalError(err instanceof Error ? err.message : 'Unable to decline guest ride.');
                    } finally {
                      setGuestDecisionBusy(false);
                    }
                  }}
                  className="inline-flex items-center gap-1 rounded-xl bg-red-600 px-3.5 py-2 text-xs font-extrabold text-white hover:bg-red-700 disabled:bg-slate-300 disabled:text-slate-600 disabled:cursor-not-allowed cursor-pointer"
                >
                  <XCircle className="h-3.5 w-3.5" />
                  Decline Guest Ride
                </button>
              </div>
            </div>
            {!guestDecisionReason.trim() && (
              <p className="text-[11px] font-semibold text-amber-800">
                Key in a reason above to enable Approve or Decline. Your decision &amp; reason will
                be sent straight to the guest rider in this chat.
              </p>
            )}
          </div>
        )}

      {/* Admin-only Transaction Context & Inline Refund Tool */}
      {isAdmin && linkedRide && onQuickRefund && (
        <div className="border-b border-slate-200 bg-blue-50/70 px-4 py-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <span className="font-bold text-slate-900">Tracked Ride: {linkedRide.id}</span>
              <span className="mx-1.5 text-slate-400">·</span>
              <span className="font-mono text-slate-700">
                {linkedRide.paymentMethod === 'cash' ? 'CASH' : 'CARD'}
              </span>
              <span className="mx-1.5 text-slate-400">·</span>
              <span className="font-mono font-bold text-slate-900">
                ${linkedRide.totalFare.toFixed(2)}
              </span>
              {linkedRide.refundAmount > 0 && (
                <span className="ml-2 font-semibold text-red-700">
                  (Refunded: ${linkedRide.refundAmount.toFixed(2)})
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              <input
                type="number"
                step="0.01"
                min="0"
                max={linkedRide.totalFare}
                value={refundAmount}
                onChange={(e) => setRefundAmount(e.target.value)}
                placeholder={`Max $${linkedRide.totalFare.toFixed(2)}`}
                className="w-28 rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs font-mono"
              />
              <input
                type="text"
                value={refundReason}
                onChange={(e) => setRefundReason(e.target.value)}
                placeholder="Reason"
                className="w-36 rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs"
              />
              <button
                type="button"
                onClick={async () => {
                  const amt = Number(refundAmount || linkedRide.totalFare);
                  if (amt <= 0) return;
                  await onQuickRefund(linkedRide.id, amt, refundReason);
                  setRefundAmount('');
                }}
                className="inline-flex items-center gap-1 rounded-lg bg-red-600 px-2.5 py-1 text-xs font-bold text-white hover:bg-red-700 cursor-pointer"
              >
                <RotateCcw className="h-3 w-3" />
                Refund
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Admin-only Password Reset Support Bar: One-click Generate Temp Password & Send to Driver/Admin Chat */}
      {isAdmin &&
        activeThreadKey.startsWith('pwreset-') &&
        onGenerateTempPasswordForThread && (
          <div className="border-b border-red-200 bg-red-50 px-4 py-3 text-xs flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="font-extrabold text-red-900 flex items-center gap-1.5">
                <KeyRound className="h-3.5 w-3.5" />
                Password Reset Support Thread
              </div>
              <div className="text-[11px] text-red-800">
                Generate a one-time temporary password and deliver it straight into this chat. The
                user will be forced to immediately change it before proceeding.
              </div>
            </div>
            <button
              type="button"
              disabled={tempPwdBusy}
              onClick={async () => {
                setTempPwdBusy(true);
                setLocalError(null);
                try {
                  const targetId = activeThreadKey.slice('pwreset-'.length);
                  const role: UserRole =
                    selectedSession?.customerRole === 'admin' ||
                    selectedSession?.customerRole === 'co_admin'
                      ? selectedSession.customerRole
                      : 'driver';
                  const name =
                    (selectedSession?.customerName || targetId).replace(
                      /\s*\(Password Reset Support\)$/i,
                      ''
                    );
                  await onGenerateTempPasswordForThread(targetId, role, name);
                } catch (err) {
                  setLocalError(
                    err instanceof Error
                      ? err.message
                      : 'Unable to generate temporary password.'
                  );
                } finally {
                  setTempPwdBusy(false);
                }
              }}
              className="inline-flex items-center gap-1.5 rounded-xl bg-red-600 px-3.5 py-2 text-xs font-extrabold text-white hover:bg-red-700 disabled:opacity-50 cursor-pointer shrink-0"
            >
              <KeyRound className="h-3.5 w-3.5" />
              {tempPwdBusy ? 'Generating & Sending...' : 'Generate Temp Password & Send to Chat'}
            </button>
          </div>
        )}

      {/* Messages Feed */}
      <div className="max-h-64 overflow-y-auto p-4 space-y-2.5 bg-slate-50/50">
        {threadMessages.length === 0 ? (
          <p className="py-6 text-center text-xs text-slate-500">
            {isAdmin
              ? 'No messages in this thread yet.'
              : 'Send a message to 24/7 Rides Supervisor Chat. Responses appear here immediately.'}
          </p>
        ) : (
          threadMessages.map((msg) => {
            const isMine = msg.senderId === currentUserId;
            return (
              <div
                key={msg.id}
                className={`flex flex-col ${isMine ? 'items-end' : 'items-start'}`}
              >
                <div className="mb-0.5 flex items-center gap-1.5 text-[11px] font-medium text-slate-500">
                  <span>{msg.senderName}</span>
                  {isAdmin && msg.senderPhone && (
                    <span className="font-mono font-bold text-blue-700">
                      ({msg.senderPhone})
                    </span>
                  )}
                  <span>·</span>
                  <span>
                    {new Date(msg.createdAt).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </span>
                </div>
                <div
                  className={`max-w-[85%] rounded-2xl px-3.5 py-2 text-sm ${
                    isMine
                      ? 'bg-blue-700 text-white'
                      : 'bg-white text-slate-900 border border-slate-200'
                  }`}
                >
                  {msg.message}
                </div>
              </div>
            );
          })
        )}
      </div>

      {localError && (
        <div className="border-t border-red-200 bg-red-50 px-4 py-2 text-xs font-bold text-red-800">
          {localError}
        </div>
      )}

      {/* Input */}
      {isAdmin && !canAdminReplyToSelected ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-4 py-3 text-xs">
          {isOwnedByOtherSupervisor ? (
            <span className="font-semibold text-blue-900">
              Currently active with{' '}
              <strong>{selectedSession?.assignedAdminName || 'the other Supervisor'}</strong>.
            </span>
          ) : isSelectedThreadLockedByOther ? (
            <span className="font-semibold text-amber-900">
              Your Slot Is Busy (1 Chat Per Supervisor): Close or re-queue{' '}
              <strong>{activeSession?.customerName}</strong> before accepting another thread.
            </span>
          ) : (
            <>
              <span className="text-slate-600 font-medium">
                Accept this chat to reply via your line (masked to the customer as &ldquo;Supervisor
                Chat&rdquo;).
              </span>
              {onAcceptSession && selectedSession && (
                <button
                  type="button"
                  onClick={() => onAcceptSession(selectedSession.threadKey)}
                  className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-700 cursor-pointer"
                >
                  Accept &amp; Open Chat
                </button>
              )}
            </>
          )}
        </div>
      ) : (
        <form
          onSubmit={handleSubmit}
          className="flex items-center gap-2 border-t border-slate-200 p-3 bg-white"
        >
          <input
            type="text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={
              currentUserRole === 'driver'
                ? 'Ask an online Supervisor a question or concern (accepted anytime for ASAP advice)...'
                : isAdmin
                  ? `Reply via masked Supervisor line (${activeSession?.linkedAdminPhone || activeAdminPhone || 'Masked'})...`
                  : 'Message Online Supervisor...'
            }
            className="flex-1 rounded-xl border border-slate-300 px-3.5 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
          />
          <button
            type="submit"
            disabled={sending || !text.trim()}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-blue-700 px-4 py-2 text-xs font-bold text-white hover:bg-blue-800 disabled:opacity-50 cursor-pointer"
          >
            <Send className="h-3.5 w-3.5" />
            Send
          </button>
        </form>
      )}
    </div>
  );
};
