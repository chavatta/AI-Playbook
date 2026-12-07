// Painel de gestão do projeto (genérico: nome e prefixo de ADR vêm de gestao/projeto.json). Sem dependências. Uso: node gestao/serve.mjs  → http://localhost:4317
// Só lê arquivos do repo (somente leitura) e escuta em 127.0.0.1.
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import os from 'node:os'
import crypto from 'node:crypto'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PORT = Number(process.env.GESTAO_PORT || 4317)
const rd = (p) => { try { return fs.readFileSync(path.join(ROOT, p), 'utf8') } catch { return null } }
const ls = (p) => { try { return fs.readdirSync(path.join(ROOT, p)) } catch { return [] } }

function projeto() { try { return JSON.parse(rd('gestao/projeto.json') || '{}') } catch { return {} } }

function adrs() {
  const pre = String(projeto().adr_prefixo || 'ADR').replace(/[^A-Za-z0-9_-]/g, '')
  const re = new RegExp(`^${pre}-D\\d+`)
  return ls('docs/adr').filter((f) => re.test(f)).map((f) => {
    const t = rd('docs/adr/' + f) || ''
    return {
      id: f.match(/D\d+/)[0],
      titulo: (t.match(/^# (.+)$/m) || [, f])[1].replace(/^D\d+: /, ''),
      status: (t.match(/\*\*Status:\*\* (.+)/) || [, '?'])[1],
    }
  }).sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)))
}

function runLog(txt) {
  if (!txt) return []
  return txt.split('\n').filter((l) => /^\|\s*\d{4}-\d{2}-\d{2}/.test(l)).map((l) => {
    const c = l.split('|').map((s) => s.trim()).slice(1, -1)
    return { ts: c[0], agent: c[1], event: c[2], status: c[3], ref: c[4] }
  })
}

function tasks() {
  return ls('tasks').filter((d) => d !== '_TEMPLATE' && fs.existsSync(path.join(ROOT, 'tasks', d, 'brief.md'))).map((id) => {
    const brief = rd(`tasks/${id}/brief.md`) || ''
    const log = runLog(rd(`tasks/${id}/run-log.md`))
    const pick = (k) => (brief.match(new RegExp(`\\*\\*${k}:\\*\\*\\s*([^\\n]+)`)) || [, ''])[1].trim()
    const obj = (brief.match(/## Objetivo[^\n]*\n+([^\n]+)/) || [, ''])[1].trim()
    const last = log[log.length - 1]
    const done = log.some((e) => e.event === 'done')
    const blocked = !done && last && (last.event === 'blocked' || last.status === 'blocked')
    return {
      id, objetivo: obj, complexidade: pick('Complexidade'), sensivel: pick('Sensível \\(security gate\\)'),
      estado: done ? 'done' : blocked ? 'blocked' : last ? 'em curso' : 'novo',
      artifacts: ls(`tasks/${id}/artifacts`), decisions: !!rd(`tasks/${id}/decisions.md`), log,
    }
  })
}

// Subagentes podem rodar em worktrees (git worktree): cada um grava o próprio spool. Lê todos.
function worktrees() {
  try {
    const out = execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd: ROOT, encoding: 'utf8', timeout: 3000 })
    return out.split('\n').filter((l) => l.startsWith('worktree ')).map((l) => l.slice(9).trim()).filter((p) => path.resolve(p) !== ROOT)
  } catch { return [] }
}

function events(taskIds) {
  const wts = worktrees()
  const extra = wts.map((w) => path.relative(ROOT, path.join(w, '.claude', 'telemetry-spool.jsonl')))
  const origem = new Map(wts.map((w, i) => [extra[i], path.basename(w)]))
  const files = [...taskIds.map((t) => `tasks/${t}/telemetry.jsonl`), '.claude/telemetry-spool.jsonl', ...extra]
  const out = []
  for (const f of files) {
    const t = rd(f)
    if (!t) continue
    const wt = origem.get(f)
    for (const l of t.split('\n').slice(-400)) { try { const e = JSON.parse(l); if (wt) e._wt = wt; out.push(e) } catch {} }
  }
  const vistos = new Set()
  const uniq = out.filter((e) => { const k = e.event_id || `${e.ts}|${e.type}`; if (vistos.has(k)) return false; vistos.add(k); return true })
  for (const e of uniq) if (e.type === 'subagent.start' && e.data && e.data.agent_id) SUBS.set(e.data.agent_id, e.data.agent_type || e.data.role || 'subagente')
  return uniq.sort((a, b) => String(a.ts).localeCompare(String(b.ts))).slice(-500)
}

// O envelope traz `agent` como objeto (AgentRef: agent_name/role/...) ou string; a sessão principal vem sem agente.
// agent_id -> tipo, aprendido nos subagent.start (o subagent.stop só traz o agent_id)
const SUBS = new Map()

function agentName(e) {
  const a = e.agent
  if (typeof a === 'string' && a) return a
  if (a && typeof a === 'object' && (a.agent_name || a.role)) return a.agent_name || a.role
  const d = e.data || {}
  return d.agent_type || (typeof d.agent === 'string' ? d.agent : '') || (d.agent_id && SUBS.get(d.agent_id)) || (e._wt ? `worktree ${e._wt}` : '')
}

const corta = (t, n = 140) => { const s = String(t ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s }

// O que está acontecendo: últimas ações de qualquer sessão (com ou sem workflow), já resumidas para leitura.
function atividade(evs) {
  const lista = []
  for (const e of evs) {
    const d = e.data || {}
    const t = d.target || {}
    let acao = '', alvo = '', ok = null
    switch (e.type) {
      case 'tool.pre': continue
      case 'tool.post':
      case 'tool.fail':
        acao = d.tool_name || 'ferramenta'
        alvo = t.description || t.command || t.command_head || t.path || t.url || t.pattern || t.subagent_type
          || (t.mcp ? `${t.mcp.server}/${t.mcp.tool}` : '') || d.input_preview || ''
        ok = e.type === 'tool.post' && !(typeof d.exit_code === 'number' && d.exit_code !== 0)
        break
      case 'prompt.submit': acao = 'prompt'; alvo = d.preview || ''; break
      case 'subagent.start': acao = 'subagente iniciou'; alvo = d.agent_type || agentName(e); break
      case 'subagent.stop': acao = 'subagente terminou'; alvo = d.agent_type || agentName(e); break
      case 'session.start': acao = 'sessão iniciada'; break
      case 'session.end': acao = 'sessão encerrada'; break
      case 'permission.request': acao = 'aguardando permissão'; alvo = d.tool_name || ''; ok = false; break
      case 'notification': acao = 'notificação'; alvo = d.message || d.preview || ''; break
      case 'limit.hit': acao = 'limite de uso atingido'; ok = false; break
      case 'compact': acao = 'contexto compactado'; break
      case 'error': acao = 'erro'; alvo = d.code || d.message || ''; ok = false; break
      default: acao = e.type; alvo = d.preview || ''
    }
    lista.push({ ts: e.ts, agente: agentName(e) || 'sessão principal', acao, alvo: corta(alvo), ok })
  }
  const abertos = new Map()
  for (const e of evs) {
    const id = e.data && e.data.agent_id
    if (!id) continue
    if (e.type === 'subagent.start') abertos.set(id, { tipo: agentName(e), desde: e.ts })
    if (e.type === 'subagent.stop') abertos.delete(id)
  }
  const rodando = [...abertos.values()].filter((a) => Date.now() - Date.parse(a.desde) < 2 * 3600e3)
  const ult = evs[evs.length - 1]
  const seg = ult ? Math.round((Date.now() - Date.parse(ult.ts)) / 1000) : null
  const aguardando = ult && ult.type === 'permission.request'
  return {
    estado: !ult ? 'sem eventos' : aguardando ? 'aguardando você' : (seg < 120 || rodando.length) ? 'trabalhando' : 'parado',
    subagentes: rodando,
    ultimo_ha_seg: seg,
    acoes: lista.slice(-40).reverse(),
  }
}

function agents(evs) {
  const names = ls('.claude/agents').filter((f) => f.endsWith('.md')).map((f) => f.replace(/\.md$/, ''))
  const st = {}
  for (const n of names) st[n] = { nome: n, estado: 'ocioso', ultimo: null, execucoes: 0, ferramentas: 0 }
  const now = Date.now()
  for (const e of evs) {
    const a = agentName(e) || (e.type && e.type.startsWith('tool.') ? 'sessão principal' : '')
    if (!a) continue
    const s = (st[a] ||= { nome: a, estado: 'ocioso', ultimo: null, execucoes: 0, ferramentas: 0 })
    s.ultimo = e.ts
    if (e.type === 'subagent.start') { s.estado = 'ativo'; s.execucoes++ }
    if (e.type === 'subagent.stop') s.estado = 'ocioso'
    if (String(e.type).startsWith('tool.')) s.ferramentas++
    if (s.estado === 'ativo' && now - Date.parse(e.ts) > 30 * 60e3) s.estado = 'ocioso'
  }
  return Object.values(st)
}

// ---------------------------------------------------------------- tokens e custo
// Fonte: transcrições do Claude Code (~/.claude/projects/<caminho com / trocado por ->/**/*.jsonl), da raiz e de cada
// worktree, inclusive as dos subagentes. Cada chamada ao modelo aparece em várias linhas com o mesmo message.id:
// conta uma vez, com o maior output_tokens (mesmo método do scripts/telemetria/relatorio-custos.mjs, ADR-009).
// Preços: scripts/telemetria/precos.json (USD por milhão). Em assinatura é custo equivalente de API, não fatura.
const PRECOS_PADRAO = { modelos: {
  'claude-fable-5': { entrada: 10, escrita_5m: 12.5, escrita_1h: 20, releitura: 1, saida: 50 },
  'claude-opus-5': { entrada: 5, escrita_5m: 6.25, escrita_1h: 10, releitura: 0.5, saida: 25 },
  'claude-opus-5-5': { entrada: 4, escrita_5m: 5, escrita_1h: 8, releitura: 0.2, saida: 20 },
  'claude-sonnet-5': { entrada: 2, escrita_5m: 2.5, escrita_1h: 4, releitura: 0.2, saida: 10 },
  'claude-haiku-5-5': { entrada: 0.1, escrita_5m: 0.125, escrita_1h: 0.2, releitura: 0.01, saida: 0.5 },
} }
function precos() { try { const p = JSON.parse(rd('scripts/telemetria/precos.json') || 'null'); return p && p.modelos ? p : PRECOS_PADRAO } catch { return PRECOS_PADRAO } }
function precoDe(modelo, tabela) {
  let melhor = null
  for (const k of Object.keys(tabela.modelos || {})) if (String(modelo).startsWith(k) && (!melhor || k.length > melhor.length)) melhor = k
  return melhor ? tabela.modelos[melhor] : null
}
const slug = (p) => p.replace(/[\\/:.]/g, '-')
function arquivosJsonl(dir, out = []) {
  let ents = []
  try { ents = fs.readdirSync(dir, { withFileTypes: true }) } catch { return out }
  for (const e of ents) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) arquivosJsonl(p, out)
    else if (e.name.endsWith('.jsonl')) out.push(p)
  }
  return out
}
const CACHE_TX = new Map() // arquivo -> { chave, chamadas }
function chamadasDe(arq) {
  let st
  try { st = fs.statSync(arq) } catch { return [] }
  const chave = `${st.size}:${st.mtimeMs}`
  const c = CACHE_TX.get(arq)
  if (c && c.chave === chave) return c.chamadas
  const porId = new Map()
  let txt = ''
  try { txt = fs.readFileSync(arq, 'utf8') } catch { return [] }
  for (const l of txt.split('\n')) {
    if (!l.includes('"usage"')) continue
    let o; try { o = JSON.parse(l) } catch { continue }
    const m = o.message
    if (o.type !== 'assistant' || !m || !m.usage || m.model === '<synthetic>') continue
    const u = m.usage, id = m.id || o.uuid
    const cc = u.cache_creation || {}
    const atual = porId.get(id)
    const reg = {
      ts: o.timestamp, modelo: m.model, agente: o.agentId ? 'subagente' : 'principal',
      entrada: u.input_tokens || 0, releitura: u.cache_read_input_tokens || 0,
      escrita_5m: cc.ephemeral_5m_input_tokens ?? (cc.ephemeral_1h_input_tokens == null ? (u.cache_creation_input_tokens || 0) : 0),
      escrita_1h: cc.ephemeral_1h_input_tokens || 0,
      saida: Math.max(u.output_tokens || 0, atual ? atual.saida : 0),
    }
    porId.set(id, reg)
  }
  const chamadas = [...porId.values()]
  CACHE_TX.set(arq, { chave, chamadas })
  return chamadas
}
function tokens() {
  const base = path.join(os.homedir(), '.claude', 'projects')
  const raizes = [ROOT, ...worktrees()]
  const arqs = raizes.flatMap((r) => arquivosJsonl(path.join(base, slug(path.resolve(r)))))
  const tabela = precos()
  const tot = { chamadas: 0, entrada: 0, escrita: 0, releitura: 0, saida: 0, custo_usd: 0 }
  const porModelo = {}, hoje = { custo_usd: 0, saida: 0 }, ultimaHora = { custo_usd: 0 }
  const dia = new Date().toISOString().slice(0, 10), umaHora = Date.now() - 3600e3
  let semPreco = 0
  for (const a of arqs) for (const c of chamadasDe(a)) {
    const p = precoDe(c.modelo, tabela)
    const custo = p ? (c.entrada * p.entrada + c.escrita_5m * p.escrita_5m + c.escrita_1h * p.escrita_1h + c.releitura * p.releitura + c.saida * p.saida) / 1e6 : 0
    if (!p) semPreco++
    const escrita = c.escrita_5m + c.escrita_1h
    tot.chamadas++; tot.entrada += c.entrada; tot.escrita += escrita; tot.releitura += c.releitura; tot.saida += c.saida; tot.custo_usd += custo
    const pm = (porModelo[c.modelo] ||= { modelo: c.modelo, chamadas: 0, entrada: 0, escrita: 0, releitura: 0, saida: 0, custo_usd: 0 })
    pm.chamadas++; pm.entrada += c.entrada; pm.escrita += escrita; pm.releitura += c.releitura; pm.saida += c.saida; pm.custo_usd += custo
    if (String(c.ts).startsWith(dia)) { hoje.custo_usd += custo; hoje.saida += c.saida }
    if (Date.parse(c.ts) > umaHora) ultimaHora.custo_usd += custo
  }
  return {
    transcricoes: arqs.length, total: tot, hoje, ultima_hora: ultimaHora, sem_preco: semPreco,
    por_modelo: Object.values(porModelo).sort((a, b) => b.custo_usd - a.custo_usd),
    nota: 'Custo equivalente de API (precos.json). Na assinatura não é fatura: serve para comparar e para ver o ritmo de consumo.',
  }
}

function state() {
  const t = tasks()
  const ev = events(t.map((x) => x.id))
  return {
    gerado: new Date().toISOString(),
    projeto: projeto(),
    tokens: (() => { try { return tokens() } catch (e) { return { erro: String(e.message || e) } } })(),
    adrs: adrs(), tasks: t, eventos: ev.map((e) => ({ ...e, agent: agentName(e) })), agentes: agents(ev), atividade: atividade(ev),
    telemetria: { configurada: !!(process.env.PLAYBOOK_TELEMETRY_URL) || ev.length > 0, url: process.env.PLAYBOOK_TELEMETRY_URL ? 'definida' : (ev.length ? 'spool com eventos' : 'ausente') },
  }
}

// Acesso externo (Cloudflare Tunnel): local (localhost/127.0.0.1) entra direto; qualquer outro Host exige Basic Auth
// com a senha de GESTAO_SENHA. Sem GESTAO_SENHA, o acesso externo é recusado (falha fechada).
function autorizado(req) {
  const host = String(req.headers.host || '').replace(/:\d+$/, '').toLowerCase()
  if (['localhost', '127.0.0.1', '[::1]'].includes(host) && !req.headers['cf-connecting-ip']) return true
  const senha = process.env.GESTAO_SENHA
  if (!senha) return false
  const m = /^Basic (.+)$/.exec(req.headers.authorization || '')
  if (!m) return false
  const [, pass] = Buffer.from(m[1], 'base64').toString().split(/:(.*)/s)
  const a = Buffer.from(String(pass || '')), b = Buffer.from(senha)
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

http.createServer((req, res) => {
  if (!autorizado(req)) {
    res.writeHead(401, { 'www-authenticate': 'Basic realm="Gestao", charset="UTF-8"', 'content-type': 'text/plain; charset=utf-8' })
    return res.end(process.env.GESTAO_SENHA ? 'Senha necessária' : 'Acesso externo desligado (sem GESTAO_SENHA)')
  }
  if (req.url.startsWith('/api/state')) {
    try {
      const body = JSON.stringify(state())
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      return res.end(body)
    } catch (e) {
      console.error(e)
      res.writeHead(500, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ erro: String(e && e.message || e) }))
    }
  }
  if (req.url === '/' || req.url === '/index.html') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    return res.end(rd('gestao/index.html'))
  }
  res.writeHead(404).end('not found')
}).listen(PORT, '127.0.0.1', () => console.log(`Painel ${projeto().nome || ''}: http://localhost:${PORT}`))
