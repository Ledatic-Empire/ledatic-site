// Local gate for the x402 route in worker/worker.js (agent stall step 5, 2026-10-29).
// Runs the real Worker module under node with a KV stub. The forged-payment case
// talks to the real public x402.org facilitator; the settle case stubs the
// facilitator (a real settle needs funded test USDC) and checks everything the
// Worker does after it: grant, receipt, signature, ledger, replay refusal.
//   node tests/x402_harness.mjs            exit 1 on any FAIL
import { readFileSync } from "node:fs";
import { createPublicKey, verify as edVerify, randomBytes } from "node:crypto";

// X402_WORKER names another copy of the Worker (an absolute path): how a planted defect is run through this gate
const worker = (await import(process.env.X402_WORKER || "../worker/worker.js")).default;

function kvStub() {
  const m = new Map();
  return {
    m,
    async get(k, type) {
      const v = m.get(k);
      if (v === undefined) return null;
      if (type === "arrayBuffer") return v instanceof ArrayBuffer ? v : new TextEncoder().encode(v).buffer;
      return v;
    },
    async put(k, v) { m.set(k, v); },
    async list() { return { keys: [...m.keys()].map((name) => ({ name })) }; },
  };
}
let seed;
try { seed = readFileSync(process.env.HOME + "/.ledatic/stall/grant_key.hex", "utf8").trim(); }
catch { seed = randomBytes(32).toString("hex"); }
const PAY_TO = "0x64b9ee0EC9bE1dcC7d39Afa37AA75CCACd32eFD7";
const SEPOLIA_USDC = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
const SLUG = "rail-verified-pairs-v2";
const URL_ = `https://ledatic.org/x402/${SLUG}`;
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64");
const unb64 = (s) => JSON.parse(Buffer.from(s, "base64").toString("utf8"));

const results = [];
const check = (name, ok, detail = "") => { results.push([name, !!ok]); console.log((ok ? "ok   " : "FAIL ") + name + (ok || !detail ? "" : `: ${detail}`)); };

function env(mode, kv) { return { LEDATIC_KV: kv, X402_MODE: mode, X402_GRANT_KEY: seed, CDP_API_KEY_ID: "", CDP_API_KEY_SECRET: "" }; }
const get = (e, url, headers = {}) => worker.fetch(new Request(url, { headers }), e);

function payload(requirements, over = {}) {
  const now = Math.floor(Date.now() / 1000);
  return {
    x402Version: 2,
    resource: { url: URL_, description: "", mimeType: "application/json" },
    accepted: { ...requirements, ...(over.accepted || {}) },
    payload: {
      signature: "0x" + "11".repeat(65),
      authorization: {
        from: "0x000000000000000000000000000000000000dEaD", to: requirements.payTo, value: requirements.amount,
        validAfter: "0", validBefore: String(now + 300), nonce: over.nonce || ("0x" + randomBytes(32).toString("hex")),
      },
    },
  };
}

// 1. off
{
  const r = await get(env("off", kvStub()), URL_);
  const j = await r.json();
  check("mode off answers 503 with the card link", r.status === 503 && /buy\.stripe\.com/.test(j.buy_url || ""));
}
// 2. unknown
{
  const r = await get(env("sepolia", kvStub()), "https://ledatic.org/x402/nothing-here");
  check("unknown product answers 404", r.status === 404);
}
// 3. 402 shape
let requirements;
{
  const r = await get(env("sepolia", kvStub()), URL_);
  const hdr = r.headers.get("payment-required");
  const req = hdr ? unb64(hdr) : null;
  requirements = req && req.accepts && req.accepts[0];
  const body = await r.json();
  check("no payment answers 402 with a PAYMENT-REQUIRED header", r.status === 402 && !!req);
  check("requirements name Base Sepolia USDC, 199 USDC, our address, EIP-712 USDC v2",
    requirements && requirements.scheme === "exact" && requirements.network === "eip155:84532"
    && requirements.amount === "199000000" && requirements.asset === SEPOLIA_USDC && requirements.payTo === PAY_TO
    && requirements.extra && requirements.extra.name === "USDC" && requirements.extra.version === "2"
    && body.x402Version === 2 && body.resource && body.resource.url === URL_, JSON.stringify(requirements));
  const bz = req && req.extensions && req.extensions.bazaar;
  check("the 402 carries a Bazaar discovery declaration (GET, no input, output example, schema) and an icon",
    bz && bz.info && bz.info.input.type === "http" && bz.info.input.method === "GET" && bz.info.output && bz.info.output.example
    && bz.info.output.example.receipt && bz.schema && bz.schema.required[0] === "input" && body.resource.iconUrl === "https://ledatic.org/og.png",
    JSON.stringify(req && req.extensions).slice(0, 160));
}
// 4. v1 refused
{
  const r = await get(env("sepolia", kvStub()), URL_, { "x-payment": b64({ x402Version: 1, scheme: "exact", network: "base-sepolia", payload: {} }) });
  const j = await r.json();
  check("a v1 X-PAYMENT payload is refused with a v2 hint", r.status === 402 && /v2/.test(j.error || ""));
}
// 5. payTo mismatch
{
  const p = payload(requirements, { accepted: { payTo: "0x000000000000000000000000000000000000beef" } });
  const r = await get(env("sepolia", kvStub()), URL_, { "payment-signature": b64(p) });
  const j = await r.json();
  check("a payment aimed at another address is refused before any facilitator call", r.status === 402 && /do not match/.test(j.error || ""));
}
// 6. forged signature, real facilitator
{
  const p = payload(requirements);
  const r = await get(env("sepolia", kvStub()), URL_, { "payment-signature": b64(p) });
  const j = await r.json();
  check("a forged signature is refused by the real x402.org facilitator", r.status === 402 && /payment not valid/.test(j.error || ""),
    `status ${r.status} ${JSON.stringify(j).slice(0, 200)}`);
}
// 7. settle path with a stubbed facilitator, then 8. replay
{
  const kv = kvStub();
  const e = env("sepolia", kv);
  const realFetch = globalThis.fetch;
  const TX = "0x" + randomBytes(32).toString("hex");
  let settleBody = null;
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.startsWith("https://x402.org/facilitator/verify")) return new Response(JSON.stringify({ isValid: true, payer: "0x000000000000000000000000000000000000dEaD" }), { headers: { "content-type": "application/json" } });
    if (u.startsWith("https://x402.org/facilitator/settle")) { settleBody = JSON.parse(init.body); return new Response(JSON.stringify({ success: true, transaction: TX, network: "eip155:84532", payer: "0x000000000000000000000000000000000000dEaD" }), { headers: { "content-type": "application/json", "extension-responses": Buffer.from(JSON.stringify({ bazaar: { status: "processing" } })).toString("base64") } }); }
    return realFetch(url, init);
  };
  const nonce = "0x" + randomBytes(32).toString("hex");
  const p = payload(requirements, { nonce });
  let r, j;
  try {
    r = await get(e, URL_, { "payment-signature": b64(p) });
    j = await r.json();
  } finally { globalThis.fetch = realFetch; }
  check("a verified and settled payment answers 200 with a receipt", r.status === 200 && j.receipt && j.receipt.transaction === TX, `status ${r.status} ${JSON.stringify(j).slice(0, 200)}`);
  check("testnet delivers the free sample, never the paid file", j.receipt && /sample200\.jsonl$/.test(j.receipt.download_url || "") && !kv.m.has("dl:" + (j.receipt.download_url || "").split("/").pop()));
  const pr = r.headers.get("payment-response") ? unb64(r.headers.get("payment-response")) : null;
  check("PAYMENT-RESPONSE header carries the settlement", pr && pr.success === true && pr.transaction === TX);
  const bz = settleBody && settleBody.paymentPayload && settleBody.paymentPayload.extensions && settleBody.paymentPayload.extensions.bazaar;
  check("the settle call carries the Bazaar declaration and the resource even when the buyer omitted them",
    bz && bz.info && bz.info.input.method === "GET" && bz.schema && settleBody.paymentPayload.resource && settleBody.paymentPayload.resource.url === URL_,
    JSON.stringify(settleBody && settleBody.paymentPayload).slice(0, 200));
  check("the facilitator's EXTENSION-RESPONSES reaches the sale record and the buyer",
    j.facilitator_extensions && j.facilitator_extensions.bazaar && j.facilitator_extensions.bazaar.status === "processing"
    && JSON.parse(kv.m.get(`x402sale:${TX}`)).extension_responses.bazaar.status === "processing");
  // signature check with node's own Ed25519 against the key the route publishes
  const kr = await get(e, "https://ledatic.org/x402/key");
  const kj = await kr.json();
  const canonical = JSON.stringify(j.receipt, Object.keys(j.receipt).sort());
  const { createHash } = await import("node:crypto");
  const digest = createHash("sha256").update(canonical).digest("hex");
  const spki = Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), Buffer.from(kj.public_key_hex, "hex")]);
  const pub = createPublicKey({ key: spki, format: "der", type: "spki" });
  const sigOk = edVerify(null, Buffer.from(digest, "utf8"), pub, Buffer.from(j.signature, "hex"));
  check("the receipt's Ed25519 signature verifies against /x402/key and re-derives canonical_sha256", sigOk && digest === j.canonical_sha256);
  const tampered = { ...j.receipt, amount: "1" };
  const tdigest = createHash("sha256").update(JSON.stringify(tampered, Object.keys(tampered).sort())).digest("hex");
  check("a tampered receipt does not verify", !edVerify(null, Buffer.from(tdigest, "utf8"), pub, Buffer.from(j.signature, "hex")));
  check("the sale and the ledger are written to KV", kv.m.has(`x402sale:${TX}`) && JSON.parse(kv.m.get("x402sales:log")).some((x) => x.transaction === TX));
  const r2 = await get(e, URL_, { "payment-signature": b64(payload(requirements, { nonce })) });
  check("the same authorization nonce again answers 409 without asking the facilitator", r2.status === 409);
}
// 8b. look inside: one USDC, the sample, receipted, on mainnet with a stubbed facilitator
{
  const kv = kvStub();
  const e = env("mainnet", kv);
  const LI = "https://ledatic.org/x402/rail-verified-pairs-v2-look-inside";
  const r0 = await get(e, LI);
  const req0 = unb64(r0.headers.get("payment-required")).accepts[0];
  check("look inside asks for exactly 1 USDC on Base mainnet", r0.status === 402 && req0.amount === "1000000" && req0.network === "eip155:8453");
  const realFetch = globalThis.fetch;
  const TX = "0x" + randomBytes(32).toString("hex");
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.includes("/x402/verify")) return new Response(JSON.stringify({ isValid: true, payer: "0x000000000000000000000000000000000000dEaD" }), { headers: { "content-type": "application/json" } });
    if (u.includes("/x402/settle")) return new Response(JSON.stringify({ success: true, transaction: TX, network: "eip155:8453", payer: "0x000000000000000000000000000000000000dEaD" }), { headers: { "content-type": "application/json" } });
    return realFetch(url, init);
  };
  let r, j;
  try {
    e.CDP_API_KEY_ID = "test"; e.CDP_API_KEY_SECRET = randomBytes(32).toString("hex");
    r = await get(e, LI, { "payment-signature": b64(payload(req0)) });
    j = await r.json();
  } finally { globalThis.fetch = realFetch; }
  check("look inside delivers the public sample with its own sha256 in the receipt, no download grant minted",
    r.status === 200 && j.receipt && /sample200\.jsonl$/.test(j.receipt.download_url) && j.receipt.sha256 === "79f5265567f075617163f57d050073b6b687ef897980919daf51ea15c52e6e64"
    && ![...kv.m.keys()].some((k) => k.startsWith("dl:")), `status ${r.status} ${JSON.stringify(j).slice(0, 200)}`);
}
// 8d. the draw pack (2026-11-27): one USDC buys 100 bound draws; each draw is fixed by the bind, the
// pulse and the receipt key, checks offline, and counts the pack down
{
  const { createHash } = await import("node:crypto");
  const kv = kvStub();
  const e = env("mainnet", kv);
  const DP = "https://ledatic.org/x402/bound-draws-100";
  const r0 = await get(e, DP);
  const req0 = unb64(r0.headers.get("payment-required")).accepts[0];
  check("the draw pack asks for exactly 1 USDC on Base mainnet", r0.status === 402 && req0.amount === "1000000" && req0.network === "eip155:8453");
  const realFetch = globalThis.fetch;
  const TX = "0x" + randomBytes(32).toString("hex");
  let beaconUp = true;
  const PULSE = { pulse_id: 4242, value_hex: "ab".repeat(32), timestamp_utc: "2026-11-27T00:00:00Z" };
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.includes("/x402/verify")) return new Response(JSON.stringify({ isValid: true, payer: "0x000000000000000000000000000000000000dEaD" }), { headers: { "content-type": "application/json" } });
    if (u.includes("/x402/settle")) return new Response(JSON.stringify({ success: true, transaction: TX, network: "eip155:8453", payer: "0x000000000000000000000000000000000000dEaD" }), { headers: { "content-type": "application/json" } });
    if (u.startsWith("https://beacon.ledatic.org/pulse")) { if (!beaconUp) throw new Error("down"); return new Response(JSON.stringify(PULSE), { headers: { "content-type": "application/json" } }); }
    return realFetch(url, init);
  };
  try {
    e.CDP_API_KEY_ID = "test"; e.CDP_API_KEY_SECRET = randomBytes(32).toString("hex");
    const r = await get(e, DP, { "payment-signature": b64(payload(req0)) });
    const j = await r.json();
    const token = ((j.receipt && j.receipt.download_url) || "").split("token=")[1] || "";
    const packOf = () => JSON.parse(kv.m.get(`drawpack:${token}`) || "{}");
    check("a settled pack purchase answers 200 with a token, a pack of 100 in KV, and the token's sha256 in the receipt",
      r.status === 200 && /^[0-9a-f]{64}$/.test(token) && packOf().remaining === 100 && j.receipt.sha256 === createHash("sha256").update(token).digest("hex")
      && JSON.parse(kv.m.get("x402sales:log")).some((x) => x.transaction === TX && x.product === "bound-draws-100"), `status ${r.status} ${JSON.stringify(j).slice(0, 200)}`);
    const kj = await (await get(e, "https://ledatic.org/x402/key")).json();
    const pub = createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), Buffer.from(kj.public_key_hex, "hex")]), format: "der", type: "spki" });
    const draw = async (q) => { const d = await get(e, `https://ledatic.org/x402/draw?${q}`); return [d.status, await d.json()]; };
    const [s1, d1] = await draw(`token=${token}&bind=c0ffee`);
    const canon = (rec) => JSON.stringify(rec, Object.keys(rec).sort());
    const dig1 = s1 === 200 ? createHash("sha256").update(canon(d1.record)).digest("hex") : "";
    check("a draw answers 200, index 0, the bind and the pulse in its record, 99 left",
      s1 === 200 && d1.record.index === 0 && d1.record.bind === "c0ffee" && d1.record.pulse_id === 4242 && d1.record.pulse_value_hex === PULSE.value_hex
      && d1.remaining === 99 && packOf().remaining === 99, JSON.stringify(d1).slice(0, 200));
    check("the draw checks offline: the record's sha256, the Ed25519 signature against /x402/key, and draw_hex as the signature's sha256",
      s1 === 200 && dig1 === d1.canonical_sha256 && edVerify(null, Buffer.from(dig1, "utf8"), pub, Buffer.from(d1.signature, "hex"))
      && d1.draw_hex === createHash("sha256").update(Buffer.from(d1.signature, "hex")).digest("hex"));
    check("a record with another bind does not verify under the same signature",
      s1 === 200 && !edVerify(null, Buffer.from(createHash("sha256").update(canon({ ...d1.record, bind: "c0ffef" })).digest("hex"), "utf8"), pub, Buffer.from(d1.signature, "hex")));
    const [s2, d2] = await draw(`token=${token}&bind=c0ffee`);
    check("the same bind again is the next index and another draw", s2 === 200 && d2.record.index === 1 && d2.draw_hex !== d1.draw_hex && d2.remaining === 98);
    const [s3, d3] = await draw(`token=${token}&bind=c0ffef`);
    check("another bind gives another draw", s3 === 200 && d3.draw_hex !== d2.draw_hex && d3.record.bind === "c0ffef");
    check("no token answers 403 with how to buy", (await draw("bind=00"))[0] === 403);
    check("an unknown token answers 404", (await draw(`token=${"0".repeat(64)}`))[0] === 404);
    check("a bind that is not hex answers 400 and takes no draw", (await draw(`token=${token}&bind=xyz`))[0] === 400 && packOf().remaining === 97);
    beaconUp = false;
    check("with the beacon down the draw answers 503 and the pack is not counted down", (await draw(`token=${token}&bind=00`))[0] === 503 && packOf().remaining === 97);
    beaconUp = true;
    kv.m.set(`drawpack:${token}`, JSON.stringify({ ...packOf(), remaining: 0 }));
    check("a spent pack answers 410", (await draw(`token=${token}&bind=00`))[0] === 410);
  } finally { globalThis.fetch = realFetch; }
}
// 8c. the EIP-712 domain the 402 advertises must be what the token contract says (the first
// mainnet purchase failed on exactly this: Base USDC is "USD Coin", Sepolia's is "USDC")
{
  const rpcs = { mainnet: "https://base-rpc.publicnode.com", sepolia: "https://base-sepolia-rpc.publicnode.com" };
  const call = async (rpc, to, data) => {
    const r = await fetch(rpc, { method: "POST", headers: { "content-type": "application/json", "user-agent": "ledatic-stall/1.0" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to, data }, "latest"] }) });
    const hex = (await r.json()).result.slice(2);
    const len = parseInt(hex.slice(64, 128), 16);
    return Buffer.from(hex.slice(128, 128 + len * 2), "hex").toString("utf8");
  };
  for (const mode of ["mainnet", "sepolia"]) {
    const r = await get(env(mode, kvStub()), URL_);
    const acc = unb64(r.headers.get("payment-required")).accepts[0];
    let name = null, version = null;
    try { name = await call(rpcs[mode], acc.asset, "0x06fdde03"); version = await call(rpcs[mode], acc.asset, "0x54fd4d50"); } catch { /* rpc down */ }
    check(`the ${mode} 402 names the token's own EIP-712 domain (chain says ${JSON.stringify(name)} v${version})`,
      name !== null && acc.extra.name === name && acc.extra.version === version);
  }
}
// 9. mainnet without CDP credentials
{
  const p = payload({ ...requirements, network: "eip155:8453", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" });
  const r = await get(env("mainnet", kvStub()), URL_, { "payment-signature": b64(p) });
  const j = await r.json();
  check("mainnet without a CDP key answers 503 'settlement not configured'", r.status === 503 && /not configured/.test(j.error || ""), JSON.stringify(j).slice(0, 160));
}
// 10. key route
{
  const r = await get(env("sepolia", kvStub()), "https://ledatic.org/x402/key");
  const j = await r.json();
  check("/x402/key publishes a 32-byte Ed25519 public key", r.status === 200 && /^[0-9a-f]{64}$/.test(j.public_key_hex || ""));
}
// 11. discovery file: what /.well-known/x402 publishes is what each route asks, in every mode
for (const mode of ["off", "sepolia", "mainnet"]) {
  const e = env(mode, kvStub());
  const r = await get(e, "https://ledatic.org/.well-known/x402");
  const j = await r.json();
  const listed = new Map((j.resources || []).map((x) => [x.url, x]));
  const slugs = ["rail-verified-pairs-v2", "attested-text-corpus-v2", "rail-verified-pairs-v2-look-inside", "bound-draws-100"];
  const bad = [];
  for (const slug of slugs) {
    const u = `https://ledatic.org/x402/${slug}`;
    const live = await get(e, u);
    const entry = listed.get(u);
    if ((live.status === 402) !== !!entry) { bad.push(`${slug}: route ${live.status}, listed ${!!entry}`); continue; }
    if (!entry) continue;
    const want = (await live.json()).accepts[0], got = entry.accepts[0];
    for (const k of ["scheme", "network", "asset", "amount", "payTo"]) if (want[k] !== got[k]) bad.push(`${slug}: ${k} ${got[k]} vs live ${want[k]}`);
  }
  const expect = { off: 0, sepolia: 3, mainnet: 3 }[mode];
  check(`discovery file in ${mode} mode lists ${expect} resources, each with the terms of its live 402`,
    r.status === 200 && listed.size === expect && bad.length === 0 && Array.isArray(j.ownershipProofs), `${listed.size} listed; ${bad.join("; ")}`);
}
const okCount = results.filter(([, ok]) => ok).length;
console.log(`x402 harness: ${okCount}/${results.length}`);
process.exit(okCount === results.length ? 0 : 1);
