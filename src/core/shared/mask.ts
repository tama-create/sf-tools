/**
 * 秘密の値を、画面とログに出さないための伏せ字。
 * 知っている形だけを伏せる。形の分からない秘密は伏せられないので、秘密を含みうる外部コマンドの応答は、記録に書かない:
 * 毎日のコマンドのログ（core/log/log-box.ts の screenOnly）は、画面に出した行だけを書き、外部コマンドの出力は書かない。
 * それ以外の fileLoggedBox は、外部コマンドの出力を、ここの伏せ字を通して書く
 *
 * @packageDocumentation
 */

const MASK = "***masked***";
const keyBegin = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/;
const keyEnd = /-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/;

const rules: readonly [RegExp, string][] = [
    // 秘密鍵の本体（終わりの行がなければ、最後まで）
    [
        /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|$)/g,
        MASK,
    ],
    // GitHub・Slack・npm のトークン
    [/(gh[pousr]_)[A-Za-z0-9]+/g, `$1${MASK}`],
    [/github_pat_[A-Za-z0-9_]+/g, `github_pat_${MASK}`],
    [/(xox[abeoprs]-|xapp-)[A-Za-z0-9-]+/g, `$1${MASK}`],
    [/(hooks\.slack\.com\/services\/)[A-Za-z0-9/_-]+/g, `$1${MASK}`],
    [/npm_[A-Za-z0-9]{20,}/g, `npm_${MASK}`],
    // Salesforce のアクセストークン（組織の ID + ! + 本体）と、認証の URL（更新トークンを含む）
    [/(00D[A-Za-z0-9]{12,15}!)[A-Za-z0-9._]+/g, `$1${MASK}`],
    [/force:\/\/[^\s"']+/g, `force://${MASK}`],
    // JSON の中の、秘密を入れる名前の値
    [
        /("(?:accessToken|refreshToken|access_token|refresh_token|clientSecret|client_secret|sfdxAuthUrl|password)"\s*:\s*")[^"]+/g,
        `$1${MASK}`,
    ],
    // HTTP の認証の見出し・URL の中の認証情報
    [/(authorization\s*:\s*(?:basic|bearer|token)\s+)[^\s"']+/gi, `$1${MASK}`],
    // 長さの上限は、記号の多い長い文で時間がかからないようにするため
    [/\b([a-z][a-z0-9+.-]{0,30}:\/\/)(?!\*\*\*)[^/\s"'@]{1,1000}@/gi, `$1${MASK}@`],
];

/** JWT の 1 つ目と 2 つ目の区切りの、eyJ から後ろの最小の長さ（eyJ + 8 文字） */
const JWT_PART = 11;

/**
 * JWT になりうる文字の並び（英数字・_・-・.）の 1 つを、. で分けて調べる。「…eyJ…」「eyJ…」「何か」と続く所を伏せる。
 * 直前に英数字や _ - が続いていても（URL の %3D の直後など）、1 つ目の区切りの最初の eyJ から後ろを伏せる。
 * 正規表現の 1 回の照合で調べないのは、長い並びで、時間が長さの 2 乗になったり、例外（呼び出しの積み過ぎ）で落ちたりするため
 */
function maskJwtRun(run: string): string {
    if (!run.includes(".eyJ")) return run;
    const parts = run.split(".");
    const out: string[] = [];
    for (let i = 0; i < parts.length; i += 1) {
        const head = parts[i] ?? "";
        const at = head.indexOf("eyJ");
        const body = parts[i + 1] ?? "";
        const signature = parts[i + 2] ?? "";
        if (
            at >= 0 &&
            head.length - at >= JWT_PART &&
            body.startsWith("eyJ") &&
            body.length >= JWT_PART &&
            signature !== ""
        ) {
            out.push(head.slice(0, at) + MASK);
            i += 2;
        } else {
            out.push(head);
        }
    }
    return out.join(".");
}

/** 知っている形の秘密（Token・認証 URL・鍵など）を伏せ字にして返す */
export function maskSecrets(text: string): string {
    const masked = rules.reduce((t, [pattern, replacement]) => t.replace(pattern, replacement), text);
    return masked.replace(/[A-Za-z0-9_.-]+/g, maskJwtRun);
}

/** 終わりの行が来ないまま、秘密鍵の本体として伏せ続ける行数の上限（RSA 4096 の鍵でも、約 50 行・16384 でも約 200 行。これを超えたら、鍵ではないとみなして、通常の出力に戻す） */
const KEY_BODY_LIMIT = 500;

/**
 * 1 行ずつ出すときの伏せ字。何行にもわたる秘密鍵は、終わりの行まで出さない（null = この行は出さない）。
 * 終わりの行が来ないまま KEY_BODY_LIMIT 行を超えたら、伏せるのをやめて、通常の出力に戻す（以後の出力を、すべて失わないため。
 * それまでの本体は、伏せ終わっている。**上限を超えた分は、伏せられない**（想定する鍵は、上限の半分以下に収まる）
 */
export function createLineMasker(): (line: string) => string | null {
    let insideKey = false;
    let hidden = 0;
    return (line) => {
        if (insideKey) {
            hidden += 1;
            if (hidden <= KEY_BODY_LIMIT) {
                insideKey = !keyEnd.test(line);
                return null;
            }
            insideKey = false;
        }
        insideKey = keyBegin.test(line) && !keyEnd.test(line);
        hidden = 0;
        return maskSecrets(line);
    };
}

/** 伏せる対象の秘密が、まだ残っているか（maskSecrets を通して、文が変わるか。すでに伏せた文は false） */
export function hasSecret(text: string): boolean {
    return maskSecrets(text) !== text;
}
