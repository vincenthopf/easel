export interface MoodleException {
  exception: string;
  errorcode?: string;
  message?: string;
}

export interface MoodleSiteInfo {
  sitename: string;
  username: string;
  firstname: string;
  lastname: string;
  fullname: string;
  userid: number;
  siteurl: string;
  release?: string;
  functions?: Array<{ name: string; version: string }>;
}

export interface MoodleCourse {
  id: number;
  shortname: string;
  fullname: string;
  displayname?: string;
  visible?: number;
  hidden?: boolean;
  startdate?: number;
  enddate?: number;
}

export interface MoodleFileContent {
  type: string;
  filename: string;
  filepath?: string;
  filesize?: number;
  fileurl?: string;
  mimetype?: string;
  timemodified?: number;
}

export interface MoodleModule {
  id: number;
  name: string;
  modname: string;
  instance?: number;
  url?: string;
  visible?: number;
  uservisible?: boolean;
  description?: string;
  contents?: MoodleFileContent[];
}

export interface MoodleSection {
  id: number;
  name: string;
  section: number;
  visible?: number;
  uservisible?: boolean;
  summary?: string;
  modules: MoodleModule[];
}

export interface MoodleAssign {
  id: number;
  cmid: number;
  course: number;
  name: string;
  duedate: number;
  cutoffdate?: number;
  allowsubmissionsfromdate?: number;
  grade: number;
  intro?: string;
}

export interface MoodleAssignCourses {
  courses: Array<{ id: number; assignments: MoodleAssign[] }>;
}

export interface MoodleSubmissionStatus {
  lastattempt?: {
    submission?: { status?: string; timemodified?: number };
    teamsubmission?: { status?: string; timemodified?: number };
    gradingstatus?: string;
  };
  feedback?: { grade?: { grade?: string | null; timemodified?: number } };
}

export interface MoodleQuiz {
  id: number;
  course: number;
  coursemodule: number;
  name: string;
  timeopen?: number;
  timeclose?: number;
  grade?: number;
  intro?: string;
  browsersecurity?: string;
}

export interface MoodleQuizAttempts {
  attempts: Array<{ id: number; state: string; timefinish?: number; sumgrades?: number | null }>;
}

export interface MoodleActionEvent {
  id: number;
  name: string;
  activityname?: string;
  modulename?: string;
  instance?: number;
  timesort: number;
  url?: string;
  course?: { id: number; shortname?: string; fullname?: string };
  action?: { name?: string; actionable?: boolean };
}

export interface MoodleGradeItem {
  id: number;
  itemname?: string | null;
  itemtype: string;
  itemmodule?: string | null;
  iteminstance?: number;
  cmid?: number;
  graderaw?: number | null;
  grademax?: number;
  gradeformatted?: string;
  gradedatesubmitted?: number | null;
  gradedategraded?: number | null;
  weightraw?: number | null;
  gradehiddenbydate?: boolean;
}

export interface MoodleGradeReport {
  usergrades: Array<{ courseid: number; gradeitems: MoodleGradeItem[] }>;
}

export interface MoodleForum {
  id: number;
  course: number;
  type: string;
  name: string;
  cmid?: number;
}

export interface MoodleDiscussion {
  id: number;
  discussion: number;
  name: string;
  subject?: string;
  message?: string;
  created?: number;
  modified?: number;
  timemodified?: number;
  numreplies?: number;
  locked?: boolean;
}

export interface MoodlePage {
  id: number;
  coursemodule: number;
  course: number;
  name: string;
  intro?: string;
  content?: string;
}
