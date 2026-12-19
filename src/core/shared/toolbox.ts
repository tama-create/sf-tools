/**
 * 道具の箱の形（doc/design/architecture.md 7.2）: 外との出入り（コマンドの実行・ファイル・時刻・画面）を、コマンドに渡すための型。
 * 本物は src/io/toolbox.ts が作る。テストでは偽物を渡し、sf・gh・git の応答を決めて確かめる。
 * core は型だけを持つ
 *
 * @packageDocumentation
 */

/** 画面への出口。1 回の呼び出しで 1 行 */
export type Output = {
    out: (line: string) => void;
    err: (line: string) => void;
};

/** 外のコマンドを動かすときの指定（作業フォルダ・環境変数・標準入力・時間の上限・中断の合図など） */
export type RunOptions = {
    cwd?: string;
    /** 今の環境変数に重ねる。undefined は、その変数を消す */
    env?: Record<string, string | undefined>;
    /** 標準入力に渡す文字。省くと、標準入力は閉じる（入力を待って止まらない） */
    input?: string;
    /** 時間の上限（ミリ秒）。超えたら止めて、終了コード 124 */
    timeoutMs?: number;
    /** 中断の合図。中断したら止めて、終了コード 130 */
    signal?: AbortSignal;
    /** 出力が届くたびに呼ぶ（--verbose の画面への表示） */
    onChunk?: (text: string, stream: "stdout" | "stderr") => void;
    /**
     * npm のものでない .cmd（VS Code の code.cmd など）を、cmd.exe を通して起動してよい（Windows だけで意味がある: 7.1）。
     * このとき引数には、sf-tools が作った決まった値だけを渡す（利用者の入力を、そのまま渡さない）
     */
    allowCmdShell?: boolean;
};

/** 外のコマンドを動かした結果（終了コード・標準出力・標準エラー・時間切れか・中断か） */
export type RunResult = {
    /** 終了コード。時間切れは 124、中断は 130 */
    code: number;
    stdout: string;
    stderr: string;
    /** stdout と stderr を、届いた順につないだもの（ログ用） */
    output: string;
    timedOut: boolean;
    aborted: boolean;
};

/** 外のコマンドを動かす。終了コードが 0 でなくても、例外にしない。起動できないとき（見つからないなど）は例外 */
export type Runner = (command: string, args: readonly string[], options?: RunOptions) => Promise<RunResult>;

/** ファイルの読み書きの部品（テストでは偽物にする） */
export type Files = {
    readText: (path: string) => string;
    writeText: (path: string, text: string) => void;
    appendText: (path: string, text: string) => void;
    exists: (path: string) => boolean;
    makeDir: (path: string) => void;
    /** ファイルを消す。なくても、エラーにしない */
    removeFile: (path: string) => void;
    /** フォルダか */
    isDir: (path: string) => boolean;
    /** root の下のファイルを、root からの相対パス（/ 区切り・並べ替え済み）で返す。.git と node_modules の中は見ない */
    walkFiles: (root: string) => string[];
    /** そのものがリンクか（省くと、リンクはないとみなす。テスト） */
    isLink?: (path: string) => boolean;
    /** フォルダの直下の名前の一覧（ファイルもフォルダも）。フォルダがなければ空 */
    listDir: (path: string) => string[];
};

/** 時刻と待ちの部品（テストでは偽物にする） */
export type Clock = {
    now: () => Date;
    /** 指定のミリ秒、待つ（一時的な失敗のやり直しなど） */
    sleep: (ms: number) => Promise<void>;
};

/** 人の入力の部品（キー 1 つ・1 行・表示しない入力）。端末でなければ 1 行ずつ読む */
export type Input = {
    /**
     * 問いを出して、次の 1 回分の入力を返す（端末はキー 1 つ・端末でなければ 1 行）。入力が終わっていれば null。
     * Ctrl+C は、文字コード 3 の 1 文字
     */
    readKey: (prompt: string) => Promise<string | null>;
    /**
     * 選択肢への答え（Y/N/q・番号）。端末では、打った文字を出して Enter で確定する（押し間違いで、すぐ進まないように）。
     * 空の Enter は ""。Ctrl+C は文字コード 3 の 1 文字。入力が終わっていれば null
     */
    readChoice: (prompt: string) => Promise<string | null>;
    /** 問いを出して、Enter までの 1 行を返す（端末でも 1 行。前後の空白は除く）。入力が終わっていれば null */
    readLine: (prompt: string) => Promise<string | null>;
    /**
     * 表示しない入力（打った文字の代わりに * を出す。画面にもログにも出さない: architecture.md 5.5）。Enter で終わる。
     * 端末でなければ、表示を止められないので受け付けず "no-tty"。Ctrl+C は文字コード 3 の 1 文字。入力が終わっていれば null
     */
    readSecret: (prompt: string) => Promise<string | null | "no-tty">;
};

/** 外との出入りの道具の箱（環境変数・コマンドの実行・ファイル・時刻・画面・入力）。本物は src/io/toolbox.ts、テストでは偽物 */
export type Toolbox = {
    /** 環境変数の値（なければ undefined）。Actions の入力（HEAD_REF など）の受け取りに使う */
    env: (name: string) => string | undefined;
    run: Runner;
    files: Files;
    clock: Clock;
    output: Output;
    input: Input;
};
