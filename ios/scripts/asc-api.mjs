#!/usr/bin/env node
// App Store Connect API の操作（#591）。ios-testflight.yml の「処理待ち」「内部グループ割当て」で使う。
// Node 標準の crypto / fetch だけで動く（依存なし）。
//
//   node ios/scripts/asc-api.mjs build-exists   --version 4.30.0 --build 1234
//   node ios/scripts/asc-api.mjs wait-and-assign --version 4.30.0 --build 1234
//   node ios/scripts/asc-api.mjs revoke-api-dev-certs [--dry-run true] [--min-age-minutes N] [--serials "S1,S2" | --keychain-pem <file>]
//     （#975。--version/--build は不要。条件の意味は selectCertificatesToRevoke・#1914）
//
// 環境変数: ASC_KEY_ID・ASC_ISSUER_ID・ASC_KEY_P8（.p8 の中身をbase64にした1行）
//   TESTFLIGHT_GROUP（内部グループ名。省略時は内部グループが1つだけなら自動で選ぶ）
//   BUNDLE_ID（既定 com.gucchii.yoteiflow）
// **キーの中身・JWTはログに出さない。** 失敗の理由は段階名つきの短い文で返す。
//
// 終了コード: 0=成功（build-exists は存在するとき0）
//   10=build-exists で未アップロード（失敗ではない。API障害の1と区別するため別の値にしている）
//   2=待ちきれなかった（Appleの処理が遅い。再実行で続きから確かめられる）
//   1=それ以外の失敗（認証・処理失敗・割当て失敗）

import { X509Certificate, createPrivateKey, sign } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const API = "https://api.appstoreconnect.apple.com";

function b64url(input) {
  return Buffer.from(input).toString("base64url");
}

/** ES256 の JWT（有効期間は最大20分のところ10分）。 */
export function createJwt({ keyId, issuerId, privateKeyPem, now = Date.now() }) {
  const iat = Math.floor(now / 1000);
  const header = { alg: "ES256", kid: keyId, typ: "JWT" };
  const payload = { iss: issuerId, iat, exp: iat + 600, aud: "appstoreconnect-v1" };
  const data = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
  // JWT の署名は DER ではなく r||s 形式（ieee-p1363）
  const signature = sign("sha256", Buffer.from(data), {
    key: createPrivateKey(privateKeyPem),
    dsaEncoding: "ieee-p1363",
  });
  return `${data}.${signature.toString("base64url")}`;
}

/** 内部グループを1つ選ぶ。名前指定があればそれ、無ければ内部グループが1つのときだけ。 */
export function pickInternalGroup(groups, name) {
  const internal = groups.filter((g) => g.attributes?.isInternalGroup);
  if (name) {
    const found = internal.find((g) => g.attributes.name === name);
    if (!found) {
      throw new Error(
        `内部グループ「${name}」が見つかりません（内部グループ: ${internal.map((g) => g.attributes.name).join("、") || "なし"}）`
      );
    }
    return found;
  }
  if (internal.length === 1) return internal[0];
  throw new Error(
    `内部グループを1つに決められません（${internal.length}件）。TESTFLIGHT_GROUP で名前を指定してください`
  );
}

/** API経由の自動署名が作った Development 証明書（表示名が「Created via API」）だけを選ぶ。
 *  Mac の Xcode が作った自分用の証明書（表示名が利用者の名前）・Distribution証明書は選ばない。
 *  API の `name` は種別の接頭辞付き（「Apple Development: Created via API」）で、素の名前は `displayName` にある。
 *  `name` を完全一致で見ていたため1件も選ばれず、上限に達したまま署名が失敗した（#1010）。 */
export function pickApiCreatedDevCertificates(certs) {
  return certs.filter(
    (c) => /DEVELOPMENT$/.test(c.attributes?.certificateType ?? "") && c.attributes?.displayName === "Created via API"
  );
}

/** シリアル番号の表記をそろえる（大文字小文字・区切り・先頭の0の違いを吸収する）。 */
export function normalizeSerial(serial) {
  return String(serial ?? "")
    .replace(/[^0-9a-f]/gi, "")
    .replace(/^0+/, "")
    .toUpperCase();
}

/** PEM（複数可）からシリアル番号を取り出す。`security find-certificate -a -p` の出力を読む。読めないブロックは飛ばす。 */
export function serialsFromPem(text) {
  const blocks = String(text ?? "").match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? [];
  const serials = [];
  for (const pem of blocks) {
    try {
      serials.push(new X509Certificate(pem).serialNumber);
    } catch {
      // 壊れたブロックは無視する（消す対象を増やす方向には倒れない）
    }
  }
  return serials;
}

/** 証明書の発行日時（ミリ秒）。APIの属性に作成日時が無いため certificateContent（DER）から読む。読めなければ null。 */
export function certificateIssuedAt(cert) {
  const content = cert.attributes?.certificateContent;
  if (!content) return null;
  try {
    const t = Date.parse(new X509Certificate(Buffer.from(content, "base64")).validFrom);
    return Number.isNaN(t) ? null : t;
  } catch {
    return null;
  }
}

/**
 * 失効させる証明書を選ぶ（#1914）。Teamは他アプリのTestFlight配布と共用で、無差別に消すと
 * 同時に走っている他アプリの署名中の証明書まで失効させる（Morrowの掃除がYoteiFlowの証明書を消して落ちた）。
 * - serials を渡したとき: そのシリアルの証明書だけ（このランナーが作ったもの）
 * - minAgeMinutes を渡したとき: 発行からその分数以上たったものだけ（発行日時が読めないものは消さない）
 * どちらも無ければ従来どおり API作成の Development 証明書すべて。
 */
export function selectCertificatesToRevoke(certs, { serials, minAgeMinutes, now = Date.now() } = {}) {
  let targets = pickApiCreatedDevCertificates(certs);
  if (serials) {
    const own = new Set(serials.map(normalizeSerial).filter(Boolean));
    targets = targets.filter((c) => own.has(normalizeSerial(c.attributes?.serialNumber)));
  }
  if (minAgeMinutes != null) {
    targets = targets.filter((c) => {
      const issued = certificateIssuedAt(c);
      return issued != null && now - issued >= minAgeMinutes * 60_000;
    });
  }
  return targets;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 再試行してよい失敗か。Apple側の一時障害（5xx・429）だけを数え、4xx（指定の誤り・認証）は再試行しない。
 *  v4.24.0 の配布で、処理待ちのポーリング中の1回のHTTP 500（UNEXPECTED_ERROR）だけで配布全体が失敗した（#1334）。 */
export function isRetryableStatus(status) {
  return status === 429 || (status >= 500 && status <= 599);
}

/** 再試行の待ち時間（ミリ秒）。合計約3分半で、30秒間隔の処理待ちより十分長く、Apple側の短い障害を越えられる。 */
export const RETRY_DELAYS_MS = [10_000, 30_000, 60_000, 120_000];

/** 1回の要求の上限。#1334 では HTTP 500 が返るまで約5分かかっており、待ちっぱなしにしない。 */
const REQUEST_TIMEOUT_MS = 60_000;

export class AscClient {
  constructor(env, { fetchImpl = fetch, sleepImpl = sleep, retryDelaysMs = RETRY_DELAYS_MS, log = console.log } = {}) {
    for (const k of ["ASC_KEY_ID", "ASC_ISSUER_ID", "ASC_KEY_P8"]) {
      if (!env[k]) throw new Error(`${k} が未設定です（ios/README.md の初期設定を参照）`);
    }
    this.env = env;
    this.fetchImpl = fetchImpl;
    this.sleepImpl = sleepImpl;
    this.retryDelaysMs = retryDelaysMs;
    this.log = log;
  }
  token() {
    return createJwt({
      keyId: this.env.ASC_KEY_ID,
      issuerId: this.env.ASC_ISSUER_ID,
      privateKeyPem: Buffer.from(this.env.ASC_KEY_P8, "base64").toString("utf8"),
    });
  }
  /** GET だけを再試行する。POST（グループ割当て）・DELETE（証明書の失効）は、届いていたのに応答だけ失われた場合に
   *  2回目が別の結果（409・404）になるため、従来どおり1回で判定する。 */
  async request(method, path, body) {
    const delays = method === "GET" ? this.retryDelaysMs : [];
    for (let attempt = 0; ; attempt++) {
      let res;
      try {
        res = await this.fetchImpl(`${API}${path}`, {
          method,
          headers: {
            Authorization: `Bearer ${this.token()}`,
            "Content-Type": "application/json",
          },
          body: body ? JSON.stringify(body) : undefined,
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
      } catch (e) {
        // 通信不達・タイムアウト
        if (attempt < delays.length) {
          this.log(`  再試行: ${method} ${path} が通信エラー（${e.name}）。${delays[attempt] / 1000}秒後にもう一度試します`);
          await this.sleepImpl(delays[attempt]);
          continue;
        }
        throw new Error(`App Store Connect API ${method} ${path} に接続できませんでした（${e.name}: ${e.message}）`);
      }
      if (res.status === 401 || res.status === 403) {
        throw new Error(
          `App Store Connect APIの認証に失敗しました（HTTP ${res.status}）。APIキーが失効・権限不足の可能性があります。ios/README.md の「キーの失効」を参照`
        );
      }
      const text = await res.text();
      if (!res.ok) {
        if (isRetryableStatus(res.status) && attempt < delays.length) {
          this.log(`  再試行: ${method} ${path} が HTTP ${res.status}。${delays[attempt] / 1000}秒後にもう一度試します`);
          await this.sleepImpl(delays[attempt]);
          continue;
        }
        throw new Error(`App Store Connect API ${method} ${path} が HTTP ${res.status}: ${text.slice(0, 400)}`);
      }
      return text ? JSON.parse(text) : {};
    }
  }
}

async function findApp(client, bundleId) {
  const r = await client.request("GET", `/v1/apps?filter[bundleId]=${encodeURIComponent(bundleId)}`);
  const app = r.data?.[0];
  if (!app) throw new Error(`Bundle ID ${bundleId} のAppがApp Store Connectに見つかりません`);
  return app;
}

async function findBuild(client, appId, version, build) {
  const q =
    `/v1/builds?filter[app]=${appId}&filter[version]=${encodeURIComponent(build)}` +
    `&filter[preReleaseVersion.version]=${encodeURIComponent(version)}&limit=1`;
  return (await client.request("GET", q)).data?.[0] ?? null;
}

async function waitFor(label, fn, { timeoutMs, intervalMs = 30_000 }) {
  const started = Date.now();
  for (;;) {
    const result = await fn();
    if (result.done) return result.value;
    if (Date.now() - started > timeoutMs) {
      const e = new Error(`${label}が${Math.round(timeoutMs / 60000)}分たっても終わりません（${result.note ?? ""}）`);
      e.code = "TIMEOUT";
      throw e;
    }
    console.log(`  待機中: ${result.note ?? label}`);
    await sleep(intervalMs);
  }
}

async function waitAndAssign(client, { version, build, bundleId, groupName }) {
  const app = await findApp(client, bundleId);

  console.log("段階: App Store Connectでのビルド処理");
  const found = await waitFor(
    "ビルドの処理",
    async () => {
      const b = await findBuild(client, app.id, version, build);
      if (!b) return { done: false, note: "ビルドがまだ届いていません" };
      const state = b.attributes.processingState;
      if (state === "VALID") return { done: true, value: b };
      if (state === "FAILED" || state === "INVALID") {
        throw new Error(`ビルドの処理が ${state} で終わりました。App Store Connect のメールと TestFlight の画面で理由を確認してください`);
      }
      return { done: false, note: `処理中（${state}）` };
    },
    { timeoutMs: 40 * 60_000 }
  );
  console.log(`  処理済み（build ${build}）`);

  console.log("段階: 内部テストグループへの配布");
  const groups = (await client.request("GET", `/v1/apps/${app.id}/betaGroups?limit=200`)).data ?? [];
  const group = pickInternalGroup(groups, groupName);
  if (group.attributes.hasAccessToAllBuilds) {
    console.log(`  グループ「${group.attributes.name}」は全ビルドが自動で使えるため、割当ては不要です`);
  } else {
    try {
      await client.request("POST", `/v1/betaGroups/${group.id}/relationships/builds`, {
        data: [{ type: "builds", id: found.id }],
      });
    } catch (e) {
      // 割当て済みを再実行したときの重複は成功として扱う（再実行を安全にする）
      if (!/HTTP 409/.test(String(e.message))) throw e;
    }
    console.log(`  グループ「${group.attributes.name}」へ割り当てました`);
  }

  const state = await waitFor(
    "内部テストでの利用開始",
    async () => {
      const d = (await client.request("GET", `/v1/builds/${found.id}/buildBetaDetail`)).data;
      const s = d?.attributes?.internalBuildState;
      if (s === "IN_BETA_TESTING" || s === "READY_FOR_BETA_TESTING") return { done: true, value: s };
      if (s === "MISSING_EXPORT_COMPLIANCE") {
        throw new Error("輸出コンプライアンス（暗号化）の回答が要ります。Info.plist の ITSAppUsesNonExemptEncryption を確認してください（ios/README.md）");
      }
      if (s === "PROCESSING_EXCEPTION" || s === "BETA_REJECTED" || s === "EXPIRED") {
        throw new Error(`内部テストの状態が ${s} です。TestFlight の画面で確認してください`);
      }
      return { done: false, note: `内部テストの状態: ${s ?? "不明"}` };
    },
    { timeoutMs: 15 * 60_000 }
  );
  console.log(`  内部テストで利用可能（${state}）`);
}

/** 使い捨てランナーでは秘密鍵が残らず、アーカイブのたびに Development 証明書が Apple 側へ溜まって上限に達する（#966・#975）。
 *  署名の前後に呼び、API作成の Development 証明書をRevokeする。 */
async function revokeApiDevCerts(client, { dryRun, serials, minAgeMinutes }) {
  const certs = (await client.request("GET", "/v1/certificates?limit=200")).data ?? [];
  const apiCreated = pickApiCreatedDevCertificates(certs);
  const targets = selectCertificatesToRevoke(certs, { serials, minAgeMinutes });
  const condition =
    serials != null
      ? `このランナーのキーチェーンにある ${serials.length} 件に一致するもの`
      : minAgeMinutes != null
        ? `発行から ${minAgeMinutes} 分以上たったもの`
        : "すべて";
  console.log(`証明書 ${certs.length} 件のうち、API作成の Development 証明書は ${apiCreated.length} 件`);
  console.log(`失効させる対象（${condition}）は ${targets.length} 件`);
  for (const c of targets) {
    if (dryRun) {
      console.log(`  （dry-run）${c.id} を失効させます`);
      continue;
    }
    await client.request("DELETE", `/v1/certificates/${c.id}`);
    console.log(`  ${c.id} を失効させました`);
  }
}

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const opts = {};
  for (let i = 0; i < rest.length; i += 2) opts[rest[i].replace(/^--/, "")] = rest[i + 1];
  return { command, opts };
}

async function main() {
  const { command, opts } = parseArgs(process.argv.slice(2));
  const client = new AscClient(process.env);
  const bundleId = process.env.BUNDLE_ID || "com.gucchii.yoteiflow";
  if (command === "revoke-api-dev-certs") {
    // --keychain-pem: このランナーのキーチェーンから書き出したPEM。ファイルが無い・空なら0件として扱う（何も消さない）
    const serials =
      opts["keychain-pem"] != null
        ? serialsFromPem(existsSync(opts["keychain-pem"]) ? readFileSync(opts["keychain-pem"], "utf8") : "")
        : opts.serials != null
          ? opts.serials.split(/[\s,]+/).filter(Boolean)
          : undefined;
    if (opts["keychain-pem"] != null && serials.length === 0) {
      // 黙って0件で終わると、取りこぼしが溜まっても気付けない（署名の前の2時間条件だけが頼りになる）
      console.log("::warning::キーチェーンから「Created via API」の証明書を読めなかったため、この実行では何も失効させません（#1914）");
    }
    const minAge = opts["min-age-minutes"] != null ? Number(opts["min-age-minutes"]) : undefined;
    if (minAge != null && !(minAge >= 0)) throw new Error("--min-age-minutes は0以上の数で指定してください");
    await revokeApiDevCerts(client, { dryRun: opts["dry-run"] === "true", serials, minAgeMinutes: minAge });
    return;
  }
  if (!opts.version || !opts.build) {
    throw new Error("--version と --build が要ります");
  }
  if (command === "build-exists") {
    const app = await findApp(client, bundleId);
    const b = await findBuild(client, app.id, opts.version, opts.build);
    console.log(b ? `build ${opts.build} は既にあります（${b.attributes.processingState}）` : "未アップロード");
    process.exit(b ? 0 : 10);
  } else if (command === "wait-and-assign") {
    await waitAndAssign(client, {
      version: opts.version,
      build: opts.build,
      bundleId,
      groupName: process.env.TESTFLIGHT_GROUP || "",
    });
  } else {
    throw new Error(`知らないコマンド: ${command}`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(`::error::${e.message}`);
    process.exit(e.code === "TIMEOUT" ? 2 : 1);
  });
}
