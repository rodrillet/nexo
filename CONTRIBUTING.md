# Contribuir com o Nexo

## Preparar o Mac

Use o macOS 13.5 ou posterior para executar o aplicativo. Para compilar, instale o Xcode com Swift 6 e o SDK do macOS 14 ou superior. Instale também a distribuição oficial do Node.js 24 para a arquitetura do Mac. O pacote nativo incorpora esse executável e a licença que o acompanha.

Os testes usam os binários de servidor do PostgreSQL e uma instalação do Google Chrome. Com o Homebrew, instale as ferramentas que estiverem faltando e acrescente os binários ao ambiente da sessão.

```bash
brew install postgresql@17
brew install --cask google-chrome
export PATH="$(brew --prefix postgresql@17)/bin:$PATH"
swiftc --version
node --version
npm ci
```

## Desenvolver e testar

Execute os comandos na raiz do projeto.

```bash
npm run build
npm test
npm run test:ui
npm run test:management
npm run test:native -- --ui
npm run test:install
```

As suítes criam instâncias temporárias do PostgreSQL com socket privado ou porta de loopback descartável e removem os dados ao terminar. A suíte de interface usa o Chrome em segundo plano e grava capturas em `build/check/`. O teste nativo inclui a conexão MCP stdio e a reabertura do banco pelo app. O teste de instalação simula o download e os parâmetros SSH. Com Docker local, valide os contêineres com `npm run test:installer` e `npm run test:vps`.

Para abrir o Nexo em desenvolvimento, use um perfil e uma porta MCP temporários.

```bash
export NEXO_MCP_PORT=0
export NEXO_HOME="$(mktemp -d /tmp/nexo-dev.XXXXXXXX)"
unset NEXO_DATABASE_URL DATABASE_URL NEXO_SSH_HOST
npm run dev
```

Abra o endereço local impresso pelo processo. A URL contém um segredo de sessão. Use um banco exclusivo de desenvolvimento, pois conectar pela primeira vez pode criar tabelas. A variável `NEXO_HOME` separa as configurações. Os bancos criados por **Neste Mac** pertencem ao usuário do sistema e podem já conter projetos reais. Escolha um banco de teste em **PostgreSQL ou VPN**. Encerre o serviço com Control+C. Para validar o aplicativo nativo com o mesmo perfil isolado, use outra execução na mesma sessão do Terminal.

```bash
npm run desktop
./build/Nexo.app/Contents/MacOS/Nexo
```

Em mudanças na interface, confira os temas claro e escuro, a janela mínima de 780 × 560 px, os atalhos e a navegação por teclado. Confira também o fechamento da janela, a reabertura pela barra de menus e a saída completa com ⌘Q.

## Proteger dados e credenciais

- Mantenha configurações, perfis, chaves SSH e tokens MCP fora do repositório. O diretório padrão é `~/Library/Application Support/Nexo/`.
- Use um repositório de teste para integrações GitHub. Evite publicar issues ou comentários durante testes sem autorização.
- Verifique se diffs, logs e capturas contêm dados privados antes de compartilhar. Remova senhas, cabeçalhos de autorização, URLs locais de sessão e dados de clientes.
- Se ocorrer exposição, revogue ou substitua a credencial na origem.

## Preparar uma contribuição

Inclua um teste que reproduza a alteração. Descreva o comportamento observado e o esperado, os comandos executados e o impacto em projetos salvos. Em mudanças de banco, explique como preservar tarefas e históricos existentes. Para empacotar e validar uma versão, consulte [a distribuição para macOS](macos/RELEASE.md).

Ao modificar as ferramentas MCP, confira os perfis pessoal e convidado separadamente. O servidor expõe 50 ferramentas pessoais e 26 para agentes convidados; `tests/docs.test.ts` confere esses números e a tabela do README contra o registro. Verifique a retomada entre sessões, a atribuição de modelo e os limites de acesso ao sistema de arquivos local. Consulte os guias de [handoff](docs/HANDOFF.md), [worktrees e caches](docs/ESPACO.md) e [instalação](docs/INSTALACAO.md).

## Licença de contribuição

Ao enviar código ou documentação, confirme que você tem os direitos necessários e concorda com a [licença MIT](LICENSE). Preserve o aviso de direitos autorais de **Rodrigues ([@rodrillet](https://github.com/rodrillet))** e dos colaboradores e o texto da licença em todas as cópias ou porções substanciais do software. A MIT permite uso comercial, modificação e redistribuição.
