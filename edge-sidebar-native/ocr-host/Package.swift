// swift-tools-version:5.9
// Sidebar Apps OCR helper: a Chrome/Edge native messaging host that recognises the text of PDF pages
// with Apple's Vision framework, on this Mac (free, nothing leaves the computer).
import PackageDescription

let package = Package(
    name: "ocr-host",
    platforms: [.macOS(.v12)],
    targets: [
        .executableTarget(name: "ocr-host", path: "Sources/ocr-host"),
    ]
)
