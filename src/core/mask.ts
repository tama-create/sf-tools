// 秘密の値を、画面とログに出さないための伏せ字（今の lib/common.sh の _mask_secrets を引き継ぎ、広げたもの）。
// 知っている形だけを伏せる。形の分からない秘密は伏せられないので、秘密を含む応答は、ログに出さない指定（logOutput: false）を使う

const MASK = "***masked***";
const keyBegin = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/;
const keyEnd = /-----END [A-Z0-9 ]*PRIVATE KEY-----/;

const rules: readonly [RegExp, string][] = [
  // 秘密鍵の本体（終わりの行がなければ、最後まで）
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g, MASK],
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
  // HTTP の認証の見出し・URL の中の認証情報・JWT
  [/(authorization\s*:\s*(?:basic|bearer|token)\s+)[^\s"']+/gi, `$1${MASK}`],
  // 長さの上限は、記号の多い長い文で時間がかからないようにするため
  [/\b([a-z][a-z0-9+.-]{0,30}:\/\/)(?!\*\*\*)[^/\s"'@]{1,1000}@/gi, `$1${MASK}@`],
  // JWT。直前に英数字や _ - が続いていても（URL の %3D の直後など）、その並びの最初の eyJ から伏せる。
  // 並びの途中から探し直さないので、長い文でも、時間は長さに比例する
  [/(?<![A-Za-z0-9_-])((?:(?!eyJ)[A-Za-z0-9_-])*)eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+/g, `$1${MASK}`],
];

export function maskSecrets(text: string): string {
  return rules.reduce((t, [pattern, replacement]) => t.replace(pattern, replacement), text);
}

/** 1 行ずつ出すときの伏せ字。何行にもわたる秘密鍵は、終わりの行まで出さない（null = この行は出さない） */
export function createLineMasker(): (line: string) => string | null {
  let insideKey = false;
  return (line) => {
    if (insideKey) {
      insideKey = !keyEnd.test(line);
      return null;
    }
    insideKey = keyBegin.test(line) && !keyEnd.test(line);
    return maskSecrets(line);
  };
}
