/**
 * sft metasync の取得の段階: 組織からの取得（一時的な失敗は、1 回だけやり直す）と、追加の取得（失敗しても止めない）。
 *
 * @packageDocumentation
 */
import { EXIT } from "../shared/exit-codes.ts";
import { maskSecrets } from "../shared/mask.ts";
import { type Ctx, extraTablePath, inWork, Stop, TRANSIENT } from "./metasync-context.ts";

/** 追加の取得の結果（off = 動かさない／ok = 取れた・取る部品がない／failed = 取れなかった） */
export type ExtraState = "off" | "ok" | "failed";

/** 追加の取得の成果物の場所と結果 */
export type ExtraResult = { state: ExtraState; json: string; manifest: string };

/** 一時プロジェクトで sf project retrieve start を動かす（最大 2 回。一時的な失敗だけ、待ってやり直す） */
async function retrieve(c: Ctx, label: string, extraArgs: string[], jsonFile: string): Promise<boolean> {
    const { box, log } = c;
    const retryWait = Number(box.env("SF_METASYNC_RETRY_WAIT") || "60");
    for (let attempt = 1; attempt <= 2; attempt++) {
        log("INFO", `${label}（試行 ${attempt}/2）...`);
        const r = await box
            .run(
                "sf",
                [
                    "project",
                    "retrieve",
                    "start",
                    "--target-org",
                    c.targetOrg,
                    "--ignore-conflicts",
                    "--json",
                    ...extraArgs,
                ],
                { cwd: c.workDir },
            )
            .catch(() => null);
        box.files.writeText(jsonFile, r?.stdout ?? "");
        if (c.opts.jsonEcho)
            log("INFO", `取得の応答（先頭 2000 文字）: ${maskSecrets((r?.stdout ?? "").slice(0, 2000))}`);
        if (r !== null && r.code === 0) return true;
        const detail = maskSecrets(`${r?.stderr ?? ""}`.slice(0, 600) + (r?.stdout ?? "").slice(0, 600)).replace(
            /\n/g,
            " ",
        );
        log("WARNING", `取得が失敗しました（終了コード ${r?.code ?? "起動できません"}）: ${detail}`);
        if (attempt === 1 && TRANSIENT.test(`${r?.stdout ?? ""}${r?.stderr ?? ""}`)) {
            log("WARNING", `一時的なエラーの可能性があるため、${retryWait} 秒待って 1 回だけやり直します。`);
            await box.clock.sleep(retryWait * 1000);
            continue;
        }
        break;
    }
    return false;
}

/** 組織からメタデータを取得する。失敗したら止める。retrieve.json の場所を返す */
export async function retrieveMetadata(c: Ctx, types: string[]): Promise<string> {
    const retrieveJson = inWork(c, "retrieve.json");
    const typeArgs = types.flatMap((t) => ["--metadata", t]);
    if (
        !(await retrieve(
            c,
            `組織からメタデータを取得します（一時プロジェクトへ。種類 ${types.length} 件）`,
            typeArgs,
            retrieveJson,
        ))
    ) {
        throw new Stop(EXIT.failure, "メタデータの取得に失敗しました。");
    }
    c.log("SUCCESS", "メタデータ取得完了");
    return retrieveJson;
}

/** 追加の取得（SF_METASYNC_EXTRA=on のときだけ）。失敗しても止めず、結果の印を返す（削除の保留に使う） */
export async function retrieveExtra(c: Ctx): Promise<ExtraResult> {
    const { box, log } = c;
    const res: ExtraResult = {
        state: "off",
        json: inWork(c, "extra.retrieve.json"),
        manifest: inWork(c, "extra.package.xml"),
    };
    if (c.modes.extra !== "on") return res;
    res.state = "failed";
    const extraTable = extraTablePath(c);
    if (!box.files.exists(extraTable)) {
        log(
            "WARNING",
            `追加の取得の表が見つかりません（${extraTable}）。追加の取得は行いません（その種類の削除は保留します）。`,
        );
        return res;
    }
    log("INFO", `追加の取得: 名前を集めます（SF_METASYNC_EXTRA=${c.modes.extra}。読み取りのみ）...`);
    const m = await c.node("manifest", [
        "--org",
        c.targetOrg,
        "--extra-config",
        extraTable,
        "--repo",
        ".",
        "--out",
        res.manifest,
    ]);
    c.logNode(m.stdout);
    if (m.code === 12) {
        res.state = "ok";
        res.json = ""; // 取得していないので、応答はない
        log("INFO", "追加の取得: 取る部品がありません。");
    } else if (m.code !== 0) {
        log(
            "WARNING",
            "追加の取得: 名前を集められませんでした。今回は取りません（その種類と標準オブジェクトの部品の削除は保留します）。",
        );
    } else if (
        await retrieve(c, "追加の取得: 組織から取得します（package.xml）", ["--manifest", res.manifest], res.json)
    ) {
        res.state = "ok";
        log("SUCCESS", "追加の取得: 完了");
    } else {
        log("WARNING", "追加の取得は行えませんでした。その種類と標準オブジェクトの部品の削除は保留します。");
    }
    return res;
}
