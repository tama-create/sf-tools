// 全体の sft が、自分で動くか、プロジェクトの中の版へ渡すかの判定（doc/rebuild-design.md 4.2）。
// 事実（ファイルの中身）は src/io/pinned-project.ts が集め、ここは判定だけをする。
// 決まり: 版を固定したプロジェクトの中では、固定した版と違う版のまま動くことはない

export const PACKAGE_NAME = "@tama-create/sf-tools";

/** 版を固定したプロジェクトで見つけた事実 */
export type PinFacts = {
  /** sf-tools/ のフォルダ */
  folder: string;
  /** sf-tools/package.json に書かれた指定 */
  wanted: string;
  /** sf-tools/package-lock.json の版。読めない・書かれていないときは null */
  locked: string | null;
  /** 入っている版。入っていないときは null */
  installed: string | null;
  /** 入っている版の入口。ファイルがないときは null */
  entry: string | null;
};

export type Plan =
  /** 固定がない場所: 自分で動く */
  | { kind: "self" }
  | { kind: "delegate"; entry: string }
  /** 固定した版が入っていない・違う: npm ci でそろえる */
  | { kind: "install"; folder: string; locked: string; installed: string | null }
  /** 固定の書き方が壊れている: 止まる（自分の版で動かない） */
  | { kind: "broken"; reason: string };

const exactVersion = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

export function decidePlan(facts: PinFacts | null): Plan {
  if (!facts) return { kind: "self" };
  const { folder, wanted, locked, installed, entry } = facts;
  if (locked === null) return { kind: "broken", reason: `${folder} の package-lock.json に、${PACKAGE_NAME} の版がありません` };
  if (exactVersion.test(wanted) && wanted !== locked) {
    return { kind: "broken", reason: `${folder} の package.json（${wanted}）と package-lock.json（${locked}）の版が違います` };
  }
  if (installed !== locked || entry === null) return { kind: "install", folder, locked, installed };
  return { kind: "delegate", entry };
}
