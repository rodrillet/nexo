import AppKit
import Carbon.HIToolbox
import ServiceManagement
import UniformTypeIdentifiers
import UserNotifications
import WebKit

@MainActor
final class Desktop: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler, UNUserNotificationCenterDelegate {
    private enum Connection: String {
        case connecting, online, offline, setup, unavailable

        var title: String {
            switch self {
            case .connecting: "Conectando…"
            case .online: "Conectado"
            case .offline, .unavailable: "Sem conexão"
            case .setup: "Configuração pendente"
            }
        }
    }

    private enum Command: String { case task, mcp, settings, search }

    private var window: NSWindow!
    private var view: WKWebView!
    private let status = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
    private let connectionItem = NSMenuItem()
    private let inboxItem = NSMenuItem()
    private let updateItem = NSMenuItem()
    private let loginItem = NSMenuItem(title: "Abrir ao iniciar sessão", action: #selector(toggleLogin), keyEquivalent: "")
    private var notificationsAllowed: Bool?
    private static let zoomKey = "pageZoom"
    private static let hotKeyPref = "globalHotKey"
    private let hotKeyItem = NSMenuItem(title: "Atalho global ⌃⌥N", action: #selector(toggleHotKey), keyEquivalent: "")
    private var hotKey: EventHotKeyRef?
    private static let releases = URL(string: "https://github.com/rodrillet/nexo/releases/latest")!
    private struct Requests: Decodable {
        struct Item: Decodable { let id: UUID; let title: String }
        let total: Int
        let items: [Item]
    }
    private struct Notice: Decodable {
        let text: String
        let link: String?
    }
    private var connection = Connection.connecting { didSet { updateStatus() } }
    private var pending: Command?
    private var pendingLink: String?
    private var hideAfterFullScreen = false
    private var restarting = false
    private let message = NSTextField(wrappingLabelWithString: "")
    private let retry = NSButton(title: "Tentar novamente", target: nil, action: #selector(start))
    private let indicator = NSProgressIndicator()
    private var base: URL?
    private var child: Process?
    private var input: Pipe?
    private var stdout = Data()
    private var isQuitting = false
    private var mouseDown: NSEvent?

    func applicationDidFinishLaunching(_ notification: Notification) {
        setupMenu()
        setupStatusItem()
        let screen = NSScreen.main?.visibleFrame.size ?? NSSize(width: 1460, height: 922)
        let size = NSSize(width: min(1460, screen.width - 24), height: min(922, screen.height - 24))
        window = NSWindow(contentRect: NSRect(origin: .zero, size: size),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
                          backing: .buffered, defer: false)
        window.title = "Nexo"
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.titlebarSeparatorStyle = .none
        window.minSize = NSSize(width: 780, height: 560)
        window.delegate = self
        window.isReleasedWhenClosed = false
        window.center()
        window.setFrameAutosaveName("NexoWorkspace")
        setupView()
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        UNUserNotificationCenter.current().delegate = self
        installHotKeyHandler()
        setHotKey(UserDefaults.standard.bool(forKey: Self.hotKeyPref))
        start()
        checkForUpdate()
    }

    private func setupStatusItem() {
        if let url = Bundle.main.url(forResource: "NexoTemplate", withExtension: "svg"),
           let logo = NSImage(contentsOf: url) {
            logo.size = NSSize(width: 18, height: 18)
            logo.isTemplate = true
            status.button?.image = logo
        } else {
            status.button?.title = "Nexo"
            status.length = NSStatusItem.variableLength
        }
        status.button?.setAccessibilityLabel("Nexo")
        let menu = NSMenu(title: "Nexo")
        menu.autoenablesItems = false
        connectionItem.isEnabled = false
        menu.addItem(connectionItem)
        inboxItem.title = "Pendências"
        inboxItem.isHidden = true
        menu.addItem(inboxItem)
        updateItem.isHidden = true
        updateItem.target = self
        updateItem.action = #selector(openReleases)
        menu.addItem(updateItem)
        menu.addItem(withTitle: "Abrir Nexo", action: #selector(showWindow), keyEquivalent: "").target = self
        menu.addItem(.separator())
        // Os atalhos desta lista ficam ativos só com o menu aberto. A página controla os seus.
        func add(_ command: Command, _ title: String, _ shortcut: String = "") {
            let item = menu.addItem(withTitle: title, action: #selector(sendCommand(_:)), keyEquivalent: shortcut)
            item.target = self
            item.representedObject = command.rawValue
        }
        add(.task, "Nova tarefa", "n")
        add(.mcp, "Agentes MCP")
        add(.settings, "Ajustes…", ",")
        menu.addItem(.separator())
        menu.addItem(withTitle: "Encerrar Nexo", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q").target = NSApp
        status.menu = menu
        updateStatus()
    }

    private func updateStatus() {
        connectionItem.title = "Nexo · " + connection.title
        status.button?.toolTip = connectionItem.title
        for item in status.menu?.items ?? [] {
            guard let raw = item.representedObject as? String, let command = Command(rawValue: raw) else { continue }
            switch command {
            case .task: item.isEnabled = connection == .online
            case .mcp: item.isEnabled = connection == .online || connection == .offline
            case .settings: item.isEnabled = connection == .online || connection == .offline
            case .search: item.isEnabled = connection == .online
            }
        }
        flushCommand()
        flushLink()
    }

    private func renderInbox(_ requests: Requests) {
        let menu = NSMenu(title: "Pendências")
        for item in requests.items.prefix(12) {
            let row = menu.addItem(withTitle: item.title, action: #selector(openRequest(_:)), keyEquivalent: "")
            row.representedObject = item.id
            row.target = self
        }
        inboxItem.title = "Pendências (\(requests.total))"
        inboxItem.isHidden = requests.total == 0
        NSApp.dockTile.badgeLabel = requests.total > 0 ? String(requests.total) : nil
        inboxItem.submenu = menu
        status.button?.imagePosition = .imageLeading
        status.button?.title = (status.button?.image == nil ? "Nexo" : "") + (requests.total > 0 ? " \(requests.total)" : "")
        status.length = NSStatusItem.variableLength
    }

    @objc private func openRequest(_ item: NSMenuItem) {
        guard let id = item.representedObject as? UUID, trusted(view.url), !isQuitting, !restarting else { return }
        showWindow()
        view.callAsyncJavaScript(
            "window.dispatchEvent(new CustomEvent('nexo-request', {detail: id}))",
            arguments: ["id": id.uuidString.lowercased()], in: nil, in: .page, completionHandler: nil
        )
    }

    @objc private func sendCommand(_ item: NSMenuItem) {
        guard let raw = item.representedObject as? String, let command = Command(rawValue: raw) else { return }
        pending = command
        showWindow()
        if child == nil { start() }
        flushCommand()
    }

    private func flushCommand() {
        guard let command = pending, connection != .connecting, !view.isHidden,
              trusted(view.url), !isQuitting, !restarting else { return }
        pending = nil
        view.callAsyncJavaScript(
            "window.dispatchEvent(new CustomEvent('nexo-command', {detail: command}))",
            arguments: ["command": command.rawValue], in: nil, in: .page, completionHandler: nil
        )
    }

    // MARK: Links nexo://

    /// Só `task/CHAVE-N`, `project/CHAVE` e `view/<id>` passam. O texto vem de fora do app.
    nonisolated static func destination(_ raw: String) -> String? {
        guard raw.utf8.count <= 40,
              raw.range(of: "^(task/[A-Za-z0-9]{2,8}-[0-9]{1,9}|project/[A-Za-z0-9]{2,8}|view/[a-z0-9]{6,16})$",
                        options: .regularExpression) != nil else { return nil }
        return raw
    }

    func application(_ application: NSApplication, open urls: [URL]) {
        // nexo://task/NEX-12: o tipo vem como host e o alvo como caminho.
        guard let url = urls.first(where: { $0.scheme?.lowercased() == "nexo" }),
              url.user == nil, url.port == nil, url.query == nil, url.fragment == nil,
              let link = Self.destination((url.host ?? "") + url.path) else { return }
        follow(link)
    }

    private func follow(_ link: String) {
        guard !isQuitting else { return }
        pendingLink = link
        showWindow()
        // Vindo de um link com o app oculto, a primeira ativação pode chegar antes do unhide.
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { [weak self] in
            guard let self, !self.isQuitting, NSApp.isActive == false else { return }
            self.bringToFront()
        }
        if child == nil { start() }
        flushLink()
    }

    private func flushLink() {
        guard let link = pendingLink, connection != .connecting, !view.isHidden,
              trusted(view.url), !isQuitting, !restarting else { return }
        pendingLink = nil
        view.callAsyncJavaScript(
            "window.dispatchEvent(new CustomEvent('nexo-open', {detail: link}))",
            arguments: ["link": link], in: nil, in: .page, completionHandler: nil
        )
    }

    @objc private func showWindow() {
        guard !isQuitting, let window else { return }
        hideAfterFullScreen = false
        if NSApp.activationPolicy() != .regular { NSApp.setActivationPolicy(.regular) }
        NSApp.unhide(nil)
        if window.isMiniaturized { window.deminiaturize(nil) }
        window.makeKeyAndOrderFront(nil)
        bringToFront()
    }

    /// No macOS 14 ou posterior a ativação é cooperativa e `ignoringOtherApps` deixou de valer.
    /// Depois de `unhide`, que termina de forma assíncrona, a janela precisa ser trazida de novo.
    private func bringToFront() {
        if #available(macOS 14.0, *) { NSApp.activate() } else { NSApp.activate(ignoringOtherApps: true) }
        window?.orderFrontRegardless()
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        showWindow()
        return false
    }

    private func hideWindow() {
        window.orderOut(nil)
        NSApp.setActivationPolicy(.accessory)
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        if isQuitting { return true }
        if sender.styleMask.contains(.fullScreen) {
            hideAfterFullScreen = true
            sender.toggleFullScreen(nil)
        } else {
            hideWindow()
        }
        return false
    }

    func windowDidExitFullScreen(_ notification: Notification) {
        if hideAfterFullScreen {
            hideAfterFullScreen = false
            hideWindow()
        }
    }

    private func setupView() {
        let host = window.contentView!
        let controller = WKUserContentController()
        controller.add(self, name: "nexoFolder")
        controller.add(self, name: "nexoCopy")
        controller.add(self, name: "nexoStatus")
        controller.add(self, name: "nexoNotify")
        controller.add(self, name: "nexoInbox")
        controller.add(self, name: "nexoRestart")
        controller.add(self, name: "nexoSave")
        controller.add(self, contentWorld: .defaultClient, name: "nexoDrag")
        controller.addUserScript(WKUserScript(source: """
            window.addEventListener('mousedown', event => {
              if (!event.isTrusted || event.button !== 0 || event.clientY > 48 ||
                  event.target.closest('button, a, input, textarea, select, [role], [data-no-drag], [contenteditable]')) return;
              event.preventDefault();
              window.webkit.messageHandlers.nexoDrag.postMessage(null);
            }, true);
            """, injectionTime: .atDocumentStart, forMainFrameOnly: true, in: .defaultClient))
        let configuration = WKWebViewConfiguration()
        configuration.userContentController = controller
        configuration.websiteDataStore = .nonPersistent()
        if #available(macOS 14, *) { configuration.preferences.inactiveSchedulingPolicy = .throttle }
        view = WKWebView(frame: host.bounds, configuration: configuration)
        view.autoresizingMask = [.width, .height]
        view.navigationDelegate = self
        view.uiDelegate = self
        let zoom = UserDefaults.standard.double(forKey: Self.zoomKey)
        if zoom > 0 { view.pageZoom = min(1.8, max(0.6, zoom)) }
        view.allowsMagnification = false

        NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .leftMouseUp]) { [weak self] event in
            self?.mouseDown = event.type == .leftMouseDown ? event : nil
            return event
        }
        indicator.style = .spinning
        indicator.controlSize = .small
        indicator.isDisplayedWhenStopped = false
        retry.target = self
        retry.bezelStyle = .rounded
        message.alignment = .center
        message.font = .systemFont(ofSize: 14)
        let stack = NSStackView(views: [indicator, message, retry])
        stack.translatesAutoresizingMaskIntoConstraints = false
        stack.orientation = .vertical
        stack.alignment = .centerX
        stack.spacing = 14
        host.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.centerXAnchor.constraint(equalTo: host.centerXAnchor),
            stack.centerYAnchor.constraint(equalTo: host.centerYAnchor),
            message.widthAnchor.constraint(equalToConstant: 430)
        ])
        host.addSubview(view)
    }

    private func setupMenu() {
        let menu = NSMenu()
        func group(_ name: String) -> NSMenu {
            let item = menu.addItem(withTitle: name, action: nil, keyEquivalent: "")
            let submenu = NSMenu(title: name)
            menu.setSubmenu(submenu, for: item)
            return submenu
        }
        let app = group("Nexo")
        app.addItem(withTitle: "Sobre o Nexo", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        app.addItem(withTitle: "Procurar atualizações…", action: #selector(openReleases), keyEquivalent: "").target = self
        app.addItem(.separator())
        loginItem.target = self
        loginItem.state = SMAppService.mainApp.status == .enabled ? .on : .off
        app.addItem(loginItem)
        hotKeyItem.target = self
        app.addItem(hotKeyItem)
        app.addItem(.separator())
        app.addItem(withTitle: "Ocultar Nexo", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        app.addItem(withTitle: "Ocultar outros", action: #selector(NSApplication.hideOtherApplications(_:)), keyEquivalent: "h").keyEquivalentModifierMask = [.command, .option]
        app.addItem(withTitle: "Mostrar tudo", action: #selector(NSApplication.unhideAllApplications(_:)), keyEquivalent: "")
        app.addItem(.separator())
        app.addItem(withTitle: "Encerrar Nexo", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        let edit = group("Editar")
        edit.addItem(withTitle: "Desfazer", action: Selector(("undo:")), keyEquivalent: "z")
        edit.addItem(withTitle: "Refazer", action: Selector(("redo:")), keyEquivalent: "Z")
        edit.addItem(.separator())
        edit.addItem(withTitle: "Recortar", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        edit.addItem(withTitle: "Copiar", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        edit.addItem(withTitle: "Colar", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        edit.addItem(withTitle: "Selecionar tudo", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        let display = group("Visualizar")
        display.addItem(withTitle: "Recarregar", action: #selector(reload), keyEquivalent: "r").target = self
        display.addItem(.separator())
        display.addItem(withTitle: "Tamanho real", action: #selector(zoomDefault), keyEquivalent: "0").target = self
        display.addItem(withTitle: "Ampliar", action: #selector(zoomIn), keyEquivalent: "=").target = self
        display.addItem(withTitle: "Reduzir", action: #selector(zoomOut), keyEquivalent: "-").target = self
        display.addItem(.separator())
        display.addItem(withTitle: "Tela cheia", action: #selector(NSWindow.toggleFullScreen(_:)), keyEquivalent: "f").keyEquivalentModifierMask = [.command, .control]
        let tasks = group("Tarefa")
        // Sem atalhos aqui: ⌘N, ⌘K e ⌘, continuam com a página, que conhece o contexto (diálogos, campos).
        func command(_ command: Command, _ title: String) {
            let item = tasks.addItem(withTitle: title, action: #selector(sendCommand(_:)), keyEquivalent: "")
            item.target = self
            item.representedObject = command.rawValue
        }
        command(.task, "Nova tarefa  ⌘N")
        command(.search, "Buscar tarefas  ⌘K")
        tasks.addItem(.separator())
        command(.mcp, "Agentes MCP")
        command(.settings, "Ajustes…  ⌘,")
        let windows = group("Janela")
        windows.addItem(withTitle: "Minimizar", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        windows.addItem(withTitle: "Zoom", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")
        windows.addItem(withTitle: "Fechar", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        NSApp.windowsMenu = windows
        let help = group("Ajuda")
        help.addItem(withTitle: "Guia do Nexo", action: #selector(openHelp), keyEquivalent: "?").target = self
        NSApp.helpMenu = help
        NSApp.mainMenu = menu
    }

    @objc private func zoomIn() { setZoom(view.pageZoom + 0.1) }
    @objc private func zoomOut() { setZoom(view.pageZoom - 0.1) }
    @objc private func zoomDefault() { setZoom(1) }
    private func setZoom(_ value: CGFloat) {
        view.pageZoom = min(1.8, max(0.6, value))
        UserDefaults.standard.set(Double(view.pageZoom), forKey: Self.zoomKey)
    }

    // MARK: Abrir ao iniciar sessão

    @objc private func toggleLogin() {
        let service = SMAppService.mainApp
        do {
            if service.status == .enabled { try service.unregister() } else { try service.register() }
        } catch {
            let alert = NSAlert()
            alert.messageText = "Não foi possível alterar a abertura ao iniciar sessão."
            alert.informativeText = "Confira em Ajustes do Sistema › Geral › Itens de Início. \(error.localizedDescription)"
            alert.runModal()
        }
        loginItem.state = service.status == .enabled ? .on : .off
    }

    // MARK: Atalho global

    /// ⌃⌥N mostra o Nexo de qualquer app. Desligado por padrão para não disputar atalhos.
    @objc private func toggleHotKey() {
        let on = hotKey == nil
        setHotKey(on)
        UserDefaults.standard.set(on, forKey: Self.hotKeyPref)
    }

    private func setHotKey(_ on: Bool) {
        if let hotKey { UnregisterEventHotKey(hotKey) }
        hotKey = nil
        if on {
            var ref: EventHotKeyRef?
            let id = EventHotKeyID(signature: OSType(0x4E58_4F4B), id: 1) // "NXOK"
            let status = RegisterEventHotKey(UInt32(kVK_ANSI_N), UInt32(controlKey | optionKey), id,
                                             GetApplicationEventTarget(), 0, &ref)
            if status == noErr { hotKey = ref }
        }
        hotKeyItem.state = hotKey == nil ? .off : .on
    }

    private func installHotKeyHandler() {
        var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
        InstallEventHandler(GetApplicationEventTarget(), { _, _, _ in
            DispatchQueue.main.async { MainActor.assumeIsolated { desktop.showFromHotKey() } }
            return noErr
        }, 1, &spec, nil, nil)
    }

    func showFromHotKey() { showWindow() }

    // MARK: Notificações

    private func notify(_ text: String, link: String? = nil) {
        if let sound = NSSound(named: "Glass") { sound.play() } else { NSSound.beep() }
        // Com a janela à frente, o aviso da página basta.
        guard !(NSApp.isActive && window.isVisible) else { return }
        if notificationsAllowed == true { post(text, link: link); return }
        if notificationsAllowed == false { return }
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .badge]) { granted, _ in
            Task { @MainActor in
                self.notificationsAllowed = granted
                if granted { self.post(text, link: link) }
            }
        }
    }

    private func post(_ text: String, link: String?) {
        let content = UNMutableNotificationContent()
        content.title = "Nexo"
        content.body = text
        if let link { content.userInfo = ["link": link] }
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil))
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                            withCompletionHandler completionHandler: @escaping () -> Void) {
        // O destino gravado na notificação passa pela mesma validação de um link externo.
        let link = (response.notification.request.content.userInfo["link"] as? String).flatMap(Self.destination)
        Task { @MainActor in
            if let link { self.follow(link) } else { self.showWindow() }
        }
        completionHandler()
    }

    // MARK: Atualizações

    /// Consulta a última versão publicada no GitHub uma vez por dia e avisa no menu da barra.
    private func checkForUpdate() {
        let key = "updateCheckedAt"
        let last = UserDefaults.standard.double(forKey: key)
        guard Date().timeIntervalSince1970 - last > 86400,
              let current = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String else { return }
        var request = URLRequest(url: URL(string: "https://api.github.com/repos/rodrillet/nexo/releases/latest")!)
        request.setValue("application/vnd.github+json", forHTTPHeaderField: "Accept")
        request.timeoutInterval = 15
        URLSession.shared.dataTask(with: request) { data, response, _ in
            guard (response as? HTTPURLResponse)?.statusCode == 200, let data,
                  let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let tag = json["tag_name"] as? String else { return }
            let latest = tag.hasPrefix("v") ? String(tag.dropFirst()) : tag
            Task { @MainActor in
                UserDefaults.standard.set(Date().timeIntervalSince1970, forKey: key)
                guard latest.compare(current, options: .numeric) == .orderedDescending else { return }
                self.updateItem.title = "Atualização disponível: Nexo \(latest)"
                self.updateItem.isHidden = false
                self.notify("Nexo \(latest) está disponível. Abra o menu do Nexo para baixar.")
            }
        }.resume()
    }

    @objc private func openReleases() { NSWorkspace.shared.open(Self.releases) }
    @objc private func openHelp() { NSWorkspace.shared.open(URL(string: "https://github.com/rodrillet/nexo#readme")!) }
    @objc private func reload() {
        if let base {
            connection = .connecting
            view.load(URLRequest(url: base))
        }
        else if child == nil { start() }
    }

    private func restart() {
        guard !restarting, !isQuitting, let process = child else { return }
        restarting = true
        base = nil
        pending = nil
        renderInbox(Requests(total: 0, items: []))
        connection = .connecting
        view.stopLoading()
        view.isHidden = true
        message.stringValue = "Aplicando as configurações…"
        indicator.startAnimation(nil)
        showWindow()
        if process.isRunning { stopChild() }
    }

    @objc private func start() {
        guard child == nil, !isQuitting, let resources = Bundle.main.resourceURL,
              let executable = Bundle.main.executableURL else { return }
        connection = .connecting
        message.stringValue = "Conectando ao Nexo…"
        retry.isHidden = true
        view.isHidden = true
        indicator.startAnimation(nil)
        stdout.removeAll()

        let process = Process()
        let output = Pipe()
        input = Pipe()
        process.standardInput = input
        process.standardOutput = output
        process.executableURL = executable.deletingLastPathComponent().appendingPathComponent("node")
        process.currentDirectoryURL = resources
        process.arguments = [resources.appendingPathComponent("server.cjs").path]
        var env = ProcessInfo.processInfo.environment
        env["NEXO_DESKTOP"] = "1"
        env["PATH"] = [env["PATH"] ?? "/usr/bin:/bin", "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"].joined(separator: ":")
        process.environment = env
        output.fileHandleForReading.readabilityHandler = { [weak self, weak process] handle in
            let bytes = handle.availableData
            if bytes.isEmpty { handle.readabilityHandler = nil }
            DispatchQueue.main.async {
                guard let self, let process, self.child === process, !self.isQuitting, !self.restarting else { return }
                self.read(bytes)
            }
        }
        process.terminationHandler = { [weak self] finished in
            DispatchQueue.main.async {
                guard let self, self.child === finished else { return }
                self.input = nil
                self.child = nil
                guard !self.isQuitting else { return }
                if self.restarting {
                    self.restarting = false
                    self.start()
                } else if self.retry.isHidden {
                    self.fail("O serviço do Nexo foi interrompido. Verifique a conexão e as configurações do PostgreSQL.")
                } else {
                    self.retry.isEnabled = true
                }
            }
        }
        child = process
        do { try process.run() }
        catch {
            child = nil
            input = nil
            fail("Não foi possível iniciar o serviço do Nexo. Verifique a instalação do aplicativo.")
            return
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 45) { [weak self, weak process] in
            guard let self, let process, self.child === process, !self.isQuitting,
                  self.base == nil, !self.restarting, self.retry.isHidden else { return }
            self.fail("Tempo de conexão esgotado. Verifique a rede e o acesso ao PostgreSQL.")
        }
    }

    private func read(_ bytes: Data) {
        guard base == nil, retry.isHidden else { return }
        stdout.append(bytes)
        while let lineEnd = stdout.firstIndex(of: 10) {
            let line = String(decoding: stdout[..<lineEnd], as: UTF8.self)
            stdout.removeSubrange(...lineEnd)
            if line.hasPrefix("NEXO_ERROR=") {
                fail(String(line.dropFirst("NEXO_ERROR=".count).prefix(360)))
                return
            }
            guard line.hasPrefix("NEXO_URL="),
                  let address = URL(string: String(line.dropFirst("NEXO_URL=".count))),
                  address.scheme == "http", address.host == "127.0.0.1", address.port != nil,
                  address.user == nil, address.password == nil, address.query == nil,
                  address.fragment == nil, address.path.count > 1,
                  address.absoluteString.hasSuffix("/") else { continue }
            base = address
            view.load(URLRequest(url: address))
            return
        }
        if stdout.count > 65536 { stdout.removeAll() }
    }

    private func fail(_ detail: String) {
        guard !isQuitting else { return }
        base = nil
        connection = .unavailable
        view.isHidden = true
        view.stopLoading()
        indicator.stopAnimation(nil)
        retry.isHidden = false
        retry.isEnabled = child == nil
        message.stringValue = detail
        stopChild()
    }

    private func stopChild() {
        guard let process = child, process.isRunning else { return }
        process.terminate()
        DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + 5) { [weak process] in
            guard let process, process.isRunning else { return }
            let pid = process.processIdentifier
            // O grupo é exclusivo do servidor quando ele próprio é o líder.
            if getpgid(pid) == pid { killpg(pid, SIGKILL) }
            else { kill(pid, SIGKILL) }
        }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        isQuitting = true
        guard let process = child, process.isRunning else { return .terminateNow }
        // Aguarde a última edição, mesmo se o debounce do formulário ainda estiver ativo.
        if let view, trusted(view.url) {
            var finished = false
            view.callAsyncJavaScript("await window.nexoSaveDraft?.()", arguments: [:], in: nil, in: .page) { _ in
                finished = true
            }
            let deadline = Date().addingTimeInterval(1.5)
            while !finished && Date() < deadline {
                RunLoop.current.run(until: Date().addingTimeInterval(0.01))
            }
        }
        stopChild()
        // O menu pode estar dentro do loop modal do AppKit. O limite de tempo roda
        // em uma fila independente e a saída não depende de outro evento da interface.
        process.waitUntilExit()
        return .terminateNow
    }

    private func trusted(_ url: URL?) -> Bool {
        guard let base, let url else { return false }
        return url.absoluteString.hasPrefix(base.absoluteString)
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
        let destination = navigationAction.request.url
        if trusted(destination), navigationAction.targetFrame?.isMainFrame == true {
            decisionHandler(.allow)
            return
        }
        if navigationAction.navigationType == .linkActivated,
           trusted(navigationAction.sourceFrame.request.url),
           let url = destination, url.scheme == "https", url.host != nil,
           url.user == nil, url.password == nil {
            NSWorkspace.shared.open(url)
        }
        decisionHandler(.cancel)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard trusted(webView.url) else { return }
        indicator.stopAnimation(nil)
        webView.isHidden = false
        window.makeFirstResponder(webView)
        flushCommand()
        flushLink()
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        navigationFailed(error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        navigationFailed(error)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        if base != nil { reload() }
    }

    private func navigationFailed(_ error: Error) {
        guard base != nil, (error as NSError).code != NSURLErrorCancelled else { return }
        fail("Não foi possível carregar a interface do Nexo.")
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, trusted(message.frameInfo.request.url) else { return }
        switch message.name {
        case "nexoStatus":
            guard let value = message.body as? String, let next = Connection(rawValue: value),
                  next != .connecting else { return }
            connection = next
        case "nexoInbox":
            guard let raw = message.body as? String, raw.utf8.count < 32768,
                  let requests = try? JSONDecoder().decode(Requests.self, from: Data(raw.utf8)) else { return }
            renderInbox(requests)
        case "nexoNotify":
            // A página envia {text, link}; o link diz o que abrir ao clicar no aviso.
            guard let raw = message.body as? String, raw.utf8.count <= 1024,
                  let notice = try? JSONDecoder().decode(Notice.self, from: Data(raw.utf8)),
                  !notice.text.isEmpty, notice.text.count <= 200,
                  !isQuitting, !restarting else { return }
            notify(notice.text, link: notice.link.flatMap(Self.destination))
        case "nexoSave":
            // Exportações da página: o usuário escolhe onde salvar no painel do sistema.
            guard let raw = message.body as? String, raw.utf8.count < 20_000_000,
                  let json = try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: String],
                  let name = json["name"], let text = json["text"] else { return }
            let panel = NSSavePanel()
            panel.nameFieldStringValue = (name as NSString).lastPathComponent
            panel.canCreateDirectories = true
            panel.beginSheetModal(for: window) { response in
                guard response == .OK, let url = panel.url else { return }
                do { try text.write(to: url, atomically: true, encoding: .utf8) }
                catch { NSSound.beep() }
            }
        case "nexoRestart":
            if message.body as? String == "restart" { restart() }
        case "nexoDrag":
            guard let event = mouseDown, event.window == window else { return }
            if event.clickCount == 2 { window.performZoom(nil) }
            else { window.performDrag(with: event) }
        case "nexoFolder":
            guard window.isVisible, window.attachedSheet == nil, !isQuitting, !restarting else { return }
            let picker = NSOpenPanel()
            picker.title = "Selecionar repositório Git"
            picker.prompt = "Selecionar"
            picker.canChooseDirectories = true
            picker.canChooseFiles = false
            picker.allowsMultipleSelection = false
            picker.beginSheetModal(for: window) { [weak self] response in
                guard let self, response == .OK, let url = picker.url, self.trusted(self.view.url) else { return }
                self.view.callAsyncJavaScript(
                    "window.dispatchEvent(new CustomEvent('nexo-folder', {detail: path}))",
                    arguments: ["path": url.path], in: nil, in: .page, completionHandler: nil
                )
            }
        case "nexoCopy":
            guard let text = message.body as? String, text.utf8.count <= 1_000_000 else { return }
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(text, forType: .string)
        default: break
        }
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor ([URL]?) -> Void) {
        guard frame.isMainFrame, trusted(frame.request.url), window.isVisible else {
            completionHandler(nil)
            return
        }
        let picker = NSOpenPanel()
        picker.title = "Escolher foto"
        picker.allowedContentTypes = [.jpeg, .png, .webP]
        picker.allowsMultipleSelection = false
        picker.canChooseDirectories = false
        picker.beginSheetModal(for: window) { response in
            completionHandler(response == .OK ? picker.urls : nil)
        }
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor (Bool) -> Void) {
        guard frame.isMainFrame, trusted(frame.request.url) else { completionHandler(false); return }
        let alert = NSAlert()
        alert.messageText = message
        alert.addButton(withTitle: "Confirmar")
        alert.addButton(withTitle: "Cancelar")
        alert.beginSheetModal(for: window) { result in completionHandler(result == .alertFirstButtonReturn) }
    }
}

let application = NSApplication.shared
let desktop = Desktop()
application.delegate = desktop
application.setActivationPolicy(.regular)
application.run()
