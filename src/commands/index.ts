// サブコマンドの表。コマンドを足すときは、1 コマンド 1 ファイルで作り、ここに並べる
import type { Command } from "../core/command.ts";
import { ciCommand } from "./ci.ts";
import { metasyncCommand } from "./metasync.ts";
import { releaseCommand } from "./release.ts";
import { versionCommand } from "./version.ts";

export const commands: readonly Command[] = [ciCommand, metasyncCommand, releaseCommand, versionCommand];
