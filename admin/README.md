# Dashboard de Gestão — acesso e administração

O painel (`admin/index.html`) é restrito à equipe. O login é por **e-mail + senha**
(diferente dos formulários, que usam CPF + código). Só quem tem um perfil ativo
(`pessoas.papel`) consegue ver qualquer dado — a restrição é garantida por RLS no banco.

## Pré-requisitos (uma vez)

1. Rode `supabase/schema_dashboard.sql` no SQL Editor (cria `is_staff`,
   `fn_is_staff()` e as políticas do painel).
2. Em **Authentication → URL Configuration → Redirect URLs**, adicione a URL da
   página de definição de senha, para cada ambiente. Ex.:
   - Local: `http://localhost:8000/admin/redefinir.html`
   - Produção: `https://SEU_DOMINIO/admin/redefinir.html`
3. Confirme que o template **Authentication → Emails → Reset password** contém
   o link (`{{ .ConfirmationURL }}` — é o padrão).

## Usuários do painel (perfis e convites)

A aba **👥 Usuários** (`admin/usuarios.html`, só para administradores) gerencia
quem acessa o painel, sem SQL:

| Perfil | Pode |
|---|---|
| **Administrador** | Tudo, inclusive gerenciar usuários |
| **Gestor** | Ver tudo, alterar status e reenviar recibos |
| **Consulta** | Só visualizar a Gestão e o Acompanhamento |

- **Adicionar usuário:** nome, CPF, e-mail e perfil. Quem ainda não tem conta
  recebe um **convite** por e-mail; quem já usa os formulários recebe o link para
  **definir a senha**. Depois a pessoa entra no painel com e-mail e senha.
- **Gerenciar:** trocar o perfil, reenviar o link de senha, **desativar**
  (corta o acesso na hora, dá para reativar) ou **remover da equipe** (o cadastro
  continua; a pessoa só perde o painel e segue usando os formulários).
- Ninguém altera o próprio acesso (outro administrador precisa fazer isso).
- **Histórico de acessos:** toda mudança fica registrada com autor e data, e o
  registro não pode ser editado nem apagado pela API.

As regras valem no banco (RLS e funções), não só na tela: o perfil Consulta não
consegue alterar status nem chamando a API direto.

### Instalação (uma vez, nesta ordem)

1. **SQL:** rode [`supabase/schema_usuarios.sql`](../supabase/schema_usuarios.sql)
   no SQL Editor. Quem hoje tem `is_staff = true` vira **Administrador**, então
   ninguém perde acesso. Pode ser executado de novo sem problema.
2. **Edge Function:** publique `supabase/functions/gerenciar-usuarios` com
   **Verify JWT LIGADO** (o padrão):
   - Painel: Edge Functions → *Deploy a new function* → nome `gerenciar-usuarios`
     → cole o `index.ts`.
   - CLI: `supabase functions deploy gerenciar-usuarios`

   Ela usa `SUPABASE_URL` e `SUPABASE_SERVICE_ROLE_KEY`, que o Supabase já
   injeta. Nenhuma chave vai para o navegador.
3. **Endereços de retorno:** em **Authentication → URL Configuration**:
   - **Site URL:** `https://solicitacoes.rbcip.org`
   - **Redirect URLs:** adicione `https://solicitacoes.rbcip.org/admin/redefinir.html`

   O convite e o link de senha só levam à página de definir a senha se ela
   estiver nessa lista; senão o Supabase manda para o Site URL (a página
   inicial). A página inicial reconhece esses links e encaminha para a página
   certa, mas configurar a lista evita o desvio.
4. **E-mails no padrão visual da RBCIP:** o Supabase manda os e-mails de acesso
   com modelos próprios (em inglês). Troque pelos modelos prontos de
   [`supabase/templates/`](../supabase/templates/), no mesmo visual dos e-mails
   de recibo. Em **Authentication → Emails**, em cada modelo, cole o arquivo
   inteiro no corpo (modo HTML/Source) e ajuste o assunto:

   | Modelo do Supabase | Arquivo | Assunto sugerido |
   |---|---|---|
   | **Invite user** | `convite.html` | Seu acesso ao painel do Sistema de Solicitações - RBCIP |
   | **Reset password** | `redefinir-senha.html` | Defina sua senha do painel - RBCIP |

   O de senha também é o que chega quando você adiciona alguém que já usa os
   formulários, quando usa "Enviar link de senha" e no "Esqueci minha senha".
   Os modelos usam as variáveis `{{ .ConfirmationURL }}`, `{{ .Email }}` e
   `{{ .Data.nome }}` (o nome informado no convite; sem ele, o texto diz só
   "Olá!"). Não apague essas variáveis ao editar.

Antes do passo 1 o painel continua funcionando como antes (quem é `is_staff` tem
acesso total); a aba Usuários só mostra o aviso para rodar o SQL.

### Definir a própria senha

Na tela de login do painel, **"Esqueci / definir minha senha"** envia o link para
o e-mail informado. Serve também para quem esqueceu a senha.

### Pelo SQL (emergência)

Se nenhum administrador conseguir entrar:
```sql
update pessoas set papel = 'admin', painel_ativo = true where cpf = 'CPF_SO_DIGITOS';
```

## Relatório de gastos (PDF ou Word)

No **Acompanhamento**, o botão **Gerar relatório** baixa um relatório com os
filtros atuais (período, formulário, projeto, beneficiário), sempre só com as
solicitações **pagas**: valor total pago, quantidade, evolução por período,
divisão por formulário e maiores beneficiários (CPF parcialmente oculto).

- Funciona para qualquer projeto (ou todos) e para qualquer perfil do painel.
- É gerado no próprio navegador: nada é enviado a outro serviço.
- As bibliotecas ficam em `assets/vendor/jspdf` (PDF) e `assets/vendor/docx`
  (Word), ambas com licença MIT, e só são baixadas quando alguém gera um relatório.

## Auditoria (quem alterou o quê)

Toda mudança de status é registrada na tabela `submissoes_log` por uma trigger
no banco (`schema_auditoria.sql`) — não depende do navegador, então não há como
burlar pelo cliente. Cada linha guarda: solicitação, status anterior, status
novo, autor (`auth_user_id` + nome/e-mail no momento da ação) e data/hora.

O histórico aparece no modal de detalhe de cada solicitação, no painel.

Consulta direta no SQL Editor (ex.: tudo que uma pessoa fez):
```sql
select l.criado_em, l.autor_nome, l.de, l.para, s.formulario, s.nome
from submissoes_log l
join submissoes s on s.id = l.submissao_id
order by l.criado_em desc;
```

O log é **somente leitura** pela API: só staff consegue ler e não há política de
INSERT/UPDATE/DELETE, então nem um admin consegue apagar ou editar o histórico
(apenas a trigger escreve).

## Observações

- **Só a equipe tem senha/painel.** Usuários comuns (bolsistas/colaboradores)
  entram nos formulários por CPF + código e nunca definem senha. Mesmo que um
  deles crie uma senha, sem perfil no painel nada aparece (RLS).
- A sessão do painel é **persistente**: o admin loga uma vez e permanece logado
  no mesmo navegador até sair ou trocar de dispositivo.
