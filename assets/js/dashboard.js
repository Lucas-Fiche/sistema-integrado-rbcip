/* =============================================================
   Dashboard de gestão — carregamento, filtros e ações
   ============================================================= */

const STATUS = ["pendente", "em_analise", "aprovado", "rejeitado", "pago"];
const STATUS_LABEL = {
  pendente: "Pendente",
  em_analise: "Em análise",
  aprovado: "Aprovado",
  rejeitado: "Rejeitado",
  pago: "Pago",
};
const FORM_LABEL = {
  pagamentos: "Pagamento",
  reembolso: "Reembolso",
  "diarias-colaboradores": "Diárias para Colaboradores",
  "diarias-bolsistas": "Diárias para Bolsistas",
};

const ABAS = [
  { id: "pagamentos", label: "Pagamento" },
  { id: "reembolso", label: "Reembolso" },
  { id: "diarias-colaboradores", label: "Diárias para Colaboradores" },
  { id: "diarias-bolsistas", label: "Diárias para Bolsistas" },
];

let TODAS = [];
let LISTA = [];
let supa = null;
let ABA = "pagamentos";
// Perfil Consulta só visualiza: sem botões de status nem de reenvio
// (o banco também recusa, isto só evita oferecer o que não funciona).
let PODE_ALTERAR = false;

/* Colunas específicas de cada formulário */
const badgeStatus = (s) => `<span class="badge ${s}">${STATUS_LABEL[s] || s}</span>`;
function campoDados(sub, chave) {
  const v = sub.dados ? sub.dados[chave] : undefined;
  if (Array.isArray(v)) return v.length ? v.join(", ") : "—";
  return v == null || v === "" ? "—" : v;
}

const SIGLA_RECIBO = { pagamentos: "PAG", reembolso: "REE", "diarias-colaboradores": "DC", "diarias-bolsistas": "DB" };
const fmtRecibo = (s) =>
  s.recibo_numero != null ? (SIGLA_RECIBO[s.formulario] || "REC") + "-" + s.recibo_numero + "/" + s.recibo_ano : "—";
const COL_INI = [
  { h: "Recibo", g: fmtRecibo, cls: "col-recibo" },
  { h: "Data/Hora", g: (s) => fmtData(s.criado_em) },
  { h: "Nome", g: (s) => s.nome || "—" },
  { h: "CPF", g: (s) => fmtCpf(s.cpf) },
];
// Situação do envio do recibo por e-mail
function estadoEmail(s) {
  if (s.recibo_enviado_em) return { chave: "ok", rotulo: "Enviado", icone: "✅" };
  if (s.recibo_erro) return { chave: "erro", rotulo: "Falhou", icone: "❌" };
  return { chave: "pendente", rotulo: "Não enviado", icone: "⏳" };
}
const COL_EMAIL = {
  h: "E-mail",
  g: (s) => {
    const e = estadoEmail(s);
    return `<span class="email-tag ${e.chave}" title="${esc(s.recibo_erro || e.rotulo)}">${e.icone} ${e.rotulo}</span>`;
  },
  html: true,
  cls: "col-email",
};

const COL_VALOR = { h: "Valor", g: (s) => fmtValor(s.valor), cls: "col-valor" };
// Status como primeira coluna: fica sempre visível, mesmo quando a tabela das
// diárias rola horizontalmente.
const COL_STATUS = { h: "Status", g: (s) => badgeStatus(s.status), html: true, cls: "col-status" };
const COL_DIARIAS = [
  COL_STATUS,
  COL_EMAIL,
  ...COL_INI,
  { h: "Projeto", g: (s) => s.projeto || "—" },
  { h: "Origem → Destino", g: (s) => campoDados(s, "Origem (Estado e Município)") + " → " + campoDados(s, "Destino (Estado e Município)") },
  { h: "Período", g: (s) => campoDados(s, "Período Inicial") + " → " + campoDados(s, "Período Final") },
  COL_VALOR,
];

const COLUNAS = {
  pagamentos: [COL_STATUS, COL_EMAIL, ...COL_INI, { h: "Chave PIX", g: (s) => campoDados(s, "Chave Pix (CPF)") }, COL_VALOR],
  reembolso: [COL_STATUS, COL_EMAIL, ...COL_INI,
    { h: "Vínculo", g: (s) => campoDados(s, "Vínculo") },
    { h: "Projeto", g: (s) => (s.projeto === "Sem projeto" ? "Nenhum projeto" : s.projeto || "—") },
    { h: "Categoria", g: (s) => campoDados(s, "Categoria da Despesa") }, COL_VALOR],
  "diarias-colaboradores": COL_DIARIAS,
  "diarias-bolsistas": COL_DIARIAS,
};

/* ---------- Formatação ---------- */
const fmtData = (iso) =>
  new Date(iso).toLocaleString("pt-BR", {
    day: "2-digit", month: "2-digit", year: "numeric",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  });
const fmtDataCurta = (iso) =>
  new Date(iso).toLocaleDateString("pt-BR");
const fmtValor = (n) =>
  n == null ? "—" : "R$ " + Number(n).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const esc = (s) =>
  String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const fmtCpf = (c) => {
  const v = String(c || "").replace(/\D/g, "");
  return v.length === 11 ? `${v.slice(0,3)}.${v.slice(3,6)}.${v.slice(6,9)}-${v.slice(9)}` : (c || "—");
};

/* ---------- Inicialização / acesso ---------- */
async function init() {
  supa = await window.rbcipReady;
  const areaLogin = document.getElementById("area-login");
  const areaDash = document.getElementById("area-dashboard");

  if (!supa) {
    areaLogin.innerHTML =
      '<div class="centro"><h2>Configuração pendente</h2>' +
      '<p class="form-intro">O Supabase não está configurado (assets/js/config.js).</p></div>';
    return;
  }

  const sessao = await window.rbcipAuth.sessao();
  if (!sessao) {
    renderLogin(areaLogin);
    return;
  }

  const dados = await window.rbcipAuth.meusDados();
  if (!window.rbcipAuth.papel(dados)) {
    const { data: u } = await supa.auth.getUser();
    const uid = (u && u.user && u.user.id) || "—";
    const mail = (u && u.user && u.user.email) || "—";
    const lido = dados ? "sim (is_staff=" + dados.is_staff + ")" : "não (RLS não retornou registro)";
    areaLogin.innerHTML =
      '<div class="centro"><div class="login-icon">⛔</div>' +
      "<h2>Acesso restrito</h2>" +
      '<p class="form-intro">Sua conta não tem permissão de gestão.</p>' +
      '<div style="text-align:left;font-size:.8rem;color:var(--muted);background:#f7fafc;border:1px solid var(--border);border-radius:8px;padding:10px 12px;margin:14px 0">' +
      "<b>Diagnóstico</b><br>Logado como: " + mail + "<br>uid: " + uid + "<br>Registro lido: " + lido + "</div>" +
      '<button type="button" class="btn btn-secondary" id="btn-sair2">Sair</button></div>';
    document.getElementById("btn-sair2").onclick = () => window.rbcipAuth.sair();
    return;
  }

  // Staff autenticado: mostra o dashboard
  areaLogin.innerHTML = "";
  areaDash.hidden = false;
  PODE_ALTERAR = window.rbcipAuth.podeAlterar(window.rbcipAuth.prepararPainel(dados));
  document.getElementById("btn-sair").onclick = () => window.rbcipAuth.sair();
  configurarFiltros();
  configurarModal();
  await carregar();
}

/* ---------- Login de staff (e-mail + senha) ---------- */
function renderLogin(area) {
  area.innerHTML = `
    <div class="admin-wrap"><div class="form-card">
      <div class="login-panel">
        <div class="login-head">
          <div class="login-icon">🔒</div>
          <h2>Painel de Gestão</h2>
          <p>Acesso restrito à equipe.</p>
        </div>
        <div class="login-step">
          <label>E-mail</label>
          <input type="email" id="d-email" placeholder="voce@rbcip.org" />
          <label>Senha</label>
          <input type="password" id="d-senha" placeholder="Sua senha" />
          <p class="login-msg" id="d-msg"></p>
          <button type="button" class="btn btn-primary" id="d-entrar">Entrar</button>
          <button type="button" class="link-voltar" id="d-esqueci">Esqueci / definir minha senha</button>
          <p class="login-info" id="d-info"></p>
        </div>
      </div>
    </div></div>`;

  const email = area.querySelector("#d-email");
  const senha = area.querySelector("#d-senha");
  const msg = area.querySelector("#d-msg");
  const info = area.querySelector("#d-info");

  async function entrar() {
    msg.textContent = ""; info.textContent = "";
    if (!email.value.trim() || !senha.value) {
      msg.textContent = "Informe e-mail e senha."; return;
    }
    const btn = area.querySelector("#d-entrar");
    btn.disabled = true;
    try {
      const { error } = await supa.auth.signInWithPassword({
        email: email.value.trim(),
        password: senha.value,
      });
      if (error) {
        msg.textContent = "E-mail ou senha inválidos.";
        btn.disabled = false;
        return;
      }
      await init();
    } catch (_) {
      msg.textContent = "Erro ao entrar. Tente novamente.";
      btn.disabled = false;
    }
  }

  senha.addEventListener("keydown", (e) => { if (e.key === "Enter") entrar(); });
  area.querySelector("#d-entrar").onclick = entrar;

  area.querySelector("#d-esqueci").onclick = async () => {
    msg.textContent = ""; info.textContent = "";
    if (!email.value.trim()) { msg.textContent = "Digite seu e-mail para receber o link."; return; }
    const redirect = new URL("redefinir.html", location.href).href;
    const { error } = await supa.auth.resetPasswordForEmail(email.value.trim(), {
      redirectTo: redirect,
    });
    if (error) { msg.textContent = "Não foi possível enviar o link."; return; }
    info.textContent = "Se este e-mail tiver acesso, enviamos um link para definir a senha.";
  };
}

/* ---------- Carregamento dos dados ---------- */
async function carregar() {
  const { data, error } = await supa
    .from("submissoes")
    .select("*")
    .order("criado_em", { ascending: false });
  if (error) { console.error("carregar submissoes:", error); TODAS = []; }
  else { TODAS = data || []; }
  renderAvisoEnvio();
  renderTabs();
  aplicarFiltros();
}

/* ---------- Aviso de recibos sem envio ----------
   O e-mail do recibo é o que põe o pagamento em movimento. Um envio que
   falha em silêncio atrasa o dinheiro de alguém, então a pendência é
   mostrada no topo do painel — em todos os formulários, não só na aba
   aberta — com o reenvio a um clique. */
function renderAvisoEnvio() {
  const caixa = document.getElementById("aviso-envio");
  if (!caixa) return;
  const pendentes = TODAS.filter((s) => !s.recibo_enviado_em);
  if (!pendentes.length) { caixa.hidden = true; caixa.innerHTML = ""; return; }

  const falhas = pendentes.filter((s) => s.recibo_erro).length;
  const quantos = pendentes.length === 1
    ? "1 recibo não foi enviado por e-mail"
    : pendentes.length + " recibos não foram enviados por e-mail";
  const detalhe = falhas
    ? ` (${falhas} com erro registrado)`
    : "";

  caixa.hidden = false;
  caixa.innerHTML =
    `<span class="aviso-texto">⚠️ <b>${quantos}</b>${detalhe}. ` +
    "Enquanto o e-mail não chega, o pagamento não é processado.</span>" +
    (PODE_ALTERAR ? '<button type="button" class="btn-reenviar-todos" id="btn-reenviar-todos">↻ Reenviar todos</button>' : "") +
    '<p class="aviso-msg" id="aviso-envio-msg" hidden></p>';

  const btnTodos = document.getElementById("btn-reenviar-todos");
  if (btnTodos) btnTodos.onclick = (ev) =>
    reenviarPendentes(pendentes.length, ev.currentTarget);
}

// Reenvia de uma vez tudo que está sem e-mail. Quem lê o token e chama a
// Edge Function é a função no banco — o navegador nunca vê o token.
async function reenviarPendentes(quantos, btn) {
  const msg = document.getElementById("aviso-envio-msg");
  const mostrar = (texto, classe) => {
    if (!msg) return;
    msg.hidden = false;
    msg.className = "aviso-msg " + classe;
    msg.textContent = texto;
  };

  btn.disabled = true;
  btn.textContent = "Reenviando…";
  const { data, error } = await supa.rpc("fn_reenviar_pendentes", { p_limite: 25 });
  if (error) {
    console.error("reenviarPendentes:", error);
    btn.disabled = false;
    btn.textContent = "↻ Reenviar todos";
    mostrar("Não foi possível solicitar o reenvio: " + (error.message || "erro desconhecido"), "erro");
    return;
  }

  const n = (data && data.reenviados) != null ? data.reenviados : quantos;
  mostrar(
    `Reenvio solicitado para ${n} ${n === 1 ? "recibo" : "recibos"}. ` +
    "Cada um leva alguns segundos para ser gerado; o painel se atualiza sozinho em instantes.",
    "ok",
  );
  // Dá tempo das gerações terminarem antes de reler o estado
  setTimeout(() => carregar(), 20000);
}

/* ---------- Abas por formulário ---------- */
function renderTabs() {
  const cont = document.getElementById("tabs");
  cont.innerHTML = ABAS.map((a) => {
    const n = TODAS.filter((s) => s.formulario === a.id).length;
    return `<button type="button" class="tab ${a.id === ABA ? "ativa" : ""}" data-aba="${a.id}">${a.label}<span class="cont">${n}</span></button>`;
  }).join("");
  cont.querySelectorAll(".tab").forEach((b) => {
    b.onclick = () => { ABA = b.dataset.aba; renderTabs(); aplicarFiltros(); };
  });
}

/* ---------- Filtros ---------- */
function configurarFiltros() {
  ["f-status", "f-de", "f-ate"].forEach((id) =>
    document.getElementById(id).addEventListener("change", aplicarFiltros));
  document.getElementById("f-busca").addEventListener("input", aplicarFiltros);
  document.getElementById("btn-export").addEventListener("click", exportarCSV);

  const btnAtu = document.getElementById("btn-atualizar");
  btnAtu.addEventListener("click", async () => {
    const txt = btnAtu.textContent;
    btnAtu.disabled = true;
    btnAtu.textContent = "Atualizando…";
    await carregar();
    btnAtu.disabled = false;
    btnAtu.textContent = txt;
  });
}

function aplicarFiltros() {
  const s = document.getElementById("f-status").value;
  const de = document.getElementById("f-de").value;
  const ate = document.getElementById("f-ate").value;
  const q = document.getElementById("f-busca").value.trim().toLowerCase();

  const lista = TODAS.filter((sub) => {
    if (sub.formulario !== ABA) return false;
    if (s && sub.status !== s) return false;
    if (de && sub.criado_em < de) return false;
    if (ate && sub.criado_em > ate + "T23:59:59") return false;
    if (q) {
      const alvo = [sub.nome, sub.cpf, sub.projeto].join(" ").toLowerCase();
      if (!alvo.includes(q)) return false;
    }
    return true;
  });

  LISTA = lista;
  renderStats(lista);
  renderCabecalho();
  renderTabela(lista);
}

/* ---------- Gráficos ---------- */
function graficoPorMes(lista) {
  const m = new Map();
  lista.forEach((s) => {
    const d = new Date(s.criado_em);
    const key = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0");
    m.set(key, (m.get(key) || 0) + (Number(s.valor) || 0));
  });
  return [...m.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : 1))
    .map(([k, v]) => {
      const [y, mm] = k.split("-");
      const lbl = new Date(y, mm - 1, 1).toLocaleDateString("pt-BR", { month: "short", year: "numeric" });
      return [lbl, v];
    });
}

function graficoPorChave(lista, chave) {
  const m = new Map();
  lista.forEach((s) => {
    const k = s[chave] || "—";
    m.set(k, (m.get(k) || 0) + (Number(s.valor) || 0));
  });
  return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10);
}

function barras(titulo, dados) {
  if (!dados.length) {
    return `<div class="grafico"><h3>${esc(titulo)}</h3><p class="vazio-min">Sem dados para exibir.</p></div>`;
  }
  const max = Math.max(...dados.map((d) => d[1])) || 1;
  const linhas = dados
    .map(([k, v]) =>
      `<div class="barra-row"><span class="barra-lbl" title="${esc(k)}">${esc(k)}</span>` +
      `<span class="barra-track"><span class="barra-fill" style="width:${((v / max) * 100).toFixed(1)}%"></span></span>` +
      `<span class="barra-val">${fmtValor(v)}</span></div>`)
    .join("");
  return `<div class="grafico"><h3>${esc(titulo)}</h3>${linhas}</div>`;
}

function renderGraficos(lista) {
  const el = document.getElementById("graficos");
  el.innerHTML =
    barras("Valor por mês", graficoPorMes(lista)) +
    barras("Valor por projeto", graficoPorChave(lista, "projeto"));
}

/* ---------- Exportar CSV ---------- */
function exportarCSV() {
  const cols = COLUNAS[ABA] || [];
  const cab = cols.map((c) => c.h);
  const linhas = LISTA.map((sub) =>
    cols.map((c) => {
      if (c.h === "Status") return STATUS_LABEL[sub.status] || sub.status;
      return String(c.g(sub)).replace(/<[^>]+>/g, "");
    }));
  const escCSV = (v) => {
    v = String(v == null ? "" : v);
    return /[";\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
  };
  const csv = [cab, ...linhas].map((r) => r.map(escCSV).join(";")).join("\r\n");
  const blob = new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = ABA + "-" + new Date().toISOString().slice(0, 10) + ".csv";
  a.click();
  URL.revokeObjectURL(url);
}

/* ---------- Resumo ---------- */
function renderStats(lista) {
  const total = lista.length;
  const soma = lista.reduce((a, s) => a + (Number(s.valor) || 0), 0);
  const porStatus = {};
  STATUS.forEach((s) => (porStatus[s] = 0));
  lista.forEach((s) => { if (porStatus[s.status] != null) porStatus[s.status]++; });

  const cards = [
    `<div class="stat"><div class="rotulo">Total</div><div class="valor">${total}</div></div>`,
    `<div class="stat tot-valor"><div class="rotulo">Valor total</div><div class="valor">${fmtValor(soma)}</div></div>`,
    `<div class="stat"><div class="rotulo">Pendentes</div><div class="valor">${porStatus.pendente}</div></div>`,
    `<div class="stat"><div class="rotulo">Aprovados</div><div class="valor">${porStatus.aprovado}</div></div>`,
    `<div class="stat"><div class="rotulo">Pagos</div><div class="valor">${porStatus.pago}</div></div>`,
  ];
  document.getElementById("stats").innerHTML = cards.join("");
}

/* ---------- Cabeçalho e tabela (colunas por formulário) ---------- */
function renderCabecalho() {
  const cols = COLUNAS[ABA] || [];
  document.getElementById("cabecalho").innerHTML =
    "<tr>" + cols.map((c) => `<th class="${c.cls || ""}">${esc(c.h)}</th>`).join("") + "</tr>";
}

function renderTabela(lista) {
  const corpo = document.getElementById("corpo-tabela");
  const vazio = document.getElementById("vazio");
  const cols = COLUNAS[ABA] || [];
  corpo.innerHTML = "";
  vazio.hidden = lista.length > 0;

  lista.forEach((sub) => {
    const tr = document.createElement("tr");
    tr.className = "clicavel";
    tr.innerHTML = cols
      .map((c) => {
        const val = c.g(sub);
        return `<td class="${c.cls || ""}">${c.html ? val : esc(val)}</td>`;
      })
      .join("");
    tr.onclick = () => abrirDetalhe(sub);
    corpo.appendChild(tr);
  });
}

/* ---------- Modal de detalhe ---------- */
function configurarModal() {
  const bg = document.getElementById("modal-bg");
  document.getElementById("modal-fechar").onclick = () => bg.classList.remove("aberto");
  bg.addEventListener("click", (e) => { if (e.target === bg) bg.classList.remove("aberto"); });
}

function abrirDetalhe(sub) {
  const body = document.getElementById("modal-body");
  document.getElementById("modal-titulo").textContent =
    (FORM_LABEL[sub.formulario] || sub.formulario) +
    (sub.recibo_numero != null ? " · " + fmtRecibo(sub) : "") +
    " · " + fmtDataCurta(sub.criado_em);

  const linhas = [
    ["Nº do recibo", fmtRecibo(sub)],
    ["Enviado em", fmtData(sub.criado_em)],
    ["Status atual", STATUS_LABEL[sub.status] || sub.status],
  ];
  if (sub.por_terceiro) {
    const quem = sub.preenchido_por_nome || sub.preenchido_por_email || "não identificado";
    const conta = sub.preenchido_por_uid ? " (conta verificada)" : " (informado no formulário)";
    linhas.push(["Preenchido por", quem + conta]);
  }
  const dados = sub.dados || {};
  Object.keys(dados).forEach((k) => {
    let v = dados[k];
    if (Array.isArray(v)) v = v.join(", ");
    // Anexo: vira link para abrir o arquivo. Quando o valor é só o nome do
    // arquivo (sem caminho no Storage), o upload falhou e não há o que abrir.
    if (/anexar|comprovante|anexo/i.test(k) && typeof v === "string" && v) {
      linhas.push([k, ehCaminhoStorage(v)
        ? `<button type="button" class="link-anexo" data-anexo="${esc(v)}">📎 ${esc(nomeArquivo(v))}</button>`
        : `<span class="anexo-ausente">⚠️ ${esc(v)} — arquivo não chegou ao sistema</span>`, true]);
      return;
    }
    linhas.push([k, v]);
  });

  const e = estadoEmail(sub);
  const painelEmail =
    '<div class="email-painel ' + e.chave + '">' +
      '<div class="email-linha">' +
        '<span class="email-tag ' + e.chave + '">' + e.icone + " " + e.rotulo + "</span>" +
        (sub.recibo_enviado_em
          ? '<span class="email-quando">em ' + esc(fmtData(sub.recibo_enviado_em)) + "</span>"
          : "") +
        (PODE_ALTERAR
          ? '<button type="button" class="btn btn-secondary btn-reenviar" id="reenviar">' +
            (e.chave === "ok" ? "↻ Enviar novamente" : "↻ Tentar enviar") +
            "</button>"
          : "") +
      "</div>" +
      (sub.recibo_erro
        ? '<p class="email-motivo"><b>Motivo:</b> ' + esc(sub.recibo_erro) + "</p>"
        : "") +
      '<p class="email-aviso" id="reenvio-msg" hidden></p>' +
    "</div>";

  const recibo = painelEmail + (sub.recibo_path
    ? `<button type="button" class="btn btn-secondary" id="ver-recibo" style="margin-bottom:16px">📄 Ver recibo (PDF)</button>`
    : `<p class="vazio-min" style="margin-bottom:16px">Recibo ainda não disponível para esta solicitação.</p>`);
  body.innerHTML = recibo + linhas
    .map(([k, v, html]) => `<div class="det-linha"><div class="k">${esc(k)}</div><div class="v">${html ? v : esc(v)}</div></div>`)
    .join("") +
    '<div id="historico"><p class="vazio-min" style="margin-top:16px">Carregando histórico…</p></div>';
  const btnRecibo = document.getElementById("ver-recibo");
  if (btnRecibo) btnRecibo.onclick = () => verRecibo(sub.recibo_path, btnRecibo);
  const btnReenviar = document.getElementById("reenviar");
  if (btnReenviar) btnReenviar.onclick = () => reenviarRecibo(sub, btnReenviar);
  body.querySelectorAll(".link-anexo").forEach((b) => {
    b.onclick = () => verAnexo(b.dataset.anexo, b);
  });
  renderHistorico(sub.id);

  // Botões de status
  const acoes = document.getElementById("acoes-status");
  const rotuloStatus = document.querySelector(".modal-foot .rotulo");
  if (rotuloStatus) rotuloStatus.textContent = PODE_ALTERAR ? "Alterar status:" : "Status:";
  if (!PODE_ALTERAR) {
    acoes.innerHTML = badgeStatus(sub.status) +
      '<span class="so-consulta">Seu perfil é de consulta: para alterar o status, peça a um gestor ou administrador.</span>';
    document.getElementById("modal-bg").classList.add("aberto");
    return;
  }
  acoes.innerHTML = STATUS
    .map((s) => `<button type="button" class="btn-status ${s === sub.status ? "ativo" : ""}" data-status="${s}">${STATUS_LABEL[s]}</button>`)
    .join("");
  acoes.querySelectorAll(".btn-status").forEach((b) => {
    b.onclick = () => mudarStatus(sub, b.dataset.status);
  });

  document.getElementById("modal-bg").classList.add("aberto");
}

// Histórico de alterações de status (quem mudou, de quê para quê e quando)
async function renderHistorico(submissaoId) {
  const el = document.getElementById("historico");
  if (!el) return;
  const { data, error } = await supa
    .from("submissoes_log")
    .select("de,para,autor_nome,autor_email,criado_em")
    .eq("submissao_id", submissaoId)
    .order("criado_em", { ascending: false });

  if (error) {
    // Tabela ainda não criada (schema_auditoria.sql não executado): não polui a tela
    console.error("historico:", error);
    el.innerHTML = "";
    return;
  }
  const titulo = '<h3 class="hist-titulo">Histórico de alterações</h3>';
  if (!data || !data.length) {
    el.innerHTML = titulo +
      '<p class="vazio-min">Nenhuma alteração de status registrada até agora.</p>';
    return;
  }
  el.innerHTML = titulo + '<ul class="hist">' + data.map((h) => {
    const autor = h.autor_nome && h.autor_nome !== "(desconhecido)"
      ? h.autor_nome
      : (h.autor_email || "Autor não identificado");
    return '<li class="hist-item">' +
      '<span class="hist-mov">' + badgeStatus(h.de || "pendente") +
      '<span class="hist-seta">→</span>' + badgeStatus(h.para) + "</span>" +
      '<span class="hist-meta">por <b>' + esc(autor) + "</b> · " + fmtData(h.criado_em) + "</span>" +
      "</li>";
  }).join("") + "</ul>";
}

// Reenvia o recibo. A função no banco (SECURITY DEFINER) é quem lê o token e
// chama a Edge Function — o navegador nunca vê o token.
async function reenviarRecibo(sub, btn) {
  const msg = document.getElementById("reenvio-msg");
  const txt = btn.textContent;
  btn.disabled = true;
  btn.textContent = "Enviando…";
  const { error } = await supa.rpc("fn_reenviar_recibo", { p_id: sub.id });
  btn.textContent = txt;
  if (error) {
    console.error("reenviarRecibo:", error);
    btn.disabled = false;
    if (msg) {
      msg.hidden = false;
      msg.className = "email-aviso erro";
      msg.textContent = "Não foi possível solicitar o reenvio: " + (error.message || "erro desconhecido");
    }
    return;
  }
  if (msg) {
    msg.hidden = false;
    msg.className = "email-aviso ok";
    msg.textContent = "Reenvio solicitado. A geração leva alguns segundos — " +
      "use “Atualizar” para ver o resultado.";
  }
  // Dá tempo da função rodar antes de reler o estado
  setTimeout(() => carregar(), 8000);
}

// O upload nomeia o arquivo como "<timestamp>-<nome>"; quando o envio falha,
// sobra apenas o nome original (com espaços, sem o prefixo numérico).
const ehCaminhoStorage = (v) => /^\d{10,}-/.test(v) && !/\s/.test(v);
const nomeArquivo = (v) => String(v).replace(/^\d{10,}-/, "");

// Abre o comprovante anexado (URL assinada temporária; só staff, via RLS)
async function verAnexo(caminho, btn) {
  const txt = btn ? btn.textContent : "";
  if (btn) { btn.disabled = true; btn.textContent = "Abrindo…"; }
  const { data, error } = await supa.storage.from("comprovantes").createSignedUrl(caminho, 120);
  if (btn) { btn.disabled = false; btn.textContent = txt; }
  if (error || !data) {
    console.error("verAnexo:", error);
    alert("Não foi possível abrir o comprovante.\n\n" +
      "Se o erro persistir, confirme que o schema_ver_comprovante.sql foi executado no Supabase.");
    return;
  }
  window.open(data.signedUrl, "_blank");
}

// Abre o PDF do recibo (URL assinada temporária; acesso só de staff via RLS)
async function verRecibo(path, btn) {
  const txt = btn ? btn.textContent : "";
  if (btn) { btn.disabled = true; btn.textContent = "Abrindo…"; }
  const { data, error } = await supa.storage.from("recibos").createSignedUrl(path, 120);
  if (btn) { btn.disabled = false; btn.textContent = txt; }
  if (error || !data) { console.error("verRecibo:", error); alert("Não foi possível abrir o recibo."); return; }
  window.open(data.signedUrl, "_blank");
}

async function mudarStatus(sub, novo) {
  if (novo === sub.status) return;
  const acoes = document.getElementById("acoes-status");
  acoes.querySelectorAll("button").forEach((b) => (b.disabled = true));
  const { error } = await supa.from("submissoes").update({ status: novo }).eq("id", sub.id);
  if (error) {
    console.error("mudarStatus:", error);
    alert("Não foi possível atualizar o status.");
    acoes.querySelectorAll("button").forEach((b) => (b.disabled = false));
    return;
  }
  sub.status = novo;
  const item = TODAS.find((s) => s.id === sub.id);
  if (item) item.status = novo;
  document.getElementById("modal-bg").classList.remove("aberto");
  aplicarFiltros();
}

init();
