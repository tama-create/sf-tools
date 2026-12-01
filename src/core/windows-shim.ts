// Windows の .cmd の扱いの判定（doc/rebuild-design.md 7.1）。文字を読むだけで、起動は src/io/ がする

export type NodeShim = {
  /** .cmd に書いてある、Node への旗（sf.cmd は --no-deprecation） */
  nodeFlags: string[];
  /** 中の JavaScript の場所。.cmd のあるフォルダからの相対（区切りは \） */
  script: string;
};

/** npm が作った起動ファイル（"%_prog%" 旗 "%dp0%\...\run.js" %*）なら、中身を返す。違う形なら null */
export function parseNodeShim(content: string): NodeShim | null {
  const match = /"%_prog%"([^"\r\n]*)"%~?dp0%?\\([^"\r\n]+)"\s+%\*/.exec(content);
  if (!match) return null;
  const [, flags = "", script = ""] = match;
  return { nodeFlags: flags.split(/\s+/).filter(Boolean), script };
}

/** cmd.exe を通すときに、渡してはいけない文字を含むか（cmd.exe では、確実には打ち消せない） */
export function isUnsafeForCmd(value: string): boolean {
  return /[&|<>^%!"\r\n]/.test(value);
}
