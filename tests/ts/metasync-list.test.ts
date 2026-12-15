// lib/metasync.js list のテスト（sf と Salesforce は偽物。SOAP は手元の 127.0.0.1 のサーバー）
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../../lib/metasync.js", import.meta.url));
const ME = "005000000000001AAA";

const row = (type: string, name: string) =>
    `<result><createdById>${ME}</createdById><createdDate>2026-12-02T00:00:00.000Z</createdDate><fullName>${name}</fullName><lastModifiedById>${ME}</lastModifiedById><lastModifiedDate>2026-12-03T00:00:00.000Z</lastModifiedDate><type>${type}</type></result>`;

for (const userinfo of [true, false])
    test(`list（${userinfo ? "userinfo" : "getUserInfo"}）: ユーザー ID と一覧（フォルダ型を含む）を書き、使えない種類は分ける。トークンは出さない`, async () => {
        const server = createServer((req, res) => {
            let body = "";
            req.on("data", (d) => {
                body += d;
            });
            req.on("end", () => {
                if (req.url === "/services/oauth2/userinfo") {
                    if (!userinfo) res.statusCode = 403;
                    return res.end(userinfo ? JSON.stringify({ user_id: ME, preferred_username: "me@x" }) : "no");
                }
                if (req.url?.startsWith("/services/Soap/u/"))
                    return res.end(`<result><userId>${ME}</userId><userName>me@x</userName></result>`);
                const queries = [
                    ...body.matchAll(/<met:queries>(?:<met:folder>([^<]*)<\/met:folder>)?<met:type>([^<]*)</g),
                ];
                if (queries.some((q) => q[2] === "Nope")) {
                    res.statusCode = 500;
                    return res.end("<faultstring>sf:INVALID_TYPE: Nope</faultstring>");
                }
                const rows = queries.map(([, folder, type]) => {
                    if (type === "ReportFolder") return row(type, "F1");
                    if (type === "Report") return row(type, `${folder}/R`);
                    return row(type as string, `${type}1`);
                });
                res.end(`<listMetadataResponse>${rows.join("")}</listMetadataResponse>`);
            });
        });
        await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
        const dir = mkdtempSync(join(tmpdir(), "sf-list-test-"));
        try {
            const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
            const sf = join(dir, "sf.js");
            writeFileSync(
                sf,
                `console.log(JSON.stringify({status:0,result:{accessToken:"SECRET-TOKEN",instanceUrl:${JSON.stringify(url)}}}))`,
            );
            writeFileSync(join(dir, "types.txt"), "ApexClass\nNope\nReport\n");
            const out = join(dir, "list.json");
            const run = await new Promise<{ code: number; text: string }>((done) =>
                execFile(
                    process.execPath,
                    [script, "list", "--org", "x", "--types-file", join(dir, "types.txt"), "--repo", dir, "--out", out],
                    { env: { ...process.env, SF_METASYNC_SF: `"${process.execPath}" "${sf}"` } },
                    (error, stdout, stderr) => done({ code: error ? 1 : 0, text: stdout + stderr }),
                ),
            );
            assert.equal(run.code, 0, run.text);
            assert.doesNotMatch(run.text, /SECRET-TOKEN/);
            const json = JSON.parse(readFileSync(out, "utf8"));
            assert.equal(json.userId, ME);
            assert.equal(json.userName, "me@x");
            assert.deepEqual(json.unavailable, ["Nope"]);
            assert.deepEqual(json.failed, []);
            assert.deepEqual(json.entries.map((e: { fullName: string }) => e.fullName).sort(), [
                "ApexClass1",
                "F1/R",
                "unfiled$public/R",
            ]);
            assert.equal(json.entries[0].by, ME);
        } finally {
            server.close();
            rmSync(dir, { recursive: true, force: true });
        }
    });
