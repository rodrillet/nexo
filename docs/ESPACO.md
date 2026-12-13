# Espaço no Mac

O painel **Espaço no Mac** mostra as cópias de trabalho Git e os caches de desenvolvimento de um projeto. A análise é local, mesmo que o PostgreSQL esteja em uma VPS. Cada pessoa vincula sua própria pasta para cada perfil de conexão.

## Primeira análise

O Mac precisa do Git das ferramentas de linha de comando do Xcode. Se necessário, instale-as com `xcode-select --install`.

1. Abra **Espaço no Mac** no projeto e escolha a pasta principal de um repositório Git de sua confiança. Ela deve pertencer ao seu usuário e conter a pasta `.git` original. O Nexo aceita um caminho absoluto ou iniciado por `~/`.
2. Escolha por quanto tempo reutilizar o inventário. O padrão é 10 minutos. **Verificar sempre** desativa o cache em memória. A opção de atualizar o inventário força uma nova leitura do disco.
3. Clique em **Analisar pasta**. Veja os tamanhos estimados, as restrições e as sugestões. Use o escudo para proteger um item. A proteção remove a sugestão existente para ele.
4. Antes de uma limpeza, termine os processos que usam o diretório e confira o caminho na prévia. A confirmação vale por dois minutos e só funciona no serviço que a emitiu. Uma nova verificação detecta alterações e pode exigir outra prévia.

**Desvincular pasta** preserva os arquivos. Trocar de pasta ou desvinculá-la descarta as proteções e sugestões dessa configuração. Projetos bloqueados permitem consultar o inventário, sem alterar o conteúdo.

## Worktrees

**Nova worktree** cria uma branch a partir do último commit da cópia principal, sem copiar mudanças pendentes. Para `feature/filtro` em um repositório chamado `Painel`, o destino será `~/.codex/worktrees/feature-filtro/Painel`. O nome deve começar com letra ou dígito, ter até 80 caracteres ASCII e respeitar as regras do Git. Se a pasta já existir, escolha outro nome.

O Nexo protege a cópia principal, as worktrees externas a essa estrutura e as que o Git indicar como bloqueadas, ausentes ou em HEAD destacado. A remoção também exige as seguintes condições.

- O commit faz parte da branch padrão registrada em `origin/HEAD` ou, quando essa referência inexiste, da branch local `main` ou `master`. O Nexo usa as referências locais, sem consultar a rede. Atualize as referências no Git se a integração acabou de acontecer.
- A cópia está limpa, inclusive sem arquivos ignorados ou não rastreados. Um arquivo `.env` ignorado pode impedir a remoção.
- O índice não contém submódulos nem arquivos marcados com `assume-unchanged` ou `skip-worktree`.

O Nexo usa `git worktree remove` sem forçar a operação. A branch e seus commits permanecem. Se uma mudança foi integrada por squash e a ancestralidade não puder ser verificada, revise a cópia manualmente.

## Caches

A análise considera apenas as pastas `.next/cache`, `.turbo/cache`, `node_modules/.cache`, `node_modules/.vite`, `.parcel-cache`, `.pytest_cache`, `.mypy_cache` e `.ruff_cache` na raiz de cada cópia elegível. O tamanho da worktree desconta os caches exibidos separadamente. Diretórios inacessíveis podem ficar fora da estimativa.

Arquivos versionados, links simbólicos, repositórios aninhados e arquivos de outros proprietários impedem a limpeza. Caches com mais de 100 mil entradas exigem revisão manual. A confirmação move a pasta para a Lixeira do usuário com um nome iniciado por `Nexo-`. O cache deve estar no mesmo volume da Lixeira. O espaço só será liberado depois que você esvaziá-la. O Nexo nunca esvazia a Lixeira.

## Como orientar os agentes

Conecte o cliente ao MCP pessoal do Mac por stdio ou HTTP local. Use o nome de um agente cadastrado no projeto. As políticas de agente e provedor se aplicam às alterações.

| Ferramenta          | Argumentos                           | Quando chamar                                                                                                        |
| ------------------- | ------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| `storage_inventory` | `projectId`, `refresh` opcional      | Quando precisar dos IDs, tamanhos e motivos de bloqueio. Para rever o disco depois de compilar, use `refresh: true`. |
| `storage_create`    | `projectId`, `branch`, `agent`       | Ao separar uma frente de trabalho. Retorna o caminho da nova worktree.                                               |
| `storage_suggest`   | `projectId`, `id`, `agent`, `reason` | Quando um item estiver dispensável. Registre a evidência em até 400 caracteres.                                      |

Antes de sugerir, confirme que nenhuma sessão usa aquela cópia. Informe a tarefa concluída, o commit integrado ou a compilação encerrada. Se outro agente assumiu a tarefa e continuará usando a pasta, registre isso no [handoff](HANDOFF.md) e preserve a cópia.

A pessoa revisa cada sugestão na aba **Sugestões**. Os agentes não recebem uma ferramenta de limpeza nem escolhem a pasta raiz. Clientes com convite e o MCP remoto não têm acesso ao inventário do Mac.

## Dados e limites

O caminho, o prazo de reutilização, as proteções e as sugestões ficam em arquivos locais privados por perfil e projeto, dentro de `NEXO_HOME/permissions/<perfil>/storage/`. Alterar o endereço, a credencial do banco ou o destino SSH pode exigir novo vínculo. O histórico do projeto no PostgreSQL registra o autor, o tipo de operação e o nome do item, sem o caminho absoluto e sem o conteúdo dos arquivos. Mantenha nomes de branches livres de segredos.

O painel requer conexão com o banco para verificar o projeto e registrar a atividade. As alterações no disco e a gravação do histórico não formam uma única transação. Se a conexão cair durante uma operação, atualize o inventário e confira o resultado antes de repetir.
