import Foundation

/// Colours a document's code block on the phone, in the Mac's six syntax kinds (kw, str, num, fn, type, com; Theme.syntax).
/// A light tokenizer, not a parser: comments, strings, numbers, keywords, Capitalised types and calls. Languages it
/// doesn't know stay plain, as on the Mac (better plain than wrongly coloured).
enum CodeColour {
    struct Run: Equatable {
        var text: String
        var kind: String?
    }

    private struct Lang {
        var line: [String]
        var block: (String, String)?
        var quotes: Set<Character>
        var keywords: Set<String>
        /// Capitalised words are types (Swift, TS, Java…), not in shell or SQL.
        var types = true
    }

    private static let cLike = Set("if else for while do switch case default break continue return function func fn let var const class struct enum interface type extends implements import export from as new this self super try catch finally throw throws async await yield static public private protected internal package void null nil true false undefined in of is guard defer where protocol extension override final init deinit mut pub use mod impl trait match loop crate go chan select map range val fun object when data sealed open lateinit typeof instanceof delete namespace using readonly abstract declare keyof get set".split(separator: " ").map(String.init))
    private static let python = Set("def class return if elif else for while in not and or is None True False import from as with try except finally raise pass break continue lambda yield global nonlocal async await self assert del print".split(separator: " ").map(String.init))
    private static let shell = Set("if then else elif fi for in do done while until case esac function return export local echo cd exit set unset source sudo npm npx git make brew".split(separator: " ").map(String.init))
    private static let sql = Set("select from where and or not insert into values update set delete create table index view drop alter add column primary key foreign references join left right inner outer on as group by order having limit offset distinct null is in like between case when then else end union all exists default unique".split(separator: " ").map(String.init))
    private static let ruby = Set("def end class module if elsif else unless while until for in do return yield begin rescue ensure raise nil true false self require puts attr_accessor".split(separator: " ").map(String.init))

    private static func lang(_ tag: String) -> Lang? {
        switch tag.lowercased() {
        case "ts", "tsx", "typescript", "js", "jsx", "javascript", "mjs", "cjs", "node", "swift", "go", "golang", "rust", "rs",
             "java", "kotlin", "kt", "c", "h", "cpp", "c++", "cc", "cs", "csharp", "c#", "dart", "php", "scala", "objc", "objective-c", "m":
            return Lang(line: ["//"], block: ("/*", "*/"), quotes: ["\"", "'", "`"], keywords: cLike)
        case "json", "jsonc", "json5":
            return Lang(line: ["//"], block: nil, quotes: ["\""], keywords: ["true", "false", "null"], types: false)
        case "py", "python", "py3":
            return Lang(line: ["#"], block: nil, quotes: ["\"", "'"], keywords: python)
        case "sh", "bash", "zsh", "shell", "console", "fish":
            return Lang(line: ["#"], block: nil, quotes: ["\"", "'"], keywords: shell, types: false)
        case "rb", "ruby":
            return Lang(line: ["#"], block: nil, quotes: ["\"", "'"], keywords: ruby)
        case "sql", "postgres", "postgresql", "mysql", "sqlite":
            return Lang(line: ["--"], block: ("/*", "*/"), quotes: ["'", "\""], keywords: sql, types: false)
        case "yaml", "yml", "toml", "ini":
            return Lang(line: ["#"], block: nil, quotes: ["\"", "'"], keywords: ["true", "false", "null", "yes", "no"], types: false)
        case "css", "scss", "less":
            return Lang(line: [], block: ("/*", "*/"), quotes: ["\"", "'"], keywords: ["important", "media", "import", "keyframes"], types: false)
        default:
            return nil
        }
    }

    /// The code as one list of runs per line, or nil when the language isn't one the phone colours.
    static func lines(_ code: String, lang tag: String) -> [[Run]]? {
        guard let lang = lang(tag) else { return nil }
        let sqlLike = !lang.types && lang.keywords == sql
        var out: [[Run]] = []
        var inBlock = false
        for raw in code.components(separatedBy: "\n") {
            var runs: [Run] = []
            let s = Array(raw)
            var i = 0
            func push(_ text: String, _ kind: String?) {
                if let last = runs.last, last.kind == kind { runs[runs.count - 1].text += text } else { runs.append(Run(text: text, kind: kind)) }
            }
            func starts(_ token: String, at k: Int) -> Bool {
                let t = Array(token)
                return k + t.count <= s.count && Array(s[k..<k + t.count]) == t
            }
            while i < s.count {
                if inBlock, let (_, close) = lang.block {
                    var j = i
                    while j < s.count, !starts(close, at: j) { j += 1 }
                    if j < s.count { j += close.count; inBlock = false }
                    push(String(s[i..<j]), "com"); i = j; continue
                }
                if let (open, close) = lang.block, starts(open, at: i) {
                    var j = i + open.count
                    while j < s.count, !starts(close, at: j) { j += 1 }
                    if j < s.count { j += close.count } else { inBlock = true }
                    push(String(s[i..<j]), "com"); i = j; continue
                }
                if lang.line.contains(where: { starts($0, at: i) }) { push(String(s[i...]), "com"); break }
                let c = s[i]
                if lang.quotes.contains(c) {
                    var j = i + 1
                    while j < s.count, s[j] != c { j += s[j] == "\\" ? 2 : 1 }
                    j = min(j + 1, s.count)
                    push(String(s[i..<j]), "str"); i = j; continue
                }
                if c.isNumber, i == 0 || !(s[i - 1].isLetter || s[i - 1] == "_") {
                    var j = i
                    while j < s.count, s[j].isHexDigit || s[j] == "." || s[j] == "_" || s[j] == "x" { j += 1 }
                    push(String(s[i..<j]), "num"); i = j; continue
                }
                if c.isLetter || c == "_" || c == "@" || c == "$" {
                    var j = i + 1
                    while j < s.count, s[j].isLetter || s[j].isNumber || s[j] == "_" { j += 1 }
                    let word = String(s[i..<j])
                    var k = j
                    while k < s.count, s[k] == " " { k += 1 }
                    let call = k < s.count && s[k] == "("
                    let kind: String?
                    if lang.keywords.contains(sqlLike ? word.lowercased() : word) { kind = "kw" }
                    else if lang.types, word.first?.isUppercase == true { kind = "type" }
                    else if call { kind = "fn" }
                    else { kind = nil }
                    push(word, kind); i = j; continue
                }
                push(String(c), nil); i += 1
            }
            out.append(runs)
        }
        return out
    }
}
