import { createHash } from "node:crypto";
import { join } from "node:path";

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
import type { FileLink } from "./html.js";
import type { ReadOnlyHttpClient } from "./http.js";
import type { PullTarget } from "./pull.js";

export const REAL_SUBJECT_RE = /^[A-Z]{2,4}\d{3}/;

export interface CourseRef {
  id: number;
  code: string;
  name: string;
  term?: string;
  score?: number | null;
}

export interface DueItem {
  course: CourseRef;
  assignment: Assignment;
  proctored: boolean;
  submitted: boolean;
  submittedAt: string | null;
  graded: boolean;
}

export interface MarkItem {
  course: CourseRef;
  submission: Submission;
  assignment?: Assignment;
  proctored: boolean;
}

export interface WeightedProjection {
  course: CourseRef;
  currentGrade?: number;
  finalLockedIn?: number;
  groups: Array<{ name: string; weight: number; earned?: number; possible?: number; percent?: number }>;
}

export interface FoundFile {
  course: CourseRef;
  source: string;
  title: string;
  link: FileLink;
}

export interface LmsClient {
  readonly kind: "canvas" | "moodle";
  readonly http: ReadOnlyHttpClient;
  profile(): Promise<CanvasProfile>;
  courses(options?: { all?: boolean; cached?: boolean }): Promise<CourseRef[]>;
  resolveCourse(ref: string): Promise<CourseRef>;
  modules(courseId: number): Promise<CourseModule[]>;
  page(courseId: number, slug: string): Promise<CanvasPage>;
  announcements(courseIds: number[]): Promise<Announcement[]>;
  discussions(courseId: number): Promise<DiscussionTopic[]>;
  missingSubmissions(): Promise<MissingSubmission[]>;
  due(days: number, courseRef?: string): Promise<DueItem[]>;
  marks(courseRef?: string): Promise<{ items: MarkItem[]; projections: WeightedProjection[] }>;
  findFiles(courseRef?: string): Promise<FoundFile[]>;
  fileLinks(html: string): FileLink[];
  parsePullTarget(input: string): PullTarget | undefined;
  fileMeta(target: PullTarget): Promise<CanvasFileMeta>;
}

export function isRealRef(course: CourseRef): boolean {
  return REAL_SUBJECT_RE.test(course.code);
}

export function isProctored(assignment?: Pick<Assignment, "name">): boolean {
  return /respondus|lockdown/i.test(assignment?.name ?? "");
}

export function courseCachePath(config: Config): string {
  const host = config.baseUrl.replace(/^https?:\/\//i, "").replace(/[^a-z0-9.-]+/gi, "_");
  const account = createHash("sha256").update(config.token).digest("hex").slice(0, 8);
  return join(config.cacheDir, `courses-${config.lms}-${host}-${account}.json`);
}

export function matchCourse(courses: CourseRef[], ref: string): CourseRef | undefined {
  const wanted = ref.toUpperCase();
  return courses.find(
    (course) => course.code.toUpperCase() === wanted || course.code.toUpperCase().startsWith(wanted),
  );
}
