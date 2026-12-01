// 今いる場所から上へ、sf-tools の版を固定したプロジェクトを探して、事実を集める（doc/rebuild-design.md 4.2）。
// 版を固定したプロジェクト = sf-tools/package.json の依存に @tama-create/sf-tools がある。
// 今のシェル版の force-* は sf-tools/ に package.json がないので、固定なしになる
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { PACKAGE_NAME, type PinFacts } from "../core/delegate.ts";

type Manifest = {
  version?: unknown;
  dependencies?: Record<string, unknown>;
  devDependencies?: Record<string, unknown>;
  packages?: Record<string, { version?: unknown } | undefined>;
};

/** ファイルがなければ null。読めるのに JSON でないときは例外（黙って自分の版で動かさない） */
function readJson(path: string): Manifest | null {
  if (!existsSync(path)) return null;
  try {
    return (JSON.parse(readFileSync(path, "utf8")) ?? {}) as Manifest;
  } catch {
    throw new Error(`JSON として読めません: ${path}`);
  }
}

const text = (value: unknown) => (typeof value === "string" ? value : null);

function factsIn(folder: string, wanted: string): PinFacts {
  const lock = readJson(join(folder, "package-lock.json"));
  const installedFolder = join(folder, "node_modules", ...PACKAGE_NAME.split("/"));
  const entry = join(installedFolder, "bin", "sft.js");
  return {
    folder,
    wanted,
    locked: text(lock?.packages?.[`node_modules/${PACKAGE_NAME}`]?.version),
    installed: text(readJson(join(installedFolder, "package.json"))?.version),
    entry: existsSync(entry) ? realpathSync(entry) : null,
  };
}

export function findPinnedProject(start: string): PinFacts | null {
  let current = start;
  for (;;) {
    const folder = join(current, "sf-tools");
    const manifest = readJson(join(folder, "package.json"));
    const wanted = text(manifest?.dependencies?.[PACKAGE_NAME] ?? manifest?.devDependencies?.[PACKAGE_NAME]);
    if (wanted !== null) return factsIn(folder, wanted);
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}
