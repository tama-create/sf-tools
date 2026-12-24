/**
 * 全体の sft の入れ替え（src/core/shared/self-update.ts）の外の部品の本物。ロックは sft update-cli と同じもの（~/.sf-tools-upgrade.lock）を使う
 * （npm の全体の置き場所を、2 つの処理が同時に書き換えないように）。入れられなかったことの記録は ~/.sft-self-update-failed
 *
 * @packageDocumentation
 */
import { homedir } from "node:os";
import { join } from "node:path";
import type { SelfUpdateDeps } from "../core/shared/self-update.ts";
import type { Toolbox } from "../core/shared/toolbox.ts";
import { realUpdateCliDeps } from "./update-cli-deps.ts";

/** 全体の sft の入れ替えの外の部品の本物を作る */
export function realSelfUpdateDeps(box: Toolbox): SelfUpdateDeps {
    const { acquireLock, releaseLock, dirWritable } = realUpdateCliDeps(box);
    return {
        acquireLock,
        releaseLock,
        dirWritable,
        home: homedir(),
        failedMark: join(homedir(), ".sft-self-update-failed"),
    };
}
