import AppKit
import Security
import Foundation

private let credentialService = "com.filmstein.snapflare.mac-engine.worker-key"

final class EngineApp: NSObject, NSApplicationDelegate, NSWindowDelegate {
    private var window: NSWindow!
    private let serverField = NSTextField(string: "https://snapflare.filmstein.com")
    private let keyField = NSSecureTextField(string: "")
    private let pasteKeyButton = NSButton(title:"粘贴密钥", target:nil, action:nil)
    private let remember = NSButton(checkboxWithTitle: "将密钥保存到 macOS 钥匙串", target: nil, action: nil)
    private let status = NSTextField(labelWithString: "未启动 · 不会领取云端任务")
    private let start = NSButton(title: "启动引擎", target: nil, action: nil)
    private let stop = NSButton(title: "处理完当前批次后停止", target: nil, action: nil)
    private let localCheck = NSButton(title: "离线自检", target: nil, action: nil)
    private let forget = NSButton(title: "忘记已保存的密钥", target: nil, action: nil)
    private let batchSize=NSPopUpButton(frame:.zero,pullsDown:false)
    private let concurrency=NSPopUpButton(frame:.zero,pullsDown:false)
    private let settingsNote=NSTextField(wrappingLabelWithString:"每批领取与本机同时精修是不同的设置。运行中修改，从下一批生效；旧服务端仍为 3 张，筛选/连拍始终串行。")
    private let batchStatus=NSTextField(labelWithString:"当前批次：空闲")
    private let engineMetrics=NSTextField(labelWithString:"引擎 CPU — · 进程树内存 RSS —")
    private let hostMetrics=NSTextField(labelWithString:"主机总体 CPU — · 可用内存估算 —")
    private let localMetrics=LocalMetrics()
    private var metricsTimer:Timer?
    private var currentBatchCount:Int?
    private var currentBatchConcurrency:Int?
    private var currentBatchCulling=false
    private let logs = NSTextView()
    private var process: Process?
    private var pipe: Pipe?
    private var buffered = ""
    private var checkMode = false
    private var quitting = false
    private var stopping = false
    private let support = FileManager.default.homeDirectoryForCurrentUser
        .appendingPathComponent("Library/Application Support/Snapflare Engine", isDirectory: true)
    private var python: URL { support.appendingPathComponent("runtime/bin/python") }
    private var resources: URL { Bundle.main.resourceURL! }
    private var model: URL { support.appendingPathComponent("models/face_landmarker.task") }
    private var settingsFile:URL {support.appendingPathComponent("throughput.json")}

    func applicationDidFinishLaunching(_ notification: Notification) {
        window = NSWindow(contentRect: NSRect(x:0,y:0,width:800,height:720),
            styleMask:[.titled,.closable,.miniaturizable,.resizable], backing:.buffered,defer:false)
        window.title = "Snapflare Engine · 本地修图与筛选"
        window.minSize = NSSize(width:700,height:640)
        window.delegate = self
        installMenus()
        let outer = NSStackView()
        outer.orientation = .vertical
        outer.alignment = .leading
        outer.spacing = 12
        outer.translatesAutoresizingMaskIntoConstraints = false
        let title = NSTextField(labelWithString:"Snapflare Engine")
        title.font = .systemFont(ofSize:28,weight:.semibold)
        outer.addArrangedSubview(title)
        let subtitle = NSTextField(wrappingLabelWithString: "Mac 本地修图 · 智能筛选 · R2 直传 · v5.1.2 / r2-v2\n启动后才会连接服务器、领取并处理已排队照片。")
        subtitle.textColor = .secondaryLabelColor
        outer.addArrangedSubview(subtitle)
        serverField.placeholderString = "HTTPS 云相册地址"
        keyField.placeholderString = "网页后台生成的 Worker Key；已保存可留空"
        for (caption, field) in [("服务地址",serverField),("连接密钥",keyField)] {
            let item = NSStackView(views:[NSTextField(labelWithString:caption),field])
            item.orientation = .horizontal; item.alignment = .centerY; item.spacing = 12
            if field === keyField {
                pasteKeyButton.target=self; pasteKeyButton.action=#selector(pasteKey)
                item.addArrangedSubview(pasteKeyButton)
            }
            field.setContentHuggingPriority(.defaultLow,for:.horizontal)
            outer.addArrangedSubview(item)
            item.widthAnchor.constraint(equalTo:outer.widthAnchor).isActive = true
        }
        let credentials = NSStackView(views:[remember,forget])
        credentials.spacing = 12
        outer.addArrangedSubview(credentials)
        remember.state = .on
        status.font = .systemFont(ofSize:14,weight:.semibold)
        outer.addArrangedSubview(status)
        let batchSaved=UserDefaults.standard.integer(forKey:"retouchBatchSize")
        let jobsSaved=UserDefaults.standard.integer(forKey:"retouchConcurrency")
        batchSize.addItems(withTitles:(1...12).map(String.init))
        concurrency.addItems(withTitles:(1...6).map(String.init))
        batchSize.selectItem(withTitle:String((1...12).contains(batchSaved) ? batchSaved : 3))
        concurrency.selectItem(withTitle:String((1...6).contains(jobsSaved) ? jobsSaved : 4))
        for menu in [batchSize,concurrency] {menu.target=self; menu.action=#selector(throughputChanged)}
        let throughput=NSStackView(views:[NSTextField(labelWithString:"下批领取"),batchSize,
            NSTextField(labelWithString:"张"),NSTextField(labelWithString:"本机精修并发"),concurrency,
            NSTextField(labelWithString:"张")])
        throughput.orientation = .horizontal;throughput.spacing=8
        outer.addArrangedSubview(throughput)
        settingsNote.font = .systemFont(ofSize:12)
        settingsNote.textColor = .secondaryLabelColor
        outer.addArrangedSubview(settingsNote)
        settingsNote.widthAnchor.constraint(equalTo:outer.widthAnchor).isActive=true
        for line in [batchStatus,engineMetrics,hostMetrics] {
            line.font = .monospacedDigitSystemFont(ofSize:12,weight:.medium)
            outer.addArrangedSubview(line)
        }
        start.bezelStyle = .rounded; stop.bezelStyle = .rounded; localCheck.bezelStyle = .rounded
        start.target=self; start.action=#selector(startEngine)
        stop.target=self; stop.action=#selector(stopEngine)
        localCheck.target=self; localCheck.action=#selector(runCheck)
        forget.target=self; forget.action=#selector(forgetKey)
        let buttons = NSStackView(views:[start,stop,localCheck]); buttons.spacing=8
        outer.addArrangedSubview(buttons)
        let logTitle = NSTextField(labelWithString:"实时日志（仅本机窗口，不上传）")
        logTitle.font = .systemFont(ofSize:12,weight:.medium)
        outer.addArrangedSubview(logTitle)
        let scroll = NSScrollView()
        scroll.hasVerticalScroller = true
        scroll.borderType = .bezelBorder
        logs.isEditable = false; logs.isSelectable = true
        logs.font = .monospacedSystemFont(ofSize:12,weight:.regular)
        logs.isVerticallyResizable = true; logs.isHorizontallyResizable = false
        logs.textContainer?.widthTracksTextView = true
        logs.autoresizingMask = [.width]
        scroll.documentView = logs
        outer.addArrangedSubview(scroll)
        scroll.widthAnchor.constraint(equalTo:outer.widthAnchor).isActive = true
        scroll.setContentHuggingPriority(.defaultLow,for:.vertical)
        let content = NSView()
        content.addSubview(outer)
        NSLayoutConstraint.activate([
            outer.topAnchor.constraint(equalTo:content.topAnchor,constant:24),
            outer.leadingAnchor.constraint(equalTo:content.leadingAnchor,constant:24),
            outer.trailingAnchor.constraint(equalTo:content.trailingAnchor,constant:-24),
            outer.bottomAnchor.constraint(equalTo:content.bottomAnchor,constant:-24),
            scroll.heightAnchor.constraint(greaterThanOrEqualToConstant: 170)
        ])
        window.contentView = content
        refreshButtons()
        append("等待操作。启动引擎会领取队列；离线自检不访问服务器。")
        if CommandLine.arguments.contains("--verify-ui") {
            guard process == nil, !stop.isEnabled, start.isEnabled, localCheck.isEnabled else { exit(2) }
            guard applyPastedKey("  sfwk_synthetic_fixture_01 \n"),
                keyField.stringValue == "sfwk_synthetic_fixture_01",
                NSApp.mainMenu?.item(withTitle:"Edit")?.submenu?.items.contains(where:{$0.keyEquivalent=="v"}) == true else { exit(3) }
            _ = window.makeFirstResponder(nil)
            keyField.stringValue = ""
            let initial=localMetrics.sample(root:getpid())
            let until=ProcessInfo.processInfo.systemUptime+0.075
            while ProcessInfo.processInfo.systemUptime < until {}
            let sampled=localMetrics.sample(root:getpid())
            guard (initial.engineRSS ?? 0)>0,initial.hostTotal>0,(initial.hostAvailable ?? 0)>0,
                  (sampled.engineCPU ?? 0)>20,sampled.hostCPU != nil,
                  batchSize.numberOfItems==12,concurrency.numberOfItems==6 else { exit(4) }
            print("Native UI initialized idle. Synthetic secure paste, Cmd+V, bounded settings and real CPU/RSS/host sampling passed. No clipboard access or worker started.")
            exit(0)
        }
        sampleMetrics()
        metricsTimer=Timer.scheduledTimer(withTimeInterval:2,repeats:true){[weak self] _ in self?.sampleMetrics()}
        metricsTimer?.tolerance=0.25
        window.center(); window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps:true)
    }

    private func saveThroughput() -> Bool {
        guard let batch=Int(batchSize.titleOfSelectedItem ?? ""),
            let jobs=Int(concurrency.titleOfSelectedItem ?? ""),
            (1...12).contains(batch),(1...6).contains(jobs) else{return false}
        do {
            // No credentials, paths or photo data are stored here. Atomic
            // rename means the running worker never sees a partial JSON file.
            let data=try JSONSerialization.data(withJSONObject:["retouchBatchSize":batch,"retouchConcurrency":jobs])
            try data.write(to:settingsFile,options:.atomic)
            try FileManager.default.setAttributes([.posixPermissions:0o600],ofItemAtPath:settingsFile.path)
            UserDefaults.standard.set(batch,forKey:"retouchBatchSize")
            UserDefaults.standard.set(jobs,forKey:"retouchConcurrency")
            return true
        } catch {return false}
    }
    @objc private func throughputChanged() {
        if saveThroughput() {
            settingsNote.stringValue="已保存：从下一批开始生效，不中断当前图片。旧服务端每批默认 3 张；筛选/连拍始终串行。"
        } else {
            settingsNote.stringValue="设置保存失败；运行中的引擎仍使用上一次有效设置。"
        }
    }
    private func formatMemory(_ bytes:UInt64?) -> String {
        guard let bytes=bytes else{return "—"}
        if bytes < 1024*1024*1024 {return String(format:"%.0f MiB",Double(bytes)/(1024*1024))}
        return String(format:"%.1f GiB",Double(bytes)/(1024*1024*1024))
    }
    private func percent(_ value:Double?) -> String {
        value.map{String(format:"%.0f%%",$0)} ?? "—"
    }
    private func sampleMetrics() {
        let pid:pid_t?=(process?.isRunning == true) ? process?.processIdentifier : nil
        let stats=localMetrics.sample(root:pid)
        engineMetrics.stringValue="引擎 CPU \(percent(stats.engineCPU))（100%=1核） · 内存 RSS \(formatMemory(stats.engineRSS))"
        hostMetrics.stringValue="主机总体 CPU \(percent(stats.hostCPU)) · 可用内存估算 \(formatMemory(stats.hostAvailable)) / \(formatMemory(stats.hostTotal))"
    }
    private func renderBatchStatus() {
        guard let total=currentBatchCount else{batchStatus.stringValue="当前批次：空闲";return}
        let detail=currentBatchConcurrency.map{String($0)} ?? "计算中"
        batchStatus.stringValue=currentBatchCulling && currentBatchConcurrency==nil ?
            "当前批次：领取 \(total) 张 · 正在串行筛选" :
            "当前批次：领取 \(total) 张 · 实际精修并发 \(detail)"
    }

    private func installMenus() {
        let bar=NSMenu()
        let appItem=NSMenuItem()
        let appMenu=NSMenu()
        appMenu.addItem(withTitle:"Quit Snapflare Engine",action:#selector(NSApplication.terminate(_:)),keyEquivalent:"q")
        appItem.submenu=appMenu;bar.addItem(appItem)
        let editItem=NSMenuItem(title:"Edit",action:nil,keyEquivalent:"")
        let editMenu=NSMenu(title:"Edit")
        for (title,action,key) in [("Undo","undo:","z"),("Cut","cut:","x"),("Copy","copy:","c"),("Select All","selectAll:","a")] {
            editMenu.addItem(withTitle:title,action:Selector(action),keyEquivalent:key)
        }
        let paste=NSMenuItem(title:"Paste",action:#selector(pasteFocusedField),keyEquivalent:"v")
        paste.target=self;editMenu.addItem(paste)
        editItem.submenu=editMenu;bar.addItem(editItem)
        NSApp.mainMenu=bar
    }
    private func applyPastedKey(_ text:String) -> Bool {
        let key=text.trimmingCharacters(in:.whitespacesAndNewlines)
        guard !key.isEmpty,!key.contains("\n"),!key.contains("\r"),!key.contains("\""),process==nil else{return false}
        // End any field editor first so the secure field and editor stay in sync.
        window.endEditing(for:keyField)
        keyField.stringValue=key
        _ = window.makeFirstResponder(keyField)
        return true
    }
    @objc private func pasteKey() {
        // Read only in response to the explicit user action. Never inspect,
        // transmit, log or echo the actual clipboard/key in diagnostics.
        guard let value=NSPasteboard.general.string(forType:.string),applyPastedKey(value) else {
            alert("剪贴板没有有效的 Worker Key 文本，请先复制密钥。");return
        }
    }
    @objc private func pasteFocusedField() {
        if let editor=keyField.currentEditor(),window.firstResponder === editor {
            pasteKey()
        } else {
            _ = NSApp.sendAction(Selector("paste:"),to:nil,from:nil)
        }
    }
    private func origin() -> String? {
        var raw = serverField.stringValue.trimmingCharacters(in:.whitespacesAndNewlines)
        if !raw.contains("://") { raw = "https://" + raw }
        guard var url = URLComponents(string:raw), url.scheme == "https",
            let host = url.host, !host.isEmpty, url.user == nil, url.password == nil,
            url.query == nil, url.fragment == nil, url.path.isEmpty || url.path == "/" else { return nil }
        url.path = ""
        return url.string
    }
    private func query(_ origin:String)->[String:Any] {
        [kSecClass as String:kSecClassGenericPassword,kSecAttrService as String:credentialService,kSecAttrAccount as String:origin]
    }
    private func readKey(_ origin:String)->String? {
        var q = query(origin); q[kSecReturnData as String]=true; q[kSecMatchLimit as String]=kSecMatchLimitOne
        var item:CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary,&item) == errSecSuccess, let data=item as? Data else { return nil }
        return String(data:data,encoding:.utf8)
    }
    private func saveKey(_ key:String,origin:String)->Bool {
        let q=query(origin), data=Data(key.utf8)
        let result=SecItemUpdate(q as CFDictionary,[kSecValueData as String:data] as CFDictionary)
        if result == errSecSuccess { return true }
        if result != errSecItemNotFound { return false }
        var entry=q; entry[kSecValueData as String]=data
        return SecItemAdd(entry as CFDictionary,nil)==errSecSuccess
    }
    @objc private func forgetKey() {
        guard let origin=origin() else { alert("请输入有效的 HTTPS 服务地址。");return }
        let a=NSAlert();a.messageText="忘记本机钥匙串中的连接密钥？";a.informativeText="不会在云端撤销密钥，也不会删除照片或任务。";a.addButton(withTitle:"忘记");a.addButton(withTitle:"取消")
        if a.runModal() == .alertFirstButtonReturn {
            let rc=SecItemDelete(query(origin) as CFDictionary)
            if rc==errSecSuccess || rc==errSecItemNotFound {keyField.stringValue="";append("本机已保存的密钥已清除。")}
            else { alert("无法删除钥匙串记录。") }
        }
    }
    private func alert(_ message:String) {
        let alert=NSAlert();alert.messageText=message;alert.runModal()
    }
    @objc private func startEngine() {
        guard process == nil else { return }
        guard let origin=origin() else { alert("请输入有效的 HTTPS 服务地址。");return }
        let typed=keyField.stringValue.trimmingCharacters(in:.whitespacesAndNewlines)
        let key=typed.isEmpty ? (readKey(origin) ?? "") : typed
        guard !key.isEmpty, !key.contains("\n"), !key.contains("\r"), !key.contains("\"") else {
            alert("请输入网页后台生成的 Worker Key。");return
        }
        if remember.state == .on && !typed.isEmpty && !saveKey(key, origin:origin) {
            append("钥匙串保存失败；本次仍可连接。")
        }
        keyField.stringValue=""
        launch(check:false,origin:origin,key:key)
    }
    @objc private func runCheck() { launch(check:true,origin:nil,key:nil) }
    private func launch(check:Bool,origin:String?,key:String?) {
        guard process == nil else { return }
        guard FileManager.default.isExecutableFile(atPath:python.path),FileManager.default.fileExists(atPath:model.path) else {
            alert("本地 Python 环境或检测模型缺失，请重新运行安装脚本。");return
        }
        if !check && !saveThroughput() {alert("无法保存本地吞吐设置。");return}
        let p=Process(), linePipe=Pipe()
        p.executableURL=python
        p.currentDirectoryURL=resources
        p.arguments=check ? [resources.appendingPathComponent("self_check.py").path] :
            ["-m","retouch_service.worker","--no-saved","--no-save","--throughput-settings",settingsFile.path]
        let allowed = Set(["HOME","PATH","TMPDIR","LANG","LC_ALL","LC_CTYPE","SSL_CERT_FILE","SSL_CERT_DIR"])
        var environment=ProcessInfo.processInfo.environment.filter { allowed.contains($0.key) }
        environment["PYTHONPATH"]=resources.appendingPathComponent("ai-lab").path
        environment["PYTHONUNBUFFERED"]="1";environment["PYTHONDONTWRITEBYTECODE"]="1"
        environment["YUNET_PATH"]=resources.appendingPathComponent("ai-lab/retouch_service/models/yunet.onnx").path
        environment["SNAPFLARE_LANDMARKER_PATH"]=model.path
        // Explicit engine credentials are handed to the child environment only, never argv or logs.
        if !check { environment["SNAPFLARE_WORKER_KEY"]=key;environment["SNAPFLARE_SERVER_URL"]=origin }
        p.environment=environment; p.standardOutput=linePipe; p.standardError=linePipe
        p.standardInput=FileHandle.nullDevice
        checkMode=check; stopping=false; buffered=""; process=p;pipe=linePipe
        status.stringValue=check ? "正在离线自检…" : "正在启动 / 连接…"
        append(check ? "开始离线自检。" : "开始引擎连接。")
        linePipe.fileHandleForReading.readabilityHandler={ [weak self,weak p] handle in
            let data=handle.availableData
            if data.isEmpty {handle.readabilityHandler=nil;return}
            DispatchQueue.main.async{if self?.process === p { self?.consume(String(decoding:data,as:UTF8.self)) }}
        }
        p.terminationHandler={ [weak self] finished in
            DispatchQueue.main.async {self?.didExit(finished)}
        }
        do {try p.run();refreshButtons()}
        catch {linePipe.fileHandleForReading.readabilityHandler=nil;process=nil;pipe=nil;status.stringValue="无法启动";append("程序启动失败：\(error.localizedDescription)");refreshButtons()}
    }
    private func consume(_ text:String) {
        buffered += text
        while let end=buffered.firstIndex(of:"\n") {
            let line=String(buffered[..<end]);buffered=String(buffered[buffered.index(after:end)...])
            append(line)
            if line.contains("领到批次"),let segment=line.components(separatedBy:"|").dropLast().last {
                currentBatchCount=Int(segment.trimmingCharacters(in:.whitespaces).prefix(while:{$0.isNumber}))
                currentBatchCulling=line.contains("筛选=True")
                currentBatchConcurrency=nil
                renderBatchStatus()
            } else if line.contains("本批精修并发"),let segment=line.components(separatedBy:"本批精修并发").last {
                currentBatchConcurrency=Int(segment.trimmingCharacters(in:.whitespaces).prefix(while:{$0.isNumber}))
                renderBatchStatus()
            } else if line.contains("批次完成") {
                currentBatchCount=nil;currentBatchConcurrency=nil;currentBatchCulling=false;renderBatchStatus()
            }
            if !checkMode && !stopping {
                if line.contains("已成功连上云相册") || line.contains("批次完成") {status.stringValue="已连接 · 等待或处理任务"}
                else if line.contains("连接云端失败") || line.contains("云端返回异常") {status.stringValue="连接异常 · 自动重连"}
                else if line.contains("密钥验证失败") {status.stringValue="密钥验证失败"}
                else if line.contains("领到批次") || line.contains("开始处理") || line.contains("开始修图") || line.contains("精修") {status.stringValue="已连接 · 正在处理"}
            }
        }
        if buffered.count>16000 {buffered=""}
    }
    private func append(_ raw:String) {
        // Defensive redaction. Avoid copying signed R2 URLs or worker keys to the on-screen log.
        let safe=raw.replacingOccurrences(of:"https://[^\\s]+\\?[^\\s]+",with:"[签名链接已隐藏]",options:.regularExpression)
            .replacingOccurrences(of:"sfwk_[A-Za-z0-9_-]+",with:"[密钥已隐藏]",options:.regularExpression)
        let line=safe+"\n"
        logs.textStorage?.append(NSAttributedString(string:line,attributes:[.font:NSFont.monospacedSystemFont(ofSize:12,weight:.regular),.foregroundColor:NSColor.labelColor]))
        if logs.string.utf16.count>100000 {logs.textStorage?.deleteCharacters(in:NSRange(location:0,length:20000))}
        logs.scrollToEndOfDocument(nil)
    }
    @objc private func stopEngine() {
        guard let p=process,p.isRunning,!stopping else { return }
        stopping=true;status.stringValue=checkMode ? "停止自检…" : "停止领取新任务 · 等待当前批次完成…"
        append(checkMode ? "请求停止自检。" : "请求安全停止：当前批次完成后退出。")
        p.terminate();refreshButtons()
    }
    private func didExit(_ p:Process) {
        guard process === p else{return}
        pipe?.fileHandleForReading.readabilityHandler=nil
        if !buffered.isEmpty {append(buffered);buffered=""}
        let good=p.terminationStatus==0
        status.stringValue=checkMode ? (good ? "离线自检通过 · 未连接服务器" : "自检失败") : (good || stopping ? "已停止 · 不会领取任务" : "引擎已退出 · 请检查日志")
        append("进程已退出（\(p.terminationStatus)）。")
        process=nil;pipe=nil;stopping=false;currentBatchCount=nil;currentBatchConcurrency=nil;currentBatchCulling=false
        renderBatchStatus();sampleMetrics();refreshButtons()
        if quitting { NSApp.reply(toApplicationShouldTerminate:true) }
    }
    private func refreshButtons() {
        let idle=process==nil
        start.isEnabled=idle;localCheck.isEnabled=idle;serverField.isEnabled=idle;keyField.isEnabled=idle;pasteKeyButton.isEnabled=idle;remember.isEnabled=idle;forget.isEnabled=idle
        stop.isEnabled = !idle && !stopping
    }
    func applicationShouldTerminate(_ sender:NSApplication)->NSApplication.TerminateReply {
        guard process != nil else { return .terminateNow }
        let a=NSAlert();a.messageText="引擎正在运行";a.informativeText="停止领取新任务，等待当前批次完成后再退出。";a.addButton(withTitle:"安全退出");a.addButton(withTitle:"继续运行")
        guard a.runModal() == .alertFirstButtonReturn else{return .terminateCancel}
        quitting=true;stopEngine();return .terminateLater
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender:NSApplication)->Bool {true}
    func windowShouldClose(_ sender:NSWindow)->Bool {
        if process != nil {NSApp.terminate(nil);return false}
        return true
    }
}

let app=NSApplication.shared
let delegate=EngineApp()
app.delegate=delegate
app.setActivationPolicy(.regular)
app.run()
