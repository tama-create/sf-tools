/**
 * リリースの仕組みの確認用サンプル（パターン別のコンポーネント）。lib/verify-samples.sh の移し先。
 * sft project verify --components が、develop の組織に、リリースして、削除する。名前は、すべて SfToolsE2eHello 系（誰も使わない）。
 * 目的は「種類ごとに書き方（ターゲットファイルの書式・パス・メンバー名）が違っても、リリースの仕組みが動く」ことの確認。
 *   段階 1（先に削除する）: ApexClass（SfToolsE2eHello・SfToolsE2eHelloTest・SfToolsE2eHelloTriggerTest）・ApexTrigger・LWC（バンドル。
 *     [files] に .js）・Aura（[members]。LWC と名前空間が同じため別名）・Flow（Draft）・PermissionSet・Layout（名前に空白・ハイフン）・
 *     EmailTemplate（フォルダ付き・名前に $）・CustomLabels（1 ファイルに複数のメンバー）
 *   段階 2（段階 1 のあとで削除する）: CustomObject（SfToolsE2eHello__c）・CustomField（Note__c）
 * 含めるもの（options）:
 *   objects: オブジェクト系（トリガーとそのテスト・Layout・オブジェクト・項目）。削除したオブジェクトの名前は 15 日間予約されるため、
 *     通しでは --with-objects のときだけ。検証のみは常に含める。Layout は削除対象にせず、オブジェクトの削除に任せる（最後の 1 つは消せない）
 *   flow: Flow。API で削除できない場合があるため、検証のみと --cleanup（リポジトリのファイルの削除）だけ。削除対象には含めない
 *   labels: CustomLabels。develop に、サンプル以外のラベルを含む labels のファイルがあれば含めない（上書きして消さないため）
 *
 * @packageDocumentation
 */
import { APEX_META, HELLO_SET, VERIFY_APEX_HELLO, VERIFY_APEX_HELLO_TEST, type VerifySet } from "./verify-gh.ts";

/** サンプルの基本の名前（Hello World と同じ） */
export const SAMPLE_NAME = VERIFY_APEX_HELLO;
/** サンプルのカスタムオブジェクトの名前 */
export const SAMPLE_OBJ = "SfToolsE2eHello__c";
const LWC = "sfToolsE2eHello";
const AURA = "SfToolsE2eHelloAura";
const B = "force-app/main/default";
const API = "64.0";
/** サンプルのカスタムラベルのファイルのパス */
export const SAMPLE_LABELS_PATH = `${B}/labels/CustomLabels.labels-meta.xml`;
const TRIGGER = "SfToolsE2eHelloTrigger";
const TRIGGER_TEST = "SfToolsE2eHelloTriggerTest";
const LAYOUT = `${SAMPLE_OBJ}-${SAMPLE_NAME} Layout`;
const HEAD = '<?xml version="1.0" encoding="UTF-8"?>';

/** サンプルに含めるもの（オブジェクト・フロー・ラベル） */
export type SampleOptions = { objects: boolean; flow: boolean; labels: boolean };

/** labels のファイルが、サンプル自身のもの（サンプルのラベルだけ。前回の検証の残り）か */
export function labelsFileIsOurs(body: string): boolean {
    const n = (body.match(/<fullName>/g) ?? []).length; // 行ではなく、出現の数（1 行の XML でも数え違えない）
    return n === 1 && body.includes(`<fullName>${SAMPLE_NAME}</fullName>`);
}

const lines = (...l: string[]) => `${l.join("\n")}\n`;
const xml = (...l: string[]) => lines(HEAD, ...l);

/** パスに対応する本文（上から順に、最初に一致したもの） */
function content(p: string): string | null {
    const table: [(p: string) => boolean, () => string][] = [
        [
            (x) => x.endsWith(`/classes/${SAMPLE_NAME}.cls`) || x.endsWith(`/classes/${VERIFY_APEX_HELLO_TEST}.cls`),
            () => HELLO_SET.content(p) ?? "",
        ],
        [
            (x) => x.endsWith(`/classes/${TRIGGER_TEST}.cls`),
            () =>
                lines(
                    "@isTest",
                    `private class ${TRIGGER_TEST} {`,
                    "    @isTest",
                    "    static void triggerSetsNote() {",
                    `        ${SAMPLE_OBJ} r = new ${SAMPLE_OBJ}();`,
                    "        insert r;",
                    `        r = [SELECT Note__c FROM ${SAMPLE_OBJ} WHERE Id = :r.Id];`,
                    "        System.assertEquals('hello', r.Note__c);",
                    "    }",
                    "}",
                ),
        ],
        [(x) => x.endsWith(".cls-meta.xml"), () => APEX_META],
        [
            (x) => x.endsWith(`/triggers/${TRIGGER}.trigger`),
            () =>
                lines(
                    `trigger ${TRIGGER} on ${SAMPLE_OBJ} (before insert) {`,
                    `    for (${SAMPLE_OBJ} r : Trigger.new) {`,
                    "        if (r.Note__c == null) { r.Note__c = 'hello'; }",
                    "    }",
                    "}",
                ),
        ],
        [
            (x) => x.endsWith(".trigger-meta.xml"),
            () =>
                xml(
                    '<ApexTrigger xmlns="http://soap.sforce.com/2006/04/metadata">',
                    `    <apiVersion>${API}</apiVersion>`,
                    "    <status>Active</status>",
                    "</ApexTrigger>",
                ),
        ],
        [
            (x) => x.endsWith(`/lwc/${LWC}/${LWC}.html`),
            () => lines("<template>", "    <p>Hello, World!</p>", "</template>"),
        ],
        [
            (x) => x.endsWith(`/lwc/${LWC}/${LWC}.js`),
            // 「from」を式にするのは、読み込みの検査（tests/ts/boundary.test.ts）が、文字列の中の import を読み込みと取り違えないため
            () =>
                lines(
                    `import { LightningElement } ${"from"} 'lwc';`,
                    "export default class SfToolsE2eHello extends LightningElement {}",
                ),
        ],
        [
            (x) => x.endsWith(`/lwc/${LWC}/${LWC}.js-meta.xml`),
            () =>
                xml(
                    '<LightningComponentBundle xmlns="http://soap.sforce.com/2006/04/metadata">',
                    `    <apiVersion>${API}</apiVersion>`,
                    "    <isExposed>false</isExposed>",
                    "</LightningComponentBundle>",
                ),
        ],
        [
            (x) => x.endsWith(`/aura/${AURA}/${AURA}.cmp`),
            () => lines("<aura:component>", "    <p>Hello, World!</p>", "</aura:component>"),
        ],
        [
            (x) => x.endsWith(`/aura/${AURA}/${AURA}.cmp-meta.xml`),
            () =>
                xml(
                    '<AuraDefinitionBundle xmlns="http://soap.sforce.com/2006/04/metadata">',
                    `    <apiVersion>${API}</apiVersion>`,
                    "    <description>SfToolsE2eHello</description>",
                    "</AuraDefinitionBundle>",
                ),
        ],
        [
            (x) => x.endsWith(`/flows/${SAMPLE_NAME}.flow-meta.xml`),
            () =>
                xml(
                    '<Flow xmlns="http://soap.sforce.com/2006/04/metadata">',
                    `    <apiVersion>${API}</apiVersion>`,
                    `    <label>${SAMPLE_NAME}</label>`,
                    "    <processType>AutoLaunchedFlow</processType>",
                    "    <start>",
                    "        <locationX>50</locationX>",
                    "        <locationY>0</locationY>",
                    "    </start>",
                    "    <status>Draft</status>",
                    "</Flow>",
                ),
        ],
        [
            (x) => x.endsWith(`/permissionsets/${SAMPLE_NAME}.permissionset-meta.xml`),
            () =>
                xml(
                    '<PermissionSet xmlns="http://soap.sforce.com/2006/04/metadata">',
                    "    <hasActivationRequired>false</hasActivationRequired>",
                    `    <label>${SAMPLE_NAME}</label>`,
                    "</PermissionSet>",
                ),
        ],
        [
            (x) => x.endsWith(`/layouts/${LAYOUT}.layout-meta.xml`),
            () =>
                xml(
                    '<Layout xmlns="http://soap.sforce.com/2006/04/metadata">',
                    "    <layoutSections>",
                    "        <customLabel>false</customLabel>",
                    "        <detailHeading>false</detailHeading>",
                    "        <editHeading>true</editHeading>",
                    "        <label>Information</label>",
                    "        <layoutColumns>",
                    "            <layoutItems>",
                    "                <behavior>Required</behavior>",
                    "                <field>Name</field>",
                    "            </layoutItems>",
                    "        </layoutColumns>",
                    "        <style>OneColumn</style>",
                    "    </layoutSections>",
                    "</Layout>",
                ),
        ],
        [(x) => x.endsWith(`/email/unfiled$public/${SAMPLE_NAME}.email`), () => lines("Hello, World!")],
        [
            (x) => x.endsWith(`/email/unfiled$public/${SAMPLE_NAME}.email-meta.xml`),
            () =>
                xml(
                    '<EmailTemplate xmlns="http://soap.sforce.com/2006/04/metadata">',
                    "    <available>true</available>",
                    `    <description>${SAMPLE_NAME}</description>`,
                    "    <encodingKey>UTF-8</encodingKey>",
                    `    <name>${SAMPLE_NAME}</name>`,
                    "    <style>none</style>",
                    `    <subject>${SAMPLE_NAME}</subject>`,
                    "    <type>text</type>",
                    "    <uiType>Aloha</uiType>",
                    "</EmailTemplate>",
                ),
        ],
        [
            (x) => x === SAMPLE_LABELS_PATH,
            () =>
                xml(
                    '<CustomLabels xmlns="http://soap.sforce.com/2006/04/metadata">',
                    "    <labels>",
                    `        <fullName>${SAMPLE_NAME}</fullName>`,
                    "        <language>en_US</language>",
                    "        <protected>false</protected>",
                    "        <shortDescription>SfToolsE2eHello</shortDescription>",
                    "        <value>Hello, World!</value>",
                    "    </labels>",
                    "</CustomLabels>",
                ),
        ],
        [
            (x) => x.endsWith(`/objects/${SAMPLE_OBJ}/${SAMPLE_OBJ}.object-meta.xml`),
            () =>
                xml(
                    '<CustomObject xmlns="http://soap.sforce.com/2006/04/metadata">',
                    "    <deploymentStatus>Deployed</deploymentStatus>",
                    "    <label>SfToolsE2eHello</label>",
                    "    <nameField>",
                    "        <label>Name</label>",
                    "        <type>Text</type>",
                    "    </nameField>",
                    "    <pluralLabel>SfToolsE2eHellos</pluralLabel>",
                    "    <sharingModel>ReadWrite</sharingModel>",
                    "</CustomObject>",
                ),
        ],
        [
            (x) => x.endsWith(`/objects/${SAMPLE_OBJ}/fields/Note__c.field-meta.xml`),
            () =>
                xml(
                    '<CustomField xmlns="http://soap.sforce.com/2006/04/metadata">',
                    "    <fullName>Note__c</fullName>",
                    "    <label>Note</label>",
                    "    <length>80</length>",
                    "    <required>false</required>",
                    "    <type>Text</type>",
                    "    <unique>false</unique>",
                    "</CustomField>",
                ),
        ],
    ];
    for (const [match, body] of table) if (match(p)) return body();
    return null;
}

/** パターン別のサンプル */
export function sampleSet(o: SampleOptions): VerifySet {
    return {
        marker: SAMPLE_NAME,
        paths: (stage) => {
            const out: string[] = [];
            if (stage === "stage1" || stage === "all") {
                out.push(
                    `${B}/classes/${SAMPLE_NAME}.cls`,
                    `${B}/classes/${SAMPLE_NAME}.cls-meta.xml`,
                    `${B}/classes/${VERIFY_APEX_HELLO_TEST}.cls`,
                    `${B}/classes/${VERIFY_APEX_HELLO_TEST}.cls-meta.xml`,
                    `${B}/lwc/${LWC}/${LWC}.html`,
                    `${B}/lwc/${LWC}/${LWC}.js`,
                    `${B}/lwc/${LWC}/${LWC}.js-meta.xml`,
                    `${B}/aura/${AURA}/${AURA}.cmp`,
                    `${B}/aura/${AURA}/${AURA}.cmp-meta.xml`,
                    `${B}/permissionsets/${SAMPLE_NAME}.permissionset-meta.xml`,
                    `${B}/email/unfiled$public/${SAMPLE_NAME}.email`,
                    `${B}/email/unfiled$public/${SAMPLE_NAME}.email-meta.xml`,
                );
                if (o.flow) out.push(`${B}/flows/${SAMPLE_NAME}.flow-meta.xml`);
                if (o.objects)
                    out.push(
                        `${B}/classes/${TRIGGER_TEST}.cls`,
                        `${B}/classes/${TRIGGER_TEST}.cls-meta.xml`,
                        `${B}/triggers/${TRIGGER}.trigger`,
                        `${B}/triggers/${TRIGGER}.trigger-meta.xml`,
                        `${B}/layouts/${LAYOUT}.layout-meta.xml`,
                    );
                if (o.labels) out.push(SAMPLE_LABELS_PATH);
            }
            if (o.objects && (stage === "stage2" || stage === "all"))
                out.push(
                    `${B}/objects/${SAMPLE_OBJ}/${SAMPLE_OBJ}.object-meta.xml`,
                    `${B}/objects/${SAMPLE_OBJ}/fields/Note__c.field-meta.xml`,
                );
            return out;
        },
        content,
        deployTarget: () => {
            const f = [`${B}/classes/${SAMPLE_NAME}.cls`, `${B}/classes/${VERIFY_APEX_HELLO_TEST}.cls`];
            if (o.objects) f.push(`${B}/classes/${TRIGGER_TEST}.cls`, `${B}/triggers/${TRIGGER}.trigger`);
            f.push(`${B}/lwc/${LWC}/${LWC}.js`);
            if (o.flow) f.push(`${B}/flows/${SAMPLE_NAME}.flow-meta.xml`);
            f.push(
                `${B}/permissionsets/${SAMPLE_NAME}.permissionset-meta.xml`,
                `${B}/email/unfiled$public/${SAMPLE_NAME}.email`,
            );
            const m = [`AuraDefinitionBundle:${AURA}`];
            if (o.objects)
                m.push(`CustomObject:${SAMPLE_OBJ}`, `CustomField:${SAMPLE_OBJ}.Note__c`, `Layout:${LAYOUT}`);
            if (o.labels) m.push(`CustomLabel:${SAMPLE_NAME}`);
            return lines("[files]", ...f, "", "[members]", ...m);
        },
        removeTarget: (stage) => {
            const m: string[] = [];
            if (stage === "stage1") {
                if (o.objects) m.push(`ApexTrigger:${TRIGGER}`, `ApexClass:${TRIGGER_TEST}`);
                m.push(
                    `ApexClass:${VERIFY_APEX_HELLO_TEST}`,
                    `ApexClass:${SAMPLE_NAME}`,
                    `LightningComponentBundle:${LWC}`,
                    `AuraDefinitionBundle:${AURA}`,
                    `PermissionSet:${SAMPLE_NAME}`,
                    `EmailTemplate:unfiled$public/${SAMPLE_NAME}`,
                );
                if (o.labels) m.push(`CustomLabel:${SAMPLE_NAME}`);
            } else if (o.objects) {
                m.push(`CustomField:${SAMPLE_OBJ}.Note__c`, `CustomObject:${SAMPLE_OBJ}`);
            }
            return lines("[files]", "", "[members]", ...m);
        },
    };
}
