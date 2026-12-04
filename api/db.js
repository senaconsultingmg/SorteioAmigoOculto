// API intermediária entre o app e o MockAPI.
// O endereço do banco fica na variável de ambiente MOCKAPI_URL (nunca no código nem no navegador).
import { createHash, timingSafeEqual } from "node:crypto";

const ADMIN_HASH = "3c0518245968a08b79ae870b8eaa72cb0e07e114fc67f371e69426fec07b3481";
const ID = "[0-9a-f]{64}";
const PATHS = new RegExp(`^(participantes/${ID}|mensagens/${ID}|config/(geral|mural)|sorteio/atual)$`);

class Fail extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const sha = (s) => createHash("sha256").update(String(s)).digest("hex");
const same = (a, b) => typeof a === "string" && typeof b === "string" && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const str = (v, max) => typeof v === "string" && v.length <= max;

async function mock(suffix = "", method = "GET", body) {
  const base = (process.env.MOCKAPI_URL || "").replace(/\/+$/, "");
  if (!base) throw new Fail(500, "Banco não configurado (variável MOCKAPI_URL).");
  const r = await fetch(base + suffix, { method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body) });
  if (!r.ok) {
    console.error("MockAPI", method, r.status);
    throw new Fail(502, r.status === 404 ? "Recurso não encontrado no MockAPI." : "O banco de dados não respondeu. Tente novamente.");
  }
  return r.json();
}

async function load() {
  const rows = await mock();
  if (!Array.isArray(rows)) throw new Fail(502, "Resposta inesperada do banco de dados.");
  const map = new Map();
  for (const row of rows) {
    if (typeof row.key !== "string" || !PATHS.test(row.key) || map.has(row.key)) continue;
    try { map.set(row.key, { rid: row.id, data: JSON.parse(row.value) }); } catch { console.error("registro ilegível", row.id); }
  }
  return { rows, map };
}

async function save(store, path, data) {
  const value = JSON.stringify(data);
  if (value.length > 150000) throw new Fail(413, "Conteúdo grande demais.");
  const cur = store.map.get(path);
  if (cur) await mock("/" + encodeURIComponent(cur.rid), "PUT", { key: path, value });
  else await mock("", "POST", { key: path, value });
}

async function remove(store, path) {
  for (const row of store.rows.filter((r) => r.key === path)) await mock("/" + encodeURIComponent(row.id), "DELETE");
}

function who(store, cred) {
  if (!cred) return { role: "anon" };
  const hash = sha(cred.token);
  if (cred.id === "admin") { if (same(hash, ADMIN_HASH)) return { role: "admin" }; }
  else {
    const p = store.map.get("participantes/" + cred.id);
    if (p && same(hash, p.data.authHash)) return { role: "user", id: cred.id };
  }
  throw new Fail(401, "E-mail ou senha incorretos.");
}

const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));
const PUBLIC = ["nome", "pub", "presentes", "obs", "inativo", "criado"];
const PRIVATE = [...PUBLIC, "salt", "iv", "priv", "contatoAdmin"];

// cada perfil recebe somente o que pode ver
function view(store, me) {
  const docs = {};
  for (const [path, { data }] of store.map) {
    const [col, id] = path.split("/");
    const mine = me.role === "user" && id === me.id;
    if (col === "config") docs[path] = data;
    else if (col === "participantes") docs[path] = pick(data, me.role === "admin" || mine ? PRIVATE : PUBLIC);
    else if (col === "mensagens") { if (me.role === "admin" || mine) docs[path] = data; }
    else if (me.role === "admin") docs[path] = data;
    else {
      const own = me.role === "user" && data.pares?.[me.id];
      docs[path] = { feito: data.feito, pares: own ? { [me.id]: { u: own.u } } : {} };
    }
  }
  return docs;
}

const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());
const config = (s) => s.map.get("config/geral")?.data || {};
const regLocked = (s) => { const c = config(s); return s.map.has("sorteio/atual") || !!c.travaCadastro || (!!c.autoCadastro && !!c.limiteCadastro && today() > c.limiteCadastro); };
const listLocked = (s) => { const c = config(s); return !!c.travaLista || (!!c.autoLista && !!c.limiteLista && today() > c.limiteLista); };
const gifts = (l) => Array.isArray(l) && l.length <= 30 && l.every((g) => g && str(g.item, 120) && str(g.link, 300));

function newParticipant(store, d) {
  if (regLocked(store)) throw new Fail(403, "O cadastro está encerrado.");
  if (!str(d.nome, 60) || !d.nome.trim() || !str(d.pub, 600) || !str(d.salt, 40) || !str(d.iv, 30) || !str(d.priv, 2500) || !str(d.contatoAdmin, 500) || !str(d.auth, 64) || !gifts(d.presentes))
    throw new Fail(400, "Dados de cadastro inválidos.");
  const nome = d.nome.trim().toLowerCase();
  for (const [path, { data }] of store.map) if (path.startsWith("participantes/") && String(data.nome).trim().toLowerCase() === nome) throw new Fail(409, "Já existe alguém com esse nome.");
  return { ...pick(d, ["nome", "pub", "salt", "iv", "priv", "contatoAdmin"]), presentes: listLocked(store) ? [] : d.presentes, criado: Date.now(), authHash: sha(d.auth) };
}

async function write(store, me, op, path, data) {
  if (typeof path !== "string" || !PATHS.test(path)) throw new Fail(400, "Caminho inválido.");
  if (!["set", "update", "delete"].includes(op)) throw new Fail(400, "Operação inválida.");
  if (op !== "delete" && (!data || typeof data !== "object" || Array.isArray(data))) throw new Fail(400, "Dados inválidos.");
  const [col, id] = path.split("/");
  const cur = store.map.get(path)?.data;
  if (op === "update" && !cur) throw new Fail(404, "Registro não encontrado.");

  if (me.role === "admin") {
    if (op === "delete") return remove(store, path);
    const next = op === "update" ? { ...cur, ...data } : { ...data };
    if (next.auth) { next.authHash = sha(next.auth); delete next.auth; }
    return save(store, path, next);
  }
  if (col === "participantes" && op === "set" && !cur) return save(store, path, newParticipant(store, data));
  if (me.role === "user" && id === me.id) {
    if (col === "participantes" && op === "update") {
      const keys = Object.keys(data);
      if (!keys.every((k) => k === "presentes" || k === "obs")) throw new Fail(403, "Sem permissão.");
      if (listLocked(store)) throw new Fail(403, "A lista de presentes está travada.");
      if (("presentes" in data && !gifts(data.presentes)) || ("obs" in data && !str(data.obs, 1000))) throw new Fail(400, "Dados inválidos.");
      return save(store, path, { ...cur, ...data });
    }
    if (col === "mensagens" && op === "set") {
      // o participante só acrescenta uma mensagem própria ao fim da conversa
      const old = cur?.lista || [], l = data.lista;
      const ok = Array.isArray(l) && l.length === Math.min(old.length + 1, 20) && l[l.length - 1]?.de === "p" &&
        JSON.stringify(l.slice(0, -1)) === JSON.stringify(old.slice(old.length - (l.length - 1)));
      if (!ok) throw new Fail(409, "A conversa mudou. Tente enviar novamente.");
      return save(store, path, { lista: l, pendente: true });
    }
  }
  throw new Fail(403, "Sem permissão para esta ação.");
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  try {
    // GET serve apenas para conferir se o banco responde; não devolve dados
    if (req.method === "GET") { await load(); return res.status(200).json({ ok: true }); }
    if (req.method !== "POST") throw new Fail(405, "Método não permitido.");
    const { op, path, data, cred } = req.body || {};
    const store = await load();
    const me = who(store, cred);
    if (op === "sync") return res.status(200).json({ docs: view(store, me) });
    await write(store, me, op, path, data);
    return res.status(200).json({ ok: true });
  } catch (e) {
    if (!(e instanceof Fail)) console.error(e);
    return res.status(e.status || 500).json({ error: e instanceof Fail ? e.message : "Erro no servidor." });
  }
}
