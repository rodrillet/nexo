# Nexo em uma VPS

O serviço remoto continua atendendo agentes e convidados quando o Mac está desligado. O PostgreSQL 17 guarda projetos, tarefas, contexto, sessões e auditoria. O Redis 7.4 limita as requisições. O serviço Node.js 24 atende MCP via HTTP e a página de convidados. O Caddy 2 fornece HTTPS quando há um domínio configurado.

## Antes de instalar

- Use uma VPS Linux com Bash, OpenSSL, tar, Docker Engine atualizado e Docker Compose v2 com suporte a `up --wait`. O usuário SSH precisa ter acesso ao Docker e permissão para gravar em sua pasta pessoal. Acesso ao Docker equivale a privilégio administrativo no host.
- No Mac, configure uma chave no SSH e verifique a identidade do servidor. Os exemplos usam o alias fictício `minha-vps`. Teste com `ssh -o BatchMode=yes minha-vps 'docker compose version'`.
- Mantenha livres as portas de loopback 55439 e 47832 na VPS. Não abra essas portas no firewall. O Redis fica dentro da rede Docker, sem porta publicada. Um banco local do Nexo na porta 55438 continua independente.
- Para usar HTTPS público, reserve um domínio exclusivo. Aponte o registro A e, se houver IPv6 funcional, o AAAA para a VPS. As portas TCP 80 e 443 devem estar livres, acessíveis pela Internet e reservadas ao Caddy. Se já existir um proxy nessas portas, mantenha a instalação privada até definir como integrar os serviços.

## Instalar pelo aplicativo

1. Abra **Configurações → Conexão → Nova VPS** e informe o destino SSH.
2. Mantenha **Publicar com domínio e HTTPS** desligado para usar SSH, inclusive por uma VPN. Para acesso público, ative a opção e informe apenas o domínio em letras minúsculas.
3. Se faltar Docker, a opção **Instalar Docker se necessário** permite instalar pacotes e iniciar o serviço com systemd. Requer root no Ubuntu ou Debian e um repositório com Compose v2. Se a distribuição fornecer apenas o Compose antigo, instale o [Docker Engine com o plugin Compose](https://docs.docker.com/engine/install/) antes de repetir.
4. Clique em **Instalar e conectar**. O Mac testa o PostgreSQL por um túnel SSH e conserva o perfil anterior. Reinicie clientes MCP stdio que já estavam abertos ao trocar de banco.

Cada instalação nova cria um banco vazio. Escolher outro perfil mantém os dados no servidor original. Para reutilizar o PostgreSQL já existente sem instalar serviços, escolha **Túnel SSH** ou **PostgreSQL ou VPN**.

## Instalar pelo Terminal do Mac

Uma única execução instala ou atualiza os serviços. Use o mesmo usuário SSH em cada atualização. Ajuste o caminho se instalou o aplicativo em `~/Applications`.

```bash
bash /Applications/Nexo.app/Contents/Resources/public/install-vps.sh minha-vps
```

Para usar um domínio, execute a variante abaixo. Acrescente `--install-docker` somente se autorizar a instalação de pacotes no servidor.

```bash
bash /Applications/Nexo.app/Contents/Resources/public/install-vps.sh minha-vps --domain nexo.exemplo.com
```

Na árvore de desenvolvimento, compile com `npm run build` e use `bash scripts/install-vps.sh minha-vps`. O instalador envia pelo SSH somente o pacote do serviço e da página de convidados. O Mac conserva a conexão atual quando já existe um perfil e registra o novo em **Configurações → Conexão**. Reabra o aplicativo para atualizar a lista.

O diretório da VPS é `~/.local/share/nexo-server` e o projeto Compose se chama `nexo-server`. A reinstalação reutiliza credenciais e volumes. Se um segredo estiver ausente, recupere o diretório original antes de repetir a instalação. **Reinstalar sem domínio desliga o Caddy do Nexo e volta ao modo privado.** A atualização pode reconectar os clientes MCP. Antes de atualizar, faça uma cópia de segurança e registre o andamento das tarefas.

## Dar acesso

No modo privado, cada computador que acessa o serviço remoto precisa de um túnel ativo. O SSH pode usar o endereço privado da VPS pela VPN. Para convidados, use uma conta SSH limitada ao encaminhamento desta porta ou prefira HTTPS. Mantenha a conta administrativa da VPS privada.

```bash
ssh -NT -o ExitOnForwardFailure=yes -L 127.0.0.1:47832:127.0.0.1:47832 minha-vps
```

| Uso | Privado pelo túnel | Público pelo Caddy |
| --- | --- | --- |
| Agente MCP | `http://127.0.0.1:47832/mcp` | `https://nexo.exemplo.com/mcp` |
| Convidado | `http://127.0.0.1:47832/guest/` | `https://nexo.exemplo.com/guest/` |

Antes de compartilhar um domínio, valide o certificado e a página com `curl -fsS -o /dev/null https://nexo.exemplo.com/guest/`. A emissão automática pode levar alguns minutos após a instalação. O Caddy encaminha as rotas de convidados, MCP e o [webhook opcional do GitHub](GITHUB.md#webhook-na-vps).

1. No projeto, abra **Acessos**, selecione Leitor, Editor ou Agente MCP e defina a validade. Cadastre o agente antes de gerar sua chave.
2. Copie a chave no momento da criação. Envie o endereço e a chave em canais privados separados. A VPS armazena somente o hash da chave de convite.
3. A pessoa convidada cola a chave na página. O cliente MCP usa o transporte Streamable HTTP e envia `Authorization: Bearer <chave>` em cada requisição. Guarde a chave no gerenciador de segredos do cliente. Mantenha a chave pessoal do Mac somente no Mac.
4. Use **Auditoria** para conferir ações e **Acessos → Revogar** para bloquear novas requisições da identidade. Cada convite vale apenas para um projeto.

## Operação e diagnóstico

Em **Sistema e notificações**, acompanhe a conexão do Mac, PostgreSQL, servidor MCP e Redis. A VPS grava um sinal no PostgreSQL a cada 15 segundos. Após 45 segundos sem atualização ou diante de falha do Redis, o servidor remoto aparece offline. O diagnóstico interno não testa a resolução DNS nem a validade do certificado público.

Na VPS, verifique o estado e a prontidão.

```bash
cd ~/.local/share/nexo-server
docker compose ps
curl -fsS -o /dev/null http://127.0.0.1:47832/healthz
docker compose logs --tail 50 mcp redis
```

O serviço limita o uso a 600 requisições por minuto por endereço de origem. Clientes via túnel podem compartilhar o mesmo endereço. HTTP 429 indica excesso de requisições ou de sessões simultâneas. HTTP 401 indica que a chave está ausente, revogada, vencida ou sem o papel adequado. HTTP 503 indica indisponibilidade do serviço ou de uma dependência. Se o Redis ficar indisponível, o servidor interrompe o atendimento externo até restabelecer a proteção. O PostgreSQL continua guardando os dados.

## Cópias de segurança e restauração

Para cópias diárias com retenção configurável, use o [guia de backup criptografado](BACKUP.md). A rotina é opcional e testa a restauração em outro PostgreSQL a cada execução. Guarde `.backup/private.pem`, `.backup/certificate.pem` e `.backup/config` fora da VPS em um cofre separado das cópias.

Proteja a configuração do Mac em `~/Library/Application Support/Nexo/` e o diretório de implantação da VPS, incluindo `.managed`, `.env` e `.secrets`. As senhas de administrador, aplicação e Redis são distintas. Mantenha a pasta e seu diretório de segredos com permissão 0700. Os segredos são arquivos montados apenas nos contêineres que precisam deles. Evite depuração com `bash -x`. Nunca envie arquivos de credenciais, dumps ou chaves para o Git.

Para uma cópia manual, o exemplo abaixo cria um dump em formato personalizado, valida o índice e arquiva a configuração da implantação com os segredos. Esses arquivos ainda estão em texto claro. Use um volume privado criptografado.

```bash
cd ~/.local/share/nexo-server
umask 077
backup="$(mktemp -d "$HOME/nexo-backup.XXXXXXXX")"
docker compose exec -T postgres pg_dump -U postgres -d nexo -Fc > "$backup/nexo.dump"
docker compose exec -T postgres pg_restore --list < "$backup/nexo.dump" > "$backup/indice.txt"
tar -cf "$backup/instalacao.tar" .managed .env .secrets compose.yaml backup.sh init.sql Caddyfile remote.cjs Nexo-LICENSE.txt public
```

Guarde as cópias criptografadas fora da VPS. Teste restauração em outro host isolado, com Docker e volumes novos. Descompacte `instalacao.tar` em `~/.local/share/nexo-server` vazio, com permissão 0700. No diretório restaurado, mantenha o domínio desativado durante a verificação. Inicie somente o PostgreSQL e importe o dump em um banco novo.

```bash
docker compose up -d --wait postgres
docker compose exec -T postgres pg_restore -U postgres -d nexo --exit-on-error --single-transaction < /caminho/nexo.dump
docker compose exec -T postgres psql -X -U postgres -d nexo -c 'SELECT count(*) FROM nexo_projects'
```

Confira os dados antes de ativar os demais serviços. Revise convites restaurados, pois um backup antigo pode conter chaves que foram revogadas depois. O Redis recria os contadores e o Caddy pode emitir novos certificados. Evite remover volumes do Compose durante a manutenção.

## Teste local do instalador

No repositório com Node.js 24, dependências instaladas e Docker local em execução, rode `npm run test:vps`. O teste substitui o transporte SSH por um processo local, usa portas temporárias em loopback e executa os serviços reais em um projeto Compose descartável. Ele testa isolamento dos projetos, revogação de convite, reinstalação, restauração do PostgreSQL, queda e recuperação do Redis e retorno do HTTPS ao modo privado. O certificado de teste é emitido por uma autoridade interna do Caddy e usado somente pelo processo de teste. A emissão de certificados públicos depende do DNS e da rede da VPS.
