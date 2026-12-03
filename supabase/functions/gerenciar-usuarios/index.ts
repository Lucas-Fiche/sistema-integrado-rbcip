// =====================================================================
//  Edge Function: gerenciar-usuarios
//  Ações do painel "Usuários" que precisam de privilégio de servidor
//  (criar a conta de login e mandar e-mail). Só ADMINISTRADORES usam.
//
//    acao = "adicionar"    { nome, cpf, email, papel, redirect }
//       Dá acesso ao painel. Se a pessoa ainda não tem conta de login,
//       cria a conta e envia o CONVITE; se já tem (usa os formulários),
//       envia o link para DEFINIR A SENHA.
//    acao = "enviar_link"  { pessoa_id, redirect }
//       Reenvia o link para definir/redefinir a senha.
//
//  Publique com "Verify JWT" LIGADO (padrão): a função exige o login do
//  administrador e confere o perfil dele no banco antes de agir.
//  Usa SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY (já injetados pelo
//  Supabase). A chave de serviço nunca sai do servidor.
// =====================================================================

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-api-version",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (obj: unknown, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const falha = (motivo: string, mensagem: string, status = 200) => json({ ok: false, motivo, mensagem }, status);

const PAPEIS = ["admin", "gestor", "leitura"];
const soDigitos = (s: unknown) => String(s ?? "").replace(/\D/g, "");
const emailValido = (e: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);

function cpfValido(cpf: string): boolean {
  if (!/^\d{11}$/.test(cpf) || /^(\d)\1{10}$/.test(cpf)) return false;
  const dv = (n: number) => {
    let s = 0;
    for (let i = 0; i < n; i++) s += Number(cpf[i]) * (n + 1 - i);
    const r = (s * 10) % 11;
    return r === 10 ? 0 : r;
  };
  return dv(9) === Number(cpf[9]) && dv(10) === Number(cpf[10]);
}

// O link do e-mail só leva a endereços da lista "Redirect URLs" do
// Supabase; aqui ainda exigimos que seja a página de definir senha.
function redirectSeguro(r: unknown): string | undefined {
  try {
    const u = new URL(String(r || ""));
    if (!/^https?:$/.test(u.protocol) || !u.pathname.endsWith("/admin/redefinir.html")) return undefined;
    return u.origin + u.pathname;
  } catch (_) {
    return undefined;
  }
}

function servico() {
  return createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return falha("metodo", "Use POST.", 405);

  try {
    const db = servico();

    // ---------- Quem está pedindo? Precisa ser administrador ativo ----------
    const jwt = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    const { data: quem } = await db.auth.getUser(jwt);
    const autorId = quem?.user?.id;
    if (!autorId) return falha("sem_login", "Faça login novamente.", 401);
    const { data: autor } = await db
      .from("pessoas")
      .select("id,papel,painel_ativo")
      .eq("auth_user_id", autorId)
      .maybeSingle();
    if (!autor || autor.papel !== "admin" || !autor.painel_ativo) {
      return falha("sem_permissao", "Só administradores podem gerenciar usuários.", 403);
    }

    const corpo = await req.json().catch(() => ({}));
    const redirect = redirectSeguro(corpo.redirect);
    const log = (alvo: number, acao: string, de: string | null, para: string | null) =>
      db.rpc("fn_registrar_usuarios_log", { p_alvo: alvo, p_acao: acao, p_de: de, p_para: para, p_autor: autorId });

    // Envia o link de definir senha a quem já tem conta de login
    const enviarLinkSenha = async (email: string) => {
      const { error } = await db.auth.resetPasswordForEmail(email, redirect ? { redirectTo: redirect } : undefined);
      if (error) throw error;
    };

    // ======================= adicionar =======================
    if (corpo.acao === "adicionar") {
      const nome = String(corpo.nome || "").trim().replace(/\s+/g, " ");
      const cpf = soDigitos(corpo.cpf);
      const email = String(corpo.email || "").trim().toLowerCase();
      const papel = String(corpo.papel || "");
      if (nome.length < 3) return falha("nome", "Informe o nome completo.");
      if (!cpfValido(cpf)) return falha("cpf", "CPF inválido.");
      if (!emailValido(email)) return falha("email", "Informe um e-mail válido.");
      if (!PAPEIS.includes(papel)) return falha("papel", "Escolha um perfil.");

      const { data: existente } = await db
        .from("pessoas")
        .select("id,nome,email,auth_user_id,papel,painel_ativo")
        .eq("cpf", cpf)
        .maybeSingle();

      if (existente?.papel && existente.painel_ativo) {
        return falha("ja_tem_acesso", `${existente.nome} já tem acesso ao painel. Altere o perfil pela lista.`);
      }

      // Conta de login: a já vinculada ao CPF, ou uma existente com o e-mail
      let contaId: string | null = existente?.auth_user_id || null;
      let emailConta = email;
      if (contaId) {
        const { data: u } = await db.auth.admin.getUserById(contaId);
        emailConta = (u?.user?.email || email).toLowerCase();
      } else {
        // O cadastro já tem um e-mail diferente: ele é o que o login por CPF
        // usa. Não trocamos em silêncio — o administrador decide.
        if (existente?.email && existente.email.toLowerCase() !== email) {
          return falha("email_diferente",
            `Este CPF já está cadastrado com o e-mail ${existente.email}. Use esse e-mail ou corrija o cadastro antes.`);
        }
        const { data: idPorEmail } = await db.rpc("fn_auth_id_por_email", { p_email: email });
        if (idPorEmail) {
          const { data: dono } = await db.from("pessoas").select("cpf").eq("auth_user_id", idPorEmail).maybeSingle();
          if (dono && dono.cpf !== cpf) {
            return falha("email_em_uso", "Este e-mail já é o login de outra pessoa cadastrada. Use outro e-mail.");
          }
          contaId = idPorEmail as string;
        }
      }

      // Convite para quem ainda não tem conta (cria a conta e manda o e-mail)
      let convidado = false;
      if (!contaId) {
        const { data: conv, error } = await db.auth.admin.inviteUserByEmail(email, {
          redirectTo: redirect,
          data: { nome },
        });
        if (error) throw error;
        contaId = conv.user.id;
        convidado = true;
      }

      // Cadastro em pessoas, vinculado à conta e com o perfil
      let pessoaId = existente?.id as number | undefined;
      if (existente) {
        const { error } = await db.from("pessoas")
          .update({ auth_user_id: contaId, papel, painel_ativo: true, email: existente.email || emailConta })
          .eq("id", existente.id);
        if (error) throw error;
      } else {
        const { data: nova, error } = await db.from("pessoas")
          .insert({ cpf, nome, email: emailConta, tipo: "nao_bolsista", origem: "painel:usuarios",
                    auth_user_id: contaId, papel, painel_ativo: true })
          .select("id").single();
        if (error) throw error;
        pessoaId = nova.id;
      }

      if (!convidado) await enviarLinkSenha(emailConta);
      await log(pessoaId!, "adicionado", null, papel);
      return json({ ok: true, convidado, email: emailConta });
    }

    // ======================= enviar_link =======================
    if (corpo.acao === "enviar_link") {
      const { data: alvo } = await db
        .from("pessoas")
        .select("id,nome,email,auth_user_id,papel")
        .eq("id", Number(corpo.pessoa_id))
        .maybeSingle();
      if (!alvo || !alvo.papel) return falha("nao_encontrado", "Usuário não encontrado na equipe.");
      let email = alvo.email || "";
      if (alvo.auth_user_id) {
        const { data: u } = await db.auth.admin.getUserById(alvo.auth_user_id);
        email = u?.user?.email || email;
      }
      if (!email) return falha("sem_email", "Este usuário não tem e-mail cadastrado.");
      await enviarLinkSenha(email);
      await log(alvo.id, "link_senha", null, null);
      return json({ ok: true, email });
    }

    return falha("acao_invalida", "Ação desconhecida.", 400);
  } catch (err) {
    console.error(err);
    const e = err as { message?: string; status?: number; code?: string };
    const msg = e?.message || String(err);
    if (/rate limit|security purposes|seconds/i.test(msg)) {
      return falha("limite", "O Supabase limitou o envio de e-mails. Aguarde um minuto e tente de novo.");
    }
    return json({ ok: false, motivo: "erro", mensagem: "Erro no servidor.", detalhe: msg, code: e?.code }, 500);
  }
});
