/**
 * Windows の .cmd の扱いの判定（doc/design/rebuild-design.md 7.1）。文字を読むだけで、起動は src/io/ がする
 *
 * @packageDocumentation
 */

/** .cmd から読み取った、Node への旗と、中の JavaScript の場所 */
export type NodeShim = {
    /** .cmd に書いてある、Node への旗（sf.cmd は --no-deprecation） */
    nodeFlags: string[];
    /** 中の JavaScript の場所。.cmd のあるフォルダからの相対（区切りは \） */
    script: string;
};

/**
 * npm が作った、Node 用の起動ファイル（SET "_prog=node" と "%_prog%" 旗 "%dp0%\...\run.js" %*）なら、中身を返す。違う形なら null。
 * npm は sh などの起動ファイルも同じ形で作るので、_prog が node であることを確かめる
 */
export function parseNodeShim(content: string): NodeShim | null {
    if (!/SET "_prog=node"/i.test(content)) return null;
    const match = /"%_prog%"([^"\r\n]*)"%~?dp0%?\\([^"\r\n]+)"\s+%\*/.exec(content);
    if (!match) return null;
    const [, flags = "", script = ""] = match;
    return { nodeFlags: flags.split(/\s+/).filter(Boolean), script };
}

/**
 * cmd.exe を通すときに、渡してはいけない値か。cmd.exe では確実に打ち消せない文字と、末尾の \
 * （引用符の前の \ は引用符を打ち消し、次の引数とつながる）
 */
export function isUnsafeForCmd(value: string): boolean {
    return /[&|<>^%!"\r\n]/.test(value) || value.endsWith("\\");
}
