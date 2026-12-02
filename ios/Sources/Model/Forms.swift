import Foundation

// Forms an agent asked with ask_form (app/src/shared/forms.ts and the FormState types in the Mac repo).
// The phone shows the same form as the Mac: the draft lives on the Mac, so a half-filled form
// carries over both ways. Sending turns the draft into answers on the Mac.

/// Any JSON value. Answers and guesses have a shape per field type (see FormQuestion.type).
enum JSONValue: Codable, Hashable {
    case string(String)
    case number(Double)
    case bool(Bool)
    case array([JSONValue])
    case object([String: JSONValue])
    case null

    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() { self = .null }
        else if let b = try? c.decode(Bool.self) { self = .bool(b) }
        else if let n = try? c.decode(Double.self) { self = .number(n) }
        else if let s = try? c.decode(String.self) { self = .string(s) }
        else if let a = try? c.decode([JSONValue].self) { self = .array(a) }
        else { self = .object(try c.decode([String: JSONValue].self)) }
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .string(let s): try c.encode(s)
        case .number(let n): try c.encode(n)
        case .bool(let b): try c.encode(b)
        case .array(let a): try c.encode(a)
        case .object(let o): try c.encode(o)
        case .null: try c.encodeNil()
        }
    }

    /// For JSONSerialization, which the API's request bodies use.
    var any: Any {
        switch self {
        case .string(let s): return s
        case .number(let n): return n
        case .bool(let b): return b
        case .array(let a): return a.map(\.any)
        case .object(let o): return o.mapValues(\.any)
        case .null: return NSNull()
        }
    }

    var string: String? {
        switch self {
        case .string(let s): return s
        case .number(let n): return n == n.rounded() && abs(n) < 1e15 ? String(Int(n)) : String(n)
        default: return nil
        }
    }
    var strings: [String] { if case .array(let a) = self { return a.compactMap(\.string) } else { return [] } }
    var object: [String: JSONValue] { if case .object(let o) = self { return o } else { return [:] } }
    subscript(key: String) -> String { object[key]?.string ?? "" }
}

struct FormQuestion: Decodable, Hashable, Identifiable {
    let id: String
    let label: String
    /// text, long, choice, multi, yesno, number, money, phone, address, duration or date.
    let type: String
    var help: String?
    var options: [String]?
    var other: Bool?
    var recommended: String?
    var guess: JSONValue?
    var guessSource: String?
    var suggestions: [FormSuggestion]?
    var optional: Bool?
    var preferNot: Bool?
    var currency: String?
    /// money: "year", "month" or "either".
    var per: String?
    var followup: String?
}

struct FormSuggestion: Decodable, Hashable {
    let label: String
    let value: JSONValue
}

struct FormSection: Decodable, Hashable {
    let title: String
    let questions: [FormQuestion]
}

struct FormSpec: Decodable, Hashable {
    let title: String
    var intro: String?
    let sections: [FormSection]

    var questions: [FormQuestion] { sections.flatMap(\.questions) }
}

/// A field as you are filling it in. Values may still be half-typed text.
struct FormDraftAnswer: Codable, Hashable {
    /// "skipped" or "prefer_not".
    var status: String?
    var value: JSONValue?
    var detail: String?
    /// Still the agent's guess.
    var guess: Bool?

    var json: [String: Any] {
        var o: [String: Any] = [:]
        if let status { o["status"] = status }
        if let value { o["value"] = value.any }
        if let detail { o["detail"] = detail }
        if guess == true { o["guess"] = true }
        return o
    }
}

/// What was sent. "answered", "skipped", "prefer_not" or "unanswered".
struct FormAnswer: Decodable, Hashable {
    let status: String
    var value: JSONValue?
    var detail: String?
    var keptGuess: Bool?
}

struct FormState: Decodable, Hashable {
    let spec: FormSpec
    /// "open", "sent" or "withdrawn".
    let status: String
    var draft: [String: FormDraftAnswer]?
    var step: Int?
    var answers: [String: FormAnswer]?
    var sentAt: Double?
}

enum Forms {
    /// A field as it stands: your draft, or the agent's guess while you haven't touched it.
    static func draft(of q: FormQuestion, in draft: [String: FormDraftAnswer]) -> FormDraftAnswer {
        if let d = draft[q.id] { return d }
        if let g = q.guess { return FormDraftAnswer(value: g, guess: true) }
        return FormDraftAnswer()
    }

    private static func number(_ v: JSONValue?) -> Double? {
        guard let v else { return nil }
        if case .number(let n) = v { return n }
        let s = (v.string ?? "").lowercased().replacingOccurrences(of: ",", with: "").replacingOccurrences(of: " ", with: "")
        if s.isEmpty { return nil }
        var mult = 1.0
        var body = s
        if s.hasSuffix("k") { mult = 1e3; body = String(s.dropLast()) }
        else if s.hasSuffix("m") { mult = 1e6; body = String(s.dropLast()) }
        return Double(body).map { $0 * mult }
    }

    /// Whether a field counts as answered, the same rule the Mac uses when you send.
    static func answered(_ q: FormQuestion, _ d: FormDraftAnswer) -> Bool {
        if d.status == "skipped" || (d.status == "prefer_not" && q.preferNot == true) { return true }
        let v = d.value
        switch q.type {
        case "multi":
            return !(v?.strings.isEmpty ?? true) || (q.other == true && !(d.detail ?? "").trimmingCharacters(in: .whitespaces).isEmpty)
        case "yesno":
            if case .bool = v { return true }
            return false
        case "number":
            return number(v) != nil
        case "money":
            return number(v?.object["min"]) != nil
        case "duration":
            return number(v?.object["amount"]) != nil
        case "address":
            return ["street", "city", "state", "postcode"].contains { !(v?[$0] ?? "").trimmingCharacters(in: .whitespaces).isEmpty }
        default:
            return !(v?.string ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        }
    }

    private static func money(_ n: Double) -> String {
        if n >= 1000, n.truncatingRemainder(dividingBy: 1000) == 0 { return "\(Int(n / 1000))K" }
        return n.formatted(.number)
    }

    /// One sent answer in words, like the Mac's summary.
    static func text(_ q: FormQuestion, _ a: FormAnswer?) -> String {
        guard let a else { return "not answered" }
        switch a.status {
        case "skipped": return "skipped"
        case "prefer_not": return "prefer not to say"
        case "answered": break
        default: return "not answered"
        }
        let v = a.value ?? .null
        var s: String
        switch q.type {
        case "multi": s = v.strings.joined(separator: ", ")
        case "yesno":
            if case .bool(let b) = v { s = b ? "Yes" : "No" } else { s = "" }
            if let d = a.detail, !d.isEmpty { s += ": " + d }
        case "money":
            let o = v.object
            let min = number(o["min"]) ?? 0
            let max = number(o["max"])
            s = "\(v["currency"]) \(money(min))\(max.map { " to " + money($0) } ?? "") per \(v["per"].isEmpty ? "year" : v["per"])"
        case "duration":
            s = "\(v["amount"]) \(v["unit"])"
        case "address":
            s = ["street", "city", "state", "postcode"].map { v[$0] }.filter { !$0.isEmpty }.joined(separator: ", ")
        default: s = v.string ?? ""
        }
        return a.keptGuess == true ? s + " (kept your guess)" : s
    }
}

/// Form answers kept on the phone until the Mac has them, by form (message id). A form filled while the Mac slept was
/// lost when the sheet closed; now its draft stays here, and a Send tapped meanwhile goes when the Mac is back.
enum FormDrafts {
    static let key = "surfers.formDrafts"

    struct Kept: Codable, Equatable {
        var draft: [String: FormDraftAnswer]
        var step: Int
        /// Send was tapped while the Mac couldn't be reached.
        var send = false
    }

    static func all(_ d: UserDefaults = .standard) -> [String: Kept] {
        guard let data = d.data(forKey: key) else { return [:] }
        return (try? JSONDecoder().decode([String: Kept].self, from: data)) ?? [:]
    }

    static func get(_ id: String, _ d: UserDefaults = .standard) -> Kept? { all(d)[id] }

    /// Nothing kept: a look that reads nothing, for every state from the Mac.
    static func none(_ d: UserDefaults = .standard) -> Bool { d.data(forKey: key) == nil }

    static func set(_ id: String, _ kept: Kept?, _ d: UserDefaults = .standard) {
        var list = all(d)
        list[id] = kept
        if list.isEmpty { d.removeObject(forKey: key) } else if let data = try? JSONEncoder().encode(list) { d.set(data, forKey: key) }
    }
}
