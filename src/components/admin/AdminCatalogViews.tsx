import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  BookOpen,
  Clock,
  Eye,
  EyeOff,
  FileText,
  Lock,
  Pencil,
  PlaySquare,
  Plus,
  Search,
  Trash2,
  Unlock,
  UserCheck,
  Video,
  X,
} from 'lucide-react';
import {
  adminReconcilePayment,
  adminUpdateUser,
  cleanId,
  deleteInstructor,
  deleteLesson,
  formatDateShort,
  formatDuration,
  formatNgn,
  logAudit,
  reorderLessons,
  sanitizeSafeUrl,
  saveCourse,
  saveInstructor,
  saveLesson,
  saveLiveSession,
  saveProgramme,
  saveSubscriptionPlan,
  syncAdminRegistryRole,
} from '../../lib/db';
import { BOOTSTRAP_ADMIN_EMAIL, getAuthHeaders } from '../../lib/firebase';
import type {
  Course,
  Enrollment,
  ExamAttemptRecord,
  Examination,
  InstructorProfile,
  Lesson,
  LiveSession,
  PaymentRecord,
  PlanTier,
  Programme,
  QuestionBankItem,
  SubscriptionPlan,
  SubscriptionRecord,
  UserProfile,
} from '../../types';
import { AnimatedCounter } from '../ObsidianPrimitives';
import { LessonPlayerStage } from '../VideoPlayer';
import { ExamSetBuilder, type ServerCatalogEntry } from './ExamSetBuilder';
import { QuestionBankManager } from './QuestionBankManager';

/* ============================================================
   1. STUDENTS & ROLES DIRECTORY
   ============================================================ */
export const StudentsDirectoryView: React.FC<{
  actor: UserProfile;
  users: UserProfile[];
  enrollments: Enrollment[];
  attempts: ExamAttemptRecord[];
  onFlash: (msg: string) => void;
  onRefresh: () => void;
}> = ({ actor, users, enrollments, attempts, onFlash, onRefresh }) => {
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState('all');

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return users.filter((u) => {
      if (roleFilter !== 'all' && u.role !== roleFilter) return false;
      if (!q) return true;
      return `${u.displayName} ${u.email} ${u.subscriptionPlan || ''}`.toLowerCase().includes(q);
    });
  }, [users, search, roleFilter]);

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-display text-2xl font-semibold text-[#F5F2EA]">Students &amp; Roles</h1>
          <p className="mt-1 text-sm text-[#A6A198]">
            Manage user roles, verify subscription status, and inspect individual academic engagement.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-[#A6A198]" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search name or email..."
              className="ve-input rounded-full py-2 pl-9 pr-4 text-xs sm:w-56"
            />
          </div>
          <select
            value={roleFilter}
            onChange={(e) => setRoleFilter(e.target.value)}
            className="ve-input rounded-full px-3.5 py-2 text-xs"
          >
            <option value="all" className="bg-[#111111]">All roles</option>
            <option value="student" className="bg-[#111111]">Students</option>
            <option value="instructor" className="bg-[#111111]">Instructors</option>
            <option value="exam_manager" className="bg-[#111111]">Exam Managers</option>
            <option value="admin" className="bg-[#111111]">Admins</option>
            <option value="super_admin" className="bg-[#111111]">Super Admins</option>
          </select>
        </div>
      </div>

      <div className="ve-obsidian-card overflow-x-auto rounded-2xl">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-white/[0.08] bg-[#141414] font-mono text-[11px] uppercase tracking-wider text-[#A6A198]">
            <tr>
              <th className="px-5 py-3.5 font-medium">Account</th>
              <th className="px-5 py-3.5 font-medium">Plan &amp; Status</th>
              <th className="px-5 py-3.5 font-medium">Activity</th>
              <th className="px-5 py-3.5 font-medium">Role</th>
              <th className="px-5 py-3.5 font-medium">Subscription</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/[0.06]">
            {filtered.map((u) => {
              const userEnrol = enrollments.filter((e) => e.userId === u.uid).length;
              const userAttempts = attempts.filter((a) => a.userId === u.uid);
              const avg = userAttempts.length
                ? Math.round(userAttempts.reduce((s, a) => s + a.percentage, 0) / userAttempts.length)
                : null;
              return (
                <tr key={u.uid} className="hover:bg-[#202020]/45 transition-colors">
                  <td className="px-5 py-3.5">
                    <p className="font-medium text-[#F5F2EA]">{u.displayName}</p>
                    <p className="text-xs text-[#A6A198]">{u.email}</p>
                  </td>
                  <td className="px-5 py-3.5 text-xs">
                    <p className="text-[#D8D1C2]">{u.subscriptionPlan || 'Free Tier'}</p>
                    <p
                      className={`font-mono text-[10px] uppercase mt-0.5 ${
                        u.subscriptionStatus === 'active' ? 'text-[#4EA87C]' : 'text-[#A6A198]'
                      }`}
                    >
                      {u.subscriptionStatus}
                    </p>
                  </td>
                  <td className="px-5 py-3.5 font-mono text-xs text-[#A6A198] tabular-nums">
                    {userEnrol} courses · {userAttempts.length} CBTs{avg !== null ? ` (${avg}%)` : ''}
                  </td>
                  <td className="px-5 py-3.5">
                    <select
                      aria-label={`Change role for ${u.displayName}`}
                      value={u.role}
                      onChange={async (e) => {
                        const role = e.target.value as UserProfile['role'];
                        if (
                          u.email.toLowerCase() === BOOTSTRAP_ADMIN_EMAIL.toLowerCase() &&
                          role !== 'super_admin'
                        ) {
                          onFlash('Primary super administrator account cannot be demoted.');
                          return;
                        }
                        if (u.uid === actor.uid && role !== 'admin' && role !== 'super_admin') {
                          onFlash('You cannot remove your own administrator access.');
                          return;
                        }
                        await adminUpdateUser(u.uid, { role });
                        await syncAdminRegistryRole({
                          uid: u.uid,
                          role,
                          assignedBy: actor.uid,
                        });
                        await logAudit({
                          actorId: actor.uid,
                          actorEmail: actor.email,
                          action: 'USER_ROLE_UPDATED',
                          targetType: 'user',
                          targetId: u.uid,
                          summary: `Updated ${u.email} role to ${role}`,
                        });
                        onFlash(`Updated ${u.displayName} role to ${role}`);
                        onRefresh();
                      }}
                      className="ve-input rounded-lg px-2.5 py-1.5 text-xs"
                    >
                      <option value="student" className="bg-[#111111]">student</option>
                      <option value="instructor" className="bg-[#111111]">instructor</option>
                      <option value="exam_manager" className="bg-[#111111]">exam_manager</option>
                      <option value="admin" className="bg-[#111111]">admin</option>
                      <option value="super_admin" className="bg-[#111111]">super_admin</option>
                    </select>
                  </td>
                  <td className="px-5 py-3.5">
                    <select
                      aria-label={`Change subscription status for ${u.displayName}`}
                      value={u.subscriptionStatus}
                      onChange={async (e) => {
                        const subscriptionStatus = e.target.value as UserProfile['subscriptionStatus'];
                        await adminUpdateUser(u.uid, { subscriptionStatus });
                        await logAudit({
                          actorId: actor.uid,
                          actorEmail: actor.email,
                          action: 'SUBSCRIPTION_STATUS_UPDATED',
                          targetType: 'user',
                          targetId: u.uid,
                          summary: `Set ${u.email} subscription status to ${subscriptionStatus}`,
                        });
                        onFlash(`Updated ${u.displayName} subscription to ${subscriptionStatus}`);
                        onRefresh();
                      }}
                      className="ve-input rounded-lg px-2.5 py-1.5 text-xs"
                    >
                      <option value="free" className="bg-[#111111]">free</option>
                      <option value="active" className="bg-[#111111]">active</option>
                      <option value="expired" className="bg-[#111111]">expired</option>
                    </select>
                  </td>
                </tr>
              );
            })}
            {filtered.length === 0 && (
              <tr>
                <td colSpan={5} className="px-5 py-12 text-center text-sm text-[#A6A198]">
                  No accounts match your filter.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};

/* ============================================================
   2. COURSES & PROGRAMMES HUB
   ============================================================ */
export const CoursesProgrammesView: React.FC<{
  actor: UserProfile;
  programmes: Programme[];
  courses: Course[];
  enrollments: Enrollment[];
  defaultTab?: 'courses' | 'programmes';
  onFlash: (msg: string) => void;
  onRefreshCatalog: () => void;
}> = ({ actor, programmes, courses, enrollments, defaultTab = 'courses', onFlash, onRefreshCatalog }) => {
  const [tab, setTab] = useState<'courses' | 'programmes'>(defaultTab);
  const [courseTitle, setCourseTitle] = useState('');
  const [courseSubject, setCourseSubject] = useState('Biology');
  const [courseProgId, setCourseProgId] = useState(programmes[0]?.id || 'jamb-utme');
  const [coursePlan, setCoursePlan] = useState<Course['requiredPlan']>('free');
  const [courseDesc, setCourseDesc] = useState('');

  const [progCode, setProgCode] = useState('');
  const [progName, setProgName] = useState('');
  const [progDesc, setProgDesc] = useState('');

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-display text-2xl font-semibold text-[#F5F2EA]">Courses &amp; Programmes</h1>
          <p className="mt-1 text-sm text-[#A6A198]">Publish curriculum tracks and structured examination courses.</p>
        </div>
        <div className="inline-flex rounded-full border border-white/[0.09] bg-[#141414] p-1">
          <button
            type="button"
            onClick={() => setTab('courses')}
            className={`rounded-full px-4 py-1.5 text-xs font-semibold cursor-pointer ${tab === 'courses' ? 'bg-[#C5A15D] text-[#080808]' : 'text-[#A6A198] hover:text-[#F5F2EA]'}`}
          >
            Courses ({courses.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('programmes')}
            className={`rounded-full px-4 py-1.5 text-xs font-semibold cursor-pointer ${tab === 'programmes' ? 'bg-[#C5A15D] text-[#080808]' : 'text-[#A6A198] hover:text-[#F5F2EA]'}`}
          >
            Programmes ({programmes.length})
          </button>
        </div>
      </div>

      {tab === 'courses' ? (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="ve-obsidian-card rounded-3xl p-6 lg:col-span-5">
            <h2 className="font-display text-base font-semibold text-[#F5F2EA]">Create Course</h2>
            <form
              className="mt-4 space-y-3"
              onSubmit={async (e) => {
                e.preventDefault();
                if (!courseTitle.trim()) return;
                const id = cleanId('course');
                await saveCourse({
                  id,
                  programmeId: courseProgId,
                  subject: courseSubject,
                  title: courseTitle.trim(),
                  description: courseDesc.trim() || 'Comprehensive exam-oriented syllabus module.',
                  instructorName: actor.displayName,
                  level: 'intermediate',
                  lessonCount: 0,
                  totalDurationMinutes: 0,
                  requiredPlan: coursePlan,
                  isPublished: true,
                });
                await logAudit({
                  actorId: actor.uid,
                  actorEmail: actor.email,
                  action: 'COURSE_CREATED',
                  targetType: 'course',
                  targetId: id,
                  summary: `Created course "${courseTitle}" (${courseSubject})`,
                });
                setCourseTitle('');
                setCourseDesc('');
                onFlash('Course published.');
                onRefreshCatalog();
              }}
            >
              <select value={courseProgId} onChange={(e) => setCourseProgId(e.target.value)} className="w-full ve-input rounded-xl px-3.5 py-2.5 text-sm">
                {programmes.map((p) => (
                  <option key={p.id} value={p.id} className="bg-[#111111]">{p.code} — {p.name}</option>
                ))}
              </select>
              <div className="grid grid-cols-2 gap-2.5">
                <input value={courseSubject} onChange={(e) => setCourseSubject(e.target.value)} placeholder="Subject" className="ve-input rounded-xl px-3.5 py-2.5 text-sm" />
                <select value={coursePlan} onChange={(e) => setCoursePlan(e.target.value as Course['requiredPlan'])} className="ve-input rounded-xl px-3.5 py-2.5 text-sm">
                  <option value="free" className="bg-[#111111]">Free Tier</option>
                  <option value="starter" className="bg-[#111111]">Starter</option>
                  <option value="standard" className="bg-[#111111]">Standard</option>
                  <option value="pro" className="bg-[#111111]">Pro / Annual</option>
                </select>
              </div>
              <input value={courseTitle} onChange={(e) => setCourseTitle(e.target.value)} placeholder="Course title" className="w-full ve-input rounded-xl px-3.5 py-2.5 text-sm" />
              <textarea value={courseDesc} onChange={(e) => setCourseDesc(e.target.value)} rows={3} placeholder="Course description" className="w-full ve-input rounded-xl px-3.5 py-2.5 text-sm" />
              <button type="submit" className="ve-btn-gold inline-flex w-full items-center justify-center gap-1.5 rounded-full py-2.5 text-sm font-semibold cursor-pointer">
                <Plus className="h-4 w-4" /> Publish Course
              </button>
            </form>
          </div>
          <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2 lg:col-span-7 content-start">
            {courses.map((c) => (
              <div key={c.id} className="ve-obsidian-card rounded-2xl p-5">
                <div className="flex items-center justify-between font-mono text-[10px] uppercase tracking-wider">
                  <span className="text-[#E2C98E]">{c.subject} · {c.requiredPlan}</span>
                  <span className="text-[#4EA87C]">{c.isPublished ? 'Published' : 'Draft'}</span>
                </div>
                <h3 className="mt-2 font-display text-base font-semibold text-[#F5F2EA]">{c.title}</h3>
                <p className="mt-1.5 text-xs leading-relaxed text-[#A6A198] line-clamp-2">{c.description}</p>
                <div className="mt-4 flex items-center justify-between border-t border-white/[0.06] pt-3 font-mono text-[11px] text-[#A6A198]">
                  <span className="inline-flex items-center gap-1">
                    <BookOpen className="h-3.5 w-3.5 text-[#C5A15D]" />
                    {enrollments.filter((e) => e.courseId === c.id).length} enrolled
                  </span>
                  <span>{c.instructorName}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="ve-obsidian-card rounded-3xl p-6 lg:col-span-5">
            <h2 className="font-display text-base font-semibold text-[#F5F2EA]">Add Examination Programme</h2>
            <form
              className="mt-4 space-y-3"
              onSubmit={async (e) => {
                e.preventDefault();
                if (!progCode.trim() || !progName.trim()) return;
                const id = cleanId('prog');
                await saveProgramme({
                  id,
                  code: progCode.trim().toUpperCase(),
                  name: progName.trim(),
                  description: progDesc.trim() || 'Structured syllabus and CBT examination preparation track.',
                  isActive: true,
                  orderIndex: programmes.length + 1,
                });
                await logAudit({
                  actorId: actor.uid,
                  actorEmail: actor.email,
                  action: 'PROGRAMME_CREATED',
                  targetType: 'programme',
                  targetId: id,
                  summary: `Created programme ${progCode.toUpperCase()} — ${progName}`,
                });
                setProgCode('');
                setProgName('');
                setProgDesc('');
                onFlash('Programme added.');
                onRefreshCatalog();
              }}
            >
              <input value={progCode} onChange={(e) => setProgCode(e.target.value)} placeholder="Code (e.g. JUPEB)" className="w-full ve-input rounded-xl px-3.5 py-2.5 text-sm" />
              <input value={progName} onChange={(e) => setProgName(e.target.value)} placeholder="Programme name" className="w-full ve-input rounded-xl px-3.5 py-2.5 text-sm" />
              <textarea value={progDesc} onChange={(e) => setProgDesc(e.target.value)} rows={3} placeholder="Description" className="w-full ve-input rounded-xl px-3.5 py-2.5 text-sm" />
              <button type="submit" className="ve-btn-gold inline-flex w-full items-center justify-center gap-1.5 rounded-full py-2.5 text-sm font-semibold cursor-pointer">
                <Plus className="h-4 w-4" /> Save Programme
              </button>
            </form>
          </div>
          <div className="space-y-3 lg:col-span-7">
            {programmes.map((p) => (
              <div key={p.id} className="ve-obsidian-card rounded-2xl p-5">
                <div className="flex items-center justify-between font-mono text-[11px]">
                  <span className="font-semibold text-[#E2C98E]">{p.code}</span>
                  <span className={p.isActive ? 'text-[#4EA87C]' : 'text-[#7D786F]'}>{p.isActive ? 'Active' : 'Inactive'}</span>
                </div>
                <h3 className="mt-1.5 font-display text-base font-semibold text-[#F5F2EA]">{p.name}</h3>
                <p className="mt-1 text-xs leading-relaxed text-[#A6A198]">{p.description}</p>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

/* ============================================================
   3. VIDEO LIBRARY MANAGER
   ============================================================ */
export const VideoLibraryView: React.FC<{
  actor: UserProfile;
  courses: Course[];
  lessons: Lesson[];
  onFlash: (msg: string) => void;
  onRefreshCatalog: () => void;
}> = ({ actor, courses, lessons, onFlash, onRefreshCatalog }) => {
  const [filterCourse, setFilterCourse] = useState(courses[0]?.id || 'all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'published' | 'draft'>('all');
  const [search, setSearch] = useState('');

  // Form state (shared for create & edit)
  const [editingId, setEditingId] = useState<string | null>(null);
  const [courseId, setCourseId] = useState(courses[0]?.id || '');
  const [topicTitle, setTopicTitle] = useState('');
  const [chapterTitle, setChapterTitle] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [objectivesText, setObjectivesText] = useState('');
  const [durationMins, setDurationMins] = useState(12);
  const [videoUrl, setVideoUrl] = useState('');
  const [resourceTitle, setResourceTitle] = useState('');
  const [resourceUrl, setResourceUrl] = useState('');
  const [isFreePreview, setIsFreePreview] = useState(false);
  const [isPublished, setIsPublished] = useState(false);
  const [saving, setSaving] = useState(false);
  const [urlError, setUrlError] = useState('');

  // Preview modal state
  const [previewLesson, setPreviewLesson] = useState<Lesson | null>(null);

  const resetForm = () => {
    setEditingId(null);
    setTopicTitle('');
    setChapterTitle('');
    setTitle('');
    setDescription('');
    setObjectivesText('');
    setDurationMins(12);
    setVideoUrl('');
    setResourceTitle('');
    setResourceUrl('');
    setIsFreePreview(false);
    setIsPublished(false);
    setUrlError('');
  };

  const loadForEdit = (lesson: Lesson) => {
    setEditingId(lesson.id);
    setCourseId(lesson.courseId);
    setTopicTitle(lesson.topicTitle);
    setChapterTitle(lesson.chapterTitle);
    setTitle(lesson.title);
    setDescription(lesson.description || '');
    setObjectivesText((lesson.learningObjectives || []).join('\n'));
    setDurationMins(Math.max(1, Math.round((lesson.durationSeconds || 60) / 60)));
    setVideoUrl(lesson.videoUrl || '');
    setResourceTitle(lesson.resourceTitle || '');
    setResourceUrl(lesson.resourceUrl || '');
    setIsFreePreview(Boolean(lesson.isFreePreview));
    setIsPublished(lesson.isPublished !== false);
    setUrlError('');
  };

  const sortedByCourse = useMemo(() => {
    const q = search.trim().toLowerCase();
    return [...lessons]
      .filter((l) => {
        if (filterCourse !== 'all' && l.courseId !== filterCourse) return false;
        if (statusFilter === 'published' && l.isPublished === false) return false;
        if (statusFilter === 'draft' && l.isPublished !== false) return false;
        if (!q) return true;
        return `${l.title} ${l.topicTitle} ${l.chapterTitle} ${l.description || ''}`.toLowerCase().includes(q);
      })
      .sort((a, b) => {
        if (a.courseId !== b.courseId) return a.courseId.localeCompare(b.courseId);
        return a.orderIndex - b.orderIndex;
      });
  }, [lessons, filterCourse, statusFilter, search]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setUrlError('');
    if (!courseId || !title.trim() || !topicTitle.trim()) {
      setUrlError('Course, Topic, and Lesson title are required.');
      return;
    }
    if (videoUrl.trim() && !sanitizeSafeUrl(videoUrl.trim(), false)) {
      setUrlError('Enter a valid https://, http://, or relative / video URL.');
      return;
    }
    if (resourceUrl.trim() && !sanitizeSafeUrl(resourceUrl.trim(), true)) {
      setUrlError('Enter a valid https://, http://, relative /, or #anchor resource URL.');
      return;
    }

    const learningObjectives = objectivesText
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(0, 10);

    const existing = editingId ? lessons.find((l) => l.id === editingId) : null;
    const sameCourseCount = lessons.filter((l) => l.courseId === courseId).length;
    const id = editingId || cleanId('les');

    setSaving(true);
    try {
      await saveLesson({
        id,
        courseId,
        topicTitle: topicTitle.trim(),
        chapterTitle: chapterTitle.trim() || 'Core Module',
        title: title.trim(),
        description: description.trim(),
        learningObjectives,
        videoUrl: videoUrl.trim(),
        durationSeconds: Math.max(60, Math.round(durationMins * 60)),
        resourceTitle: resourceTitle.trim(),
        resourceUrl: resourceUrl.trim(),
        orderIndex: existing ? existing.orderIndex : sameCourseCount + 1,
        isFreePreview,
        isPublished,
      });
      await logAudit({
        actorId: actor.uid,
        actorEmail: actor.email,
        action: editingId ? 'LESSON_UPDATED' : 'LESSON_CREATED',
        targetType: 'lesson',
        targetId: id,
        summary: `${editingId ? 'Updated' : 'Created'} lesson "${title.trim()}" (${isPublished ? 'published' : 'draft'})`,
      });
      onFlash(editingId ? 'Lesson updated successfully.' : 'Lesson saved to video library.');
      resetForm();
      onRefreshCatalog();
    } catch {
      setUrlError('Could not save lesson. Confirm your content-management permissions.');
    } finally {
      setSaving(false);
    }
  };

  const togglePublish = async (lesson: Lesson) => {
    const next = !(lesson.isPublished !== false);
    await saveLesson({
      ...lesson,
      isPublished: next,
    });
    await logAudit({
      actorId: actor.uid,
      actorEmail: actor.email,
      action: next ? 'LESSON_PUBLISHED' : 'LESSON_UNPUBLISHED',
      targetType: 'lesson',
      targetId: lesson.id,
      summary: `${next ? 'Published' : 'Unpublished'} lesson "${lesson.title}"`,
    });
    onFlash(next ? `"${lesson.title}" is now live.` : `"${lesson.title}" moved to draft.`);
    onRefreshCatalog();
  };

  const toggleFreePreview = async (lesson: Lesson) => {
    const next = !lesson.isFreePreview;
    await saveLesson({
      ...lesson,
      isFreePreview: next,
    });
    await logAudit({
      actorId: actor.uid,
      actorEmail: actor.email,
      action: 'LESSON_PREVIEW_UPDATED',
      targetType: 'lesson',
      targetId: lesson.id,
      summary: `${next ? 'Enabled' : 'Disabled'} free preview for "${lesson.title}"`,
    });
    onFlash(next ? `Free preview enabled for "${lesson.title}".` : `Free preview disabled for "${lesson.title}".`);
    onRefreshCatalog();
  };

  const moveLesson = async (lesson: Lesson, direction: 'up' | 'down') => {
    const siblings = lessons
      .filter((l) => l.courseId === lesson.courseId)
      .sort((a, b) => a.orderIndex - b.orderIndex);
    const idx = siblings.findIndex((l) => l.id === lesson.id);
    const swapIdx = direction === 'up' ? idx - 1 : idx + 1;
    if (idx < 0 || swapIdx < 0 || swapIdx >= siblings.length) return;

    const reordered = [...siblings];
    const [moved] = reordered.splice(idx, 1);
    reordered.splice(swapIdx, 0, moved);

    await reorderLessons(reordered.map((item, i) => ({ id: item.id, orderIndex: i + 1 })));
    await logAudit({
      actorId: actor.uid,
      actorEmail: actor.email,
      action: 'LESSONS_REORDERED',
      targetType: 'course',
      targetId: lesson.courseId,
      summary: `Reordered "${lesson.title}" ${direction}`,
    });
    onFlash('Lesson order updated.');
    onRefreshCatalog();
  };

  const publishedCount = lessons.filter((l) => l.isPublished !== false).length;
  const draftCount = lessons.length - publishedCount;
  const previewCount = lessons.filter((l) => l.isFreePreview).length;
  const previewCourse = previewLesson ? courses.find((c) => c.id === previewLesson.courseId) : undefined;

  return (
    <div className="space-y-6">
      {/* Header & Filters */}
      <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <h1 className="font-display text-2xl font-semibold text-[#F5F2EA]">Video Library</h1>
          <p className="mt-1 text-sm text-[#A6A198]">
            Create, edit, reorder, preview, and publish structured lessons with learning objectives and access controls.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-[#A6A198]" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search lessons..."
              className="ve-input rounded-full py-2 pl-8 pr-3.5 text-xs sm:w-44"
            />
          </div>
          <select
            value={filterCourse}
            onChange={(e) => setFilterCourse(e.target.value)}
            className="ve-input rounded-full px-3.5 py-2 text-xs"
          >
            <option value="all" className="bg-[#111111]">All courses ({lessons.length})</option>
            {courses.map((c) => (
              <option key={c.id} value={c.id} className="bg-[#111111]">{c.title}</option>
            ))}
          </select>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as 'all' | 'published' | 'draft')}
            className="ve-input rounded-full px-3.5 py-2 text-xs"
          >
            <option value="all" className="bg-[#111111]">All status</option>
            <option value="published" className="bg-[#111111]">Published ({publishedCount})</option>
            <option value="draft" className="bg-[#111111]">Drafts ({draftCount})</option>
          </select>
        </div>
      </div>

      {/* Quick Library KPIs */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          { label: 'Total Lessons', value: lessons.length, tone: 'text-[#F5F2EA]' },
          { label: 'Published', value: publishedCount, tone: 'text-[#4EA87C]' },
          { label: 'Drafts', value: draftCount, tone: 'text-[#D9A44A]' },
          { label: 'Free Previews', value: previewCount, tone: 'text-[#E2C98E]' },
        ].map((stat) => (
          <div key={stat.label} className="ve-obsidian-card rounded-2xl px-4 py-3.5">
            <p className="text-[11px] text-[#A6A198]">{stat.label}</p>
            <p className={`mt-1 font-mono text-xl font-semibold tabular-nums ${stat.tone}`}>{stat.value}</p>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Create / Edit Form */}
        <div className="ve-obsidian-card rounded-3xl p-6 lg:col-span-5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-display text-base font-semibold text-[#F5F2EA]">
              {editingId ? 'Edit Lesson' : 'Add Video Lesson'}
            </h2>
            {editingId && (
              <button
                type="button"
                onClick={resetForm}
                className="text-xs font-medium text-[#A6A198] hover:text-[#F5F2EA] cursor-pointer"
              >
                Cancel Edit
              </button>
            )}
          </div>

          <form className="mt-4 space-y-3" onSubmit={(e) => void handleSave(e)}>
            <select
              value={courseId}
              onChange={(e) => setCourseId(e.target.value)}
              className="w-full ve-input rounded-xl px-3.5 py-2.5 text-sm"
            >
              {courses.map((c) => (
                <option key={c.id} value={c.id} className="bg-[#111111]">
                  {c.title} ({c.requiredPlan})
                </option>
              ))}
            </select>

            <div className="grid grid-cols-2 gap-2.5">
              <input
                value={topicTitle}
                onChange={(e) => setTopicTitle(e.target.value)}
                placeholder="Topic (e.g. Algebra)"
                className="ve-input rounded-xl px-3.5 py-2.5 text-sm"
              />
              <input
                value={chapterTitle}
                onChange={(e) => setChapterTitle(e.target.value)}
                placeholder="Chapter"
                className="ve-input rounded-xl px-3.5 py-2.5 text-sm"
              />
            </div>

            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Lesson title"
              className="w-full ve-input rounded-xl px-3.5 py-2.5 text-sm"
            />

            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={2}
              placeholder="Lesson summary & exam focus"
              className="w-full ve-input rounded-xl px-3.5 py-2.5 text-sm"
            />

            <div>
              <label className="mb-1 block font-mono text-[10px] uppercase tracking-wider text-[#A6A198]">
                Learning Objectives (one per line, max 10)
              </label>
              <textarea
                value={objectivesText}
                onChange={(e) => setObjectivesText(e.target.value)}
                rows={3}
                placeholder={'Solve quadratic equations by factorisation\nApply sum and product of roots'}
                className="w-full ve-input rounded-xl px-3.5 py-2.5 text-xs leading-relaxed"
              />
            </div>

            <div className="grid grid-cols-3 gap-2.5">
              <div>
                <label className="mb-1 block font-mono text-[10px] text-[#A6A198]">Minutes</label>
                <input
                  type="number"
                  min={1}
                  max={300}
                  value={durationMins}
                  onChange={(e) => setDurationMins(Number(e.target.value))}
                  className="w-full ve-input rounded-xl px-3 py-2 text-sm font-mono"
                />
              </div>
              <div className="col-span-2">
                <label className="mb-1 block font-mono text-[10px] text-[#A6A198]">Resource Title</label>
                <input
                  value={resourceTitle}
                  onChange={(e) => setResourceTitle(e.target.value)}
                  placeholder="Revision sheet (optional)"
                  className="w-full ve-input rounded-xl px-3 py-2 text-sm"
                />
              </div>
            </div>

            <input
              value={resourceUrl}
              onChange={(e) => setResourceUrl(e.target.value)}
              placeholder="Resource URL (https:// or #anchor, optional)"
              className="w-full ve-input rounded-xl px-3.5 py-2.5 text-xs font-mono"
            />

            <input
              value={videoUrl}
              onChange={(e) => setVideoUrl(e.target.value)}
              placeholder="Video stream URL (https:// MP4 / WebM / CDN)"
              className="w-full ve-input rounded-xl px-3.5 py-2.5 text-xs font-mono"
            />

            <div className="flex flex-wrap items-center gap-4 pt-1 text-xs text-[#D8D1C2]">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={isFreePreview}
                  onChange={(e) => setIsFreePreview(e.target.checked)}
                  className="accent-[#C5A15D]"
                />
                Free preview
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={isPublished}
                  onChange={(e) => setIsPublished(e.target.checked)}
                  className="accent-[#4EA87C]"
                />
                Publish immediately
              </label>
            </div>

            {urlError && (
              <p className="rounded-xl border border-[#D66363]/40 bg-[#D66363]/10 px-3 py-2 text-xs text-[#F2B3B3]">
                {urlError}
              </p>
            )}

            <div className="flex items-center gap-2 pt-1">
              <button
                type="submit"
                disabled={saving}
                className="ve-btn-gold inline-flex flex-1 items-center justify-center gap-1.5 rounded-full py-2.5 text-sm font-semibold disabled:opacity-60 cursor-pointer"
              >
                <Plus className="h-4 w-4" />
                {saving ? 'Saving...' : editingId ? 'Save Changes' : isPublished ? 'Publish Lesson' : 'Save Draft'}
              </button>
              <button
                type="button"
                onClick={() =>
                  setPreviewLesson({
                    id: editingId || 'preview-draft',
                    courseId,
                    topicTitle: topicTitle.trim() || 'Topic',
                    chapterTitle: chapterTitle.trim() || 'Chapter',
                    title: title.trim() || 'Untitled Lesson Preview',
                    description: description.trim(),
                    learningObjectives: objectivesText
                      .split('\n')
                      .map((l) => l.trim())
                      .filter(Boolean)
                      .slice(0, 10),
                    videoUrl: videoUrl.trim(),
                    durationSeconds: Math.max(60, durationMins * 60),
                    resourceTitle: resourceTitle.trim(),
                    resourceUrl: resourceUrl.trim(),
                    orderIndex: 1,
                    isFreePreview,
                    isPublished,
                  })
                }
                className="ve-btn-ghost inline-flex items-center gap-1.5 rounded-full px-4 py-2.5 text-xs font-medium cursor-pointer"
              >
                <Eye className="h-3.5 w-3.5" /> Preview
              </button>
            </div>
          </form>
        </div>

        {/* Lesson List with Reorder, Publish, Free Preview, Edit, Preview, Delete */}
        <div className="space-y-3 lg:col-span-7">
          {sortedByCourse.map((l) => {
            const parentCourse = courses.find((c) => c.id === l.courseId);
            const siblings = lessons
              .filter((item) => item.courseId === l.courseId)
              .sort((a, b) => a.orderIndex - b.orderIndex);
            const sibIdx = siblings.findIndex((item) => item.id === l.id);
            const published = l.isPublished !== false;
            const hasVideo = Boolean(sanitizeSafeUrl(l.videoUrl, false));

            return (
              <div
                key={l.id}
                className={`ve-obsidian-card rounded-2xl p-4 transition-colors ${
                  editingId === l.id ? 'border-[#C5A15D]/55 bg-[#191610]' : ''
                }`}
              >
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="flex items-start gap-3 min-w-0">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[#C5A15D]/25 bg-[#C5A15D]/12 text-[#E2C98E]">
                      <PlaySquare className="h-4 w-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2 font-mono text-[10px] uppercase tracking-wider">
                        <span className="text-[#C5A15D]">
                          #{sibIdx + 1} · {parentCourse?.subject || 'Module'} · {l.topicTitle}
                        </span>
                        <span className={published ? 'text-[#4EA87C]' : 'text-[#D9A44A]'}>
                          {published ? 'Published' : 'Draft'}
                        </span>
                        {l.isFreePreview && <span className="text-[#E2C98E]">Free Preview</span>}
                      </div>
                      <h3 className="mt-0.5 text-sm font-semibold text-[#F5F2EA]">{l.title}</h3>
                      <p className="mt-0.5 text-xs text-[#A6A198] line-clamp-1">{l.chapterTitle}</p>
                      <div className="mt-2 flex flex-wrap items-center gap-3 font-mono text-[11px] text-[#A6A198]">
                        <span className="inline-flex items-center gap-1 tabular-nums">
                          <Clock className="h-3 w-3" /> {formatDuration(l.durationSeconds)}
                        </span>
                        <span className={hasVideo ? 'text-[#4EA87C]' : 'text-[#7D786F]'}>
                          {hasVideo ? 'Video attached' : 'No video URL'}
                        </span>
                        {l.learningObjectives && l.learningObjectives.length > 0 && (
                          <span>{l.learningObjectives.length} objectives</span>
                        )}
                        {l.resourceTitle && (
                          <span className="inline-flex items-center gap-1 text-[#D8D1C2]">
                            <FileText className="h-3 w-3 text-[#C5A15D]" /> {l.resourceTitle}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Row Actions */}
                  <div className="flex shrink-0 flex-wrap items-center gap-1">
                    <button
                      type="button"
                      disabled={sibIdx <= 0}
                      aria-label="Move lesson up"
                      onClick={() => void moveLesson(l, 'up')}
                      className="rounded-lg p-1.5 text-[#A6A198] hover:bg-white/[0.06] hover:text-[#F5F2EA] disabled:opacity-30 cursor-pointer disabled:cursor-not-allowed"
                    >
                      <ArrowUp className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={sibIdx >= siblings.length - 1}
                      aria-label="Move lesson down"
                      onClick={() => void moveLesson(l, 'down')}
                      className="rounded-lg p-1.5 text-[#A6A198] hover:bg-white/[0.06] hover:text-[#F5F2EA] disabled:opacity-30 cursor-pointer disabled:cursor-not-allowed"
                    >
                      <ArrowDown className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      aria-label="Preview lesson"
                      onClick={() => setPreviewLesson(l)}
                      className="rounded-lg p-1.5 text-[#A6A198] hover:bg-white/[0.06] hover:text-[#E2C98E] cursor-pointer"
                    >
                      <Eye className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      aria-label="Edit lesson"
                      onClick={() => loadForEdit(l)}
                      className="rounded-lg p-1.5 text-[#A6A198] hover:bg-white/[0.06] hover:text-[#F5F2EA] cursor-pointer"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      aria-label={l.isFreePreview ? 'Disable free preview' : 'Enable free preview'}
                      title={l.isFreePreview ? 'Disable free preview' : 'Enable free preview'}
                      onClick={() => void toggleFreePreview(l)}
                      className={`rounded-lg p-1.5 hover:bg-white/[0.06] cursor-pointer ${
                        l.isFreePreview ? 'text-[#E2C98E]' : 'text-[#7D786F]'
                      }`}
                    >
                      {l.isFreePreview ? <Unlock className="h-3.5 w-3.5" /> : <Lock className="h-3.5 w-3.5" />}
                    </button>
                    <button
                      type="button"
                      aria-label={published ? 'Unpublish lesson' : 'Publish lesson'}
                      title={published ? 'Unpublish lesson' : 'Publish lesson'}
                      onClick={() => void togglePublish(l)}
                      className={`rounded-lg p-1.5 hover:bg-white/[0.06] cursor-pointer ${
                        published ? 'text-[#4EA87C]' : 'text-[#D9A44A]'
                      }`}
                    >
                      {published ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    </button>
                    <button
                      type="button"
                      aria-label="Delete lesson"
                      onClick={async () => {
                        await deleteLesson(l.id);
                        await logAudit({
                          actorId: actor.uid,
                          actorEmail: actor.email,
                          action: 'LESSON_DELETED',
                          targetType: 'lesson',
                          targetId: l.id,
                          summary: `Deleted lesson "${l.title}"`,
                        });
                        if (editingId === l.id) resetForm();
                        onFlash('Lesson removed.');
                        onRefreshCatalog();
                      }}
                      className="rounded-lg p-1.5 text-[#7D786F] hover:bg-white/[0.06] hover:text-[#D66363] cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}

          {sortedByCourse.length === 0 && (
            <div className="ve-obsidian-card rounded-2xl p-10 text-center text-xs text-[#A6A198]">
              No lessons match your current filter. Add a new lesson on the left.
            </div>
          )}
        </div>
      </div>

      {/* Live Lesson Preview Modal (uses real custom Obsidian control deck) */}
      {previewLesson && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4 backdrop-blur-md"
          onClick={() => setPreviewLesson(null)}
        >
          <div
            className="w-full max-w-4xl space-y-4 rounded-3xl border border-white/[0.12] bg-[#0D0D0D] p-5 shadow-2xl sm:p-6"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-[#C5A15D]">
                  Admin Preview · {previewLesson.isPublished !== false ? 'Published' : 'Draft'}
                  {previewLesson.isFreePreview ? ' · Free Preview' : ''}
                </p>
                <h3 className="truncate font-display text-lg font-semibold text-[#F5F2EA]">
                  {previewLesson.title}
                </h3>
              </div>
              <button
                type="button"
                aria-label="Close preview"
                onClick={() => setPreviewLesson(null)}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-white/[0.12] text-[#A6A198] hover:text-[#F5F2EA] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <LessonPlayerStage
              lesson={previewLesson}
              course={previewCourse}
              videoUrl={previewLesson.videoUrl || ''}
              autoSaveEnabled={false}
              statusBanner="Admin Preview"
            />

            {previewLesson.learningObjectives && previewLesson.learningObjectives.length > 0 && (
              <div className="rounded-2xl border border-white/[0.08] bg-[#141414] p-4">
                <p className="font-mono text-[10px] uppercase tracking-wider text-[#C5A15D]">Learning Objectives</p>
                <ul className="mt-2 space-y-1.5 text-xs text-[#D8D1C2]">
                  {previewLesson.learningObjectives.map((obj, idx) => (
                    <li key={idx}>• {obj}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

/* ============================================================
   4. CBT MANAGEMENT (Exams + Question Bank)
   ============================================================ */
export const CBTManagementView: React.FC<{
  actor: UserProfile;
  programmes: Programme[];
  exams: Examination[];
  questions: QuestionBankItem[];
  defaultTab?: 'exams' | 'questions';
  onFlash: (msg: string) => void;
  onRefresh: () => void;
  onRefreshCatalog: () => void;
}> = ({ actor, programmes, exams, questions, defaultTab = 'exams', onFlash, onRefresh, onRefreshCatalog }) => {
  const [tab, setTab] = useState<'exams' | 'questions'>(defaultTab);
  const [serverCatalog, setServerCatalog] = useState<ServerCatalogEntry[]>([]);
  const [syncStatus, setSyncStatus] = useState<string>('');

  const syncQuestionsToServer = useCallback(async (items: QuestionBankItem[]) => {
    try {
      const headers = await getAuthHeaders();
      // Send full Firestore question list so analytics/status stay accurate; server filters unpublished/pending_review out of student exams
      const res = await fetch('/api/admin/questions/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({ questions: items, replace: true }),
      });
      let syncedCount: number | undefined;
      if (res.ok) {
        const data = (await res.json()) as { syncedCount?: number; removedCount?: number };
        syncedCount = data.syncedCount;
        const removedPart =
          typeof data.removedCount === 'number' && data.removedCount > 0
            ? ` · ${data.removedCount} pruned`
            : '';
        setSyncStatus(`${data.syncedCount ?? items.length} custom question(s) synced${removedPart}`);
      }
      const catRes = await fetch('/api/admin/questions/catalog', { headers });
      if (catRes.ok) {
        const cat = (await catRes.json()) as { items?: ServerCatalogEntry[] };
        if (Array.isArray(cat.items)) setServerCatalog(cat.items);
      }
      return { syncedCount };
    } catch {
      return undefined;
    }
  }, []);

  useEffect(() => {
    void syncQuestionsToServer(questions);
  }, [questions, syncQuestionsToServer]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-display text-2xl font-semibold text-[#F5F2EA]">
            {tab === 'questions' ? 'Question Bank Manager' : 'CBT Examination Engine'}
          </h1>
          <p className="mt-1 text-sm text-[#A6A198]">
            {tab === 'questions'
              ? 'Manage academic questions across JAMB, WAEC & NECO with bulk import, review status, and live analytics.'
              : 'Build timed examination sets, assign or auto-fill questions, and preview student-safe papers.'}
          </p>
          {syncStatus && (
            <p className="mt-1 font-mono text-[11px] text-[#4EA87C]">{syncStatus}</p>
          )}
        </div>
        <div className="inline-flex rounded-full border border-white/[0.09] bg-[#141414] p-1">
          <button
            type="button"
            onClick={() => setTab('exams')}
            className={`rounded-full px-4 py-1.5 text-xs font-semibold cursor-pointer ${
              tab === 'exams' ? 'bg-[#C5A15D] text-[#080808]' : 'text-[#A6A198] hover:text-[#F5F2EA]'
            }`}
          >
            Examinations ({exams.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('questions')}
            className={`rounded-full px-4 py-1.5 text-xs font-semibold cursor-pointer ${
              tab === 'questions' ? 'bg-[#C5A15D] text-[#080808]' : 'text-[#A6A198] hover:text-[#F5F2EA]'
            }`}
          >
            Question Bank ({questions.length})
          </button>
        </div>
      </div>

      {tab === 'exams' ? (
        <ExamSetBuilder
          actor={actor}
          programmes={programmes}
          exams={exams}
          questions={questions}
          serverCatalog={serverCatalog}
          onFlash={onFlash}
          onRefreshCatalog={onRefreshCatalog}
        />
      ) : (
        <QuestionBankManager
          actor={actor}
          programmes={programmes}
          questions={questions}
          serverBankCount={serverCatalog.length}
          onFlash={onFlash}
          onSyncQuestions={syncQuestionsToServer}
          onRefresh={onRefresh}
        />
      )}
    </div>
  );
};

/* ============================================================
   5. LIVE CLASSROOMS MANAGER
   ============================================================ */
export const LiveClassroomsAdminView: React.FC<{
  actor: UserProfile;
  programmes: Programme[];
  liveSessions: LiveSession[];
  onFlash: (msg: string) => void;
  onRefreshCatalog: () => void;
}> = ({ actor, programmes, liveSessions, onFlash, onRefreshCatalog }) => {
  const [liveTitle, setLiveTitle] = useState('');
  const [liveSubject, setLiveSubject] = useState('Mathematics');
  const [liveDate, setLiveDate] = useState('2026-12-28T16:00');
  const [liveDur, setLiveDur] = useState(60);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-semibold text-[#F5F2EA]">Live Classrooms</h1>
        <p className="mt-1 text-sm text-[#A6A198]">Schedule interactive clinics and manage broadcast status.</p>
      </div>
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="ve-obsidian-card rounded-3xl p-6 lg:col-span-5">
          <h2 className="font-display text-base font-semibold text-[#F5F2EA]">Schedule Live Class</h2>
          <form
            className="mt-4 space-y-3"
            onSubmit={async (e) => {
              e.preventDefault();
              if (!liveTitle.trim()) return;
              const id = cleanId('live');
              await saveLiveSession({
                id,
                title: liveTitle.trim(),
                subject: liveSubject,
                programmeId: programmes[0]?.id || 'jamb-utme',
                description: 'Scheduled interactive teaching clinic with digital whiteboard and Q&A.',
                instructorName: actor.displayName,
                scheduledStart: new Date(liveDate).toISOString(),
                durationMinutes: liveDur,
                status: 'scheduled',
                roomName: `room-${id}`,
                requiredPlan: 'free',
              });
              setLiveTitle('');
              onFlash('Live class scheduled.');
              onRefreshCatalog();
            }}
          >
            <input value={liveTitle} onChange={(e) => setLiveTitle(e.target.value)} placeholder="Class title" className="w-full ve-input rounded-xl px-3.5 py-2.5 text-sm" />
            <input value={liveSubject} onChange={(e) => setLiveSubject(e.target.value)} placeholder="Subject" className="w-full ve-input rounded-xl px-3.5 py-2.5 text-sm" />
            <input type="datetime-local" value={liveDate} onChange={(e) => setLiveDate(e.target.value)} className="w-full ve-input rounded-xl px-3.5 py-2.5 text-sm" />
            <input type="number" min={15} max={240} value={liveDur} onChange={(e) => setLiveDur(Number(e.target.value))} placeholder="Duration (minutes)" className="w-full ve-input rounded-xl px-3.5 py-2.5 text-sm font-mono" />
            <button type="submit" className="ve-btn-gold inline-flex w-full items-center justify-center gap-1.5 rounded-full py-2.5 text-sm font-semibold cursor-pointer">
              <Plus className="h-4 w-4" /> Schedule Class
            </button>
          </form>
        </div>
        <div className="space-y-3 lg:col-span-7">
          {liveSessions.map((sess) => (
            <div key={sess.id} className="ve-obsidian-card flex flex-wrap items-center justify-between gap-4 rounded-2xl p-5">
              <div className="flex items-start gap-3">
                <div className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${sess.status === 'live' ? 'bg-[#13261D] text-[#4EA87C]' : 'bg-[#C5A15D]/14 text-[#E2C98E]'}`}>
                  <Video className="h-4 w-4" />
                </div>
                <div>
                  <p className="font-mono text-[10px] uppercase tracking-wider text-[#E2C98E]">{sess.subject} · {sess.instructorName}</p>
                  <h3 className="mt-0.5 font-display text-base font-semibold text-[#F5F2EA]">{sess.title}</h3>
                  <p className="mt-1 font-mono text-xs text-[#A6A198] tabular-nums">{sess.durationMinutes} min · {formatDateShort(sess.scheduledStart)}</p>
                </div>
              </div>
              <select
                value={sess.status}
                onChange={async (e) => {
                  await saveLiveSession({ ...sess, status: e.target.value as LiveSession['status'] });
                  onFlash(`Updated class status to ${e.target.value}`);
                  onRefreshCatalog();
                }}
                className="ve-input rounded-xl px-3 py-1.5 text-xs"
              >
                <option value="scheduled" className="bg-[#111111]">scheduled</option>
                <option value="live" className="bg-[#111111]">live</option>
                <option value="ended" className="bg-[#111111]">ended</option>
              </select>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

/* ============================================================
   6. INSTRUCTORS DIRECTORY
   ============================================================ */
export const InstructorsAdminView: React.FC<{
  actor: UserProfile;
  instructors: InstructorProfile[];
  onFlash: (msg: string) => void;
  onRefreshCatalog: () => void;
}> = ({ actor, instructors, onFlash, onRefreshCatalog }) => {
  const [name, setName] = useState('');
  const [title, setTitle] = useState('');
  const [specialty, setSpecialty] = useState('');
  const [credentials, setCredentials] = useState('');
  const [bio, setBio] = useState('');

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-semibold text-[#F5F2EA]">Instructors</h1>
        <p className="mt-1 text-sm text-[#A6A198]">Manage faculty profiles published across the website and live classroom lobby.</p>
      </div>
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="ve-obsidian-card rounded-3xl p-6 lg:col-span-5">
          <h2 className="font-display text-base font-semibold text-[#F5F2EA]">Add Instructor Profile</h2>
          <form
            className="mt-4 space-y-3"
            onSubmit={async (e) => {
              e.preventDefault();
              if (!name.trim() || !title.trim() || !specialty.trim() || bio.trim().length < 5) return;
              const id = cleanId('inst');
              await saveInstructor({
                id,
                name: name.trim(),
                title: title.trim(),
                specialty: specialty.trim(),
                credentials: credentials.trim(),
                bio: bio.trim(),
                subjectsCount: 1,
              });
              await logAudit({
                actorId: actor.uid,
                actorEmail: actor.email,
                action: 'INSTRUCTOR_CREATED',
                targetType: 'instructor',
                targetId: id,
                summary: `Added instructor ${name.trim()} (${specialty.trim()})`,
              });
              setName('');
              setTitle('');
              setSpecialty('');
              setCredentials('');
              setBio('');
              onFlash('Instructor profile saved.');
              onRefreshCatalog();
            }}
          >
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Full name" className="w-full ve-input rounded-xl px-3.5 py-2.5 text-sm" />
            <div className="grid grid-cols-2 gap-2.5">
              <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Title (e.g. Senior Tutor)" className="ve-input rounded-xl px-3.5 py-2.5 text-sm" />
              <input value={specialty} onChange={(e) => setSpecialty(e.target.value)} placeholder="Specialty subject" className="ve-input rounded-xl px-3.5 py-2.5 text-sm" />
            </div>
            <input value={credentials} onChange={(e) => setCredentials(e.target.value)} placeholder="Credentials (optional)" className="w-full ve-input rounded-xl px-3.5 py-2.5 text-sm" />
            <textarea value={bio} onChange={(e) => setBio(e.target.value)} rows={3} placeholder="Short academic biography (min 5 chars)" className="w-full ve-input rounded-xl px-3.5 py-2.5 text-sm" />
            <button type="submit" className="ve-btn-gold inline-flex w-full items-center justify-center gap-1.5 rounded-full py-2.5 text-sm font-semibold cursor-pointer">
              <UserCheck className="h-4 w-4" /> Save Instructor
            </button>
          </form>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:col-span-7 content-start">
          {instructors.map((inst) => (
            <div key={inst.id} className="ve-obsidian-card flex flex-col justify-between rounded-2xl p-5">
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="font-mono text-[10px] uppercase tracking-wider text-[#E2C98E]">{inst.specialty}</p>
                    <h3 className="mt-1 font-display text-base font-semibold text-[#F5F2EA]">{inst.name}</h3>
                    <p className="text-xs text-[#A6A198]">{inst.title}</p>
                  </div>
                  <button
                    type="button"
                    aria-label="Remove instructor"
                    onClick={async () => {
                      await deleteInstructor(inst.id);
                      onFlash('Instructor removed.');
                      onRefreshCatalog();
                    }}
                    className="rounded-lg p-1.5 text-[#7D786F] hover:text-[#D66363] cursor-pointer"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
                <p className="mt-3 text-xs leading-relaxed text-[#A6A198]">{inst.bio}</p>
              </div>
              {inst.credentials && (
                <p className="mt-3 border-t border-white/[0.06] pt-2.5 font-mono text-[10px] text-[#C5A15D]">
                  {inst.credentials}
                </p>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

/* ============================================================
   7. SUBSCRIPTIONS & PAYMENTS HUB
   ============================================================ */
export const SubscriptionsPaymentsView: React.FC<{
  actor: UserProfile;
  plans: SubscriptionPlan[];
  payments: PaymentRecord[];
  subs: SubscriptionRecord[];
  defaultTab?: 'payments' | 'packages';
  onFlash: (msg: string) => void;
  onRefresh: () => void;
  onRefreshCatalog: () => void;
}> = ({ actor, plans, payments, subs, defaultTab = 'payments', onFlash, onRefresh, onRefreshCatalog }) => {
  const [tab, setTab] = useState<'payments' | 'packages'>(defaultTab);
  const [planName, setPlanName] = useState('');
  const [planPrice, setPlanPrice] = useState(15000);
  const [planDays, setPlanDays] = useState(90);
  const [planDesc, setPlanDesc] = useState('');
  const [planAiTutor, setPlanAiTutor] = useState(true);

  const verifiedRev = payments.filter((p) => p.status === 'verified').reduce((s, p) => s + (p.amountNgn || 0), 0);
  const pendingCount = payments.filter((p) => p.status === 'initialized').length;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-display text-2xl font-semibold text-[#F5F2EA]">Subscriptions &amp; Payments</h1>
          <p className="mt-1 text-sm text-[#A6A198]">Reconcile Paystack transactions and configure subscription packages.</p>
        </div>
        <div className="inline-flex rounded-full border border-white/[0.09] bg-[#141414] p-1">
          <button
            type="button"
            onClick={() => setTab('payments')}
            className={`rounded-full px-4 py-1.5 text-xs font-semibold cursor-pointer ${tab === 'payments' ? 'bg-[#C5A15D] text-[#080808]' : 'text-[#A6A198] hover:text-[#F5F2EA]'}`}
          >
            Payments ({payments.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('packages')}
            className={`rounded-full px-4 py-1.5 text-xs font-semibold cursor-pointer ${tab === 'packages' ? 'bg-[#C5A15D] text-[#080808]' : 'text-[#A6A198] hover:text-[#F5F2EA]'}`}
          >
            Packages ({plans.length})
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="ve-obsidian-card rounded-2xl p-5">
          <p className="text-xs text-[#A6A198]">Verified Revenue</p>
          <p className="mt-1.5 font-mono text-2xl font-semibold text-[#E2C98E] tabular-nums">{formatNgn(verifiedRev)}</p>
        </div>
        <div className="ve-obsidian-card rounded-2xl p-5">
          <p className="text-xs text-[#A6A198]">Pending Verification</p>
          <p className="mt-1.5 font-mono text-2xl font-semibold text-[#F5F2EA] tabular-nums">
            <AnimatedCounter value={pendingCount} />
          </p>
        </div>
        <div className="ve-obsidian-card rounded-2xl p-5">
          <p className="text-xs text-[#A6A198]">Active Packages</p>
          <p className="mt-1.5 font-mono text-2xl font-semibold text-[#F5F2EA] tabular-nums">
            <AnimatedCounter value={plans.length} />
          </p>
        </div>
      </div>

      {tab === 'payments' ? (
        <div className="ve-obsidian-card overflow-x-auto rounded-2xl">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-white/[0.08] bg-[#141414] font-mono text-[11px] uppercase tracking-wider text-[#A6A198]">
              <tr>
                <th className="px-5 py-3.5 font-medium">Reference</th>
                <th className="px-5 py-3.5 font-medium">Student</th>
                <th className="px-5 py-3.5 font-medium">Plan</th>
                <th className="px-5 py-3.5 font-medium">Amount</th>
                <th className="px-5 py-3.5 font-medium">Status</th>
                <th className="px-5 py-3.5 font-medium">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.06]">
              {payments.map((p) => (
                <tr key={p.id} className="hover:bg-[#202020]/40">
                  <td className="px-5 py-3.5 font-mono text-xs text-[#D8D1C2]">{p.reference}</td>
                  <td className="px-5 py-3.5 text-xs text-[#A6A198]">{p.userEmail}</td>
                  <td className="px-5 py-3.5 text-xs text-[#F5F2EA]">{p.planName}</td>
                  <td className="px-5 py-3.5 font-mono text-[#E2C98E] tabular-nums">{formatNgn(p.amountNgn)}</td>
                  <td className="px-5 py-3.5 font-mono text-[11px] uppercase">
                    <span className={p.status === 'verified' ? 'text-[#4EA87C]' : p.status === 'failed' ? 'text-[#D66363]' : 'text-[#D9A44A]'}>
                      {p.status}
                    </span>
                  </td>
                  <td className="px-5 py-3.5">
                    {p.status === 'initialized' && (
                      <button
                        type="button"
                        onClick={async () => {
                          const matchedSub = subs.find((s) => s.paymentRef === p.reference);
                          const matchedPlan =
                            plans.find((pl) => pl.id === p.planId) ||
                            plans.find((pl) => pl.name.toLowerCase() === p.planName.toLowerCase());
                          await adminReconcilePayment({
                            paymentId: p.id,
                            userId: p.userId,
                            planName: p.planName,
                            status: 'verified',
                            subscriptionId: matchedSub?.id,
                            durationDays: matchedPlan?.durationDays,
                          });
                          await logAudit({
                            actorId: actor.uid,
                            actorEmail: actor.email,
                            action: 'PAYMENT_RECONCILED',
                            targetType: 'payment',
                            targetId: p.id,
                            summary: `Manually verified ${p.reference} (${formatNgn(p.amountNgn)})`,
                          });
                          onFlash(`Verified payment ${p.reference}`);
                          onRefresh();
                        }}
                        className="ve-btn-gold rounded-full px-3 py-1 text-[11px] font-semibold cursor-pointer"
                      >
                        Mark Verified
                      </button>
                    )}
                  </td>
                </tr>
              ))}
              {payments.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-5 py-10 text-center text-xs text-[#A6A198]">
                    No payment records yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="ve-obsidian-card rounded-3xl p-6 lg:col-span-5">
            <h2 className="font-display text-base font-semibold text-[#F5F2EA]">Create / Configure Package</h2>
            <form
              className="mt-4 space-y-3"
              onSubmit={async (e) => {
                e.preventDefault();
                if (!planName.trim()) return;
                const id = cleanId('plan');
                await saveSubscriptionPlan({
                  id,
                  name: planName.trim(),
                  audience: 'Configurable package',
                  description: planDesc.trim() || 'Full access to included modules.',
                  priceNgn: planPrice,
                  durationDays: planDays,
                  cbtAccess: true,
                  mockAccess: true,
                  liveClassAccess: true,
                  materialAccess: true,
                  aiTutorAccess: planAiTutor,
                  isActive: true,
                  isPopular: false,
                  orderIndex: plans.length + 1,
                });
                await logAudit({
                  actorId: actor.uid,
                  actorEmail: actor.email,
                  action: 'PLAN_CREATED',
                  targetType: 'subscription_plan',
                  targetId: id,
                  summary: `Created package ${planName} at ${formatNgn(planPrice)}`,
                });
                setPlanName('');
                setPlanDesc('');
                onFlash('Subscription package saved.');
                onRefreshCatalog();
              }}
            >
              <input value={planName} onChange={(e) => setPlanName(e.target.value)} placeholder="Package name" className="w-full ve-input rounded-xl px-3.5 py-2.5 text-sm" />
              <div className="grid grid-cols-2 gap-2.5">
                <input type="number" min={0} value={planPrice} onChange={(e) => setPlanPrice(Number(e.target.value))} placeholder="Price (NGN)" className="ve-input rounded-xl px-3.5 py-2.5 text-sm font-mono" />
                <input type="number" min={1} value={planDays} onChange={(e) => setPlanDays(Number(e.target.value))} placeholder="Duration (days)" className="ve-input rounded-xl px-3.5 py-2.5 text-sm font-mono" />
              </div>
              <textarea value={planDesc} onChange={(e) => setPlanDesc(e.target.value)} rows={2} placeholder="Description" className="w-full ve-input rounded-xl px-3.5 py-2.5 text-sm" />
              <label className="flex items-center gap-2 text-xs text-[#D8D1C2] cursor-pointer">
                <input
                  type="checkbox"
                  checked={planAiTutor}
                  onChange={(e) => setPlanAiTutor(e.target.checked)}
                  className="accent-[#C5A15D]"
                />
                Include AI Academic Tutor access
              </label>
              <button type="submit" className="ve-btn-gold inline-flex w-full items-center justify-center gap-1.5 rounded-full py-2.5 text-sm font-semibold cursor-pointer">
                <Plus className="h-4 w-4" /> Save Package
              </button>
            </form>
          </div>
          <div className="space-y-3 lg:col-span-7">
            {plans.map((pl) => (
              <div key={pl.id} className="ve-obsidian-card flex items-center justify-between gap-4 rounded-2xl p-5">
                <div>
                  <h3 className="font-display text-base font-semibold text-[#F5F2EA]">{pl.name}</h3>
                  <p className="mt-1 text-xs text-[#A6A198]">{pl.description}</p>
                </div>
                <div className="text-right shrink-0">
                  <div className="font-mono text-lg font-semibold text-[#E2C98E] tabular-nums">{formatNgn(pl.priceNgn)}</div>
                  <div className="font-mono text-[11px] text-[#7D786F] tabular-nums">{pl.durationDays} days</div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
