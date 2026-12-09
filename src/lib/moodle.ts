import { existsSync, readFileSync, writeFileSync } from "node:fs";

import type {
  Announcement,
  Assignment,
  CanvasFileMeta,
  CanvasPage,
  CanvasProfile,
  CourseModule,
  DiscussionTopic,
  MissingSubmission,
  Submission,
} from "./canvas-types.js";
import type { Config } from "./config.js";
import { decodeHtml, htmlToText, singleLine } from "./html.js";
import type { FileLink } from "./html.js";
import { HttpError, ReadOnlyHttpClient } from "./http.js";
import { courseCachePath, isProctored, matchCourse } from "./lms.js";
import type { CourseRef, DueItem, FoundFile, LmsClient, MarkItem, WeightedProjection } from "./lms.js";
import type {
  MoodleAssign,
  MoodleAssignCourses,
  MoodleCourse,
  MoodleDiscussion,
  MoodleException,
  MoodleFileContent,
  MoodleForum,
  MoodleGradeItem,
  MoodleGradeReport,
  MoodleModule,
  MoodlePage,
  MoodleQuiz,
  MoodleQuizAttempts,
  MoodleSection,
  MoodleSiteInfo,
  MoodleSubmissionStatus,
} from "./moodle-types.js";
import type { PullTarget } from "./pull.js";

export const READ_ONLY_FUNCTIONS: ReadonlySet<string> = new Set([
  "core_webservice_get_site_info",
  "core_enrol_get_users_courses",
  "core_course_get_contents",
  "mod_assign_get_assignments",
  "mod_assign_get_submission_status",
  "mod_quiz_get_quizzes_by_courses",
  "mod_quiz_get_user_attempts",
  "gradereport_user_get_grade_items",
  "mod_forum_get_forums_by_courses",
  "mod_forum_get_forum_discussions",
  "mod_page_get_pages_by_courses",
]);

const COURSE_CACHE_MS = 5 * 60_000;
const DAY_MS = 86_400_000;
const SUBJECT_CODE_RE = /(?<![A-Za-z])[A-Z]{2,5}[-_ ]?\d{3,4}/;
const LOOKBACK_MS = 21 * DAY_MS;
const TERM_RE = /\b(?:trimester|semester|term|session)\s*\d+\s*\d{4}\b/i;

export class ReadOnlyViolation extends Error {
  override name = "ReadOnlyViolation";

  constructor(fn: string) {
    super(`Refused to call Moodle function ${fn}: easel only calls its read-only allowlist.`);
  }
}

type Args = Record<string, unknown>;

type Deadline = DueItem & { acceptsWork: boolean };

interface CourseCache {
  at: number;
  userid: number;
  courses: CourseRef[];
}

function flatten(value: unknown, key: string, out: URLSearchParams): void {
  if (value === undefined || value === null) return;
  if (Array.isArray(value)) {
    value.forEach((item, index) => flatten(item, `${key}[${index}]`, out));
    return;
  }
  if (typeof value === "object") {
    for (const [child, item] of Object.entries(value as Args)) flatten(item, key ? `${key}[${child}]` : child, out);
    return;
  }
  out.append(key, typeof value === "boolean" ? (value ? "1" : "0") : String(value));
}

function isException(data: unknown): data is MoodleException {
  return typeof data === "object" && data !== null && "exception" in data;
}

function iso(seconds?: number | null): string | null {
  return seconds ? new Date(seconds * 1000).toISOString() : null;
}

function toCourseRef(course: MoodleCourse): CourseRef {
  const code = course.shortname.match(SUBJECT_CODE_RE)?.[0] ?? course.fullname.match(SUBJECT_CODE_RE)?.[0] ?? course.shortname;
  return {
    id: course.id,
    code,
    name: decodeHtml(course.fullname),
    term: course.fullname.match(TERM_RE)?.[0],
    score: null,
  };
}

function isSubject(course: CourseRef): boolean {
  return SUBJECT_CODE_RE.test(course.code) || Boolean(course.term);
}

function isCurrent(course: MoodleCourse, now: number): boolean {
  if (course.hidden || course.visible === 0) return false;
  return !course.enddate || course.enddate * 1000 >= now - 30 * DAY_MS;
}

const EMBEDDED_ONLY_MODULES = new Set(["page", "book"]);
const EMBEDDED_ASSET_RE = /^index\.html$|\.(?:png|jpe?g|gif|svg|webp)$/i;

function downloadableFiles(module: MoodleModule): MoodleFileContent[] {
  return (module.contents ?? []).filter(
    (item) =>
      item.type === "file" &&
      item.fileurl &&
      !(EMBEDDED_ONLY_MODULES.has(module.modname) && EMBEDDED_ASSET_RE.test(item.filename)),
  );
}

export class MoodleClient implements LmsClient {
  readonly kind = "moodle" as const;
  readonly http: ReadOnlyHttpClient;
  private userid?: number;
  private readonly contentsByCourse = new Map<number, MoodleSection[]>();
  private forumsByCourses = new Map<string, MoodleForum[]>();
  private deadlineMemo?: { key: string; until: number; items: Promise<Deadline[]> };

  constructor(readonly config: Config) {
    this.http = new ReadOnlyHttpClient(config);
  }

  async call<T>(fn: string, args: Args = {}): Promise<T> {
    if (!READ_ONLY_FUNCTIONS.has(fn)) throw new ReadOnlyViolation(fn);
    const params = new URLSearchParams({ wstoken: this.config.token, wsfunction: fn, moodlewsrestformat: "json" });
    flatten(args, "", params);
    const url = `${this.config.baseUrl}/webservice/rest/server.php?${params.toString()}`;
    const { data } = await this.http.getJson<T | MoodleException>(url, { auth: false });
    if (isException(data)) {
      const code = data.errorcode ?? data.exception;
      const auth = ["invalidtoken", "accessexception", "servicerequireslogin", "usernotfullysetup"].includes(code);
      const hint = auth ? " Run `easel init` to reconnect." : "";
      const message = (data.message ?? "Moodle error").replace(/[.\s]+$/, "");
      throw new HttpError(auth ? 401 : 400, url, `${fn} failed (${code}): ${message}.${hint}`, code);
    }
    return data as T;
  }

  async siteInfo(): Promise<MoodleSiteInfo> {
    const info = await this.call<MoodleSiteInfo>("core_webservice_get_site_info");
    this.userid = info.userid;
    return info;
  }

  async profile(): Promise<CanvasProfile> {
    const info = await this.siteInfo();
    return { id: info.userid, name: info.fullname, short_name: info.firstname, login_id: info.username };
  }

  async courses(options: { all?: boolean; cached?: boolean } = {}): Promise<CourseRef[]> {
    const useCache = options.cached ?? true;
    let refs = useCache ? this.readCourseCache()?.courses : undefined;
    if (!refs) {
      const userid = await this.userId();
      const now = Date.now();
      const raw = await this.call<MoodleCourse[]>("core_enrol_get_users_courses", { userid });
      refs = raw
        .filter((course) => isCurrent(course, now))
        .map(toCourseRef)
        .sort((a, b) => a.code.localeCompare(b.code));
      this.writeCourseCache({ at: Date.now(), userid, courses: refs });
    }
    return options.all ? refs : refs.filter(isSubject);
  }

  async resolveCourse(ref: string): Promise<CourseRef> {
    const courses = await this.courses({ all: true });
    if (/^\d+$/.test(ref)) {
      const found = courses.find((course) => course.id === Number(ref));
      if (found) return found;
      throw new Error(`No current course has id ${ref}`);
    }
    const found = matchCourse(courses, ref);
    if (!found) throw new Error(`No current course matches ${ref}`);
    return found;
  }

  async modules(courseId: number): Promise<CourseModule[]> {
    const sections = await this.contents(courseId);
    return sections.map((section) => ({
      id: section.id,
      name: decodeHtml(section.name),
      position: section.section,
      items: section.modules
        .filter((module) => module.uservisible !== false)
        .map((module) => ({
          id: module.id,
          title: decodeHtml(module.name),
          type: module.modname,
          page_url: module.modname === "page" ? String(module.id) : undefined,
          html_url: module.url,
        })),
    }));
  }

  async page(courseId: number, slug: string): Promise<CanvasPage> {
    const { pages } = await this.call<{ pages: MoodlePage[] }>("mod_page_get_pages_by_courses", { courseids: [courseId] });
    const wanted = slug.toLowerCase();
    const page = /^\d+$/.test(slug)
      ? pages.find((item) => item.coursemodule === Number(slug))
      : pages.find((item) => item.name.toLowerCase() === wanted) ?? pages.find((item) => item.name.toLowerCase().startsWith(wanted));
    if (!page) throw new Error(`No page ${slug} in course ${courseId}. Get page ids from \`easel modules\`.`);
    return {
      page_id: page.id,
      title: decodeHtml(page.name),
      url: String(page.coursemodule),
      body: page.content ?? page.intro ?? "",
      html_url: `${this.config.baseUrl}/mod/page/view.php?id=${page.coursemodule}`,
    };
  }

  async announcements(courseIds: number[]): Promise<Announcement[]> {
    const forums = (await this.forums(courseIds)).filter((forum) => forum.type === "news");
    const out: Announcement[] = [];
    for (const forum of forums) {
      for (const item of await this.forumDiscussions(forum.id, 10)) {
        out.push({
          id: item.discussion,
          title: decodeHtml(item.name || item.subject || "Announcement"),
          message: item.message,
          posted_at: iso(item.created ?? item.timemodified) ?? undefined,
          html_url: `${this.config.baseUrl}/mod/forum/discuss.php?d=${item.discussion}`,
          context_code: `course_${forum.course}`,
        });
      }
    }
    return out;
  }

  async discussions(courseId: number): Promise<DiscussionTopic[]> {
    const forums = (await this.forums([courseId])).filter((forum) => forum.type !== "news");
    const out: DiscussionTopic[] = [];
    for (const forum of forums) {
      for (const item of await this.forumDiscussions(forum.id, 20)) {
        out.push({
          id: item.discussion,
          title: decodeHtml(forums.length > 1 ? `${forum.name}: ${item.name}` : item.name),
          message: item.message,
          posted_at: iso(item.created) ?? undefined,
          last_reply_at: iso(item.timemodified ?? item.modified) ?? undefined,
          discussion_subentry_count: item.numreplies ?? 0,
          locked: item.locked ?? false,
          html_url: `${this.config.baseUrl}/mod/forum/discuss.php?d=${item.discussion}`,
        });
      }
    }
    return out.sort((a, b) => String(b.last_reply_at ?? b.posted_at).localeCompare(String(a.last_reply_at ?? a.posted_at)));
  }

  async missingSubmissions(): Promise<MissingSubmission[]> {
    const courses = await this.courses();
    const now = Date.now();
    const items = await this.deadlines(courses, now);
    return items
      .filter((item) => !item.submitted && !item.graded && item.acceptsWork)
      .filter((item) => item.assignment.due_at && Date.parse(item.assignment.due_at) < now)
      .map((item) => ({
        id: item.assignment.id,
        name: item.assignment.name,
        course_id: item.course.id,
        due_at: item.assignment.due_at,
        points_possible: item.assignment.points_possible,
        html_url: item.assignment.html_url,
      }));
  }

  async due(days: number, courseRef?: string): Promise<DueItem[]> {
    const courses = courseRef ? [await this.resolveCourse(courseRef)] : await this.courses();
    const now = Date.now();
    const until = now + days * DAY_MS;
    const items = await this.deadlines(courses, until);
    return items
      .filter((item) => {
        const at = Date.parse(item.assignment.due_at ?? "");
        return at >= now - DAY_MS && at <= until;
      })
      .map(({ acceptsWork: _acceptsWork, ...item }) => item);
  }

  private deadlines(courses: CourseRef[], until: number): Promise<Deadline[]> {
    const key = courses.map((course) => course.id).join(",");
    const memo = this.deadlineMemo;
    if (memo && memo.key === key && memo.until >= until) return memo.items;
    const items = this.fetchDeadlines(courses, until);
    this.deadlineMemo = { key, until, items };
    return items;
  }

  private async fetchDeadlines(courses: CourseRef[], until: number): Promise<Deadline[]> {
    if (courses.length === 0) return [];
    const byId = new Map(courses.map((course) => [course.id, course]));
    const courseids = courses.map((course) => course.id);
    const from = Date.now() - LOOKBACK_MS;
    const inRange = (seconds?: number) => Boolean(seconds) && seconds! * 1000 >= from && seconds! * 1000 <= until;
    const out: Deadline[] = [];

    const assigns = await this.call<MoodleAssignCourses>("mod_assign_get_assignments", { courseids });
    for (const course of assigns.courses) {
      const ref = byId.get(course.id);
      if (!ref) continue;
      for (const assign of course.assignments.filter((item) => inRange(item.duedate))) {
        const { extensionDue, ...state } = await this.assignState(assign.id);
        const assignment = assignAsAssignment(assign, this.config.baseUrl, extensionDue);
        out.push({ course: ref, assignment, proctored: isProctored(assign), acceptsWork: assign.nosubmissions !== 1, ...state });
      }
    }

    const { quizzes } = await this.call<{ quizzes: MoodleQuiz[] }>("mod_quiz_get_quizzes_by_courses", { courseids });
    for (const quiz of quizzes.filter((item) => inRange(item.timeclose))) {
      const ref = byId.get(quiz.course);
      if (!ref) continue;
      const proctored = isProctored(quiz) || Boolean(quiz.browsersecurity && quiz.browsersecurity !== "-");
      const assignment = quizAsAssignment(quiz, this.config.baseUrl);
      out.push({ course: ref, assignment, proctored, acceptsWork: true, ...(await this.quizState(quiz.id)) });
    }

    return out.sort((a, b) => String(a.assignment.due_at).localeCompare(String(b.assignment.due_at)));
  }

  async marks(courseRef?: string): Promise<{ items: MarkItem[]; projections: WeightedProjection[] }> {
    const courses = courseRef ? [await this.resolveCourse(courseRef)] : await this.courses();
    const userid = await this.userId();
    const items: MarkItem[] = [];
    const projections: WeightedProjection[] = [];

    for (const course of courses) {
      const report = await this.gradeReport(course.id, userid);
      if (!report) continue;
      const gradeItems = report.usergrades[0]?.gradeitems ?? [];
      const activities = gradeItems.filter((item) => item.itemtype === "mod");
      for (const item of activities) {
        if (item.graderaw == null && !item.gradedatesubmitted) continue;
        const assignment = gradeItemAsAssignment(item);
        items.push({ course, submission: gradeItemAsSubmission(item), assignment, proctored: isProctored(assignment) });
      }
      projections.push(projectFromTotal(course, activities, gradeItems.find((item) => item.itemtype === "course")));
    }

    return { items, projections };
  }

  async findFiles(courseRef?: string): Promise<FoundFile[]> {
    const courses = courseRef ? [await this.resolveCourse(courseRef)] : await this.courses();
    const out: FoundFile[] = [];
    for (const course of courses) {
      for (const section of await this.contents(course.id)) {
        for (const module of section.modules) {
          downloadableFiles(module).forEach((file, index) => {
            out.push({
              course,
              source: module.modname,
              title: singleLine(decodeHtml(module.name)),
              link: {
                courseId: course.id,
                fileId: module.id,
                url: file.fileurl!,
                label: file.filename,
                ref: index === 0 ? `${course.id}/${module.id}` : `${course.id}/${module.id}/${index}`,
              },
            });
          });
        }
      }
    }
    return out;
  }

  fileLinks(html: string): FileLink[] {
    const links: FileLink[] = [];
    const seen = new Set<string>();
    const anchorRe = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
    let match: RegExpExecArray | null;
    while ((match = anchorRe.exec(html))) {
      const url = decodeHtml(match[1] ?? "");
      if (!this.isSiteFileUrl(url) || seen.has(url)) continue;
      seen.add(url);
      links.push({ courseId: 0, fileId: 0, url, label: htmlToText(match[2] ?? "") || fileNameFromUrl(url), ref: url });
    }
    return links;
  }

  parsePullTarget(input: string): PullTarget | undefined {
    const compact = input.trim().match(/^(\d+)\/(\d+)(?:\/(\d+))?$/);
    if (compact) {
      return { courseId: Number(compact[1]), fileId: Number(compact[2]), index: compact[3] ? Number(compact[3]) : undefined, original: input };
    }
    const url = input.trim().match(/https?:\/\/[^\s"'<>]+/)?.[0];
    if (url && this.isSiteFileUrl(decodeHtml(url))) return { courseId: 0, fileId: 0, url: decodeHtml(url), original: input };
    return undefined;
  }

  async fileMeta(target: PullTarget): Promise<CanvasFileMeta> {
    if (target.url) {
      return { id: 0, display_name: fileNameFromUrl(target.url), url: this.tokenisedFileUrl(target.url) };
    }
    const module = (await this.contents(target.courseId)).flatMap((section) => section.modules).find((item) => item.id === target.fileId);
    const file = module ? downloadableFiles(module)[target.index ?? 0] : undefined;
    if (!file?.fileurl) throw new Error(`No downloadable file at ${target.original}. List files with \`easel files\`.`);
    return {
      id: target.fileId,
      display_name: file.filename,
      content_type: file.mimetype,
      size: file.filesize,
      url: this.tokenisedFileUrl(file.fileurl),
    };
  }

  private isSiteFileUrl(url: string): boolean {
    try {
      const parsed = new URL(url);
      return parsed.origin === new URL(this.config.baseUrl).origin && parsed.pathname.includes("/pluginfile.php/");
    } catch {
      return false;
    }
  }

  private tokenisedFileUrl(url: string): string {
    if (!this.isSiteFileUrl(url)) throw new Error("Refusing to send the Moodle token to a URL outside the Moodle site.");
    const parsed = new URL(url);
    if (!parsed.pathname.includes("/webservice/pluginfile.php/")) {
      parsed.pathname = parsed.pathname.replace("/pluginfile.php/", "/webservice/pluginfile.php/");
    }
    parsed.searchParams.set("token", this.config.token);
    return parsed.toString();
  }

  private async userId(): Promise<number> {
    if (this.userid) return this.userid;
    const cached = this.readCourseCache();
    if (cached) return (this.userid = cached.userid);
    return (await this.siteInfo()).userid;
  }

  private async contents(courseId: number): Promise<MoodleSection[]> {
    const hit = this.contentsByCourse.get(courseId);
    if (hit) return hit;
    const sections = await this.call<MoodleSection[]>("core_course_get_contents", { courseid: courseId });
    const visible = sections.filter((section) => section.uservisible !== false);
    this.contentsByCourse.set(courseId, visible);
    return visible;
  }

  private async forums(courseIds: number[]): Promise<MoodleForum[]> {
    if (courseIds.length === 0) return [];
    const key = [...courseIds].sort((a, b) => a - b).join(",");
    const hit = this.forumsByCourses.get(key);
    if (hit) return hit;
    const forums = await this.call<MoodleForum[]>("mod_forum_get_forums_by_courses", { courseids: courseIds });
    this.forumsByCourses.set(key, forums);
    return forums;
  }

  private async forumDiscussions(forumid: number, perpage: number): Promise<MoodleDiscussion[]> {
    const { discussions } = await this.call<{ discussions: MoodleDiscussion[] }>("mod_forum_get_forum_discussions", {
      forumid,
      page: 0,
      perpage,
    });
    return discussions;
  }

  private async gradeReport(courseid: number, userid: number): Promise<MoodleGradeReport | undefined> {
    try {
      return await this.call<MoodleGradeReport>("gradereport_user_get_grade_items", { courseid, userid });
    } catch (error) {
      if (error instanceof HttpError && /^nopermission/.test(error.body)) return undefined;
      throw error;
    }
  }

  private async assignState(assignid: number): Promise<Pick<DueItem, "submitted" | "submittedAt" | "graded"> & { extensionDue?: number }> {
    try {
      const status = await this.call<MoodleSubmissionStatus>("mod_assign_get_submission_status", { assignid });
      const submission = status.lastattempt?.submission ?? status.lastattempt?.teamsubmission;
      const graded = status.lastattempt?.gradingstatus === "graded" || Boolean(status.feedback?.grade?.grade);
      const submitted = submission?.status === "submitted" || graded;
      const extensionDue = status.lastattempt?.extensionduedate || undefined;
      return { submitted, submittedAt: submitted ? iso(submission?.timemodified) : null, graded, extensionDue };
    } catch (error) {
      if (error instanceof HttpError && error.status === 400) return { submitted: false, submittedAt: null, graded: false };
      throw error;
    }
  }

  private async quizState(quizid: number): Promise<Pick<DueItem, "submitted" | "submittedAt" | "graded">> {
    try {
      const { attempts } = await this.call<MoodleQuizAttempts>("mod_quiz_get_user_attempts", { quizid, status: "all" });
      const finished = attempts.filter((attempt) => attempt.state === "finished");
      const last = Math.max(0, ...finished.map((attempt) => attempt.timefinish ?? 0));
      const graded = finished.some((attempt) => attempt.sumgrades != null);
      return { submitted: finished.length > 0, submittedAt: iso(last), graded };
    } catch (error) {
      if (error instanceof HttpError && error.status === 400) return { submitted: false, submittedAt: null, graded: false };
      throw error;
    }
  }

  private readCourseCache(): CourseCache | undefined {
    const path = courseCachePath(this.config);
    try {
      if (!existsSync(path)) return undefined;
      const raw = JSON.parse(readFileSync(path, "utf8")) as CourseCache;
      if (Date.now() - raw.at > COURSE_CACHE_MS || !raw.userid || !Array.isArray(raw.courses)) return undefined;
      return raw;
    } catch {
      return undefined;
    }
  }

  private writeCourseCache(cache: CourseCache): void {
    try {
      writeFileSync(courseCachePath(this.config), `${JSON.stringify(cache, null, 2)}\n`, { mode: 0o600 });
    } catch {
      return;
    }
  }
}

function assignAsAssignment(assign: MoodleAssign, baseUrl: string, extensionDue?: number): Assignment {
  return {
    id: assign.id,
    name: decodeHtml(assign.name),
    due_at: iso(extensionDue ?? assign.duedate),
    html_url: `${baseUrl}/mod/assign/view.php?id=${assign.cmid}`,
    unlock_at: iso(assign.allowsubmissionsfromdate),
    points_possible: assign.grade > 0 ? assign.grade : null,
    description: assign.intro,
  };
}

function quizAsAssignment(quiz: MoodleQuiz, baseUrl: string): Assignment {
  return {
    id: quiz.id,
    name: decodeHtml(quiz.name),
    html_url: `${baseUrl}/mod/quiz/view.php?id=${quiz.coursemodule}`,
    due_at: iso(quiz.timeclose),
    unlock_at: iso(quiz.timeopen),
    points_possible: quiz.grade && quiz.grade > 0 ? quiz.grade : null,
    quiz_id: quiz.id,
    description: quiz.intro,
  };
}

function gradeItemAsAssignment(item: MoodleGradeItem): Assignment {
  return {
    id: item.iteminstance ?? item.id,
    name: decodeHtml(item.itemname ?? `grade item ${item.id}`),
    points_possible: item.grademax ?? null,
  };
}

function gradeItemAsSubmission(item: MoodleGradeItem): Submission {
  const formatted = item.gradeformatted?.trim();
  return {
    id: item.id,
    assignment_id: item.iteminstance ?? item.id,
    score: item.graderaw ?? null,
    grade: formatted && formatted !== "-" ? formatted : null,
    submitted_at: iso(item.gradedatesubmitted),
    workflow_state: item.graderaw != null ? "graded" : "submitted",
  };
}

function projectFromTotal(course: CourseRef, activities: MoodleGradeItem[], total?: MoodleGradeItem): WeightedProjection {
  const groups: WeightedProjection["groups"] = activities
    .filter((item) => item.weightraw != null && item.weightraw > 0)
    .map((item) => {
      const graded = item.graderaw != null && item.grademax != null && item.grademax > 0;
      return {
        name: decodeHtml(item.itemname ?? `grade item ${item.id}`),
        weight: Number((item.weightraw! * 100).toFixed(2)),
        earned: graded ? item.graderaw! : undefined,
        possible: graded ? item.grademax : undefined,
        percent: graded ? (item.graderaw! / item.grademax!) * 100 : undefined,
      };
    });
  const currentGrade = total?.graderaw != null && total.grademax ? (total.graderaw / total.grademax) * 100 : undefined;
  return { course, currentGrade, finalLockedIn: undefined, groups };
}

function fileNameFromUrl(url: string): string {
  try {
    return decodeURIComponent(new URL(url).pathname.split("/").pop() || "file");
  } catch {
    return "file";
  }
}

