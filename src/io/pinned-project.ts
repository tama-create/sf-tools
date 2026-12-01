// 今いる場所の Git の作業ツリーの中で、sf-tools の版を固定したプロジェクトを探して、事実を集める（doc/rebuild-design.md 4.2）。
// 版を固定したプロジェクト = sf-tools/package.json の依存の欄に @tama-create/sf-tools がある。
// 探すのは、今いる場所から、作業ツリーの一番上（.git のある所）まで。それより上は見ない
//   （上の階層に置かれたファイルを、確認なしで実行しないため。Git の中でなければ、固定なし）。
// 今のシェル版の force-* は sf-tools/ に package.json がないので、固定なしになる
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { type Declared, PACKAGE_NAME, type PinFacts } from "../core/delegate.ts";

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);

/** ファイルがなければ null。あるのに JSON のオブジェクトでないときは例外（黙って自分の版で動かさない） */
function readJson(path: string): Json | null {
  if (!existsSync(path)) return null;
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new Error(`JSON として読めません: ${path}`);
  }
  if (!isObject(value)) throw new Error(`JSON の形が違います: ${path}`);
  return value;
}

const sections = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];

function declaredIn(manifest: Json | null): Declared[] {
  return sections.flatMap((section) => {
    const list = manifest?.[section];
    return isObject(list) && Object.hasOwn(list, PACKAGE_NAME) ? [{ section, value: list[PACKAGE_NAME] }] : [];
  });
}

function lockEntry(lock: Json | null): Json | null {
  const packages = lock?.packages;
  const found = isObject(packages) ? packages[`node_modules/${PACKAGE_NAME}`] : undefined;
  return isObject(found) ? found : null;
}

function factsIn(folder: string, declared: Declared[]): PinFacts {
  const locked = lockEntry(readJson(join(folder, "package-lock.json")));
  const installedFolder = join(folder, "node_modules", ...PACKAGE_NAME.split("/"));
  const installed = readJson(join(installedFolder, "package.json"));
  const completed = lockEntry(readJson(join(folder, "node_modules", ".package-lock.json")))?.version;
  const entry = join(installedFolder, "bin", "sft.js");
  return {
    folder,
    declared,
    lock: locked && { version: locked.version, resolved: locked.resolved, integrity: locked.integrity },
    installed: installed && { name: installed.name, version: installed.version },
    completed: typeof completed === "string" ? completed : null,
    entry: existsSync(entry) ? realpathSync(entry) : null,
  };
}

/** .git（フォルダか、worktree のファイル）がある、いちばん近い上のフォルダ。なければ null */
function workTreeTop(start: string): string | null {
  for (let current = start; ; current = dirname(current)) {
    if (existsSync(join(current, ".git"))) return current;
    if (dirname(current) === current) return null;
  }
}

export function findPinnedProject(start: string): PinFacts | null {
  const top = workTreeTop(start);
  if (top === null) return null;
  for (let current = start; ; current = dirname(current)) {
    const folder = join(current, "sf-tools");
    const declared = declaredIn(readJson(join(folder, "package.json")));
    if (declared.length > 0) return factsIn(folder, declared);
    if (current === top) return null;
  }
}
