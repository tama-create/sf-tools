// サブコマンドの表。コマンドを足すときは、1 コマンド 1 ファイルで作り、ここに並べる
import type { Command } from "../core/command.ts";
import { commandLogged } from "../core/log-box.ts";
import { adminCommand } from "./admin.ts";
import { checkCommand } from "./check.ts";
import { ciCommand } from "./ci.ts";
import { deployCommand } from "./deploy.ts";
import { doctorCommand } from "./doctor.ts";
import { dryrunCommand } from "./dryrun.ts";
import { hookCommand } from "./hook.ts";
import { jobCommand } from "./job.ts";
import { logCommand } from "./log.ts";
import { metasyncCommand } from "./metasync.ts";
import { prCommand } from "./pr.ts";
import { projectCommand } from "./project.ts";
import { pushCommand } from "./push.ts";
import { releaseCommand } from "./release.ts";
import { switchOrgCommand } from "./switch-org.ts";
import { updateCliCommand } from "./update-cli.ts";
import { versionCommand } from "./version.ts";

export const commands: readonly Command[] = [
  adminCommand,
  commandLogged(checkCommand),
  ciCommand,
  commandLogged(deployCommand),
  doctorCommand,
  commandLogged(dryrunCommand),
  hookCommand,
  jobCommand,
  logCommand,
  metasyncCommand,
  commandLogged(prCommand),
  projectCommand,
  commandLogged(pushCommand),
  commandLogged(releaseCommand),
  switchOrgCommand,
  updateCliCommand,
  versionCommand,
];
