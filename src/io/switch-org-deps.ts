/**
 * sft switch-org の外の部品の本物。ログインのやり直しは、sft の起動の準備と同じ loginOrg（src/core/daily/start.ts）で行う
 *
 * @packageDocumentation
 */
import { basename } from "node:path";
import { loginOrg } from "../core/daily/start.ts";
import type { SwitchOrgDeps } from "../core/daily/switch-org.ts";
import type { Toolbox } from "../core/shared/toolbox.ts";
import { loginPrompts } from "../ui/prompt.ts";

/** sft switch-org の外の部品の本物を作る */
export function realSwitchOrgDeps(box: Toolbox): SwitchOrgDeps {
    return {
        folderName: basename(process.cwd()),
        relogin: async () => ((await loginOrg(box, { prompts: loginPrompts(box.input) })) === null ? 1 : 0),
    };
}
