#!/usr/bin/swift
import AppKit

// Execute no diretório do projeto com "swift macos/icon.swift".
let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
let source = try Data(contentsOf: root.appendingPathComponent("mark.svg"))
guard let mark = NSImage(data: source) else { fatalError("Não foi possível abrir mark.svg.") }
let manager = FileManager.default
let staging = manager.temporaryDirectory.appendingPathComponent("Nexo-\(UUID().uuidString).iconset")
try manager.createDirectory(at: staging, withIntermediateDirectories: true)
defer { try? manager.removeItem(at: staging) }

for pt in [16, 32, 128, 256, 512] {
    for scale in [1, 2] {
        let size = pt * scale
        let image = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: size, pixelsHigh: size,
                                     bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true,
                                     isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
        let context = NSGraphicsContext(bitmapImageRep: image)!
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = context
        context.imageInterpolation = .high
        let unit = CGFloat(size) / 1024
        let inset = (100 * unit).rounded()
        let side = CGFloat(size) - inset * 2
        let frame = NSRect(x: inset, y: inset, width: side, height: side)
        let radius = side * 0.235
        let plate = NSBezierPath(roundedRect: frame, xRadius: radius, yRadius: radius)
        NSGraphicsContext.saveGraphicsState()
        let shadow = NSShadow()
        shadow.shadowBlurRadius = 18 * unit
        shadow.shadowColor = NSColor.black.withAlphaComponent(0.26)
        shadow.shadowOffset = NSSize(width: 0, height: -10 * unit)
        shadow.set()
        NSColor.black.setFill()
        plate.fill()
        NSGraphicsContext.restoreGraphicsState()
        let graphite = NSColor(srgbRed: 0.065, green: 0.062, blue: 0.10, alpha: 1)
        let top = NSColor(srgbRed: 0.19, green: 0.18, blue: 0.245, alpha: 1)
        NSGradient(starting: graphite, ending: top)!.draw(in: plate, angle: 78)
        NSColor.white.withAlphaComponent(0.12).setStroke()
        plate.lineWidth = 2 * unit
        plate.stroke()
        let margin = (100 * unit).rounded()
        mark.draw(in: frame.insetBy(dx: margin, dy: margin), from: .zero,
                  operation: .sourceOver, fraction: 1)
        NSGraphicsContext.restoreGraphicsState()
        let suffix = scale == 2 ? "@2x" : ""
        let url = staging.appendingPathComponent("icon_\(pt)x\(pt)\(suffix).png")
        try image.representation(using: .png, properties: [:])!.write(to: url)
    }
}
let compiler = Process()
compiler.executableURL = URL(fileURLWithPath: "/usr/bin/iconutil")
compiler.arguments = ["-c", "icns", staging.path, "-o", root.appendingPathComponent("Nexo.icns").path]
try compiler.run()
compiler.waitUntilExit()
if compiler.terminationStatus != 0 {
    throw NSError(domain: "Nexo.iconutil", code: Int(compiler.terminationStatus))
}
