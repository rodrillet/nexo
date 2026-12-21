# Distribuir o Nexo para macOS

A [versão 0.15.1](https://github.com/rodrillet/nexo/releases/tag/v0.15.1) usa o identificador `app.nexo.desktop` e exige macOS 13.5 ou posterior. O pacote para Apple Silicon se chama `Nexo-0.15.1-arm64.zip`. Cada compilação atende à arquitetura do Mac que a gerou.

[Instalação para usuários](../README.md#instalar-no-macos) · [Preparar o ambiente](../CONTRIBUTING.md) · [Configurar a VPS](../docs/VPS.md) · [Licença](../LICENSE)

## Preparar uma versão

1. Use um Mac com Xcode, Swift 6, SDK do macOS 14 ou posterior e a distribuição oficial do Node.js 24 para a arquitetura do computador. Os testes usam os executáveis do PostgreSQL e o Google Chrome. As verificações dos instaladores também usam Docker local com Compose v2.
2. A versão vem de [package.json](../package.json): o servidor MCP, o assistente e o diagnóstico a importam de `server/version.ts`. Para uma nova versão, rode `npm version <x.y.z> --no-git-tag-version`, atualize `CFBundleShortVersionString` em [Info.plist](Info.plist) e `version=` no [instalador](../scripts/install.sh), e incremente o inteiro `CFBundleVersion`. O build falha se Info.plist ou o instalador divergirem do package.json. A versão 0.15.1 usa o número de compilação 12.
3. Revise as [instruções que acompanham o ZIP](INSTALAR.txt), o [README](../README.md), os [recursos](../docs/RECURSOS.md), a [arquitetura](../docs/ARQUITETURA.md) e as [integrações do GitHub](../docs/GITHUB.md). Se modificar a identidade visual, confira `macos/mark.svg` e `macos/NexoTemplate.svg` e regenere o ícone com `swift macos/icon.swift`.

## Validar e compilar

Execute na raiz do repositório. `NEXO_MCP_PORT=0` solicita uma porta local disponível para evitar conflitos com o aplicativo em uso.

```bash
export NEXO_MCP_PORT=0
npm ci
npm run build
npm test
npm run test:ui
npm run test:management
npm run test:workspace
npm run test:flow
npm run benchmark
npm run test:native -- --ui
npm run test:install
node tests/github-ui.mjs
```

As suítes de PostgreSQL criam bancos temporários isolados. A instalação nativa usa PostgreSQL real, Chrome e MCP stdio. O teste do instalador rápido cria um app ad hoc descartável, simula o download e verifica o tratamento de argumentos SSH. Confira as telas em `build/check/`. O teste do painel GitHub usa respostas simuladas. Para validar os serviços em contêineres, inicie o Docker local e rode as três suítes abaixo. A segunda cria um ambiente Compose descartável para simular a VPS.

```bash
npm run test:installer
npm run test:vps
npm run test:backup
```

Para gerar o aplicativo e o pacote local, execute o comando a seguir. Ele compila novamente os serviços, a interface e a janela nativa antes de criar o ZIP.

```bash
npm run release
```

Se `build/Nexo.app` já foi gerado por `npm run desktop` a partir da mesma revisão, `bash macos/release.sh --skip-build` usa essa compilação. O script verifica o identificador, a versão, a arquitetura dos executáveis e a assinatura. A opção `--skip-build` depende de o conteúdo do aplicativo estar atualizado.

## Conferir o pacote

No Apple Silicon, valide a versão 0.15.1 com os comandos abaixo. Os parênteses preservam o diretório atual do Terminal.

```bash
(
  cd build || exit 1
  shasum -a 256 -c Nexo-0.15.1-arm64.zip.sha256 &&
    unzip -tq Nexo-0.15.1-arm64.zip
)
```

O resultado esperado do SHA-256 é `Nexo-0.15.1-arm64.zip: OK`. O ZIP contém uma pasta com `Nexo.app` e `INSTALAR.txt`. O aplicativo inclui o Node.js, o servidor MCP, os recursos da interface, o portal de convidados, os instaladores de PostgreSQL e VPS e os avisos de licença. As configurações de usuário e os dados dos projetos ficam fora do pacote.

> [!NOTE]
> A compilação padrão recebe assinatura local ad hoc. A soma SHA-256 ajuda a detectar alterações no arquivo. O Gatekeeper pode bloquear uma cópia baixada em outro Mac. Para distribuição com identidade verificada pela Apple, use Developer ID e notarização.

## Assinar com Developer ID

Use um certificado **Developer ID Application** com a chave privada disponível nas Chaves do Mac. Consulte as identidades e substitua o exemplo pelo nome exato do certificado.

```bash
security find-identity -v -p codesigning
export NEXO_SIGN_IDENTITY='Developer ID Application: Nome da equipe (TEAMID)'
bash macos/release.sh --skip-build --sign
```

O script trabalha em uma cópia temporária. Assina primeiro o Node.js com a permissão JIT do V8 e então assina o aplicativo com o runtime reforçado e o carimbo de tempo da Apple. `--sign` gera um pacote assinado sem enviá-lo para análise. O `build/Nexo.app` de origem conserva a assinatura local.

## Notarizar com a Apple

A opção `--notarize` inclui a assinatura. Mantenha `NEXO_SIGN_IDENTITY` definida e armazene as credenciais da Apple pelo assistente do Xcode na primeira execução. Guarde senhas, chaves e certificados fora do repositório.

```bash
xcrun notarytool store-credentials NexoNotary
export NEXO_NOTARY_PROFILE=NexoNotary
bash macos/release.sh --skip-build --notarize
```

O script envia uma cópia do aplicativo à Apple, aguarda o resultado, anexa o comprovante e valida a assinatura e a avaliação do Gatekeeper. Em caso de rejeição, use o identificador da submissão para consultar o relatório.

```bash
xcrun notarytool log ID_DA_SUBMISSAO --keychain-profile "$NEXO_NOTARY_PROFILE"
```

Cada nova execução bem-sucedida substitui o ZIP e o SHA-256 da mesma versão e arquitetura. Confira de novo o par final de arquivos antes de distribuí-lo. Para testar a assinatura de distribuição, descompacte o ZIP final em uma pasta separada e valide o aplicativo extraído.

## Publicar em GitHub Releases

A publicação é local, sem GitHub Actions. Com `build/Nexo.app` gerado por `npm run desktop` na revisão que está na `main`, escreva as notas da versão num arquivo e rode:

```bash
bash macos/publish.sh notas.md --dry-run   # monta e confere, sem publicar
bash macos/publish.sh notas.md --title 'Nexo 0.15.1 para macOS · Resumo'
```

O [script](publish.sh) confere que `package.json`, `Info.plist` e o instalador estão na mesma versão, que a árvore está limpa e igual à `origin/main`, que a tag ainda não existe e que o README e o [guia de instalação](../docs/INSTALACAO.md) trazem o SHA-256 atual de `scripts/install.sh`. Depois monta o ZIP com `macos/release.sh --skip-build`, copia o instalador, gera e confere os dois SHA-256 e cria a página com `gh release create`, anexando os quatro arquivos:

- `Nexo-0.15.1-arm64.zip`
- `Nexo-0.15.1-arm64.zip.sha256`
- `install.sh`
- `install.sh.sha256`

Use `--draft` para revisar a página antes de publicar. Para um pacote com Developer ID, gere o ZIP com `--sign` ou `--notarize` e anexe-o à versão no lugar do ad hoc.

Como o README publica o SHA-256 do instalador, atualize os links da versão e esse valor no mesmo PR que sobe a versão; `tests/docs.test.ts` falha se divergirem. Nas notas, informe a arquitetura, a versão mínima do macOS, o tipo de assinatura e o estado da notarização. Registre alterações de banco e oriente o usuário a [fazer backup](../README.md#dados-e-backup) antes de atualizar.

O [workflow de distribuição](../.github/workflows/release.yml) está desativado no repositório. Ele só compilava, testava e guardava o ZIP nos artefatos; a página da versão sempre foi criada à parte.

## Autoria e redistribuição

O Nexo é distribuído sob a [licença MIT](../LICENSE), que permite modificações, redistribuição e uso comercial. Inclua os avisos de direitos autorais de **Rodrigues ([@rodrillet](https://github.com/rodrillet))** e dos colaboradores, o texto da licença e os avisos de terceiros nos pacotes distribuídos.

## Assinar e notarizar no GitHub Actions

Se o workflow for reativado, ele assina com Developer ID e notariza quando estes segredos existem no repositório. Sem eles, o ZIP sai com assinatura ad hoc.

| Segredo | Conteúdo |
| --- | --- |
| `NEXO_CERT_P12` | Certificado Developer ID Application exportado em .p12, codificado em base64 |
| `NEXO_CERT_PASSWORD` | Senha do .p12 |
| `NEXO_SIGN_IDENTITY` | Nome da identidade, por exemplo `Developer ID Application: Nome (TEAMID)` |
| `NEXO_NOTARY_APPLE_ID` | Apple ID usado no notarytool |
| `NEXO_NOTARY_TEAM_ID` | Team ID da conta de desenvolvedor |
| `NEXO_NOTARY_PASSWORD` | Senha de app gerada em appleid.apple.com |

O app consulta a última release do GitHub uma vez por dia e mostra "Atualização disponível" no menu da barra quando houver versão mais nova.
