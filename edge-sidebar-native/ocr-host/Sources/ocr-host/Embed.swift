// Meaning vectors for Research mode's search, on this Mac (Apple's NaturalLanguage framework; free,
// offline, nothing leaves the computer). The extension sends paragraphs in batches and keeps the
// vectors itself (IndexedDB); this helper only computes them.
//
//   → { op: "embedInfo", lang?, model? }           ← { op: "embedInfo", available, model, dim, lang }
//   → { op: "embed", texts: [..], lang?, model?, id? }
//                                                   ← { op: "vectors", id, model, dim, count, data, missing }
//   data: base64 of count × dim little-endian Float32 values, each vector of length 1 (a text with no
//   vector — no known words — is all zeros and its place is in `missing`).
//   model: "sentence" (default: NLEmbedding.sentenceEmbedding, macOS 11+, one vector for the text) or
//   "contextual" (NLContextualEmbedding, macOS 14+, its token vectors averaged). The reply's `model` is
//   a versioned name ("nl-sentence-en-r1"): vectors from different names are never mixed.
import Foundation
import NaturalLanguage

let EMBED_MAX_TEXTS = 256    // per message (≈ 512 KB of Float32 base64 at 512 dimensions)
let EMBED_MAX_CHARS = 4000   // a paragraph is cut here (the sentence model reads the start anyway)

func nlLanguage(_ code: String) -> NLLanguage {
    let c = code.lowercased().prefix(2)
    switch c {
    case "en": return .english
    case "fr": return .french
    case "de": return .german
    case "es": return .spanish
    case "it": return .italian
    case "pt": return .portuguese
    case "nl": return .dutch
    case "zh": return .simplifiedChinese
    case "ja": return .japanese
    case "ko": return .korean
    case "ru": return .russian
    case "sv": return .swedish
    case "da": return .danish
    case "no", "nb": return .norwegian
    case "pl": return .polish
    case "tr": return .turkish
    case "vi": return .vietnamese
    default: return NLLanguage(String(c))
    }
}

// One embedder per thread (NLEmbedding objects aren't documented as thread-safe).
final class SentenceEmbedders {
    private let lock = NSLock()
    private var free: [NLEmbedding] = []
    let language: NLLanguage
    let dim: Int
    let revision: Int
    init?(_ language: NLLanguage) {
        guard let first = NLEmbedding.sentenceEmbedding(for: language) else { return nil }
        self.language = language
        dim = first.dimension
        revision = first.revision
        free = [first]
    }
    func take() -> NLEmbedding? {
        lock.lock()
        if let e = free.popLast() { lock.unlock(); return e }
        lock.unlock()
        return NLEmbedding.sentenceEmbedding(for: language)
    }
    func give(_ e: NLEmbedding) { lock.lock(); free.append(e); lock.unlock() }
}
var sentenceCache: [String: SentenceEmbedders] = [:]
func sentenceEmbedders(_ language: NLLanguage) -> SentenceEmbedders? {
    if let s = sentenceCache[language.rawValue] { return s }
    let s = SentenceEmbedders(language)
    if let s { sentenceCache[language.rawValue] = s }
    return s
}

@available(macOS 14.0, *)
final class Contextual {
    let model: NLContextualEmbedding
    let language: NLLanguage
    init?(_ language: NLLanguage) {
        guard let m = NLContextualEmbedding(language: language), m.hasAvailableAssets, (try? m.load()) != nil else { return nil }
        model = m
        self.language = language
    }
    var dim: Int { model.dimension }
    func vector(_ text: String) -> [Double]? {
        guard let r = try? model.embeddingResult(for: text, language: language) else { return nil }
        var sum = [Double](repeating: 0, count: model.dimension)
        var n = 0.0
        r.enumerateTokenVectors(in: text.startIndex..<text.endIndex) { v, _ in
            for i in 0..<min(v.count, sum.count) { sum[i] += v[i] }
            n += 1
            return true
        }
        return n > 0 ? sum : nil
    }
}
var contextualCache: [String: Any] = [:]

func normalised(_ v: [Double]) -> [Float]? {
    var s = 0.0
    for x in v { s += x * x }
    guard s > 0, s.isFinite else { return nil }
    let k = 1 / s.squareRoot()
    return v.map { Float($0 * k) }
}

func embedInfo(_ message: [String: Any]) -> [String: Any] {
    let lang = (message["lang"] as? String) ?? "en"
    let language = nlLanguage(lang)
    if (message["model"] as? String) == "contextual" {
        if #available(macOS 14.0, *) {
            let c = (contextualCache[language.rawValue] as? Contextual) ?? Contextual(language)
            if let c { contextualCache[language.rawValue] = c; return ["op": "embedInfo", "available": true, "model": "nl-contextual-\(language.rawValue)-r1", "dim": c.dim, "lang": language.rawValue] }
        }
        return ["op": "embedInfo", "available": false, "lang": language.rawValue]
    }
    guard let s = sentenceEmbedders(language) else { return ["op": "embedInfo", "available": false, "lang": language.rawValue] }
    return ["op": "embedInfo", "available": true, "model": "nl-sentence-\(language.rawValue)-r\(s.revision)", "dim": s.dim, "lang": language.rawValue]
}

func embed(_ message: [String: Any]) -> [String: Any] {
    let texts = ((message["texts"] as? [Any]) ?? []).prefix(EMBED_MAX_TEXTS).map { ($0 as? String ?? "").prefix(EMBED_MAX_CHARS).trimmingCharacters(in: .whitespacesAndNewlines) }
    let lang = (message["lang"] as? String) ?? "en"
    let language = nlLanguage(lang)
    let id: Any = message["id"] ?? NSNull()
    var dim = 0
    var name = ""
    var compute: ((String) -> [Double]?)? = nil
    var threads = max(1, min(6, ProcessInfo.processInfo.activeProcessorCount - 2))
    if (message["model"] as? String) == "contextual" {
        if #available(macOS 14.0, *) {
            let c = (contextualCache[language.rawValue] as? Contextual) ?? Contextual(language)
            if let c {
                contextualCache[language.rawValue] = c
                dim = c.dim
                name = "nl-contextual-\(language.rawValue)-r1"
                compute = { c.vector($0) }
                threads = 1
            }
        }
    } else if let s = sentenceEmbedders(language) {
        dim = s.dim
        name = "nl-sentence-\(language.rawValue)-r\(s.revision)"
        compute = { text in
            guard let e = s.take() else { return nil }
            defer { s.give(e) }
            return e.vector(for: text)
        }
    }
    guard let compute, dim > 0 else { return ["op": "error", "id": id, "error": "No meaning model for this language on this Mac (\(language.rawValue))."] }
    var out = [Float](repeating: 0, count: texts.count * dim)
    var missing = [Bool](repeating: false, count: texts.count)
    let lock = NSLock()
    out.withUnsafeMutableBufferPointer { buffer in
        let base = buffer.baseAddress!
        DispatchQueue.concurrentPerform(iterations: threads) { t in
            var k = t
            while k < texts.count {
                let v = texts[k].isEmpty ? nil : compute(texts[k]).flatMap(normalised)
                if let v, v.count == dim { for i in 0..<dim { base[k * dim + i] = v[i] } }
                else { lock.lock(); missing[k] = true; lock.unlock() }
                k += threads
            }
        }
    }
    let data = out.withUnsafeBufferPointer { Data(buffer: $0) }
    return ["op": "vectors", "id": id, "model": name, "dim": dim, "count": texts.count, "data": data.base64EncodedString(), "missing": missing.indices.filter { missing[$0] }]
}

// ── Word vectors (NLEmbedding.wordEmbedding): the meaning model Research search uses ──
// The extension averages the vectors of a paragraph's words itself (weighted by how rare each word
// is in the book), so it asks for each distinct word once and keeps them.
//   → { op: "words", words: [..], lang?, id? }   ← { op: "wordVectors", id, model, dim, count, data, missing }
//   data: count × dim Float32 (base64), each of length 1; unknown words are zeros, listed in `missing`.
let WORDS_MAX = 600   // 600 × 300 Float32 ≈ 960 KB of base64: under the 1 MB message limit
var wordCache: [String: NLEmbedding] = [:]
func wordVectors(_ message: [String: Any]) -> [String: Any] {
    let words = ((message["words"] as? [Any]) ?? []).prefix(WORDS_MAX).map { ($0 as? String ?? "").lowercased() }
    let language = nlLanguage((message["lang"] as? String) ?? "en")
    let id: Any = message["id"] ?? NSNull()
    let e = wordCache[language.rawValue] ?? NLEmbedding.wordEmbedding(for: language)
    guard let e else { return ["op": "error", "id": id, "error": "No word meanings for this language on this Mac (\(language.rawValue))."] }
    wordCache[language.rawValue] = e
    let dim = e.dimension
    var out = [Float](repeating: 0, count: words.count * dim)
    var missing: [Int] = []
    for (k, w) in words.enumerated() {
        guard let v = e.vector(for: w).flatMap(normalised), v.count == dim else { missing.append(k); continue }
        for i in 0..<dim { out[k * dim + i] = v[i] }
    }
    let data = out.withUnsafeBufferPointer { Data(buffer: $0) }
    return ["op": "wordVectors", "id": id, "model": "nl-words-\(language.rawValue)-r\(e.revision)", "dim": dim, "count": words.count, "data": data.base64EncodedString(), "missing": missing]
}

// ── Related words from Apple's on-device model (macOS 26 with Apple Intelligence; free, offline) ──
//   → { op: "related", question, context?, id? }   ← { op: "related", id, available, text }
//   text: the model's raw reply (a list of words; the extension reads and cleans it). It is told to
//   list search words only, never to answer.
func related(_ message: [String: Any]) -> [String: Any] {
    let id: Any = message["id"] ?? NSNull()
    let question = (message["question"] as? String ?? "").prefix(300)
    let context = (message["context"] as? String ?? "").prefix(300)
    var why = "needs macOS 26 with Apple Intelligence"
    #if canImport(FoundationModels)
    if #available(macOS 26.0, *) {
        if let text = onDeviceRelated(String(question), String(context)) { return ["op": "related", "id": id, "available": true, "text": text] }
        why = onDeviceAvailability()
    }
    #endif
    return ["op": "related", "id": id, "available": false, "text": "", "why": why]
}
