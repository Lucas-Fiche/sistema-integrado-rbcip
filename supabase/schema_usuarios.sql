-- =====================================================================
--  Controle de usuários do painel
--  Execute no SQL Editor DEPOIS dos schemas anteriores (dashboard,
--  auditoria, recibo, ver_comprovante, fila_recibo, status_email).
--  Pode ser executado mais de uma vez.
--
--  Perfis (coluna pessoas.papel):
--    admin   -> tudo, inclusive gerenciar os usuários do painel
--    gestor  -> vê tudo, altera status e reenvia recibos
--    leitura -> só consulta (Gestão e Acompanhamento), sem alterar nada
--    null    -> sem acesso ao painel (usuário comum dos formulários)
--  pessoas.painel_ativo = false desativa o acesso sem apagar o perfil.
--
--  Como as permissões ficam:
--    fn_pode_ver()  -> admin, gestor ou leitura ativos (políticas de LEITURA)
--    fn_is_staff()  -> admin ou gestor ativos (ALTERAR status, reenviar,
--                      destravar — as funções existentes já usam esta)
--    fn_is_admin()  -> admin ativo (gerenciar usuários)
--  A coluna is_staff continua existindo e é mantida por trigger
--  (= tem acesso ao painel), para o que ainda lê essa coluna.
-- =====================================================================

-- 1. Colunas -----------------------------------------------------------
alter table pessoas add column if not exists papel text;
alter table pessoas add column if not exists painel_ativo boolean not null default true;

alter table pessoas drop constraint if exists pessoas_papel_check;
alter table pessoas add constraint pessoas_papel_check
  check (papel is null or papel in ('admin', 'gestor', 'leitura'));

-- Quem já era staff vira administrador (era acesso total até agora)
update pessoas set papel = 'admin'
 where is_staff = true and papel is null;

-- 2. is_staff acompanha papel/painel_ativo -----------------------------
create or replace function fn_sincroniza_is_staff()
returns trigger
language plpgsql
as $$
begin
  new.is_staff := (new.papel is not null and new.painel_ativo);
  return new;
end;
$$;

drop trigger if exists trg_sincroniza_is_staff on pessoas;
create trigger trg_sincroniza_is_staff
  before insert or update of papel, painel_ativo, is_staff on pessoas
  for each row execute function fn_sincroniza_is_staff();

update pessoas set is_staff = (papel is not null and painel_ativo)
 where is_staff is distinct from (papel is not null and painel_ativo);

-- 3. Funções de permissão ---------------------------------------------
--    SECURITY DEFINER para não sofrer recursão de RLS ao consultar pessoas.
create or replace function fn_meu_papel()
returns text
language sql
security definer
stable
set search_path = public
as $$
  select p.papel
    from pessoas p
   where p.auth_user_id = auth.uid()
     and p.painel_ativo
     and p.papel is not null
   limit 1;
$$;

create or replace function fn_pode_ver()
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select coalesce(fn_meu_papel() in ('admin', 'gestor', 'leitura'), false);
$$;

-- Mesma assinatura de antes: as funções de reenvio/destravar e a política
-- de UPDATE em submissoes passam a valer só para admin e gestor.
create or replace function fn_is_staff()
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select coalesce(fn_meu_papel() in ('admin', 'gestor'), false);
$$;

create or replace function fn_is_admin()
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select coalesce(fn_meu_papel() = 'admin', false);
$$;

grant execute on function fn_meu_papel() to authenticated;
grant execute on function fn_pode_ver()   to authenticated;
grant execute on function fn_is_staff()   to authenticated;
grant execute on function fn_is_admin()   to authenticated;

-- 4. Políticas de LEITURA passam a aceitar o perfil Consulta ------------
drop policy if exists "staff le submissoes" on submissoes;
create policy "staff le submissoes"
  on submissoes for select
  to authenticated
  using (fn_pode_ver());

drop policy if exists "staff le pessoas" on pessoas;
create policy "staff le pessoas"
  on pessoas for select
  to authenticated
  using (fn_pode_ver());

drop policy if exists "staff le log" on submissoes_log;
create policy "staff le log"
  on submissoes_log for select
  to authenticated
  using (fn_pode_ver());

drop policy if exists "staff le recibos" on storage.objects;
create policy "staff le recibos"
  on storage.objects for select
  to authenticated
  using (bucket_id = 'recibos' and fn_pode_ver());

drop policy if exists "staff le comprovantes" on storage.objects;
create policy "staff le comprovantes"
  on storage.objects for select
  to authenticated
  using (bucket_id = 'comprovantes' and fn_pode_ver());

-- (A política "staff atualiza submissoes" continua com fn_is_staff():
--  agora só admin e gestor alteram status.)

-- 5. Histórico das mudanças de acesso ----------------------------------
create table if not exists usuarios_log (
  id              bigint generated always as identity primary key,
  alvo_pessoa_id  bigint references pessoas (id) on delete set null,
  alvo_nome       text,
  alvo_email      text,
  acao            text not null,  -- adicionado | papel | desativado | reativado | removido | link_senha
  de              text,
  para            text,
  autor_user_id   uuid,
  autor_nome      text,
  criado_em       timestamptz not null default now()
);
create index if not exists idx_usuarios_log_criado on usuarios_log (criado_em desc);

alter table usuarios_log enable row level security;
drop policy if exists "admin le usuarios_log" on usuarios_log;
create policy "admin le usuarios_log"
  on usuarios_log for select
  to authenticated
  using (fn_is_admin());
-- Sem INSERT/UPDATE/DELETE pela API: só as funções abaixo e a Edge
-- Function (service_role) escrevem. Nem um admin apaga o histórico.
grant select on table usuarios_log to authenticated;
grant select, insert on table usuarios_log to service_role;

-- Grava uma linha no histórico com o autor da sessão atual
create or replace function fn_registrar_usuarios_log(
  p_alvo bigint, p_acao text, p_de text, p_para text,
  p_autor uuid default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_autor uuid := coalesce(p_autor, auth.uid());
  v_autor_nome text;
  v_alvo pessoas;
begin
  select * into v_alvo from pessoas where id = p_alvo;
  select coalesce(nome, email) into v_autor_nome
    from pessoas where auth_user_id = v_autor limit 1;
  insert into usuarios_log (alvo_pessoa_id, alvo_nome, alvo_email, acao, de, para, autor_user_id, autor_nome)
  values (p_alvo, v_alvo.nome, v_alvo.email, p_acao, p_de, p_para, v_autor,
          coalesce(v_autor_nome, '(desconhecido)'));
end;
$$;
revoke all on function fn_registrar_usuarios_log(bigint, text, text, text, uuid) from public;
grant execute on function fn_registrar_usuarios_log(bigint, text, text, text, uuid) to service_role;

-- 6. Lista de usuários do painel (só admin) ----------------------------
--    Junta pessoas com auth.users para mostrar último acesso e se a
--    pessoa já definiu a senha.
drop function if exists fn_admin_listar_usuarios();
create or replace function fn_admin_listar_usuarios()
returns table (
  pessoa_id      bigint,
  nome           text,
  email          text,
  cpf            text,
  papel          text,
  painel_ativo   boolean,
  tem_conta      boolean,
  senha_definida boolean,
  convidado_em   timestamptz,
  ultimo_acesso  timestamptz,
  eu             boolean
)
language plpgsql
security definer
stable
set search_path = public, auth
as $$
begin
  if not fn_is_admin() then
    raise exception 'apenas administradores podem ver os usuários';
  end if;
  return query
    select p.id, p.nome,
           coalesce(u.email::text, p.email),
           p.cpf, p.papel, p.painel_ativo,
           u.id is not null,
           coalesce(u.encrypted_password, '') <> '',
           u.invited_at,
           u.last_sign_in_at,
           p.auth_user_id = auth.uid()
      from pessoas p
      left join auth.users u on u.id = p.auth_user_id
     where p.papel is not null
     order by p.painel_ativo desc, p.nome;
end;
$$;
grant execute on function fn_admin_listar_usuarios() to authenticated;

-- 7. Alterar perfil / ativar / desativar / remover (só admin) ----------
--    p_papel = null remove a pessoa da equipe (sem apagar o cadastro dela,
--    que continua usando os formulários normalmente).
create or replace function fn_admin_alterar_acesso(
  p_pessoa_id bigint, p_papel text, p_ativo boolean)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_antes pessoas;
  v_admins_restantes int;
begin
  if not fn_is_admin() then
    raise exception 'apenas administradores podem alterar acessos';
  end if;
  if p_papel is not null and p_papel not in ('admin', 'gestor', 'leitura') then
    raise exception 'perfil inválido: %', p_papel;
  end if;

  select * into v_antes from pessoas where id = p_pessoa_id for update;
  if not found then
    raise exception 'usuário não encontrado';
  end if;

  if v_antes.auth_user_id = auth.uid()
     and (p_papel is distinct from v_antes.papel or coalesce(p_ativo, true) is distinct from v_antes.painel_ativo) then
    raise exception 'você não pode alterar o seu próprio acesso — peça a outro administrador';
  end if;

  -- Sempre sobra pelo menos um administrador ativo
  if v_antes.papel = 'admin' and v_antes.painel_ativo
     and (p_papel is distinct from 'admin' or not coalesce(p_ativo, true)) then
    select count(*) into v_admins_restantes
      from pessoas
     where papel = 'admin' and painel_ativo and id <> p_pessoa_id;
    if v_admins_restantes = 0 then
      raise exception 'é preciso manter pelo menos um administrador ativo';
    end if;
  end if;

  update pessoas
     set papel = p_papel,
         painel_ativo = case when p_papel is null then true else coalesce(p_ativo, true) end
   where id = p_pessoa_id;

  if p_papel is null then
    perform fn_registrar_usuarios_log(p_pessoa_id, 'removido', v_antes.papel, null);
  else
    if p_papel is distinct from v_antes.papel then
      perform fn_registrar_usuarios_log(p_pessoa_id, 'papel', v_antes.papel, p_papel);
    end if;
    if coalesce(p_ativo, true) is distinct from v_antes.painel_ativo then
      perform fn_registrar_usuarios_log(p_pessoa_id,
        case when coalesce(p_ativo, true) then 'reativado' else 'desativado' end, null, null);
    end if;
  end if;

  return jsonb_build_object('ok', true);
end;
$$;
grant execute on function fn_admin_alterar_acesso(bigint, text, boolean) to authenticated;

-- 8. Apoio à Edge Function: acha a conta de login pelo e-mail -----------
create or replace function fn_auth_id_por_email(p_email text)
returns uuid
language sql
security definer
stable
set search_path = public, auth
as $$
  select id from auth.users where lower(email) = lower(trim(p_email)) limit 1;
$$;
revoke all on function fn_auth_id_por_email(text) from public, anon, authenticated;
grant execute on function fn_auth_id_por_email(text) to service_role;

-- 9. Conferência ---------------------------------------------------------
select nome, email, papel, painel_ativo, is_staff
  from pessoas
 where papel is not null
 order by nome;
