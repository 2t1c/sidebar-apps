// Sidebar Apps OCR helper (com.sidebarapps.ocr): a native messaging host for the Sidebar Apps extension.
// It recognises the text of a PDF's pages on this Mac with Apple's Vision framework (free, offline).
//
// Messages are JSON, each with a 4-byte length (native byte order) in front, on stdin and stdout.
// The extension never writes the PDF to disk itself: it sends the file in base64 chunks, which this
// helper puts together in its own temporary folder, recognises page by page (each page's lines go back
// as soon as they are ready) and deletes when the job ends, is cancelled, or the extension goes away.
//
//   → { op: "ping" }                                   ← { op: "pong", version, macos, autoLanguage }
//   → { op: "begin", size }                            ← { op: "ready" }
//   → { op: "chunk", seq, data (base64) }              ← { op: "ack", seq, received }
//   → { op: "run", pages?: [0-based], langs?: [..] }   ← { op: "start", total, count }
//                                                      ← { op: "page", page, width, height, lines: [{ t, x, y, w, h }] }
//                                                         (x, y, w, h: a share of the page from its top-left)
//                                                      ← { op: "done", count }
//   → { op: "cancel" }                                 ← { op: "cancelled" }
//   → { op: "words" | "related" | "embed" | "embedInfo", … }   meaning for Research search (Embed.swift)
//   anything wrong                                     ← { op: "error", error }
import AppKit
import Foundation
import PDFKit
import Vision

let VERSION = "1.1.0"
let RENDER_PIXELS: CGFloat = 2200   // the longer side of the picture Vision reads (as the manual OCR did)
let MAX_IN = 64 * 1024 * 1024       // the largest message accepted from the extension
let MAX_OUT = 1000 * 1000           // the browser's limit for a message from a host is 1 MB

// ── Messages ──
let outLock = NSLock()
func send(_ object: [String: Any]) {
    guard var data = try? JSONSerialization.data(withJSONObject: object) else { return }
    if data.count > MAX_OUT { data = (try? JSONSerialization.data(withJSONObject: ["op": "error", "error": "message too large"])) ?? Data() }
    var length = UInt32(data.count)
    outLock.lock()
    defer { outLock.unlock() }
    let header = Data(bytes: &length, count: 4)
    FileHandle.standardOutput.write(header)
    FileHandle.standardOutput.write(data)
}

func readExactly(_ count: Int) -> Data? {
    var data = Data()
    while data.count < count {
        let piece = FileHandle.standardInput.readData(ofLength: count - data.count)
        if piece.isEmpty { return nil } // the extension went away
        data.append(piece)
    }
    return data
}

func readMessage() -> [String: Any]? {
    guard let header = readExactly(4) else { return nil }
    let length = header.withUnsafeBytes { $0.load(as: UInt32.self) }
    guard length > 0, Int(length) <= MAX_IN, let body = readExactly(Int(length)) else { return nil }
    return (try? JSONSerialization.jsonObject(with: body)) as? [String: Any] ?? [:]
}

// ── The job's file, in this helper's own temporary folder ──
let workDir: URL = {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent("SidebarAppsOCR", isDirectory: true)
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    // Files a crashed run left behind (older than a day) go.
    if let names = try? FileManager.default.contentsOfDirectory(atPath: dir.path) {
        for name in names {
            let url = dir.appendingPathComponent(name)
            if let date = (try? FileManager.default.attributesOfItem(atPath: url.path))?[.modificationDate] as? Date, date < Date().addingTimeInterval(-86400) {
                try? FileManager.default.removeItem(at: url)
            }
        }
    }
    return dir
}()

final class Job {
    let url: URL
    let size: Int
    var received = 0
    var handle: FileHandle?
    let cancelled = Flag()
    let finished = Flag()
    var running = false
    init(size: Int) throws {
        url = workDir.appendingPathComponent(UUID().uuidString + ".pdf")
        self.size = size
        FileManager.default.createFile(atPath: url.path, contents: nil, attributes: [.posixPermissions: 0o600])
        handle = try FileHandle(forWritingTo: url)
    }
    func append(_ data: Data) { handle?.write(data); received += data.count }
    func finishWriting() { try? handle?.close(); handle = nil }
    func remove() { finishWriting(); try? FileManager.default.removeItem(at: url) }
}

final class Flag {
    private let lock = NSLock()
    private var value = false
    func set() { lock.lock(); value = true; lock.unlock() }
    var isSet: Bool { lock.lock(); defer { lock.unlock() }; return value }
}

// ── Recognising one page ──
func recognise(_ page: PDFPage, langs: [String]) -> (width: CGFloat, height: CGFloat, lines: [[String: Any]]) {
    let box = page.bounds(for: .cropBox)
    let turned = page.rotation % 180 != 0
    let width = turned ? box.height : box.width, height = turned ? box.width : box.height
    let scale = max(1, RENDER_PIXELS / max(width, height, 1))
    let image = page.thumbnail(of: NSSize(width: width * scale, height: height * scale), for: .cropBox)
    var rect = NSRect(origin: .zero, size: image.size)
    guard let cg = image.cgImage(forProposedRect: &rect, context: nil, hints: nil) else { return (width, height, []) }
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = true
    request.recognitionLanguages = langs
    if #available(macOS 13.0, *) { request.automaticallyDetectsLanguage = true }
    try? VNImageRequestHandler(cgImage: cg, options: [:]).perform([request])
    let lines: [[String: Any]] = (request.results ?? []).compactMap { observation in
        guard let text = observation.topCandidates(1).first?.string, !text.trimmingCharacters(in: .whitespaces).isEmpty else { return nil }
        let b = observation.boundingBox // a share of the picture, from the bottom-left
        let r = { (v: CGFloat) in (Double(v) * 100000).rounded() / 100000 }
        return ["t": text, "x": r(b.minX), "y": r(1 - b.maxY), "w": r(b.width), "h": r(b.height)]
    }
    return (width, height, lines)
}

// Pages are shared out to a few threads, each with its own copy of the document (PDFKit isn't
// thread-safe on one document); each page's lines go back as soon as they're ready.
func run(_ job: Job, pages wanted: [Int]?, langs: [String]) {
    job.finishWriting()
    guard job.received == job.size, let first = PDFDocument(url: job.url) else {
        send(["op": "error", "error": job.received == job.size ? "This file couldn't be opened as a PDF." : "The PDF didn't arrive whole."])
        job.remove()
        return
    }
    if first.isLocked { send(["op": "error", "error": "This PDF is locked with a password."]); job.remove(); return }
    let total = first.pageCount
    let list = (wanted ?? Array(0..<total)).filter { $0 >= 0 && $0 < total }
    send(["op": "start", "total": total, "count": list.count])
    let threads = max(1, min(4, ProcessInfo.processInfo.activeProcessorCount / 2, list.count))
    let lock = NSLock()
    var next = 0
    let group = DispatchGroup()
    for t in 0..<threads {
        group.enter()
        DispatchQueue.global(qos: .userInitiated).async {
            defer { group.leave() }
            guard let doc = t == 0 ? first : PDFDocument(url: job.url) else { return }
            while !job.cancelled.isSet {
                lock.lock()
                let k = next
                next += 1
                lock.unlock()
                if k >= list.count { break }
                let n = list[k]
                autoreleasepool {
                    guard let page = doc.page(at: n) else { send(["op": "page", "page": n, "width": 0, "height": 0, "lines": []]); return }
                    let result = recognise(page, langs: langs)
                    if job.cancelled.isSet { return }
                    sendPage(n, result.width, result.height, result.lines)
                }
            }
        }
    }
    group.wait()
    let wasCancelled = job.cancelled.isSet
    job.remove()
    job.finished.set()
    send(wasCancelled ? ["op": "cancelled"] : ["op": "done", "count": list.count])
}

// A page whose lines don't fit in one message goes in parts ({ part, more }).
func sendPage(_ n: Int, _ width: CGFloat, _ height: CGFloat, _ lines: [[String: Any]]) {
    var part = 0, start = 0
    let size = (try? JSONSerialization.data(withJSONObject: lines).count) ?? 0
    let per = size > 800_000 ? max(1, lines.count * 700_000 / size) : max(1, lines.count)
    repeat {
        let end = min(lines.count, start + per)
        send(["op": "page", "page": n, "width": Double(width), "height": Double(height), "lines": Array(lines[start..<end]), "part": part, "more": end < lines.count])
        part += 1
        start = end
    } while start < lines.count
}

// ── The conversation ──
var job: Job?
var jobs: [Job] = [] // every job that started running, so none is left behind at the end
let macos = ProcessInfo.processInfo.operatingSystemVersion
// Stopped by the browser: the job's file goes first.
signal(SIGTERM, SIG_IGN)
let terminate = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .global())
terminate.setEventHandler { job?.remove(); for j in jobs { j.remove() }; exit(0) }
terminate.resume()
while let message = readMessage() {
    let op = message["op"] as? String ?? ""
    switch op {
    case "ping":
        var auto = false
        if #available(macOS 13.0, *) { auto = true }
        send(["op": "pong", "version": VERSION, "macos": "\(macos.majorVersion).\(macos.minorVersion)", "autoLanguage": auto, "embed": true])
    case "embedInfo":
        send(embedInfo(message))
    case "embed":
        send(embed(message))
    case "words":
        send(wordVectors(message))
    case "related":
        send(related(message))
    case "begin":
        if let old = job { old.cancelled.set(); if !old.running { old.remove() } }
        let size = message["size"] as? Int ?? 0
        guard size > 0 else { send(["op": "error", "error": "empty file"]); continue }
        do { job = try Job(size: size); send(["op": "ready"]) } catch { send(["op": "error", "error": "Couldn't make a temporary file."]) }
    case "chunk":
        guard let current = job, !current.running, let text = message["data"] as? String, let data = Data(base64Encoded: text) else { send(["op": "error", "error": "bad chunk"]); continue }
        current.append(data)
        send(["op": "ack", "seq": message["seq"] as? Int ?? 0, "received": current.received])
    case "run":
        guard let current = job, !current.running else { send(["op": "error", "error": "no file"]); continue }
        current.running = true
        let pages = message["pages"] as? [Int]
        let langs = (message["langs"] as? [String]).flatMap { $0.isEmpty ? nil : $0 } ?? ["en-US"]
        DispatchQueue.global(qos: .userInitiated).async { run(current, pages: pages, langs: langs) }
        jobs.append(current)
    case "cancel":
        if let current = job { current.cancelled.set(); if !current.running { current.remove(); send(["op": "cancelled"]) } }
        else { send(["op": "cancelled"]) }
        job = nil
    default:
        send(["op": "error", "error": "unknown op \(op)"])
    }
}
// The extension closed the connection: stop, and leave nothing behind. The browser kills a host about
// 2 s after its port closes, so the files go first, before waiting on anything (a page being read
// finishes from PDFKit's open copy; unlinking an open file is safe on macOS).
if let current = job, !current.running { current.remove() }
for j in jobs { j.cancelled.set(); try? FileManager.default.removeItem(at: j.url) }
let deadline = Date().addingTimeInterval(8)
while jobs.contains(where: { !$0.finished.isSet }) && Date() < deadline { Thread.sleep(forTimeInterval: 0.05) }
for j in jobs { j.remove() }
exit(0)
