# Backup criptografado do Nexo na VPS

A rotina é opcional. Ela cria uma cópia lógica do banco PostgreSQL do Nexo, restaura a cópia em outro PostgreSQL 17 sem rede e só então a registra como válida. Use o usuário SSH da [instalação](VPS.md). O Mac pode ficar desligado.

## Primeira cópia

Use Bash, Docker local com Compose v2 e OpenSSL com CMS, AES-256-GCM e RSA-OAEP. Reserve espaço para as cópias e para um banco temporário no Docker. Para agendar, habilite o serviço cron com acesso do mesmo usuário ao Docker. Confirme o fuso horário da VPS com `date`.

Na VPS, com os serviços do Nexo em execução, rode os comandos abaixo. Para proteger os dados contra perda do servidor, troque `/mnt/backup-privado` por um volume privado em outro dispositivo e confirme que ele está montado antes de configurar.

```bash
cd ~/.local/share/nexo-server
bash backup.sh configure --destination /mnt/backup-privado --keep 14
bash backup.sh run
```

- Sem opções, a primeira configuração usa `~/.local/share/nexo-backups/nexo-server` no próprio servidor e guarda 14 cópias. A opção `--destination` seleciona a pasta pai. O Nexo cria nela uma subpasta com o nome do projeto Compose. Use um sistema de arquivos que permita diretórios privados, permissões Unix e links físicos.
- `--keep` aceita de 1 a 365 cópias. A contagem inclui execuções manuais. Repetir `configure` preserva as opções omitidas e a chave existente. Uma troca de destino mantém os arquivos do local anterior.
- A primeira configuração cria `.backup/private.pem`, `.backup/certificate.pem` e `.backup/config`. Guarde uma cópia protegida desses arquivos **fora da VPS e separada dos backups**. A chave privada local permite a verificação automática. Se alguém obtiver essa chave e os arquivos criptografados, poderá ler os dados. Sem a chave original não será possível recuperar as cópias.
- O destino contém o marcador `.nexo-owner` associado ao certificado. Mantenha esse arquivo. Se o volume sair do ar, a execução falha em vez de salvar no diretório vazio do ponto de montagem.

## Agendamento e monitor

Depois de verificar a primeira cópia, agende o horário diário e confira o resultado.

```bash
bash backup.sh schedule 03:08
crontab -l
```

Para alterar o horário, repita `schedule`. Para remover a regra do Nexo, use `bash backup.sh unschedule`. O cron usa o horário do servidor e precisa encontrar `docker` e `openssl` no seu `PATH`. Verifique os registros do cron após o primeiro horário programado.

Em **Sistema e notificações** ou pelo MCP administrativo `system_health`, consulte a tentativa mais recente e o tamanho e a data da última cópia válida. O monitor fica sem dados até a primeira execução registrada. Uma falha preserva a última confirmação de sucesso. Se o banco estiver inacessível, o cron não rodar ou a execução parar antes de acessar o banco, o monitor pode continuar mostrando dados antigos. Confira a data.

O processo usa `pg_dump` em formato personalizado, criptografia CMS AES-256-GCM e chave RSA de 3072 bits com OAEP e SHA-256. O dump é criptografado em fluxo. A validação verifica a integridade, restaura com o usuário da aplicação em um contêiner descartável e confere tabelas essenciais e tarefas sem projeto. A retenção remove cópias antigas do destino atual após validar e registrar a nova cópia. O banco temporário contém dados descriptografados enquanto a verificação é executada.

A cópia cobre os dados do PostgreSQL, inclusive convites e auditoria. Os sinais de saúde, os contadores Redis, os certificados do Caddy, os segredos e os arquivos de implantação ficam de fora. Guarde também a [configuração de implantação](VPS.md#cópias-de-segurança-e-restauração).

## Recuperação em outro servidor

1. Separe um host isolado, com Docker, volumes novos e a imagem `postgres:17-alpine`. Restaure a configuração da implantação em uma pasta vazia `~/.local/share/nexo-server`, com permissão 0700. Ela precisa conter `.managed`, `.env`, `.secrets`, `compose.yaml`, `init.sql`, `backup.sh` e os demais arquivos do pacote. Mantenha o acesso externo desligado.
2. Restaure os arquivos originais de `.backup` em um diretório 0700, com arquivos 0600 pertencentes ao usuário da implantação. Use apenas arquivos de procedência confiável. O script não executa a recuperação no banco ativo.
3. Substitua o caminho em `copia` pelo arquivo recebido, confira a restauração descartável e importe em um banco **vazio**. O arquivo extraído contém dados legíveis. Use um volume privado criptografado para o diretório temporário.

```bash
set -e
cd ~/.local/share/nexo-server
umask 077
copia=/mnt/backup-privado/nexo-server/ARQUIVO.nexo.cms
bash backup.sh verify "$copia"
temp="$(mktemp -d "$HOME/nexo-recuperacao.XXXXXXXX")"
bash backup.sh extract "$copia" "$temp/nexo.dump"
docker compose up -d --wait postgres
docker compose exec -T postgres pg_restore -U nexo_app -d nexo \
  --no-owner --no-privileges --single-transaction --exit-on-error < "$temp/nexo.dump"
docker compose exec -T postgres psql -X -U nexo_app -d nexo \
  -c 'SELECT count(*) FROM nexo_projects' -c 'SELECT count(*) FROM nexo_tasks'
rm -- "$temp/nexo.dump"
rmdir "$temp"
```

Se houver erro após a extração, remova o dump descriptografado quando terminar o diagnóstico. A extração exige um arquivo novo com caminho absoluto. Confira as contagens, abra o projeto em um cliente isolado e revise os acessos antes de ativar MCP, convidados e HTTPS. Convites revogados depois da cópia podem estar ativos novamente. Confira os segredos de webhook. Só então reative os demais serviços com `docker compose up -d --wait`. Reconfirme o destino, execute outra cópia e refaça o agendamento no host novo.

## Diagnóstico e teste

- Se encontrar `.backup/lock` após uma interrupção, verifique se há outro processo de backup e contêineres com `docker ps --filter "label=nexo.verify=$(cat .managed)"`. Remova a pasta vazia com `rmdir .backup/lock` somente depois de confirmar que a operação anterior terminou.
- Se uma chave sumir, recupere o par original antes de configurar de novo. Nunca envie chaves, arquivos de implantação ou dumps ao Git.
- No repositório de desenvolvimento, use `npm run test:backup` com Node.js 24, dependências instaladas, Bash, OpenSSL compatível e Docker local. O teste usa bancos descartáveis e simula o crontab em uma pasta temporária.
