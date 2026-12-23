import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Download,
  Edit3,
  Eye,
  EyeOff,
  Megaphone,
  MessageSquare,
  Pin,
  Play,
  Plus,
  Radio,
  ShieldAlert,
  Square,
  Trash2,
  Users,
  Video,
  X,
} from 'lucide-react';
import { formatDateShort } from '../../lib/db';
import { getAuthHeaders } from '../../lib/firebase';
import type {
  Course,
  LiveAttendance,
  LiveAttendanceSummary,
  LiveBroadcastProvider,
  LiveMessage,
  LiveSession,
  PlanTier,
  Programme,
  UserProfile,
} from '../../types';

interface ProviderStatus {
  livekitConfigured: boolean;
  cloudflareStreamConfigured: boolean;
  muxConfigured: boolean;
  anyProviderConfigured: boolean;
  recommendedArchitecture: string;
}

interface LiveClassroomManagerProps {
  actor: UserProfile;
  programmes: Programme[];
  courses: Course[];
  liveSessions: LiveSession[];
  onFlash: (msg: string) => void;
  onRefreshCatalog: () => void;
}

function formatSeconds(sec = 0): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}m ${String(s).padStart(2, '0')}s`;
}

function toDatetimeLocal(iso?: string): string {
  if (!iso) return '2026-12-28T16:00';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '2026-12-28T16:00';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export const LiveClassroomManager: React.FC<LiveClassroomManagerProps> = ({
  actor,
  programmes,
  courses,
  liveSessions: fallbackSessions,
  onFlash,
  onRefreshCatalog,
}) => {
  const [sessions, setSessions] = useState<LiveSession[]>(fallbackSessions);
  const [providerStatus, setProviderStatus] = useState<ProviderStatus | null>(null);
  const [statusFilter, setStatusFilter] = useState<'all' | 'scheduled' | 'live' | 'ended'>('all');
  const [busyId, setBusyId] = useState<string | null>(null);

  // Create / Edit Form state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [subject, setSubject] = useState('Mathematics');
  const [examBoard, setExamBoard] = useState<'JAMB' | 'WAEC' | 'NECO' | 'OTHER'>('JAMB');
  const [courseId, setCourseId] = useState('');
  const [description, setDescription] = useState('');
  const [scheduledStart, setScheduledStart] = useState('2026-12-28T16:00');
  const [durationMinutes, setDurationMinutes] = useState(60);
  const [requiredPlan, setRequiredPlan] = useState<PlanTier>('free');
  const [broadcastProvider, setBroadcastProvider] = useState<LiveBroadcastProvider>('none');
  const [playbackUrl, setPlaybackUrl] = useState('');
  const [recordingAvailable, setRecordingAvailable] = useState(false);
  const [recordingTitle, setRecordingTitle] = useState('');
  const [recordingUrl, setRecordingUrl] = useState('');
  const [chatEnabled, setChatEnabled] = useState(true);
  const [qaEnabled, setQaEnabled] = useState(true);
  const [moderationRequired, setModerationRequired] = useState(false);
  const [slowModeSeconds, setSlowModeSeconds] = useState(3);
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);

  // Console Drawer state (Moderation + Attendance)
  const [activeConsoleId, setActiveConsoleId] = useState<string | null>(null);
  const [consoleTab, setConsoleTab] = useState<'moderation' | 'attendance'>('moderation');
  const [messages, setMessages] = useState<LiveMessage[]>([]);
  const [attendance, setAttendance] = useState<LiveAttendance[]>([]);
  const [attendanceSummary, setAttendanceSummary] = useState<LiveAttendanceSummary | null>(null);
  const [announcementText, setAnnouncementText] = useState('');
  const sseRef = useRef<EventSource | null>(null);

  const loadSessions = useCallback(async () => {
    try {
      const res = await fetch('/api/live/sessions');
      if (!res.ok) return;
      const data = (await res.json()) as { sessions?: LiveSession[]; providerStatus?: ProviderStatus };
      if (Array.isArray(data.sessions)) setSessions(data.sessions);
      if (data.providerStatus) setProviderStatus(data.providerStatus);
    } catch {
      // keep existing state
    }
  }, []);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  const resetForm = () => {
    setEditingId(null);
    setTitle('');
    setSubject('Mathematics');
    setExamBoard('JAMB');
    setCourseId('');
    setDescription('');
    setScheduledStart('2026-12-28T16:00');
    setDurationMinutes(60);
    setRequiredPlan('free');
    setBroadcastProvider('none');
    setPlaybackUrl('');
    setRecordingAvailable(false);
    setRecordingTitle('');
    setRecordingUrl('');
    setChatEnabled(true);
    setQaEnabled(true);
    setModerationRequired(false);
    setSlowModeSeconds(3);
    setFormError('');
  };

  const startEdit = (sess: LiveSession) => {
    setEditingId(sess.id);
    setTitle(sess.title);
    setSubject(sess.subject);
    setExamBoard(sess.examBoard || 'JAMB');
    setCourseId(sess.courseId || '');
    setDescription(sess.description || '');
    setScheduledStart(toDatetimeLocal(sess.scheduledStart));
    setDurationMinutes(sess.durationMinutes || 60);
    setRequiredPlan(sess.requiredPlan || 'free');
    setBroadcastProvider(sess.broadcastProvider || 'none');
    setPlaybackUrl('');
    setRecordingAvailable(Boolean(sess.recordingAvailable));
    setRecordingTitle(sess.recordingTitle || '');
    setRecordingUrl('');
    setChatEnabled(sess.participation?.chatEnabled ?? true);
    setQaEnabled(sess.participation?.qaEnabled ?? true);
    setModerationRequired(sess.participation?.moderationRequired ?? false);
    setSlowModeSeconds(sess.participation?.slowModeSeconds ?? 3);
    setFormError('');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');
    if (title.trim().length < 3) {
      setFormError('Enter a class title (at least 3 characters).');
      return;
    }
    setSaving(true);
    try {
      const headers = await getAuthHeaders();
      const payload: Record<string, unknown> = {
        title: title.trim(),
        subject: subject.trim(),
        examBoard,
        programmeId: programmes.find((p) => p.name.toUpperCase().includes(examBoard) || p.code.toUpperCase().includes(examBoard))?.id || examBoard.toLowerCase(),
        courseId: courseId || undefined,
        description: description.trim(),
        instructorName: actor.displayName,
        scheduledStart: new Date(scheduledStart).toISOString(),
        durationMinutes: Number(durationMinutes) || 60,
        requiredPlan,
        broadcastProvider,
        participation: {
          chatEnabled,
          qaEnabled,
          moderationRequired,
          slowModeSeconds: Number(slowModeSeconds) || 0,
        },
        recordingAvailable,
        recordingTitle: recordingTitle.trim() || undefined,
      };
      if (playbackUrl.trim()) payload.playbackUrl = playbackUrl.trim();
      if (recordingUrl.trim()) payload.recordingUrl = recordingUrl.trim();

      const res = await fetch(editingId ? `/api/live/sessions/${editingId}` : '/api/live/sessions', {
        method: editingId ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(payload),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setFormError(data.error || 'Could not save classroom session.');
        return;
      }
      onFlash(editingId ? 'Classroom session updated.' : 'Live classroom scheduled.');
      resetForm();
      await loadSessions();
      onRefreshCatalog();
    } catch {
      setFormError('Network error while saving classroom session.');
    } finally {
      setSaving(false);
    }
  };

  const handleLifecycle = async (sessionId: string, action: 'start' | 'end' | 'delete') => {
    setBusyId(sessionId);
    try {
      const headers = await getAuthHeaders();
      const res =
        action === 'delete'
          ? await fetch(`/api/live/sessions/${sessionId}`, { method: 'DELETE', headers })
          : await fetch(`/api/live/sessions/${sessionId}/${action}`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', ...headers },
              body: JSON.stringify({}),
            });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        onFlash(data.error || `Could not ${action} session.`);
        return;
      }
      onFlash(
        action === 'start'
          ? 'Session is now LIVE.'
          : action === 'end'
            ? 'Session ended and open attendance closed.'
            : 'Session deleted.',
      );
      if (action === 'delete' && activeConsoleId === sessionId) setActiveConsoleId(null);
      await loadSessions();
      onRefreshCatalog();
    } finally {
      setBusyId(null);
    }
  };

  const loadConsoleData = useCallback(async (sessionId: string) => {
    const headers = await getAuthHeaders();
    const [joinRes, attRes] = await Promise.all([
      fetch(`/api/live/sessions/${sessionId}/join`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({}),
      }),
      fetch(`/api/live/sessions/${sessionId}/attendance`, { headers }),
    ]);

    if (joinRes.ok) {
      const joinData = (await joinRes.json()) as { messages?: LiveMessage[]; streamToken?: string };
      if (Array.isArray(joinData.messages)) setMessages(joinData.messages);
      if (joinData.streamToken && !sseRef.current) {
        const es = new EventSource(`/api/live/sessions/${sessionId}/events?streamToken=${encodeURIComponent(joinData.streamToken)}`);
        sseRef.current = es;
        es.addEventListener('message:created', (evt) => {
          const msg = JSON.parse((evt as MessageEvent).data) as LiveMessage;
          setMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]));
        });
        es.addEventListener('message:updated', (evt) => {
          const msg = JSON.parse((evt as MessageEvent).data) as LiveMessage;
          setMessages((prev) => prev.map((m) => (m.id === msg.id ? msg : m)));
        });
        es.addEventListener('message:deleted', (evt) => {
          const { id } = JSON.parse((evt as MessageEvent).data) as { id: string };
          setMessages((prev) => prev.filter((m) => m.id !== id));
        });
        es.addEventListener('audience:updated', (evt) => {
          const { activeViewerCount } = JSON.parse((evt as MessageEvent).data) as { activeViewerCount: number };
          setSessions((prev) => prev.map((s) => (s.id === sessionId ? { ...s, activeViewerCount } : s)));
        });
      }
    }

    if (attRes.ok) {
      const attData = (await attRes.json()) as {
        records?: LiveAttendance[];
        summary?: LiveAttendanceSummary;
      };
      setAttendance(attData.records || []);
      setAttendanceSummary(attData.summary || null);
    }
  }, []);

  const openConsole = (sessionId: string) => {
    sseRef.current?.close();
    sseRef.current = null;
    setActiveConsoleId(sessionId);
    void loadConsoleData(sessionId);
  };

  useEffect(() => {
    return () => {
      sseRef.current?.close();
      sseRef.current = null;
    };
  }, []);

  const refreshPendingAndMessages = async () => {
    if (!activeConsoleId) return;
    const headers = await getAuthHeaders();
    const [mRes, aRes] = await Promise.all([
      fetch(`/api/live/sessions/${activeConsoleId}/messages`, { headers }),
      fetch(`/api/live/sessions/${activeConsoleId}/attendance`, { headers }),
    ]);
    if (mRes.ok) {
      const md = (await mRes.json()) as { messages?: LiveMessage[] };
      setMessages(md.messages || []);
    }
    if (aRes.ok) {
      const ad = (await aRes.json()) as { records?: LiveAttendance[]; summary?: LiveAttendanceSummary };
      setAttendance(ad.records || []);
      setAttendanceSummary(ad.summary || null);
    }
  };

  const postAnnouncement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeConsoleId || !announcementText.trim()) return;
    const headers = await getAuthHeaders();
    const res = await fetch(`/api/live/sessions/${activeConsoleId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify({ text: announcementText.trim(), kind: 'announcement' }),
    });
    if (res.ok) {
      setAnnouncementText('');
      onFlash('Announcement broadcast to classroom.');
      await refreshPendingAndMessages();
    }
  };

  const moderateMessage = async (
    messageId: string,
    updates: { moderationStatus?: 'visible' | 'hidden'; isAnswered?: boolean; isPinned?: boolean },
  ) => {
    if (!activeConsoleId) return;
    const headers = await getAuthHeaders();
    const res = await fetch(`/api/live/sessions/${activeConsoleId}/messages/${messageId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(updates),
    });
    if (res.ok) await refreshPendingAndMessages();
  };

  const deleteMessage = async (messageId: string) => {
    if (!activeConsoleId) return;
    const headers = await getAuthHeaders();
    const res = await fetch(`/api/live/sessions/${activeConsoleId}/messages/${messageId}`, {
      method: 'DELETE',
      headers,
    });
    if (res.ok) await refreshPendingAndMessages();
  };

  const exportAttendanceCsv = () => {
    const activeSess = sessions.find((s) => s.id === activeConsoleId);
    const header = 'Student Name,User ID,Join Count,Duration (Seconds),Status,First Joined,Last Seen,Left At\n';
    const rows = attendance
      .map(
        (r) =>
          `"${(r.userName || '').replace(/"/g, '""')}","${r.userId}",${r.joinCount || 1},${r.totalDurationSeconds || 0},${r.active ? 'active' : 'left'},"${r.joinedAtIso || ''}","${r.lastSeenAtIso || ''}","${r.leftAtIso || ''}"`,
      )
      .join('\n');
    const blob = new Blob([header + rows], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `attendance-${activeSess?.id || 'classroom'}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const filteredSessions = useMemo(
    () => (statusFilter === 'all' ? sessions : sessions.filter((s) => s.status === statusFilter)),
    [sessions, statusFilter],
  );
  const activeSession = sessions.find((s) => s.id === activeConsoleId) || null;
  const pendingCount = messages.filter((m) => m.moderationStatus === 'pending').length;

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-end">
        <div>
          <h1 className="font-display text-2xl font-semibold text-[#F5F2EA]">Live Classrooms</h1>
          <p className="mt-1 text-sm text-[#A6A198]">
            One-to-many broadcast scheduler, session lifecycle, moderated Q&amp;A, and server-verified attendance.
          </p>
        </div>
        {providerStatus && (
          <div className="rounded-2xl border border-white/[0.08] bg-[#141414] px-3.5 py-2 text-[11px]">
            <span className="font-mono uppercase tracking-[0.12em] text-[#A6A198]">Broadcast Transport: </span>
            <span className={providerStatus.anyProviderConfigured ? 'font-semibold text-[#4EA87C]' : 'font-semibold text-[#D9A44A]'}>
              {providerStatus.anyProviderConfigured ? 'Credentials detected' : 'Not configured (Q&A & Whiteboard live)'}
            </span>
          </div>
        )}
      </div>

      {/* Create / Edit & Session List Grid */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        <div className="ve-obsidian-card rounded-3xl p-6 xl:col-span-5">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-base font-semibold text-[#F5F2EA]">
              {editingId ? 'Edit Live Class' : 'Schedule Live Class'}
            </h2>
            {editingId && (
              <button
                type="button"
                onClick={resetForm}
                className="text-xs text-[#A6A198] hover:text-[#F5F2EA] cursor-pointer"
              >
                Cancel edit
              </button>
            )}
          </div>

          <form onSubmit={(e) => void handleSubmit(e)} className="mt-4 space-y-3">
            {formError && (
              <div className="rounded-xl border border-[#C76E60]/40 bg-[#2C1714] px-3.5 py-2 text-xs text-[#F2B5AC]">
                {formError}
              </div>
            )}

            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Class title (e.g. JAMB Calculus Revision Clinic)"
              className="w-full ve-input rounded-xl px-3.5 py-2.5 text-sm"
            />
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Class objectives and revision notes"
              rows={2}
              className="w-full ve-input rounded-xl px-3.5 py-2 text-xs"
            />

            <div className="grid grid-cols-2 gap-3">
              <input
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder="Subject"
                className="w-full ve-input rounded-xl px-3 py-2 text-xs"
              />
              <select
                value={examBoard}
                onChange={(e) => setExamBoard(e.target.value as 'JAMB' | 'WAEC' | 'NECO' | 'OTHER')}
                className="w-full ve-input rounded-xl px-3 py-2 text-xs"
              >
                <option value="JAMB" className="bg-[#111111]">JAMB</option>
                <option value="WAEC" className="bg-[#111111]">WAEC</option>
                <option value="NECO" className="bg-[#111111]">NECO</option>
                <option value="OTHER" className="bg-[#111111]">OTHER</option>
              </select>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <select
                value={courseId}
                onChange={(e) => setCourseId(e.target.value)}
                className="w-full ve-input rounded-xl px-3 py-2 text-xs"
              >
                <option value="" className="bg-[#111111]">No linked course</option>
                {courses.map((c) => (
                  <option key={c.id} value={c.id} className="bg-[#111111]">
                    {c.title}
                  </option>
                ))}
              </select>
              <select
                value={requiredPlan}
                onChange={(e) => setRequiredPlan(e.target.value as PlanTier)}
                className="w-full ve-input rounded-xl px-3 py-2 text-xs"
              >
                <option value="free" className="bg-[#111111]">Free Tier</option>
                <option value="starter" className="bg-[#111111]">Starter Plan</option>
                <option value="standard" className="bg-[#111111]">Standard (Complete)</option>
                <option value="pro" className="bg-[#111111]">Pro (Annual)</option>
              </select>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <input
                type="datetime-local"
                value={scheduledStart}
                onChange={(e) => setScheduledStart(e.target.value)}
                className="w-full ve-input rounded-xl px-3 py-2 text-xs"
              />
              <input
                type="number"
                min={15}
                max={360}
                value={durationMinutes}
                onChange={(e) => setDurationMinutes(Number(e.target.value))}
                placeholder="Duration (min)"
                className="w-full ve-input rounded-xl px-3 py-2 text-xs font-mono"
              />
            </div>

            {/* Broadcast & Recording Config */}
            <div className="rounded-2xl border border-white/[0.07] bg-[#141414] p-3.5 space-y-2.5">
              <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-[#E2C98E]">
                One-to-Many Broadcast &amp; Replay
              </p>
              <select
                value={broadcastProvider}
                onChange={(e) => setBroadcastProvider(e.target.value as LiveBroadcastProvider)}
                className="w-full ve-input rounded-xl px-3 py-2 text-xs"
              >
                <option value="none" className="bg-[#111111]">None (Q&amp;A &amp; Whiteboard workspace only)</option>
                <option value="hls" className="bg-[#111111]">HLS / CDN Broadcast (Cloudflare Stream / Mux / IVS)</option>
                <option value="external_embed" className="bg-[#111111]">Domain-Restricted HTTPS Embed</option>
                <option value="livekit" className="bg-[#111111]">LiveKit SFU (small interactive clinics)</option>
              </select>
              {broadcastProvider !== 'none' && (
                <input
                  value={playbackUrl}
                  onChange={(e) => setPlaybackUrl(e.target.value)}
                  placeholder={editingId ? 'Leave blank to keep existing HTTPS stream URL' : 'HTTPS playback URL (never exposed publicly)'}
                  className="w-full ve-input rounded-xl px-3 py-2 text-xs"
                />
              )}
              <label className="flex items-center gap-2 text-xs text-[#A6A198] cursor-pointer pt-1">
                <input
                  type="checkbox"
                  checked={recordingAvailable}
                  onChange={(e) => setRecordingAvailable(e.target.checked)}
                  className="accent-[#C5A15D]"
                />
                Attach completed recording for replay
              </label>
              {recordingAvailable && (
                <div className="grid grid-cols-1 gap-2">
                  <input
                    value={recordingTitle}
                    onChange={(e) => setRecordingTitle(e.target.value)}
                    placeholder="Recording title"
                    className="w-full ve-input rounded-xl px-3 py-2 text-xs"
                  />
                  <input
                    value={recordingUrl}
                    onChange={(e) => setRecordingUrl(e.target.value)}
                    placeholder={editingId ? 'Leave blank to keep existing recording URL' : 'Protected HTTPS recording URL'}
                    className="w-full ve-input rounded-xl px-3 py-2 text-xs"
                  />
                </div>
              )}
            </div>

            {/* Participation & Abuse Controls */}
            <div className="rounded-2xl border border-white/[0.07] bg-[#141414] p-3.5 space-y-2">
              <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-[#C5A15D]">
                Participation &amp; Moderation Controls
              </p>
              <div className="grid grid-cols-2 gap-2 text-xs text-[#D8D1C2]">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input type="checkbox" checked={chatEnabled} onChange={(e) => setChatEnabled(e.target.checked)} className="accent-[#C5A15D]" />
                  Student chat
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input type="checkbox" checked={qaEnabled} onChange={(e) => setQaEnabled(e.target.checked)} className="accent-[#C5A15D]" />
                  Student Q&amp;A
                </label>
                <label className="col-span-2 flex items-center gap-2 cursor-pointer">
                  <input type="checkbox" checked={moderationRequired} onChange={(e) => setModerationRequired(e.target.checked)} className="accent-[#C5A15D]" />
                  Hold student messages for approval
                </label>
              </div>
              <div className="flex items-center gap-2 pt-1 text-xs text-[#A6A198]">
                <span>Slow mode cooldown (seconds):</span>
                <input
                  type="number"
                  min={0}
                  max={120}
                  value={slowModeSeconds}
                  onChange={(e) => setSlowModeSeconds(Number(e.target.value))}
                  className="w-20 ve-input rounded-lg px-2.5 py-1 text-xs font-mono"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={saving}
              className="ve-btn-gold inline-flex w-full items-center justify-center gap-1.5 rounded-full py-2.5 text-sm font-semibold disabled:opacity-60 cursor-pointer"
            >
              <Plus className="h-4 w-4" />
              {saving ? 'Saving...' : editingId ? 'Save Changes' : 'Schedule Class'}
            </button>
          </form>
        </div>

        <div className="space-y-4 xl:col-span-7">
          <div className="flex flex-wrap items-center gap-2">
            {(['all', 'live', 'scheduled', 'ended'] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`rounded-full px-3.5 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                  statusFilter === st
                    ? 'bg-[#C5A15D] text-[#080808] font-semibold'
                    : 'border border-white/[0.08] bg-[#141414] text-[#A6A198] hover:text-[#F5F2EA]'
                }`}
              >
                {st === 'all' ? 'All Sessions' : st === 'scheduled' ? 'Upcoming' : st === 'live' ? 'Live Now' : 'Completed'}
              </button>
            ))}
          </div>

          <div className="space-y-3">
            {filteredSessions.length === 0 ? (
              <div className="ve-obsidian-card rounded-2xl p-8 text-center text-sm text-[#A6A198]">
                No live classroom sessions match this filter.
              </div>
            ) : (
              filteredSessions.map((sess) => (
                <div key={sess.id} className="ve-obsidian-card rounded-2xl p-5">
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div className="flex items-start gap-3 min-w-0">
                      <div
                        className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
                          sess.status === 'live' ? 'bg-[#13261D] text-[#4EA87C]' : 'bg-[#C5A15D]/14 text-[#E2C98E]'
                        }`}
                      >
                        {sess.status === 'live' ? <Radio className="h-4 w-4" /> : <Video className="h-4 w-4" />}
                      </div>
                      <div className="min-w-0">
                        <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-[#E2C98E]">
                          {sess.examBoard || 'JAMB'} · {sess.subject} · {sess.requiredPlan || 'free'} tier
                        </p>
                        <h3 className="mt-0.5 truncate font-display text-base font-semibold text-[#F5F2EA]">
                          {sess.title}
                        </h3>
                        <p className="mt-1 font-mono text-[11px] text-[#A6A198] tabular-nums">
                          {formatDateShort(sess.scheduledStart)} · {sess.durationMinutes} min · {sess.instructorName}
                        </p>
                        <div className="mt-2 flex flex-wrap gap-2 font-mono text-[10px]">
                          <span
                            className={`rounded-full px-2.5 py-0.5 border ${
                              sess.status === 'live'
                                ? 'border-[#4EA87C]/40 bg-[#13261D] text-[#A8E0C2]'
                                : sess.status === 'ended'
                                  ? 'border-white/[0.08] bg-[#191919] text-[#A6A198]'
                                  : 'border-[#C5A15D]/30 bg-[#C5A15D]/10 text-[#E2C98E]'
                            }`}
                          >
                            {sess.status}
                          </span>
                          <span className="rounded-full border border-white/[0.08] bg-[#141414] px-2.5 py-0.5 text-[#D8D1C2]">
                            {sess.activeViewerCount || 0} active
                          </span>
                          {sess.recordingAvailable && (
                            <span className="rounded-full border border-[#C5A15D]/30 bg-[#C5A15D]/10 px-2.5 py-0.5 text-[#E2C98E]">
                              replay ready
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      {sess.status === 'scheduled' && (
                        <button
                          type="button"
                          disabled={busyId === sess.id}
                          onClick={() => void handleLifecycle(sess.id, 'start')}
                          className="ve-btn-gold inline-flex items-center gap-1 rounded-full px-3.5 py-1.5 text-xs font-semibold cursor-pointer"
                        >
                          <Play className="h-3 w-3 fill-current" /> Start
                        </button>
                      )}
                      {sess.status === 'live' && (
                        <button
                          type="button"
                          disabled={busyId === sess.id}
                          onClick={() => void handleLifecycle(sess.id, 'end')}
                          className="inline-flex items-center gap-1 rounded-full border border-[#C76E60]/50 bg-[#2C1714] px-3.5 py-1.5 text-xs font-semibold text-[#F2B5AC] hover:bg-[#3A1E1A] cursor-pointer"
                        >
                          <Square className="h-3 w-3 fill-current" /> End
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => openConsole(sess.id)}
                        className="ve-btn-ghost inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-xs font-medium cursor-pointer"
                      >
                        <MessageSquare className="h-3 w-3" /> Console
                      </button>
                      <button
                        type="button"
                        onClick={() => startEdit(sess)}
                        aria-label={`Edit ${sess.title}`}
                        className="ve-btn-ghost inline-flex h-8 w-8 items-center justify-center rounded-full cursor-pointer"
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={busyId === sess.id}
                        onClick={() => void handleLifecycle(sess.id, 'delete')}
                        aria-label={`Delete ${sess.title}`}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-white/[0.08] bg-[#141414] text-[#E88A7C] hover:border-[#C76E60]/40 cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Live Moderation & Attendance Console */}
      {activeSession && (
        <section className="ve-obsidian-card rounded-3xl p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.07] pb-4">
            <div>
              <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-[#E2C98E]">
                Instructor Room Console · {activeSession.status}
              </p>
              <h2 className="mt-0.5 font-display text-lg font-semibold text-[#F5F2EA]">{activeSession.title}</h2>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setConsoleTab('moderation');
                  void refreshPendingAndMessages();
                }}
                className={`rounded-full px-3.5 py-1.5 text-xs font-medium cursor-pointer ${
                  consoleTab === 'moderation' ? 'bg-[#C5A15D] text-[#080808] font-semibold' : 've-btn-ghost'
                }`}
              >
                Moderation {pendingCount > 0 ? `(${pendingCount} pending)` : ''}
              </button>
              <button
                type="button"
                onClick={() => {
                  setConsoleTab('attendance');
                  void refreshPendingAndMessages();
                }}
                className={`rounded-full px-3.5 py-1.5 text-xs font-medium cursor-pointer ${
                  consoleTab === 'attendance' ? 'bg-[#C5A15D] text-[#080808] font-semibold' : 've-btn-ghost'
                }`}
              >
                Attendance ({attendanceSummary?.totalUniqueAttendees ?? 0})
              </button>
              <button
                type="button"
                onClick={() => {
                  sseRef.current?.close();
                  sseRef.current = null;
                  setActiveConsoleId(null);
                }}
                aria-label="Close console"
                className="ve-btn-ghost inline-flex h-8 w-8 items-center justify-center rounded-full cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          {consoleTab === 'moderation' ? (
            <div className="space-y-4">
              <form onSubmit={(e) => void postAnnouncement(e)} className="flex flex-col gap-2 sm:flex-row">
                <input
                  value={announcementText}
                  onChange={(e) => setAnnouncementText(e.target.value)}
                  placeholder="Broadcast an instructor announcement to all connected students..."
                  className="flex-1 ve-input rounded-xl px-3.5 py-2.5 text-xs"
                />
                <button
                  type="submit"
                  className="ve-btn-gold inline-flex items-center justify-center gap-1.5 rounded-xl px-4 py-2.5 text-xs font-semibold shrink-0 cursor-pointer"
                >
                  <Megaphone className="h-3.5 w-3.5" /> Broadcast Notice
                </button>
              </form>

              <div className="max-h-[380px] space-y-2.5 overflow-y-auto pr-1">
                {messages.length === 0 ? (
                  <p className="py-6 text-center text-xs text-[#A6A198]">No messages or questions in this room yet.</p>
                ) : (
                  messages.map((m) => (
                    <div
                      key={m.id}
                      className={`rounded-2xl border p-3.5 text-xs ${
                        m.moderationStatus === 'pending'
                          ? 'border-[#D9A44A]/40 bg-[#2A2112]/40'
                          : m.kind === 'announcement'
                            ? 'border-[#C5A15D]/35 bg-[#C5A15D]/[0.07]'
                            : m.moderationStatus === 'hidden'
                              ? 'border-white/[0.04] bg-[#101010] opacity-60'
                              : 'border-white/[0.07] bg-[#141414]'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-[#F5F2EA]">{m.userName}</span>
                          <span className="font-mono text-[10px] uppercase text-[#C5A15D]">
                            {m.kind || (m.isQuestion ? 'question' : 'chat')}
                          </span>
                          {m.moderationStatus === 'pending' && (
                            <span className="inline-flex items-center gap-1 font-mono text-[10px] text-[#F2D399]">
                              <ShieldAlert className="h-3 w-3" /> Pending approval
                            </span>
                          )}
                          {m.isAnswered && (
                            <span className="inline-flex items-center gap-1 font-mono text-[10px] text-[#4EA87C]">
                              <CheckCircle2 className="h-3 w-3" /> Answered
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5">
                          {m.moderationStatus !== 'visible' && (
                            <button
                              type="button"
                              onClick={() => void moderateMessage(m.id, { moderationStatus: 'visible' })}
                              className="ve-btn-ghost inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[10px] cursor-pointer"
                            >
                              <Eye className="h-3 w-3" /> Approve
                            </button>
                          )}
                          {m.moderationStatus !== 'hidden' && (
                            <button
                              type="button"
                              onClick={() => void moderateMessage(m.id, { moderationStatus: 'hidden' })}
                              className="ve-btn-ghost inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[10px] cursor-pointer"
                            >
                              <EyeOff className="h-3 w-3" /> Hide
                            </button>
                          )}
                          {m.isQuestion && (
                            <button
                              type="button"
                              onClick={() => void moderateMessage(m.id, { isAnswered: !m.isAnswered })}
                              className="ve-btn-ghost inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[10px] cursor-pointer"
                            >
                              <CheckCircle2 className="h-3 w-3" /> {m.isAnswered ? 'Reopen' : 'Answered'}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => void moderateMessage(m.id, { isPinned: !m.isPinned })}
                            className="ve-btn-ghost inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[10px] cursor-pointer"
                          >
                            <Pin className="h-3 w-3" /> {m.isPinned ? 'Unpin' : 'Pin'}
                          </button>
                          <button
                            type="button"
                            onClick={() => void deleteMessage(m.id)}
                            aria-label="Delete message"
                            className="text-[#E88A7C] hover:text-[#F2B5AC] px-1 cursor-pointer"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                      <p className="mt-1.5 text-[#D8D1C2]">{m.text}</p>
                    </div>
                  ))
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              {attendanceSummary && (
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <div className="rounded-2xl border border-white/[0.07] bg-[#141414] p-4">
                    <p className="text-[11px] text-[#A6A198]">Unique Attendees</p>
                    <p className="mt-1 font-mono text-2xl font-semibold text-[#F5F2EA]">
                      {attendanceSummary.totalUniqueAttendees}
                    </p>
                  </div>
                  <div className="rounded-2xl border border-white/[0.07] bg-[#141414] p-4">
                    <p className="text-[11px] text-[#A6A198]">Currently Active</p>
                    <p className="mt-1 font-mono text-2xl font-semibold text-[#4EA87C]">
                      {attendanceSummary.currentlyActive}
                    </p>
                  </div>
                  <div className="rounded-2xl border border-white/[0.07] bg-[#141414] p-4">
                    <p className="text-[11px] text-[#A6A198]">Peak Concurrent</p>
                    <p className="mt-1 font-mono text-2xl font-semibold text-[#E2C98E]">
                      {attendanceSummary.peakConcurrent}
                    </p>
                  </div>
                  <div className="rounded-2xl border border-white/[0.07] bg-[#141414] p-4">
                    <p className="text-[11px] text-[#A6A198]">Avg Duration</p>
                    <p className="mt-1 font-mono text-2xl font-semibold text-[#F5F2EA]">
                      {formatSeconds(attendanceSummary.averageDurationSeconds)}
                    </p>
                  </div>
                </div>
              )}

              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={exportAttendanceCsv}
                  disabled={attendance.length === 0}
                  className="ve-btn-ghost inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-xs font-medium disabled:opacity-40 cursor-pointer"
                >
                  <Download className="h-3.5 w-3.5" /> Export CSV
                </button>
              </div>

              <div className="overflow-x-auto rounded-2xl border border-white/[0.07]">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-white/[0.07] bg-[#141414] font-mono text-[10px] uppercase tracking-wider text-[#A6A198]">
                    <tr>
                      <th className="px-4 py-3">Student</th>
                      <th className="px-4 py-3">Joins</th>
                      <th className="px-4 py-3">Verified Duration</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3">First Joined</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.06]">
                    {attendance.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="px-4 py-6 text-center text-[#A6A198]">
                          <Users className="mx-auto mb-2 h-5 w-5 text-[#7D786F]" />
                          No student attendance recorded for this session yet.
                        </td>
                      </tr>
                    ) : (
                      attendance.map((rec) => (
                        <tr key={rec.id} className="hover:bg-[#191919]/60">
                          <td className="px-4 py-3 font-medium text-[#F5F2EA]">{rec.userName}</td>
                          <td className="px-4 py-3 font-mono text-[#D8D1C2]">{rec.joinCount || 1}</td>
                          <td className="px-4 py-3 font-mono text-[#E2C98E]">
                            {formatSeconds(rec.totalDurationSeconds || 0)}
                          </td>
                          <td className="px-4 py-3">
                            <span className={rec.active ? 'text-[#4EA87C]' : 'text-[#A6A198]'}>
                              {rec.active ? 'Active' : 'Left'}
                            </span>
                          </td>
                          <td className="px-4 py-3 font-mono text-[#A6A198]">
                            {rec.joinedAtIso ? formatDateShort(rec.joinedAtIso) : '—'}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
};
