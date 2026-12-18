// sft project create のテストの共通の準備（偽物の道具の箱・admin/ の中の Phase に渡すもの・状態ファイル）

import type { CreateCtx, CreateDeps } from "../../src/core/project/create-state.ts";
import type { Ask } from "../../src/core/shared/ai-answers.ts";
import { scopeBox } from "../../src/core/shared/scoped-box.ts";
import { type Call, fakeToolbox, result } from "./fake-toolbox.ts";

export const ADMIN = "/w/admin";
export const REPO = `${ADMIN}/force-shop`;
export const ENV = `${ADMIN}/.sf-init-shop.env`;

export type W = {
    /** 先に答える（undefined なら、下の既定の応答） */
    extra?: (c: Call) => ReturnType<typeof result> | undefined;
    repoExists?: boolean;
    created?: boolean;
    missing?: string;
    java?: string;
    ext?: string;
    auth?: number;
    branch?: string;
};

export function makeCtx(w: W, keys: string[] = [], ask: Ask = async () => "yes", env: Record<string, string> = {}) {
    const respond = (c: Call) => {
        const a = c.args.join(" ");
        const x = w.extra?.(c);
        if (x !== undefined) return x;
        if (w.missing === c.command) throw new Error("ENOENT");
        if (c.command === "java") return result({ stdout: `openjdk version "${w.java ?? "17.0.2"}"\n` });
        if (c.command === "code" && a === "--list-extensions")
            return result({ stdout: w.ext ?? "Salesforce.salesforcedx-vscode\n" });
        if (c.command === "gh") {
            if (a === "auth status") return result({ code: w.auth ?? 0 });
            if (a === "api user --jq .login") return result({ stdout: "acme\n" });
            if (a.startsWith("repo view")) return result({ code: w.repoExists || w.created ? 0 : 1 });
            if (a.startsWith("repo create")) {
                w.created = true;
                return result();
            }
            return result();
        }
        if (c.command === "git") {
            if (a.endsWith("remote get-url origin"))
                return result({ stdout: "https://github.com/acme/force-shop.git\n" });
            if (a.endsWith("symbolic-ref --short HEAD")) return result({ stdout: `${w.branch ?? "main"}\n` });
            if (a.includes("symbolic-ref -q --short HEAD")) return result({ stdout: `${w.branch ?? "main"}\n` });
            return result();
        }
        return result({ stdout: `${c.command} 1.0\n` });
    };
    const t = fakeToolbox(respond, keys, env);
    t.files.set("/tpl/README.md", "readme");
    t.files.set("/tpl/gitignore.template", "node_modules\n");
    t.files.set("/tpl/sfdx-project.json", '{"name":"__REPO_NAME__"}');
    t.files.set("/tpl/.github/workflows/wf-release.yml", "wf");
    t.files.set("/tpl/sf-tools/config/metadata.txt", "ApexClass\n");
    t.files.set("/tpl/sf-tools/config/branches.txt", "# 段階\nmain\n");
    t.files.set("/inst/gitmessage", "# msg\n");
    const keyQueue = [...keys];
    const deps: CreateDeps = {
        prompts: {
            text: async () => "quit",
            line: async () => null,
            key: async () => keyQueue.shift() ?? "quit",
            secret: async () => "quit",
            enter: async () => true,
            choose: async () => "quit",
        },
        makeTempDir: () => "/tmp/x",
        removeDir: () => {},
        platform: "linux",
        nowText: () => "2026-12-04 10:00",
        home: "/home/u",
        cwd: "/w",
        templatesDir: "/tpl",
        gitmessageFile: "/inst/gitmessage",
        doctor: {
            releaseTemplateDir: "/inst/release",
            platform: "linux",
            isExecutable: () => false,
            nodePath: "/usr/bin/node",
            makeExecutable: () => {},
        },
        openBrowser: async () => {},
        pid: 100,
        pidAlive: () => false,
        interactive: false,
        version: "0.1.0",
        restrict: () => {},
    };
    const ctx: CreateCtx = {
        admin: scopeBox(t.box, ADMIN),
        deps,
        ask,
        owner: "acme",
        project: "shop",
        adminDir: ADMIN,
        envFile: ".sf-init-shop.env",
        progressFile: ".sf-init-shop.progress",
        tierResume: true,
    };
    return { t, ctx };
}

export const stateText = `GITHUB_OWNER="acme"\nPROJECT_NAME="shop"\nREPO_NAME="force-shop"\nREPO_FULL_NAME="acme/force-shop"\nREPO_DIR="${REPO}"\n`;
