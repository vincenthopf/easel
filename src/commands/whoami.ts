import { BaseCommand } from "../base-command.js";
import { profileName } from "../lib/config.js";

export default class Whoami extends BaseCommand {
  static override aliases = ["me"];
  static override summary = "Show the account behind the token";
  static override description = "Show the profile for the configured token.";
  static override examples = ["<%= config.bin %> whoami", "<%= config.bin %> me --json"];

  async run(): Promise<unknown> {
    await this.parse(Whoami);
    const profile = await this.lms.profile();
    const dto = {
      id: profile.id,
      name: profile.name,
      shortName: profile.short_name,
      email: profile.primary_email,
      login: profile.login_id,
      lms: this.configData.lms,
      site: this.configData.baseUrl,
      profile: profileName() ?? null,
    };

    if (!this.jsonEnabled()) {
      const where = `${dto.lms} ${dto.site.replace(/^https?:\/\//, "")}${dto.profile ? ` · profile ${dto.profile}` : ""}`;
      this.log(`${dto.name} · ${dto.email ?? dto.login ?? "user"} · id ${dto.id} · ${where}`);
    }
    return dto;
  }
}
