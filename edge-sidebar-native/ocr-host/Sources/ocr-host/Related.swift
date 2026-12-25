// Apple's on-device language model (FoundationModels, macOS 26), used only to list search words.
#if canImport(FoundationModels)
import FoundationModels
import Foundation

final class Box: @unchecked Sendable {
    private let lock = NSLock()
    private var value: String?
    func set(_ v: String) { lock.lock(); value = v; lock.unlock() }
    func get() -> String? { lock.lock(); defer { lock.unlock() }; return value }
}

@available(macOS 26.0, *)
func onDeviceAvailability() -> String {
    switch SystemLanguageModel.default.availability {
    case .available: return "available"
    case .unavailable(let reason): return "unavailable: \(reason)"
    }
}

@available(macOS 26.0, *)
func onDeviceRelated(_ question: String, _ context: String) -> String? {
    guard case .available = SystemLanguageModel.default.availability else { return nil }
    let session = LanguageModelSession(instructions: "You help a researcher search inside their own books. You only list search words. Never answer the question, never explain, never write sentences.")
    let prompt = "Question\(context.isEmpty ? "" : " about \(context)"): \"\(question)\". List up to 10 words or short phrases (1–3 words) that passages bearing on it are likely to contain: synonyms, narrower topics, related concepts, and names of people, places or institutions closely tied to it. Reply with a comma-separated list only."
    let box = Box()
    Task.detached {
        let r = try? await session.respond(to: prompt, options: GenerationOptions(temperature: 0.3, maximumResponseTokens: 90))  // capped: at 0 it can repeat itself for ever
        box.set(r?.content ?? "")
    }
    // The model answers through the main run loop, which this helper's message loop runs on: keep it
    // turning while waiting (a plain wait would block it after the first request).
    let deadline = Date().addingTimeInterval(25)
    while box.get() == nil && Date() < deadline { _ = RunLoop.main.run(mode: .default, before: Date().addingTimeInterval(0.05)) }
    let text = box.get()
    return text?.isEmpty == false ? text : nil
}
#endif
