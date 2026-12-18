/**
 * サブコマンドの表。コマンドを足すときは、1 コマンド 1 ファイルで作り、ここに並べる
 *
 * @packageDocumentation
 */

import { commandLogged } from "../core/log/log-box.ts";
import type { Command } from "../core/shared/command.ts";
import { toolVersions } from "../io/tool-versions.ts";
import { adminCommand } from "./admin.ts";
import { checkCommand } from "./check.ts";
import { ciCommand } from "./ci.ts";
import { deployCommand } from "./deploy.ts";
import { doctorCommand } from "./doctor.ts";
import { dryrunCommand } from "./dryrun.ts";
import { hookCommand } from "./hook.ts";
import { jobCommand } from "./job.ts";
import { logCommand } from "./log.ts";
import { mcpCommand } from "./mcp.ts";
import { menuCommand } from "./menu.ts";
import { metasyncCommand } from "./metasync.ts";
import { prCommand } from "./pr.ts";
import { projectCommand } from "./project.ts";
import { pullCommand } from "./pull.ts";
import { pushCommand } from "./push.ts";
import { releaseCommand } from "./release.ts";
import { statusCommand } from "./status.ts";
import { switchOrgCommand } from "./switch-org.ts";
import { updateCliCommand } from "./update-cli.ts";
import { versionCommand } from "./version.ts";

const logged = (command: Command) => commandLogged(command, (box) => toolVersions(box.run));

/** サブコマンドの表（--help・ランチャー・文書は、ここから作られる） */
export const commands: readonly Command[] = [
    adminCommand,
    logged(checkCommand),
    ciCommand,
    logged(deployCommand),
    doctorCommand,
    logged(dryrunCommand),
    hookCommand,
    jobCommand,
    logCommand,
    mcpCommand,
    menuCommand(() => commands),
    metasyncCommand,
    logged(prCommand),
    projectCommand,
    logged(pullCommand),
    logged(pushCommand),
    logged(releaseCommand),
    statusCommand,
    switchOrgCommand,
    updateCliCommand,
    versionCommand,
];
