/**
 * 全体の sft が、自分で動くか、プロジェクトの中の版へ渡すかの判定（doc/design/architecture.md 4.2）。
 * 事実（ファイルの中身）は src/io/pinned-project.ts が集め、ここは判定だけをする。
 * 決まり: 版を固定したプロジェクトの中では、固定した版と違う版のまま動くことはない（例外は project upgrade --rollback だけ: launch.ts）。
 * 少しでも固定の書き方がおかしいときは、自分の版で動かずに止まる
 *
 * @packageDocumentation
 */

/** sft の npm のパッケージ名 */
export const PACKAGE_NAME = "@tama-create/sf-tools";
/** 受け入れる入手元（package-lock.json の resolved は、この後ろに sf-tools-版.tgz を付けた形だけ） */
export const REGISTRY_PREFIX = `https://registry.npmjs.org/${PACKAGE_NAME}/-/`;

/** sf-tools/package.json の、依存の欄に書かれていた 1 件 */
export type Declared = { section: string; value: unknown };

/** 版を固定したプロジェクトで見つけた事実 */
export type PinFacts = {
    /** sf-tools/ のフォルダ */
    folder: string;
    /** sf-tools/package.json の依存の欄の指定（1 件以上） */
    declared: readonly Declared[];
    /** sf-tools/package-lock.json の中の記録。ないときは null */
    lock: { version: unknown; resolved: unknown; integrity: unknown } | null;
    /** 入っているパッケージの package.json。入っていないときは null */
    installed: { name: unknown; version: unknown } | null;
    /** npm が入れ終えたときに書く node_modules/.package-lock.json の版。書かれていないときは null */
    completed: string | null;
    /** 入っている版の入口。ファイルがないときは null */
    entry: string | null;
};

/** 起動の計画: 自分で動く・中の版へ渡す・npm ci でそろえる・固定が壊れていて止まる */
export type Plan =
    /** 固定がない場所: 自分で動く */
    | { kind: "self" }
    | { kind: "delegate"; folder: string; entry: string }
    /** 固定した版が入っていない・違う・入れ終えていない: npm ci でそろえる */
    | { kind: "install"; folder: string; locked: string; installed: string | null }
    /** 固定の書き方が壊れている: 止まる（自分の版で動かない） */
    | { kind: "broken"; reason: string };

const exactVersion = /^\d+\.\d+\.\d+(-[0-9A-Za-z]+([.-][0-9A-Za-z]+)*)?$/;
const allowedSections = ["dependencies", "devDependencies"];

/** 固定の事実（ファイルの中身）から、起動の計画を決める。判定だけで、外とは話さない */
export function decidePlan(facts: PinFacts | null): Plan {
    if (!facts) return { kind: "self" };
    const { folder, declared, lock, installed, completed, entry } = facts;
    const broken = (reason: string): Plan => ({ kind: "broken", reason: `${folder}: ${reason}` });

    const values = new Set<string>();
    for (const { section, value } of declared) {
        if (!allowedSections.includes(section))
            return broken(`${PACKAGE_NAME} は、dependencies に書きます（${section} には書けません）`);
        if (typeof value !== "string" || !exactVersion.test(value)) {
            return broken(`package.json の ${PACKAGE_NAME} の版は、1.2.3 の形で固定します（${JSON.stringify(value)}）`);
        }
        values.add(value);
    }
    const [wanted, ...others] = [...values];
    if (wanted === undefined || others.length > 0)
        return broken(`package.json の ${PACKAGE_NAME} の版が、1 つに決まりません`);

    if (!lock || typeof lock.version !== "string")
        return broken(`package-lock.json に、${PACKAGE_NAME} の版がありません`);
    const locked = lock.version;
    if (wanted !== locked) return broken(`package.json（${wanted}）と package-lock.json（${locked}）の版が違います`);
    if (lock.resolved !== `${REGISTRY_PREFIX}sf-tools-${locked}.tgz`) {
        return broken(
            `package-lock.json の入手元が、npm の公式の置き場ではありません（${JSON.stringify(lock.resolved)}）`,
        );
    }
    if (typeof lock.integrity !== "string" || lock.integrity === "")
        return broken("package-lock.json に、中身の確認の値（integrity）がありません");

    if (installed && installed.name !== PACKAGE_NAME) {
        return broken(`入っているパッケージの名前が違います（${JSON.stringify(installed.name)}）`);
    }
    const version = typeof installed?.version === "string" ? installed.version : null;
    if (version !== locked || completed !== locked || entry === null) {
        return { kind: "install", folder, locked, installed: version };
    }
    return { kind: "delegate", folder, entry };
}
