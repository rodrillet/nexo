# Instalação do Nexo no Mac

Cada instalação nova começa sem credenciais. O modo **Neste Mac** guarda os projetos, sessões, handoffs e tarefas no PostgreSQL da própria pessoa. Para usar o banco de uma equipe, selecione explicitamente um perfil SSH, VPN ou PostgreSQL. Trocar de perfil mantém os dados no servidor de origem.

## Instalação rápida

Use um Mac com Apple Silicon, macOS 13.5 ou superior e Terminal nativo. Baixe [install.sh da versão 0.13.0](https://github.com/rodrillet/nexo/releases/download/v0.13.0/install.sh) ou use o bloco abaixo. Ele baixa o script por HTTPS, verifica o SHA-256 antes da execução e instala o Nexo para a sua conta. Para a instalação local automática, tenha o [Homebrew](https://brew.sh/pt-br/) ou um PostgreSQL de 15 a 18 instalado.

```bash
(
  set -eu
  dir="$(mktemp -d)"
  cd "$dir"
  curl -q -fsSL --proto '=https' --proto-redir '=https' -o install.sh https://github.com/rodrillet/nexo/releases/download/v0.13.0/install.sh
  echo '0a304d8657b0a4db9876f6f8303e27b6862ce5ca20d11d44ba6ede03f89edcfc  install.sh' | shasum -a 256 -c -
  bash install.sh local --install-postgres
)
```

Para instalar na VPS em vez de criar um banco local, substitua a linha `bash install.sh local --install-postgres` por `bash install.sh ssh minha-vps`. O comando roda no Mac, com a chave SSH local e um servidor já verificado. Veja os [requisitos da VPS](VPS.md).

O instalador confere o SHA-256 do ZIP, o identificador, a versão e a integridade da assinatura do app. Usa `~/Applications/Nexo.app` e reconhece uma cópia compatível em `/Applications`. Se encontrar outra versão, preserve seu perfil e siga a atualização manual. A assinatura ad hoc e o checksum da mesma origem não comprovam a identidade do autor. Se o Gatekeeper impedir a abertura, use uma distribuição notarizada ou [compile localmente](../README.md#desenvolvimento).

## Opções do instalador

Execute na pasta que contém o `install.sh` verificado. Escolha uma opção.

| Comando | Resultado |
| --- | --- |
| `bash install.sh local` | Cria um banco separado com os binários PostgreSQL já instalados. |
| `bash install.sh local --install-postgres` | Se necessário, usa o Homebrew existente para instalar o PostgreSQL 17. |
| `bash install.sh local --docker` | Usa PostgreSQL 17 em contêiner na porta local 55438. Requer Docker em execução no Mac. |
| `bash install.sh ssh minha-vps` | Instala PostgreSQL, Redis e MCP na VPS com Docker Compose. A conexão fica privada por SSH. |
| `bash install.sh ssh root@meu-servidor --install-docker` | Permite instalar também o Docker e o Compose em Ubuntu ou Debian com systemd e pacotes compatíveis. |
| `bash install.sh ssh minha-vps --domain nexo.exemplo.com` | Publica o serviço por HTTPS com Caddy. Requer DNS correto e portas 80 e 443 livres. |

Acrescente `--no-open` para deixar o app fechado. Execute sem `sudo` no Mac. Mantenha o mesmo domínio ao reinstalar na VPS se quiser conservar o Caddy. A instalação privada desativa o Caddy gerenciado pelo Nexo.

Se o app já tiver uma conexão, o modo local preserva a configuração e indica **Configurações → Conexão** para adicionar outro banco. O modo SSH salva a nova VPS como perfil adicional. Feche e reabra os clientes MCP stdio para usar o novo perfil. Quando a variável `NEXO_DATABASE_URL` estiver definida, a conexão é controlada pelo ambiente.

## Pelo aplicativo

1. Abra **Neste Mac** na primeira execução ou em **Configurações → Conexão**.
2. Dê um nome ao perfil, se desejar. Selecione **Nativo** ou **Docker**. No modo nativo, ative **Instalar PostgreSQL se necessário** para permitir o uso do Homebrew.
3. Clique em **Instalar e conectar**. O assistente verifica as permissões no banco antes de gravar e abrir o perfil.

Para usar um banco existente, escolha **Túnel SSH** ou **PostgreSQL ou VPN**. A opção **Nova VPS** instala o serviço remoto. Consulte [VPS e convidados](VPS.md) e [conexão dos agentes MCP](../README.md#conectar-agentes).

## PostgreSQL nativo

O Nexo cria um cluster dedicado ao seu usuário do macOS em `~/.local/share/nexo-postgres/`. Os binários podem vir do PATH, Homebrew ou Postgres.app. O banco usa TCP em `127.0.0.1:55437`, autenticação SCRAM, um usuário de aplicação sem privilégios administrativos e senhas aleatórias distintas. Os arquivos `pgpass` e `~/Library/Application Support/Nexo/config.env` contêm credenciais. Mantenha a permissão 0600, guarde backups protegidos e evite registrar a instalação com `bash -x`.

O app ou a primeira ferramenta MCP que precisar do perfil nativo inicia o cluster, inclusive após reiniciar o Mac. O banco continua em execução após encerrar o app para atender clientes independentes. Para controlá-lo manualmente, feche os clientes antes de parar. Ajuste a pasta se o app estiver em `/Applications`.

```bash
db="$HOME/Applications/Nexo.app/Contents/Resources/public/install-db.sh"
bash "$db" --stop-native
bash "$db" --start-native
```

Em caso de falha, confira a porta 55437 e o arquivo `~/.local/share/nexo-postgres/postgres.log`. Use a versão principal registrada em `data/PG_VERSION`. Para atualizar a versão principal, faça um backup lógico e restaure em um cluster novo. O Nexo preserva uma pasta preexistente sem marcador de instalação e recusa iniciar com uma versão incompatível.

## Backup e troca de computador

Use `pg_dump` e `pg_restore` da mesma versão principal do servidor ou de uma versão compatível. Com o banco em execução, rode no Mac de origem e escolha um arquivo novo.

```bash
umask 077
export PGPASSFILE="$HOME/.local/share/nexo-postgres/pgpass"
backup="$(mktemp -d "$HOME/nexo-backup.XXXXXXXX")"
pg_dump -h 127.0.0.1 -p 55437 -U nexo_app -d nexo -Fc -f "$backup/nexo.dump"
pg_restore --list "$backup/nexo.dump" > "$backup/indice.txt"
printf 'Backup em %s\n' "$backup"
```

Transfira o dump por um canal seguro. No **Mac de destino**, instale com `bash install.sh local --install-postgres --no-open` em uma conta sem configuração anterior. Restaure no banco novo e vazio antes de iniciar o app ou os clientes MCP.

```bash
export PGPASSFILE="$HOME/.local/share/nexo-postgres/pgpass"
pg_restore -h 127.0.0.1 -p 55437 -U nexo_app -d nexo \
  --no-owner --no-privileges --exit-on-error --single-transaction /caminho/nexo.dump
```

Abra o Nexo e confira projetos, tarefas e histórico antes de retirar o computador anterior de uso. O dump contém os dados do PostgreSQL. Ajuste novamente as preferências locais, as autorizações do dispositivo, os caminhos de repositórios e as credenciais dos clientes no novo Mac.

## Verificação para desenvolvimento

Com Node.js 24 e `npm ci`, execute `npm run test:native` para inicializar PostgreSQL em pasta e porta temporárias e verificar privilégios, persistência, abertura simultânea e MCP stdio. Use `npm run test:native -- --ui` para incluir o assistente no Chrome. O teste `npm run test:install` usa ferramentas de linha de comando do Xcode, um pacote de teste assinado localmente e download simulado para validar a instalação e os parâmetros SSH sem acessar um servidor externo.
