// 秘密の値を、画面とログに出さないための伏せ字（今の lib/common.sh の _mask_secrets を引き継ぐ）。
// 今の GitHub・Slack のトークンに加えて、Salesforce のアクセストークンも伏せる

const rules: readonly [RegExp, string][] = [
  [/(gh[pousr]_)[A-Za-z0-9]+/g, "$1***masked***"],
  [/github_pat_[A-Za-z0-9_]+/g, "github_pat_***masked***"],
  [/(xox[abprs]-)[A-Za-z0-9-]+/g, "$1***masked***"],
  // Salesforce のアクセストークン（組織の ID + ! + 本体）
  [/(00D[A-Za-z0-9]{12,15}!)[A-Za-z0-9._]+/g, "$1***masked***"],
];

export function maskSecrets(text: string): string {
  return rules.reduce((t, [pattern, replacement]) => t.replace(pattern, replacement), text);
}
