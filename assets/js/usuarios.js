/* =============================================================
   Usuários do painel — só administradores
   -------------------------------------------------------------
   Lê e altera pelo banco (funções fn_admin_*, que conferem se quem
   chama é administrador). Criar conta e mandar e-mail precisa de
   privilégio de servidor: isso vai pela Edge Function
   "gerenciar-usuarios". Nada aqui usa a chave de serviço.
   ============================================================= */
(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const NOME = { admin: "Administrador", gestor: "Gestor", leitura: "Consulta" };
  const DESCR = {
    admin: "Faz tudo e gerencia os usuários.",
    gestor: "Vê tudo, altera status e reenvia recibos.",
    leitura: "Só visualiza a Gestão e o Acompanhamento.",
  };
  const SITUACAO = {
    ativo: { rotulo: "Ativo", cls: "ok" },
    aguardando: { rotulo: "Aguardando senha", cls: "espera" },
    desativado: { rotulo: "Desativado", cls: "off" },
  };
  let supa = null;
  let USUARIOS = [];
  let LOG = [];

  /* ---------- utilidades ---------- */
  function el(tag, attrs, ...filhos) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === "class") e.className = v;
      else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v === true ? "" : v);
    }
    for (const f of filhos.flat()) if (f != null && f !== false) e.append(f instanceof Node ? f : document.createTextNode(String(f)));
    return e;
  }
  const soDig = (s) => String(s || "").replace(/\D/g, "");
  const fmtCpf = (c) => {
    const v = soDig(c);
    return v.length === 11 ? `${v.slice(0, 3)}.${v.slice(3, 6)}.${v.slice(6, 9)}-${v.slice(9)}` : (c || "—");
  };
  function cpfValido(cpf) {
    if (!/^\d{11}$/.test(cpf) || /^(\d)\1{10}$/.test(cpf)) return false;
    const dv = (n) => { let s = 0; for (let i = 0; i < n; i++) s += +cpf[i] * (n + 1 - i); const r = (s * 10) % 11; return r === 10 ? 0 : r; };
    return dv(9) === +cpf[9] && dv(10) === +cpf[10];
  }
  const fmtQuando = (iso) => {
    if (!iso) return "—";
    const d = new Date(iso);
    return d.toLocaleDateString("pt-BR") + " " + d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  };
  const semAcento = (t) => String(t || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  const situacao = (u) => (!u.painel_ativo ? "desativado" : u.senha_definida ? "ativo" : "aguardando");
  const tagPapel = (p) => el("span", { class: `papel-tag papel-tag--${p}` }, NOME[p] || p);
  const tagSituacao = (s) => el("span", { class: `us-sit us-sit--${SITUACAO[s].cls}` }, SITUACAO[s].rotulo);
  const redirect = () => new URL("redefinir.html", location.href).href;

  // Erro de Edge Function: o corpo da resposta tem a mensagem
  async function erroFuncao(error) {
    try {
      if (error && error.context && typeof error.context.json === "function") {
        const corpo = await error.context.json();
        if (corpo && corpo.mensagem) return corpo.mensagem + (corpo.detalhe ? ` (${corpo.detalhe})` : "");
      }
    } catch (_) { /* sem corpo JSON */ }
    if (error && /Failed to send|FunctionsFetchError|not found|404/i.test((error.name || "") + " " + (error.message || ""))) {
      return "A função “gerenciar-usuarios” não respondeu. Confira se ela foi publicada no Supabase (veja admin/README.md).";
    }
    return (error && error.message) || "Erro desconhecido.";
  }
  async function chamarFuncao(corpo) {
    const { data, error } = await supa.functions.invoke("gerenciar-usuarios", { body: { ...corpo, redirect: redirect() } });
    if (error) return { ok: false, mensagem: await erroFuncao(error) };
    return data || { ok: false, mensagem: "Resposta vazia." };
  }
  // Mensagem de exceção do banco (raise exception) sem o prefixo técnico
  const erroBanco = (e) => String((e && e.message) || e || "Erro desconhecido.").replace(/^.*?ERROR:\s*/, "");

  /* ---------- acesso ---------- */
  async function init() {
    supa = await window.rbcipReady;
    const areaLogin = $("area-login");
    if (!supa) {
      areaLogin.innerHTML = '<div class="centro"><h2>Configuração pendente</h2><p class="form-intro">Supabase não configurado.</p></div>';
      return;
    }
    if (!(await window.rbcipAuth.sessao())) { location.replace("index.html"); return; }
    const dados = await window.rbcipAuth.meusDados();
    const papel = window.rbcipAuth.papel(dados);
    if (papel !== "admin") {
      areaLogin.replaceChildren(el("div", { class: "centro" },
        el("div", { class: "login-icon" }, "⛔"),
        el("h2", {}, "Só administradores"),
        el("p", { class: "form-intro" }, "Esta página gerencia quem acessa o painel. Peça a um administrador se precisar de uma mudança."),
        el("a", { class: "btn btn-secondary", href: "index.html", style: "margin-top:16px" }, "Voltar ao painel")));
      return;
    }
    areaLogin.replaceChildren();
    $("area-dashboard").hidden = false;
    window.rbcipAuth.prepararPainel(dados);
    $("btn-sair").onclick = () => window.rbcipAuth.sair();
    $("btn-adicionar").onclick = abrirAdicionar;
    ["u-busca", "u-papel", "u-situacao"].forEach((id) => $(id).addEventListener("input", renderLista));
    $("modal-fechar").onclick = fecharModal;
    $("modal-bg").addEventListener("click", (e) => { if (e.target === $("modal-bg")) fecharModal(); });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && $("modal-bg").classList.contains("aberto")) fecharModal(); });
    await carregar();
  }

  async function carregar() {
    const [lista, log] = await Promise.all([
      supa.rpc("fn_admin_listar_usuarios"),
      supa.from("usuarios_log").select("*").order("criado_em", { ascending: false }).limit(60),
    ]);
    const aviso = $("us-aviso");
    aviso.replaceChildren();
    if (lista.error) {
      console.error("listar usuários:", lista.error);
      const faltaSql = /PGRST202|42883|42P01|does not exist|Could not find/i.test(`${lista.error.code} ${lista.error.message}`);
      aviso.append(el("p", { class: "us-alerta" },
        faltaSql
          ? "O controle de usuários ainda não foi instalado no banco. Execute supabase/schema_usuarios.sql no SQL Editor do Supabase e recarregue a página."
          : "Não foi possível carregar os usuários: " + erroBanco(lista.error)));
      USUARIOS = [];
    } else {
      USUARIOS = lista.data || [];
    }
    LOG = log.error ? [] : (log.data || []);
    renderLista();
    renderHistorico($("u-historico"), LOG);
  }

  /* ---------- lista ---------- */
  function renderLista() {
    const busca = semAcento($("u-busca").value.trim());
    const buscaDig = soDig(busca);
    const fp = $("u-papel").value, fs = $("u-situacao").value;
    const lista = USUARIOS.filter((u) => {
      if (fp && u.papel !== fp) return false;
      if (fs && situacao(u) !== fs) return false;
      if (busca) {
        const texto = semAcento(`${u.nome} ${u.email}`);
        if (!texto.includes(busca) && !(buscaDig.length >= 3 && soDig(u.cpf).includes(buscaDig))) return false;
      }
      return true;
    });
    $("u-corpo").replaceChildren(...lista.map((u) => {
      const s = situacao(u);
      return el("tr", { class: s === "desativado" ? "us-linha--off" : null },
        el("td", { "data-rotulo": "Usuário" },
          el("span", { class: "us-nome" }, u.nome || "—", u.eu ? el("span", { class: "us-voce" }, "você") : null),
          el("span", { class: "us-email" }, u.email || "sem e-mail")),
        el("td", { "data-rotulo": "Perfil" }, tagPapel(u.papel)),
        el("td", { "data-rotulo": "Situação" }, tagSituacao(s)),
        el("td", { "data-rotulo": "Último acesso", class: "us-quando" }, fmtQuando(u.ultimo_acesso)),
        el("td", { class: "us-acao" }, el("button", { type: "button", class: "btn btn-secondary us-btn", onclick: () => abrirGerenciar(u) },
          "Gerenciar", el("span", { class: "sr-only" }, " " + (u.nome || "")))));
    }));
    $("u-vazio").hidden = lista.length > 0 || !!$("us-aviso").childElementCount;
    $("u-vazio").textContent = USUARIOS.length ? "Nenhum usuário com esses filtros." : "Nenhum usuário no painel ainda.";
  }

  /* ---------- histórico ---------- */
  function fraseLog(l) {
    const autor = el("b", {}, l.autor_nome || "Alguém");
    const alvo = el("b", {}, l.alvo_nome || l.alvo_email || "um usuário");
    switch (l.acao) {
      case "adicionado": return [autor, " deu acesso a ", alvo, ` como ${NOME[l.para] || l.para}`];
      case "papel": return [autor, " mudou o perfil de ", alvo, `: ${NOME[l.de] || l.de || "—"} → ${NOME[l.para] || l.para}`];
      case "desativado": return [autor, " desativou o acesso de ", alvo];
      case "reativado": return [autor, " reativou o acesso de ", alvo];
      case "removido": return [autor, " removeu ", alvo, " da equipe"];
      case "link_senha": return [autor, " enviou o link de senha para ", alvo];
      default: return [autor, ` — ${l.acao} — `, alvo];
    }
  }
  function renderHistorico(ul, itens) {
    ul.replaceChildren(...(itens.length
      ? itens.map((l) => el("li", { class: "hist-item us-hist-item" },
        el("span", {}, fraseLog(l)), el("span", { class: "hist-meta" }, fmtQuando(l.criado_em))))
      : [el("li", { class: "vazio-min" }, "Nenhuma alteração registrada.")]));
  }

  /* ---------- modal ---------- */
  let focoAntes = null;
  function abrirModal(titulo, corpo, rodape) {
    focoAntes = document.activeElement;
    $("modal-titulo").textContent = titulo;
    $("modal-body").replaceChildren(...[].concat(corpo));
    $("modal-foot").replaceChildren(...[].concat(rodape || []));
    $("modal-foot").hidden = !rodape;
    $("modal-bg").classList.add("aberto");
    const alvo = $("modal-body").querySelector("input:not([disabled]), button:not([disabled])") || $("modal-fechar");
    setTimeout(() => alvo.focus(), 30);
  }
  function fecharModal() {
    $("modal-bg").classList.remove("aberto");
    if (focoAntes && focoAntes.focus) focoAntes.focus();
  }
  const mensagem = (texto, tipo) => el("p", { class: `us-msg us-msg--${tipo}`, role: tipo === "erro" ? "alert" : "status" }, texto);

  function escolhaPapel(nome, atual, desabilitado) {
    return el("div", { class: "us-papeis", role: "radiogroup", "aria-label": "Perfil" },
      ["admin", "gestor", "leitura"].map((p) => el("label", { class: "us-papel-op" },
        el("input", { type: "radio", name: nome, value: p, checked: p === atual, disabled: desabilitado }),
        el("span", {}, el("b", {}, NOME[p]), el("small", {}, DESCR[p])))));
  }

  /* ---------- adicionar ---------- */
  function abrirAdicionar() {
    const campo = (rotulo, attrs) => el("label", { class: "us-campo" }, el("span", {}, rotulo), el("input", attrs));
    const form = el("form", { class: "us-form", novalidate: true },
      el("p", { class: "us-intro" }, "A pessoa recebe um e-mail para definir a senha e, depois, entra no painel com e-mail e senha."),
      campo("Nome completo", { name: "nome", autocomplete: "off", required: true }),
      el("div", { class: "us-duas" },
        campo("CPF", { name: "cpf", inputmode: "numeric", maxlength: "14", placeholder: "000.000.000-00", required: true }),
        campo("E-mail", { name: "email", type: "email", placeholder: "nome@rbcip.org", required: true })),
      el("fieldset", { class: "us-fieldset" }, el("legend", {}, "Perfil"), escolhaPapel("novo-papel", "leitura", false)),
      el("div", { class: "us-retorno" }));
    const cpf = form.querySelector('[name="cpf"]');
    cpf.addEventListener("input", () => {
      const v = soDig(cpf.value).slice(0, 11);
      cpf.value = v.length > 9 ? `${v.slice(0, 3)}.${v.slice(3, 6)}.${v.slice(6, 9)}-${v.slice(9)}`
        : v.length > 6 ? `${v.slice(0, 3)}.${v.slice(3, 6)}.${v.slice(6)}` : v.length > 3 ? `${v.slice(0, 3)}.${v.slice(3)}` : v;
    });
    const enviar = el("button", { type: "submit", class: "btn btn-primary" }, "Adicionar e enviar convite");
    enviar.setAttribute("form", "us-form-novo");
    form.id = "us-form-novo";
    const cancelar = el("button", { type: "button", class: "btn btn-secondary", onclick: fecharModal }, "Cancelar");
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const ret = form.querySelector(".us-retorno");
      const f = Object.fromEntries(new FormData(form));
      const papel = (form.querySelector('[name="novo-papel"]:checked') || {}).value;
      const erro = (t) => ret.replaceChildren(mensagem(t, "erro"));
      if ((f.nome || "").trim().split(/\s+/).length < 2) return erro("Informe o nome completo.");
      if (!cpfValido(soDig(f.cpf))) return erro("CPF inválido. Confira os números.");
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test((f.email || "").trim())) return erro("Informe um e-mail válido.");
      if (!papel) return erro("Escolha um perfil.");
      enviar.disabled = true; enviar.textContent = "Enviando…";
      const r = await chamarFuncao({ acao: "adicionar", nome: f.nome.trim(), cpf: soDig(f.cpf), email: f.email.trim(), papel });
      enviar.disabled = false; enviar.textContent = "Adicionar e enviar convite";
      if (!r.ok) return erro(r.mensagem || "Não foi possível adicionar.");
      await carregar();
      abrirModal("Usuário adicionado", [
        mensagem(r.convidado
          ? `Convite enviado para ${r.email}. Quando a pessoa definir a senha pelo link, a situação muda para “Ativo”.`
          : `${f.nome.trim()} já tinha conta no sistema. Enviamos para ${r.email} o link para definir a senha do painel.`, "ok"),
        el("p", { class: "us-dica" }, "O link vale por pouco tempo. Se expirar, use “Enviar link de senha” em Gerenciar."),
      ], [el("button", { type: "button", class: "btn btn-primary", onclick: fecharModal }, "Concluir")]);
    });
    abrirModal("Adicionar usuário", form, [cancelar, enviar]);
  }

  /* ---------- gerenciar ---------- */
  function abrirGerenciar(u) {
    const s = situacao(u);
    const ret = el("div", { class: "us-retorno" });
    const ok = (t) => ret.replaceChildren(mensagem(t, "ok"));
    const erro = (t) => ret.replaceChildren(mensagem(t, "erro"));
    const ocupado = (btn, sim, texto) => { btn.disabled = sim; if (texto) btn.textContent = texto; };

    async function alterar(papel, ativo, btn, rotulo, sucesso) {
      ocupado(btn, true, "Salvando…");
      const { error } = await supa.rpc("fn_admin_alterar_acesso", { p_pessoa_id: u.pessoa_id, p_papel: papel, p_ativo: ativo });
      ocupado(btn, false, rotulo);
      if (error) return erro(erroBanco(error));
      await carregar();
      const novo = USUARIOS.find((x) => x.pessoa_id === u.pessoa_id);
      if (novo) { abrirGerenciar(novo); setTimeout(() => $("modal-body").querySelector(".us-retorno").replaceChildren(mensagem(sucesso, "ok")), 0); }
      else abrirModal("Pronto", mensagem(sucesso, "ok"), [el("button", { type: "button", class: "btn btn-primary", onclick: fecharModal }, "Fechar")]);
    }

    const salvar = el("button", { type: "button", class: "btn btn-primary", disabled: true }, "Salvar perfil");
    const papeis = escolhaPapel("papel-" + u.pessoa_id, u.papel, u.eu);
    papeis.addEventListener("change", () => {
      salvar.disabled = (papeis.querySelector("input:checked") || {}).value === u.papel;
    });
    salvar.onclick = () => {
      const novo = papeis.querySelector("input:checked").value;
      alterar(novo, u.painel_ativo, salvar, "Salvar perfil", `Perfil alterado para ${NOME[novo]}.`);
    };

    const link = el("button", { type: "button", class: "btn btn-secondary" }, "Enviar link de senha");
    link.onclick = async () => {
      ocupado(link, true, "Enviando…");
      const r = await chamarFuncao({ acao: "enviar_link", pessoa_id: u.pessoa_id });
      ocupado(link, false, "Enviar link de senha");
      if (!r.ok) return erro(r.mensagem || "Não foi possível enviar o link.");
      ok(`Link enviado para ${r.email}.`);
      const log = await supa.from("usuarios_log").select("*").order("criado_em", { ascending: false }).limit(60);
      if (!log.error) { LOG = log.data || []; renderHistorico($("u-historico"), LOG); renderHistorico(histUl, LOG.filter((l) => l.alvo_pessoa_id === u.pessoa_id)); }
    };

    const rotAtivo = u.painel_ativo ? "Desativar acesso" : "Reativar acesso";
    const ativar = el("button", { type: "button", class: u.painel_ativo ? "btn btn-secondary us-perigo" : "btn btn-secondary" }, rotAtivo);
    ativar.onclick = () => {
      if (u.painel_ativo && !confirm(`Desativar o acesso de ${u.nome}? A pessoa deixa de ver o painel na hora. Dá para reativar depois.`)) return;
      alterar(u.papel, !u.painel_ativo, ativar, rotAtivo, u.painel_ativo ? "Acesso desativado." : "Acesso reativado.");
    };
    const remover = el("button", { type: "button", class: "btn-link us-perigo" }, "Remover da equipe");
    remover.onclick = () => {
      if (!confirm(`Remover ${u.nome} da equipe? A pessoa sai desta lista e perde o acesso ao painel. Os formulários continuam funcionando para ela.`)) return;
      alterar(null, true, remover, "Remover da equipe", `${u.nome} foi removido(a) da equipe.`);
    };
    if (u.eu) { ativar.disabled = true; remover.disabled = true; }

    const histUl = el("ul", { class: "hist" });
    renderHistorico(histUl, LOG.filter((l) => l.alvo_pessoa_id === u.pessoa_id));

    const dl = (k, v) => el("div", { class: "det-linha" }, el("div", { class: "k" }, k), el("div", { class: "v" }, v));
    abrirModal(u.nome || "Usuário", [
      u.eu ? el("p", { class: "us-alerta us-alerta--info" }, "Este é você. Seu perfil e seu acesso só podem ser alterados por outro administrador.") : null,
      dl("E-mail de login", u.email || "—"),
      dl("CPF", fmtCpf(u.cpf)),
      dl("Situação", tagSituacao(s)),
      dl("Último acesso", fmtQuando(u.ultimo_acesso)),
      s === "aguardando"
        ? el("p", { class: "us-dica" }, u.convidado_em
          ? `Convite enviado em ${fmtQuando(u.convidado_em)}. A pessoa ainda não definiu a senha. Se o link expirou, envie outro.`
          : "A pessoa ainda não definiu a senha do painel. Envie o link para ela criar.")
        : null,
      el("fieldset", { class: "us-fieldset" }, el("legend", {}, "Perfil"), papeis),
      ret,
      el("h3", { class: "hist-titulo" }, "Histórico deste usuário"),
      histUl,
    ].filter(Boolean), [
      el("div", { class: "us-foot" },
        el("div", { class: "us-foot__esq" }, ativar, remover),
        el("div", { class: "us-foot__dir" }, link, u.eu ? null : salvar)),
    ]);
  }

  init();
})();
