// サブコマンドの表。コマンドを足すときは、1 コマンド 1 ファイルで作り、ここに並べる
import type { Command } from "../core/command.ts";
import { versionCommand } from "./version.ts";

export const commands: readonly Command[] = [versionCommand];
