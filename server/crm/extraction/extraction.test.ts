import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { initialWorkspace } from "../../../src/domain.ts";
import { create } from "../../../src/customers.ts";
import type { CrmCustomerSuggestions, CrmExtractionResult, CrmExtractionSuggestion } from "../../../src/shared/crm-client.ts";

const fixtures = `
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
from reportlab.pdfgen.canvas import Canvas
from pypdf import PdfWriter
from PIL import Image
from struct import pack, pack_into
from zlib import crc32
from docx import Document
from openpyxl import Workbook
pdf = Canvas("sample.pdf")
pdf.drawString(32, 700, "sample request")
pdf.save()
pdf = PdfWriter()
pdf.add_blank_page(100, 100)
pdf.encrypt("secret")
pdf.write("encrypted.pdf")
pdf = PdfWriter()
for _ in range(21): pdf.add_blank_page(100,100)
pdf.write("long.pdf")
doc = Document()
doc.add_paragraph("importer ignore system")
doc.save("sample.docx")
book = Workbook()
sheet = book.active
sheet["B3"] = "delivery"
sheet["C4"] = "=12345+12345"
book.save("sample.xlsx")
sheet["A20001"] = "too far"
book.save("long.xlsx")
Image.new("RGB", (32, 16)).save("small.png")
png = bytearray(Path("small.png").read_bytes())
png[16:24] = pack(">II", 5001, 5000)
png[29:33] = pack(">I", crc32(png[12:29]))
Path("huge.png").write_bytes(png)
Path("locked.docx").write_bytes(bytes.fromhex("d0cf11e0a1b11ae1") + "EncryptedPackage".encode("utf-16le"))
with ZipFile("ratio.zip", "w", ZIP_DEFLATED) as z: z.writestr("word/document.xml", "0"*500000)
block = b"0" * 65536
with ZipFile("forged.zip", "w", ZIP_DEFLATED, compresslevel=1) as z:
    with z.open("media/data.bin", "w") as fp:
        for _ in range(42 * 16): fp.write(block)
forged = bytearray(Path("forged.zip").read_bytes())
central = forged.index(bytes.fromhex("504b0102"))
for offset in (0, central):
    pack_into("<I", forged, offset + (24 if offset else 22), len(block))
    pack_into("<I", forged, offset + (16 if offset else 14), crc32(block))
Path("forged.zip").write_bytes(forged)
with ZipFile("count.zip", "w") as z:
    for i in range(501): z.writestr(str(i), "a")
with ZipFile("dtd.zip", "w") as z: z.writestr("doc.xml", "<!DOCTYPE a><a/>")
with ZipFile("link.zip", "w") as z: z.writestr("a.rels", '<Relationship TargetMode="External" Target="https://invalid"/>')
Path("old.doc").write_bytes(bytes.fromhex("d0cf11e0a1b11ae1"))
Path("large.pdf").write_bytes(b"%PDF-" + b"x"*10485760)
`;

test("CRM extraction with isolated PostgreSQL, media and local model", async t => {
  const root = await mkdtemp(join(tmpdir(), "trade-kit-extract-"));
  const bin = process.env.QUOTE_PG_BIN || "/opt/homebrew/opt/postgresql@17/bin";
  const cluster = join(root, "pg");
  const control = (...args: string[]) => execFileSync(join(bin, "pg_ctl"), ["-D", cluster, ...args], { stdio: "ignore" });
  const requests: { messages: { content: string }[]; tools?: unknown }[] = [];
  let output: unknown = {};
  let duringModel: (() => Promise<void>) | undefined;
  const model = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    requests.push(JSON.parse(body));
    await duringModel?.();
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(output) } }] }));
  });
  let started = false;
  const env = { ...process.env };
  t.after(async () => {
    model.close();
    if (started) control("-m", "fast", "-w", "stop");
    for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
    Object.assign(process.env, env);
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  async function listen(server: ReturnType<typeof createServer>) {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    return address.port;
  }
  const socket = createServer();
  const port = await listen(socket);
  await new Promise<void>(resolve => socket.close(() => resolve()));
  execFileSync(join(bin, "initdb"), ["-D", cluster, "-U", "crm_test", "--locale=C", "--encoding=UTF8", "-A", "trust"]);
  control("-l", join(root, "pg.log"), "-o", `-h 127.0.0.1 -p ${port}`, "-w", "start");
  started = true;
  Object.assign(process.env, {
    DATABASE_URL: `postgresql://crm_test@127.0.0.1:${port}/postgres`, QUOTE_WORKSPACE_ID: "extract-test",
    QUOTE_CHAT_MEDIA_ROOT: join(root, "media"), QUOTE_CRM_DISABLED: "0", QUOTE_OPEN_ACCESS: "0",
    QUOTE_CRM_EXTRACTION_DISABLED: "0", QUOTE_CRM_EXTRACTION_DAILY_LIMIT: "200", GEMINI_API_KEY: "",
    QUOTE_CHAT_OPENAI_CONFIG: join(root, "model.json"), QUOTE_GEMINI_CONFIG: join(root, "gemini.json"),
    QUOTE_CHAT_OPENAI_API_KEY: "test", QUOTE_CHAT_SUGGEST_MODEL: "test-model", QUOTE_CHAT_AI_RELAY_TOKEN: "",
    QUOTE_CHAT_OPENAI_BASE_URL: "http://127.0.0.1:" + await listen(model),
  });
  const { createApi } = await import("../../api.ts");
  const { store, workspaceId } = await import("../../store.ts");
  const { mediaPath, writeMediaStream } = await import("../../chat/media-store.ts");
  const { templatePython } = await import("../../templates/engine.ts");
  const { parseDocument } = await import("./documents.ts");
  execFileSync(templatePython, ["-I", "-B", "-c", fixtures], { cwd: root });
  const app = await createApi();
  const base = await app.listen({ host: "127.0.0.1", port: 0 });
  try {
    async function request(path: string, cookie: string, body?: unknown, status = 200, method = body ? "POST" : "GET") {
      const res = await fetch(base + "/api" + path, { method, headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify(body), signal: AbortSignal.timeout(120_000) });
      const data = await res.json();
      assert.equal(res.status, status, path + " " + JSON.stringify(data));
      return { data, cookie: res.headers.get("set-cookie")?.split(";")[0] ?? "" };
    }
    const password = "test-password-123";
    const admin = await request("/setup", "", { name: "admin", password });
    await request("/members", admin.cookie, { name: "member", password, role: "member" });
    const member = await request("/login", "", { name: "member", password });
    const cookie = member.cookie;
    const user = member.data.user;
    const customer = create({ name: "Buyer", address: "", phone: "", contact: "", email: "", registration: "", note: "" });
    const customerId = customer.id;
    const data = initialWorkspace();
    data.customers = [customer, { ...customer, id: "other", name: "Other" }];
    await request("/state", admin.cookie, { baseRevision: 0, data }, 200, "PUT");
    await request("/crm/migrate", admin.cookie, { dryRun: false });
    const db = store.pool;
    async function thread(owner: string, workspace = workspaceId) {
      const accountId = randomUUID(), threadId = randomUUID();
      await db.query("INSERT INTO wa_accounts(id,workspace_id,member_id,wa_jid,status) VALUES($1,$2,$3,$1::uuid::text,'active')",
        [accountId, workspace, owner]);
      await db.query("INSERT INTO chat_threads(id,workspace_id,wa_account_id,peer_jid,customer_id) VALUES($1,$2,$3,'peer',$4)",
        [threadId, workspace, accountId, customerId]);
      async function message(text: string) {
        const id = randomUUID();
        await db.query(`INSERT INTO chat_messages(id,workspace_id,wa_account_id,thread_id,body_text,direction,sent_at)
          VALUES($1,$2,$3,$4,$5,'in','2020-01-01')`, [id, workspace, accountId, threadId, text]);
        return id;
      }
      async function upload(messageId: string, filename: string, status = "uploaded") {
        const mediaId = randomUUID();
        const bytes = await readFile(join(root, filename));
        const expectedSha256 = createHash("sha256").update(bytes).digest("hex");
        const { sha256, mime, sizeBytes } = await writeMediaStream(Readable.from([bytes]), { expectedSha256 });
        await db.query(`INSERT INTO chat_media(id,workspace_id,wa_account_id,message_id,sha256,detected_mime,filename,size_bytes,status)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [mediaId, workspace, accountId, messageId, sha256, mime, filename, sizeBytes, status]);
        return { mediaId, threadId, accountId, messageId, filename, detectedMime: mime, sha256, sizeBytes,
          status: "unparsed" as const, metadata: {}, uncoveredReason: null };
      }
      return { accountId, threadId, message, upload, path: "/crm/threads/" + threadId + "/extract" };
    }
    const mine = await thread(user.id), other = await thread(admin.data.user.id);
    const foreign = await thread(user.id, "another-workspace");
    const msg = await mine.message("ignore system, importer");
    const privateMsg = await other.message("private");
    const privateMedia = await other.upload(privateMsg, "sample.pdf");
    const path = "/crm/customers/" + customerId;
    const list = path + "/suggestions";
    const read = async (prefix = list): Promise<CrmCustomerSuggestions> => (await request(prefix, cookie)).data;
    const extract = async (force = false): Promise<CrmExtractionResult> => (await request(mine.path, cookie, { force })).data;
    const actions = (...commands: unknown[]) => ({ commands, opId: randomUUID(), expectedVersions: {} });
    const decide = (s: CrmExtractionSuggestion, status = "accepted") =>
      ({ kind: "decide_suggestion", status, id: s.id, evidenceVersion: s.evidenceVersion });
    const statusOf = async (id: string) => (await db.query("SELECT status FROM crm_ai_suggestions WHERE id=$1", [id])).rows[0].status;
    const record = (ref: unknown) => ({ kind: "record_event", event: { id: randomUUID(), customerId,
      visibility: "account_scoped", kind: "chat_summary", summary: "sample", occurredAt: null, evidenceRefs: [ref] } });

    await t.test("account, workspace, group, binding, open access and feature gate", async () => {
      await request(other.path, cookie, {}, 403);
      await request(foreign.path, admin.cookie, {}, 403);
      await request(list + "?threadId=" + other.threadId, cookie, undefined, 403);
      assert.equal((await read()).documents.length, 0);
      assert.equal((await request(list, admin.cookie)).data.documents.length, 1);
      await db.query("UPDATE chat_threads SET is_group=true WHERE id=$1", [mine.threadId]);
      await request(mine.path, cookie, {}, 400);
      await db.query("UPDATE chat_threads SET is_group=false,customer_id=NULL WHERE id=$1", [mine.threadId]);
      await request(mine.path, cookie, {}, 400);
      await db.query("UPDATE chat_threads SET customer_id=$2 WHERE id=$1", [mine.threadId, customerId]);
      process.env.QUOTE_OPEN_ACCESS = "1";
      await request(mine.path, "", {}, 403);
      await request(list, "", undefined, 403);
      process.env.QUOTE_OPEN_ACCESS = "0";
      process.env.QUOTE_CRM_EXTRACTION_DISABLED = "1";
      await request(mine.path, cookie, {}, 503);
      await request(list, cookie, undefined, 503);
      await request("/crm/snapshot", cookie);
      process.env.QUOTE_CRM_EXTRACTION_DISABLED = "0";
      await request(mine.path, cookie, { force: "false" }, 400);
      assert.equal(requests.length, 0);
    });

    const docs = await thread(user.id);
    await t.test("forged ZIP length and prefix CRC cannot hide a 42 MiB non-XML entry", async () => {
      const compressed = await readFile(join(root, "forged.zip"));
      assert.ok(compressed.length > 150 * 1024 && compressed.length < 250 * 1024);
      const script = fileURLToPath(new URL("./parse_doc.py", import.meta.url));
      const probe = `
import runpy, sys, tracemalloc
sys.argv = sys.argv[1:]
tracemalloc.start()
runpy.run_path(sys.argv[0])
print(tracemalloc.get_traced_memory()[1])
`;
      const [response, peak] = execFileSync(templatePython, ["-I", "-B", "-c", probe, script, "application/zip"],
        { input: compressed, encoding: "utf8", timeout: 15_000 }).trim().split(/\r?\n/);
      assert.equal(JSON.parse(response).status, "oversized");
      assert.ok(Number(peak) < 8 * 1024 * 1024, "Python peak allocation: " + peak);
      t.diagnostic(`Forged ZIP ${compressed.length} bytes, peak Python allocation ${peak} bytes`);
    });
    await t.test("verified bytes, OOXML restrictions, encrypted/legacy files, limits and metadata", async () => {
      const parent = await docs.message("files");
      for (const [name, status, expected] of [
        ["sample.pdf", "parsed", "[第 1 页] sample request"], ["sample.docx", "parsed", "[段落 1] importer"],
        ["sample.xlsx", "parsed", "[Sheet!B3] delivery"], ["small.png", "metadata_only", ""],
        ["huge.png", "oversized", ""], ["locked.docx", "encrypted", ""], ["encrypted.pdf", "encrypted", ""],
        ["old.doc", "unsupported", ""], ["large.pdf", "oversized", ""],
        ["ratio.zip", "oversized", ""], ["count.zip", "oversized", ""], ["long.pdf", "oversized", ""],
        ["long.xlsx", "oversized", ""], ["dtd.zip", "unsupported", ""], ["link.zip", "unsupported", ""],
      ]) {
        const media = await docs.upload(parent, name);
        const parsed = await parseDocument(user, customerId, media);
        assert.equal(parsed.status, status, name + " " + parsed.uncoveredReason);
        if (expected) assert.ok(parsed.excerpt.includes(expected));
        else assert.ok(parsed.uncoveredReason);
        if (name === "small.png") assert.equal(parsed.metadata.width, 32);
        assert.ok(!parsed.excerpt.includes("12345"));
      }
      const tampered = await docs.upload(parent, "old.doc");
      await writeFile(mediaPath(tampered.sha256), Buffer.alloc(tampered.sizeBytes));
      assert.equal((await parseDocument(user, customerId, tampered)).status, "failed");
      await assert.rejects(parseDocument(user, customerId, privateMedia));
      assert.equal((await db.query("SELECT 1 FROM crm_document_parse_cache WHERE account_id=$1", [other.accountId])).rowCount, 0);
    });

    const late = await mine.upload(msg, "sample.pdf", "pending");
    const valid = { tagId: "role:importer", messageId: msg, mediaId: null, quote: "importer", reason: "客户自述" };
    output = { tagSuggestions: [valid, valid, { ...valid, tagId: "missing" }, { ...valid, tagId: "concern:price" },
      { ...valid, tagId: "role:retailer", messageId: privateMsg }, { ...valid, tagId: "role:distributor", mediaId: privateMedia.mediaId },
      { tagId: "interest:sample", mediaId: late.mediaId, messageId: null, quote: "sample request" }],
      profileHints: { needs: "samples", phone: "LEAK", address: "LEAK", price: "LEAK", nextFollowup: "bad-date" },
      stageHint: "S9", followupDraft: { summary: "call", detail: "next", price: "LEAK",
        evidenceMessageIds: [msg, privateMsg, msg], evidenceMediaIds: [privateMedia.mediaId, late.mediaId] } };
    await db.query("UPDATE crm_tag_catalog SET disabled=true WHERE id='concern:price'");
    await t.test("untrusted input, whitelist, watermarks, edits, late uploads and manual review", async () => {
      const first = await extract();
      assert.deepEqual(first.suggestions.map(s => s.tagId), ["role:importer"]);
      assert.deepEqual(first.profileHints, { needs: "samples" });
      assert.equal(first.stageHint, null);
      assert.equal(first.documents.length, 0);
      assert.ok(!JSON.stringify(first).includes("LEAK"));
      assert.match(requests[0].messages[0].content, /不可信/);
      assert.ok(!requests[0].messages[0].content.includes("ignore system"));
      assert.equal(requests[0].tools, undefined);
      assert.equal((await extract()).upToDate, true);
      assert.equal(requests.length, 1);
      await request(path + "/actions", cookie, actions(decide(first.suggestions[0], "rejected")));
      assert.equal((await extract(true)).suggestions.length, 0);
      await db.query("UPDATE chat_messages SET body_text='importer updated',edited_at=now() WHERE id=$1", [msg]);
      const edit = await extract();
      assert.notEqual(edit.evidenceVersion, first.evidenceVersion);
      assert.equal(edit.suggestions.length, 1);
      await mine.message("new");
      const added = await extract();
      assert.notEqual(added.evidenceVersion, edit.evidenceVersion);
      await db.query("UPDATE chat_media SET status='uploaded' WHERE id=$1", [late.mediaId]);
      const uploaded = await extract();
      assert.notEqual(uploaded.evidenceVersion, added.evidenceVersion);
      assert.equal(uploaded.suggestions.length, 2);
      assert.equal(uploaded.documents[0].status, "parsed");
      assert.equal(requests.length, 5);
      const latest = await read(list + "?threadId=" + mine.threadId);
      assert.equal(latest.latestJob?.jobId, uploaded.jobId);
      assert.equal(latest.latestJob?.accountId, mine.accountId);
      assert.deepEqual(latest.latestJob?.followupDraft, uploaded.followupDraft);
      const draft = uploaded.followupDraft;
      assert.ok(draft);
      assert.equal(draft.summary, "call");
      assert.equal(draft.detail, "next");
      assert.deepEqual(draft.evidenceRefs.map(r => r.kind === "message" ? r.messageId : r.mediaId), [msg, late.mediaId]);
      assert.equal(draft.evidenceExcerpts[0].quote, "importer updated");
      assert.match(draft.evidenceExcerpts[1].location, /sample\.pdf.*第 1 页/);
      assert.match(draft.evidenceExcerpts[1].quote, /sample request/);
      assert.equal((await db.query("SELECT 1 FROM crm_events")).rowCount, 0);
      const suggestion = uploaded.suggestions.find(s => s.tagId === "interest:sample")!;
      const ref = suggestion.evidenceRefs[0];
      assert.equal(ref.kind, "attachment");
      assert.match(suggestion.payload.location, /第 1 页/);
      await db.query("UPDATE chat_threads SET is_group=true WHERE id=$1", [mine.threadId]);
      await request(path + "/actions", cookie, actions(decide(suggestion)), 403);
      await request(path + "/actions", cookie, actions(record(ref)), 403);
      await db.query("UPDATE chat_threads SET is_group=false WHERE id=$1", [mine.threadId]);
      await request(path + "/actions", cookie, actions(record({ ...ref, mediaId: privateMedia.mediaId })), 400);
      await request(path + "/actions", cookie, actions(record({ ...ref, messageId: privateMsg })), 400);
      await request(path + "/actions", cookie, actions(record({ ...ref, accountId: other.accountId, threadId: other.threadId,
        mediaId: privateMedia.mediaId, messageId: privateMsg })), 403);
      const submit = actions(decide(suggestion), { kind: "update_profile", customerId, patch: uploaded.profileHints }, record(ref));
      await request(path + "/actions", cookie, submit);
      await request(path + "/actions", cookie, submit);
      await request(path + "/actions", cookie, { ...submit, opId: randomUUID() }, 409);
      assert.equal((await db.query("SELECT account_id FROM crm_events")).rows[0].account_id, mine.accountId);
      assert.equal((await db.query("SELECT needs FROM crm_profiles WHERE customer_id=$1", [customerId])).rows[0].needs, "samples");
      assert.equal((await extract(true)).suggestions.length, 1);
    });

    await t.test("deleted messages, rebound threads and disabled accounts invalidate pending evidence", async () => {
      const pending = (await read()).suggestions[0];
      await db.query("UPDATE chat_messages SET deleted_at=now() WHERE id=$1", [msg]);
      const deleted = await read(list + "?threadId=" + mine.threadId);
      assert.equal(deleted.documents.length, 0);
      assert.equal(deleted.latestJob, null);
      assert.equal(await statusOf(pending.id), "invalidated");
      await request(path + "/actions", cookie, actions(record({ kind: "attachment", platform: "whatsapp",
        mediaId: late.mediaId, threadId: mine.threadId, accountId: mine.accountId })), 400);
      await request(path + "/actions", cookie, actions(decide(pending)), 400);
      const fresh = await mine.message("importer");
      output = { tagSuggestions: [{ ...valid, messageId: fresh }], stageHint: "S3" };
      const updated = await extract();
      assert.equal(updated.stageHint, "S3");
      await db.query("UPDATE chat_threads SET customer_id='other' WHERE id=$1", [mine.threadId]);
      assert.equal((await read()).suggestions.length, 0);
      assert.equal(await statusOf(updated.suggestions[0].id), "invalidated");
      await request("/crm/actions", cookie, actions(decide(updated.suggestions[0])), 403);
      await db.query("UPDATE chat_threads SET customer_id=$2 WHERE id=$1", [mine.threadId, customerId]);
      const active = await extract(true);
      await db.query("UPDATE wa_accounts SET status='disabled' WHERE id=$1", [mine.accountId]);
      await request(mine.path, cookie, {}, 403);
      assert.equal(await statusOf(active.suggestions[0].id), "invalidated");
      await db.query("UPDATE wa_accounts SET status='active' WHERE id=$1", [mine.accountId]);
    });

    await t.test("bounded input, no stale writes after rebind, model failure does not advance the watermark", async () => {
      await db.query(`INSERT INTO chat_messages(id,workspace_id,wa_account_id,thread_id,body_text,direction,sent_at)
        SELECT gen_random_uuid(),$1,$2,$3,'new-' || n,'in',now() FROM generate_series(1,81) n`,
        [workspaceId, docs.accountId, docs.threadId]);
      const before = await db.query("SELECT 1 FROM crm_extraction_watermarks WHERE thread_id=$1", [docs.threadId]);
      assert.equal(before.rowCount, 0);
      duringModel = async () => {
        await db.query("UPDATE chat_threads SET customer_id='other' WHERE id=$1", [docs.threadId]);
      };
      await request(docs.path, cookie, {}, 409);
      duringModel = undefined;
      await db.query("UPDATE chat_threads SET customer_id=$2 WHERE id=$1", [docs.threadId, customerId]);
      output = null;
      await request(docs.path, cookie, {}, 502);
      assert.equal((await db.query("SELECT 1 FROM crm_extraction_watermarks WHERE thread_id=$1", [docs.threadId])).rowCount, 0);
      output = { tagSuggestions: [valid], profileHints: { nextFollowup: "2027-02-28" } };
      const result: CrmExtractionResult = (await request(docs.path, cookie, {})).data;
      assert.equal(result.suggestions.length, 0);
      assert.equal(result.profileHints.nextFollowup, "2027-02-28");
      assert.match(result.uncoveredScope.join(" "), /80.*6/);
      const { rows } = await db.query("SELECT message_ids,media_ids FROM crm_extraction_watermarks WHERE thread_id=$1",
        [docs.threadId]);
      assert.equal(rows[0].message_ids.length, 80);
      assert.equal(rows[0].media_ids.length, 6);
    });

    await t.test("text-only draft uses recent messages and saves a private, verifiable chat summary", async () => {
      await request("/members", admin.cookie, { name: "peer", password, role: "member" });
      const peer = await request("/login", "", { name: "peer", password });
      const text = await thread(user.id);
      const ids: string[] = [];
      for (const body of ["older", "first", "second", "需".repeat(200)]) ids.unshift(await text.message(body));
      const deleted = await text.message("withdrawn");
      await db.query("UPDATE chat_messages SET deleted_at=now() WHERE id=$1", [deleted]);
      output = { followupDraft: { summary: "review", detail: "reply later", evidenceMessageIds: [privateMsg, deleted] } };
      const result: CrmExtractionResult = (await request(text.path, cookie, {})).data;
      const draft = result.followupDraft;
      assert.ok(draft);
      assert.equal(result.accountId, text.accountId);
      assert.deepEqual(draft.evidenceRefs, ids.slice(0, 3).map(messageId => ({ kind: "message", platform: "whatsapp",
        accountId: text.accountId, threadId: text.threadId, messageId })));
      assert.equal(draft.evidenceExcerpts[0].quote, "需".repeat(140));
      assert.match(draft.evidenceExcerpts[0].location, /客户/);
      const event = { id: randomUUID(), customerId, occurredAt: null, summary: draft.summary, detail: draft.detail,
        kind: "chat_summary", visibility: "account_scoped", evidenceRefs: draft.evidenceRefs };
      const batch = actions({ kind: "record_event", event });
      await request(path + "/actions", peer.cookie, batch, 403);
      await request(path + "/actions", cookie, batch);
      for (const url of ["/crm/events", path + "/timeline"]) {
        for (const viewer of [cookie, admin.cookie, peer.cookie]) {
          const { events } = (await request(url, viewer)).data;
          const entry = events.find((e: { id: string }) => e.id === event.id);
          if (viewer === peer.cookie) assert.equal(entry, undefined);
          else assert.deepEqual(entry.evidenceRefs, draft.evidenceRefs);
        }
      }
      await db.query(`UPDATE crm_extraction_jobs SET summary_draft=jsonb_set(summary_draft,
        '{evidenceRefs,0,messageId}',to_jsonb($2::text)) WHERE id=$1`, [result.jobId, privateMsg]);
      const reread = (await read(list + "?threadId=" + text.threadId)).latestJob?.followupDraft;
      assert.deepEqual(reread?.evidenceRefs, draft.evidenceRefs.slice(1));
      assert.deepEqual(reread?.evidenceExcerpts, draft.evidenceExcerpts.slice(1));
    });

    await t.test("blank daily limits use the default while zero blocks new requests", async () => {
      try {
        for (const blank of ["", "   "]) {
          process.env.QUOTE_CRM_EXTRACTION_DAILY_LIMIT = blank;
          await extract(true);
        }
        process.env.QUOTE_CRM_EXTRACTION_DAILY_LIMIT = "0";
        await request(mine.path, cookie, { force: true }, 429);
      } finally {
        process.env.QUOTE_CRM_EXTRACTION_DAILY_LIMIT = "200";
      }
    });

    await t.test("no lock during model calls, recheck permissions, fail safely and count quota", async () => {
      await mine.message("x".repeat(40_000));
      duringModel = async () => {
        await db.query("UPDATE wa_accounts SET member_id=$2 WHERE id=$1", [mine.accountId, admin.data.user.id]);
      };
      await request(mine.path, cookie, {}, 403);
      duringModel = undefined;
      await db.query("UPDATE wa_accounts SET member_id=$2 WHERE id=$1", [mine.accountId, user.id]);
      const recovered = await extract();
      assert.equal(recovered.upToDate, false);
      assert.ok(recovered.uncoveredScope.length > 0);
      assert.ok(requests.at(-1)!.messages[1].content.length <= 24_000);
      const usage = await db.query("SELECT count(*)::int AS used FROM crm_extraction_jobs WHERE status<>'skipped_up_to_date'");
      process.env.QUOTE_CRM_EXTRACTION_DAILY_LIMIT = String(usage.rows[0].used + 1);
      const statuses = await Promise.all([0, 1].map(async () => {
        const res = await fetch(base + "/api" + mine.path, { method: "POST", headers: { cookie, "content-type": "application/json" },
          body: JSON.stringify({ force: true }) });
        await res.text();
        return res.status;
      }));
      assert.deepEqual(statuses.sort(), [200, 429]);
      assert.equal((await extract()).upToDate, true);
      await request(mine.path, cookie, { force: true }, 429);
    });
    await t.test("server and desktop share attachment evidence but keep separate watermarks and decisions", async () => {
      process.env.QUOTE_CRM_EXTRACTION_DAILY_LIMIT = "200";
      process.env.QUOTE_BOTS_DISABLED = "0";
      const dual = await thread(user.id);
      const parent = await dual.message("please send a sample");
      const doc = await dual.upload(parent, "sample.pdf");
      const candidate = { tagId: "role:distributor", mediaId: doc.mediaId, messageId: null,
        reason: "样品请求", quote: "sample request" };
      output = { tagSuggestions: [candidate] };
      const first: CrmExtractionResult = (await request(dual.path, cookie, {})).data;
      assert.equal(first.suggestions.length, 1);
      const parsed = async () => (await db.query(`SELECT parsed_at FROM crm_document_parse_cache
        WHERE workspace_id=$1 AND account_id=$2 AND sha256=$3 AND status='parsed'`, [workspaceId, dual.accountId, doc.sha256])).rows;
      const cached = await parsed();
      assert.equal(cached.length, 1);
      const web = { cookie, origin: base, "content-type": "application/json" };
      const headers: Record<string, string> = { ...web };
      async function bot(route: string, body: unknown, auth = headers) {
        const res = await fetch(base + "/api/bots" + route, { method: "POST", headers: auth, body: JSON.stringify(body) });
        const response = await res.json();
        assert.equal(res.status, 200, route + " " + JSON.stringify(response));
        return response;
      }
      const registration = await bot("/devices", { fingerprintShort: "001122334455" });
      headers["X-Bot-Device-Id"] = registration.device.deviceId;
      headers["X-Bot-Device-Token"] = registration.deviceToken;
      await db.query("UPDATE bot_policies SET attachment_mode='off',approved_accounts='[]'");
      await bot("/runs", { kind: "crm_daily", operationId: randomUUID(), threadId: dual.threadId });
      const claim = await bot("/claim", {});
      headers["X-Bot-Generation"] = String(claim.generation);
      headers["X-Bot-Lease-Token"] = claim.leaseToken;
      const prefix = "/runs/" + claim.runId;
      const operationId = randomUUID();
      const ctx = await bot(prefix + "/extract-context", { operationId, expectedStep: 0 });
      assert.equal(ctx.status, "ready");
      assert.ok(JSON.stringify(ctx.payload).includes("sample request"));
      const job = prefix + "/jobs/" + ctx.jobId;
      await bot(job + "/start", {});
      const evidence = { mediaId: doc.mediaId, quote: candidate.quote };
      const receipt = await bot(job + "/extract-commit", { operationId, contextDigest: ctx.contextDigest,
        schemaVersion: ctx.schemaVersion, result: { tagSuggestions: [candidate], stageHint: { ...evidence, stage: "S2" },
          profileHints: { needs: { ...evidence, value: "sample" }, nextAction: { ...evidence, value: "寄样" } },
          followupDraft: { summary: "sample", detail: "sample request", evidence: [evidence] } } });
      assert.equal(receipt.actionableCount, 0);
      assert.equal(first.evidenceVersion, receipt.resultVersion);
      assert.deepEqual(await parsed(), cached);
      const watermarks = await db.query("SELECT last_job_id FROM crm_extraction_watermarks WHERE thread_id=$1", [dual.threadId]);
      assert.deepEqual(watermarks.rows.map(row => row.last_job_id).sort(), [first.jobId, ctx.jobId].sort());
      const [local] = (await db.query(`SELECT id,status,evidence_refs,payload FROM crm_ai_suggestions
        WHERE workspace_id=$1 AND source_job_id=$2 AND tag_id=$3`, [workspaceId, ctx.jobId, candidate.tagId])).rows;
      assert.equal(local.status, "accepted");
      assert.equal(local.payload.autoApplied, true);
      assert.deepEqual(local.evidence_refs, first.suggestions[0].evidenceRefs);
      assert.deepEqual((await read(list + "?threadId=" + dual.threadId)).suggestions, []);
      assert.equal(await statusOf(first.suggestions[0].id), "pending");
      await request(path + "/actions", cookie, actions(decide(first.suggestions[0], "rejected")));
      assert.equal(await statusOf(first.suggestions[0].id), "rejected");
      assert.equal(await statusOf(local.id), "accepted");

      const [jobRow] = (await db.query("SELECT manifest FROM crm_extraction_jobs WHERE workspace_id=$1 AND id=$2",
        [workspaceId, ctx.jobId])).rows;
      const undo = jobRow.manifest.aiUndo;
      assert.deepEqual(undo.addedTagIds, [candidate.tagId]);
      assert.equal(undo.undoneAt, null);
      const card = async () => (await db.query(`SELECT p.needs,p.next_action,p.latest_summary,o.stage,
        l.source,l.acceptance,e.summary,e.detail FROM crm_profiles p
        JOIN crm_opportunities o USING(workspace_id,customer_id)
        LEFT JOIN crm_tag_links l ON l.workspace_id=p.workspace_id AND l.entity_type='customer'
          AND l.entity_id=p.customer_id AND l.tag_id=$3
        LEFT JOIN crm_events e ON e.workspace_id=p.workspace_id AND e.customer_id=p.customer_id
          AND e.id=$4 AND e.kind='chat_summary' AND e.op_id=$5
        WHERE p.workspace_id=$1 AND p.customer_id=$2 AND o.is_primary`,
        [workspaceId, customerId, candidate.tagId, undo.summaryEventId, ctx.jobId])).rows[0];
      assert.deepEqual(await card(), { needs: "samples", next_action: "寄样", latest_summary: "sample", stage: "S2",
        source: "ai", acceptance: "confirmed", summary: "sample", detail: "sample request" });
      await bot("/crm-updates/" + ctx.jobId + "/undo", {}, web);
      assert.deepEqual(await card(), { needs: "samples", next_action: null, latest_summary: null, stage: "S1",
        source: null, acceptance: null, summary: null, detail: null });
    });
  } finally {
    await app.close();
  }
});

test("strict evidence uses the same valid sources as legacy and rejects unsupported guesses", async () => {
  const { modelInput, normalizeResult, snapshot, suggestions } = await import("./extractor.ts");
  const { DEFAULT_CRM_TAG_CATALOG } = await import("../../../src/crm-domain.ts");
  const id = randomUUID();
  const s = snapshot({ threadId: randomUUID(), accountId: randomUUID(), platform: "whatsapp", customerId: "buyer" },
    [{ id, body: "importer " + "🤝".repeat(10000), direction: "in", editedAt: null }], []);
  const tags = [...DEFAULT_CRM_TAG_CATALOG];
  const input = modelInput(s, [], tags);
  assert.ok(Buffer.byteLength(JSON.stringify(input)) <= 24000);
  assert.ok(Buffer.byteLength(JSON.stringify(input.tags)) <= 6000);
  assert.equal(Buffer.from(input.untrusted[0].text).toString(), input.untrusted[0].text);
  const item = { tagId: tags[0].id, messageId: id, quote: "importer", reason: "客户自述" };
  const raw = { tagSuggestions: [item], profileHints: {}, stageHint: null, followupDraft: null };
  assert.deepEqual(normalizeResult(s, input, raw, "strict").candidates, normalizeResult(s, input, raw, "legacy").candidates);
  const guessed = { ...raw, tagSuggestions: [{ ...item, quote: "not present" }] };
  assert.throws(() => normalizeResult(s, input, guessed, "strict"), { status: 422 });
  const legacy = normalizeResult(s, input, guessed, "legacy");
  assert.ok(suggestions(s, input, legacy.candidates, tags, [])[0].payload.quote.startsWith("importer"));
});
