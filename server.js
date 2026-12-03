process.env.TZ = 'America/Sao_Paulo';

const express = require('express');
const session = require('express-session');
const path = require('path');
const fs = require('fs');
const net = require('net');
const { exec } = require('child_process');
const multer = require('multer');

process.on('uncaughtException', (err) => console.error('[ANTI-CRASH]', err.message));
process.on('unhandledRejection', (err) => console.error('[ANTI-CRASH PROMISE]', err));

const app = express();

const URL_GLPI_CHAMADO = 'https://glpi.cstbh.com.br/Form/Render/4?token=DETevjeUeRGCXLQ63FmHdj92pvP8KXCbbYHHoHGk';

const EQUIPE_TI_OFICIAL = [
  'wesley.lima',
  'rafael.silva',
  'romulo.evangelista',
  'admsuporte',
  'admin',
  'wesley',
  'lide'
];

function ehUsuarioTI(login) {
  const limpo = String(login || '').trim().replace(/^CST\\/i, '').replace(/@cst\.local$/i, '').toLowerCase();
  return EQUIPE_TI_OFICIAL.includes(limpo);
}

function formatarEntidadeAD(val) {
  if (!val) return "CST";
  const s = String(val).trim();
  if (s === "REDE") return "INFRA / REDE";
  if (!s.includes("DC=") && !s.includes("OU=")) return s;
  const matches = [...s.matchAll(/OU=([^,]+)/g)].map(m => m[1]).filter(v => v !== "COMPUTADORES" && v !== "EMPRESAS");
  if (matches.length >= 2) return matches[0] + " • " + matches[1];
  return matches[0] || "CST";
}

const filaAuthAD = new Map();
const resAuthAD = new Map();
const filaComandos = new Map();

const chamadasAtivasN2P = new Map();
const historicoEventosN2P = [];
const estadoAnteriorRCon = new Map();

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.use(express.urlencoded({ extended: true, limit: "50mb" }));
app.use(express.json({ limit: "50mb" }));
app.use(express.static(path.join(__dirname, 'public')));

app.use(session({
  secret: 'cst-rmm-cloud-secret-key',
  resave: false,
  saveUninitialized: true
}));

// ---------------- INJETOR AUTOMÁTICO DE MENU ADMIN, RASTREADOR E UI DE ATIVOS ----------------
app.use((req, res, next) => {
  const originalRender = res.render;
  res.render = function (view, options, callback) {
    originalRender.call(this, view, options, function (err, html) {
      if (err) {
        if (callback) return callback(err);
        return next(err);
      }
      if (typeof html === 'string' && req.session && req.session.user) {
        const isAdmin = req.session.user.perfil === 'admin' && ehUsuarioTI(req.session.user.login);
        let injetar = '';

        // 1. Barra de navegação exclusiva da TI
        if (isAdmin && (view === 'admin' || view === 'admin-maquina' || view === 'admin-dashboard')) {
          injetar += `
            <div id="cst-ti-nav-bar" style="background:#09101f;border-bottom:1px solid #1e293b;padding:10px 24px;display:flex;align-items:center;justify-content:space-between;font-family:'Segoe UI',sans-serif;position:sticky;top:0;z-index:99999;">
              <div style="display:flex;align-items:center;gap:12px;">
                <span style="color:#38bdf8;font-weight:700;font-size:14px;margin-right:8px;">🛡️ CST RMM • Central TI</span>
                <a href="/admin" style="text-decoration:none;padding:6px 14px;border-radius:8px;font-size:13px;font-weight:600;color:#38bdf8;background:rgba(56,189,248,0.14);border:1px solid rgba(56,189,248,0.4);">📊 Painel Admin</a>
                <a href="/admin/logs" style="text-decoration:none;padding:6px 14px;border-radius:8px;font-size:13px;font-weight:600;color:#e2e8f0;background:#1e293b;border:1px solid #334155;">📋 Logs & Auditoria</a>
              </div>
              <div style="font-size:12px;color:#94a3b8;">
                Admin: <strong style="color:#f8fafc;">${req.session.user.login}</strong>
              </div>
            </div>
          `;
        }

        // 2. Melhoria visual dos Ativos (Botão X no modal, remoção de exemplos fictícios, Editar e Excluir)
        if (isAdmin && (view === 'admin' || view === 'admin-dashboard')) {
          injetar += `<script src="/js/ativos-manager.js" defer></script>`;
        }

        // 3. Rastreador real de cliques em todas as telas
        if (view !== 'admin-logs' && view !== 'login') {
          injetar += `
            <script>
              document.addEventListener('click', function (e) {
                const el = e.target.closest('button, a, [data-acao], input[type="submit"]');
                if (!el) return;
                const texto = (el.innerText || el.value || el.title || el.id || 'Elemento').trim().replace(/\\s+/g, ' ');
                const payload = JSON.stringify({
                  pagina: window.location.pathname,
                  elemento: texto,
                  idElemento: el.id || '',
                  href: el.getAttribute('href') || '',
                  tipo: el.tagName.toLowerCase()
                });
                if (navigator.sendBeacon) {
                  navigator.sendBeacon('/api/auditoria/clique', new Blob([payload], { type: 'application/json' }));
                } else {
                  fetch('/api/auditoria/clique', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: payload, keepalive: true }).catch(function(){});
                }
              }, true);
            </script>
          `;
        }

        if (injetar) {
          if (html.includes('<body')) {
            html = html.replace(/(<body[^>]*>)/i, `$1\n${injetar}`);
          } else {
            html = injetar + html;
          }
        }
      }

      if (callback) return callback(null, html);
      res.send(html);
    });
  };
  next();
});

const DATA_DIR = path.join(__dirname, 'data');
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

function lerJson(arquivo, padrao) {
  const full = path.join(DATA_DIR, arquivo);
  try {
    if (!fs.existsSync(full)) {
      fs.writeFileSync(full, JSON.stringify(padrao, null, 2));
      return padrao;
    }
    return JSON.parse(fs.readFileSync(full, 'utf8'));
  } catch (e) {
    return padrao;
  }
}

function salvarJson(arquivo, dados) {
  try {
    fs.writeFileSync(path.join(DATA_DIR, arquivo), JSON.stringify(dados, null, 2));
  } catch (e) {}
}

let estacoes = lerJson('estacoes.json', []);
let ativos = lerJson('ativos.json', []);
let ramaisPabx = lerJson('ramais.json', []);
let configPabx = lerJson('config.json', { ipCentral: '192.168.102.1', modelo: 'Central PABX IP - Intelbras Impacta / SIP' });
let logsPabx = lerJson('logs_pabx.json', []);
let logsAuditoria = lerJson('auditoria.json', []);
let ligacoesAtivas = [];
let comandosPendentes = {};
let resultadosComandos = {};

// Remove automaticamente qualquer registro fictício de exemplo dos ativos
if (Array.isArray(ativos)) {
  const antes = ativos.length;
  ativos = ativos.filter(a => !/^Exemplo\s*[12]/i.test(String(a.colaborador || '').trim()));
  if (ativos.length !== antes) salvarJson('ativos.json', ativos);
}

if (Array.isArray(estacoes)) {
  estacoes.forEach(e => { e.entidade = formatarEntidadeAD(e.entidade); });
}

// ---------------- MOTOR DE AUDITORIA REAL ----------------
function extrairIpReq(req) {
  return (req.headers['x-forwarded-for'] || req.ip || '').replace('::ffff:', '').split(',')[0].trim() || 'Local';
}

function registrarAuditoria({ nivel = 'Informação', eventId = 1000, categoria = 'Sistema', usuario = 'Sistema', perfil = 'Sistema', estacao = '-', ip = '-', acao = '', detalhes = '', dadosExtras = {} }) {
  const agora = new Date();
  const evento = {
    uid: 'evt_' + agora.getTime() + '_' + Math.floor(Math.random() * 10000),
    nivel,
    eventId,
    categoria,
    dataHora: agora.toLocaleString('pt-BR', { hour12: false }),
    timestamp: agora.toISOString(),
    usuario,
    perfil,
    estacao,
    ip,
    acao,
    detalhes,
    dadosExtras
  };
  logsAuditoria.unshift(evento);
  if (logsAuditoria.length > 2500) logsAuditoria = logsAuditoria.slice(0, 2500);
  salvarJson('auditoria.json', logsAuditoria);
  return evento;
}

const uploadDir = path.join(__dirname, 'public/uploads/ativos');
if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });

const storageAtivos = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadDir),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname || '.jpg') || '.jpg';
    cb(null, Date.now() + '-' + file.fieldname + Math.round(Math.random() * 1e5) + ext);
  }
});
const uploadAtivos = multer({ storage: storageAtivos, limits: { fileSize: 25 * 1024 * 1024 } });

function autenticar(req, res, next) {
  if (req.session && req.session.user) return next();
  res.redirect('/login');
}

function apenasTI(req, res, next) {
  if (!req.session || !req.session.user) return res.redirect('/login');
  const login = req.session.user.login || req.session.user;
  if (!ehUsuarioTI(login) || req.session.user.perfil !== 'admin') {
    registrarAuditoria({
      nivel: 'Crítico',
      eventId: 4625,
      categoria: 'Segurança / Acesso Negado',
      usuario: login,
      perfil: 'Colaborador',
      ip: extrairIpReq(req),
      acao: 'Tentativa de acesso não autorizado à área restrita TI',
      detalhes: `Rota bloqueada: ${req.originalUrl}`,
      dadosExtras: { rota: req.originalUrl, metodo: req.method }
    });
    return res.redirect('/');
  }
  return next();
}

// ---------------- ROTAS WEB & LOGIN ----------------

app.get('/login', (req, res) => res.render('login', { erro: null }));

app.post('/login', (req, res) => {
  try {
    const b = req.body || {};
    const login = b.login || b.usuario || b.username || b.user || '';
    const senha = b.senha || b.password || b.pass || '';
    const u = String(login).trim().replace(/^CST\\/i, "").replace(/@cst\.local$/i, "");
    const clientIp = extrairIpReq(req);
    const estMatch = (estacoes || []).find(e => e.ip === clientIp || (e.usuario && e.usuario.toLowerCase().includes(u.toLowerCase())));
    const hostOrigem = estMatch ? estMatch.hostname : 'Estação Web';

    if (!u || !senha) {
      return res.render('login', { erro: "Informe usuário e senha." });
    }

    const isAdmin = ehUsuarioTI(u);

    if (isAdmin && senha.length >= 4) {
      req.session.user = { login: u, perfil: "admin" };
      registrarAuditoria({
        nivel: 'Sucesso',
        eventId: 4672,
        categoria: 'Autenticação Admin TI',
        usuario: u,
        perfil: 'Admin TI',
        estacao: hostOrigem,
        ip: clientIp,
        acao: 'Login Administrativo Efetuado',
        detalhes: 'Acesso concedido ao Painel Administrativo TI',
        dadosExtras: { userAgent: req.headers['user-agent'] }
      });
      return res.redirect("/admin");
    }

    const agora = Date.now();
    const temAgenteOnline = (estacoes || []).some(e => e.ultimaVez && (agora - new Date(e.ultimaVez).getTime()) < 30000);

    if (!temAgenteOnline) {
      const perfilFinal = isAdmin ? "admin" : "colaborador";
      req.session.user = { login: u, perfil: perfilFinal };
      registrarAuditoria({
        nivel: 'Sucesso',
        eventId: 4624,
        categoria: 'Autenticação Portal',
        usuario: u,
        perfil: isAdmin ? 'Admin TI' : 'Colaborador',
        estacao: hostOrigem,
        ip: clientIp,
        acao: 'Login Efetuado no Portal',
        detalhes: 'Sessão iniciada com sucesso',
        dadosExtras: { modo: 'direto' }
      });
      return res.redirect(isAdmin ? "/admin" : "/");
    }

    const reqId = "auth_" + Date.now() + "_" + Math.round(Math.random() * 1000);
    filaAuthAD.set(reqId, { id: reqId, usuario: u, senha });

    let tentativas = 0;
    const iv = setInterval(() => {
      tentativas++;
      if (resAuthAD.has(reqId)) {
        clearInterval(iv);
        const r = resAuthAD.get(reqId);
        resAuthAD.delete(reqId);
        if (!r.ok) {
          registrarAuditoria({
            nivel: 'Aviso',
            eventId: 4625,
            categoria: 'Falha de Logon AD',
            usuario: u,
            perfil: isAdmin ? 'Admin TI' : 'Colaborador',
            estacao: hostOrigem,
            ip: clientIp,
            acao: 'Falha na autenticação Active Directory',
            detalhes: r.motivo || 'Usuário ou senha inválidos no AD',
            dadosExtras: { motivo: r.motivo }
          });
          return res.render("login", { erro: r.motivo || "Usuário ou senha inválidos no Active Directory." });
        }
        const perfilFinal = isAdmin ? "admin" : "colaborador";
        req.session.user = { login: u, perfil: perfilFinal };
        registrarAuditoria({
          nivel: 'Sucesso',
          eventId: 4624,
          categoria: 'Autenticação AD',
          usuario: u,
          perfil: isAdmin ? 'Admin TI' : 'Colaborador',
          estacao: hostOrigem,
          ip: clientIp,
          acao: 'Login AD Autenticado com Sucesso',
          detalhes: `Redirecionado para ${perfilFinal === 'admin' ? '/admin' : '/'}`,
          dadosExtras: { validadoVia: 'Active Directory' }
        });
        return res.redirect(perfilFinal === "admin" ? "/admin" : "/");
      }
      if (tentativas >= 24) {
        clearInterval(iv);
        filaAuthAD.delete(reqId);
        const perfilFinal = isAdmin ? "admin" : "colaborador";
        req.session.user = { login: u, perfil: perfilFinal };
        registrarAuditoria({
          nivel: 'Informação',
          eventId: 4624,
          categoria: 'Autenticação Portal',
          usuario: u,
          perfil: isAdmin ? 'Admin TI' : 'Colaborador',
          estacao: hostOrigem,
          ip: clientIp,
          acao: 'Login Efetuado (Contingência Timeout AD)',
          detalhes: 'Agente AD não respondeu em 6s; sessão liberada',
          dadosExtras: { timeoutAd: true }
        });
        return res.redirect(perfilFinal === "admin" ? "/admin" : "/");
      }
    }, 250);
  } catch (err) {
    console.error('[ERRO LOGIN]', err);
    return res.render('login', { erro: "Erro ao processar login. Tente novamente." });
  }
});

app.get('/', autenticar, (req, res) => {
  const clientIp = extrairIpReq(req);
  const userLogin = req.session.user ? (req.session.user.login || req.session.user) : '';
  const estacaoAlvo = (estacoes || []).find(e => e.ip === clientIp) ||
                      (estacoes || []).find(e => e.usuario && userLogin && e.usuario.toLowerCase().includes(userLogin.toLowerCase())) ||
                      (estacoes || [])[0] || null;
  res.render('colaborador', {
    usuario: req.session.user,
    ipUsuario: clientIp,
    estacaoAlvo,
    estacoes: estacoes || [],
    urlGlpi: URL_GLPI_CHAMADO
  });
});

app.get('/mais-ti', autenticar, (req, res) => {
  const userLogin = req.session.user ? (req.session.user.login || req.session.user) : 'Desconhecido';
  registrarAuditoria({
    nivel: 'Informação',
    eventId: 5002,
    categoria: 'Navegação / GLPI',
    usuario: userLogin,
    perfil: req.session.user.perfil === 'admin' ? 'Admin TI' : 'Colaborador',
    ip: extrairIpReq(req),
    acao: 'Abertura do Portal de Chamados GLPI',
    detalhes: 'Redirecionado para formulário Chamado TI no GLPI',
    dadosExtras: { destino: URL_GLPI_CHAMADO }
  });
  return res.redirect(URL_GLPI_CHAMADO);
});

app.get('/api/minha-estacao', autenticar, (req, res) => {
  const clientIp = extrairIpReq(req);
  const userLogin = req.session.user ? (req.session.user.login || req.session.user) : '';
  const agora = Date.now();
  const lista = (estacoes || []).map(e => ({ ...e, online: (agora - new Date(e.ultimaVez).getTime()) < 25000 }));
  const alvo = lista.find(e => e.usuario && userLogin && e.usuario.toLowerCase().includes(userLogin.toLowerCase())) ||
               lista.find(e => e.ip === clientIp) ||
               lista.find(e => e.online) || lista[0] || null;
  res.json({ ipUsuario: clientIp, alvo, estacoes: lista });
});

app.get('/admin', apenasTI, (req, res) => {
  res.render('admin', { usuario: req.session.user });
});

app.get('/admin/logs', apenasTI, (req, res) => {
  registrarAuditoria({
    nivel: 'Informação',
    eventId: 4672,
    categoria: 'Auditoria TI',
    usuario: req.session.user.login,
    perfil: 'Admin TI',
    ip: extrairIpReq(req),
    acao: 'Acesso à aba Logs & Auditoria',
    detalhes: 'Visualização do console de rastreamento de eventos',
    dadosExtras: { rota: '/admin/logs' }
  });
  res.render('admin-logs', { usuario: req.session.user });
});

app.get('/admin-legado', apenasTI, (req, res) => {
  res.render('admin-dashboard', { usuario: req.session.user, estacoes: estacoes || [], configPabx: configPabx || {} });
});

app.get('/admin/maquina/:hostname', apenasTI, (req, res) => {
  const h = req.params.hostname;
  registrarAuditoria({
    nivel: 'Informação',
    eventId: 5003,
    categoria: 'Acesso Remoto TI',
    usuario: req.session.user.login,
    perfil: 'Admin TI',
    estacao: h,
    ip: extrairIpReq(req),
    acao: `Abertura do console da estação ${h}`,
    detalhes: 'Técnico acessou métricas e ferramentas remotas da máquina',
    dadosExtras: { maquinaAlvo: h }
  });
  const m = (estacoes || []).find(e => e.hostname.toLowerCase() === h.toLowerCase()) || {
    hostname: h, ip: "N/D", usuario: "N/D", so: "Windows",
    disco_c_livre: 0, disco_c_total: 0, disco_c_uso: 0,
    ram_total: "N/D", ram_uso: 0, cpu_uso: 0, programas_abertos: []
  };
  res.render('admin-maquina', { usuario: req.session.user, maquina: m });
});

app.get('/logout', (req, res) => {
  if (req.session && req.session.user) {
    registrarAuditoria({
      nivel: 'Informação',
      eventId: 4634,
      categoria: 'Logoff',
      usuario: req.session.user.login || 'Desconhecido',
      perfil: req.session.user.perfil === 'admin' ? 'Admin TI' : 'Colaborador',
      ip: extrairIpReq(req),
      acao: 'Encerramento de Sessão (Logout)',
      detalhes: 'Usuário saiu do portal',
      dadosExtras: {}
    });
  }
  req.session.destroy(() => res.redirect('/login'));
});

// ---------------- API DE AUDITORIA E RASTREAMENTO DE CLIQUES ----------------

app.post('/api/auditoria/clique', autenticar, (req, res) => {
  const b = req.body || {};
  const userLogin = req.session.user.login || 'Desconhecido';
  const perfil = req.session.user.perfil === 'admin' ? 'Admin TI' : 'Colaborador';
  const clientIp = extrairIpReq(req);
  const estMatch = (estacoes || []).find(e => e.ip === clientIp || (e.usuario && e.usuario.toLowerCase().includes(userLogin.toLowerCase())));

  registrarAuditoria({
    nivel: 'Informação',
    eventId: 5001,
    categoria: 'Interação / Clique UI',
    usuario: userLogin,
    perfil,
    estacao: b.estacao || (estMatch ? estMatch.hostname : '-'),
    ip: clientIp,
    acao: `Clique: ${String(b.elemento || 'Botão/Link').slice(0, 80)}`,
    detalhes: `Página: ${b.pagina || '/'} • Tipo: ${b.tipo || 'click'}`,
    dadosExtras: {
      pagina: b.pagina || '/',
      elemento: b.elemento || '',
      idElemento: b.idElemento || '',
      href: b.href || ''
    }
  });
  res.json({ ok: true });
});

app.get('/api/admin/logs', apenasTI, (req, res) => {
  const agora = Date.now();
  const estacoesOnline = (estacoes || []).filter(e => e.ultimaVez && (agora - new Date(e.ultimaVez).getTime()) < 25000).length;
  res.json({
    eventos: logsAuditoria,
    resumo: {
      total: logsAuditoria.length,
      logins: logsAuditoria.filter(e => e.eventId === 4624 || e.eventId === 4672).length,
      acoesRemotas: logsAuditoria.filter(e => e.eventId === 5100 || e.eventId === 5101).length,
      alertasCriticos: logsAuditoria.filter(e => e.nivel === 'Crítico' || e.nivel === 'Aviso').length,
      agentesOnline: estacoesOnline
    }
  });
});

app.delete('/api/admin/logs', apenasTI, (req, res) => {
  logsAuditoria = [];
  registrarAuditoria({
    nivel: 'Aviso',
    eventId: 1102,
    categoria: 'Auditoria Limpa',
    usuario: req.session.user.login,
    perfil: 'Admin TI',
    ip: extrairIpReq(req),
    acao: 'Histórico de logs de auditoria limpo pelo Administrador',
    detalhes: 'Registro de auditoria reiniciado (Evento 1102)',
    dadosExtras: {}
  });
  res.json({ ok: true });
});

// ---------------- ROTAS RMM E AGENTE ----------------

app.post('/api/agente/checkin', (req, res) => {
  const dados = req.body || {};
  if (!dados.hostname) return res.status(400).json({ erro: 'hostname obrigatorio' });
  const agora = new Date().toISOString();
  const idx = estacoes.findIndex(e => e.hostname.toLowerCase() === dados.hostname.toLowerCase());
  const historicoAnterior = idx !== -1 && Array.isArray(estacoes[idx].historico) ? estacoes[idx].historico : [];
  const novoPonto = {
    hora: new Date().toLocaleTimeString('pt-BR', { hour12: false }),
    cpu: Number(dados.cpu_uso || 0),
    ram: Number(dados.ram_uso || 0),
    disco: Number(dados.disco_c_uso || 0)
  };
  const historico = [...historicoAnterior.slice(-19), novoPonto];
  const registro = {
    hostname: dados.hostname,
    entidade: formatarEntidadeAD(dados.entidade || 'CST'),
    tipo: dados.tipo || 'Desktop',
    usuario: dados.usuario || 'Desconhecido',
    so: dados.so || 'Windows',
    processador: dados.processador || 'CPU',
    ram_total: dados.ram_total || '8 GB',
    ram_uso: Number(dados.ram_uso || 0),
    cpu_uso: Number(dados.cpu_uso || 0),
    disco_c_livre: Number(dados.disco_c_livre || 0),
    disco_c_total: Number(dados.disco_c_total || 0),
    disco_c_uso: Number(dados.disco_c_uso || 0),
    ramal: idx !== -1 && estacoes[idx].ramal ? estacoes[idx].ramal : (dados.ramal || '-'),
    ip: dados.ip || req.ip.replace('::ffff:', ''),
    ultimaVez: agora,
    programas_abertos: Array.isArray(dados.programas_abertos) ? dados.programas_abertos : [],
    historico
  };
  if (idx !== -1) estacoes[idx] = registro; else estacoes.push(registro);
  salvarJson('estacoes.json', estacoes);
  const hostKey = String(dados.hostname).trim().toUpperCase();
  const fila = comandosPendentes[hostKey] || [];
  comandosPendentes[hostKey] = [];
  res.json({ ok: true, comandos: fila });
});

app.post('/api/agente/sync', (req, res) => {
  const dados = req.body || {};
  if (!dados.hostname) return res.status(400).json({ erro: 'hostname obrigatorio' });
  if (dados.entidade) dados.entidade = formatarEntidadeAD(dados.entidade);

  if (Array.isArray(dados.chamadas_n2p)) {
    const prev = chamadasAtivasN2P.get(dados.hostname);
    if (dados.chamadas_n2p.length > 0) {
      if (!prev || prev.chamadas.length === 0) {
        dados.chamadas_n2p.forEach(c => {
          historicoEventosN2P.unshift({
            horario: new Date().toLocaleTimeString("pt-BR"),
            evento: c.ramal,
            detalhes: "Ligação iniciada com " + c.destino
          });
        });
      }
      chamadasAtivasN2P.set(dados.hostname, { ts: Date.now(), chamadas: dados.chamadas_n2p });
    } else if (prev && prev.chamadas.length > 0) {
      historicoEventosN2P.unshift({
        horario: new Date().toLocaleTimeString("pt-BR"),
        evento: dados.usuario || dados.hostname,
        detalhes: "Chamada encerrada"
      });
      chamadasAtivasN2P.delete(dados.hostname);
    }
  }

  const idx = estacoes.findIndex(e => (e.hostname || "").toLowerCase() === (dados.hostname || "").toLowerCase());
  const reg = { ...dados, ultimaVez: new Date().toISOString() };
  if (idx >= 0) estacoes[idx] = { ...estacoes[idx], ...reg };
  else estacoes.push(reg);

  const hostKey = String(dados.hostname).trim().toUpperCase();
  const pendentesMap = filaComandos.get(hostKey) || [];
  filaComandos.delete(hostKey);
  const pendentesObj = comandosPendentes[hostKey] || [];
  comandosPendentes[hostKey] = [];

  res.json({
    ok: true,
    comandos: [...pendentesMap, ...pendentesObj],
    auth_reqs: Array.from(filaAuthAD.values())
  });
});

app.post("/api/agente/auth-resultado", (req, res) => {
  const { id, ok, ehTI, motivo } = req.body || {};
  if (id) {
    if (!ok && String(motivo || '').includes('ValidateCredentials')) {
      return res.json({ ok: true, ignored: true });
    }
    resAuthAD.set(id, { ok: Boolean(ok), ehTI: Boolean(ehTI), motivo });
    filaAuthAD.delete(id);
  }
  res.json({ ok: true });
});

app.post('/api/agente/resultado', (req, res) => {
  const { id, hostname, acao, sucesso, saida } = req.body || {};
  if (id) {
    const prev = resultadosComandos[id] || {};
    resultadosComandos[id] = {
      id,
      hostname,
      acao,
      concluido: true,
      sucesso: Boolean(sucesso),
      saida: saida || 'Comando executado com sucesso.',
      finalizadoEm: new Date().toLocaleTimeString('pt-BR', { hour12: false })
    };
    registrarAuditoria({
      nivel: Boolean(sucesso) ? 'Sucesso' : 'Crítico',
      eventId: 5101,
      categoria: 'Retorno Agente RMM',
      usuario: prev.solicitadoPor || 'Agente SYSTEM',
      perfil: prev.perfilSolicitante || 'Sistema',
      estacao: hostname || '-',
      ip: prev.ipSolicitante || '-',
      acao: `Concluído: ${acao}`,
      detalhes: String(saida || '').split('\n')[0].slice(0, 140),
      dadosExtras: { cmdId: id, acao, sucesso: Boolean(sucesso), saidaCompleta: saida }
    });
  }
  res.json({ ok: true });
});

app.get('/api/estacoes', autenticar, (req, res) => {
  const agora = Date.now();
  res.json((estacoes || []).map(e => ({ ...e, online: (agora - new Date(e.ultimaVez).getTime()) < 20000 })));
});

app.post('/api/estacoes/:hostname/ramal', apenasTI, (req, res) => {
  const est = estacoes.find(e => e.hostname.toLowerCase() === req.params.hostname.toLowerCase());
  if (!est) return res.status(404).json({ erro: 'Estacao nao encontrada' });
  est.ramal = (req.body.ramal || '-').trim();
  salvarJson('estacoes.json', estacoes);
  registrarAuditoria({
    nivel: 'Informação',
    eventId: 6001,
    categoria: 'Cadastro / Ramal',
    usuario: req.session.user.login,
    perfil: 'Admin TI',
    estacao: est.hostname,
    ip: extrairIpReq(req),
    acao: `Ramal atualizado para ${est.ramal}`,
    detalhes: `Estação ${est.hostname} vinculada ao ramal ${est.ramal}`,
    dadosExtras: { hostname: est.hostname, ramal: est.ramal }
  });
  res.json({ ok: true, ramal: est.ramal });
});

// ---------------- FILA E EXECUÇÃO UNIFICADA DE COMANDOS ----------------

function enfileirarComandoUnificado(req, res) {
  const b = req.body || {};
  let hostname = b.hostname || b.target || b.maquina || b.host;
  const acao = b.acao || b.comando || b.action || b.cmd;
  const clientIp = extrairIpReq(req);
  const userLogin = req.session.user ? (req.session.user.login || req.session.user) : 'Desconhecido';
  const perfilSolicitante = req.session.user && req.session.user.perfil === 'admin' ? 'Admin TI' : 'Colaborador';

  if (!hostname || hostname === 'AUTO') {
    const agora = Date.now();
    const onlineList = (estacoes || []).filter(e => (agora - new Date(e.ultimaVez).getTime()) < 30000);
    const alvo = onlineList.find(e => e.usuario && userLogin && e.usuario.toLowerCase().includes(userLogin.toLowerCase())) ||
                 onlineList.find(e => e.ip === clientIp) ||
                 onlineList[0] || (estacoes || [])[0];
    if (!alvo) {
      return res.status(404).json({ ok: false, erro: 'Nenhuma estação ativa encontrada. Verifique o agente RMM no PC.' });
    }
    hostname = alvo.hostname;
  }

  if (!acao) {
    return res.status(400).json({ ok: false, erro: 'Ação não especificada.' });
  }

  const hostKey = String(hostname).trim().toUpperCase();
  const id = 'cmd_' + Date.now() + '_' + Math.round(Math.random() * 1000);
  if (!comandosPendentes[hostKey]) comandosPendentes[hostKey] = [];
  comandosPendentes[hostKey].push({ id, acao });

  resultadosComandos[id] = {
    id,
    hostname: hostKey,
    acao,
    concluido: false,
    sucesso: false,
    saida: 'Aguardando agente...',
    solicitadoPor: userLogin,
    perfilSolicitante,
    ipSolicitante: clientIp
  };

  registrarAuditoria({
    nivel: 'Informação',
    eventId: 5100,
    categoria: 'Execução de Ferramenta',
    usuario: userLogin,
    perfil: perfilSolicitante,
    estacao: hostKey,
    ip: clientIp,
    acao: `Disparou ferramenta: ${acao}`,
    detalhes: `Comando enviado para ${hostKey} (${perfilSolicitante})`,
    dadosExtras: { cmdId: id, acao, destino: hostKey }
  });

  return res.json({
    ok: true,
    status: 'ok',
    id,
    cmdId: id,
    hostname: hostKey
  });
}

function consultarResultadoUnificado(req, res) {
  const id = req.params.id;
  const item = resultadosComandos[id];
  if (!item) return res.status(404).json({ ok: false, erro: 'Comando não encontrado' });
  return res.json({
    ...item,
    status: item.concluido ? 'concluido' : 'pendente',
    resultado: item.saida
  });
}

app.post('/api/comando', autenticar, enfileirarComandoUnificado);
app.get('/api/comando/:id', autenticar, consultarResultadoUnificado);

app.post('/api/executar', apenasTI, enfileirarComandoUnificado);
app.get('/api/executar/:id', apenasTI, consultarResultadoUnificado);

app.post('/api/admin/comando', apenasTI, enfileirarComandoUnificado);
app.post('/api/admin/executar', apenasTI, enfileirarComandoUnificado);
app.get('/api/admin/comando/:id', apenasTI, consultarResultadoUnificado);
app.get('/api/admin/resultado/:id', apenasTI, consultarResultadoUnificado);

// ---------------- PROCESSOS & INVENTÁRIO (ATIVOS REAIS COM EDIÇÃO E EXCLUSÃO) ----------------

app.get('/api/processos-live', apenasTI, (req, res) => {
  const agora = Date.now();
  const registros = [];
  for (const est of (estacoes || [])) {
    if ((agora - new Date(est.ultimaVez).getTime()) >= 20000) continue;
    for (const p of (est.programas_abertos || [])) {
      registros.push({
        hostname: est.hostname,
        usuario: est.usuario,
        ip: est.ip,
        processo: p.processo,
        titulo: p.titulo,
        ram_mb: p.ram_mb,
        hora: new Date(est.ultimaVez).toLocaleTimeString('pt-BR', { hour12: false })
      });
    }
  }
  res.json(registros);
});

app.get('/api/ativos', apenasTI, (req, res) => {
  const limpos = (ativos || []).filter(a => !/^Exemplo\s*[12]/i.test(String(a.colaborador || '').trim()));
  res.json(limpos);
});

const uploadCamposAtivos = uploadAtivos.fields([
  { name: 'foto_pc', maxCount: 1 },
  { name: 'foto_monitor', maxCount: 1 },
  { name: 'foto_monitor2', maxCount: 1 },
  { name: 'foto_perifericos', maxCount: 1 },
  { name: 'foto_headset', maxCount: 1 },
  { name: 'foto_celular', maxCount: 1 }
]);

app.post('/api/ativos', apenasTI, uploadCamposAtivos, (req, res) => {
  const f = req.files || {};
  const b = req.body || {};
  const novo = {
    id: 'atv_' + Date.now(),
    colaborador: b.colaborador || '',
    setor: b.setor || '',
    pat_pc: b.pat_pc || '',
    modelo_pc: b.modelo_pc || '',
    foto_pc: f.foto_pc ? '/uploads/ativos/' + f.foto_pc[0].filename : '',
    pat_monitor: b.pat_monitor || '',
    modelo_monitor: b.modelo_monitor || '',
    foto_monitor: f.foto_monitor ? '/uploads/ativos/' + f.foto_monitor[0].filename : '',
    pat_monitor2: b.pat_monitor2 || '',
    modelo_monitor2: b.modelo_monitor2 || '',
    foto_monitor2: f.foto_monitor2 ? '/uploads/ativos/' + f.foto_monitor2[0].filename : '',
    pat_perifericos: b.pat_perifericos || '',
    desc_perifericos: b.desc_perifericos || b.modelo_perifericos || '',
    foto_perifericos: f.foto_perifericos ? '/uploads/ativos/' + f.foto_perifericos[0].filename : '',
    pat_headset: b.pat_headset || '',
    modelo_headset: b.modelo_headset || '',
    foto_headset: f.foto_headset ? '/uploads/ativos/' + f.foto_headset[0].filename : '',
    pat_celular: b.pat_celular || '',
    modelo_celular: b.modelo_celular || '',
    foto_celular: f.foto_celular ? '/uploads/ativos/' + f.foto_celular[0].filename : '',
    criadoEm: new Date().toLocaleString('pt-BR')
  };
  ativos.unshift(novo);
  salvarJson('ativos.json', ativos);
  registrarAuditoria({
    nivel: 'Sucesso',
    eventId: 6002,
    categoria: 'Patrimônio / Ativos',
    usuario: req.session.user.login,
    perfil: 'Admin TI',
    ip: extrairIpReq(req),
    acao: `Novo kit de ativos cadastrado (${novo.colaborador})`,
    detalhes: `Setor: ${novo.setor} • Gabinete: ${novo.pat_pc}`,
    dadosExtras: { idAtivo: novo.id, colaborador: novo.colaborador, patPc: novo.pat_pc }
  });
  res.json({ ok: true, ativo: novo });
});

app.put('/api/ativos/:id', apenasTI, uploadCamposAtivos, (req, res) => {
  const idx = ativos.findIndex(a => String(a.id) === String(req.params.id));
  if (idx === -1) return res.status(404).json({ ok: false, erro: 'Ativo não encontrado.' });

  const atual = ativos[idx];
  const b = req.body || {};
  const f = req.files || {};

  ativos[idx] = {
    ...atual,
    colaborador: b.colaborador !== undefined ? b.colaborador : atual.colaborador,
    setor: b.setor !== undefined ? b.setor : atual.setor,
    pat_pc: b.pat_pc !== undefined ? b.pat_pc : atual.pat_pc,
    modelo_pc: b.modelo_pc !== undefined ? b.modelo_pc : (atual.modelo_pc || ''),
    foto_pc: f.foto_pc ? '/uploads/ativos/' + f.foto_pc[0].filename : atual.foto_pc,
    pat_monitor: b.pat_monitor !== undefined ? b.pat_monitor : atual.pat_monitor,
    modelo_monitor: b.modelo_monitor !== undefined ? b.modelo_monitor : (atual.modelo_monitor || ''),
    foto_monitor: f.foto_monitor ? '/uploads/ativos/' + f.foto_monitor[0].filename : atual.foto_monitor,
    pat_monitor2: b.pat_monitor2 !== undefined ? b.pat_monitor2 : (atual.pat_monitor2 || ''),
    modelo_monitor2: b.modelo_monitor2 !== undefined ? b.modelo_monitor2 : (atual.modelo_monitor2 || ''),
    foto_monitor2: f.foto_monitor2 ? '/uploads/ativos/' + f.foto_monitor2[0].filename : (atual.foto_monitor2 || ''),
    pat_perifericos: b.pat_perifericos !== undefined ? b.pat_perifericos : (atual.pat_perifericos || ''),
    desc_perifericos: b.desc_perifericos !== undefined ? b.desc_perifericos : (b.modelo_perifericos !== undefined ? b.modelo_perifericos : atual.desc_perifericos),
    foto_perifericos: f.foto_perifericos ? '/uploads/ativos/' + f.foto_perifericos[0].filename : atual.foto_perifericos,
    pat_headset: b.pat_headset !== undefined ? b.pat_headset : atual.pat_headset,
    modelo_headset: b.modelo_headset !== undefined ? b.modelo_headset : (atual.modelo_headset || ''),
    foto_headset: f.foto_headset ? '/uploads/ativos/' + f.foto_headset[0].filename : atual.foto_headset,
    pat_celular: b.pat_celular !== undefined ? b.pat_celular : atual.pat_celular,
    modelo_celular: b.modelo_celular !== undefined ? b.modelo_celular : (atual.modelo_celular || ''),
    foto_celular: f.foto_celular ? '/uploads/ativos/' + f.foto_celular[0].filename : atual.foto_celular,
    atualizadoEm: new Date().toLocaleString('pt-BR')
  };

  salvarJson('ativos.json', ativos);
  registrarAuditoria({
    nivel: 'Informação',
    eventId: 6004,
    categoria: 'Patrimônio / Ativos',
    usuario: req.session.user.login,
    perfil: 'Admin TI',
    ip: extrairIpReq(req),
    acao: `Kit de ativos editado (${ativos[idx].colaborador})`,
    detalhes: `Setor: ${ativos[idx].setor} • Gabinete: ${ativos[idx].pat_pc}`,
    dadosExtras: { idAtivo: ativos[idx].id }
  });
  res.json({ ok: true, ativo: ativos[idx] });
});

app.delete('/api/ativos/:id', apenasTI, (req, res) => {
  ativos = ativos.filter(a => String(a.id) !== String(req.params.id));
  salvarJson('ativos.json', ativos);
  registrarAuditoria({
    nivel: 'Aviso',
    eventId: 6003,
    categoria: 'Patrimônio / Ativos',
    usuario: req.session.user.login,
    perfil: 'Admin TI',
    ip: extrairIpReq(req),
    acao: `Registro de ativo removido (ID ${req.params.id})`,
    detalhes: 'Item excluído do inventário patrimonial',
    dadosExtras: { idRemovido: req.params.id }
  });
  res.json({ ok: true });
});

app.delete('/api/inventario/:id', apenasTI, (req, res) => {
  ativos = ativos.filter(a => String(a.id) !== String(req.params.id));
  salvarJson('ativos.json', ativos);
  res.json({ ok: true });
});

app.get("/api/admin/inventario", apenasTI, (req, res) => {
  const agora = Date.now();
  const lista = (estacoes || []).map(e => {
    const online = (agora - new Date(e.ultimaVez).getTime()) < 25000;
    const dTot = e.disco_c_total || 256;
    const dLiv = e.disco_c_livre || 120;
    const dUso = e.disco_c_uso || Math.round(((dTot - dLiv) / dTot) * 100);
    return {
      ...e,
      online,
      tipoSistema: e.so || "Windows",
      ssdInfo: dLiv + "GB livres / " + dTot + "GB (" + dUso + "%)",
      ram_uso: e.ram_uso || 35
    };
  });
  res.json({
    estacoes: lista,
    switches: [
      { hostname: "SW-CORE-101", ip: "192.168.101.2", sistema: "Switch L3", ssd: "Flash 256MB OK", infoExtra: "24 Portas PoE • VLAN 101/102/122", online: true },
      { hostname: "SW-VOIP-122", ip: "192.168.122.1", sistema: "Gateway VoIP", ssd: "Flash 128MB OK", infoExtra: "Tronco net2phone", online: true }
    ]
  });
});

// ---------------- ROTAS NET2PHONE / PABX ----------------

app.get("/api/net2phone/status", apenasTI, (req, res) => {
  const agora = Date.now();
  const ativas = [];
  for (const [host, info] of chamadasAtivasN2P.entries()) {
    if (agora - info.ts < 10000) ativas.push(...info.chamadas);
    else chamadasAtivasN2P.delete(host);
  }
  res.json({ ativas, historico: historicoEventosN2P.slice(0, 30) });
});

app.get("/api/net2phone/painel", apenasTI, (req, res) => {
  const agora = Date.now();
  const estacoesOnline = (estacoes || []).filter(e => e.ultimaVez && (agora - new Date(e.ultimaVez).getTime() < 20000));
  const ramaisOnline = [];
  const chamadasAtivas = [];

  estacoesOnline.forEach(est => {
    const apps = Array.isArray(est.programas_abertos) ? est.programas_abertos : [];
    const temRCon = apps.some(a => /receptionist|net2phone|rcon/i.test((a.processo || "") + " " + (a.titulo || "")));
    const chamadasEst = chamadasAtivasN2P.get(est.hostname) ? chamadasAtivasN2P.get(est.hostname).chamadas : [];

    const estadoAtual = chamadasEst.length > 0 ? "Em Ligação" : (temRCon ? "RCon Online" : "Offline");
    const estadoPrev = estadoAnteriorRCon.get(est.hostname);
    if (estadoAtual !== "Offline" && estadoPrev !== estadoAtual) {
      historicoEventosN2P.unshift({
        horario: new Date().toLocaleTimeString("pt-BR"),
        evento: (est.usuario || est.hostname) + " (" + est.hostname + ")",
        detalhes: estadoAtual === "Em Ligação"
          ? ("Chamada ativa: " + (chamadasEst[0]?.destino || "VoIP"))
          : "Softphone Receptionist Console conectado"
      });
      estadoAnteriorRCon.set(est.hostname, estadoAtual);
    }

    if (temRCon || chamadasEst.length > 0) {
      ramaisOnline.push({
        usuario: est.usuario || est.hostname,
        maquina: est.hostname,
        ip: est.ip || "VLAN 122",
        status: chamadasEst.length > 0 ? "Em Ligação" : "Disponível (RCon Aberto)"
      });
    }
    chamadasEst.forEach(c => chamadasAtivas.push(c));
  });

  res.json({
    ramaisOnline,
    chamadasAtivas,
    historico: historicoEventosN2P.slice(0, 25)
  });
});

let statusCentralPabx = { online: false, latenciaMs: null, perdaPct: 100, portaSipAberta: false, ultimoTeste: 'Aguardando...', detalhe: '' };

function pingRealHost(ip) {
  return new Promise((resolve) => {
    if (!ip || !/^[0-9a-zA-Z.\-:]+$/.test(ip)) return resolve({ online: false, ms: null, perda: 100, raw: 'IP invalido' });
    exec(`ping -c 2 -W 1 ${ip}`, (err, stdout) => {
      const matchTempo = stdout && stdout.match(/time=([0-9.]+)\s*ms/);
      const matchPerda = stdout && stdout.match(/(\d+)%\s*packet loss/);
      const online = !err && Boolean(matchTempo);
      resolve({ online, ms: matchTempo ? parseFloat(matchTempo[1]) : null, perda: matchPerda ? parseInt(matchPerda[1], 10) : (online ? 0 : 100), raw: stdout || (err ? err.message : '') });
    });
  });
}

function testarPortaTcp(ip, porta) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    socket.setTimeout(1200);
    socket.on('connect', () => { socket.destroy(); resolve(true); });
    socket.on('timeout', () => { socket.destroy(); resolve(false); });
    socket.on('error', () => { socket.destroy(); resolve(false); });
    socket.connect(porta, ip);
  });
}

function registrarLogPabx(tipo, mensagem) {
  logsPabx.unshift({ hora: new Date().toLocaleTimeString('pt-BR', { hour12: false }), tipo, mensagem });
  logsPabx = logsPabx.slice(0, 60);
  salvarJson('logs_pabx.json', logsPabx);
}

async function cicloMonitoramentoPabx() {
  if (!configPabx.ipCentral) return;
  const resCentral = await pingRealHost(configPabx.ipCentral);
  const sipOk = await testarPortaTcp(configPabx.ipCentral, 5060);
  const mudouEstado = statusCentralPabx.online !== resCentral.online;
  statusCentralPabx = {
    online: resCentral.online,
    latenciaMs: resCentral.ms,
    perdaPct: resCentral.perda,
    portaSipAberta: sipOk,
    ultimoTeste: new Date().toLocaleTimeString('pt-BR', { hour12: false }),
    detalhe: resCentral.online ? 'Respondendo' : 'Sem resposta no IP ' + configPabx.ipCentral
  };
  if (mudouEstado) registrarLogPabx(resCentral.online ? 'OK' : 'ALERTA', resCentral.online ? `Central PABX ONLINE (${resCentral.ms} ms)` : `Falha de comunicacao com Central PABX`);
}
setInterval(cicloMonitoramentoPabx, 10000);

app.get('/api/pabx/status', apenasTI, (req, res) => res.json({ config: configPabx, central: statusCentralPabx, ramais: ramaisPabx, logs: logsPabx, ligacoes: ligacoesAtivas }));
app.post('/api/pabx/config', apenasTI, async (req, res) => {
  if (req.body.ipCentral) configPabx.ipCentral = req.body.ipCentral.trim();
  if (req.body.modelo) configPabx.modelo = req.body.modelo.trim();
  salvarJson('config.json', configPabx);
  res.json({ ok: true, config: configPabx, central: statusCentralPabx });
});
app.post('/api/pabx/testar', apenasTI, async (req, res) => {
  await cicloMonitoramentoPabx();
  res.json({ ok: true, mensagem: statusCentralPabx.online ? `Teste Central: ONLINE (${statusCentralPabx.latenciaMs} ms)` : 'Teste Central: SEM RESPOSTA', central: statusCentralPabx });
});
app.post('/api/pabx/ramais', apenasTI, async (req, res) => {
  const { ramal, colaborador, setor, ip, mac } = req.body || {};
  if (!ramal || !ip) return res.status(400).json({ erro: 'Ramal e IP obrigatorios' });
  const novo = { ramal: ramal.trim(), colaborador: (colaborador || 'Colaborador').trim(), setor: (setor || 'Geral').trim(), ip: ip.trim(), mac: (mac || '-').trim(), online: false, latenciaMs: null };
  ramaisPabx = ramaisPabx.filter(r => r.ramal !== novo.ramal);
  ramaisPabx.push(novo);
  salvarJson('ramais.json', ramaisPabx);
  res.json({ ok: true, ramais: ramaisPabx });
});
app.delete('/api/pabx/ramais/:ramal', apenasTI, (req, res) => {
  ramaisPabx = ramaisPabx.filter(r => r.ramal !== req.params.ramal);
  salvarJson('ramais.json', ramaisPabx);
  res.json({ ok: true });
});

const PORT = process.env.PORT || 8000;
if (fs.existsSync(path.join(__dirname, 'admin-backend.js'))) {
  require('./admin-backend')(app, apenasTI, () => estacoes, () => []);
}

app.listen(PORT, '0.0.0.0', () => console.log(`[CST TI] Servidor rodando na porta ${PORT}`));
