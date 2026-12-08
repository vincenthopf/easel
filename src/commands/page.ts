import { Args } from "@oclif/core";

import { BaseCommand, contentFlags, courseArg } from "../base-command.js";
import { htmlToText, renderContent } from "../lib/html.js";

export default class Page extends BaseCommand {
  static override aliases = ["p"];
  static override summary = "Fetch one page by module slug or id";
  static override description = "Fetch an individual page. Get the slug (Canvas) or id (Moodle) from `easel modules`.";
  static override examples = [
    "<%= config.bin %> page BIO101 assessment-1-brief",
    "<%= config.bin %> page BIO101 assessment-1-brief --objective assessment",
    "<%= config.bin %> page 11111 a-page-slug -o page.txt",
  ];
  static override args = {
    course: Args.string(courseArg),
    slug: Args.string({ description: "page slug (Canvas) or page id (Moodle) from `easel modules`", required: true }),
  };
  static override flags = contentFlags;

  async run(): Promise<unknown> {
    const { args, flags } = await this.parse(Page);
    const course = await this.lms.resolveCourse(args.course!);
    const page = await this.lms.page(course.id, args.slug!);
    const text = htmlToText(page.body ?? "");
    const links = this.lms.fileLinks(page.body ?? "");
    const dto = {
      course: course.code,
      courseId: course.id,
      slug: page.url,
      title: page.title,
      text: flags.full || flags.output || flags.objective ? renderContent({ title: page.title, text }, flags) : renderContent({ title: page.title, text }, flags),
      files: links.map((link) => ({ courseId: link.courseId, fileId: link.fileId, verifier: link.verifier, label: link.label, ref: link.ref ?? `${link.courseId}/${link.fileId}`, url: link.url })),
    };

    if (!this.jsonEnabled()) {
      const rendered = renderContent({ title: page.title, text }, flags);
      this.outputContent({ title: page.title, text, rendered, output: flags.output });
      if (!flags.output && links.length > 0) {
        this.log("");
        for (const link of links) this.log(`file ${link.ref ?? `${link.courseId}/${link.fileId}`} · ${link.label ?? "file"}`);
      }
    }
    return dto;
  }
}
