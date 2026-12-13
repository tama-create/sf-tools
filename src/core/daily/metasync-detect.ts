/**
 * sft metasync の検知の段階: 変更の検知・一覧の指紋を作り、「全件取得を省いてよいか」を決める。
 * 取得を省くのは、on の仕組みが 1 つ以上あり、on の仕組みが「すべて」変更なし（0）のときだけ。
 * 終了コードの意味: 0 = 変更なし／10 = 変更あり／11 = 不明（異常終了を含む）／-1 = 動かしていない。
 *
 * @packageDocumentation
 */
import { type Ctx, extraTablePath, FP_STATE_FILE, inWork, METADATA_CONFIG, STATE_FILE } from "./metasync-context.ts";

/** 検知・指紋の結果 */
export type DetectResult = {
    detectRc: number;
    /** 検知の新しい状態の場所（なければ空） */
    detectStateNew: string;
    fpRc: number;
    /** 指紋の新しい状態の場所（なければ空） */
    fpStateNew: string;
    /** 指紋の報告の場所（なければ空） */
    fpReport: string;
};

/** 変更の検知と一覧の指紋を動かす（読み取りのみ）。動かさないときの終了コードは -1 */
export async function runDetection(c: Ctx): Promise<DetectResult> {
    const { box, log, modes } = c;
    const res: DetectResult = { detectRc: -1, detectStateNew: "", fpRc: -1, fpStateNew: "", fpReport: "" };
    if (modes.detect !== "off") {
        const table = `${c.deps.configDir}/metasync-detect.txt`;
        if (!box.files.exists(table))
            log("WARNING", `検知の区分の表が見つかりません（${table}）。検知は行わず、全件取得します。`);
        else {
            res.detectStateNew = inWork(c, "state.new.json");
            log("INFO", `変更の検知を行います（SF_METASYNC_DETECT=${modes.detect}。読み取りのみ）...`);
            const r = await c.node("detect", [
                "--org",
                c.targetOrg,
                "--types-file",
                METADATA_CONFIG,
                "--table",
                table,
                "--state",
                STATE_FILE,
                "--out-state",
                res.detectStateNew,
            ]);
            c.logNode(r.stdout);
            res.detectRc = r.code;
            if (res.detectRc !== 0 && res.detectRc !== 10) {
                if (res.detectRc !== 11)
                    log(
                        "WARNING",
                        `検知が異常終了しました（終了コード ${res.detectRc}）。不明として扱い、全件取得します。`,
                    );
                res.detectRc = 11;
            }
        }
    }
    if (modes.fp !== "off") {
        const table = `${c.deps.configDir}/metasync-fingerprint.txt`;
        if (!box.files.exists(table)) log("WARNING", `指紋の種類の表が見つかりません（${table}）。指紋は作りません。`);
        else {
            res.fpStateNew = inWork(c, "fp.new.json");
            res.fpReport = inWork(c, "fp.report.json");
            log("INFO", `一覧の指紋を作ります（SF_METASYNC_FINGERPRINT=${modes.fp}。読み取りのみ）...`);
            const scope = ["--types-file", METADATA_CONFIG];
            const extraTable = extraTablePath(c);
            if (modes.extra !== "off" && box.files.exists(extraTable)) scope.push("--extra-config", extraTable);
            const r = await c.node("fingerprint", [
                "--org",
                c.targetOrg,
                "--fp-config",
                table,
                "--repo",
                ".",
                ...scope,
                "--state",
                FP_STATE_FILE,
                "--out-state",
                res.fpStateNew,
                "--out-report",
                res.fpReport,
            ]);
            c.logNode(r.stdout);
            res.fpRc = r.code;
            if (res.fpRc !== 0 && res.fpRc !== 10) {
                if (res.fpRc !== 11)
                    log(
                        "WARNING",
                        `指紋の作成が異常終了しました（終了コード ${res.fpRc}）。不明として扱います（取得は、省かずに行います）。`,
                    );
                res.fpRc = 11;
            }
        }
    }
    return res;
}

/** 取得を省いてよいか決める。省くときは、完了を報告して true を返す（呼び出し側は、成功で終える） */
export async function shouldSkipRetrieve(c: Ctx, d: DetectResult): Promise<boolean> {
    const { log, modes, opts } = c;
    const { detectRc, fpRc } = d;
    if (modes.detect !== "on" && modes.fp !== "on") return false;
    let skipOk = true;
    if (modes.detect === "on" && detectRc !== 0) skipOk = false;
    if (modes.fp === "on" && fpRc !== 0) skipOk = false;
    const by =
        modes.detect === "on" && modes.fp === "on" ? "検知と一覧の指紋" : modes.detect === "on" ? "検知" : "一覧の指紋";
    if (!skipOk && modes.detect === "on" && modes.fp === "on" && (detectRc === 0 || fpRc === 0)) {
        log(
            "INFO",
            `検知と一覧の指紋の結果が分かれたため（検知: ${detectRc} ／ 指紋: ${fpRc}。0 = 変更なし）、全件取得します。`,
        );
    }
    if (!skipOk) return false;
    const ahead = (await c.git("rev-list", "--count", "origin/main..HEAD").catch(() => null))?.stdout.trim() ?? "0";
    if (opts.full) {
        log("INFO", `--full が指定されているため、${by}の結果にかかわらず、全件取得します。`);
        return false;
    }
    if (opts.dryRun) {
        log(
            "INFO",
            `--dry-run のため、${by}の結果にかかわらず、全件取得して計画を作ります（本番の実行では、取得を省きます）。`,
        );
        return false;
    }
    if (/^\d+$/.test(ahead) && Number(ahead) > 0) {
        log("INFO", `未プッシュのコミットがあるため、${by}の結果にかかわらず、全件取得します。`);
        return false;
    }
    if (modes.fp === "shadow" && fpRc === 10)
        log(
            "WARNING",
            "指紋は『変更あり』ですが、検知は『変更なし』でした。検知の見逃しの可能性があります（今回は取得を省きます。毎日の --full で反映されます）。",
        );
    if (modes.detect === "shadow" && detectRc === 10)
        log(
            "WARNING",
            "検知は『変更あり』ですが、指紋は『変更なし』でした。指紋の見逃しの可能性があります（今回は取得を省きます。毎日の --full で反映されます）。",
        );
    log("SUCCESS", `完了: ${by}の結果、Salesforce 組織側に変更はありませんでした（全件取得を省きました）。`);
    return true;
}
