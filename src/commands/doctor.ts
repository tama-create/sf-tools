// sft doctor: 手元の準備と確認（sf・Java・フック・リリース管理ディレクトリ・LWC の npm install）。本体は src/core/doctor.ts
import type { Command } from "../core/command.ts";
import { runDoctor } from "../core/doctor.ts";
import { realDoctorDeps } from "../io/doctor-deps.ts";

export const doctorCommand: Command = {
    name: "doctor",
    summary: "手元の準備と確認（sf・Java・フック・リリース管理ディレクトリ・npm install）",
    options: [{ flag: "-v, --verbose", summary: "コマンドの応答をコンソールにも表示する" }],
    users: ["human"],
    exitCodes: [],
    questions: [],
    run: (args, box) => runDoctor(args, box, realDoctorDeps(box)),
};
